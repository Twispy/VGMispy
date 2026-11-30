// ═══════════════════════════════════════════════════════════════
// Cover Art Auto-Palette Extractor
// Samples a cover image on a 48×48 offscreen canvas, clusters pixels
// in HSL space with vibrancy weighting, and produces a readable
// dark-mode VGM palette + 5 clickable cover swatches.
// ═══════════════════════════════════════════════════════════════

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  return { h: h * 360, s, l };
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(1, s));
  l = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60)      { r = c; g = x; b = 0; }
  else if (h < 120){ r = x; g = c; b = 0; }
  else if (h < 180){ r = 0; g = c; b = x; }
  else if (h < 240){ r = 0; g = x; b = c; }
  else if (h < 300){ r = x; g = 0; b = c; }
  else             { r = c; g = 0; b = x; }
  const toByte = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function hexToHsl(hex) {
  const clean = (hex || '#a78bfa').replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 167;
  const g = parseInt(clean.slice(2, 4), 16) || 139;
  const b = parseInt(clean.slice(4, 6), 16) || 250;
  return rgbToHsl(r, g, b);
}

function hueDistance(h1, h2) {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Given a primary accent hex (and optional secondary hex), builds a cohesive
 * dark-mode palette with guaranteed readability on info cards & glow effects.
 */
export function buildPaletteFromAccent(primaryHex, secondaryHex = null) {
  const p = hexToHsl(primaryHex);
  const accentS = p.s < 0.12 ? p.s : Math.max(0.55, Math.min(0.95, p.s * 1.15));
  const accentL = Math.max(0.54, Math.min(0.72, p.l));
  const accentColor = hslToHex(p.h, accentS, accentL);

  let secondaryColor;
  if (secondaryHex) {
    const s = hexToHsl(secondaryHex);
    secondaryColor = hslToHex(
      s.h,
      Math.max(0.5, Math.min(0.95, s.s * 1.1)),
      Math.max(0.52, Math.min(0.72, s.l))
    );
  } else {
    secondaryColor = hslToHex(p.h + 42, Math.max(0.55, accentS), Math.min(0.74, accentL + 0.04));
  }

  // Deep tinted dark surface so white text always pops with high contrast
  const cardBgColor = hslToHex(p.h, Math.min(0.62, accentS * 0.72), 0.13);
  const cardBorderColor = accentColor;
  const fontColor = '#ffffff';

  return {
    accentColor,
    secondaryColor,
    cardBgColor,
    cardBorderColor,
    fontColor,
  };
}

/**
 * Extract dominant vibrant colors and a ready-to-apply dark-mode palette from an image URL/dataUrl.
 * @param {string} src - blob URL or data URL of cover art
 * @returns {Promise<{ accentColor, secondaryColor, cardBgColor, cardBorderColor, fontColor, swatches: string[] } | null>}
 */
export function extractPaletteFromSrc(src) {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 48;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        // Quantize into 24 hue sectors × 3 saturation bands (72 buckets)
        const buckets = new Map();
        const fallbackBuckets = new Map();

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const { h, s, l } = rgbToHsl(r, g, b);

          // Skip near-black and near-white pixels
          if (l < 0.09 || l > 0.93) continue;

          const hBin = Math.floor(h / 15) % 24;
          const sBin = s < 0.35 ? 0 : s < 0.65 ? 1 : 2;
          const key = `${hBin}_${sBin}`;
          const target = s >= 0.16 ? buckets : fallbackBuckets;

          let entry = target.get(key);
          if (!entry) {
            entry = { count: 0, rSum: 0, gSum: 0, bSum: 0 };
            target.set(key, entry);
          }
          entry.count++;
          entry.rSum += r;
          entry.gSum += g;
          entry.bSum += b;
        }

        const sourceMap = buckets.size > 0 ? buckets : fallbackBuckets;
        if (sourceMap.size === 0) return resolve(null);

        // Score each cluster: balance area coverage with colorfulness & mid-lightness
        const candidates = [];
        for (const entry of sourceMap.values()) {
          const r = entry.rSum / entry.count;
          const g = entry.gSum / entry.count;
          const b = entry.bSum / entry.count;
          const hsl = rgbToHsl(r, g, b);
          const lWeight = 1 - Math.abs(hsl.l - 0.55) * 1.1; // prefer non-muddy mid-bright tones
          const score = Math.sqrt(entry.count) * (0.35 + hsl.s * 1.65) * Math.max(0.25, lWeight);
          candidates.push({
            hsl,
            hex: hslToHex(hsl.h, Math.min(0.95, Math.max(0.15, hsl.s)), Math.max(0.42, Math.min(0.75, hsl.l))),
            score,
          });
        }

        candidates.sort((a, b) => b.score - a.score);

        // Pick up to 5 visually distinct swatches (min 28° hue separation)
        const picked = [];
        for (const c of candidates) {
          if (picked.length >= 5) break;
          const tooClose = picked.some(p =>
            hueDistance(p.hsl.h, c.hsl.h) < 28 && Math.abs(p.hsl.l - c.hsl.l) < 0.18
          );
          if (!tooClose) picked.push(c);
        }
        // Top up if cover had very narrow hue range
        for (const c of candidates) {
          if (picked.length >= 5) break;
          if (!picked.includes(c)) picked.push(c);
        }

        const primary = picked[0];
        const secondary = picked.find((p, i) => i > 0 && hueDistance(p.hsl.h, primary.hsl.h) >= 32) || picked[1] || null;

        const palette = buildPaletteFromAccent(primary.hex, secondary?.hex || null);
        resolve({
          ...palette,
          swatches: picked.map(p => p.hex),
        });
      } catch (e) {
        console.warn('[Palette] Extraction failed:', e);
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
