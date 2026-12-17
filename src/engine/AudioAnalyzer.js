// ═══════════════════════════════════════════════════════════════
// Audio Analyzer — extracts bass/mid/treble from audio playback
//
// IMPORTANT: An AudioElement can only be connected to ONE AudioContext
// via createMediaElementSource. This module owns that connection.
// For export, use getExportStream() which taps into the SAME context.
// ═══════════════════════════════════════════════════════════════

export function createAudioAnalyzer() {
  let audioContext = null;
  let analyzer = null;
  let source = null;
  let gainNode = null;  // export fades
  let normNode = null;  // normalization gain
  let currentNormGain = 1; // persisted across audio element reconnects
  let duckNode = null;  // TTS ducking (independent of fades)
  let connectedElement = null;
  let exportDest = null; // MediaStreamDestination for video export

  // Dedicated voiceover preview chain (supports 50%..300% gain + soft vocal boost/limiter)
  let previewVoiceEl = null;
  let previewVoiceGain = null;
  let previewVoiceComp = null;
  let previewVoiceHp = null;
  let currentVoiceGain = 1.4;
  let currentVoiceBoost = true;

  // Pre-allocated typed arrays to avoid per-frame GC allocations at 60fps
  let freqBytes = null;
  let freqFloats = new Float32Array(64);
  let timeBytes = null;
  let timeFloats = new Float32Array(128).fill(0.5);
  const bandsOut = { bass: 0, mid: 0, treble: 0 };

  function connect(audioElement) {
    if (!audioElement || connectedElement === audioElement) return;

    // Clean up previous
    if (audioContext) {
      try { audioContext.close(); } catch (e) {}
    }

    // Reset preview voice chain if context was recreated
    previewVoiceEl = null;
    previewVoiceGain = null;
    previewVoiceComp = null;
    previewVoiceHp = null;

    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    analyzer = audioContext.createAnalyser();
    analyzer.fftSize = 2048;
    analyzer.smoothingTimeConstant = 0.25;
    analyzer.minDecibels = -85;
    analyzer.maxDecibels = -18;

    const binCount = analyzer.frequencyBinCount;
    freqBytes = new Uint8Array(binCount);
    freqFloats = new Float32Array(binCount);
    freqFloats.binHz = audioContext.sampleRate / analyzer.fftSize;
    timeBytes = new Uint8Array(binCount);
    timeFloats = new Float32Array(binCount);

    // Create the one and only MediaElementSource for this audio element
    source = audioContext.createMediaElementSource(audioElement);

    // GainNode for fade in/out on export
    gainNode = audioContext.createGain();
    gainNode.gain.value = 1;

    // NormNode for audio normalization
    normNode = audioContext.createGain();
    normNode.gain.value = currentNormGain;

    // DuckNode for TTS ducking (separate from fades)
    duckNode = audioContext.createGain();
    duckNode.gain.value = 1;

    // Create a MediaStreamDestination for export (always ready)
    exportDest = audioContext.createMediaStreamDestination();

    // Route: source → gainNode (fades) → normNode (normalization) → analyzer → duckNode (TTS ducking) → destination + exportDest
    // Analyzer sits after fades & normalization so visuals reflect normalized loudness & fades,
    // while staying lively when TTS ducks the background music.
    source.connect(gainNode);
    gainNode.connect(normNode);
    normNode.connect(analyzer);
    analyzer.connect(duckNode);
    duckNode.connect(audioContext.destination);
    duckNode.connect(exportDest);

    connectedElement = audioElement;
  }

  /**
   * Schedule audio fade in and/or fade out using AudioContext clock (sample-accurate).
   * Call this just before starting export playback.
   */
  function scheduleFades(fadeInDur, fadeOutDur, totalDur) {
    if (!gainNode || !audioContext) return;
    const now = audioContext.currentTime;
    gainNode.gain.cancelScheduledValues(now);
    if (fadeInDur > 0) {
      gainNode.gain.setValueAtTime(0, now);
      gainNode.gain.linearRampToValueAtTime(1, now + fadeInDur);
    } else {
      gainNode.gain.setValueAtTime(1, now);
    }
    if (fadeOutDur > 0 && totalDur > fadeOutDur) {
      gainNode.gain.setValueAtTime(1, now + Math.max(0, totalDur - fadeOutDur));
      gainNode.gain.linearRampToValueAtTime(0, now + totalDur);
    }
  }

  /**
   * Restore gainNode back to 1.0 (e.g. after an export finishes or is cancelled,
   * so normal preview playback is never stuck muted at 0 after a fade-out).
   */
  function resetFades() {
    if (!gainNode || !audioContext) return;
    const now = audioContext.currentTime;
    gainNode.gain.cancelScheduledValues(now);
    gainNode.gain.setValueAtTime(1, now);
  }

  function resume() {
    if (audioContext?.state === 'suspended') {
      return audioContext.resume();
    }
    return Promise.resolve();
  }

  function getExportStream() {
    if (!exportDest) return null;
    return exportDest.stream;
  }

  /**
   * Duck or restore music gain around TTS playback.
   * Uses a separate duckNode so export fades are unaffected.
   */
  function duckGain(targetValue, rampDuration = 0.3) {
    if (!duckNode || !audioContext) return;
    const now = audioContext.currentTime;
    duckNode.gain.cancelScheduledValues(now);
    duckNode.gain.setValueAtTime(duckNode.gain.value, now);
    duckNode.gain.linearRampToValueAtTime(targetValue, now + rampDuration);
  }

  /**
   * Connect (once) a persistent preview voice <audio> element through a Web Audio
   * vocal presence + gain (up to 300%) + anti-clipping limiter chain.
   */
  function connectPreviewVoice(audioElement, gainValue = 1.4, boostEnabled = true) {
    if (!audioElement) return;
    currentVoiceGain = Math.max(0.2, Math.min(3.5, Number(gainValue) || 1.0));
    currentVoiceBoost = boostEnabled !== false;

    if (!audioContext) {
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }

    if (previewVoiceEl !== audioElement) {
      try {
        const vSrc = audioContext.createMediaElementSource(audioElement);
        previewVoiceHp = audioContext.createBiquadFilter();
        previewVoiceHp.type = 'highpass';
        previewVoiceHp.frequency.value = currentVoiceBoost ? 85 : 10;

        previewVoiceComp = audioContext.createDynamicsCompressor();
        previewVoiceComp.threshold.value = currentVoiceBoost ? -20 : 0;
        previewVoiceComp.knee.value = 12;
        previewVoiceComp.ratio.value = currentVoiceBoost ? 3.5 : 1;
        previewVoiceComp.attack.value = 0.01;
        previewVoiceComp.release.value = 0.14;

        previewVoiceGain = audioContext.createGain();
        previewVoiceGain.gain.value = currentVoiceGain * (currentVoiceBoost ? 1.18 : 1.0);

        const limiter = audioContext.createDynamicsCompressor();
        limiter.threshold.value = -1.5;
        limiter.knee.value = 2;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.05;

        vSrc.connect(previewVoiceHp);
        previewVoiceHp.connect(previewVoiceComp);
        previewVoiceComp.connect(previewVoiceGain);
        previewVoiceGain.connect(limiter);
        limiter.connect(audioContext.destination);
        previewVoiceEl = audioElement;
      } catch (e) {
        console.warn('[TTS] connectPreviewVoice failed, falling back to element volume:', e);
        audioElement.volume = Math.min(1, currentVoiceGain);
      }
    } else {
      setVoiceMix(currentVoiceGain, currentVoiceBoost);
    }
  }

  function setVoiceMix(gainValue, boostEnabled = currentVoiceBoost) {
    currentVoiceGain = Math.max(0.2, Math.min(3.5, Number(gainValue) || 1.0));
    currentVoiceBoost = boostEnabled !== false;
    if (previewVoiceGain && audioContext) {
      const now = audioContext.currentTime;
      previewVoiceGain.gain.setTargetAtTime(currentVoiceGain * (currentVoiceBoost ? 1.18 : 1.0), now, 0.02);
    }
    if (previewVoiceComp && audioContext) {
      previewVoiceComp.threshold.setValueAtTime(currentVoiceBoost ? -20 : 0, audioContext.currentTime);
      previewVoiceComp.ratio.setValueAtTime(currentVoiceBoost ? 3.5 : 1, audioContext.currentTime);
    }
    if (previewVoiceHp && audioContext) {
      previewVoiceHp.frequency.setValueAtTime(currentVoiceBoost ? 85 : 10, audioContext.currentTime);
    }
  }

  /**
   * Create a FRESH Audio element from a blob URL and connect it to the
   * export stream with vocal gain & anti-clipping limiter.
   */
  function connectFreshAudioForExport(blobUrl, gainValue = 1.4, boostEnabled = true) {
    if (!audioContext || !exportDest) return null;
    try {
      const el = new Audio(blobUrl);
      const src = audioContext.createMediaElementSource(el);
      const gain = audioContext.createGain();
      const boost = boostEnabled !== false;
      gain.gain.value = Math.max(0.2, Math.min(3.5, Number(gainValue) || 1.0)) * (boost ? 1.18 : 1.0);

      const limiter = audioContext.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 2;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.05;

      if (boost) {
        const comp = audioContext.createDynamicsCompressor();
        comp.threshold.value = -20;
        comp.knee.value = 12;
        comp.ratio.value = 3.5;
        comp.attack.value = 0.01;
        comp.release.value = 0.14;
        src.connect(comp);
        comp.connect(gain);
      } else {
        src.connect(gain);
      }
      gain.connect(limiter);
      limiter.connect(exportDest);
      limiter.connect(audioContext.destination);
      console.log('[TTS] Fresh audio element connected to exportDest');
      return el;
    } catch (e) {
      console.warn('[TTS] connectFreshAudioForExport failed:', e);
      return null;
    }
  }

  /**
   * Single-pass per-frame sample of frequency bands, normalized spectrum, and waveform.
   * Zero allocations per frame.
   */
  function sample() {
    if (!analyzer || !freqBytes || !timeBytes) {
      bandsOut.bass = 0;
      bandsOut.mid = 0;
      bandsOut.treble = 0;
      return { bands: bandsOut, freqData: freqFloats, timeData: timeFloats };
    }

    analyzer.getByteFrequencyData(freqBytes);
    analyzer.getByteTimeDomainData(timeBytes);

    const len = freqBytes.length;
    const binHz = freqFloats.binHz || 21.533;
    const bassStart = Math.max(1, Math.floor(30 / binHz));
    const bassEnd = Math.max(bassStart + 1, Math.min(len, Math.ceil(180 / binHz)));
    const midEnd = Math.max(bassEnd + 1, Math.min(len, Math.ceil(2500 / binHz)));
    const trebleEnd = Math.max(midEnd + 1, Math.min(len, Math.ceil(11000 / binHz)));

    let bass = 0, mid = 0, treble = 0;
    for (let i = 0; i < len; i++) {
      const b = freqBytes[i];
      freqFloats[i] = b / 255;
      timeFloats[i] = timeBytes[i] / 255;
      if (i >= bassStart && i < bassEnd) bass += b;
      else if (i >= bassEnd && i < midEnd) mid += b;
      else if (i >= midEnd && i < trebleEnd) treble += b;
    }

    bandsOut.bass = Math.min(1, bass / ((bassEnd - bassStart) * 255));
    bandsOut.mid = Math.min(1, mid / ((midEnd - bassEnd) * 255));
    bandsOut.treble = Math.min(1, treble / ((trebleEnd - midEnd) * 255));

    return { bands: bandsOut, freqData: freqFloats, timeData: timeFloats };
  }

  function getBands() {
    return sample().bands;
  }

  function getAverage() {
    if (!analyzer || !freqBytes) return 0;
    analyzer.getByteFrequencyData(freqBytes);
    let sum = 0;
    for (let i = 0; i < freqBytes.length; i++) sum += freqBytes[i];
    return sum / (freqBytes.length * 255);
  }

  function getFrequencyData() {
    if (!analyzer || !freqBytes) return freqFloats;
    analyzer.getByteFrequencyData(freqBytes);
    for (let i = 0; i < freqBytes.length; i++) freqFloats[i] = freqBytes[i] / 255;
    return freqFloats;
  }

  function getTimeDomainData() {
    if (!analyzer || !timeBytes) return timeFloats;
    analyzer.getByteTimeDomainData(timeBytes);
    for (let i = 0; i < timeBytes.length; i++) timeFloats[i] = timeBytes[i] / 255;
    return timeFloats;
  }

  function setNormGain(value) {
    currentNormGain = value;
    if (normNode) normNode.gain.value = value;
  }

  return {
    connect,
    resume,
    sample,
    getBands,
    getAverage,
    getFrequencyData,
    getTimeDomainData,
    getExportStream,
    scheduleFades,
    resetFades,
    connectFreshAudioForExport,
    connectPreviewVoice,
    setVoiceMix,
    duckGain,
    setNormGain,
  };
}
