// ═══════════════════════════════════════════════════════════════
// Offline Frame-by-Frame Exporter (v1.2.1 — Zero-OOM, Zero-Seek)
// - Audio PCM decoded by FFmpeg in main process (no renderer OfflineAudioContext)
// - Background & gameplay videos decoded sequentially by FFmpeg RGBA pipes
//   (no HTML5 <video> random keyframe seeking or GPU decoder contention)
// - Canvas JPEG frames streamed directly to FFmpeg GPU/CPU encoder in 1 pass
// ═══════════════════════════════════════════════════════════════

import { createOfflineAudioFFT } from './OfflineAudioFFT';
import { getEffectiveExportDuration } from './timelineUtils';
import { buildProjectBaseName } from './thumbnailUtils';

function blobToArrayBufferSafe(blob) {
  // FileReader is rock-solid in Electron 28 (avoids blob.arrayBuffer instability)
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('FileReader failed on frame blob'));
    reader.readAsArrayBuffer(blob);
  });
}

function canvasToJpegBuffer(canvas, quality = 0.94) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('Canvas frame encode failed'));
      blobToArrayBufferSafe(blob).then(resolve, reject);
    }, 'image/jpeg', quality);
  });
}

function createFrameCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(width, height);
  return {
    canvas,
    putRgba(rgbaBytes) {
      if (!rgbaBytes) return;
      const u8 = rgbaBytes instanceof Uint8Array
        ? rgbaBytes
        : new Uint8Array(rgbaBytes.buffer || rgbaBytes, rgbaBytes.byteOffset || 0, rgbaBytes.byteLength || rgbaBytes.length);
      if (u8.length === imageData.data.length) {
        imageData.data.set(u8);
        ctx.putImageData(imageData, 0, 0);
      }
    },
  };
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
      bgPath,
      gameplayVideo,
      gameplayPath,
      brollMedia = {},
      ttsBlobUrl = null,
      ttsDelaySec = 0,
      ttsSync = null,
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
    const timing = getEffectiveExportDuration(config, audioDuration, ttsSync);
    const startTime = timing.exportStart;
    const duration = timing.effectiveDuration;
    const totalFrames = Math.max(1, Math.round(duration * fps));
    const fadeIn = Math.max(0, config.exportFadeIn || 0);
    const fadeOut = Math.max(0, config.exportFadeOut || 0);

    const tempFilesToClean = [];
    let bgWasPlaying = false;
    let gpWasPlaying = false;
    let offlineStarted = false;
    let ffmpegStarted = false;
    let swappedBg = false;
    let swappedGp = false;
    let swappedBroll = false;

    try {
      // 1. Ask user for destination BEFORE heavy work (unless batch provided outputPath)
      const defaultName = `${buildProjectBaseName(config)}.${format}`;
      const outputPath = presetOutputPath || await window.electronAPI.saveExportDialog(defaultName, format);
      if (!outputPath) {
        active = false;
        onComplete({ success: false, error: 'Cancelled' });
        return;
      }

      onPhase('preparing');

      // 2. Ensure audio has a disk path for FFmpeg
      let resolvedAudioPath = audioPath || null;
      if (!resolvedAudioPath && audioFile) {
        const arrBuf = await blobToArrayBufferSafe(audioFile);
        const tmpRes = await window.electronAPI.writeTemp(audioFile.name || 'audio.mp3', arrBuf);
        if (!tmpRes.success) throw new Error('Temp audio write failed: ' + tmpRes.error);
        resolvedAudioPath = tmpRes.path;
        tempFilesToClean.push(tmpRes.path);
      }
      if (!resolvedAudioPath) {
        throw new Error('Aucun fichier audio chargé.');
      }

      if (cancelled) throw new Error('Cancelled');

      // 3. Decode exported audio slice via FFmpeg in main process (zero renderer OOM!)
      const pcmRes = await window.electronAPI.offlineExportDecodeAudio({
        audioPath: resolvedAudioPath,
        startTime,
        duration,
      });
      if (!pcmRes.success) {
        throw new Error('Décodage audio FFmpeg échoué : ' + pcmRes.error);
      }

      const fft = createOfflineAudioFFT({
        sampleRate: pcmRes.sampleRate,
        pcmInt16: pcmRes.pcmInt16,
      });

      // Exact peak normalization gain computed in main process
      let resolvedNormGain = 1;
      if (config.normalizeAudio) {
        if (pcmRes.peak && pcmRes.peak > 0) {
          const TARGET_PEAK = Math.pow(10, -1 / 20); // -1 dBFS
          resolvedNormGain = Math.min(TARGET_PEAK / pcmRes.peak, 4.0);
        } else {
          resolvedNormGain = normGain || 1;
        }
      }

      // 4. Prepare ElevenLabs TTS temp file & exact duration via FFmpeg (no OfflineAudioContext)
      let ttsPath = null;
      let ttsDuration = 0;
      if (ttsBlobUrl) {
        const ttsResp = await fetch(ttsBlobUrl);
        const ttsBlob = await ttsResp.blob();
        const ttsArr = await blobToArrayBufferSafe(ttsBlob);
        const tmpTts = await window.electronAPI.writeTemp('hook-tts.mp3', ttsArr);
        if (tmpTts.success) {
          ttsPath = tmpTts.path;
          tempFilesToClean.push(tmpTts.path);
          const probe = await window.electronAPI.offlineExportProbeDuration(ttsPath);
          ttsDuration = probe?.duration || 0;
        }
      }

      if (cancelled) throw new Error('Cancelled');

      // 5. Open sequential FFmpeg RGBA video readers for background / gameplay videos
      const useBgVideo = (config.bgMode || 'file') === 'file' && bgVideo && bgPath;
      const useGpVideo = config.showGameplay !== false && gameplayVideo && gameplayPath;

      if (bgVideo && !bgVideo.paused) { bgWasPlaying = true; bgVideo.pause(); }
      if (gameplayVideo && !gameplayVideo.paused) { gpWasPlaying = true; gameplayVideo.pause(); }

      const videoFps = 30; // 30fps sequential read → reused across 2 output frames at 60fps
      let bgReaderId = null;
      let gpReaderId = null;
      let bgFrameBuf = null;
      let gpFrameBuf = null;

      const sameVideoAndTrim = useBgVideo && useGpVideo
        && bgPath === gameplayPath
        && (config.bgTrimStart || 0) === (config.gameplayTrimStart || 0)
        && (config.bgTrimEnd || 0) === (config.gameplayTrimEnd || 0);

      if (sameVideoAndTrim) {
        // Single FFmpeg decoder shared by both background and gameplay!
        const w = 480, h = 270;
        const res = await window.electronAPI.offlineExportOpenVideo({
          id: 'shared',
          videoPath: bgPath,
          trimStart: config.bgTrimStart || 0,
          trimEnd: config.bgTrimEnd || 0,
          width: w,
          height: h,
          fps: videoFps,
        });
        if (res.success) {
          bgReaderId = 'shared';
          gpReaderId = 'shared';
          bgFrameBuf = createFrameCanvas(w, h);
          gpFrameBuf = bgFrameBuf;
          renderer.setBackgroundVideo(bgFrameBuf.canvas);
          renderer.setGameplayVideo(gpFrameBuf.canvas);
          swappedBg = true;
          swappedGp = true;
        }
      } else {
        if (useBgVideo) {
          const w = 360, h = 640; // blurred background — 360×640 is indistinguishable and blazing fast
          const res = await window.electronAPI.offlineExportOpenVideo({
            id: 'bg',
            videoPath: bgPath,
            trimStart: config.bgTrimStart || 0,
            trimEnd: config.bgTrimEnd || 0,
            width: w,
            height: h,
            fps: videoFps,
          });
          if (res.success) {
            bgReaderId = 'bg';
            bgFrameBuf = createFrameCanvas(w, h);
            renderer.setBackgroundVideo(bgFrameBuf.canvas);
            swappedBg = true;
          }
        }
        if (useGpVideo) {
          const w = 480, h = 270;
          const res = await window.electronAPI.offlineExportOpenVideo({
            id: 'gp',
            videoPath: gameplayPath,
            trimStart: config.gameplayTrimStart || 0,
            trimEnd: config.gameplayTrimEnd || 0,
            width: w,
            height: h,
            fps: videoFps,
          });
          if (res.success) {
            gpReaderId = 'gp';
            gpFrameBuf = createFrameCanvas(w, h);
            renderer.setGameplayVideo(gpFrameBuf.canvas);
            swappedGp = true;
          }
        }
      }

      if (cancelled) throw new Error('Cancelled');

      // 5b. Open sequential FFmpeg RGBA readers for B-roll video inserts
      const brollReaders = []; // { id, readerId, frameBuf, start, end }
      const exportBrollMap = { ...brollMedia };
      const brollInserts = Array.isArray(config.brollInserts) ? config.brollInserts : [];
      for (let i = 0; i < brollInserts.length; i++) {
        const ins = brollInserts[i];
        if (!ins || ins.type !== 'video' || !ins.filePath) continue;
        // Pause preview <video> element if any
        const prevEl = brollMedia[ins.id];
        if (prevEl && typeof prevEl.pause === 'function') {
          try { prevEl.pause(); } catch (_) {}
        }
        const bw = ins.mode === 'fullscreen' ? 540 : 640;
        const bh = ins.mode === 'fullscreen' ? 960 : 380;
        const readerId = `broll_${i}`;
        const res = await window.electronAPI.offlineExportOpenVideo({
          id: readerId,
          videoPath: ins.filePath,
          trimStart: ins.trimStart || 0,
          trimEnd: 0,
          width: bw,
          height: bh,
          fps: videoFps,
        });
        if (res.success) {
          const frameBuf = createFrameCanvas(bw, bh);
          exportBrollMap[ins.id] = frameBuf.canvas;
          brollReaders.push({
            id: ins.id,
            readerId,
            frameBuf,
            start: Math.max(0, Number(ins.startTime) || 0),
            end: Math.max(0, Number(ins.startTime) || 0) + Math.max(0.2, Number(ins.duration) || 2),
          });
        }
      }
      if (brollReaders.length > 0 && renderer.setBrollMedia) {
        renderer.setBrollMedia(exportBrollMap);
        swappedBroll = true;
      }

      if (cancelled) throw new Error('Cancelled');

      // 6. Start FFmpeg output encoder process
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
        ttsDelaySec,
        autoDucking: config.autoDucking !== false,
        duckingDb: config.duckingDb ?? -14,
        voiceVolume: config.voiceVolume ?? 1.4,
        voiceBoost: config.voiceBoost !== false,
        tempFilesToClean,
      });

      if (!startRes.success) {
        throw new Error('FFmpeg init failed: ' + startRes.error);
      }
      ffmpegStarted = true;
      const encoderUsed = startRes.encoderUsed || encoder;

      // 7. Enter deterministic offline rendering mode (sets isPlaying = true internally)
      renderer.setConfig(config);
      if (renderer.setTtsSync) renderer.setTtsSync(ttsSync);
      if (renderer.setTtsAudioElement) renderer.setTtsAudioElement(null);
      renderer.beginOfflineExport();
      offlineStarted = true;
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

      // 8. Frame-by-frame deterministic render + pipelined FFmpeg streaming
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

        // Exact deterministic FFT sample (elapsed is relative to the decoded slice!)
        const { bands, freqData, timeData } = fft.sampleAt(elapsed, resolvedNormGain * fadeEnv);
        renderer.setBands(bands);
        renderer.setFreqData(freqData);
        renderer.setTimeDomainData(timeData);
        renderer.setAudioTime(audioTime, audioDuration || duration);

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

        // Advance sequential FFmpeg video decoders at 30fps (every 2nd output frame)
        if (f % 2 === 0) {
          const reads = [];
          if (bgReaderId === 'shared') {
            reads.push(
              window.electronAPI.offlineExportReadVideoFrame('shared').then(raw => {
                if (raw) bgFrameBuf.putRgba(raw);
              })
            );
          } else {
            if (bgReaderId) {
              reads.push(
                window.electronAPI.offlineExportReadVideoFrame(bgReaderId).then(raw => {
                  if (raw) bgFrameBuf.putRgba(raw);
                })
              );
            }
            if (gpReaderId) {
              reads.push(
                window.electronAPI.offlineExportReadVideoFrame(gpReaderId).then(raw => {
                  if (raw) gpFrameBuf.putRgba(raw);
                })
              );
            }
          }
          // Only advance B-roll video decoders while active in their [start, end] window
          for (let bi = 0; bi < brollReaders.length; bi++) {
            const br = brollReaders[bi];
            if (elapsed >= br.start - 0.05 && elapsed <= br.end + 0.05) {
              reads.push(
                window.electronAPI.offlineExportReadVideoFrame(br.readerId).then(raw => {
                  if (raw) br.frameBuf.putRgba(raw);
                })
              );
            }
          }
          if (reads.length > 0) await Promise.all(reads);
        }

        // Render frame onto 1080×1920 canvas
        renderer.renderOfflineFrame(dt);

        // Encode canvas frame to high-quality JPEG via FileReader
        const jpegBuf = await canvasToJpegBuffer(renderer.canvas, 0.94);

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
      } else {
        try { await window.electronAPI.offlineExportCloseVideos(); } catch (_) {}
      }
      if (cancelled || err.message === 'Cancelled') {
        onComplete({ success: false, error: 'Cancelled' });
      } else {
        console.error('[OfflineExport] Error:', err);
        onComplete({ success: false, error: err.message || 'Offline export failed' });
      }
    } finally {
      active = false;
      try { await window.electronAPI.offlineExportCloseVideos(); } catch (_) {}
      if (swappedBg && bgVideo) renderer.setBackgroundVideo(bgVideo);
      if (swappedGp && gameplayVideo) renderer.setGameplayVideo(gameplayVideo);
      if (swappedBroll && renderer.setBrollMedia) renderer.setBrollMedia(brollMedia);
      if (offlineStarted) {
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
