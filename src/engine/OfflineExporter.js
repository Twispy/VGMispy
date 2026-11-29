// ═══════════════════════════════════════════════════════════════
// Offline Frame-by-Frame Exporter
// Renders every frame deterministically at 60fps and streams JPEG
// frames directly to FFmpeg stdin with hardware GPU encoding
// (NVIDIA NVENC / AMD AMF / Intel QuickSync / libx264 fallback)
// and single-pass lossless-source audio muxing.
// ═══════════════════════════════════════════════════════════════

import { createOfflineAudioFFT } from './OfflineAudioFFT';

function canvasToJpegBuffer(canvas, quality = 0.96) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('Canvas frame encode failed'));
      blob.arrayBuffer().then(resolve, reject);
    }, 'image/jpeg', quality);
  });
}

function seekVideoDeterministic(video, targetTime, timeoutMs = 150) {
  if (!video || video.readyState < 1 || !isFinite(targetTime)) return Promise.resolve();
  if (Math.abs(video.currentTime - targetTime) < 0.008) return Promise.resolve();

  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    video.addEventListener('seeked', finish, { once: true });
    try {
      video.currentTime = targetTime;
    } catch (_) {
      finish();
    }
  });
}

async function decodeAudioBufferFromArrayBuffer(arrayBuffer) {
  const ctx = new OfflineAudioContext(1, 44100, 44100);
  // Slice so original buffer stays untouched if needed elsewhere
  return ctx.decodeAudioData(arrayBuffer.slice(0));
}

export function createOfflineExporter() {
  let cancelled = false;
  let active = false;

  async function runExport(params, callbacks = {}) {
    const {
      renderer,
      config,
      audioFile,
      audioPath,
      audioDuration,
      normGain = 1,
      bgVideo,
      gameplayVideo,
      ttsBlobUrl = null,
      outputPath: presetOutputPath = null,
    } = params;

    const onProgress = callbacks.onProgress || (() => {});
    const onPhase = callbacks.onPhase || (() => {});
    const onStats = callbacks.onStats || (() => {});
    const onComplete = callbacks.onComplete || (() => {});

    if (!window.electronAPI?.isElectron) {
      onComplete({ success: false, error: 'Offline export requires the Electron desktop app.' });
      return;
    }

    cancelled = false;
    active = true;

    const format = config.exportFormat || 'mp4';
    const quality = config.exportQuality || 'high';
    const encoder = config.exportEncoder || 'auto';
    const fps = 60;
    const startTime = config.exportStart || 0;
    const endTime = config.exportEnd || audioDuration || 30;
    const duration = Math.max(1, endTime - startTime);
    const totalFrames = Math.max(1, Math.round(duration * fps));
    const fadeIn = Math.max(0, config.exportFadeIn || 0);
    const fadeOut = Math.max(0, config.exportFadeOut || 0);
    const effectiveNormGain = config.normalizeAudio ? (normGain || 1) : 1;

    const tempFilesToClean = [];
    let bgWasPlaying = false;
    let gpWasPlaying = false;
    let offlineStarted = false;
    let ffmpegStarted = false;

    try {
      // 1. Ask user for destination BEFORE heavy work (unless batch provided outputPath)
      const defaultName = `vgm-vinyl-export.${format}`;
      const outputPath = presetOutputPath || await window.electronAPI.saveExportDialog(defaultName, format);
      if (!outputPath) {
        active = false;
        onComplete({ success: false, error: 'Cancelled' });
        return;
      }

      onPhase('preparing');

      // 2. Load audio ArrayBuffer for deterministic offline FFT
      let audioArrayBuffer = null;
      let resolvedAudioPath = audioPath || null;

      if (audioFile) {
        audioArrayBuffer = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('Impossible de lire le fichier audio'));
          reader.readAsArrayBuffer(audioFile);
        });
        // If audio came without a real disk path (e.g. web drop), write temp file for FFmpeg
        if (!resolvedAudioPath) {
          const tmpRes = await window.electronAPI.writeTemp(audioFile.name || 'audio.mp3', audioArrayBuffer);
          if (!tmpRes.success) throw new Error('Temp audio write failed: ' + tmpRes.error);
          resolvedAudioPath = tmpRes.path;
          tempFilesToClean.push(tmpRes.path);
        }
      } else if (resolvedAudioPath) {
        const readRes = await window.electronAPI.readFile(resolvedAudioPath);
        if (!readRes.success) throw new Error('Audio introuvable : ' + resolvedAudioPath);
        // Convert Node Buffer/Uint8Array returned over IPC into exact ArrayBuffer slice
        const u8 = new Uint8Array(readRes.data);
        audioArrayBuffer = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      } else {
        throw new Error('Aucun fichier audio chargé.');
      }

      if (cancelled) throw new Error('Cancelled');

      const audioBuffer = await decodeAudioBufferFromArrayBuffer(audioArrayBuffer);
      const fft = createOfflineAudioFFT(audioBuffer);

      // Compute exact peak normalization gain directly from decoded buffer
      // (guarantees accuracy in batch mode even before waveform worker finishes)
      let resolvedNormGain = effectiveNormGain;
      if (config.normalizeAudio) {
        let peak = 0;
        for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
          const ch = audioBuffer.getChannelData(c);
          for (let i = 0; i < ch.length; i++) {
            const a = Math.abs(ch[i]);
            if (a > peak) peak = a;
          }
        }
        if (peak > 0) {
          const TARGET_PEAK = Math.pow(10, -1 / 20); // -1 dBFS
          resolvedNormGain = Math.min(TARGET_PEAK / peak, 4.0);
        } else {
          resolvedNormGain = 1;
        }
      }

      // 3. Prepare ElevenLabs TTS audio temp file & exact duration (if enabled)
      let ttsPath = null;
      let ttsDuration = 0;
      if (ttsBlobUrl) {
        const ttsRes = await fetch(ttsBlobUrl);
        const ttsArr = await ttsRes.arrayBuffer();
        const ttsAudioBuf = await decodeAudioBufferFromArrayBuffer(ttsArr);
        ttsDuration = ttsAudioBuf.duration || 0;
        const tmpTts = await window.electronAPI.writeTemp('hook-tts.mp3', ttsArr);
        if (tmpTts.success) {
          ttsPath = tmpTts.path;
          tempFilesToClean.push(tmpTts.path);
        }
      }

      if (cancelled) throw new Error('Cancelled');

      // 4. Start FFmpeg streaming process
      const startRes = await window.electronAPI.offlineExportStart({
        outputPath,
        format,
        quality,
        encoder,
        fps,
        audioPath: resolvedAudioPath,
        audioStart: startTime,
        duration,
        normGain: resolvedNormGain,
        fadeIn,
        fadeOut,
        ttsPath,
        ttsDuration,
        tempFilesToClean,
      });

      if (!startRes.success) {
        throw new Error('FFmpeg init failed: ' + startRes.error);
      }
      ffmpegStarted = true;
      const encoderUsed = startRes.encoderUsed || encoder;

      // 5. Pause live background/gameplay videos so we control their exact frame position
      const useBgVideo = (config.bgMode || 'file') === 'file' && bgVideo && bgVideo.readyState >= 1;
      const useGpVideo = config.showGameplay !== false && gameplayVideo && gameplayVideo.readyState >= 1;

      if (useBgVideo) {
        bgWasPlaying = !bgVideo.paused;
        bgVideo.pause();
      }
      if (useGpVideo) {
        gpWasPlaying = !gameplayVideo.paused;
        gameplayVideo.pause();
      }

      // 6. Switch renderer to deterministic offline mode
      renderer.setConfig(config);
      renderer.beginOfflineExport();
      offlineStarted = true;
      renderer.setPlaying(true);
      if (fadeIn > 0) renderer.startFadeIn(fadeIn);

      onPhase('rendering');

      // Deterministic transient beat detector (identical algorithm to App.jsx)
      const beatHistory = new Float32Array(60);
      let beatIdx = 0;
      let lastBeatMs = -1000;
      let fadeOutTriggered = false;
      let pendingWritePromise = Promise.resolve({ success: true });

      const renderStartWall = performance.now();
      const dt = 1 / fps;

      // 7. Frame-by-frame deterministic render + pipelined FFmpeg streaming
      for (let f = 0; f < totalFrames; f++) {
        if (cancelled) break;

        const elapsed = f * dt;
        const audioTime = startTime + elapsed;

        // Trigger visual fade-out on the exact frame matching audio fade-out
        if (fadeOut > 0 && !fadeOutTriggered && duration > fadeOut && elapsed >= duration - fadeOut) {
          fadeOutTriggered = true;
          renderer.startFadeOut(fadeOut);
        }

        // Compute linear audio fade envelope so FFT visuals fade naturally
        let fadeEnv = 1;
        if (fadeIn > 0 && elapsed < fadeIn) fadeEnv *= elapsed / fadeIn;
        if (fadeOut > 0 && duration > fadeOut && elapsed > duration - fadeOut) {
          fadeEnv *= Math.max(0, (duration - elapsed) / fadeOut);
        }

        // Exact deterministic FFT sample
        const { bands, freqData, timeData } = fft.sampleAt(audioTime, resolvedNormGain * fadeEnv);
        renderer.setBands(bands);
        renderer.setFreqData(freqData);
        renderer.setTimeDomainData(timeData);
        renderer.setAudioTime(audioTime, audioDuration || audioBuffer.duration);

        // Deterministic transient beat detection (virtual clock)
        if (config.beatEffects !== false) {
          const slot = beatIdx % 60;
          beatHistory[slot] = bands.bass;
          beatIdx++;

          let slowSum = 0;
          for (let k = 0; k < 60; k++) slowSum += beatHistory[k];
          const slowAvg = slowSum / 60;

          let fastSum = 0;
          for (let k = 0; k < 8; k++) fastSum += beatHistory[((beatIdx - 1 - k) + 60) % 60];
          const fastAvg = fastSum / 8;

          const sensitivity = config.beatSensitivity ?? 1.2;
          const virtualMs = elapsed * 1000;
          if (fastAvg > slowAvg * sensitivity && fastAvg > 0.08 && virtualMs - lastBeatMs > 220) {
            lastBeatMs = virtualMs;
            renderer.triggerBeat(fastAvg);
            if (config.beatSyncEffects) {
              const types = config.beatSyncTypes || ['zoom'];
              const type = types[Math.floor(Math.random() * types.length)];
              renderer.triggerBeatSyncEffect(type, 0.28);
            }
          }
        }

        // Deterministic seek for background / gameplay videos (parallel if both present)
        if (useBgVideo || useGpVideo) {
          const seeks = [];
          if (useBgVideo) {
            const tStart = config.bgTrimStart || 0;
            const tEnd = (config.bgTrimEnd && config.bgTrimEnd > tStart) ? config.bgTrimEnd : (bgVideo.duration || 1);
            const loopDur = Math.max(0.05, tEnd - tStart);
            seeks.push(seekVideoDeterministic(bgVideo, tStart + (elapsed % loopDur)));
          }
          if (useGpVideo) {
            const tStart = config.gameplayTrimStart || 0;
            const tEnd = (config.gameplayTrimEnd && config.gameplayTrimEnd > tStart) ? config.gameplayTrimEnd : (gameplayVideo.duration || 1);
            const loopDur = Math.max(0.05, tEnd - tStart);
            seeks.push(seekVideoDeterministic(gameplayVideo, tStart + (elapsed % loopDur)));
          }
          await Promise.all(seeks);
        }

        // Render frame onto 1080×1920 canvas
        renderer.renderOfflineFrame(dt);

        // Encode canvas frame to high-quality JPEG (off-thread in Chromium, ~40x lighter than raw RGBA)
        const jpegBuf = await canvasToJpegBuffer(renderer.canvas, 0.96);

        // Wait for previous frame's IPC write before queuing the next (pipelined backpressure)
        const prevWrite = await pendingWritePromise;
        if (!prevWrite.success) {
          throw new Error(prevWrite.error || 'FFmpeg write failed');
        }

        pendingWritePromise = window.electronAPI.offlineExportWriteFrame(jpegBuf);

        // Update UI progress & live render FPS periodically (and keep Stop button responsive)
        if (f % 6 === 0 || f === totalFrames - 1) {
          const wallSec = Math.max(0.05, (performance.now() - renderStartWall) / 1000);
          const renderFps = Math.round((f + 1) / wallSec);
          const speedX = ((f + 1) / fps) / wallSec;
          onProgress(Math.min((f + 1) / totalFrames, 0.99));
          onStats({ frame: f + 1, totalFrames, renderFps, speedX, encoderUsed });
          // Yield to browser paint/click handlers
          await new Promise(r => setTimeout(r, 0));
        }
      }

      // Wait for final frame write
      const lastWrite = await pendingWritePromise;
      if (cancelled) {
        await window.electronAPI.offlineExportCancel();
        onComplete({ success: false, error: 'Cancelled' });
        return;
      }
      if (!lastWrite.success) {
        throw new Error(lastWrite.error || 'FFmpeg final frame write failed');
      }

      onPhase('finalizing');
      const finishRes = await window.electronAPI.offlineExportFinish();
      ffmpegStarted = false;

      if (finishRes.success) {
        onProgress(1);
        onComplete({ success: true, path: finishRes.path, encoderUsed: finishRes.encoderUsed });
      } else {
        onComplete({ success: false, error: finishRes.error });
      }
    } catch (err) {
      if (ffmpegStarted) {
        try { await window.electronAPI.offlineExportCancel(); } catch (_) {}
      }
      if (cancelled || err.message === 'Cancelled') {
        onComplete({ success: false, error: 'Cancelled' });
      } else {
        console.error('[OfflineExport] Error:', err);
        onComplete({ success: false, error: err.message || 'Offline export failed' });
      }
    } finally {
      active = false;
      if (offlineStarted) {
        renderer.setPlaying(false);
        renderer.endOfflineExport();
      }
      if (bgWasPlaying && bgVideo) bgVideo.play().catch(() => {});
      if (gpWasPlaying && gameplayVideo) gameplayVideo.play().catch(() => {});
    }
  }

  function cancelExport() {
    cancelled = true;
    if (active && window.electronAPI?.offlineExportCancel) {
      window.electronAPI.offlineExportCancel().catch(() => {});
    }
  }

  return { runExport, cancelExport };
}
