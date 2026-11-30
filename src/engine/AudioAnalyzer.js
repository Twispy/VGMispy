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
   * Create a FRESH Audio element from a blob URL and connect it to the
   * export stream. Each call creates a new element so createMediaElementSource
   * is always valid (no single-connection limitation).
   */
  function connectFreshAudioForExport(blobUrl) {
    if (!audioContext || !exportDest) return null;
    try {
      const el = new Audio(blobUrl);
      const src = audioContext.createMediaElementSource(el);
      src.connect(exportDest);
      src.connect(audioContext.destination);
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
    duckGain,
    setNormGain,
  };
}
