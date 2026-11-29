// Waveform Worker — runs in an isolated thread so OOM can't crash the renderer.
// Receives: { buffer: ArrayBuffer }  (transferred, zero-copy)
// Posts:    { bars: number[], peak: number }  or  { error: string }

self.onmessage = async ({ data: { buffer } }) => {
  try {
    // OfflineAudioContext is available in Web Workers (Chromium / Electron)
    const ctx = new OfflineAudioContext(1, 44100, 44100);
    const audioBuffer = await ctx.decodeAudioData(buffer);

    // Compute peak amplitude across all channels for -1 dBFS normalization
    let peak = 0;
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      const ch = audioBuffer.getChannelData(c);
      for (let i = 0; i < ch.length; i++) {
        const abs = Math.abs(ch[i]);
        if (abs > peak) peak = abs;
      }
    }

    const raw = audioBuffer.getChannelData(0);
    const N = 200;
    const blockSize = Math.floor(raw.length / N);

    if (blockSize === 0) {
      self.postMessage({ error: 'Audio too short' });
      return;
    }

    const bars = new Array(N);
    let maxBar = 0;
    for (let i = 0; i < N; i++) {
      let sum = 0;
      const off = i * blockSize;
      for (let j = 0; j < blockSize; j++) sum += Math.abs(raw[off + j] || 0);
      const avg = sum / blockSize;
      bars[i] = avg;
      if (avg > maxBar) maxBar = avg;
    }

    const denom = maxBar || 1;
    self.postMessage({ bars: bars.map(b => b / denom), peak });
  } catch (e) {
    self.postMessage({ error: e.message });
  }
};
