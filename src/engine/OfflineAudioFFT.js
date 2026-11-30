// ═══════════════════════════════════════════════════════════════
// Offline Audio FFT Analyzer
// Deterministic Web-Audio-spec AnalyserNode emulation from either
// FFmpeg-decoded mono Int16 PCM ({ sampleRate, pcmInt16 }) or a
// decoded AudioBuffer. Zero per-frame allocations.
// ═══════════════════════════════════════════════════════════════

const FFT_SIZE = 1024;
const BIN_COUNT = FFT_SIZE / 2; // 512
const SMOOTHING = 0.25;         // matches AudioAnalyzer.js (crisp transient attack)
const MIN_DB = -85;
const MAX_DB = -18;
const INV_DB_RANGE = 1 / (MAX_DB - MIN_DB);

// Precompute Blackman window (Web Audio AnalyserNode spec, alpha = 0.16)
const BLACKMAN_WINDOW = new Float32Array(FFT_SIZE);
{
  const a0 = 0.42;
  const a1 = 0.5;
  const a2 = 0.08;
  for (let i = 0; i < FFT_SIZE; i++) {
    const x = (2 * Math.PI * i) / (FFT_SIZE - 1);
    BLACKMAN_WINDOW[i] = a0 - a1 * Math.cos(x) + a2 * Math.cos(2 * x);
  }
}

// Precompute bit-reversal table and twiddle factors for radix-2 Cooley-Tukey FFT
const BIT_REV = new Uint16Array(FFT_SIZE);
{
  const bits = Math.log2(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV[i] = rev;
  }
}

const COS_TABLE = new Float32Array(BIN_COUNT);
const SIN_TABLE = new Float32Array(BIN_COUNT);
for (let i = 0; i < BIN_COUNT; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS_TABLE[i] = Math.cos(angle);
  SIN_TABLE[i] = Math.sin(angle);
}

/**
 * Create a zero-allocation deterministic analyzer from FFmpeg Int16 PCM
 * ({ sampleRate, pcmInt16: Int16Array | Uint8Array }) OR an AudioBuffer.
 */
export function createOfflineAudioFFT(source) {
  let sampleRate = 22050;
  let length = 0;
  let readSample;

  if (source && source.pcmInt16) {
    sampleRate = source.sampleRate || 22050;
    const raw = source.pcmInt16;
    const i16 = raw instanceof Int16Array
      ? raw
      : new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 2));
    length = i16.length;
    const invInt16 = 1 / 32768;
    readSample = (idx) => (idx >= 0 && idx < length) ? i16[idx] * invInt16 : 0;
  } else {
    // Fallback: Web Audio AudioBuffer
    sampleRate = source.sampleRate;
    length = source.length;
    const numChannels = source.numberOfChannels;
    const mono = new Float32Array(length);
    if (numChannels === 1) {
      mono.set(source.getChannelData(0));
    } else {
      const inv = 1 / numChannels;
      for (let c = 0; c < numChannels; c++) {
        const ch = source.getChannelData(c);
        for (let i = 0; i < length; i++) mono[i] += ch[i] * inv;
      }
    }
    readSample = (idx) => (idx >= 0 && idx < length) ? mono[idx] : 0;
  }

  // Reusable working buffers (0 allocations per frame)
  const real = new Float32Array(FFT_SIZE);
  const imag = new Float32Array(FFT_SIZE);
  const prevMag = new Float32Array(BIN_COUNT);
  const freqData = new Float32Array(BIN_COUNT);
  const binHz = sampleRate / FFT_SIZE;
  freqData.binHz = binHz;
  const timeData = new Float32Array(BIN_COUNT);
  const bands = { bass: 0, mid: 0, treble: 0 };

  const bassStart = Math.max(1, Math.floor(30 / binHz));
  const bassEnd = Math.max(bassStart + 1, Math.min(BIN_COUNT, Math.ceil(180 / binHz)));
  const midEnd = Math.max(bassEnd + 1, Math.min(BIN_COUNT, Math.ceil(2500 / binHz)));
  const trebleEnd = Math.max(midEnd + 1, Math.min(BIN_COUNT, Math.ceil(11000 / binHz)));

  /**
   * Sample frequency bands, normalized spectrum, and waveform at timestamp relative to PCM start.
   * @param {number} timeSec - Position in the decoded PCM slice (seconds)
   * @param {number} gain - Effective linear gain (normalization * fade envelope)
   */
  function sampleAt(timeSec, gain = 1) {
    const endSample = Math.floor(timeSec * sampleRate);
    const startSample = endSample - FFT_SIZE;

    // 1. Copy windowed time-domain samples into bit-reversed FFT buffer
    for (let i = 0; i < FFT_SIZE; i++) {
      const raw = readSample(startSample + i) * gain;
      const clamped = raw > 1 ? 1 : raw < -1 ? -1 : raw;

      if (i >= BIN_COUNT) {
        timeData[i - BIN_COUNT] = 0.5 + clamped * 0.5;
      }

      const rev = BIT_REV[i];
      real[rev] = clamped * BLACKMAN_WINDOW[i];
      imag[rev] = 0;
    }

    // 2. Iterative radix-2 Cooley-Tukey FFT
    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let i = 0; i < FFT_SIZE; i += size) {
        for (let j = 0, tw = 0; j < half; j++, tw += step) {
          const wr = COS_TABLE[tw];
          const wi = SIN_TABLE[tw];
          const a = i + j;
          const b = a + half;
          const tr = wr * real[b] - wi * imag[b];
          const ti = wr * imag[b] + wi * real[b];
          real[b] = real[a] - tr;
          imag[b] = imag[a] - ti;
          real[a] += tr;
          imag[a] += ti;
        }
      }
    }

    // 3. Smooth linear magnitudes, convert to dB, normalize [0..1], aggregate bands
    let bass = 0, mid = 0, treble = 0;
    const invN = 1 / FFT_SIZE;
    for (let k = 0; k < BIN_COUNT; k++) {
      const mag = Math.hypot(real[k], imag[k]) * invN;
      const smoothed = SMOOTHING * prevMag[k] + (1 - SMOOTHING) * mag;
      prevMag[k] = smoothed;

      const db = smoothed > 1e-10 ? 20 * Math.log10(smoothed) : MIN_DB;
      let norm = (db - MIN_DB) * INV_DB_RANGE;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;

      freqData[k] = norm;
      if (k >= bassStart && k < bassEnd) bass += norm;
      else if (k >= bassEnd && k < midEnd) mid += norm;
      else if (k >= midEnd && k < trebleEnd) treble += norm;
    }

    bands.bass = Math.min(1, bass / (bassEnd - bassStart));
    bands.mid = Math.min(1, mid / (midEnd - bassEnd));
    bands.treble = Math.min(1, treble / (trebleEnd - midEnd));

    return { bands, freqData, timeData };
  }

  function reset() {
    prevMag.fill(0);
    freqData.fill(0);
    timeData.fill(0.5);
    bands.bass = 0;
    bands.mid = 0;
    bands.treble = 0;
  }

  return { sampleAt, reset };
}
