// ═══════════════════════════════════════════════════════════════
// Thumbnail 9:16 Studio Utilities
// - Non-destructive schema & safe backward-compatible merge
// - Aesthetic simulated bass-peak spectrum (bars / wave / oscilloscope)
// - Canvas 2D rendering: Giant Hook Title, Pill Badge, PNG Stickers
//   with cached crisp white sticker outline & drop shadow
// - Native bounding box measurement for WYSIWYG overlay
// - YouTube-safe (< 2 MB) JPG / PNG encoder
// ═══════════════════════════════════════════════════════════════

const W = 1080;
const H = 1920;
const CX = W / 2;
const NUM_BARS_EQ = 120;
const HALF_BARS_EQ = NUM_BARS_EQ / 2;

export const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024; // 2 MB YouTube limit

export const DEFAULT_THUMBNAIL = {
  // Scene freeze & EQ
  freezeMode: 'simulated',      // 'simulated' | 'timestamp'
  eqIntensity: 0.85,            // 0.25 .. 1.4
  eqSeed: 1,                    // 1 .. 5 aesthetic profile
  timestamp: null,              // seconds into audio (null = auto)
  discAngle: 0,                 // degrees (-180 .. 180)
  hideCard: false,              // hide info card on thumbnail only
  vinylOffsetY: 0,              // non-destructive vertical offset (-300 .. +300 px)

  // Giant Hook Title (upper third)
  titleEnabled: true,
  titleText: '',
  titleX: CX,
  titleY: 265,
  titleFontSize: 96,
  titleLineHeight: 1.06,
  titleFont: "'Outfit', sans-serif",
  titleUppercase: true,
  titleGradient: true,          // white -> accentColor vertical gradient
  titleColor: '#ffffff',
  titleStrokeWidth: 16,
  titleMaxWidth: 960,

  // Pill Badge (subtitle)
  badgeEnabled: true,
  badgeText: '',
  badgeX: CX,
  badgeY: 435,
  badgeFontSize: 34,
  badgeColor: '',               // empty = follows config.accentColor

  // Stickers / Badges PNG (max 2)
  stickers: [],

  // Export
  exportFormat: 'jpg',          // 'jpg' | 'png'
  autoExportWithVideo: false,   // also write <video_name>_thumb.jpg alongside video
};

export function createDefaultSticker(partial = {}, index = 0) {
  return {
    id: partial.id || `sticker-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: partial.name || `Sticker ${index + 1}`,
    filePath: partial.filePath || null,
    x: typeof partial.x === 'number' ? partial.x : (index === 0 ? 855 : 225),
    y: typeof partial.y === 'number' ? partial.y : (index === 0 ? 590 : 590),
    size: typeof partial.size === 'number' ? partial.size : 220,
    rotation: typeof partial.rotation === 'number' ? partial.rotation : (index === 0 ? 9 : -9),
    outlineWidth: typeof partial.outlineWidth === 'number' ? partial.outlineWidth : 12,
    outlineColor: partial.outlineColor || '#ffffff',
  };
}

/**
 * Safely merges a saved project's thumbnail config with defaults,
 * guaranteeing backward compatibility with v1-v6 .json files.
 */
export function mergeThumbnailConfig(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_THUMBNAIL, stickers: [] };
  }
  const stickers = Array.isArray(raw.stickers)
    ? raw.stickers.slice(0, 2).map((s, idx) => createDefaultSticker(s || {}, idx))
    : [];
  return {
    ...DEFAULT_THUMBNAIL,
    ...raw,
    stickers,
  };
}

// ── Color helpers ──
function hexToRgb(hex) {
  if (typeof hex !== 'string') return { r: 167, g: 139, b: 250 };
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return { r, g, b };
  } else if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return { r, g, b };
  }
  return { r: 167, g: 139, b: 250 };
}

function contrastInk(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.56 ? '#0a0a12' : '#ffffff';
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// ═══════════════════════════════════════════════
// AESTHETIC SIMULATED BASS-PEAK SPECTRUM
// ═══════════════════════════════════════════════

/**
 * Generates a deterministic, punchy circular EQ profile compatible with all
 * 3 equalizer styles (bars, wave, oscilloscope) and vinyl/blob glow.
 */
export function buildSimulatedSpectrum(intensity = 0.85, seed = 1) {
  const amp = clamp(Number(intensity) || 0.85, 0.15, 1.5);
  const s = Number(seed) || 1;
  const eqLevels = new Float32Array(HALF_BARS_EQ);

  for (let m = 0; m < HALF_BARS_EQ; m++) {
    const t = m / (HALF_BARS_EQ - 1); // 0 = bass, 1 = highs
    // Multi-lobe musical envelope: bold sub-bass drop + warm mids + shimmering highs
    const bassLobe = Math.exp(-Math.pow((t - 0.08) / 0.18, 2)) * 0.96;
    const midLobe  = Math.exp(-Math.pow((t - 0.42) / 0.22, 2)) * 0.64;
    const highLobe = Math.exp(-Math.pow((t - 0.78) / 0.16, 2)) * 0.36;

    // Rhythmic harmonics for visual texture (deterministic from seed)
    const ripple =
      0.5 +
      0.28 * Math.sin(t * 22 + s * 1.7) +
      0.16 * Math.cos(t * 47 + s * 3.1) +
      0.10 * Math.sin(t * 83 + s * 0.9);

    const raw = (bassLobe + midLobe + highLobe) * (0.58 + 0.48 * clamp(ripple, 0, 1));
    eqLevels[m] = clamp(raw * amp, 0.03, 1.0);
  }

  // Peak dots hover crisply just above strong bars
  const peakDots = new Array(NUM_BARS_EQ);
  for (let i = 0; i < NUM_BARS_EQ; i++) {
    const mirrorI = i < HALF_BARS_EQ ? i : NUM_BARS_EQ - 1 - i;
    const val = eqLevels[mirrorI];
    const barH = val * 128;
    const hover = val > 0.22 ? 6 + ((i * 7 + s * 13) % 10) : 0;
    peakDots[i] = { height: barH + hover, vel: 0 };
  }

  // Smooth harmonic waveform for oscilloscope ring
  const timeDomainData = new Float32Array(128);
  for (let i = 0; i < 128; i++) {
    const phase = (i / 128) * Math.PI * 2;
    const w =
      0.55 * Math.sin(phase * 6 + s * 0.8) +
      0.28 * Math.sin(phase * 12 - s * 1.3) +
      0.17 * Math.cos(phase * 18 + s * 2.1);
    timeDomainData[i] = clamp(0.5 + w * 0.34 * amp, 0.05, 0.95);
  }

  return {
    bands: {
      bass: clamp(0.66 * amp, 0, 1),
      mid: clamp(0.48 * amp, 0, 1),
      treble: clamp(0.34 * amp, 0, 1),
    },
    eqLevels,
    peakDots,
    timeDomainData,
    eqKickPunch: clamp(0.42 * amp, 0, 0.85),
  };
}

/**
 * Converts a real OfflineAudioFFT sample (bands, freqData, timeData) into
 * the exact frozen snapshot structure consumed by CanvasRenderer in thumbnail mode.
 */
export function buildSnapshotFromFftSample(sample, eqPunch = 1.0) {
  if (!sample) return null;
  const { bands, freqData, timeData } = sample;
  const eqLevels = new Float32Array(HALF_BARS_EQ);
  const eqRaw = new Float32Array(HALF_BARS_EQ);
  const len = freqData?.length || 128;
  const binHz = freqData?.binHz || 21.533;
  const fMin = 35;
  const fMax = Math.min(8500, (len - 1) * binHz);
  const logRatio = Math.log(Math.max(2, fMax / fMin));

  const gate = 0.10 + (eqPunch - 1) * 0.03;
  const invGate = 1 / Math.max(0.5, 1 - gate);
  const exp = 1.35 + eqPunch * 0.65;
  const gainBoost = 1.25 + eqPunch * 0.25;
  const kickPunch = clamp((bands?.bass || 0) * 0.65 * eqPunch, 0, 0.85);

  for (let m = 0; m < HALF_BARS_EQ; m++) {
    const f0 = fMin * Math.exp((m / HALF_BARS_EQ) * logRatio);
    const f1 = fMin * Math.exp(((m + 1) / HALF_BARS_EQ) * logRatio);
    const b0 = Math.max(1, Math.floor(f0 / binHz));
    const b1 = Math.max(b0, Math.min(len - 1, Math.ceil(f1 / binHz)));
    let sum = 0;
    let peak = 0;
    const count = b1 - b0 + 1;
    for (let b = b0; b <= b1; b++) {
      const v = freqData[b] || 0;
      sum += v;
      if (v > peak) peak = v;
    }
    const rawBand = peak * 0.65 + (sum / count) * 0.35;
    const t = m / (HALF_BARS_EQ - 1);
    const tilted = Math.min(1, rawBand * (0.86 + 0.38 * t));
    const gated = Math.max(0, (tilted - gate) * invGate);
    let shaped = Math.min(1, Math.pow(gated, exp) * gainBoost);
    if (m < 18 && kickPunch > 0.02) {
      shaped = Math.min(1, shaped + kickPunch * 0.28 * (1 - m / 18));
    }
    eqRaw[m] = shaped;
  }

  for (let m = 0; m < HALF_BARS_EQ; m++) {
    const prev = eqRaw[m > 0 ? m - 1 : 0];
    const curr = eqRaw[m];
    const next = eqRaw[m < HALF_BARS_EQ - 1 ? m + 1 : HALF_BARS_EQ - 1];
    eqLevels[m] = prev * 0.18 + curr * 0.64 + next * 0.18;
  }

  const peakDots = new Array(NUM_BARS_EQ);
  for (let i = 0; i < NUM_BARS_EQ; i++) {
    const mirrorI = i < HALF_BARS_EQ ? i : NUM_BARS_EQ - 1 - i;
    const val = eqLevels[mirrorI];
    peakDots[i] = { height: val * 128 + (val > 0.2 ? 7 : 0), vel: 0 };
  }

  const td = new Float32Array(timeData?.length || 128);
  if (timeData) td.set(timeData);
  else td.fill(0.5);

  return {
    bands: {
      bass: bands?.bass || 0,
      mid: bands?.mid || 0,
      treble: bands?.treble || 0,
    },
    eqLevels,
    peakDots,
    timeDomainData: td,
    eqKickPunch: kickPunch,
  };
}

// ═══════════════════════════════════════════════
// TEXT WRAPPING & MEASUREMENT
// ═══════════════════════════════════════════════

function wrapTitleLines(ctx, rawText, maxWidth) {
  const paragraphs = String(rawText || '').split('\n');
  const lines = [];
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let cur = '';
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

// Shared tiny measurement context for WYSIWYG overlay bounding boxes
let _measureCtx = null;
function getMeasureCtx() {
  if (!_measureCtx && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 4;
    c.height = 4;
    _measureCtx = c.getContext('2d');
  }
  return _measureCtx;
}

/**
 * Computes native 1080×1920 bounding boxes for thumbnail WYSIWYG elements.
 */
export function measureThumbnailBoxes(config, stickerSizes = {}) {
  const thumb = mergeThumbnailConfig(config?.thumbnail);
  const ctx = getMeasureCtx();
  const boxes = { title: null, badge: null, stickers: [] };

  if (thumb.titleEnabled && (thumb.titleText || '').trim()) {
    const fontSize = thumb.titleFontSize || 96;
    const lineH = fontSize * (thumb.titleLineHeight || 1.06);
    const font = thumb.titleFont || "'Outfit', sans-serif";
    const display = thumb.titleUppercase !== false
      ? thumb.titleText.trim().toUpperCase()
      : thumb.titleText.trim();
    let maxW = 420;
    let lineCount = 1;
    if (ctx) {
      ctx.font = `900 ${fontSize}px ${font}`;
      const lines = wrapTitleLines(ctx, display, thumb.titleMaxWidth || 960);
      lineCount = Math.max(1, lines.length);
      maxW = Math.max(240, ...lines.map(l => ctx.measureText(l).width));
    }
    const padX = 28 + (thumb.titleStrokeWidth || 16) * 0.6;
    const padY = 18;
    const w = Math.min(W - 40, maxW + padX * 2);
    const h = lineCount * lineH + padY * 2;
    const cx = thumb.titleX ?? CX;
    const cy = thumb.titleY ?? 265;
    boxes.title = { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy };
  }

  if (thumb.badgeEnabled && (thumb.badgeText || '').trim()) {
    const fontSize = thumb.badgeFontSize || 34;
    const font = thumb.titleFont || "'Outfit', sans-serif";
    const display = thumb.badgeText.trim().toUpperCase();
    let textW = display.length * fontSize * 0.62;
    if (ctx) {
      ctx.font = `900 ${fontSize}px ${font}`;
      textW = ctx.measureText(display).width;
    }
    const padX = Math.round(fontSize * 0.95);
    const padY = Math.round(fontSize * 0.42);
    const w = Math.min(W - 80, textW + padX * 2);
    const h = fontSize + padY * 2;
    const cx = thumb.badgeX ?? CX;
    const cy = thumb.badgeY ?? 435;
    boxes.badge = { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy };
  }

  (thumb.stickers || []).forEach((st, idx) => {
    const size = clamp(st.size ?? 220, 60, 600);
    const dims = stickerSizes[st.id];
    let drawW = size;
    let drawH = size;
    if (dims && dims.w > 0 && dims.h > 0) {
      const ratio = dims.w / dims.h;
      if (ratio >= 1) {
        drawW = size;
        drawH = size / ratio;
      } else {
        drawH = size;
        drawW = size * ratio;
      }
    }
    const pad = Math.max(0, st.outlineWidth ?? 12);
    const w = drawW + pad * 2;
    const h = drawH + pad * 2;
    const cx = st.x ?? (idx === 0 ? 855 : 225);
    const cy = st.y ?? 590;
    boxes.stickers.push({ id: st.id, index: idx, x: cx - w / 2, y: cy - h / 2, w, h, cx, cy, rotation: st.rotation ?? 0 });
  });

  return boxes;
}

// ═══════════════════════════════════════════════
// STICKER OUTLINE OFFSCREEN CACHE (ZERO PER-FRAME COST)
// ═══════════════════════════════════════════════

function getOutlinedStickerEntry(sticker, img, cache) {
  const size = clamp(sticker.size ?? 220, 60, 600);
  const outlineWidth = clamp(Math.round(sticker.outlineWidth ?? 12), 0, 30);
  const outlineColor = sticker.outlineColor || '#ffffff';

  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return null;

  const ratio = natW / natH;
  const drawW = ratio >= 1 ? size : size * ratio;
  const drawH = ratio >= 1 ? size / ratio : size;
  const key = `${sticker.id}|${img.src}|${Math.round(drawW)}|${Math.round(drawH)}|${outlineWidth}|${outlineColor}`;

  const existing = cache.get(sticker.id);
  if (existing && existing.key === key) return existing;

  const pad = outlineWidth + 4;
  const cw = Math.ceil(drawW) + pad * 2;
  const ch = Math.ceil(drawH) + pad * 2;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = cw;
  outCanvas.height = ch;
  const outCtx = outCanvas.getContext('2d');

  if (outlineWidth > 0) {
    // Build smooth dilated silhouette via multi-angle alpha stamps + source-in tint
    const silCanvas = document.createElement('canvas');
    silCanvas.width = cw;
    silCanvas.height = ch;
    const silCtx = silCanvas.getContext('2d');

    const rings = outlineWidth > 10 ? [outlineWidth * 0.55, outlineWidth] : [outlineWidth];
    const steps = 24;
    for (const rad of rings) {
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        silCtx.drawImage(
          img,
          pad + Math.cos(a) * rad,
          pad + Math.sin(a) * rad,
          drawW,
          drawH
        );
      }
    }
    silCtx.globalCompositeOperation = 'source-in';
    silCtx.fillStyle = outlineColor;
    silCtx.fillRect(0, 0, cw, ch);

    outCtx.drawImage(silCanvas, 0, 0);
  }

  outCtx.drawImage(img, pad, pad, drawW, drawH);

  const entry = { key, canvas: outCanvas, pad, drawW, drawH };
  cache.set(sticker.id, entry);
  return entry;
}

// ═══════════════════════════════════════════════
// CANVAS 2D THUMBNAIL LAYERS RENDERER
// ═══════════════════════════════════════════════

export function drawThumbnailLayers(ctx, config, stickerImages = {}, stickerCache = new Map()) {
  const thumb = mergeThumbnailConfig(config?.thumbnail);
  const accent = config?.accentColor || '#a78bfa';

  // ── 1. STICKERS (drawn underneath title/badge so text always remains king) ──
  const stickers = thumb.stickers || [];
  // Prune stale cache entries
  if (stickerCache.size > stickers.length) {
    const activeIds = new Set(stickers.map(s => s.id));
    for (const k of stickerCache.keys()) {
      if (!activeIds.has(k)) stickerCache.delete(k);
    }
  }

  for (let i = 0; i < stickers.length; i++) {
    const st = stickers[i];
    const img = stickerImages[st.id];
    if (!img || !img.complete || !img.naturalWidth) continue;
    const entry = getOutlinedStickerEntry(st, img, stickerCache);
    if (!entry) continue;

    ctx.save();
    ctx.translate(st.x ?? (i === 0 ? 855 : 225), st.y ?? 590);
    ctx.rotate(((st.rotation ?? 0) * Math.PI) / 180);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 12;
    ctx.drawImage(
      entry.canvas,
      -(entry.drawW / 2 + entry.pad),
      -(entry.drawH / 2 + entry.pad)
    );
    ctx.restore();
  }

  // ── 2. GIANT HOOK TITLE (upper third) ──
  if (thumb.titleEnabled && (thumb.titleText || '').trim()) {
    const display = thumb.titleUppercase !== false
      ? thumb.titleText.trim().toUpperCase()
      : thumb.titleText.trim();
    const fontSize = clamp(thumb.titleFontSize || 96, 36, 170);
    const lineH = fontSize * clamp(thumb.titleLineHeight || 1.06, 0.85, 1.5);
    const font = thumb.titleFont || "'Outfit', sans-serif";
    const strokeW = clamp(thumb.titleStrokeWidth ?? 16, 0, 36);
    const tx = thumb.titleX ?? CX;
    const ty = thumb.titleY ?? 265;

    ctx.save();
    ctx.font = `900 ${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    const lines = wrapTitleLines(ctx, display, thumb.titleMaxWidth || 960);
    const startY = ty - ((lines.length - 1) * lineH) / 2;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const ly = startY + i * lineH;

      // Pass 1: Heavy drop shadow + thick black outer contour
      if (strokeW > 0) {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.92)';
        ctx.shadowBlur = Math.round(fontSize * 0.28);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = Math.round(fontSize * 0.11);
        ctx.strokeStyle = '#05050a';
        ctx.lineWidth = strokeW;
        ctx.strokeText(line, tx, ly);
        // Clean second pass without shadow blur so outline edges stay razor-sharp
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.strokeText(line, tx, ly);
        ctx.restore();
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
        ctx.shadowBlur = Math.round(fontSize * 0.24);
        ctx.shadowOffsetY = Math.round(fontSize * 0.09);
      }

      // Pass 2: High-impact fill (White -> Accent vertical gradient or solid color)
      if (thumb.titleGradient !== false) {
        const grad = ctx.createLinearGradient(0, ly - fontSize * 0.46, 0, ly + fontSize * 0.48);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.32, '#ffffff');
        grad.addColorStop(1, accent);
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = thumb.titleColor || '#ffffff';
      }
      ctx.fillText(line, tx, ly);
    }

    ctx.restore();
  }

  // ── 3. PILL BADGE (subtitle) ──
  if (thumb.badgeEnabled && (thumb.badgeText || '').trim()) {
    const display = thumb.badgeText.trim().toUpperCase();
    const fontSize = clamp(thumb.badgeFontSize || 34, 18, 68);
    const font = thumb.titleFont || "'Outfit', sans-serif";
    const pillColor = thumb.badgeColor || accent;
    const bx = thumb.badgeX ?? CX;
    const by = thumb.badgeY ?? 435;

    ctx.save();
    ctx.font = `900 ${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const textW = ctx.measureText(display).width;
    const padX = Math.round(fontSize * 0.95);
    const padY = Math.round(fontSize * 0.42);
    const bw = Math.min(W - 80, textW + padX * 2);
    const bh = fontSize + padY * 2;
    const radius = bh / 2;
    const x0 = bx - bw / 2;
    const y0 = by - bh / 2;

    // Pill shadow + subtle accent glow
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = pillColor;
    ctx.beginPath();
    ctx.roundRect(x0, y0, bw, bh, radius);
    ctx.fill();
    ctx.restore();

    // Crisp outer dark border so pill detaches on bright artwork
    ctx.beginPath();
    ctx.roundRect(x0, y0, bw, bh, radius);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Inner bright rim highlight
    ctx.beginPath();
    ctx.roundRect(x0 + 2.5, y0 + 2.5, bw - 5, bh - 5, Math.max(4, radius - 2.5));
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Auto-contrasted label text
    ctx.fillStyle = contrastInk(pillColor);
    ctx.fillText(display, bx, by + 1, bw - padX);
    ctx.restore();
  }
}

// ═══════════════════════════════════════════════
// HIGH-QUALITY EXPORT ENCODER (< 2 MB FOR YOUTUBE)
// ═══════════════════════════════════════════════

function blobToArrayBufferSafe(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Impossible de lire le blob miniature'));
    reader.readAsArrayBuffer(blob);
  });
}

function canvasToBlobAsync(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('Échec de l’encodage Canvas'));
      resolve(blob);
    }, mime, quality);
  });
}

/**
 * Encodes the 1080×1920 canvas into JPG (auto-tuned quality to stay under 2 MB)
 * or PNG, returning { arrayBuffer, bytes, format, quality, underLimit }.
 */
export async function encodeThumbnailCanvas(canvas, format = 'jpg', maxBytes = MAX_THUMBNAIL_BYTES) {
  const fmt = format === 'png' ? 'png' : 'jpg';

  if (fmt === 'png') {
    const blob = await canvasToBlobAsync(canvas, 'image/png', 1.0);
    const arrayBuffer = await blobToArrayBufferSafe(blob);
    return {
      arrayBuffer,
      bytes: blob.size,
      format: 'png',
      quality: 1.0,
      underLimit: blob.size <= maxBytes,
    };
  }

  // JPG: start near-lossless (0.93) and step down only if above 2 MB
  const steps = [0.93, 0.89, 0.84, 0.78, 0.72, 0.65, 0.58];
  let chosenBlob = null;
  let chosenQ = steps[0];
  for (const q of steps) {
    const blob = await canvasToBlobAsync(canvas, 'image/jpeg', q);
    chosenBlob = blob;
    chosenQ = q;
    if (blob.size <= maxBytes) break;
  }

  const arrayBuffer = await blobToArrayBufferSafe(chosenBlob);
  return {
    arrayBuffer,
    bytes: chosenBlob.size,
    format: 'jpg',
    quality: chosenQ,
    underLimit: chosenBlob.size <= maxBytes,
  };
}

export function formatBytesCompact(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

function sanitizeFilenamePart(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Builds the canonical filename stem: `jeu_morceau` (Windows & FFmpeg safe).
 */
export function buildProjectBaseName(cfg = {}) {
  const game = sanitizeFilenamePart(cfg?.gameName);
  const track = sanitizeFilenamePart(cfg?.trackTitle);
  if (game && track) return `${game}_${track}`;
  return game || track || 'vgm_vinyl';
}
