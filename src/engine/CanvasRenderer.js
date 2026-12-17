// ═══════════════════════════════════════════════════════════════
// VGM Vinyl Creator — Mono-Canvas Renderer
// Everything drawn on a single 1080×1920 canvas.
// This canvas IS the export target — what you see is what you get.
// ═══════════════════════════════════════════════════════════════

import { getSubtitleTiming, getEffectiveExportDuration, isVoiceSyncActive } from './timelineUtils';
import { mergeThumbnailConfig, buildSimulatedSpectrum, drawThumbnailLayers } from './thumbnailUtils';

const W = 1080;
const H = 1920;
const CX = W / 2;
const CY_VINYL = H * 0.32;
const VINYL_RADIUS = 340;
const LABEL_RATIO = 0.36;
const GROOVE_COUNT = 55;
const NUM_BLOB_POINTS = 10;
const NUM_PARTICLES = 80;
const CARD_H = 340;
const CARD_W = W;
const CARD_THUMB_SIZE = 200;

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  canvas.width = W;
  canvas.height = H;

  // ── State ──
  let rotation = 0;
  let time = 0;
  let bands = { bass: 0, mid: 0, treble: 0 };
  let freqData = new Float32Array(128); // raw frequency bins for circular EQ
  let isPlaying = false;
  let coverImg = null;
  let gameImg = null;  // screenshot/artwork for the info card
  let bgImg = null;
  let watermarkImg = null;
  let bgVideo = null;
  let bgType = 'none'; // 'none' | 'image' | 'video'
  let gameplayVideo = null; // gameplay footage for corner window
  let brollMediaMap = {};   // { [insertId]: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement }
  let ttsSync = null;       // ElevenLabs parsed word-level alignment
  let ttsAudioEl = null;    // Live preview HTMLAudioElement for sample-accurate zero-drift voice sync

  // ── Thumbnail 9:16 Studio state (zero overhead when thumbnailMode is false) ──
  let thumbnailMode = false;
  let inThumbRender = false;
  let thumbAudioSnapshot = null;
  let thumbSimCacheKey = '';
  let thumbSimSnapshot = null;
  let thumbStickerImages = {};
  const thumbStickerCache = new Map();

  // Offscreen canvases for blur & caching
  const bgOffscreen = document.createElement('canvas');
  bgOffscreen.width = 540;
  bgOffscreen.height = 960;
  const bgCtx = bgOffscreen.getContext('2d');

  // Half-res filtered buffer for video backgrounds (~4x faster than full-res blur)
  const bgBlurOffscreen = document.createElement('canvas');
  bgBlurOffscreen.width = 540;
  bgBlurOffscreen.height = 960;
  const bgBlurCtx = bgBlurOffscreen.getContext('2d');

  // Full-res cached background for static images (avoids running blur(60px) 60 times/sec)
  const bgImageCache = document.createElement('canvas');
  bgImageCache.width = W;
  bgImageCache.height = H;
  const bgImageCacheCtx = bgImageCache.getContext('2d');
  let bgImageCacheKey = '';

  // Pre-rendered static scanlines overlay (replaces 640 fillRect calls per frame)
  const scanlinesCanvas = document.createElement('canvas');
  scanlinesCanvas.width = W;
  scanlinesCanvas.height = H;
  const scanlinesCtx = scanlinesCanvas.getContext('2d');
  scanlinesCtx.fillStyle = 'rgba(0, 0, 0, 0.04)';
  for (let y = 0; y < H; y += 3) {
    scanlinesCtx.fillRect(0, y, W, 1);
  }

  // Config
  let config = {
    trackTitle: 'Track Title',
    artist: 'Artist',
    gameName: 'Game Name',
    accentColor: '#a78bfa',
    secondaryColor: '#f472b6',
    showParticles: true,
    showBlob: true,
    showEqualizer: true,
    showGameplay: true,
    showScanlines: true,
  };

  // ── Blob points ──
  const blobPoints = Array.from({ length: NUM_BLOB_POINTS }, (_, i) => ({
    angle: (i / NUM_BLOB_POINTS) * Math.PI * 2,
    radius: 160,
    velocity: 0,
    baseOffset: Math.random() * Math.PI * 2,
  }));

  // ── Particles ──
  const particles = Array.from({ length: NUM_PARTICLES }, () => spawnParticle());
  let burstParticles = []; // short-lived beat-burst particles

  function spawnParticle() {
    return {
      x: Math.random() * W,
      y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.4,
      vy: -Math.random() * 0.6 - 0.3,
      size: Math.random() * 3 + 0.8,
      opacity: Math.random() * 0.4 + 0.1,
      phase: Math.random() * Math.PI * 2,
    };
  }

  // ── Intro animation state ──
  let introProgress = 0;
  const INTRO_DURATION = 0.28; // snappy pop-in at t=0 (bright from frame 0)
  let startTime = null;
  let cardProgress = 0;       // separate progress for card — starts after hook ends
  const CARD_ANIM_DURATION = 0.35;

  // ── Fade state (for export) ──
  let fadeAlpha = 0; // 0 = fully visible, 1 = fully black
  let fadeMode = 'none'; // 'in' | 'out' | 'hold-black' | 'none'
  let fadeStart = 0;
  let fadeDuration = 1.2;
  const FADE_DURATION = 1.2;

  // ── Hook→Card transition flash ──
  let hookTransitionTime = null; // set once when hook ends
  const HOOK_TRANSITION_DUR = 0.6;

  // ── Beat flash state ──
  let beatFlash = 0; // 0-1, decays each frame

  // ── Beat-sync auto effects queue ──
  let beatSyncQueue = [];

  // ── Vinyl intro glitch ──
  let introGlitchFired = false;

  // ── Setters ──
  let audioCurrentTime = 0;
  let audioDuration = 0;
  let timeDomainData = new Float32Array(128).fill(0.5);
  function setBands(b) { bands = b; }
  function setFreqData(d) { freqData = d; }
  function setTimeDomainData(d) { timeDomainData = d; }
  function setAudioTime(current, total) { audioCurrentTime = current; audioDuration = total; }
  function setPlaying(p) {
    // Ignore React preview-state sync while offline export owns the simulation clock
    if (offlineMode) return;
    if (p && !isPlaying) {
      startTime = null;
      introGlitchFired = false;
    }
    isPlaying = p;
  }
  function setConfig(c) { config = { ...config, ...c }; }

  function setGameplayVideo(videoEl) {
    gameplayVideo = videoEl;
  }

  function setCoverArt(src) {
    if (!src) {
      coverImg = null;
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { coverImg = img; resolve(img); };
      img.onerror = () => { resolve(null); };
      img.src = src;
    });
  }

  function setBackground(src, type) {
    bgType = type;
    bgImageCacheKey = '';
    if (type === 'image') {
      bgVideo = null;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { bgImg = img; bgImageCacheKey = ''; };
      img.src = src;
    } else if (type === 'video') {
      bgImg = null;
      // video element created externally, passed in
    } else if (type === 'color') {
      bgImg = null;
      bgVideo = null;
    } else {
      bgImg = null;
      bgVideo = null;
      bgType = 'none';
    }
  }

  function setBackgroundVideo(videoEl) {
    bgVideo = videoEl;
    bgType = 'video';
    bgImageCacheKey = '';
  }

  function setGameImage(src) {
    if (!src) { gameImg = null; return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { gameImg = img; };
    img.src = src;
  }

  function setWatermark(src) {
    if (!src) { watermarkImg = null; return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { watermarkImg = img; };
    img.src = src;
  }

  function setBrollMedia(map) {
    brollMediaMap = map || {};
  }

  function setTtsSync(sync) {
    ttsSync = sync || null;
  }

  function setTtsAudioElement(el) {
    ttsAudioEl = el || null;
  }

  function setThumbnailMode(enabled) {
    thumbnailMode = Boolean(enabled);
  }

  function setThumbnailAudioSnapshot(snapshot) {
    thumbAudioSnapshot = snapshot || null;
  }

  function setThumbnailStickers(map) {
    thumbStickerImages = map || {};
  }

  function startFadeIn(durationSec = FADE_DURATION) {
    if (!durationSec || durationSec <= 0) {
      fadeMode = 'none';
      fadeAlpha = 0;
      return;
    }
    fadeMode = 'in';
    fadeStart = time;
    fadeDuration = durationSec;
    fadeAlpha = 1;
  }
  function startFadeOut(durationSec = FADE_DURATION) {
    if (!durationSec || durationSec <= 0) return;
    fadeMode = 'out';
    fadeStart = time;
    fadeDuration = durationSec;
    fadeAlpha = 0;
  }
  function resetFade() {
    fadeMode = 'none';
    fadeAlpha = 0;
  }
  function triggerBeat(intensity) {
    const mult = 1.6 * (config.beatIntensity ?? 1.0);
    beatFlash = Math.min(1, (intensity || 0.8) * mult);

    // Burst particles from vinyl center
    if (config.showParticles) {
      const cx = config.vinylX ?? CX;
      const cy = config.vinylY ?? H * 0.38;
      const count = Math.floor(8 + intensity * 18);
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 2 + Math.random() * 5 * intensity;
        burstParticles.push({
          x: cx, y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 1,
          size: Math.random() * 3 + 1,
          life: 1.0,
          decay: 0.03 + Math.random() * 0.04,
        });
      }
    }
  }

  function triggerBeatSyncEffect(type, duration) {
    beatSyncQueue.push({ type, startTime: time, duration: duration || 0.28 });
  }

  // ── Word-wrap text helper ──
  // Respects \n line breaks AND auto-wraps at maxWidth.
  // Returns the Y coordinate after the last drawn line.
  function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
    if (!text) return y;
    const paragraphs = String(text).split('\n');
    let curY = y;
    for (const para of paragraphs) {
      if (!para.trim()) { curY += lineHeight * 0.5; continue; }
      const words = para.split(' ');
      let line = '';
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && line) {
          ctx.fillText(line, x, curY);
          line = word;
          curY += lineHeight;
        } else {
          line = test;
        }
      }
      if (line) { ctx.fillText(line, x, curY); curY += lineHeight; }
    }
    return curY;
  }

  // ── Hex to RGBA helper (safe against shorthand/invalid values) ──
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

  function rgba(hex, alpha) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // ── Object-fit: cover helper for images and videos ──
  function drawImageCover(targetCtx, media, dx, dy, dw, dh) {
    const mw = media.videoWidth || media.naturalWidth || media.width;
    const mh = media.videoHeight || media.naturalHeight || media.height;
    if (!mw || !mh) return;
    const mAspect = mw / mh;
    const dAspect = dw / dh;
    let sx = 0, sy = 0, sw = mw, sh = mh;
    if (mAspect > dAspect) {
      sw = mh * dAspect;
      sx = (mw - sw) / 2;
    } else {
      sh = mw / dAspect;
      sy = (mh - sh) / 2;
    }
    targetCtx.drawImage(media, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  // ══════════════════════════════════════════
  // DRAW FUNCTIONS
  // ══════════════════════════════════════════

  function drawBackground() {
    const blurAmount = config.bgBlur ?? 60;
    const bgBrightness = config.bgBrightness ?? 0.3;

    // Draw blurred background from source
    const bgZoom = config.bgZoom ?? 1;
    const bgPanX = config.bgPanX ?? 0;
    const bgPanY = config.bgPanY ?? 0;
    const bgDrawW = (W + 80) * bgZoom;
    const bgDrawH = (H + 80) * bgZoom;
    const bgDrawX = -40 - (bgDrawW - W - 80) / 2 + bgPanX;
    const bgDrawY = -40 - (bgDrawH - H - 80) / 2 + bgPanY;

    if (bgType === 'color') {
      ctx.fillStyle = config.bgColor || '#0d0d1a';
      ctx.fillRect(0, 0, W, H);
    } else if (bgType === 'image' && bgImg) {
      // Cache static blurred background so blur(60px) runs ONLY when params/image change
      const cacheKey = `${bgImg.src}|${blurAmount}|${bgBrightness}|${bgZoom}|${bgPanX}|${bgPanY}`;
      if (bgImageCacheKey !== cacheKey) {
        bgCtx.clearRect(0, 0, 540, 960);
        drawImageCover(bgCtx, bgImg, 0, 0, 540, 960);
        bgImageCacheCtx.save();
        bgImageCacheCtx.fillStyle = '#06060c';
        bgImageCacheCtx.fillRect(0, 0, W, H);
        bgImageCacheCtx.filter = `blur(${blurAmount}px) brightness(${bgBrightness}) saturate(1.4)`;
        bgImageCacheCtx.drawImage(bgOffscreen, bgDrawX, bgDrawY, bgDrawW, bgDrawH);
        bgImageCacheCtx.filter = 'none';
        bgImageCacheCtx.restore();
        bgImageCacheKey = cacheKey;
      }
      ctx.drawImage(bgImageCache, 0, 0);
    } else if (bgType === 'video' && bgVideo && (!('readyState' in bgVideo) || bgVideo.readyState >= 2)) {
      // Blur at half-resolution (540×960) with cover aspect ratio (~4x faster than full-res blur)
      bgCtx.clearRect(0, 0, 540, 960);
      drawImageCover(bgCtx, bgVideo, 0, 0, 540, 960);
      bgBlurCtx.save();
      bgBlurCtx.fillStyle = '#06060c';
      bgBlurCtx.fillRect(0, 0, 540, 960);
      bgBlurCtx.filter = `blur(${blurAmount * 0.5}px) brightness(${bgBrightness}) saturate(1.4)`;
      bgBlurCtx.drawImage(bgOffscreen, -20, -20, 580, 1000);
      bgBlurCtx.filter = 'none';
      bgBlurCtx.restore();
      ctx.drawImage(bgBlurOffscreen, bgDrawX, bgDrawY, bgDrawW, bgDrawH);
    } else {
      // Default gradient background
      ctx.fillStyle = '#06060c';
      ctx.fillRect(0, 0, W, H);

      // Ambient glow from accent
      const g1 = ctx.createRadialGradient(W * 0.3, H * 0.2, 0, W * 0.3, H * 0.2, 600);
      g1.addColorStop(0, rgba(config.accentColor, 0.06));
      g1.addColorStop(1, 'transparent');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, W, H);

      const g2 = ctx.createRadialGradient(W * 0.7, H * 0.75, 0, W * 0.7, H * 0.75, 500);
      g2.addColorStop(0, rgba(config.secondaryColor, 0.04));
      g2.addColorStop(1, 'transparent');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W, H);
    }

    // Vignette overlay — always
    const vig = ctx.createRadialGradient(CX, H * 0.4, H * 0.15, CX, H * 0.4, H * 0.7);
    vig.addColorStop(0, 'rgba(6,6,12,0)');
    vig.addColorStop(0.7, 'rgba(6,6,12,0.3)');
    vig.addColorStop(1, 'rgba(6,6,12,0.85)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
  }

  function drawBlob() {
    if (!config.showBlob) return;

    const { bass, mid, treble } = bands;
    const energy = bass * 0.5 + mid * 0.3 + treble * 0.2;

    // Update blob points (framerate-independent; frozen deterministically in thumbnail mode)
    const activeBlobPts = inThumbRender
      ? blobPoints.map((p) => ({
          angle: p.angle,
          radius: 420
            + bass * 85 * Math.sin(1.2 + p.baseOffset)
            + mid * 48 * Math.cos(1.9 + p.baseOffset * 1.5)
            + treble * 24 * Math.sin(2.8 + p.baseOffset * 2.2),
        }))
      : blobPoints;

    if (!inThumbRender) {
      const frameScale = Math.min(dt * 60, 2.5);
      const damping = Math.pow(0.90, frameScale);
      blobPoints.forEach((p) => {
        const targetRadius = 420
          + bass * 90 * Math.sin(time * 1.8 + p.baseOffset)
          + mid * 55 * Math.cos(time * 2.5 + p.baseOffset * 1.5)
          + treble * 30 * Math.sin(time * 4 + p.baseOffset * 2.2);

        p.velocity = (p.velocity + (targetRadius - p.radius) * 0.05 * frameScale) * damping;
        p.radius += p.velocity * frameScale;
      });
    }

    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    // Draw 2 soft layered blobs (not 3 — less buildup)
    for (let layer = 1; layer >= 0; layer--) {
      const layerScale = 1 + layer * 0.1;
      const layerAlpha = 0.11 + energy * 0.08 - layer * 0.02;

      ctx.save();
      ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
      ctx.scale(layerScale, layerScale);

      // Build blob path
      ctx.beginPath();
      const pts = activeBlobPts;
      const n = pts.length;

      const firstX = Math.cos(pts[0].angle) * pts[0].radius;
      const firstY = Math.sin(pts[0].angle) * pts[0].radius;
      ctx.moveTo(firstX, firstY);

      for (let i = 0; i < n; i++) {
        const curr = pts[i];
        const next = pts[(i + 1) % n];
        const afterNext = pts[(i + 2) % n];

        const x1 = Math.cos(curr.angle) * curr.radius;
        const y1 = Math.sin(curr.angle) * curr.radius;
        const x2 = Math.cos(next.angle) * next.radius;
        const y2 = Math.sin(next.angle) * next.radius;
        const x3 = Math.cos(afterNext.angle) * afterNext.radius;
        const y3 = Math.sin(afterNext.angle) * afterNext.radius;

        const cpX = x2 - (x3 - x1) * 0.2;
        const cpY = y2 - (y3 - y1) * 0.2;

        ctx.quadraticCurveTo(cpX, cpY, x2, y2);
      }
      ctx.closePath();

      // Soft gradient — fades heavily from center outward
      const grad = ctx.createRadialGradient(0, 0, 120, 0, 0, 480);
      grad.addColorStop(0, rgba(config.accentColor, layerAlpha));
      grad.addColorStop(0.4, rgba(config.accentColor, layerAlpha * 0.65));
      grad.addColorStop(0.7, rgba(config.secondaryColor, layerAlpha * 0.3));
      grad.addColorStop(1, 'transparent');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.restore();
    }

    // Soft center glow
    if (energy > 0.03) {
      const vx = config.vinylX ?? CX;
      const vy = config.vinylY ?? CY_VINYL;
      const glow = ctx.createRadialGradient(vx, vy, 60, vx, vy, 350);
      glow.addColorStop(0, rgba(config.accentColor, energy * 0.20));
      glow.addColorStop(0.5, rgba(config.secondaryColor, energy * 0.09));
      glow.addColorStop(1, 'transparent');
      ctx.fillStyle = glow;
      ctx.fillRect(vx - 360, vy - 360, 720, 720);
    }

    ctx.restore();
  }

  function drawCoverInCircle(radius, scaleRatio = 1) {
    const coverZoom = config.coverZoom ?? 1;
    const coverPanX = (config.coverPanX ?? 0) * scaleRatio;
    const coverPanY = (config.coverPanY ?? 0) * scaleRatio;
    const drawSize = radius * 2 * coverZoom;
    const drawX = -drawSize / 2 + coverPanX;
    const drawY = -drawSize / 2 + coverPanY;
    drawImageCover(ctx, coverImg, drawX, drawY, drawSize, drawSize);
  }

  function drawDefaultLabel(labelR, subtitle = 'VINYL') {
    const labelGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, labelR);
    labelGrad.addColorStop(0, rgba(config.accentColor, 0.3));
    labelGrad.addColorStop(0.6, rgba(config.accentColor, 0.15));
    labelGrad.addColorStop(1, rgba(config.accentColor, 0.08));
    ctx.fillStyle = labelGrad;
    ctx.fill();
    ctx.strokeStyle = rgba(config.accentColor, 0.2);
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    ctx.rotate(-rotation);
    ctx.fillStyle = 'rgba(255,255,255,0.48)';
    ctx.font = `bold ${labelR * 0.25}px 'Outfit', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('VGM', 0, -labelR * 0.12);
    ctx.font = `${labelR * 0.15}px 'Outfit', sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillText(subtitle, 0, labelR * 0.16);
    ctx.restore();
  }

  // ── Precomputed deterministic vinyl splatter & galaxy stars (zero per-frame GC) ──
  const SPLATTER_MARKS = Array.from({ length: 42 }, (_, i) => {
    const golden = i * 2.3999632; // golden angle distribution
    const rNorm = 0.38 + ((i * 37) % 100) / 100 * 0.56;
    const lenNorm = 0.08 + ((i * 53) % 100) / 100 * 0.24;
    const widthNorm = 0.018 + ((i * 29) % 100) / 100 * 0.036;
    const kind = i % 5 === 0 ? 'white' : (i % 2 === 0 ? 'accent' : 'secondary');
    return { angle: golden, rNorm, lenNorm, widthNorm, kind };
  });

  const GALAXY_STARS = Array.from({ length: 64 }, (_, i) => {
    const angle = i * 2.3999632 + 0.5;
    const rNorm = 0.39 + ((i * 61 + 17) % 100) / 100 * 0.57;
    const size = 1.2 + ((i * 19) % 10) * 0.32;
    const bright = 0.45 + ((i * 23) % 10) * 0.055;
    const tint = i % 7 === 0 ? 'accent' : (i % 11 === 0 ? 'secondary' : 'white');
    return { angle, rNorm, size, bright, tint };
  });

  // ── Shared cartridge helpers (Floppy 3.5" & MiniDisc) ──
  function isSquareCartridgeStyle(style) {
    return style === 'floppy' || style === 'minidisc';
  }

  function getCartridgeMotion() {
    if (inThumbRender) {
      return { floatY: 0, tilt: 0, breath: 1, sheenPhase: 0.42 };
    }
    const floatY = Math.sin(time * 1.55) * 6;
    const tilt = Math.sin(time * 1.1) * 0.022; // gentle ~1.25° living sway
    const breath = 1 + bands.bass * 0.026 + eqKickPunch * 0.022;
    const sheenPhase = (time * 0.24) % 1;
    return { floatY, tilt, breath, sheenPhase };
  }

  function traceCartridgeOutline(half, chamfer, rad, inset = 0) {
    const h = half - inset;
    const ch = Math.max(6, chamfer - inset * 0.45);
    const rr = Math.max(3, rad - inset * 0.25);
    ctx.beginPath();
    ctx.moveTo(-h + rr, -h);
    ctx.lineTo(h - ch, -h);
    ctx.lineTo(h, -h + ch);
    ctx.lineTo(h, h - rr);
    ctx.arcTo(h, h, h - rr, h, rr);
    ctx.lineTo(-h + rr, h);
    ctx.arcTo(-h, h, -h, h - rr, rr);
    ctx.lineTo(-h, -h + rr);
    ctx.arcTo(-h, -h, -h + rr, -h, rr);
    ctx.closePath();
  }

  // Draws coverImg upright inside a rounded rectangle, respecting coverZoom / coverPanX / coverPanY
  function drawCoverInRect(rx, ry, rw, rh) {
    const coverZoom = config.coverZoom ?? 1;
    const coverPanX = (config.coverPanX ?? 0) * (rw / Math.max(VINYL_RADIUS * 0.8, 1));
    const coverPanY = (config.coverPanY ?? 0) * (rh / Math.max(VINYL_RADIUS * 0.8, 1));
    const drawW = rw * coverZoom;
    const drawH = rh * coverZoom;
    const drawX = rx - (drawW - rw) / 2 + coverPanX;
    const drawY = ry - (drawH - rh) / 2 + coverPanY;
    drawImageCover(ctx, coverImg, drawX, drawY, drawW, drawH);
  }

  function drawVinyl() {
    const { bass, mid } = bands;

    if (isPlaying) {
      const speed = config.vinylSpeed ?? 1;
      const frameScale = dt * 60;
      rotation += (0.012 + bass * 0.005) * speed * frameScale;
    }

    // Configurable values with defaults
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const vinylX = config.vinylX ?? CX;
    const vinylY = config.vinylY ?? CY_VINYL;
    const labelRatio = config.labelRatio ?? LABEL_RATIO;
    const discStyle = config.discStyle || 'vinyl';

    // Intro scale: bright & visible at frame 0 with snappy 0.28s pop-in (unless glitch vinylIntro is enabled)
    const introScale = config.vinylIntro
      ? easeOutBack(Math.min(introProgress / 0.8, 1))
      : 0.88 + 0.12 * easeOutBack(Math.min(introProgress, 1));
    const vinylScale = introScale;
    const r = vinylR;
    const labelR = r * labelRatio;
    const discAccent = (discStyle === 'vinyl-colored' && config.discColor)
      ? config.discColor
      : config.accentColor;

    ctx.save();
    ctx.translate(vinylX, vinylY);
    ctx.scale(vinylScale, vinylScale);

    // ── Outer glow (audio reactive — follows square cartridge contour for Floppy/MiniDisc, circle for discs) ──
    if (bass > 0.1 && !isSquareCartridgeStyle(discStyle)) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(discAccent, bass * 0.35);
      ctx.lineWidth = 4 + bass * 10;
      ctx.shadowColor = discAccent;
      ctx.shadowBlur = 30 + bass * 40;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.restore();
    }

    // ═══════════════════════════════════════════════════
    // STYLE: 3.5" FLOPPY DISK (upright rectangular cover sticker + sliding shutter + drive LED)
    // ═══════════════════════════════════════════════════
    if (discStyle === 'floppy') {
      const half = r * 0.96;
      const chamfer = r * 0.16;
      const rad = r * 0.055;
      const flAccent = config.accentColor || '#38bdf8';
      const motion = getCartridgeMotion();

      ctx.translate(0, motion.floatY);
      ctx.rotate(motion.tilt);
      ctx.scale(motion.breath, motion.breath);

      // Audio-reactive outer glow hugging the chamfered square floppy silhouette
      if (bass > 0.08) {
        ctx.save();
        traceCartridgeOutline(half + 4, chamfer + 1, rad + 2, 0);
        ctx.strokeStyle = rgba(flAccent, bass * 0.42);
        ctx.lineWidth = 4 + bass * 10;
        ctx.shadowColor = flAccent;
        ctx.shadowBlur = 28 + bass * 38;
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.restore();
      }

      // Plastic dark charcoal/navy 3.5" shell
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.68)';
      ctx.shadowBlur = 34;
      ctx.shadowOffsetY = 14;
      traceCartridgeOutline(half, chamfer, rad, 0);
      const bodyGrad = ctx.createLinearGradient(-half, -half, half, half);
      bodyGrad.addColorStop(0, '#232838');
      bodyGrad.addColorStop(0.5, '#151926');
      bodyGrad.addColorStop(1, '#0b0e17');
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.restore();

      // Subtle molded plastic bevel border + inner rim
      traceCartridgeOutline(half, chamfer, rad, 0);
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 3;
      ctx.stroke();
      traceCartridgeOutline(half, chamfer, rad, 5);
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Molded directional insert triangle & grip ridges top-left
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      const triX = -half + r * 0.14;
      const triY = -half + r * 0.12;
      ctx.beginPath();
      ctx.moveTo(triX, triY);
      ctx.lineTo(triX - 10, triY + 16);
      ctx.lineTo(triX + 10, triY + 16);
      ctx.closePath();
      ctx.fill();

      // Drive activity LED (pulses bright on audio kicks like a real PC-98 / Win95 floppy drive!)
      const ledOn = inThumbRender ? 0.85 : Math.min(1, bass * 1.15 + eqKickPunch * 1.2);
      const ledX = -half + r * 0.14;
      const ledY = -half + r * 0.34;
      ctx.beginPath();
      ctx.arc(ledX, ledY, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#090b10';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ledX, ledY, 4.8, 0, Math.PI * 2);
      ctx.fillStyle = ledOn > 0.25 ? flAccent : rgba(flAccent, 0.28);
      if (ledOn > 0.25) {
        ctx.shadowColor = flAccent;
        ctx.shadowBlur = 14 + ledOn * 14;
      }
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.restore();

      // Recessed metal shutter track bay
      const trackW = half * 1.26;
      const trackH = half * 0.56;
      const trackX = -half * 0.58;
      const trackY = -half + 2;
      ctx.save();
      roundRect(ctx, trackX, trackY, trackW, trackH, 8);
      ctx.fillStyle = '#0a0c14';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Subtle sliding metallic shutter (slides gently on strong bass beats!)
      const shutterKick = inThumbRender ? 0 : Math.min(18, eqKickPunch * 16 + Math.max(0, bass - 0.35) * 18);
      const shutW = half * 0.96;
      const shutH = trackH - 2;
      const shutX = trackX + (trackW - shutW) * 0.72 - shutterKick;
      const shutY = trackY;

      // Dark magnetic disk window revealed in track beneath shutter
      const slotX = trackX + trackW * 0.62;
      const slotW = shutW * 0.22;
      roundRect(ctx, slotX, shutY + shutH * 0.14, slotW, shutH * 0.72, 5);
      ctx.fillStyle = '#06070c';
      ctx.fill();
      // Subtle magnetic sheen lines inside window
      const magGrad = ctx.createLinearGradient(slotX, shutY, slotX + slotW, shutY + shutH);
      magGrad.addColorStop(0, 'rgba(255,255,255,0.03)');
      magGrad.addColorStop(0.5, rgba(flAccent, 0.22 + bass * 0.25));
      magGrad.addColorStop(1, 'rgba(255,255,255,0.03)');
      ctx.fillStyle = magGrad;
      ctx.fill();

      // Brushed metal shutter plate
      roundRect(ctx, shutX, shutY, shutW, shutH, 8);
      const mGrad = ctx.createLinearGradient(shutX, shutY, shutX + shutW, shutY + shutH);
      mGrad.addColorStop(0, '#94a3b8');
      mGrad.addColorStop(0.32, '#e2e8f0');
      mGrad.addColorStop(0.62, '#cbd5e1');
      mGrad.addColorStop(1, '#64748b');
      ctx.fillStyle = mGrad;
      ctx.fill();

      // Animated diagonal metallic sheen across shutter
      ctx.save();
      roundRect(ctx, shutX, shutY, shutW, shutH, 8);
      ctx.clip();
      const sPos = (motion.sheenPhase * 2.2 - 0.6) * shutW;
      const sGrad = ctx.createLinearGradient(shutX + sPos - 55, shutY, shutX + sPos + 55, shutY + shutH);
      sGrad.addColorStop(0, 'rgba(255,255,255,0)');
      sGrad.addColorStop(0.5, 'rgba(255,255,255,0.48)');
      sGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sGrad;
      ctx.fillRect(shutX, shutY, shutW, shutH);
      ctx.restore();

      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 2;
      roundRect(ctx, shutX, shutY, shutW, shutH, 8);
      ctx.stroke();

      // Shutter read/write aperture cutout
      roundRect(ctx, shutX + shutW * 0.62, shutY + shutH * 0.16, shutW * 0.22, shutH * 0.68, 5);
      ctx.fillStyle = '#090b12';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Embossed HD mark on metal shutter
      ctx.fillStyle = 'rgba(15,23,42,0.48)';
      ctx.font = `900 ${Math.round(r * 0.075)}px 'Space Mono', monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('3.5"', shutX + 16, shutY + shutH * 0.38);
      ctx.font = `700 ${Math.round(r * 0.055)}px 'Space Mono', monospace`;
      ctx.fillText('HIGH DENSITY', shutX + 16, shutY + shutH * 0.66);
      ctx.restore();

      // Write-protect & HD corner holes
      ctx.fillStyle = '#05060b';
      roundRect(ctx, -half + 18, half - 42, 20, 20, 3);
      ctx.fill();
      roundRect(ctx, half - 38, half - 42, 20, 20, 3);
      ctx.fill();

      // ── Large Rectangular Recessed Sticker Label (full upright cover art — ZERO spinning circle!) ──
      const lblW = half * 1.54;
      const lblH = half * 1.24;
      const lblX = -lblW / 2;
      const lblY = half - lblH - 6;
      const stripeH = Math.round(lblH * 0.17);

      ctx.save();
      roundRect(ctx, lblX, lblY, lblW, lblH, 12);
      ctx.fillStyle = '#f4f1ea';
      ctx.fill();
      ctx.clip();

      // Top colored header band on floppy sticker
      ctx.fillStyle = flAccent;
      ctx.fillRect(lblX, lblY, lblW, stripeH);
      ctx.fillStyle = contrastInkFor(flAccent);
      ctx.font = `900 ${Math.round(r * 0.08)}px 'Space Mono', monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('HD 1.44MB • VGM', lblX + 16, lblY + stripeH / 2 + 1);
      ctx.textAlign = 'right';
      ctx.fillText(config.gameYear || 'DOS', lblX + lblW - 16, lblY + stripeH / 2 + 1);

      // Cover art printed cleanly in the rectangular sticker body
      const artX = lblX;
      const artY = lblY + stripeH;
      const artW = lblW;
      const artH = lblH - stripeH;

      if (coverImg) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(artX, artY, artW, artH);
        ctx.clip();
        drawCoverInRect(artX, artY, artW, artH);
        // Subtle glossy paper sticker sheen
        const pSheen = ctx.createLinearGradient(artX, artY, artX + artW, artY + artH);
        pSheen.addColorStop(0, 'rgba(255,255,255,0.14)');
        pSheen.addColorStop(0.45, 'rgba(255,255,255,0)');
        pSheen.addColorStop(1, 'rgba(0,0,0,0.18)');
        ctx.fillStyle = pSheen;
        ctx.fillRect(artX, artY, artW, artH);
        ctx.restore();
      } else {
        // Classic ruled floppy paper sticker fallback
        ctx.strokeStyle = 'rgba(0,0,0,0.10)';
        ctx.lineWidth = 1.5;
        for (let ly = artY + 34; ly < lblY + lblH - 12; ly += 32) {
          ctx.beginPath();
          ctx.moveTo(lblX + 18, ly);
          ctx.lineTo(lblX + lblW - 18, ly);
          ctx.stroke();
        }
        ctx.fillStyle = '#18181b';
        ctx.font = `900 ${Math.round(r * 0.11)}px 'Space Mono', monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((config.gameName || 'VGM FLOPPY').toUpperCase().slice(0, 18), 0, artY + artH * 0.42);
        ctx.fillStyle = rgba(flAccent, 0.9);
        ctx.font = `700 ${Math.round(r * 0.075)}px 'Space Mono', monospace`;
        ctx.fillText('DISK 01 / SOUNDTRACK', 0, artY + artH * 0.65);
      }

      // Thin crisp divider line between stripe and art
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.fillRect(lblX, artY, lblW, 2);
      ctx.restore();

      // Recessed sticker perimeter border
      roundRect(ctx, lblX, lblY, lblW, lblH, 12);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.restore();
      return;
    }

    // ═══════════════════════════════════════════════════
    // STYLE: SAWBLADE / MECHA BOSS DISC (18 metallic gear teeth + ember core)
    // ═══════════════════════════════════════════════════
    if (discStyle === 'disc-sawblade') {
      const sawAcc = config.accentColor || '#f97316';
      const sawSec = config.secondaryColor || '#ef4444';
      const teeth = 18;
      const outerR = r * 1.03;
      const rootR  = r * 0.88;

      ctx.save();
      ctx.rotate(rotation * 1.35);

      // Razor-beveled sawblade silhouette
      ctx.beginPath();
      for (let i = 0; i < teeth; i++) {
        const a0 = (i / teeth) * Math.PI * 2;
        const aTip = a0 + (0.28 / teeth) * Math.PI * 2;
        const aBack = a0 + (0.85 / teeth) * Math.PI * 2;
        const x0 = Math.cos(a0) * rootR;
        const y0 = Math.sin(a0) * rootR;
        const xt = Math.cos(aTip) * outerR;
        const yt = Math.sin(aTip) * outerR;
        const xb = Math.cos(aBack) * rootR;
        const yb = Math.sin(aBack) * rootR;
        if (i === 0) ctx.moveTo(x0, y0);
        else ctx.lineTo(x0, y0);
        ctx.lineTo(xt, yt);
        ctx.lineTo(xb, yb);
      }
      ctx.closePath();

      const steelGrad = ctx.createRadialGradient(0, 0, labelR, 0, 0, outerR);
      steelGrad.addColorStop(0, '#18181f');
      steelGrad.addColorStop(0.55, '#2d3140');
      steelGrad.addColorStop(0.84, '#475569');
      steelGrad.addColorStop(1, '#94a3b8');
      ctx.fillStyle = steelGrad;
      ctx.fill();

      ctx.strokeStyle = rgba(sawAcc, 0.72 + bass * 0.28);
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Glowing heated-metal vents / cutout slots
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        ctx.save();
        ctx.rotate(a);
        roundRect(ctx, r * 0.50, -9, r * 0.26, 18, 9);
        ctx.fillStyle = rgba(sawSec, 0.45 + bass * 0.5);
        ctx.shadowColor = sawAcc;
        ctx.shadowBlur = 16;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // Glowing inner energy ring
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.44, 0, Math.PI * 2);
      ctx.strokeStyle = sawAcc;
      ctx.lineWidth = 4 + bass * 4;
      ctx.shadowColor = sawAcc;
      ctx.shadowBlur = 22;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Center artwork
      const artR = Math.max(labelR, r * 0.38);
      ctx.beginPath();
      ctx.arc(0, 0, artR, 0, Math.PI * 2);
      if (coverImg) {
        ctx.save();
        ctx.clip();
        if (!config.rotateCover) ctx.rotate(-rotation * 1.35);
        drawCoverInCircle(artR, artR / Math.max(labelR, 1));
        ctx.restore();
      } else {
        drawDefaultLabel(artR, 'BOSS');
      }
      ctx.beginPath();
      ctx.arc(0, 0, artR, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.restore();
      ctx.restore();
      return;
    }

    // ═══════════════════════════════════════════════════
    // STYLE: SEGA GD-ROM / DREAMCAST SPIRAL DISC
    // ═══════════════════════════════════════════════════
    if (discStyle === 'cd-gdrom') {
      const holeR = r * 0.145;
      const clampR = r * 0.31;
      const spiralCol = config.accentColor || '#f97316';

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.arc(0, 0, holeR, 0, Math.PI * 2, true);
      ctx.clip('evenodd');

      // Gleaming silver-white optical base
      const gdGrad = ctx.createRadialGradient(0, 0, clampR, 0, 0, r);
      gdGrad.addColorStop(0, '#e2e8f0');
      gdGrad.addColorStop(0.55, '#f8fafc');
      gdGrad.addColorStop(0.85, '#cbd5e1');
      gdGrad.addColorStop(1, '#94a3b8');
      ctx.fillStyle = gdGrad;
      ctx.fillRect(-r, -r, r * 2, r * 2);

      // Subtle translucent cover art printed in upper optical ring
      if (coverImg) {
        ctx.save();
        if (config.rotateCover) ctx.rotate(rotation);
        ctx.globalAlpha = 0.62;
        drawCoverInCircle(r * 0.90, (r * 0.90) / Math.max(labelR, 1));
        ctx.globalAlpha = 1;
        ctx.restore();
      }

      // Iconic rotating Archimedean Sega spiral swirl!
      ctx.save();
      ctx.rotate(rotation);
      ctx.beginPath();
      const turns = 2.6;
      const steps = 110;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = t * Math.PI * 2 * turns;
        const sr = clampR * 1.12 + t * (r * 0.88 - clampR * 1.12);
        const sx = Math.cos(a) * sr;
        const sy = Math.sin(a) * sr;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = rgba(spiralCol, 0.88);
      ctx.lineWidth = r * 0.055;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();

      // Glossy diagonal specular sheen
      const sp = ctx.createLinearGradient(-r, -r * 0.7, r, r * 0.7);
      sp.addColorStop(0, 'rgba(255,255,255,0)');
      sp.addColorStop(0.47, 'rgba(255,255,255,0.05)');
      sp.addColorStop(0.5, 'rgba(255,255,255,0.42)');
      sp.addColorStop(0.53, 'rgba(255,255,255,0.05)');
      sp.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sp;
      ctx.fillRect(-r, -r, r * 2, r * 2);

      // Clear inner clamp ring
      ctx.beginPath();
      ctx.arc(0, 0, clampR, 0, Math.PI * 2);
      ctx.arc(0, 0, holeR, 0, Math.PI * 2, true);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.36)';
      ctx.fill('evenodd');
      ctx.restore();

      // Outer & inner crisp borders
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.68)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, holeR, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.restore();
      return;
    }

    // ═══════════════════════════════════════════════════
    // STYLE: MINIDISC / SONY MD CARTRIDGE (upright rectangular label + translucent shell + live VU LEDs)
    // ═══════════════════════════════════════════════════
    if (discStyle === 'minidisc') {
      const half = r * 0.96;
      const chamfer = r * 0.21;
      const rad = r * 0.075;
      const mdAccent = config.accentColor || '#38bdf8';
      const mdSec = config.secondaryColor || mdAccent;
      const motion = getCartridgeMotion();

      ctx.translate(0, motion.floatY);
      ctx.rotate(motion.tilt);
      ctx.scale(motion.breath, motion.breath);

      // Audio-reactive outer glow hugging the beveled MiniDisc silhouette
      if (bass > 0.08) {
        ctx.save();
        traceCartridgeOutline(half + 4, chamfer + 1, rad + 2, 0);
        ctx.strokeStyle = rgba(mdAccent, bass * 0.42);
        ctx.lineWidth = 4 + bass * 10;
        ctx.shadowColor = mdAccent;
        ctx.shadowBlur = 28 + bass * 38;
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.restore();
      }

      // Cartridge drop shadow + smoked translucent tinted polycarbonate shell
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.62)';
      ctx.shadowBlur = 34;
      ctx.shadowOffsetY = 14;
      traceCartridgeOutline(half, chamfer, rad, 0);
      const shellGrad = ctx.createLinearGradient(-half, -half, half, half);
      shellGrad.addColorStop(0, rgba(mdAccent, 0.34));
      shellGrad.addColorStop(0.45, 'rgba(13, 18, 34, 0.84)');
      shellGrad.addColorStop(1, rgba(mdSec, 0.28));
      ctx.fillStyle = shellGrad;
      ctx.fill();
      ctx.restore();

      // Subtle translucent internal details (glimmering optical disc visible ONLY through plastic margins)
      ctx.save();
      traceCartridgeOutline(half, chamfer, rad, 4);
      ctx.clip();

      // Faint iridescent optical reflection inside the translucent plastic body
      const optGrad = ctx.createRadialGradient(half * 0.15, 0, r * 0.25, half * 0.15, 0, r * 0.92);
      optGrad.addColorStop(0, 'rgba(255,255,255,0.04)');
      optGrad.addColorStop(0.72, rgba(mdAccent, 0.16 + bass * 0.14));
      optGrad.addColorStop(0.92, rgba(mdSec, 0.20 + mid * 0.14));
      optGrad.addColorStop(1, 'rgba(255,255,255,0.02)');
      ctx.fillStyle = optGrad;
      ctx.fillRect(-half, -half, half * 2, half * 2);

      // Molded internal grip lines at bottom-left
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 2;
      for (let g = 0; g < 4; g++) {
        const gy = half - 28 - g * 8;
        ctx.beginPath();
        ctx.moveTo(-half + 18, gy);
        ctx.lineTo(-half + 64, gy);
        ctx.stroke();
      }

      // ── Right-side brushed aluminum sliding shutter plate ──
      const shutW = half * 0.44;
      const shutH = half * 1.18;
      const shutX = half - shutW + 2;
      const shutY = -shutH / 2 + half * 0.06;
      const shutGrad = ctx.createLinearGradient(shutX, shutY, shutX + shutW, shutY + shutH);
      shutGrad.addColorStop(0, '#cbd5e1');
      shutGrad.addColorStop(0.42, '#f1f5f9');
      shutGrad.addColorStop(0.72, '#94a3b8');
      shutGrad.addColorStop(1, '#64748b');
      ctx.fillStyle = shutGrad;
      roundRect(ctx, shutX, shutY, shutW + 8, shutH, 6);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Subtle vertical brushed grooves on metal shutter
      ctx.strokeStyle = 'rgba(15,23,42,0.18)';
      ctx.lineWidth = 1.5;
      for (let gx = shutX + 14; gx < half - 10; gx += 12) {
        ctx.beginPath();
        ctx.moveTo(gx, shutY + 14);
        ctx.lineTo(gx, shutY + shutH - 14);
        ctx.stroke();
      }

      // Small embossed "MD" shutter arrow
      ctx.fillStyle = 'rgba(15,23,42,0.52)';
      ctx.font = `800 ${Math.round(r * 0.055)}px 'Space Mono', monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('74 MIN', shutX + shutW * 0.5, shutY + shutH * 0.5);

      // ── Left/Center Upright Rectangular Sticker Label (authentic Sony MD layout — ZERO spinning circle!) ──
      const artX = -half + half * 0.11;
      const artY = -half + half * 0.28;
      const artW = half * 1.32;
      const artH = half * 1.44;

      ctx.save();
      roundRect(ctx, artX, artY, artW, artH, 12);
      ctx.fillStyle = '#0e1222';
      ctx.fill();
      ctx.clip();

      if (coverImg) {
        drawCoverInRect(artX, artY, artW, artH);
      } else {
        const fb = ctx.createLinearGradient(artX, artY, artX + artW, artY + artH);
        fb.addColorStop(0, rgba(mdAccent, 0.55));
        fb.addColorStop(1, '#101528');
        ctx.fillStyle = fb;
        ctx.fillRect(artX, artY, artW, artH);
        ctx.fillStyle = '#ffffff';
        ctx.font = `900 ${Math.round(r * 0.13)}px 'Outfit', sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('MINIDISC', artX + artW / 2, artY + artH * 0.44);
        ctx.fillStyle = rgba(mdAccent, 0.95);
        ctx.font = `700 ${Math.round(r * 0.068)}px 'Space Mono', monospace`;
        ctx.fillText('DIGITAL AUDIO • VGM', artX + artW / 2, artY + artH * 0.60);
      }

      // Subtle glossy sticker top-edge highlight + bottom-caption strip
      const lblSheen = ctx.createLinearGradient(artX, artY, artX + artW, artY + artH);
      lblSheen.addColorStop(0, 'rgba(255,255,255,0.16)');
      lblSheen.addColorStop(0.42, 'rgba(255,255,255,0)');
      lblSheen.addColorStop(1, 'rgba(0,0,0,0.22)');
      ctx.fillStyle = lblSheen;
      ctx.fillRect(artX, artY, artW, artH);
      ctx.restore();

      // Recessed sticker border
      roundRect(ctx, artX, artY, artW, artH, 12);
      ctx.strokeStyle = 'rgba(255,255,255,0.34)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Animated holographic diagonal polycarbonate sweep across the whole cartridge
      const sweepOffset = (motion.sheenPhase * 2.6 - 0.8) * half * 2;
      const sheen = ctx.createLinearGradient(
        -half + sweepOffset - 90, -half,
        -half + sweepOffset + 90, half
      );
      sheen.addColorStop(0, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.45, rgba(mdAccent, 0.12));
      sheen.addColorStop(0.5, 'rgba(255,255,255,0.24)');
      sheen.addColorStop(0.55, rgba(mdSec, 0.12));
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(-half, -half, half * 2, half * 2);
      ctx.restore(); // end inner cartridge clip

      // Top bezel: molded MD badge + 8-segment live audio-reactive LED VU meter!
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = `900 ${Math.round(r * 0.105)}px 'Space Mono', monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const topBarY = -half + half * 0.145;
      ctx.fillText('MD', -half + half * 0.11, topBarY);

      // 8-segment micro-VU LED strip along the top translucent bezel
      const vuCount = 8;
      const vuStartX = -half + half * 0.42;
      const vuSegW = Math.round(half * 0.082);
      const vuGap = Math.round(half * 0.028);
      const vuH = 9;
      const vuEnergy = inThumbRender ? 0.78 : Math.min(1, bass * 0.85 + mid * 0.45 + eqKickPunch * 0.45);
      const litSegs = Math.round(vuEnergy * vuCount);
      for (let i = 0; i < vuCount; i++) {
        const sx = vuStartX + i * (vuSegW + vuGap);
        const lit = i < litSegs;
        roundRect(ctx, sx, topBarY - vuH / 2, vuSegW, vuH, 2);
        if (lit) {
          const segCol = i >= 6 ? '#ffffff' : (i >= 4 ? mdSec : mdAccent);
          ctx.fillStyle = segCol;
          ctx.shadowColor = segCol;
          ctx.shadowBlur = 10;
        } else {
          ctx.fillStyle = 'rgba(255,255,255,0.12)';
          ctx.shadowBlur = 0;
        }
        ctx.fill();
      }
      ctx.shadowBlur = 0;

      // Bottom bezel: clean vector insert triangle + INSERT label
      const botY = half - half * 0.11;
      const triX = -half + half * 0.14;
      ctx.fillStyle = 'rgba(255,255,255,0.68)';
      ctx.beginPath();
      ctx.moveTo(triX, botY - 6);
      ctx.lineTo(triX - 6, botY + 5);
      ctx.lineTo(triX + 6, botY + 5);
      ctx.closePath();
      ctx.fill();
      ctx.font = `700 ${Math.round(r * 0.062)}px 'Space Mono', monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('INSERT • DIGITAL', triX + 14, botY);
      ctx.restore();

      // Crisp cartridge outer & inner bevels
      traceCartridgeOutline(half, chamfer, rad, 0);
      ctx.strokeStyle = 'rgba(255,255,255,0.54)';
      ctx.lineWidth = 3;
      ctx.stroke();
      traceCartridgeOutline(half, chamfer, rad, 6);
      ctx.strokeStyle = rgba(mdAccent, 0.45);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.restore();
      return;
    }

    // ═══════════════════════════════════════════════════
    // STYLE: FUTURISTIC NEON HUD DISC (counter-rotating rings)
    // ═══════════════════════════════════════════════════
    if (discStyle === 'disc-neon') {
      const neonAcc = config.accentColor || '#00f5ff';
      const neonSec = config.secondaryColor || '#ff6b00';

      // Dark carbon disc body
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      const bodyGrad = ctx.createRadialGradient(0, 0, labelR * 0.8, 0, 0, r);
      bodyGrad.addColorStop(0, '#0c1020');
      bodyGrad.addColorStop(0.55, '#070912');
      bodyGrad.addColorStop(1, '#04050a');
      ctx.fillStyle = bodyGrad;
      ctx.fill();

      // Outer luminous ring
      ctx.save();
      ctx.shadowColor = neonAcc;
      ctx.shadowBlur = 22 + bass * 24;
      ctx.beginPath();
      ctx.arc(0, 0, r - 4, 0, Math.PI * 2);
      ctx.strokeStyle = neonAcc;
      ctx.lineWidth = 4.5 + bass * 3;
      ctx.stroke();
      ctx.restore();

      // Clockwise rotating outer HUD tick ring
      ctx.save();
      ctx.rotate(rotation);
      const tickR1 = r * 0.86;
      const tickR2 = r * 0.93;
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const major = i % 4 === 0;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (major ? tickR1 - 10 : tickR1), Math.sin(a) * (major ? tickR1 - 10 : tickR1));
        ctx.lineTo(Math.cos(a) * tickR2, Math.sin(a) * tickR2);
        ctx.strokeStyle = major ? rgba(neonAcc, 0.92) : rgba(neonAcc, 0.34);
        ctx.lineWidth = major ? 3.5 : 1.5;
        ctx.stroke();
      }
      // 3 glowing primary energy arcs
      for (let k = 0; k < 3; k++) {
        const a0 = k * ((Math.PI * 2) / 3) + 0.15;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.72, a0, a0 + 1.25);
        ctx.strokeStyle = rgba(neonAcc, 0.72 + bass * 0.28);
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();

      // Counter-clockwise rotating inner HUD telemetry arcs (secondary color)
      ctx.save();
      ctx.rotate(-rotation * 1.45);
      for (let k = 0; k < 4; k++) {
        const a0 = k * (Math.PI / 2) + 0.25;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.56, a0, a0 + 0.85);
        ctx.strokeStyle = rgba(neonSec, 0.75 + mid * 0.25);
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.setLineDash([12, 16]);
      ctx.arc(0, 0, r * 0.46, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(neonAcc, 0.48);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Center cover artwork with bright neon bezel
      const coverR = Math.max(labelR, r * 0.38);
      ctx.beginPath();
      ctx.arc(0, 0, coverR, 0, Math.PI * 2);
      if (coverImg) {
        ctx.save();
        ctx.clip();
        if (config.rotateCover) ctx.rotate(rotation);
        drawCoverInCircle(coverR, coverR / Math.max(labelR, 1));
        ctx.restore();
      } else {
        drawDefaultLabel(coverR, 'NEON');
      }
      ctx.save();
      ctx.shadowColor = neonAcc;
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.arc(0, 0, coverR, 0, Math.PI * 2);
      ctx.strokeStyle = neonAcc;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();

      ctx.restore();
      return;
    }

    // ═══════════════════════════════════════════════════
    // STYLE 4, 5 & GC: OPTICAL DISCS — CD HOLOGRAPHIQUE / PS1 NOIR / GAMECUBE MINI-DVD
    // ═══════════════════════════════════════════════════
    if (discStyle === 'cd' || discStyle === 'cd-ps1' || discStyle === 'cd-gc') {
      const isPS1 = discStyle === 'cd-ps1';
      const isGC  = discStyle === 'cd-gc';
      const holeR = r * 0.145;
      const innerClampR = isGC ? r * 0.34 : r * 0.31;
      const artOuterR = isPS1
        ? Math.max(innerClampR + 24, Math.min(r * 0.86, r * (0.48 + labelRatio * 0.45)))
        : isGC
          ? r * 0.88
          : r * 0.93;
      const artInnerR = isPS1 ? innerClampR * 1.04 : isGC ? innerClampR * 1.08 : r * 0.35;

      // Clip to optical disc ring so real background shows through the center hole
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.arc(0, 0, holeR, 0, Math.PI * 2, true);
      ctx.clip('evenodd');

      // Base surface (silver chrome for CD, jet-black for PS1, metallic indigo-violet for GameCube)
      const baseGrad = ctx.createRadialGradient(0, 0, innerClampR, 0, 0, r);
      if (isPS1) {
        baseGrad.addColorStop(0, '#14141d');
        baseGrad.addColorStop(0.45, '#0b0b12');
        baseGrad.addColorStop(0.82, '#13131c');
        baseGrad.addColorStop(1, '#07070c');
      } else if (isGC) {
        baseGrad.addColorStop(0, '#4f46e5');
        baseGrad.addColorStop(0.42, '#6366f1');
        baseGrad.addColorStop(0.78, '#3730a3');
        baseGrad.addColorStop(1, '#1e1b4b');
      } else {
        baseGrad.addColorStop(0, '#c6cfdd');
        baseGrad.addColorStop(0.45, '#edf2fa');
        baseGrad.addColorStop(0.82, '#b4c0d4');
        baseGrad.addColorStop(1, '#dde4f0');
      }
      ctx.fillStyle = baseGrad;
      ctx.fillRect(-r, -r, r * 2, r * 2);

      // GameCube metallic outer mirror ring
      if (isGC) {
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.96, 0, Math.PI * 2);
        ctx.arc(0, 0, artOuterR, 0, Math.PI * 2, true);
        const gcRim = ctx.createLinearGradient(-r, -r, r, r);
        gcRim.addColorStop(0, '#c7d2fe');
        gcRim.addColorStop(0.5, '#6366f1');
        gcRim.addColorStop(1, '#e0e7ff');
        ctx.fillStyle = gcRim;
        ctx.fill('evenodd');
      }

      // Subtle concentric optical data tracks
      const trackCount = 26;
      for (let i = 0; i < trackCount; i++) {
        const t = i / trackCount;
        const tr = innerClampR + (r - innerClampR - 6) * t;
        const wave = Math.sin(t * 16 + rotation * 2.2) * 0.5 + 0.5;
        ctx.beginPath();
        ctx.arc(0, 0, tr, 0, Math.PI * 2);
        ctx.strokeStyle = isPS1
          ? `rgba(140,170,255,${0.03 + mid * 0.08 * wave})`
          : isGC
            ? `rgba(224,231,255,${0.08 + mid * 0.10 * wave})`
            : `rgba(255,255,255,${0.07 + mid * 0.10 * wave})`;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }

      // Silkscreened cover art (stays upright by default unless config.rotateCover is true)
      ctx.save();
      if (config.rotateCover) ctx.rotate(rotation);
      ctx.beginPath();
      ctx.arc(0, 0, artOuterR, 0, Math.PI * 2);
      ctx.arc(0, 0, artInnerR, 0, Math.PI * 2, true);
      ctx.clip('evenodd');
      if (coverImg) {
        ctx.globalAlpha = isPS1 ? 0.86 : isGC ? 0.84 : 0.76;
        drawCoverInCircle(artOuterR, artOuterR / Math.max(labelR, 1));
        ctx.globalAlpha = 1;
      } else {
        const fallbackGrad = ctx.createRadialGradient(0, 0, artInnerR, 0, 0, artOuterR);
        fallbackGrad.addColorStop(0, rgba(isGC ? '#818cf8' : config.accentColor, isPS1 ? 0.35 : 0.48));
        fallbackGrad.addColorStop(1, rgba(isGC ? '#312e81' : config.accentColor, isPS1 ? 0.1 : 0.22));
        ctx.fillStyle = fallbackGrad;
        ctx.fillRect(-artOuterR, -artOuterR, artOuterR * 2, artOuterR * 2);

        ctx.save();
        if (config.rotateCover) ctx.rotate(-rotation);
        ctx.fillStyle = (isPS1 || isGC) ? 'rgba(255,255,255,0.82)' : 'rgba(15,20,35,0.55)';
        ctx.font = `800 ${Math.round(r * 0.085)}px 'Outfit', sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(isPS1 ? 'PLAYSTATION DISC' : isGC ? 'GAMECUBE DISC' : 'COMPACT DISC', 0, -r * 0.56);
        ctx.font = `600 ${Math.round(r * 0.055)}px 'Space Mono', monospace`;
        ctx.fillText(isGC ? 'MINI OPTICAL • 1.5GB' : 'DIGITAL AUDIO • VGM', 0, r * 0.58);
        ctx.restore();
      }

      // Printed art rim border
      ctx.beginPath();
      ctx.arc(0, 0, artOuterR - 2, 0, Math.PI * 2);
      ctx.strokeStyle = isPS1 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();

      // Prismatic holographic rainbow diffraction wedges (continuously spin with disc!)
      const prismAngle = rotation * 0.9 - 0.65;
      const holoBoost = 1 + bass * 0.45 + mid * 0.2;
      const rainbowColors = isPS1
        ? [
            `rgba(120, 70, 255, ${Math.min(0.55, 0.30 * holoBoost)})`,
            `rgba(56, 189, 248, ${Math.min(0.55, 0.32 * holoBoost)})`,
            `rgba(52, 211, 153, ${Math.min(0.45, 0.22 * holoBoost)})`,
            `rgba(244, 63, 140, ${Math.min(0.50, 0.26 * holoBoost)})`,
            `rgba(167, 139, 250, ${Math.min(0.52, 0.28 * holoBoost)})`,
          ]
        : [
            `rgba(255, 70, 145, ${Math.min(0.58, 0.36 * holoBoost)})`,
            `rgba(255, 215, 65, ${Math.min(0.54, 0.32 * holoBoost)})`,
            `rgba(70, 255, 175, ${Math.min(0.56, 0.34 * holoBoost)})`,
            `rgba(70, 195, 255, ${Math.min(0.60, 0.38 * holoBoost)})`,
            `rgba(180, 105, 255, ${Math.min(0.56, 0.35 * holoBoost)})`,
          ];

      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let side = 0; side < 2; side++) {
        const baseA = prismAngle + side * Math.PI;
        for (let idx = 0; idx < rainbowColors.length; idx++) {
          const a0 = baseA + (idx - 2.5) * 0.145;
          const a1 = a0 + 0.17;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, r * 1.05, a0, a1);
          ctx.closePath();
          const wg = ctx.createRadialGradient(0, 0, innerClampR, 0, 0, r);
          wg.addColorStop(0, 'rgba(255,255,255,0)');
          wg.addColorStop(0.22, rainbowColors[idx]);
          wg.addColorStop(0.86, rainbowColors[idx]);
          wg.addColorStop(1, 'rgba(255,255,255,0.14)');
          ctx.fillStyle = wg;
          ctx.fill();
        }
      }

      // Sharp fixed specular diagonal flash
      const spec = ctx.createLinearGradient(-r, -r * 0.72, r, r * 0.72);
      spec.addColorStop(0, 'rgba(255,255,255,0)');
      spec.addColorStop(0.45, 'rgba(255,255,255,0.02)');
      spec.addColorStop(0.5, isPS1 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.34)');
      spec.addColorStop(0.55, 'rgba(255,255,255,0.02)');
      spec.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = spec;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.restore();

      // Translucent polycarbonate inner clamp ring
      ctx.beginPath();
      ctx.arc(0, 0, innerClampR, 0, Math.PI * 2);
      ctx.arc(0, 0, holeR, 0, Math.PI * 2, true);
      ctx.fillStyle = isPS1 ? 'rgba(8, 8, 16, 0.72)' : 'rgba(18, 24, 38, 0.45)';
      ctx.fill('evenodd');

      // Stacking ring & mirror band detail
      ctx.beginPath();
      ctx.arc(0, 0, innerClampR * 0.78, 0, Math.PI * 2);
      ctx.strokeStyle = isPS1 ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.52)';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, innerClampR, 0, Math.PI * 2);
      ctx.strokeStyle = isPS1 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.restore(); // end optical disc ring clip

      // Outer & inner polycarbonate bevel borders
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.strokeStyle = isPS1 ? 'rgba(255,255,255,0.26)' : 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, holeR, 0, Math.PI * 2);
      ctx.strokeStyle = isPS1 ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.48)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.restore();
      return;
    }

    // ═══════════════════════════════════════════════════
    // STYLE 1, 2 & 3: VINYLE NOIR / VINYLE COLORÉ / PICTURE DISC
    // ═══════════════════════════════════════════════════
    ctx.rotate(rotation);

    if (discStyle === 'vinyl-picture') {
      // Clear outer vinyl lip rim
      const artR = r * 0.968;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(22, 22, 32, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Full-disc artwork (stays upright by default unless config.rotateCover is true)
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, artR, 0, Math.PI * 2);
      ctx.clip();
      if (!config.rotateCover) ctx.rotate(-rotation);
      if (coverImg) {
        drawCoverInCircle(artR, artR / Math.max(labelR, 1));
      } else {
        const picGrad = ctx.createRadialGradient(0, 0, 10, 0, 0, artR);
        picGrad.addColorStop(0, rgba(config.accentColor, 0.72));
        picGrad.addColorStop(0.65, rgba(config.accentColor, 0.32));
        picGrad.addColorStop(1, '#10101c');
        ctx.fillStyle = picGrad;
        ctx.fillRect(-artR, -artR, artR * 2, artR * 2);
        ctx.save();
        if (config.rotateCover) ctx.rotate(-rotation);
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.font = `bold ${Math.round(r * 0.13)}px 'Outfit', sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('PICTURE DISC', 0, 0);
        ctx.restore();
      }
      ctx.restore();

      // Grooves pressed across the picture disc (dark + light alternating so readable on any art)
      const grooveStart = r * 0.24;
      for (let i = 0; i < GROOVE_COUNT; i++) {
        const t = i / GROOVE_COUNT;
        const gr = grooveStart + (artR - grooveStart - 8) * t;
        const wave = Math.sin(t * 15 + rotation * 2.5) * 0.5 + 0.5;
        ctx.beginPath();
        ctx.arc(0, 0, gr, 0, Math.PI * 2);
        ctx.strokeStyle = i % 2 === 0
          ? `rgba(0,0,0,${0.12 + mid * 0.08 * wave})`
          : `rgba(255,255,255,${0.06 + mid * 0.14 * wave})`;
        ctx.lineWidth = 0.85;
        ctx.stroke();
      }

      // Rotating curved groove glints so spinning motion is unmistakably visible
      for (let g = 0; g < 2; g++) {
        const baseA = g * Math.PI + 0.35;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, artR, baseA, baseA + 0.42);
        ctx.closePath();
        const wg = ctx.createRadialGradient(0, 0, r * 0.22, 0, 0, artR);
        wg.addColorStop(0, 'rgba(255,255,255,0)');
        wg.addColorStop(0.5, `rgba(255,255,255,${0.09 + mid * 0.06})`);
        wg.addColorStop(1, 'rgba(255,255,255,0.02)');
        ctx.fillStyle = wg;
        ctx.fill();
      }

      // Inner press ring
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Glossy fixed vinyl specular shine
      ctx.save();
      ctx.rotate(-rotation);
      const picShine = ctx.createLinearGradient(-r, -r, r * 0.65, r * 0.65);
      picShine.addColorStop(0, 'rgba(255,255,255,0)');
      picShine.addColorStop(0.42, 'rgba(255,255,255,0.03)');
      picShine.addColorStop(0.5, 'rgba(255,255,255,0.18)');
      picShine.addColorStop(0.58, 'rgba(255,255,255,0.03)');
      picShine.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = picShine;
      ctx.fill();
      ctx.restore();
    } else {
      // ── Vinyl variants: Black, Colored, Splatter, Split, Gold, Clear, Zoetrope, Holo, Galaxy ──
      const isColored  = discStyle === 'vinyl-colored';
      const isSplatter = discStyle === 'vinyl-splatter';
      const isSplit    = discStyle === 'vinyl-split';
      const isGold     = discStyle === 'vinyl-gold';
      const isClear    = discStyle === 'vinyl-clear';
      const isZoetrope = discStyle === 'vinyl-zoetrope';
      const isHolo     = discStyle === 'vinyl-holo';
      const isGalaxy   = discStyle === 'vinyl-galaxy';
      const secColor   = config.secondaryColor || '#f472b6';

      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);

      if (isZoetrope) {
        // Hypnotic Optical-Illusion Zoetrope Collector Vinyl
        ctx.fillStyle = '#0d0d16';
        ctx.fill();
        ctx.save();
        ctx.clip();

        // Outer ring: 16 alternating radial petals
        const petals = 16;
        for (let i = 0; i < petals; i++) {
          const a0 = (i / petals) * Math.PI * 2;
          const a1 = a0 + (Math.PI / petals) * 0.85;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, r * 0.98, a0, a1);
          ctx.closePath();
          ctx.fillStyle = i % 2 === 0 ? rgba(discAccent, 0.86) : rgba(secColor, 0.82);
          ctx.fill();
        }
        // Mid staggered geometric chevron ring (optical counter-phase illusion!)
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
        ctx.fillStyle = '#0c0c14';
        ctx.fill();

        const chevrons = 12;
        for (let i = 0; i < chevrons; i++) {
          const a = (i / chevrons) * Math.PI * 2 + 0.14;
          ctx.save();
          ctx.rotate(a);
          ctx.beginPath();
          ctx.moveTo(r * 0.44, 0);
          ctx.lineTo(r * 0.69, -r * 0.085);
          ctx.lineTo(r * 0.69, r * 0.085);
          ctx.closePath();
          ctx.fillStyle = i % 3 === 0 ? '#ffffff' : (i % 2 === 0 ? discAccent : secColor);
          ctx.fill();
          ctx.restore();
        }

        // Crisp concentric optical divider rings
        [0.95, 0.72, 0.43].forEach(f => {
          ctx.beginPath();
          ctx.arc(0, 0, r * f, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.42)';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        });
        ctx.restore();
      } else if (isHolo) {
        // Luxury Pitch-Black Holographic Prismatic Vinyl
        const hBase = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
        hBase.addColorStop(0, '#141422');
        hBase.addColorStop(0.5, '#090910');
        hBase.addColorStop(1, '#05050a');
        ctx.fillStyle = hBase;
        ctx.fill();

        ctx.save();
        ctx.clip();
        ctx.globalCompositeOperation = 'screen';
        const holoHueBase = (rotation * 65) % 360;
        for (let w = 0; w < 6; w++) {
          const a0 = w * (Math.PI / 3);
          const hue = (holoHueBase + w * 60) % 360;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, r * 1.05, a0, a0 + 0.62);
          ctx.closePath();
          const wg = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
          wg.addColorStop(0, 'rgba(255,255,255,0)');
          wg.addColorStop(0.35, `hsla(${hue}, 95%, 64%, ${0.32 + mid * 0.22})`);
          wg.addColorStop(0.75, `hsla(${(hue + 50) % 360}, 95%, 60%, ${0.28 + bass * 0.24})`);
          wg.addColorStop(1, 'rgba(255,255,255,0.08)');
          ctx.fillStyle = wg;
          ctx.fill();
        }
        ctx.restore();
      } else if (isGalaxy) {
        // Deep Cosmic Nebula & Embedded Starfield Vinyl
        const gBase = ctx.createRadialGradient(0, 0, labelR * 0.6, 0, 0, r);
        gBase.addColorStop(0, '#18103a');
        gBase.addColorStop(0.48, '#0c0824');
        gBase.addColorStop(1, '#050412');
        ctx.fillStyle = gBase;
        ctx.fill();

        ctx.save();
        ctx.clip();
        // Swirling nebula gas clouds
        for (let n = 0; n < 5; n++) {
          const a = (n / 5) * Math.PI * 2 + 0.4;
          const nx = Math.cos(a) * r * 0.54;
          const ny = Math.sin(a) * r * 0.54;
          const neb = ctx.createRadialGradient(nx, ny, r * 0.04, nx, ny, r * 0.62);
          neb.addColorStop(0, n % 2 === 0 ? rgba(discAccent, 0.46) : rgba(secColor, 0.42));
          neb.addColorStop(0.6, n % 2 === 0 ? rgba(secColor, 0.14) : rgba(discAccent, 0.12));
          neb.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = neb;
          ctx.fillRect(-r, -r, r * 2, r * 2);
        }
        // 64 deterministic stars embedded inside the spinning resin
        for (let i = 0; i < GALAXY_STARS.length; i++) {
          const st = GALAXY_STARS[i];
          const sx = Math.cos(st.angle) * r * st.rNorm;
          const sy = Math.sin(st.angle) * r * st.rNorm;
          ctx.beginPath();
          ctx.arc(sx, sy, st.size, 0, Math.PI * 2);
          ctx.fillStyle = st.tint === 'accent'
            ? rgba(discAccent, st.bright)
            : st.tint === 'secondary'
              ? rgba(secColor, st.bright)
              : `rgba(255,255,255,${st.bright})`;
          ctx.fill();
        }
        ctx.restore();
      } else if (isSplit) {
        // Half-and-Half Collector Pressing (spins hypnotically!)
        ctx.save();
        ctx.clip();
        const gLeft = ctx.createRadialGradient(0, 0, labelR * 0.5, 0, 0, r);
        gLeft.addColorStop(0, rgba(discAccent, 0.95));
        gLeft.addColorStop(0.75, rgba(discAccent, 0.82));
        gLeft.addColorStop(1, rgba(discAccent, 0.55));
        ctx.fillStyle = gLeft;
        ctx.fillRect(-r, -r, r, r * 2);

        const gRight = ctx.createRadialGradient(0, 0, labelR * 0.5, 0, 0, r);
        gRight.addColorStop(0, rgba(secColor, 0.95));
        gRight.addColorStop(0.75, rgba(secColor, 0.82));
        gRight.addColorStop(1, rgba(secColor, 0.55));
        ctx.fillStyle = gRight;
        ctx.fillRect(0, -r, r, r * 2);

        // Subtle dark depth vignette so grooves & shine pop across both halves
        const depth = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
        depth.addColorStop(0, 'rgba(0,0,0,0.18)');
        depth.addColorStop(0.55, 'rgba(0,0,0,0.06)');
        depth.addColorStop(1, 'rgba(0,0,0,0.34)');
        ctx.fillStyle = depth;
        ctx.fillRect(-r, -r, r * 2, r * 2);
        ctx.restore();
      } else if (isGold) {
        // Brushed Metallic Gold Award Record
        const goldGrad = ctx.createRadialGradient(0, 0, labelR * 0.7, 0, 0, r);
        goldGrad.addColorStop(0, '#92400e');
        goldGrad.addColorStop(0.25, '#f59e0b');
        goldGrad.addColorStop(0.52, '#fef08a');
        goldGrad.addColorStop(0.78, '#d97706');
        goldGrad.addColorStop(1, '#713f12');
        ctx.fillStyle = goldGrad;
        ctx.fill();

        // Anisotropic brushed metallic gold wedges
        ctx.save();
        ctx.clip();
        for (let w = 0; w < 4; w++) {
          const a = w * (Math.PI / 2) + 0.35;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, r * 1.05, a, a + 0.55);
          ctx.closePath();
          ctx.fillStyle = w % 2 === 0 ? 'rgba(255, 251, 210, 0.34)' : 'rgba(69, 26, 3, 0.28)';
          ctx.fill();
        }
        ctx.restore();
      } else if (isClear) {
        // Crystal Clear Glass Vinyl (background & blob shine directly through!)
        const clearGrad = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
        clearGrad.addColorStop(0, 'rgba(225, 242, 255, 0.20)');
        clearGrad.addColorStop(0.45, rgba(discAccent, 0.14));
        clearGrad.addColorStop(0.85, 'rgba(210, 235, 255, 0.18)');
        clearGrad.addColorStop(1, 'rgba(255, 255, 255, 0.34)');
        ctx.fillStyle = clearGrad;
        ctx.fill();
      } else if (isSplatter) {
        // Collector Splatter Vinyl (dark/translucent base + radial splatter streaks!)
        const spBase = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
        spBase.addColorStop(0, '#1e1b2e');
        spBase.addColorStop(0.55, '#141322');
        spBase.addColorStop(1, '#0b0a14');
        ctx.fillStyle = spBase;
        ctx.fill();

        ctx.save();
        ctx.clip();
        for (let i = 0; i < SPLATTER_MARKS.length; i++) {
          const m = SPLATTER_MARKS[i];
          const col = m.kind === 'white'
            ? 'rgba(255,255,255,0.78)'
            : m.kind === 'accent'
              ? rgba(discAccent, 0.88)
              : rgba(secColor, 0.86);
          const dist = r * m.rNorm;
          const len = r * m.lenNorm;
          const wid = r * m.widthNorm;
          ctx.save();
          ctx.rotate(m.angle);
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.ellipse(dist, 0, len, wid, 0, 0, Math.PI * 2);
          ctx.fill();
          // Droplet tip near outer edge
          ctx.beginPath();
          ctx.arc(dist + len * 0.95, wid * 0.4, wid * 0.72, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      } else {
        const discGrad = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
        if (isColored) {
          const { r: cr, g: cg, b: cb } = hexToRgb(discAccent);
          discGrad.addColorStop(0, `rgba(${Math.round(cr * 0.48)},${Math.round(cg * 0.48)},${Math.round(cb * 0.48)},0.96)`);
          discGrad.addColorStop(0.32, `rgba(${Math.round(cr * 0.78)},${Math.round(cg * 0.78)},${Math.round(cb * 0.78)},0.88)`);
          discGrad.addColorStop(0.72, `rgba(${Math.round(cr * 0.44)},${Math.round(cg * 0.44)},${Math.round(cb * 0.44)},0.93)`);
          discGrad.addColorStop(1, `rgba(${Math.round(cr * 0.22)},${Math.round(cg * 0.22)},${Math.round(cb * 0.22)},0.98)`);
        } else {
          discGrad.addColorStop(0, '#1a1a1a');
          discGrad.addColorStop(0.2, '#0f0f0f');
          discGrad.addColorStop(0.5, '#111111');
          discGrad.addColorStop(0.8, '#0d0d0d');
          discGrad.addColorStop(1, '#0a0a0a');
        }
        ctx.fillStyle = discGrad;
        ctx.fill();
      }

      // Marbled swirl veins for colored vinyl (spins with the disc)
      if (isColored) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.clip();
        for (let s = 0; s < 6; s++) {
          const a = (s / 6) * Math.PI * 2 + 0.3;
          const sx = Math.cos(a) * r * 0.56;
          const sy = Math.sin(a) * r * 0.56;
          const g = ctx.createRadialGradient(sx, sy, r * 0.04, sx, sy, r * 0.62);
          g.addColorStop(0, s % 2 === 0 ? 'rgba(255,255,255,0.24)' : 'rgba(0,0,0,0.30)');
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.fillRect(-r, -r, r * 2, r * 2);
        }
        ctx.restore();
      }

      // Crisp outer bevel highlight for collector/clear/gold pressings
      if (isColored || isSplatter || isSplit || isGold || isClear) {
        ctx.beginPath();
        ctx.arc(0, 0, r - 1.5, 0, Math.PI * 2);
        ctx.strokeStyle = isClear
          ? 'rgba(255,255,255,0.58)'
          : isGold
            ? 'rgba(254,240,138,0.68)'
            : 'rgba(255,255,255,0.28)';
        ctx.lineWidth = isClear ? 3 : 2;
        ctx.stroke();
      }

      // ── Grooves ──
      for (let i = 0; i < GROOVE_COUNT; i++) {
        const t = i / GROOVE_COUNT;
        const gr = labelR + (r - labelR - 8) * t;
        const wave = Math.sin(t * 15 + rotation * 2.5) * 0.5 + 0.5;
        const intensity = isClear
          ? 0.09 + mid * 0.16 * wave
          : isGold
            ? 0.10 + mid * 0.15 * wave
            : (isColored || isSplatter || isSplit)
              ? 0.055 + mid * 0.14 * wave
              : 0.025 + mid * 0.12 * wave;

        ctx.beginPath();
        ctx.arc(0, 0, gr, 0, Math.PI * 2);
        ctx.strokeStyle = isGold
          ? (i % 2 === 0 ? `rgba(90, 42, 4, ${intensity * 0.9})` : `rgba(255, 250, 210, ${intensity})`)
          : `rgba(255,255,255,${intensity})`;
        ctx.lineWidth = (isColored || isClear || isGold) ? 0.8 : 0.65;
        ctx.stroke();
      }

      // ── Rotating anisotropic groove reflections (makes vinyl spin clearly visible even with upright cover) ──
      for (let g = 0; g < 2; g++) {
        const baseA = g * Math.PI + 0.25;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r - 2, baseA, baseA + 0.48);
        ctx.closePath();
        const spinGlint = ctx.createRadialGradient(0, 0, labelR, 0, 0, r);
        spinGlint.addColorStop(0, 'rgba(255,255,255,0)');
        spinGlint.addColorStop(0.45, `rgba(255,255,255,${isColored ? 0.11 : 0.075 + mid * 0.05})`);
        spinGlint.addColorStop(0.85, `rgba(255,255,255,${isColored ? 0.06 : 0.04})`);
        spinGlint.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = spinGlint;
        ctx.fill();

        // Fine curved highlight arcs on select grooves that spin with the vinyl
        for (let k = 0; k < 5; k++) {
          const arcR = labelR + (r - labelR - 14) * (0.14 + k * 0.19);
          ctx.beginPath();
          ctx.arc(0, 0, arcR, baseA + 0.06 + k * 0.03, baseA + 0.36 + k * 0.02);
          ctx.strokeStyle = `rgba(255,255,255,${isColored ? 0.22 : 0.14 + mid * 0.08})`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      // ── Shine reflection (stays fixed) ──
      ctx.save();
      ctx.rotate(-rotation); // counter-rotate
      const shine = ctx.createLinearGradient(-r, -r, r * 0.5, r * 0.5);
      shine.addColorStop(0, 'rgba(255,255,255,0)');
      shine.addColorStop(0.4, 'rgba(255,255,255,0.02)');
      shine.addColorStop(0.5, isColored ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.07)');
      shine.addColorStop(0.6, 'rgba(255,255,255,0.02)');
      shine.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = shine;
      ctx.fill();
      ctx.restore();

      // ── Label (center cover stays upright by default unless config.rotateCover is true) ──
      ctx.beginPath();
      ctx.arc(0, 0, labelR, 0, Math.PI * 2);
      if (coverImg) {
        ctx.save();
        ctx.clip();
        if (!config.rotateCover) ctx.rotate(-rotation);
        drawCoverInCircle(labelR, 1);
        ctx.restore();

        // Label border
        ctx.beginPath();
        ctx.arc(0, 0, labelR, 0, Math.PI * 2);
        ctx.strokeStyle = isColored ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        drawDefaultLabel(labelR, 'VINYL');
      }
    }

    // ── Center spindle hole ──
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#06060c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  }

  function drawParticles() {
    if (!config.showParticles) return;

    const { bass, mid, treble } = bands;
    const energy = bass * 0.5 + mid * 0.3 + treble * 0.2;
    const frameScale = Math.min(dt * 60, 2.5);
    const burstDrag = Math.pow(0.97, frameScale);

    particles.forEach(p => {
      // Physics (framerate-independent; frozen in thumbnail mode)
      if (!inThumbRender) {
        p.x += (p.vx + Math.sin(time * 0.8 + p.phase) * 0.3) * frameScale;
        p.y += (p.vy - energy * 2) * frameScale;
        p.phase += 0.01 * frameScale;
      }

      const sizeBoost = 1 + bass * 3;
      const opBoost = Math.min(1, p.opacity + energy * 0.3);
      const sz = p.size * sizeBoost;

      // Main dot
      ctx.beginPath();
      ctx.arc(p.x, p.y, sz, 0, Math.PI * 2);
      ctx.fillStyle = rgba(config.accentColor, opBoost);
      ctx.fill();

      // Glow halo for larger particles
      if (p.size > 1.5 && energy > 0.08) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, sz * 3, 0, Math.PI * 2);
        ctx.fillStyle = rgba(config.accentColor, opBoost * 0.12);
        ctx.fill();
      }

      // Respawn
      if (!inThumbRender && (p.y < -20 || p.x < -20 || p.x > W + 20)) {
        Object.assign(p, spawnParticle());
        p.y = H + 20;
      }
    });

    // Burst particles (short-lived, from beat — omitted in static thumbnail mode)
    if (inThumbRender) return;
    ctx.save();
    burstParticles = burstParticles.filter(p => {
      p.x  += p.vx * frameScale;
      p.y  += p.vy * frameScale;
      p.vy += 0.15 * frameScale; // gravity
      p.vx *= burstDrag;
      p.life -= p.decay * frameScale;
      if (p.life <= 0) return false;

      const sz = p.size * p.life;
      ctx.globalAlpha = p.life * 0.9;
      ctx.beginPath();
      ctx.arc(p.x, p.y, sz, 0, Math.PI * 2);
      ctx.fillStyle = config.accentColor || '#a78bfa';
      ctx.fill();

      // Glow
      ctx.globalAlpha = p.life * 0.25;
      ctx.beginPath();
      ctx.arc(p.x, p.y, sz * 3, 0, Math.PI * 2);
      ctx.fill();

      return true;
    });
    ctx.restore();
  }

  function drawGlassCard() {
    const style = config.cardStyle || 'fullwidth';
    const font = config.cardFont || "'Outfit', sans-serif";
    const fontColor = config.fontColor || '#ffffff';

    // Card animates in after the hook — uses its own cardProgress
    const introSlide = easeOutBack(cardProgress);   // spring bounce on arrival
    const cardAlpha = easeOutCubic(cardProgress);   // fade in separately (no overshoot on alpha)

    ctx.save();
    ctx.globalAlpha = cardAlpha;

    if      (style === 'fullwidth')  drawCardFullWidth(font, fontColor, introSlide);
    else if (style === 'glass')      drawCardGlass(font, fontColor, introSlide);
    else if (style === 'minimal')    drawCardMinimal(font, fontColor, introSlide);
    else if (style === 'neon')       drawCardNeon(font, fontColor, introSlide);
    else if (style === 'split')      drawCardSplit(font, fontColor, introSlide);
    else if (style === 'cinematic')  drawCardCinematic(font, fontColor, introSlide);
    else if (style === 'polaroid')   drawCardPolaroid(font, fontColor, introSlide);
    else if (style === 'player')     drawCardPlayer(font, fontColor, introSlide);
    else if (style === 'retro-hud')  drawCardRetroHud(font, fontColor, introSlide);
    else if (style === 'pill')         drawCardPill(font, fontColor, introSlide);
    else if (style === 'editorial')    drawCardEditorial(font, fontColor, introSlide);
    else if (style === 'cassette')     drawCardCassette(font, fontColor, introSlide);
    else if (style === 'dialogue')     drawCardDialogue(font, fontColor, introSlide);
    else if (style === 'comic')        drawCardComic(font, fontColor, introSlide);
    else if (style === 'vhs')            drawCardVhs(font, fontColor, introSlide);
    else if (style === 'vinyl-sleeve')   drawCardVinylSleeve(font, fontColor, introSlide);
    else if (style === 'win95')          drawCardWin95(font, fontColor, introSlide);
    else if (style === 'boss-bar')       drawCardBossBar(font, fontColor, introSlide);
    else if (style === 'ticket')         drawCardTicket(font, fontColor, introSlide);
    else if (style === 'gameboy-screen') drawCardGameboyScreen(font, fontColor, introSlide);
    else if (style === 'manga')          drawCardManga(font, fontColor, introSlide);
    else if (style === 'cyber-terminal') drawCardCyberTerminal(font, fontColor, introSlide);
    else                                 drawCardFullWidth(font, fontColor, introSlide);

    ctx.restore();
  }

  // ── Readability helpers for info cards ──
  function getCardTextScale() {
    return Math.max(0.8, Math.min(1.4, Number(config.cardTextScale) || 1.0));
  }

  // Lifts dark accent colors so game/composer labels stay bright & legible on dark cards
  function ensureReadableAccent(hex) {
    const { r, g, b } = hexToRgb(hex);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (lum >= 0.58) return `rgb(${r},${g},${b})`;
    const lift = Math.min(0.68, (0.64 - lum) * 1.25);
    const nr = Math.round(r + (255 - r) * lift);
    const ng = Math.round(g + (255 - g) * lift);
    const nb = Math.round(b + (255 - b) * lift);
    return `rgb(${nr},${ng},${nb})`;
  }

  function contrastInkFor(hex) {
    const { r, g, b } = hexToRgb(hex);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.58 ? '#0a0a14' : '#ffffff';
  }

  function fmtCardSec(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  // Draws a crisp accented tag pill for Game Name (+ optional year) and returns its height
  function drawGameTagPill(text, x, y, maxW, accentHex, fontSize = 20, solid = false) {
    const label = String(text || '').trim();
    if (!label) return 0;
    const readable = ensureReadableAccent(accentHex);
    ctx.save();
    ctx.font = `800 ${fontSize}px 'Space Mono', monospace`;
    const padX = Math.round(fontSize * 0.65);
    const padY = Math.round(fontSize * 0.28);
    const textW = ctx.measureText(label).width;
    const w = Math.min(maxW, textW + padX * 2);
    const h = fontSize + padY * 2;
    const rad = Math.round(h * 0.36);

    roundRect(ctx, x, y, w, h, rad);
    if (solid) {
      ctx.fillStyle = accentHex;
      ctx.fill();
      ctx.fillStyle = contrastInkFor(accentHex);
    } else {
      ctx.fillStyle = rgba(accentHex, 0.22);
      ctx.fill();
      ctx.strokeStyle = rgba(accentHex, 0.62);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = readable;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + padX, y + h / 2 + 1, w - padX * 2);
    ctx.restore();
    return h;
  }

  // ── Helper: draw gameplay video (HTMLVideoElement or offline RGBA Canvas) inside a given rect ──
  function drawGameplayInRect(gx, gy, gw, gh, gr) {
    if (!config.showGameplay || !gameplayVideo) return false;
    if ('readyState' in gameplayVideo && gameplayVideo.readyState < 2) return false;
    const vidW = gameplayVideo.videoWidth || gameplayVideo.width;
    const vidH = gameplayVideo.videoHeight || gameplayVideo.height;
    if (!vidW || !vidH) return false;

    ctx.save();
    roundRect(ctx, gx, gy, gw, gh, gr);
    ctx.clip();

    const gpZoom = config.gameplayZoom ?? 1;
    const gpPanX = config.gameplayPanX ?? 0;
    const gpPanY = config.gameplayPanY ?? 0;
    const drawW = gw * gpZoom;
    const drawH = gh * gpZoom;
    const drawX = gx - (drawW - gw) / 2 + gpPanX;
    const drawY = gy - (drawH - gh) / 2 + gpPanY;

    const vAspect = vidW / vidH;
    const wAspect = drawW / drawH;
    let sx = 0, sy = 0, sw = vidW, sh = vidH;
    if (vAspect > wAspect) { sw = sh * wAspect; sx = (vidW - sw) / 2; }
    else { sh = sw / wAspect; sy = (vidH - sh) / 2; }

    // Gameplay color filters
    const brightness  = config.gameplayBrightness  ?? 1;
    const contrast    = config.gameplayContrast     ?? 1;
    const saturation  = config.gameplaySaturation   ?? 1;
    const hue         = config.gameplayHue          ?? 0;
    if (brightness !== 1 || contrast !== 1 || saturation !== 1 || hue !== 0) {
      ctx.filter = `brightness(${brightness}) contrast(${contrast}) saturate(${saturation}) hue-rotate(${hue}deg)`;
    }
    ctx.drawImage(gameplayVideo, sx, sy, sw, sh, drawX, drawY, drawW, drawH);
    ctx.filter = 'none';

    // Scanlines
    for (let y = 0; y < gh; y += 3) {
      ctx.fillStyle = 'rgba(0,0,0,0.1)';
      ctx.fillRect(gx, gy + y, gw, 1);
    }
    ctx.restore();

    // Glow border
    const glowSize = config.gameplayGlow !== false ? (config.gameplayGlowSize ?? 16) : 0;
    ctx.save();
    if (glowSize > 0) {
      ctx.shadowBlur = glowSize * 2;
      ctx.shadowColor = config.accentColor || '#a78bfa';
    }
    roundRect(ctx, gx, gy, gw, gh, gr);
    ctx.strokeStyle = glowSize > 0 ? (config.accentColor || '#a78bfa') + 'cc' : 'rgba(255,255,255,0.2)';
    ctx.lineWidth = glowSize > 0 ? 2 : 1.5;
    ctx.stroke();
    ctx.restore();
    return true;
  }

  // ═══════════════════════════════════════
  // STYLE 1: FULL-WIDTH BOTTOM
  // ═══════════════════════════════════════
  function drawCardFullWidth(font, fontColor, introSlide) {
    const ts = getCardTextScale();
    const cardH = config.cardHeight || CARD_H;
    const cardY = H - cardH;
    const slideY = cardY + (1 - introSlide) * cardH;

    // Border
    const borderSize = 6;
    const borderColor = config.cardBorderColor || config.accentColor;
    ctx.fillStyle = borderColor;
    ctx.fillRect(0, slideY - borderSize, W, borderSize);

    // Background
    const cardBg = config.cardBgColor || config.accentColor;
    ctx.fillStyle = cardBg;
    ctx.fillRect(0, slideY, W, cardH);

    // Subtle readability depth gradient so text pops cleanly on bright or flat card colors
    const bgRgb = hexToRgb(cardBg);
    const bgLum = (0.299 * bgRgb.r + 0.587 * bgRgb.g + 0.114 * bgRgb.b) / 255;
    const inkColor = (fontColor === '#ffffff' && bgLum > 0.72) ? '#0a0a14' : fontColor;
    const depthGrad = ctx.createLinearGradient(0, slideY, 0, slideY + cardH);
    depthGrad.addColorStop(0, 'rgba(0,0,0,0.06)');
    depthGrad.addColorStop(1, 'rgba(0,0,0,0.24)');
    ctx.fillStyle = depthGrad;
    ctx.fillRect(0, slideY, W, cardH);

    // Noise
    ctx.save();
    ctx.globalAlpha = 0.04;
    for (let i = 0; i < 150; i++) {
      ctx.fillStyle = Math.random() > 0.5 ? '#fff' : '#000';
      ctx.fillRect(Math.random() * W, slideY + Math.random() * cardH, 2, 2);
    }
    ctx.restore();

    // Gameplay
    const gpMargin = 30;
    const gpW = config.gameplayW || 340;
    const gpH = config.gameplayH || (cardH - gpMargin * 2);
    const gpX = config.gameplayX ?? gpMargin;
    const gpY = (config.gameplayY ?? gpMargin) + slideY;
    const hasGP = drawGameplayInRect(gpX, gpY, gpW, gpH, 14);

    // Text
    const textX = hasGP ? gpX + gpW + 30 : gpMargin;
    const textMaxW = W - textX - 40;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    let textY = slideY + 30;
    const textShadow = bgLum > 0.72 ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.52)';

    ctx.save();
    ctx.shadowColor = textShadow;
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 2;

    const titleSz = Math.round(48 * ts);
    ctx.fillStyle = inkColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.15)) + 10;

    const artistSz = Math.round(33 * ts);
    ctx.fillStyle = rgba(inkColor, 0.94);
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 10;

    const gameSz = Math.round(29 * ts);
    ctx.fillStyle = rgba(inkColor, 0.92);
    ctx.font = `800 ${gameSz}px ${font}`;
    textY = wrapText(ctx, config.gameName, textX, textY, textMaxW, Math.round(gameSz * 1.18)) + 6;

    if (config.gameStudio) {
      const studioSz = Math.round(22 * ts);
      ctx.fillStyle = rgba(inkColor, 0.78);
      ctx.font = `600 ${studioSz}px ${font}`;
      textY = wrapText(ctx, config.gameStudio, textX, textY, textMaxW, Math.round(studioSz * 1.24)) + 6;
    }

    if (config.gameYear) {
      const yearSz = Math.round(36 * ts);
      ctx.fillStyle = rgba(inkColor, 0.88);
      ctx.font = `800 ${yearSz}px ${font}`;
      ctx.textAlign = 'right';
      ctx.fillText(config.gameYear, W - 40, Math.min(textY, slideY + cardH - yearSz - 16), textMaxW);
    }
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 2: GLASSMORPHISM FLOATING (high-contrast smoked glass)
  // ═══════════════════════════════════════
  function drawCardGlass(font, fontColor, introSlide) {
    const ts = getCardTextScale();
    const cardW = 860;
    const cardH = config.cardHeight || 260;
    const cardX = CX - cardW / 2;
    const cardY = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 80;
    const r = 24;
    const accent = config.accentColor || '#a78bfa';

    // Smoked dark frosted glass background (readable over ANY bright/busy video)
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 34;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    const glassGrad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
    glassGrad.addColorStop(0, 'rgba(18, 20, 38, 0.82)');
    glassGrad.addColorStop(1, 'rgba(8, 10, 22, 0.88)');
    ctx.fillStyle = glassGrad;
    ctx.fill();
    ctx.restore();

    // Subtle upper glass sheen + accent top highlight
    ctx.save();
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.clip();
    const sheen = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH * 0.45);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.11)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(cardX, cardY, cardW, cardH * 0.45);

    const borderGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY);
    borderGrad.addColorStop(0, 'transparent');
    borderGrad.addColorStop(0.25, rgba(accent, 0.75));
    borderGrad.addColorStop(0.75, rgba(config.secondaryColor || accent, 0.55));
    borderGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = borderGrad;
    ctx.fillRect(cardX, cardY, cardW, 3);
    ctx.restore();

    // Crisp outer glass border
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Gameplay on left
    const gpMargin = 22;
    const gpW = config.gameplayW || 200;
    const gpH = config.gameplayH || (cardH - gpMargin * 2);
    const gpX = cardX + gpMargin;
    const gpY = cardY + gpMargin;
    const hasGP = drawGameplayInRect(gpX, gpY, gpW, gpH, 14);

    // Text
    const textX = hasGP ? gpX + gpW + 24 : cardX + 32;
    const textMaxW = cardX + cardW - textX - 28;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    let textY = cardY + 24;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 2;

    const titleSz = Math.round(38 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.16)) + 8;

    const artistSz = Math.round(28 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `600 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 12;
    ctx.restore();

    // Divider
    const divGrad = ctx.createLinearGradient(textX, 0, textX + textMaxW, 0);
    divGrad.addColorStop(0, rgba(accent, 0.55));
    divGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = divGrad;
    ctx.fillRect(textX, textY, textMaxW, 1.5);
    textY += 12;

    // Game Name badge + Year/Studio
    const gameLabel = [config.gameName, config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    const tagH = drawGameTagPill(gameLabel, textX, textY, textMaxW, accent, Math.round(20 * ts), false);
    textY += tagH + 6;

    if (config.gameStudio) {
      const studioSz = Math.round(18 * ts);
      ctx.fillStyle = rgba(fontColor, 0.78);
      ctx.font = `600 ${studioSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio, textX, textY, textMaxW, Math.round(studioSz * 1.25));
    }
  }

  // ═══════════════════════════════════════
  // STYLE 3: MINIMAL — text only, crisp contrast
  // ═══════════════════════════════════════
  function drawCardMinimal(font, fontColor, introSlide) {
    const ts = getCardTextScale();
    const baseY = H * (config.cardPositionY ?? 0.80) + (1 - introSlide) * 60;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);

    // Subtle soft radial dark backdrop behind minimal text so it stays readable over bright videos
    ctx.save();
    const scrim = ctx.createRadialGradient(CX, baseY + 95, 40, CX, baseY + 95, 520);
    scrim.addColorStop(0, 'rgba(4, 4, 12, 0.52)');
    scrim.addColorStop(1, 'rgba(4, 4, 12, 0)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, baseY - 60, W, 360);
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    let textY = baseY;

    // Title
    const titleSz = Math.round(54 * ts);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.92)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, CX, textY, W - 80, Math.round(titleSz * 1.15));
    ctx.restore();
    textY += 8;

    // Artist (crisp & prominent)
    const artistSz = Math.round(33 * ts);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, CX, textY, W - 80, Math.round(artistSz * 1.18));
    ctx.restore();
    textY += 16;

    // Accent separator line
    const lineW = 140;
    const lineGrad = ctx.createLinearGradient(CX - lineW, textY, CX + lineW, textY);
    lineGrad.addColorStop(0, 'transparent');
    lineGrad.addColorStop(0.5, readableAccent);
    lineGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(CX - lineW, textY, lineW * 2, 2.5);
    textY += 16;

    // Game name + year (high-contrast readable accent + strong shadow)
    const gameSz = Math.round(25 * ts);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.92)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = readableAccent;
    ctx.font = `800 ${gameSz}px 'Space Mono', monospace`;
    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join('  ·  ').toUpperCase();
    wrapText(ctx, gameStr, CX, textY, W - 80, Math.round(gameSz * 1.24));
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 4: NEON — floating with glow border
  // ═══════════════════════════════════════
  function drawCardNeon(font, fontColor, introSlide) {
    const ts = getCardTextScale();
    const cardW = 840;
    const cardH = config.cardHeight || 250;
    const cardX = CX - cardW / 2;
    const cardY = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 80;
    const r = 18;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);

    // Dark background
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.fillStyle = 'rgba(4, 4, 16, 0.92)';
    ctx.fill();

    // Multi-layer neon glow border
    [
      { width: 12, alpha: 0.08 },
      { width:  6, alpha: 0.16 },
      { width:  2.5, alpha: 0.55 },
      { width:  1.2, alpha: 0.95 },
    ].forEach(({ width, alpha }) => {
      roundRect(ctx, cardX, cardY, cardW, cardH, r);
      ctx.strokeStyle = rgba(accent, alpha);
      ctx.lineWidth = width;
      ctx.stroke();
    });

    // Corner accent marks
    const mk = 20, mkT = 3;
    ctx.fillStyle = readableAccent;
    [
      [cardX, cardY], [cardX + cardW - mk, cardY],
      [cardX, cardY + cardH - mkT], [cardX + cardW - mk, cardY + cardH - mkT],
    ].forEach(([x, y]) => ctx.fillRect(x, y, mk, mkT));
    [
      [cardX, cardY], [cardX + cardW - mkT, cardY],
      [cardX, cardY + cardH - mk], [cardX + cardW - mkT, cardY + cardH - mk],
    ].forEach(([x, y]) => ctx.fillRect(x, y, mkT, mk));

    // Gameplay
    const gpMargin = 20;
    const gpW = config.gameplayW || 190;
    const gpH = cardH - gpMargin * 2;
    const hasGP = drawGameplayInRect(cardX + gpMargin, cardY + gpMargin, gpW, gpH, 10);

    const textX = hasGP ? cardX + gpMargin + gpW + 22 : cardX + 30;
    const textMaxW = cardX + cardW - textX - 28;

    // Accent label
    ctx.fillStyle = readableAccent;
    ctx.font = `700 ${Math.round(14 * ts)}px 'Space Mono', monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('NOW PLAYING', textX, cardY + 18, textMaxW);

    let textY = cardY + 18 + Math.round(22 * ts);

    // Title with glow
    const titleSz = Math.round(38 * ts);
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 12;
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.15)) + 6;
    ctx.restore();

    // Composer (bright & legible)
    const artistSz = Math.round(27 * ts);
    ctx.fillStyle = rgba(fontColor, 0.90);
    ctx.font = `600 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 10;

    // Neon divider
    const divGrad = ctx.createLinearGradient(textX, 0, textX + 260, 0);
    divGrad.addColorStop(0, readableAccent);
    divGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = divGrad;
    ctx.fillRect(textX, textY, 260, 1.5);
    textY += 10;

    // Game name (large, crisp readable accent)
    const gameSz = Math.round(22 * ts);
    ctx.fillStyle = readableAccent;
    ctx.font = `800 ${gameSz}px 'Space Mono', monospace`;
    textY = wrapText(ctx, (config.gameName || '').toUpperCase(), textX, textY, textMaxW - 90, Math.round(gameSz * 1.2)) + 4;

    if (config.gameStudio) {
      const studioSz = Math.round(17 * ts);
      ctx.fillStyle = rgba(fontColor, 0.72);
      ctx.font = `600 ${studioSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio, textX, textY, textMaxW - 90, Math.round(studioSz * 1.2));
    }

    if (config.gameYear) {
      ctx.fillStyle = readableAccent;
      ctx.font = `800 ${Math.round(28 * ts)}px ${font}`;
      ctx.textAlign = 'right';
      ctx.fillText(config.gameYear, cardX + cardW - 24, cardY + cardH - Math.round(44 * ts), 130);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 5: SPLIT — left text / right album art or gameplay
  // ═══════════════════════════════════════
  function drawCardSplit(font, fontColor, introSlide) {
    const ts = getCardTextScale();
    const cardW  = 900;
    const cardH  = config.cardHeight || 255;
    const cardX  = CX - cardW / 2 + (1 - introSlide) * -80;
    const cardY  = H * (config.cardPositionY ?? 0.69);
    const r      = 20;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);

    // Card background
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.fillStyle = 'rgba(8, 8, 22, 0.92)';
    ctx.fill();

    // Accent border
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = rgba(accent, 0.45);
    ctx.lineWidth = 2;
    ctx.stroke();

    // Vertical divider
    const divX = cardX + cardW * 0.62;
    ctx.fillStyle = rgba(accent, 0.28);
    ctx.fillRect(divX, cardY + 20, 1.5, cardH - 40);

    // ── Left: text content ──
    const textX   = cardX + 28;
    const textMaxW = divX - textX - 20;
    let   textY   = cardY + 22;

    ctx.textAlign    = 'left';
    ctx.textBaseline = 'top';

    // Game pill at top (immediately anchors which game it is!)
    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    if (gameStr) {
      const tagH = drawGameTagPill(gameStr, textX, textY, textMaxW, accent, Math.round(19 * ts), false);
      textY += tagH + 12;
    }

    // Track title
    const titleSz = Math.round(37 * ts);
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur  = 8;
    ctx.fillStyle   = fontColor;
    ctx.font        = `900 ${titleSz}px ${font}`;
    ctx.textAlign   = 'left';
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.15)) + 6;
    ctx.restore();

    // Artist (bright & clear)
    const artistSz = Math.round(26 * ts);
    ctx.fillStyle = rgba(fontColor, 0.90);
    ctx.font      = `600 ${artistSz}px ${font}`;
    ctx.textAlign = 'left';
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 6;

    if (config.gameStudio) {
      const studioSz = Math.round(17 * ts);
      ctx.fillStyle = readableAccent;
      ctx.font      = `600 ${studioSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio, textX, textY, textMaxW, Math.round(studioSz * 1.2));
    }

    // ── Right: gameplay thumbnail or cover / accent block ──
    const thumbX = divX + 18;
    const thumbW = cardX + cardW - thumbX - 18;
    const thumbH = cardH - 36;
    const thumbY = cardY + 18;
    const thumbR = 12;

    const didDraw = drawGameplayInRect(thumbX, thumbY, thumbW, thumbH, thumbR);
    if (!didDraw) {
      if (coverImg || gameImg) {
        ctx.save();
        roundRect(ctx, thumbX, thumbY, thumbW, thumbH, thumbR);
        ctx.clip();
        drawImageCover(ctx, gameImg || coverImg, thumbX, thumbY, thumbW, thumbH);
        ctx.restore();
        roundRect(ctx, thumbX, thumbY, thumbW, thumbH, thumbR);
        ctx.strokeStyle = rgba(accent, 0.45);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        roundRect(ctx, thumbX, thumbY, thumbW, thumbH, thumbR);
        const grad = ctx.createLinearGradient(thumbX, thumbY, thumbX + thumbW, thumbY + thumbH);
        grad.addColorStop(0, rgba(accent, 0.34));
        grad.addColorStop(1, rgba(accent, 0.08));
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.fillStyle = rgba(fontColor, 0.78);
        ctx.font      = `700 ${Math.round(20 * ts)}px ${font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(config.gameName || '', thumbX + thumbW / 2, thumbY + thumbH / 2, thumbW - 20);
      }
    }
  }

  // ═══════════════════════════════════════
  // STYLE 6: CINEMATIC — full-width banner with letterbox bars
  // ═══════════════════════════════════════
  function drawCardCinematic(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const barH   = config.cardHeight || 235;
    const barY   = H * (config.cardPositionY ?? 0.73) + (1 - introSlide) * 60;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);

    // Letterbox bars
    const topBarH = 4;
    ctx.fillStyle = rgba(accent, 0.8);
    ctx.fillRect(0, barY - topBarH, W, topBarH);
    ctx.fillRect(0, barY + barH, W, topBarH);

    // Dark cinematic strip
    const grad = ctx.createLinearGradient(0, barY, 0, barY + barH);
    grad.addColorStop(0,   'rgba(0,0,0,0.93)');
    grad.addColorStop(0.5, 'rgba(6,6,18,0.97)');
    grad.addColorStop(1,   'rgba(0,0,0,0.93)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, barY, W, barH);

    // Subtle left-side accent glow
    const glowGrad = ctx.createLinearGradient(0, barY, 260, barY);
    glowGrad.addColorStop(0, rgba(accent, 0.28));
    glowGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, barY, 260, barH);

    const padX = 56;
    const midY = barY + barH / 2;

    // Director-style uppercase game name top-left (large & readable!)
    ctx.textAlign    = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle    = readableAccent;
    ctx.font         = `800 ${Math.round(23 * ts)}px 'Space Mono', monospace`;
    const gameName = (config.gameName || '').toUpperCase();
    ctx.fillText(gameName, padX, barY + 22, W - padX * 2 - 140);

    // Large title centered vertically
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur  = 20;
    ctx.fillStyle   = fontColor;
    ctx.font        = `900 ${Math.round(54 * ts)}px ${font}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(config.trackTitle || '', padX, midY + 2, W - padX * 2);
    ctx.restore();

    // Artist + optional studio bottom-left (crisp & bright)
    const artistLine = [config.artist, config.gameStudio].filter(Boolean).join('  —  ');
    ctx.fillStyle    = rgba(fontColor, 0.90);
    ctx.font         = `600 ${Math.round(27 * ts)}px ${font}`;
    ctx.textBaseline = 'bottom';
    ctx.fillText(artistLine, padX, barY + barH - 22, W - padX * 2);

    // Year badge top-right
    if (config.gameYear) {
      ctx.textAlign    = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle    = readableAccent;
      ctx.font         = `800 ${Math.round(32 * ts)}px ${font}`;
      ctx.fillText(config.gameYear, W - padX, barY + 18);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 7: POLAROID — photo card with warm paper border
  // ═══════════════════════════════════════
  function drawCardPolaroid(font, fontColor, introSlide) {
    const ts       = getCardTextScale();
    const cardW    = 520;
    const padding  = 20;
    const photoSize = cardW - padding * 2;
    const textAreaH = Math.round(148 * Math.max(1, ts * 0.95));
    const cardH    = padding + photoSize + 10 + textAreaH + padding;
    const cardX    = CX - cardW / 2;
    const cardY    = H * (config.cardPositionY ?? 0.50) + (1 - introSlide) * 80;
    const tilt     = (2 * Math.PI) / 180;

    ctx.save();
    ctx.translate(CX, cardY + cardH / 2);
    ctx.rotate(tilt);
    ctx.translate(-CX, -(cardY + cardH / 2));

    // Drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.58)';
    ctx.shadowBlur   = 30;
    ctx.shadowOffsetX = 6;
    ctx.shadowOffsetY = 12;
    ctx.fillStyle = '#f3eee6';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.restore();

    // Paper background
    ctx.fillStyle = '#f3eee6';
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Photo area
    const photoX = cardX + padding;
    const photoY = cardY + padding;

    if (coverImg || gameImg) {
      const img = coverImg || gameImg;
      ctx.save();
      ctx.beginPath();
      ctx.rect(photoX, photoY, photoSize, photoSize);
      ctx.clip();
      drawImageCover(ctx, img, photoX, photoY, photoSize, photoSize);
      ctx.fillStyle = 'rgba(160,100,40,0.06)';
      ctx.fillRect(photoX, photoY, photoSize, photoSize);
      ctx.restore();
    } else {
      const accent = config.accentColor || '#a78bfa';
      const grad = ctx.createLinearGradient(photoX, photoY, photoX + photoSize, photoY + photoSize);
      grad.addColorStop(0, rgba(accent, 0.65));
      grad.addColorStop(1, rgba(config.secondaryColor || accent, 0.35));
      ctx.fillStyle = grad;
      ctx.fillRect(photoX, photoY, photoSize, photoSize);
    }

    // Photo border
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(photoX, photoY, photoSize, photoSize);

    // Text area (high-contrast dark ink on warm paper)
    let textY = photoY + photoSize + 14;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const titleSz = Math.round(30 * ts);
    ctx.fillStyle = '#120f0b';
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, cardX + padding, textY, cardW - padding * 2, Math.round(titleSz * 1.16)) + 5;

    const artistSz = Math.round(23 * ts);
    ctx.fillStyle = '#2d251d';
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, cardX + padding, textY, cardW - padding * 2, Math.round(artistSz * 1.18)) + 6;

    const gameSz = Math.round(18 * ts);
    ctx.fillStyle = '#4a3d2f';
    ctx.font = `700 ${gameSz}px 'Space Mono', monospace`;
    const gameLine = [config.gameName, config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    wrapText(ctx, gameLine, cardX + padding, textY, cardW - padding * 2, Math.round(gameSz * 1.24));

    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 8: PLAYER — Spotify / Streaming audio player card
  // ═══════════════════════════════════════
  function drawCardPlayer(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 890;
    const cardH  = config.cardHeight || 270;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 70;
    const r      = 26;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);

    // Frosted dark player container
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.62)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 14;
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    const bgGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    bgGrad.addColorStop(0, 'rgba(14, 15, 28, 0.92)');
    bgGrad.addColorStop(1, 'rgba(8, 9, 18, 0.95)');
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.restore();

    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = rgba(accent, 0.42);
    ctx.lineWidth = 2;
    ctx.stroke();

    // Left square art / gameplay
    const pad = 22;
    const barZoneH = 66;
    const artSize = Math.max(96, Math.min(168, cardH - barZoneH - pad - 10));
    const artX = cardX + pad;
    const artY = cardY + pad;

    const didGP = drawGameplayInRect(artX, artY, artSize, artSize, 16);
    if (!didGP) {
      if (coverImg || gameImg) {
        ctx.save();
        roundRect(ctx, artX, artY, artSize, artSize, 16);
        ctx.clip();
        drawImageCover(ctx, coverImg || gameImg, artX, artY, artSize, artSize);
        ctx.restore();
      } else {
        roundRect(ctx, artX, artY, artSize, artSize, 16);
        ctx.fillStyle = rgba(accent, 0.22);
        ctx.fill();
      }
      roundRect(ctx, artX, artY, artSize, artSize, 16);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Right info stack
    const textX = artX + artSize + 22;
    const textMaxW = cardX + cardW - textX - pad;
    let textY = artY + 2;

    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    if (gameStr) {
      const tagH = drawGameTagPill(gameStr, textX, textY, textMaxW, accent, Math.round(19 * ts), false);
      textY += tagH + 10;
    }

    const titleSz = Math.round(36 * ts);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.15)) + 6;

    const artistSz = Math.round(26 * ts);
    ctx.fillStyle = rgba(fontColor, 0.90);
    ctx.font = `600 ${artistSz}px ${font}`;
    wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.16));

    // Bottom live progress bar + transport controls
    const barX = cardX + pad;
    const barW = cardW - pad * 2;
    const barY = cardY + cardH - 54;

    const expStart = config.exportStart || 0;
    const expDur = Math.max(1, (config.exportEnd || audioDuration || 30) - expStart);
    const relTime = inThumbRender
      ? expDur * 0.42
      : Math.max(0, Math.min(expDur, audioCurrentTime - expStart));
    const progress = Math.max(0.02, Math.min(1, relTime / expDur));

    // Track rail
    roundRect(ctx, barX, barY, barW, 8, 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fill();

    // Active fill
    roundRect(ctx, barX, barY, Math.max(8, barW * progress), 8, 4);
    const fillGrad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    fillGrad.addColorStop(0, accent);
    fillGrad.addColorStop(1, readableAccent);
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Playhead dot
    const dotX = barX + barW * progress;
    ctx.beginPath();
    ctx.arc(dotX, barY + 4, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Timestamps + minimal transport icons
    const metaY = barY + 20;
    ctx.font = `700 18px 'Space Mono', monospace`;
    ctx.textBaseline = 'top';
    ctx.fillStyle = rgba(fontColor, 0.80);
    ctx.textAlign = 'left';
    ctx.fillText(fmtCardSec(relTime), barX, metaY);
    ctx.textAlign = 'right';
    ctx.fillText(fmtCardSec(expDur), barX + barW, metaY);

    // Crisp pure-vector Spotify/Apple Music transport controls (no OS color emojis)
    const ctrlY = metaY + 9;
    ctx.save();
    // Center Pause button (white circle + 2 dark vertical bars)
    ctx.beginPath();
    ctx.arc(CX, ctrlY, 14, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = '#0a0b16';
    roundRect(ctx, CX - 5.2, ctrlY - 6, 3.6, 12, 1.4);
    ctx.fill();
    roundRect(ctx, CX + 1.6, ctrlY - 6, 3.6, 12, 1.4);
    ctx.fill();

    // Previous track vector icon (|<)
    ctx.fillStyle = rgba(fontColor, 0.82);
    const prevX = CX - 44;
    roundRect(ctx, prevX - 8, ctrlY - 6.5, 2.6, 13, 1);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(prevX - 4.5, ctrlY);
    ctx.lineTo(prevX + 6.5, ctrlY - 6.5);
    ctx.lineTo(prevX + 6.5, ctrlY + 6.5);
    ctx.closePath();
    ctx.fill();

    // Next track vector icon (>|)
    const nextX = CX + 44;
    ctx.beginPath();
    ctx.moveTo(nextX + 4.5, ctrlY);
    ctx.lineTo(nextX - 6.5, ctrlY - 6.5);
    ctx.lineTo(nextX - 6.5, ctrlY + 6.5);
    ctx.closePath();
    ctx.fill();
    roundRect(ctx, nextX + 5.4, ctrlY - 6.5, 2.6, 13, 1);
    ctx.fill();
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 9: RETRO HUD — RPG / Console menu frame
  // ═══════════════════════════════════════
  function drawCardRetroHud(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 920;
    const cardH  = config.cardHeight || 265;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 70;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);
    const headerH = Math.round(48 * Math.max(1, ts * 0.9));

    // Classic RPG deep navy/charcoal panel
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.72)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = 'rgba(7, 10, 28, 0.94)';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.restore();

    // Double crisp pixel-style frame
    ctx.strokeStyle = readableAccent;
    ctx.lineWidth = 4;
    ctx.strokeRect(cardX + 2, cardY + 2, cardW - 4, cardH - 4);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cardX + 9, cardY + 9, cardW - 18, cardH - 18);

    // Top HUD header bar (Game Name + Year super visible!)
    ctx.fillStyle = rgba(accent, 0.28);
    ctx.fillRect(cardX + 10, cardY + 10, cardW - 20, headerH);
    ctx.fillStyle = readableAccent;
    ctx.fillRect(cardX + 10, cardY + 10 + headerH, cardW - 20, 2);

    // Vector RPG play arrow + Game Name (no OS color emoji fallback)
    const hdrCy = cardY + 10 + headerH / 2 + 1;
    ctx.save();
    ctx.fillStyle = readableAccent;
    ctx.beginPath();
    ctx.moveTo(cardX + 26, hdrCy - 7);
    ctx.lineTo(cardX + 38, hdrCy);
    ctx.lineTo(cardX + 26, hdrCy + 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(22 * ts)}px 'Space Mono', monospace`;
    const gameHeader = (config.gameName || 'VGM SOUNDTRACK').toUpperCase();
    ctx.fillText(gameHeader, cardX + 48, hdrCy, cardW - 200);

    if (config.gameYear) {
      ctx.textAlign = 'right';
      ctx.fillStyle = readableAccent;
      ctx.font = `800 ${Math.round(22 * ts)}px 'Space Mono', monospace`;
      ctx.fillText(`[${config.gameYear}]`, cardX + cardW - 26, cardY + 10 + headerH / 2 + 1);
    }

    // Body: optional gameplay on left + bold track/composer on right
    const bodyY = cardY + 10 + headerH + 16;
    const bodyH = cardY + cardH - bodyY - 20;
    const gpW = config.gameplayW || 220;
    const hasGP = drawGameplayInRect(cardX + 24, bodyY, gpW, Math.max(80, bodyH), 6);

    const textX = hasGP ? cardX + 24 + gpW + 24 : cardX + 28;
    const textMaxW = cardX + cardW - textX - 28;
    let textY = bodyY + 2;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const titleSz = Math.round(40 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 8;

    const artistSz = Math.round(28 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist ? `♪ ${config.artist}` : '', textX, textY, textMaxW, Math.round(artistSz * 1.16)) + 6;

    if (config.gameStudio) {
      const studioSz = Math.round(18 * ts);
      ctx.fillStyle = readableAccent;
      ctx.font = `600 ${studioSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio.toUpperCase(), textX, textY, textMaxW, Math.round(studioSz * 1.2));
    }
  }

  // ═══════════════════════════════════════
  // STYLE 10: PILL — Compact floating capsule
  // ═══════════════════════════════════════
  function drawCardPill(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 940;
    const cardH  = config.cardHeight || 205;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.74) + (1 - introSlide) * 65;
    const rad    = Math.min(cardH / 2, 46);
    const accent = config.accentColor || '#a78bfa';

    // Deep floating capsule
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 10;
    roundRect(ctx, cardX, cardY, cardW, cardH, rad);
    ctx.fillStyle = 'rgba(9, 10, 22, 0.92)';
    ctx.fill();
    ctx.restore();

    roundRect(ctx, cardX, cardY, cardW, cardH, rad);
    ctx.strokeStyle = rgba(accent, 0.75);
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Left rounded preview (gameplay or cover art)
    const pad = 20;
    const mediaH = cardH - pad * 2;
    const mediaW = Math.min(220, Math.round(mediaH * 1.25));
    const mediaX = cardX + pad + 4;
    const mediaY = cardY + pad;

    const didGP = drawGameplayInRect(mediaX, mediaY, mediaW, mediaH, Math.min(mediaH / 2, 28));
    let hasLeft = didGP;
    if (!didGP && (coverImg || gameImg)) {
      const sq = mediaH;
      ctx.save();
      roundRect(ctx, mediaX, mediaY, sq, sq, sq / 2);
      ctx.clip();
      drawImageCover(ctx, coverImg || gameImg, mediaX, mediaY, sq, sq);
      ctx.restore();
      roundRect(ctx, mediaX, mediaY, sq, sq, sq / 2);
      ctx.strokeStyle = rgba(accent, 0.7);
      ctx.lineWidth = 2.5;
      ctx.stroke();
      hasLeft = true;
    }

    const leftW = didGP ? mediaW : (hasLeft ? mediaH : 0);
    const textX = hasLeft ? mediaX + leftW + 24 : cardX + 38;
    const textMaxW = cardX + cardW - textX - 34;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let textY = cardY + 22;

    const titleSz = Math.round(37 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 6;

    const artistSz = Math.round(26 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `600 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.16)) + 10;

    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    drawGameTagPill(gameStr, textX, textY, textMaxW, accent, Math.round(19 * ts), true);
  }

  // ═══════════════════════════════════════
  // STYLE 11: EDITORIAL — Bold collector magazine card
  // ═══════════════════════════════════════
  function drawCardEditorial(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 920;
    const cardH  = config.cardHeight || 255;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 70;
    const r      = 16;
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.fillStyle = 'rgba(10, 10, 18, 0.92)';
    ctx.fill();
    ctx.restore();

    // Bold left vertical accent stripe clipped to card
    ctx.save();
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(cardX, cardY, 12, cardH);
    ctx.restore();

    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Optional compact gameplay on right
    const gpW = config.gameplayW || 240;
    const gpH = cardH - 40;
    const gpX = cardX + cardW - gpW - 22;
    const gpY = cardY + 20;
    const hasGP = drawGameplayInRect(gpX, gpY, gpW, gpH, 12);

    const textX = cardX + 34;
    const textMaxW = (hasGP ? gpX - 22 : cardX + cardW - 30) - textX;
    let textY = cardY + 24;

    // Top row: Solid high-contrast GAME badge + Year
    const gameLabel = (config.gameName || 'VGM').toUpperCase();
    const tagH = drawGameTagPill(gameLabel, textX, textY, textMaxW - 90, accent, Math.round(21 * ts), true);
    if (config.gameYear) {
      ctx.save();
      ctx.font = `800 ${Math.round(24 * ts)}px 'Space Mono', monospace`;
      ctx.fillStyle = readableAccent;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(config.gameYear, textX + textMaxW, textY + tagH / 2 + 1);
      ctx.restore();
    }
    textY += tagH + 14;

    // Track Title XXL
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleSz = Math.round(42 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 8;

    // Composer + Studio
    const artistSz = Math.round(28 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px ${font}`;
    const compLine = [config.artist, config.gameStudio].filter(Boolean).join('  ·  ');
    wrapText(ctx, compLine, textX, textY, textMaxW, Math.round(artistSz * 1.18));
  }

  // ═══════════════════════════════════════
  // STYLE 12: CASSETTE — 90s Hi-Fi Audio Tape Label with spinning reels
  // ═══════════════════════════════════════
  function drawCardCassette(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 910;
    const cardH  = config.cardHeight || 280;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.67) + (1 - introSlide) * 75;
    const r      = 22;
    const accent = config.accentColor || '#fb923c';
    const headerH = Math.round(52 * Math.max(1, ts * 0.9));

    // Outer plastic cassette shell
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.68)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    const shellGrad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
    shellGrad.addColorStop(0, '#1e1f2c');
    shellGrad.addColorStop(1, '#10111a');
    ctx.fillStyle = shellGrad;
    ctx.fill();
    ctx.restore();

    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = 'rgba(255,255,255,0.20)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 4 subtle metallic corner screws
    const scOff = 14;
    [
      [cardX + scOff, cardY + scOff],
      [cardX + cardW - scOff, cardY + scOff],
      [cardX + scOff, cardY + cardH - scOff],
      [cardX + cardW - scOff, cardY + cardH - scOff],
    ].forEach(([sx, sy]) => {
      ctx.beginPath();
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fill();
    });

    // Inner recessed paper/matte sticker label
    const pad = 24;
    const lblX = cardX + pad;
    const lblY = cardY + 18;
    const lblW = cardW - pad * 2;
    const lblH = cardH - 36;
    const lblR = 12;

    ctx.save();
    roundRect(ctx, lblX, lblY, lblW, lblH, lblR);
    ctx.clip();

    // Dark warm label body
    ctx.fillStyle = '#14131d';
    ctx.fillRect(lblX, lblY, lblW, lblH);

    // Top colored accent stripe ("SIDE A  •  GAME NAME")
    ctx.fillStyle = accent;
    ctx.fillRect(lblX, lblY, lblW, headerH);

    // Thin secondary stripe right below header
    ctx.fillStyle = config.secondaryColor || '#ffffff';
    ctx.fillRect(lblX, lblY + headerH, lblW, 4);

    // Subtle ruled notebook lines on the label
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let ly = lblY + headerH + 34; ly < lblY + lblH - 12; ly += 32) {
      ctx.beginPath();
      ctx.moveTo(lblX + 16, ly);
      ctx.lineTo(lblX + lblW - 16, ly);
      ctx.stroke();
    }
    ctx.restore();

    // Label border
    roundRect(ctx, lblX, lblY, lblW, lblH, lblR);
    ctx.strokeStyle = rgba(accent, 0.55);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Header text (auto-contrasted ink on accent stripe)
    const ink = contrastInkFor(accent);
    ctx.save();
    ctx.fillStyle = ink;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `900 ${Math.round(22 * ts)}px 'Space Mono', monospace`;
    const sideText = `A  •  ${(config.gameName || 'VGM TAPE').toUpperCase()}`;
    ctx.fillText(sideText, lblX + 18, lblY + headerH / 2 + 1, lblW - 170);

    ctx.textAlign = 'right';
    ctx.font = `800 ${Math.round(19 * ts)}px 'Space Mono', monospace`;
    ctx.fillText(config.gameYear ? `HI-FI ${config.gameYear}` : 'C-60 OST', lblX + lblW - 18, lblY + headerH / 2 + 1);
    ctx.restore();

    // Body: left text + right gameplay OR animated spinning tape reels!
    const bodyY = lblY + headerH + 16;
    const bodyH = lblY + lblH - bodyY - 14;
    const rightW = 240;
    const rightX = lblX + lblW - rightW - 16;

    const didGP = drawGameplayInRect(rightX, bodyY, rightW, Math.max(80, bodyH), 10);
    if (!didGP) {
      // Translucent cassette tape window with 2 spinning spools!
      const winH = Math.min(108, Math.max(74, bodyH - 8));
      const winY = bodyY + (bodyH - winH) / 2;
      roundRect(ctx, rightX, winY, rightW, winH, 12);
      ctx.fillStyle = 'rgba(4, 4, 10, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Tape strip connecting both reels
      const reelR = Math.min(34, winH * 0.34);
      const r1x = rightX + rightW * 0.28;
      const r2x = rightX + rightW * 0.72;
      const ry = winY + winH / 2;
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(r1x, ry - reelR * 0.45, r2x - r1x, reelR * 0.9);

      [r1x, r2x].forEach((rx, idx) => {
        ctx.save();
        ctx.translate(rx, ry);
        // Spool tape ring
        ctx.beginPath();
        ctx.arc(0, 0, reelR + (idx === 0 ? 7 : 4), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(30, 24, 22, 0.95)';
        ctx.fill();
        ctx.strokeStyle = rgba(accent, 0.55);
        ctx.lineWidth = 2;
        ctx.stroke();

        // Spinning hub teeth (spins with music!)
        ctx.rotate(rotation * 2.2 + idx * 0.7);
        ctx.beginPath();
        ctx.arc(0, 0, reelR * 0.68, 0, Math.PI * 2);
        ctx.fillStyle = '#e5e7eb';
        ctx.fill();
        for (let t = 0; t < 6; t++) {
          const a = (t / 6) * Math.PI * 2;
          ctx.fillStyle = '#11121a';
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * reelR * 0.35, Math.sin(a) * reelR * 0.35);
          ctx.arc(0, 0, reelR * 0.66, a - 0.16, a + 0.16);
          ctx.closePath();
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(0, 0, reelR * 0.30, 0, Math.PI * 2);
        ctx.fillStyle = '#090910';
        ctx.fill();
        ctx.restore();
      });
    }

    const textX = lblX + 20;
    const textMaxW = rightX - textX - 18;
    let textY = bodyY + 2;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const titleSz = Math.round(38 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 8;

    const artistSz = Math.round(27 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist ? `♪ ${config.artist}` : '', textX, textY, textMaxW, Math.round(artistSz * 1.16)) + 6;

    if (config.gameStudio) {
      const studioSz = Math.round(18 * ts);
      ctx.fillStyle = ensureReadableAccent(accent);
      ctx.font = `600 ${studioSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio.toUpperCase(), textX, textY, textMaxW, Math.round(studioSz * 1.2));
    }
  }

  // ═══════════════════════════════════════
  // STYLE 13: JRPG DIALOGUE — Classic FF7 / Chrono Trigger dialogue box
  // ═══════════════════════════════════════
  function drawCardDialogue(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 940;
    const cardH  = config.cardHeight || 270;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 70;
    const r      = 16;
    const accent = config.accentColor || '#38bdf8';
    const readableAccent = ensureReadableAccent(accent);

    // Classic JRPG vertical royal-blue/tinted deep gradient
    const bgHex = config.cardBgColor && config.cardBgColor !== '#7c3aed' ? config.cardBgColor : '#122266';
    const { r: br, g: bg, b: bb } = hexToRgb(bgHex);
    const topCol = `rgba(${Math.min(255, Math.round(br * 1.35 + 14))}, ${Math.min(255, Math.round(bg * 1.35 + 18))}, ${Math.min(255, Math.round(bb * 1.45 + 32))}, 0.94)`;
    const botCol = `rgba(${Math.round(br * 0.45)}, ${Math.round(bg * 0.45)}, ${Math.round(bb * 0.55 + 12)}, 0.96)`;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    const boxGrad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
    boxGrad.addColorStop(0, topCol);
    boxGrad.addColorStop(1, botCol);
    ctx.fillStyle = boxGrad;
    ctx.fill();
    ctx.restore();

    // Iconic crisp double white JRPG border
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 4.5;
    ctx.stroke();

    roundRect(ctx, cardX + 7, cardY + 7, cardW - 14, cardH - 14, Math.max(6, r - 5));
    ctx.strokeStyle = rgba(accent, 0.55);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Protruding top-left Nameplate Tab (GAME NAME · YEAR)
    const plateText = [config.gameName || 'JRPG OST', config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    const plateFontSz = Math.round(21 * ts);
    ctx.save();
    ctx.font = `900 ${plateFontSz}px 'Space Mono', monospace`;
    const plateW = Math.min(cardW - 60, ctx.measureText(plateText).width + 44);
    const plateH = Math.round(plateFontSz * 1.85);
    const plateX = cardX + 26;
    const plateY = cardY - plateH * 0.58;

    roundRect(ctx, plateX, plateY, plateW, plateH, 10);
    ctx.fillStyle = '#090c22';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    ctx.fillStyle = readableAccent;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(plateText, plateX + 20, plateY + plateH / 2 + 1, plateW - 40);
    ctx.restore();

    // Left RPG Portrait frame (gameplay or cover art)
    const pad = 26;
    const portSize = Math.max(100, Math.min(185, cardH - pad * 2 - 12));
    const portX = cardX + pad;
    const portY = cardY + Math.round((cardH - portSize) / 2) + 6;

    const didGP = drawGameplayInRect(portX, portY, portSize, portSize, 10);
    let hasPort = didGP;
    if (!didGP && (coverImg || gameImg)) {
      ctx.save();
      roundRect(ctx, portX, portY, portSize, portSize, 10);
      ctx.clip();
      drawImageCover(ctx, coverImg || gameImg, portX, portY, portSize, portSize);
      ctx.restore();
      roundRect(ctx, portX, portY, portSize, portSize, 10);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.stroke();
      hasPort = true;
    }

    // Dialogue text block
    const textX = hasPort ? portX + portSize + 26 : cardX + 34;
    const textMaxW = cardX + cardW - textX - 44;
    let textY = cardY + 38;

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 3;

    const titleSz = Math.round(40 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.16)) + 10;

    const artistSz = Math.round(28 * ts);
    ctx.fillStyle = rgba(fontColor, 0.94);
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist ? `“${config.artist}”` : '', textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 8;

    if (config.gameStudio) {
      const studioSz = Math.round(19 * ts);
      ctx.fillStyle = readableAccent;
      ctx.font = `700 ${studioSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio.toUpperCase(), textX, textY, textMaxW, Math.round(studioSz * 1.2));
    }
    ctx.restore();

    // Blinking RPG advance triangle ▼ in bottom-right corner
    const bob = inThumbRender ? 0 : Math.sin(time * 6) * 4;
    const triX = cardX + cardW - 34;
    const triY = cardY + cardH - 28 + bob;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = readableAccent;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(triX - 10, triY - 6);
    ctx.lineTo(triX + 10, triY - 6);
    ctx.lineTo(triX, triY + 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 14: COMIC POP — Persona 5 / Jet Set Radio bold angled card
  // ═══════════════════════════════════════
  function drawCardComic(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 910;
    const cardH  = config.cardHeight || 255;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 75;
    const accent = config.accentColor || '#ef4444';
    const sec    = config.secondaryColor || '#facc15';
    const tilt   = (-1.7 * Math.PI) / 180;

    ctx.save();
    ctx.translate(CX, cardY + cardH / 2);
    ctx.rotate(tilt);
    ctx.translate(-CX, -(cardY + cardH / 2));

    // Hard zero-blur pop-art offset shadow in accent color
    ctx.fillStyle = accent;
    ctx.fillRect(cardX + 13, cardY + 13, cardW, cardH);
    ctx.strokeStyle = '#050508';
    ctx.lineWidth = 4;
    ctx.strokeRect(cardX + 13, cardY + 13, cardW, cardH);

    // Main pitch-black bold card with crisp white outer border
    ctx.fillStyle = '#0a0a10';
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Subtle diagonal comic speed-stripe accent in background corner
    ctx.save();
    ctx.beginPath();
    ctx.rect(cardX, cardY, cardW, cardH);
    ctx.clip();
    ctx.fillStyle = rgba(accent, 0.16);
    ctx.beginPath();
    ctx.moveTo(cardX + cardW - 140, cardY);
    ctx.lineTo(cardX + cardW, cardY);
    ctx.lineTo(cardX + cardW, cardY + cardH);
    ctx.lineTo(cardX + cardW - 230, cardY + cardH);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 5;
    ctx.strokeRect(cardX, cardY, cardW, cardH);

    // Top-left loud skewed ribbon for GAME NAME · YEAR
    const ribbonText = [config.gameName || 'ARCADE OST', config.gameYear].filter(Boolean).join(' // ').toUpperCase();
    const ribSz = Math.round(22 * ts);
    ctx.save();
    ctx.font = `900 ${ribSz}px 'Outfit', sans-serif`;
    const ribW = Math.min(cardW - 80, ctx.measureText(ribbonText).width + 44);
    const ribH = Math.round(ribSz * 1.75);
    const ribX = cardX - 8;
    const ribY = cardY - ribH * 0.56;

    ctx.fillStyle = '#050508';
    ctx.fillRect(ribX + 6, ribY + 6, ribW, ribH);
    ctx.fillStyle = accent;
    ctx.fillRect(ribX, ribY, ribW, ribH);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(ribX, ribY, ribW, ribH);

    ctx.fillStyle = contrastInkFor(accent);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(ribbonText, ribX + 20, ribY + ribH / 2 + 1, ribW - 36);
    ctx.restore();

    // Right gameplay inset
    const gpW = config.gameplayW || 245;
    const gpH = cardH - 44;
    const gpX = cardX + cardW - gpW - 22;
    const gpY = cardY + 22;
    const hasGP = drawGameplayInRect(gpX, gpY, gpW, gpH, 4);

    // Bold comic typography
    const textX = cardX + 28;
    const textMaxW = (hasGP ? gpX - 24 : cardX + cardW - 28) - textX;
    let textY = cardY + 36;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const titleSz = Math.round(44 * ts);
    ctx.save();
    ctx.font = `900 ${titleSz}px ${font}`;
    ctx.fillStyle = '#000000';
    wrapText(ctx, (config.trackTitle || '').toUpperCase(), textX + 4, textY + 4, textMaxW, Math.round(titleSz * 1.1));
    ctx.fillStyle = fontColor;
    textY = wrapText(ctx, (config.trackTitle || '').toUpperCase(), textX, textY, textMaxW, Math.round(titleSz * 1.1)) + 10;
    ctx.restore();

    // Composer in bright secondary highlight bar
    const artistSz = Math.round(28 * ts);
    ctx.fillStyle = ensureReadableAccent(sec);
    ctx.font = `800 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, Math.round(artistSz * 1.16)) + 6;

    if (config.gameStudio) {
      const stSz = Math.round(18 * ts);
      ctx.fillStyle = rgba(fontColor, 0.78);
      ctx.font = `700 ${stSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio.toUpperCase(), textX, textY, textMaxW, Math.round(stSz * 1.2));
    }

    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 15: VHS / CRT OSD — Retro Broadcast Camcorder Display
  // ═══════════════════════════════════════
  function drawCardVhs(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 920;
    const cardH  = config.cardHeight || 255;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 65;
    const accent = config.accentColor || '#22d3ee';
    const readableAccent = ensureReadableAccent(accent);

    // Phosphor dark monitor panel
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.75)';
    ctx.shadowBlur = 28;
    ctx.fillStyle = 'rgba(3, 9, 12, 0.90)';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.restore();

    // Subtle internal CRT scanlines
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    for (let y = cardY + 4; y < cardY + cardH; y += 5) {
      ctx.fillRect(cardX, y, cardW, 1.5);
    }
    ctx.restore();

    // Viewfinder corner brackets (camcorder OSD)
    const brk = 24;
    ctx.strokeStyle = readableAccent;
    ctx.lineWidth = 3.5;
    [
      [cardX, cardY, 1, 1],
      [cardX + cardW, cardY, -1, 1],
      [cardX, cardY + cardH, 1, -1],
      [cardX + cardW, cardY + cardH, -1, -1],
    ].forEach(([bx, by, dx, dy]) => {
      ctx.beginPath();
      ctx.moveTo(bx, by + dy * brk);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + dx * brk, by);
      ctx.stroke();
    });

    // Top OSD status bar: ● PLAY on left, live HH:MM:SS timecode on right
    const padX = 28;
    const topY = cardY + 20;
    const pulse = inThumbRender ? 1 : (0.55 + 0.45 * Math.sin(time * 5));

    ctx.save();
    ctx.beginPath();
    ctx.arc(cardX + padX + 7, topY + 11, 7, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(239, 68, 68, ${pulse})`;
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 10;
    ctx.fill();
    ctx.restore();

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(20 * ts)}px 'Space Mono', monospace`;
    ctx.fillText('PLAY', cardX + padX + 22, topY);
    const playW = ctx.measureText('PLAY').width;
    const triX0 = cardX + padX + 22 + playW + 10;
    const triCy = topY + Math.round(10 * ts);
    ctx.beginPath();
    ctx.moveTo(triX0, triCy - 7);
    ctx.lineTo(triX0 + 12, triCy);
    ctx.lineTo(triX0, triCy + 7);
    ctx.closePath();
    ctx.fill();
    ctx.fillText('SP', triX0 + 26, topY);

    // Live VHS timecode
    const tSec = inThumbRender ? 42 : Math.max(0, audioCurrentTime);
    const mm = String(Math.floor(tSec / 60)).padStart(2, '0');
    const ss = String(Math.floor(tSec % 60)).padStart(2, '0');
    const ff = String(Math.floor((tSec % 1) * 30)).padStart(2, '0');
    ctx.textAlign = 'right';
    ctx.fillStyle = readableAccent;
    ctx.fillText(`00:${mm}:${ss}:${ff}`, cardX + cardW - padX, topY);

    // Divider line
    ctx.fillStyle = rgba(accent, 0.35);
    ctx.fillRect(cardX + padX, topY + Math.round(30 * ts), cardW - padX * 2, 1.5);

    // Content area
    const bodyY = topY + Math.round(42 * ts);
    const gpW = config.gameplayW || 225;
    const gpH = Math.max(80, cardY + cardH - bodyY - 20);
    const gpX = cardX + cardW - gpW - padX;
    const hasGP = drawGameplayInRect(gpX, bodyY, gpW, gpH, 4);

    const textX = cardX + padX;
    const textMaxW = (hasGP ? gpX - 20 : cardX + cardW - padX) - textX;
    let textY = bodyY;

    // Chromatic-glow Track Title
    const titleSz = Math.round(38 * ts);
    ctx.save();
    ctx.textAlign = 'left';
    ctx.font = `900 ${titleSz}px 'Space Mono', monospace`;
    ctx.fillStyle = 'rgba(255, 45, 100, 0.5)';
    wrapText(ctx, (config.trackTitle || '').toUpperCase(), textX - 2, textY, textMaxW, Math.round(titleSz * 1.16));
    ctx.fillStyle = 'rgba(0, 245, 255, 0.5)';
    wrapText(ctx, (config.trackTitle || '').toUpperCase(), textX + 2, textY, textMaxW, Math.round(titleSz * 1.16));
    ctx.fillStyle = fontColor;
    textY = wrapText(ctx, (config.trackTitle || '').toUpperCase(), textX, textY, textMaxW, Math.round(titleSz * 1.16)) + 8;
    ctx.restore();

    // Composer
    const artistSz = Math.round(25 * ts);
    ctx.textAlign = 'left';
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px 'Space Mono', monospace`;
    textY = wrapText(ctx, config.artist || '', textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 10;

    // Highlighted Game + Year OSD block
    const gameLine = [config.gameName, config.gameYear].filter(Boolean).join(' — ').toUpperCase();
    drawGameTagPill(gameLine, textX, textY, textMaxW, accent, Math.round(20 * ts), true);
  }

  // ═══════════════════════════════════════
  // STYLE 16: VINYL SLEEVE — Luxury Audiophile / Collector Edition
  // ═══════════════════════════════════════
  function drawCardVinylSleeve(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 920;
    const cardH  = config.cardHeight || 255;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 70;
    const r      = 12;
    const accent = config.accentColor || '#fbbf24';
    const readableAccent = ensureReadableAccent(accent);

    // Matte obsidian collector card
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.72)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 14;
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    const bgGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    bgGrad.addColorStop(0, 'rgba(14, 13, 18, 0.95)');
    bgGrad.addColorStop(1, 'rgba(7, 7, 11, 0.97)');
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.restore();

    // Fine luxury outer + inner hairline borders
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = rgba(accent, 0.72);
    ctx.lineWidth = 2;
    ctx.stroke();
    roundRect(ctx, cardX + 8, cardY + 8, cardW - 16, cardH - 16, Math.max(4, r - 4));
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const pad = 28;
    const topY = cardY + 22;

    // Top metadata line: STEREO · OST on left, CAT. VGM-YEAR on right
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(16 * ts)}px 'Space Mono', monospace`;
    ctx.textAlign = 'left';
    ctx.fillStyle = readableAccent;
    ctx.fillText('HI-FI STEREO  •  ORIGINAL SOUNDTRACK', cardX + pad, topY);

    ctx.textAlign = 'right';
    ctx.fillStyle = rgba(fontColor, 0.72);
    ctx.fillText(`CAT. VGM-${config.gameYear || '001'}`, cardX + cardW - pad, topY);

    // Fine gold/accent rule
    const ruleY = topY + Math.round(28 * ts);
    ctx.fillStyle = rgba(accent, 0.45);
    ctx.fillRect(cardX + pad, ruleY, cardW - pad * 2, 1.2);

    // Optional right gameplay
    const bodyY = ruleY + 14;
    const gpW = config.gameplayW || 225;
    const gpH = Math.max(80, cardY + cardH - bodyY - 22);
    const gpX = cardX + cardW - gpW - pad;
    const hasGP = drawGameplayInRect(gpX, bodyY, gpW, gpH, 8);

    const textX = cardX + pad;
    const textMaxW = (hasGP ? gpX - 24 : cardX + cardW - pad) - textX;
    let textY = bodyY;

    // Prominent uppercase Game Name header
    ctx.textAlign = 'left';
    const gameSz = Math.round(23 * ts);
    ctx.fillStyle = readableAccent;
    ctx.font = `800 ${gameSz}px 'Space Mono', monospace`;
    textY = wrapText(ctx, (config.gameName || '').toUpperCase(), textX, textY, textMaxW, Math.round(gameSz * 1.2)) + 6;

    // Elegant XXL Track Title
    const titleSz = Math.round(42 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 8;

    // Composer & Studio
    const artistSz = Math.round(26 * ts);
    ctx.fillStyle = rgba(fontColor, 0.90);
    ctx.font = `600 ${artistSz}px ${font}`;
    const compLine = [config.artist, config.gameStudio].filter(Boolean).join('  —  ');
    wrapText(ctx, compLine, textX, textY, textMaxW, Math.round(artistSz * 1.18));
  }

  // ═══════════════════════════════════════
  // STYLE 17: WINDOWS 95 / 98 — Classic 3D Beveled Retro OS Window
  // ═══════════════════════════════════════
  function drawCardWin95(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 920;
    const cardH  = config.cardHeight || 275;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 70;
    const accent = config.accentColor || '#008080';
    const titleBarH = 44;
    const statusH   = 32;

    // 3D beveled outer Win95 shell
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.62)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 12;
    ctx.fillStyle = '#c0c0c0';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.restore();

    // Raised 3D outer bevel (white top/left, dark bottom/right)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cardX, cardY, cardW, 4);
    ctx.fillRect(cardX, cardY, 4, cardH);
    ctx.fillStyle = '#dfdfdf';
    ctx.fillRect(cardX + 4, cardY + 4, cardW - 8, 2);
    ctx.fillRect(cardX + 4, cardY + 4, 2, cardH - 8);
    ctx.fillStyle = '#404040';
    ctx.fillRect(cardX, cardY + cardH - 4, cardW, 4);
    ctx.fillRect(cardX + cardW - 4, cardY, 4, cardH);
    ctx.fillStyle = '#808080';
    ctx.fillRect(cardX + 4, cardY + cardH - 6, cardW - 8, 2);
    ctx.fillRect(cardX + cardW - 6, cardY + 4, 2, cardH - 8);

    // Classic navy-to-accent Win95 title bar
    const tbX = cardX + 8;
    const tbY = cardY + 8;
    const tbW = cardW - 16;
    const tbGrad = ctx.createLinearGradient(tbX, tbY, tbX + tbW, tbY);
    tbGrad.addColorStop(0, '#000080');
    tbGrad.addColorStop(1, accent);
    ctx.fillStyle = tbGrad;
    ctx.fillRect(tbX, tbY, tbW, titleBarH);

    // Pure-vector mini CD/sound icon on titlebar left
    ctx.beginPath();
    ctx.arc(tbX + 20, tbY + titleBarH / 2, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#e2e8f0';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tbX + 20, tbY + titleBarH / 2, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#000080';
    ctx.fill();

    // Titlebar path text
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(19 * ts)}px 'Space Mono', monospace`;
    const winTitle = `C:\\VGM\\${(config.gameName || 'SOUNDTRACK').toUpperCase()}.WAV`;
    ctx.fillText(winTitle, tbX + 38, tbY + titleBarH / 2 + 1, tbW - 150);

    // Pure-vector 3D Win95 window buttons: [ _ ] [ □ ] [ × ]
    const btnSz = 28;
    const btnY = tbY + (titleBarH - btnSz) / 2;
    ['min', 'max', 'close'].forEach((kind, idx) => {
      const bx = tbX + tbW - 8 - (3 - idx) * (btnSz + 4);
      ctx.fillStyle = '#c0c0c0';
      ctx.fillRect(bx, btnY, btnSz, btnSz);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(bx, btnY, btnSz, 2);
      ctx.fillRect(bx, btnY, 2, btnSz);
      ctx.fillStyle = '#404040';
      ctx.fillRect(bx, btnY + btnSz - 2, btnSz, 2);
      ctx.fillRect(bx + btnSz - 2, btnY, 2, btnSz);

      ctx.strokeStyle = '#000000';
      ctx.fillStyle = '#000000';
      ctx.lineWidth = 2.4;
      if (kind === 'min') {
        ctx.fillRect(bx + 7, btnY + btnSz - 9, 12, 3);
      } else if (kind === 'max') {
        ctx.strokeRect(bx + 7, btnY + 7, 13, 12);
        ctx.fillRect(bx + 7, btnY + 7, 13, 3.5);
      } else {
        ctx.beginPath();
        ctx.moveTo(bx + 8, btnY + 8);
        ctx.lineTo(bx + btnSz - 8, btnY + btnSz - 8);
        ctx.moveTo(bx + btnSz - 8, btnY + 8);
        ctx.lineTo(bx + 8, btnY + btnSz - 8);
        ctx.stroke();
      }
    });

    // Recessed dark-terminal inner viewport (high contrast on all fonts!)
    const inX = cardX + 12;
    const inY = tbY + titleBarH + 8;
    const inW = cardW - 24;
    const inH = cardH - titleBarH - statusH - 30;
    ctx.fillStyle = '#0b0e18';
    ctx.fillRect(inX, inY, inW, inH);
    // Sunken 3D bevel
    ctx.fillStyle = '#404040';
    ctx.fillRect(inX, inY, inW, 3);
    ctx.fillRect(inX, inY, 3, inH);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(inX, inY + inH - 2, inW, 2);
    ctx.fillRect(inX + inW - 2, inY, 2, inH);

    // Optional gameplay inside sunken panel
    const gpW = config.gameplayW || 215;
    const gpH = Math.max(76, inH - 20);
    const hasGP = drawGameplayInRect(inX + 12, inY + 10, gpW, gpH, 2);

    const textX = hasGP ? inX + 12 + gpW + 20 : inX + 20;
    const textMaxW = inX + inW - textX - 18;
    let textY = inY + 16;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleSz = Math.round(38 * ts);
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 8;

    const artistSz = Math.round(26 * ts);
    ctx.fillStyle = ensureReadableAccent(accent);
    ctx.font = `700 ${artistSz}px 'Space Mono', monospace`;
    textY = wrapText(ctx, config.artist || '', textX, textY, textMaxW, Math.round(artistSz * 1.18)) + 4;

    if (config.gameStudio) {
      const stSz = Math.round(18 * ts);
      ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
      ctx.font = `600 ${stSz}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio, textX, textY, textMaxW, Math.round(stSz * 1.2));
    }

    // Bottom Win95 sunken status bar
    const sbY = inY + inH + 6;
    ctx.fillStyle = '#b4b4b4';
    ctx.fillRect(inX, sbY, inW, statusH - 6);
    ctx.strokeStyle = '#808080';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(inX, sbY, inW, statusH - 6);

    ctx.fillStyle = '#111111';
    ctx.font = `700 16px 'Space Mono', monospace`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(`${config.gameName || 'VGM'} ${config.gameYear ? `(${config.gameYear})` : ''}`, inX + 12, sbY + (statusH - 6) / 2 + 1, inW * 0.65);
    ctx.textAlign = 'right';
    ctx.fillText('STEREO  44.1kHz', inX + inW - 12, sbY + (statusH - 6) / 2 + 1);
  }

  // ═══════════════════════════════════════
  // STYLE 18: BOSS BAR — Soulsborne / Elden Ring / Hollow Knight HP Bar
  // ═══════════════════════════════════════
  function drawCardBossBar(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 940;
    const cardH  = config.cardHeight || 240;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.72) + (1 - introSlide) * 55;
    const accent = config.accentColor || '#dc2626';
    const gold   = config.secondaryColor || '#f59e0b';
    const readableGold = ensureReadableAccent(gold);

    // Dramatic dark radial fog behind the boss HUD (no boxy rectangle!)
    ctx.save();
    const fog = ctx.createRadialGradient(CX, cardY + cardH * 0.48, 40, CX, cardY + cardH * 0.48, cardW * 0.56);
    fog.addColorStop(0, 'rgba(4, 3, 8, 0.86)');
    fog.addColorStop(0.7, 'rgba(4, 3, 8, 0.52)');
    fog.addColorStop(1, 'rgba(4, 3, 8, 0)');
    ctx.fillStyle = fog;
    ctx.fillRect(0, cardY - 40, W, cardH + 80);
    ctx.restore();

    // Epic Track Title (Boss Name) centered above the HP bar
    const titleSz = Math.round(46 * ts);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0,0,0,0.95)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    const titleY = cardY + 14;
    ctx.fillText(config.trackTitle || 'BOSS THEME', CX, titleY, cardW - 40);
    ctx.restore();

    // Ornate Boss HP Bar (progress drains smoothly from 100% -> 10% across track!)
    const barW = cardW - 76;
    const barH = 22;
    const barX = CX - barW / 2;
    const barY = titleY + Math.round(titleSz * 1.24) + 12;

    const expStart = config.exportStart || 0;
    const expDur = Math.max(1, (config.exportEnd || audioDuration || 30) - expStart);
    const relTime = inThumbRender
      ? expDur * 0.28
      : Math.max(0, Math.min(expDur, audioCurrentTime - expStart));
    const hpRatio = Math.max(0.08, 1 - (relTime / expDur) * 0.88);

    // Dark empty HP trough
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 16;
    ctx.fillStyle = 'rgba(12, 8, 10, 0.94)';
    ctx.fillRect(barX, barY, barW, barH);
    ctx.restore();

    // Glowing crimson/accent HP fill
    const fillW = Math.round(barW * hpRatio);
    const hpGrad = ctx.createLinearGradient(barX, barY, barX, barY + barH);
    hpGrad.addColorStop(0, ensureReadableAccent(accent));
    hpGrad.addColorStop(0.45, accent);
    hpGrad.addColorStop(1, '#450a0a');
    ctx.fillStyle = hpGrad;
    ctx.fillRect(barX + 2, barY + 2, Math.max(0, fillW - 4), barH - 4);

    // Bright damage-edge glint at right tip of HP bar
    if (fillW > 10) {
      ctx.fillStyle = 'rgba(255, 245, 210, 0.85)';
      ctx.fillRect(barX + fillW - 4, barY + 2, 3, barH - 4);
    }

    // Ornate metallic gold frame + diamond end-caps
    ctx.strokeStyle = readableGold;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(barX, barY, barW, barH);
    [barX - 10, barX + barW + 10].forEach(dx => {
      const cy = barY + barH / 2;
      ctx.fillStyle = readableGold;
      ctx.beginPath();
      ctx.moveTo(dx, cy - 8);
      ctx.lineTo(dx + 8, cy);
      ctx.lineTo(dx, cy + 8);
      ctx.lineTo(dx - 8, cy);
      ctx.closePath();
      ctx.fill();
    });

    // Game Name · Year + Composer underneath
    const infoY = barY + barH + 18;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0,0,0,0.95)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 3;

    const gameSz = Math.round(24 * ts);
    ctx.fillStyle = readableGold;
    ctx.font = `800 ${gameSz}px 'Space Mono', monospace`;
    const gameLine = [config.gameName, config.gameYear].filter(Boolean).join('  ·  ').toUpperCase();
    ctx.fillText(gameLine, CX, infoY, cardW - 60);

    const artistSz = Math.round(28 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px ${font}`;
    ctx.fillText(config.artist || '', CX, infoY + Math.round(gameSz * 1.4), cardW - 60);
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 19: TICKET — Arcade / Concert Collector Stub with Barcode
  // ═══════════════════════════════════════
  function drawCardTicket(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 940;
    const cardH  = config.cardHeight || 255;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 70;
    const accent = config.accentColor || '#f97316';
    const readableAccent = ensureReadableAccent(accent);
    const notchR = 22;
    const perfX  = cardX + cardW - 195;

    // Ticket path with authentic semicircular side & perforation notches
    const traceTicket = () => {
      const r = 16;
      const midY = cardY + cardH / 2;
      ctx.beginPath();
      ctx.moveTo(cardX + r, cardY);
      ctx.lineTo(perfX - 12, cardY);
      ctx.arc(perfX, cardY, 12, Math.PI, 0, true);
      ctx.lineTo(cardX + cardW - r, cardY);
      ctx.arcTo(cardX + cardW, cardY, cardX + cardW, cardY + r, r);
      ctx.lineTo(cardX + cardW, midY - notchR);
      ctx.arc(cardX + cardW, midY, notchR, -Math.PI / 2, Math.PI / 2, true);
      ctx.lineTo(cardX + cardW, cardY + cardH - r);
      ctx.arcTo(cardX + cardW, cardY + cardH, cardX + cardW - r, cardY + cardH, r);
      ctx.lineTo(perfX + 12, cardY + cardH);
      ctx.arc(perfX, cardY + cardH, 12, 0, Math.PI, true);
      ctx.lineTo(cardX + r, cardY + cardH);
      ctx.arcTo(cardX, cardY + cardH, cardX, cardY + cardH - r, r);
      ctx.lineTo(cardX, midY + notchR);
      ctx.arc(cardX, midY, notchR, Math.PI / 2, -Math.PI / 2, true);
      ctx.lineTo(cardX, cardY + r);
      ctx.arcTo(cardX, cardY, cardX + r, cardY, r);
      ctx.closePath();
    };

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.68)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    traceTicket();
    ctx.fillStyle = '#13131f';
    ctx.fill();
    ctx.restore();

    // Accent top ribbon inside ticket
    ctx.save();
    traceTicket();
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(cardX, cardY, perfX - cardX, 46);
    ctx.restore();

    // Ticket outer border
    traceTicket();
    ctx.strokeStyle = rgba(accent, 0.78);
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Dashed vertical tear perforation
    ctx.save();
    ctx.setLineDash([7, 7]);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(perfX, cardY + 18);
    ctx.lineTo(perfX, cardY + cardH - 18);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Top ribbon text (ADMIT ONE • GAME NAME)
    ctx.save();
    ctx.fillStyle = contrastInkFor(accent);
    ctx.font = `900 ${Math.round(21 * ts)}px 'Space Mono', monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`ADMIT ONE  •  ${(config.gameName || 'VGM LIVE').toUpperCase()}`, cardX + 34, cardY + 24, perfX - cardX - 54);
    ctx.restore();

    // Main ticket body (left of perforation)
    const bodyY = cardY + 60;
    const gpW = config.gameplayW || 185;
    const gpH = Math.max(80, cardY + cardH - bodyY - 20);
    const hasGP = drawGameplayInRect(cardX + 32, bodyY, gpW, gpH, 10);

    const textX = hasGP ? cardX + 32 + gpW + 20 : cardX + 36;
    const textMaxW = perfX - textX - 20;
    let textY = bodyY + 4;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleSz = Math.round(40 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.14)) + 8;

    const artistSz = Math.round(27 * ts);
    ctx.fillStyle = rgba(fontColor, 0.92);
    ctx.font = `700 ${artistSz}px ${font}`;
    textY = wrapText(ctx, config.artist || '', textX, textY, textMaxW, Math.round(artistSz * 1.16)) + 6;

    if (config.gameStudio) {
      ctx.fillStyle = readableAccent;
      ctx.font = `700 ${Math.round(18 * ts)}px 'Space Mono', monospace`;
      wrapText(ctx, config.gameStudio.toUpperCase(), textX, textY, textMaxW, 22);
    }

    // Right stub: Year + deterministic crisp vector barcode!
    const stubCx = perfX + (cardX + cardW - perfX) / 2 - 4;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = readableAccent;
    ctx.font = `900 ${Math.round(28 * ts)}px 'Space Mono', monospace`;
    ctx.fillText(config.gameYear || 'OST', stubCx, cardY + 22);

    // Pure-vector barcode
    const bcW = 114;
    const bcH = Math.max(60, cardH - 115);
    const bcX = stubCx - bcW / 2;
    const bcY = cardY + 66;
    const pattern = [3, 1, 2, 1, 4, 2, 1, 3, 1, 2, 2, 1, 3, 2, 1, 4, 1, 2, 3, 1, 2, 1, 3];
    let curX = bcX;
    for (let i = 0; i < pattern.length && curX < bcX + bcW; i++) {
      const w = pattern[i] * 2.3;
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.86)';
        ctx.fillRect(curX, bcY, Math.min(w, bcX + bcW - curX), bcH);
      }
      curX += w;
    }

    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.font = `700 14px 'Space Mono', monospace`;
    ctx.fillText(`NO. 0${config.gameYear || '1998'}`, stubCx, bcY + bcH + 10);
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 20: GAMEBOY SCREEN — Handheld Console Bezel + Glowing LCD
  // ═══════════════════════════════════════
  function drawCardGameboyScreen(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 920;
    const cardH  = config.cardHeight || 275;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 70;
    const accent = config.accentColor || '#84cc16';
    const readableAccent = ensureReadableAccent(accent);

    // Classic thick handheld dark-slate bezel (rounded bottom-right corner!)
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.68)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, [20, 20, 48, 20]);
    ctx.fillStyle = '#2c2f3d';
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, [20, 20, 48, 20]);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Top decorative dual stripes + "DOT MATRIX WITH STEREO SOUND"
    const topStrY = cardY + 18;
    ctx.fillStyle = '#991b1b';
    ctx.fillRect(cardX + 28, topStrY, cardW * 0.23, 3);
    ctx.fillRect(cardX + cardW - 28 - cardW * 0.23, topStrY, cardW * 0.23, 3);
    ctx.fillStyle = '#3b4a9a';
    ctx.fillRect(cardX + 28, topStrY + 6, cardW * 0.23, 3);
    ctx.fillRect(cardX + cardW - 28 - cardW * 0.23, topStrY + 6, cardW * 0.23, 3);

    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.font = `700 13px 'Space Mono', monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('DOT MATRIX WITH STEREO SOUND', CX, topStrY + 4);

    // Glowing red BATTERY LED on left bezel
    const ledX = cardX + 34;
    const ledY = cardY + cardH * 0.44;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ledX, ledY, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 14;
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.font = `700 10px 'Space Mono', monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('BATT', ledX, ledY + 18);

    // Recessed backlit LCD display
    const lcdX = cardX + 68;
    const lcdY = cardY + 38;
    const lcdW = cardW - 102;
    const lcdH = cardH - 58;

    ctx.save();
    roundRect(ctx, lcdX, lcdY, lcdW, lcdH, 10);
    const lcdGrad = ctx.createLinearGradient(lcdX, lcdY, lcdX, lcdY + lcdH);
    lcdGrad.addColorStop(0, 'rgba(10, 22, 16, 0.96)');
    lcdGrad.addColorStop(1, 'rgba(6, 14, 12, 0.98)');
    ctx.fillStyle = lcdGrad;
    ctx.fill();

    // Subtle backlit accent wash + dot-matrix grid
    ctx.clip();
    ctx.fillStyle = rgba(accent, 0.14);
    ctx.fillRect(lcdX, lcdY, lcdW, lcdH);
    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    for (let gy = lcdY; gy < lcdY + lcdH; gy += 6) {
      ctx.fillRect(lcdX, gy, lcdW, 1);
    }
    ctx.restore();

    roundRect(ctx, lcdX, lcdY, lcdW, lcdH, 10);
    ctx.strokeStyle = rgba(accent, 0.62);
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Optional gameplay inside LCD
    const gpW = config.gameplayW || 200;
    const gpH = Math.max(76, lcdH - 24);
    const hasGP = drawGameplayInRect(lcdX + 14, lcdY + 12, gpW, gpH, 6);

    const textX = hasGP ? lcdX + 14 + gpW + 20 : lcdX + 22;
    const textMaxW = lcdX + lcdW - textX - 18;
    let textY = lcdY + 16;

    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join(' · ').toUpperCase();
    if (gameStr) {
      const th = drawGameTagPill(gameStr, textX, textY, textMaxW, accent, Math.round(18 * ts), true);
      textY += th + 10;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleSz = Math.round(36 * ts);
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px 'Space Mono', monospace`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.15)) + 6;

    const artistSz = Math.round(24 * ts);
    ctx.fillStyle = readableAccent;
    ctx.font = `700 ${artistSz}px 'Space Mono', monospace`;
    wrapText(ctx, config.artist || '', textX, textY, textMaxW, Math.round(artistSz * 1.18));
  }

  // ═══════════════════════════════════════
  // STYLE 21: MANGA / ANIME EYECATCH — Bold Ink Panel with Halftones
  // ═══════════════════════════════════════
  function drawCardManga(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 930;
    const cardH  = config.cardHeight || 260;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.69) + (1 - introSlide) * 70;
    const accent = config.accentColor || '#f43f5e';
    const sec    = config.secondaryColor || '#06b6d4';

    // Hard ink offset shadow
    ctx.fillStyle = '#000000';
    ctx.fillRect(cardX + 10, cardY + 10, cardW, cardH);

    // Crisp bright manga paper panel
    ctx.fillStyle = '#f8f7f3';
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Halftone dot corner accent + speedlines clipped inside panel
    ctx.save();
    ctx.beginPath();
    ctx.rect(cardX, cardY, cardW, cardH);
    ctx.clip();

    // Accent diagonal slash strip on left
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(cardX, cardY);
    ctx.lineTo(cardX + 74, cardY);
    ctx.lineTo(cardX + 46, cardY + cardH);
    ctx.lineTo(cardX, cardY + cardH);
    ctx.closePath();
    ctx.fill();

    // Subtle comic halftone dots on top-right
    ctx.fillStyle = rgba(sec, 0.22);
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 10; c++) {
        const dotR = Math.max(1.2, 4.2 - r * 0.55);
        ctx.beginPath();
        ctx.arc(cardX + cardW - 22 - c * 16, cardY + 18 + r * 14, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Thick black ink frame
    ctx.strokeStyle = '#09090d';
    ctx.lineWidth = 6;
    ctx.strokeRect(cardX, cardY, cardW, cardH);

    // Vertical "OST" stamp inside left accent stripe
    ctx.save();
    ctx.translate(cardX + 30, cardY + cardH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = contrastInkFor(accent);
    ctx.font = `900 28px 'Space Mono', monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(config.gameYear ? `OST • ${config.gameYear}` : 'ORIGINAL OST', 0, 0);
    ctx.restore();

    // Right gameplay framed in thick black manga panel border
    const gpW = config.gameplayW || 240;
    const gpH = cardH - 36;
    const gpX = cardX + cardW - gpW - 20;
    const gpY = cardY + 18;
    const hasGP = drawGameplayInRect(gpX, gpY, gpW, gpH, 2);
    if (hasGP) {
      ctx.strokeStyle = '#09090d';
      ctx.lineWidth = 4;
      ctx.strokeRect(gpX, gpY, gpW, gpH);
    }

    // High-contrast black ink text on manga paper
    const textX = cardX + 86;
    const textMaxW = (hasGP ? gpX - 24 : cardX + cardW - 28) - textX;
    let textY = cardY + 24;

    // Black ink game tag box
    const gameLabel = (config.gameName || 'ANIME / VGM').toUpperCase();
    ctx.save();
    const gSz = Math.round(20 * ts);
    ctx.font = `900 ${gSz}px 'Space Mono', monospace`;
    const gw = Math.min(textMaxW, ctx.measureText(gameLabel).width + 26);
    const gh = gSz + 14;
    ctx.fillStyle = '#09090d';
    ctx.fillRect(textX, textY, gw, gh);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(gameLabel, textX + 13, textY + gh / 2 + 1, gw - 24);
    ctx.restore();
    textY += gh + 14;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleSz = Math.round(42 * ts);
    ctx.fillStyle = '#09090d';
    ctx.font = `900 ${titleSz}px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.12)) + 8;

    const artistSz = Math.round(27 * ts);
    ctx.fillStyle = '#27272a';
    ctx.font = `700 ${artistSz}px ${font}`;
    const compStr = [config.artist, config.gameStudio].filter(Boolean).join('  //  ');
    wrapText(ctx, compStr, textX, textY, textMaxW, Math.round(artistSz * 1.18));
  }

  // ═══════════════════════════════════════
  // STYLE 22: CYBER TERMINAL / CODEC — Metal Gear Solid / Matrix HUD
  // ═══════════════════════════════════════
  function drawCardCyberTerminal(font, fontColor, introSlide) {
    const ts     = getCardTextScale();
    const cardW  = 930;
    const cardH  = config.cardHeight || 265;
    const cardX  = CX - cardW / 2;
    const cardY  = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 65;
    const accent = config.accentColor || '#22c55e';
    const readableAccent = ensureReadableAccent(accent);

    // Deep dark terminal grid backdrop
    ctx.save();
    ctx.shadowColor = rgba(accent, 0.35);
    ctx.shadowBlur = 28;
    ctx.fillStyle = 'rgba(3, 12, 8, 0.93)';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.restore();

    // Subtle radar/codec grid inside terminal
    ctx.save();
    ctx.strokeStyle = rgba(accent, 0.08);
    ctx.lineWidth = 1;
    for (let gx = cardX + 24; gx < cardX + cardW; gx += 28) {
      ctx.beginPath(); ctx.moveTo(gx, cardY); ctx.lineTo(gx, cardY + cardH); ctx.stroke();
    }
    for (let gy = cardY + 24; gy < cardY + cardH; gy += 28) {
      ctx.beginPath(); ctx.moveTo(cardX, gy); ctx.lineTo(cardX + cardW, gy); ctx.stroke();
    }
    ctx.restore();

    // Crisp outer border
    ctx.strokeStyle = readableAccent;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(cardX, cardY, cardW, cardH);

    // Top Codec Header Bar: FREQ 140.85 // CODEC + Live Bass Signal Bars
    const hdrH = 42;
    ctx.fillStyle = rgba(accent, 0.20);
    ctx.fillRect(cardX, cardY, cardW, hdrH);
    ctx.fillStyle = readableAccent;
    ctx.fillRect(cardX, cardY + hdrH, cardW, 2);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = readableAccent;
    ctx.font = `800 ${Math.round(18 * ts)}px 'Space Mono', monospace`;
    ctx.fillText(`CODEC // FREQ 140.${config.gameYear ? String(config.gameYear).slice(-2) : '85'}`, cardX + 20, cardY + hdrH / 2 + 1);

    // Audio-reactive signal bars top-right
    const sigX = cardX + cardW - 96;
    const sigBaseY = cardY + hdrH - 9;
    const sigLevel = Math.max(1, Math.min(8, Math.round(2 + (bands.bass || 0.35) * 6)));
    for (let b = 0; b < 8; b++) {
      const bh = 6 + b * 2.6;
      ctx.fillStyle = b < sigLevel ? readableAccent : rgba(accent, 0.22);
      ctx.fillRect(sigX + b * 10, sigBaseY - bh, 6, bh);
    }

    // Optional right CAM-01 gameplay feed
    const bodyY = cardY + hdrH + 16;
    const gpW = config.gameplayW || 225;
    const gpH = Math.max(82, cardY + cardH - bodyY - 20);
    const gpX = cardX + cardW - gpW - 20;
    const hasGP = drawGameplayInRect(gpX, bodyY, gpW, gpH, 4);

    // Terminal text readout
    const textX = cardX + 22;
    const textMaxW = (hasGP ? gpX - 20 : cardX + cardW - 22) - textX;
    let textY = bodyY + 2;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const gameSz = Math.round(21 * ts);
    ctx.fillStyle = readableAccent;
    ctx.font = `800 ${gameSz}px 'Space Mono', monospace`;
    const gStr = `> SRC: ${(config.gameName || 'UNKNOWN').toUpperCase()}${config.gameYear ? ` [${config.gameYear}]` : ''}`;
    textY = wrapText(ctx, gStr, textX, textY, textMaxW, Math.round(gameSz * 1.24)) + 8;

    const titleSz = Math.round(37 * ts);
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 12;
    ctx.fillStyle = fontColor;
    ctx.font = `900 ${titleSz}px 'Space Mono', monospace`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, Math.round(titleSz * 1.16)) + 8;
    ctx.restore();

    const artistSz = Math.round(24 * ts);
    ctx.fillStyle = rgba(fontColor, 0.90);
    ctx.font = `700 ${artistSz}px 'Space Mono', monospace`;
    const cursor = (inThumbRender || Math.floor(time * 2.5) % 2 === 0) ? '_' : '';
    wrapText(ctx, `> BY: ${config.artist || 'VGM'}${cursor}`, textX, textY, textMaxW, Math.round(artistSz * 1.2));
  }

  // ══════════════════════════════════════════
  // CIRCULAR EQUALIZER
  // ══════════════════════════════════════════

  // ── Beat-realistic Circular EQ state (persists between frames, zero GC) ──
  const NUM_BARS_EQ = 120;
  const HALF_BARS_EQ = NUM_BARS_EQ / 2;
  let peakDots = Array.from({ length: NUM_BARS_EQ }, () => ({ height: 0, vel: 0 }));
  const eqRaw = new Float32Array(HALF_BARS_EQ);
  const eqSpatial = new Float32Array(HALF_BARS_EQ);
  let eqLevels = new Float32Array(HALF_BARS_EQ);
  let eqBassEma = 0;
  let eqKickPunch = 0;

  /**
   * Compute perceptually-accurate, beat-punchy logarithmic EQ bands (35 Hz – 8.5 kHz)
   * with full-band peak integration, noise gate, exponential punch curve,
   * sub-bass transient kick boost, spatial smoothing, and fast-attack / smooth-decay envelope.
   */
  function updateEqSpectrum() {
    const frameScale = Math.min(Math.max(dt * 60, 0.25), 2.5);
    const eqPunch = config.eqPunch ?? 1.0; // 0.5 (doux) .. 2.0 (ultra punchy)
    const len = freqData.length;
    const binHz = freqData.binHz || 21.533;
    const fMin = 35;
    const fMax = Math.min(8500, (len - 1) * binHz);
    const logRatio = Math.log(Math.max(2, fMax / fMin));

    // 1. Sub-bass transient / spectral-flux kick detector
    const bassNow = bands.bass || 0;
    const bassDelta = Math.max(0, bassNow - eqBassEma);
    eqBassEma += (bassNow - eqBassEma) * Math.min(1, 0.11 * frameScale);
    if (bassDelta > 0.025) {
      const surge = Math.min(1, bassDelta * (3.6 * eqPunch));
      if (surge > eqKickPunch) eqKickPunch = surge;
    }
    eqKickPunch *= Math.pow(0.84, frameScale);

    // 2. Logarithmic band integration + noise gate + punch curve
    const gate = 0.12 + (eqPunch - 1) * 0.04; // ~0.10..0.16
    const invGate = 1 / Math.max(0.5, 1 - gate);
    const exp = 1.45 + eqPunch * 0.75; // default 1.0 -> ^2.20
    const gainBoost = 1.18 + eqPunch * 0.24;

    for (let m = 0; m < HALF_BARS_EQ; m++) {
      const f0 = fMin * Math.exp((m / HALF_BARS_EQ) * logRatio);
      const f1 = fMin * Math.exp(((m + 1) / HALF_BARS_EQ) * logRatio);
      let b0 = Math.max(1, Math.floor(f0 / binHz));
      let b1 = Math.max(b0, Math.min(len - 1, Math.ceil(f1 / binHz)));

      // Peak-weighted band energy so no kick/snare/melody note is skipped
      let sum = 0;
      let peak = 0;
      const count = b1 - b0 + 1;
      for (let b = b0; b <= b1; b++) {
        const v = freqData[b] || 0;
        sum += v;
        if (v > peak) peak = v;
      }
      const rawBand = peak * 0.65 + (sum / count) * 0.35;

      // Perceptual tilt compensation (+3 dB/oct so mids & hi-hats stay vivid)
      const t = m / (HALF_BARS_EQ - 1);
      const tilted = Math.min(1, rawBand * (0.86 + 0.38 * t));

      // Noise-floor gate + exponential punch contrast
      const gated = Math.max(0, (tilted - gate) * invGate);
      let shaped = Math.min(1, Math.pow(gated, exp) * gainBoost);

      // Sub-bass kick transient punch on low bands
      if (m < 18 && eqKickPunch > 0.02) {
        shaped = Math.min(1, shaped + eqKickPunch * 0.34 * (1 - m / 18));
      }

      eqRaw[m] = shaped;
    }

    // 3. Light 3-tap spatial smoothing [0.18, 0.64, 0.18] for organic continuity
    for (let m = 0; m < HALF_BARS_EQ; m++) {
      const prev = eqRaw[m > 0 ? m - 1 : 0];
      const curr = eqRaw[m];
      const next = eqRaw[m < HALF_BARS_EQ - 1 ? m + 1 : HALF_BARS_EQ - 1];
      eqSpatial[m] = prev * 0.18 + curr * 0.64 + next * 0.18;
    }

    // 4. Asymmetric envelope: instant/crisp attack on beats, smooth exponential fall
    const attackAlpha = Math.min(1, 0.82 * frameScale);
    const decayFactor = Math.pow(0.84, frameScale);
    for (let m = 0; m < HALF_BARS_EQ; m++) {
      const target = eqSpatial[m];
      if (target > eqLevels[m]) {
        eqLevels[m] += (target - eqLevels[m]) * attackAlpha;
      } else {
        eqLevels[m] = Math.max(target, eqLevels[m] * decayFactor);
      }
    }
  }

  function drawCircularEQ() {
    if (!config.showEqualizer) return;
    const style = config.equalizerStyle || 'bars';
    if (!inThumbRender) updateEqSpectrum();
    if (isSquareCartridgeStyle(config.discStyle || 'vinyl')) {
      drawSquareCartridgeEQ(style);
      return;
    }
    if (style === 'oscilloscope') drawOscilloscopeRing();
    else if (style === 'wave') drawCircularEQWave();
    else if (style === 'led-blocks') drawCircularEQLedBlocks();
    else if (style === 'mirror') drawCircularEQMirror();
    else if (style === 'dots') drawCircularEQDots();
    else drawCircularEQBars();
  }

  // ── Perimeter sampler for beveled square cartridges (Floppy 3.5" & MiniDisc) ──
  function sampleCartridgePerimeter(t, half, chamfer) {
    const h = half;
    const ch = chamfer;
    const segs = [
      { x0: -h, y0: -h, x1: h - ch, y1: -h, nx: 0, ny: -1, len: 2 * h - ch },
      { x0: h - ch, y0: -h, x1: h, y1: -h + ch, nx: Math.SQRT1_2, ny: -Math.SQRT1_2, len: ch * Math.SQRT2 },
      { x0: h, y0: -h + ch, x1: h, y1: h, nx: 1, ny: 0, len: 2 * h - ch },
      { x0: h, y0: h, x1: -h, y1: h, nx: 0, ny: 1, len: 2 * h },
      { x0: -h, y0: h, x1: -h, y1: -h, nx: -1, ny: 0, len: 2 * h },
    ];
    let total = 0;
    for (let i = 0; i < segs.length; i++) total += segs[i].len;
    let d = (((t % 1) + 1) % 1) * total;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (d <= s.len || i === segs.length - 1) {
        const f = s.len > 0 ? Math.min(1, d / s.len) : 0;
        return {
          x: s.x0 + (s.x1 - s.x0) * f,
          y: s.y0 + (s.y1 - s.y0) * f,
          nx: s.nx,
          ny: s.ny,
        };
      }
      d -= s.len;
    }
    return { x: -h, y: -h, nx: 0, ny: -1 };
  }

  // ── Equalizer automatically shaped to the beveled square contour of Floppy / MiniDisc ──
  function drawSquareCartridgeEQ(style) {
    const discStyle = config.discStyle || 'floppy';
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const introScale = config.vinylIntro
      ? easeOutBack(Math.min(introProgress / 0.8, 1))
      : 0.88 + 0.12 * easeOutBack(Math.min(introProgress, 1));
    const motion = getCartridgeMotion();
    const half = vinylR * 0.96;
    const chamfer = vinylR * (discStyle === 'minidisc' ? 0.21 : 0.16);
    const pad = 12 + eqKickPunch * 12;
    const accent = config.accentColor || '#38bdf8';
    const sec = config.secondaryColor || '#facc15';
    const frameScale = Math.min(Math.max(dt * 60, 0.25), 2.5);
    // Gentle traveling spectrum wave around the upright square border (no ugly spinning circle!)
    const phaseShift = config.eqRotate !== false ? ((rotation * 0.16) % 1 + 1) % 1 : 0;

    ctx.save();
    ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
    ctx.scale(introScale, introScale);
    ctx.translate(0, motion.floatY);
    ctx.rotate(motion.tilt);
    ctx.scale(motion.breath, motion.breath);

    if (style === 'led-blocks') {
      const numCols = 64;
      const maxSegments = 9;
      const segH = 8;
      const segGap = 4;
      const segW = 7;
      for (let i = 0; i < numCols; i++) {
        const pt = sampleCartridgePerimeter(i / numCols, half, chamfer);
        const shiftIdx = (i + Math.floor(phaseShift * numCols)) % numCols;
        const mirrorI = shiftIdx < numCols / 2 ? shiftIdx * 2 : (numCols - 1 - shiftIdx) * 2;
        const val = eqLevels[Math.min(HALF_BARS_EQ - 1, mirrorI)] || 0;
        const lit = Math.round(val * maxSegments);
        if (lit <= 0) continue;

        const angle = Math.atan2(pt.ny, pt.nx);
        ctx.save();
        ctx.translate(pt.x + pt.nx * pad, pt.y + pt.ny * pad);
        ctx.rotate(angle);
        for (let s = 0; s < lit; s++) {
          const x0 = s * (segH + segGap);
          const ratio = s / (maxSegments - 1);
          ctx.fillStyle = ratio > 0.78
            ? '#ffffff'
            : ratio > 0.45
              ? rgba(sec, 0.92)
              : rgba(accent, 0.88);
          ctx.fillRect(x0, -segW / 2, segH, segW);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    if (style === 'mirror') {
      const count = 64;
      const maxOut = 104;
      for (let i = 0; i < count; i++) {
        const pt = sampleCartridgePerimeter(i / count, half, chamfer);
        const shiftIdx = (i + Math.floor(phaseShift * count)) % count;
        const mirrorI = shiftIdx < count / 2 ? shiftIdx * 2 : (count - 1 - shiftIdx) * 2;
        const val = eqLevels[Math.min(HALF_BARS_EQ - 1, mirrorI)] || 0;
        if (val < 0.03) continue;

        const bx = pt.x + pt.nx * pad;
        const by = pt.y + pt.ny * pad;
        const ox = pt.x + pt.nx * (pad + val * maxOut);
        const oy = pt.y + pt.ny * (pad + val * maxOut);
        const mx = pt.x + pt.nx * (pad + val * maxOut * 0.48);
        const my = pt.y + pt.ny * (pad + val * maxOut * 0.48);

        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(ox, oy);
        ctx.strokeStyle = val > 0.75 ? 'rgba(255,255,255,0.95)' : rgba(accent, 0.88);
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(pt.x + pt.nx * (pad * 0.45), pt.y + pt.ny * (pad * 0.45));
        ctx.lineTo(mx, my);
        ctx.strokeStyle = rgba(sec, 0.52 + val * 0.35);
        ctx.lineWidth = 9;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (style === 'dots') {
      const count = 64;
      const maxOut = 96;
      const pts = [];
      for (let i = 0; i < count; i++) {
        const pt = sampleCartridgePerimeter(i / count, half, chamfer);
        const shiftIdx = (i + Math.floor(phaseShift * count)) % count;
        const mirrorI = shiftIdx < count / 2 ? shiftIdx * 2 : (count - 1 - shiftIdx) * 2;
        const val = eqLevels[Math.min(HALF_BARS_EQ - 1, mirrorI)] || 0;
        pts.push({
          x: pt.x + pt.nx * (pad + 4 + val * maxOut),
          y: pt.y + pt.ny * (pad + 4 + val * maxOut),
          val,
        });
      }
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
        else ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.closePath();
      ctx.strokeStyle = rgba(accent, 0.4);
      ctx.lineWidth = 1.8;
      ctx.stroke();

      for (let i = 0; i < count; i++) {
        const p = pts[i];
        const dotR = 2.8 + p.val * 6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, dotR * 2.3, 0, Math.PI * 2);
        ctx.fillStyle = i % 2 === 0 ? rgba(accent, 0.16 + p.val * 0.24) : rgba(sec, 0.16 + p.val * 0.24);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
        ctx.fillStyle = p.val > 0.65 ? '#ffffff' : (i % 2 === 0 ? accent : sec);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (style === 'wave') {
      const N = 80;
      const maxWaveH = 108;
      const pts = new Array(N);
      for (let i = 0; i < N; i++) {
        const pt = sampleCartridgePerimeter(i / N, half, chamfer);
        const shiftIdx = (i + Math.floor(phaseShift * N)) % N;
        const mirrorI = shiftIdx < N / 2
          ? Math.floor((shiftIdx / (N / 2)) * (HALF_BARS_EQ - 1))
          : Math.floor(((N - 1 - shiftIdx) / (N / 2)) * (HALF_BARS_EQ - 1));
        const val = eqLevels[Math.min(HALF_BARS_EQ - 1, mirrorI)] || 0;
        const out = pad + val * maxWaveH;
        pts[i] = { x: pt.x + pt.nx * out, y: pt.y + pt.ny * out };
      }

      const traceWave = () => {
        ctx.beginPath();
        for (let i = 0; i < N; i++) {
          const p0 = pts[i];
          const p1 = pts[(i + 1) % N];
          const mx = (p0.x + p1.x) * 0.5;
          const my = (p0.y + p1.y) * 0.5;
          if (i === 0) {
            const prev = pts[N - 1];
            ctx.moveTo((prev.x + p0.x) * 0.5, (prev.y + p0.y) * 0.5);
          }
          ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
        }
        ctx.closePath();
      };

      // Glowing outer aura clipped outside the chamfered square cartridge
      ctx.save();
      traceWave();
      ctx.moveTo(-half, -half);
      ctx.lineTo(half - chamfer, -half);
      ctx.lineTo(half, -half + chamfer);
      ctx.lineTo(half, half);
      ctx.lineTo(-half, half);
      ctx.closePath();
      const fillGrad = ctx.createRadialGradient(0, 0, half * 0.85, 0, 0, half + pad + maxWaveH);
      fillGrad.addColorStop(0, rgba(accent, 0.34 + eqKickPunch * 0.16));
      fillGrad.addColorStop(0.6, rgba(accent, 0.14));
      fillGrad.addColorStop(1, rgba(accent, 0.02));
      ctx.fillStyle = fillGrad;
      ctx.fill('evenodd');
      ctx.restore();

      traceWave();
      ctx.strokeStyle = rgba(accent, 0.28 + eqKickPunch * 0.24);
      ctx.lineWidth = 13 + eqKickPunch * 5;
      ctx.stroke();

      traceWave();
      ctx.strokeStyle = rgba(accent, 0.92);
      ctx.lineWidth = 3.8;
      ctx.stroke();

      if (eqKickPunch > 0.08 || bands.bass > 0.35) {
        traceWave();
        ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.85, 0.25 + eqKickPunch * 0.65)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (style === 'oscilloscope') {
      const totalLen = timeDomainData.length;
      const numPoints = Math.min(180, totalLen);
      const step = totalLen / numPoints;
      const maxOffset = 75 * (0.75 + (config.eqPunch ?? 1.0) * 0.35);
      const energy = bands.bass * 0.7 + bands.mid * 0.2 + bands.treble * 0.1;

      const traceOsc = () => {
        ctx.beginPath();
        for (let i = 0; i <= numPoints; i++) {
          const idx = Math.floor((i % numPoints) * step);
          const pt = sampleCartridgePerimeter(((i / numPoints) + phaseShift) % 1, half, chamfer);
          const sample = timeDomainData[idx] ?? 0.5;
          const offset = pad + 18 + (sample - 0.5) * 2 * maxOffset * (1 + energy * 0.5 + eqKickPunch * 0.45);
          const x = pt.x + pt.nx * offset;
          const y = pt.y + pt.ny * offset;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      };

      traceOsc();
      ctx.strokeStyle = rgba(accent, 0.18 + energy * 0.16 + eqKickPunch * 0.15);
      ctx.lineWidth = 13;
      ctx.lineJoin = 'round';
      ctx.stroke();

      traceOsc();
      ctx.strokeStyle = rgba(accent, 0.9 + energy * 0.1);
      ctx.lineWidth = 2.8;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.restore();
      return;
    }

    // Default: 'bars' — crisp square-contour frequency bars + gravity peak dots
    const maxBarH = 106;
    const barWidth = 4.2;
    for (let i = 0; i < NUM_BARS_EQ; i++) {
      const pt = sampleCartridgePerimeter(i / NUM_BARS_EQ, half, chamfer);
      const shiftIdx = (i + Math.floor(phaseShift * NUM_BARS_EQ)) % NUM_BARS_EQ;
      const mirrorI = shiftIdx < HALF_BARS_EQ ? shiftIdx : NUM_BARS_EQ - 1 - shiftIdx;
      const value = eqLevels[mirrorI] || 0;
      const barH = value * maxBarH;

      const peak = peakDots[i];
      if (!inThumbRender) {
        if (barH > peak.height) {
          peak.height = barH;
          peak.vel = 0;
        } else {
          peak.vel += 0.22 * frameScale;
          peak.height = Math.max(0, peak.height - peak.vel * frameScale);
        }
      }

      if (barH < 2 && peak.height < 2) continue;

      const x1 = pt.x + pt.nx * pad;
      const y1 = pt.y + pt.ny * pad;
      const x2 = pt.x + pt.nx * (pad + barH);
      const y2 = pt.y + pt.ny * (pad + barH);

      if (barH >= 2) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = rgba(accent, 0.08 + value * 0.26);
        ctx.lineWidth = barWidth + 9;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = value > 0.72
          ? 'rgba(255,255,255,0.92)'
          : rgba(accent, 0.75 + value * 0.25);
        ctx.lineWidth = barWidth;
        ctx.stroke();
      }

      if (peak.height > 3) {
        const px = pt.x + pt.nx * (pad + peak.height);
        const py = pt.y + pt.ny * (pad + peak.height);
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = rgba(accent, 0.95);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // ── Style 4: Retro 8-Bit Stacked LED VU-Meter Blocks ──
  function drawCircularEQLedBlocks() {
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const kickBounce = eqKickPunch * 12;
    const innerR = vinylR + 10 + kickBounce;
    const numCols = 60;
    const maxSegments = 10;
    const segH = 9;
    const segGap = 4;
    const segW = 6.5;
    const accent = config.accentColor || '#a78bfa';
    const sec = config.secondaryColor || '#facc15';

    ctx.save();
    ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
    if (config.eqRotate !== false) ctx.rotate(rotation);

    for (let i = 0; i < numCols; i++) {
      const angle = (i / numCols) * Math.PI * 2 - Math.PI / 2;
      const mirrorI = i < numCols / 2 ? i * 2 : (numCols - 1 - i) * 2;
      const val = eqLevels[Math.min(HALF_BARS_EQ - 1, mirrorI)] || 0;
      const lit = Math.round(val * maxSegments);
      if (lit <= 0) continue;

      ctx.save();
      ctx.rotate(angle);
      for (let s = 0; s < lit; s++) {
        const y0 = innerR + s * (segH + segGap);
        const ratio = s / (maxSegments - 1);
        ctx.fillStyle = ratio > 0.78
          ? '#ffffff'
          : ratio > 0.45
            ? rgba(sec, 0.92)
            : rgba(accent, 0.88);
        ctx.fillRect(y0, -segW / 2, segH, segW);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // ── Style 5: Dual-Layer Vibrant Mirror Bars (outer accent + inner secondary glow) ──
  function drawCircularEQMirror() {
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const kickBounce = eqKickPunch * 14;
    const baseR = vinylR + 14 + kickBounce;
    const maxOut = 124;
    const maxIn  = 42;
    const accent = config.accentColor || '#a78bfa';
    const sec = config.secondaryColor || '#f472b6';

    ctx.save();
    ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
    if (config.eqRotate !== false) ctx.rotate(rotation);

    for (let i = 0; i < NUM_BARS_EQ; i += 2) {
      const angle = (i / NUM_BARS_EQ) * Math.PI * 2 - Math.PI / 2;
      const mirrorI = i < HALF_BARS_EQ ? i : NUM_BARS_EQ - 1 - i;
      const val = eqLevels[mirrorI] || 0;
      if (val < 0.03) continue;

      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const outR = baseR + val * maxOut;
      const inR  = Math.max(vinylR + 4, baseR - val * maxIn);

      // Outer primary bar
      ctx.beginPath();
      ctx.moveTo(cosA * baseR, sinA * baseR);
      ctx.lineTo(cosA * outR, sinA * outR);
      ctx.strokeStyle = val > 0.75 ? 'rgba(255,255,255,0.95)' : rgba(accent, 0.85);
      ctx.lineWidth = 4.6;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Secondary counter-pulse glow bar
      ctx.beginPath();
      ctx.moveTo(cosA * inR, sinA * inR);
      ctx.lineTo(cosA * (baseR + val * maxOut * 0.45), sinA * (baseR + val * maxOut * 0.45));
      ctx.strokeStyle = rgba(sec, 0.52 + val * 0.35);
      ctx.lineWidth = 9;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  // ── Style 6: Cosmic Constellation Orbs & Filaments ──
  function drawCircularEQDots() {
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const kickBounce = eqKickPunch * 12;
    const baseR = vinylR + 18 + kickBounce;
    const maxR = 118;
    const accent = config.accentColor || '#a78bfa';
    const sec = config.secondaryColor || '#38bdf8';
    const count = 60;

    ctx.save();
    ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
    if (config.eqRotate !== false) ctx.rotate(rotation * 0.8);

    const pts = [];
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
      const mirrorI = i < count / 2 ? i * 2 : (count - 1 - i) * 2;
      const val = eqLevels[Math.min(HALF_BARS_EQ - 1, mirrorI)] || 0;
      const rad = baseR + val * maxR;
      pts.push({ x: Math.cos(angle) * rad, y: Math.sin(angle) * rad, val });
    }

    // Fine glowing constellation web connecting neighboring orbs
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.strokeStyle = rgba(accent, 0.38);
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Glowing audio-reactive orbs
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      const dotR = 2.8 + p.val * 6.5;
      // Halo
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotR * 2.4, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 === 0 ? rgba(accent, 0.16 + p.val * 0.24) : rgba(sec, 0.16 + p.val * 0.24);
      ctx.fill();
      // Core star
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
      ctx.fillStyle = p.val > 0.65 ? '#ffffff' : (i % 2 === 0 ? accent : sec);
      ctx.fill();
    }
    ctx.restore();
  }

  // ── Style 1: Circular bars with beat punch & gravity peak dots ──
  function drawCircularEQBars() {
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const kickBounce = eqKickPunch * 14;
    const innerR = vinylR + 8 + kickBounce;
    const maxBarH = 128;
    const barWidth = 4.2;
    const frameScale = Math.min(Math.max(dt * 60, 0.25), 2.5);

    ctx.save();
    ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
    if (config.eqRotate !== false) ctx.rotate(rotation);

    for (let i = 0; i < NUM_BARS_EQ; i++) {
      const angle = (i / NUM_BARS_EQ) * Math.PI * 2 - Math.PI / 2;
      const mirrorI = i < HALF_BARS_EQ ? i : NUM_BARS_EQ - 1 - i;
      const value = eqLevels[mirrorI] || 0;
      const barH = value * maxBarH;

      // Update peak dot with gravity (framerate-independent; frozen in thumbnail mode)
      const peak = peakDots[i];
      if (!inThumbRender) {
        if (barH > peak.height) {
          peak.height = barH;
          peak.vel = 0;
        } else {
          peak.vel += 0.22 * frameScale;
          peak.height = Math.max(0, peak.height - peak.vel * frameScale);
        }
      }

      if (barH < 2 && peak.height < 2) continue;

      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const x1 = cosA * innerR;
      const y1 = sinA * innerR;
      const x2 = cosA * (innerR + barH);
      const y2 = sinA * (innerR + barH);

      // Glow layer
      if (barH >= 2) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = rgba(config.accentColor, 0.08 + value * 0.26);
        ctx.lineWidth = barWidth + 9;
        ctx.lineCap = 'round';
        ctx.stroke();

        // Main bar (brighter white-hot tip pop on strong beats)
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = value > 0.72
          ? 'rgba(255,255,255,0.92)'
          : rgba(config.accentColor, 0.72 + value * 0.28);
        ctx.lineWidth = barWidth;
        ctx.stroke();
      }

      // Peak dot
      if (peak.height > 3) {
        const px = cosA * (innerR + peak.height);
        const py = sinA * (innerR + peak.height);
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = rgba(config.accentColor, 0.95);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // ── Style 2: Trap Nation / Monstercat smooth glowing bass wave ──
  function drawCircularEQWave() {
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const kickBounce = eqKickPunch * 16;
    const innerR = vinylR + 6 + kickBounce;
    const maxWaveH = 135;
    const N = NUM_BARS_EQ;

    // Precompute smooth wave points around the circle
    const pts = new Array(N);
    for (let i = 0; i < N; i++) {
      const angle = (i / N) * Math.PI * 2 - Math.PI / 2;
      const mirrorI = i < HALF_BARS_EQ ? i : N - 1 - i;
      const val = eqLevels[mirrorI] || 0;
      const r = innerR + val * maxWaveH;
      pts[i] = { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
    }

    function traceSmoothLoop(scale = 1) {
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const p0 = pts[i];
        const p1 = pts[(i + 1) % N];
        const mx = (p0.x + p1.x) * 0.5 * scale;
        const my = (p0.y + p1.y) * 0.5 * scale;
        if (i === 0) {
          const prev = pts[N - 1];
          ctx.moveTo((prev.x + p0.x) * 0.5 * scale, (prev.y + p0.y) * 0.5 * scale);
        }
        ctx.quadraticCurveTo(p0.x * scale, p0.y * scale, mx, my);
      }
      ctx.closePath();
    }

    ctx.save();
    ctx.translate(config.vinylX ?? CX, config.vinylY ?? CY_VINYL);
    if (config.eqRotate !== false) ctx.rotate(rotation);

    // Outer translucent aura wave (cut around vinyl interior using evenodd ring)
    ctx.save();
    traceSmoothLoop(1.0);
    ctx.arc(0, 0, Math.max(10, vinylR + 2), 0, Math.PI * 2, true);
    const fillGrad = ctx.createRadialGradient(0, 0, vinylR, 0, 0, innerR + maxWaveH);
    fillGrad.addColorStop(0, rgba(config.accentColor, 0.34 + eqKickPunch * 0.18));
    fillGrad.addColorStop(0.55, rgba(config.accentColor, 0.16 + eqKickPunch * 0.10));
    fillGrad.addColorStop(1, rgba(config.accentColor, 0.02));
    ctx.fillStyle = fillGrad;
    ctx.fill('evenodd');
    ctx.restore();

    // Soft neon outer halo stroke
    traceSmoothLoop(1.0);
    ctx.strokeStyle = rgba(config.accentColor, 0.28 + eqKickPunch * 0.25);
    ctx.lineWidth = 14 + eqKickPunch * 6;
    ctx.stroke();

    // Crisp luminous core wave line
    traceSmoothLoop(1.0);
    ctx.strokeStyle = rgba(config.accentColor, 0.92);
    ctx.lineWidth = 4;
    ctx.stroke();

    // White inner highlight on beat surges
    if (eqKickPunch > 0.08 || bands.bass > 0.35) {
      traceSmoothLoop(1.0);
      ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.85, 0.25 + eqKickPunch * 0.65)})`;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    ctx.restore();
  }

  // ── Style 3: Oscilloscope waveform ring (cleanly downsampled & kick-reactive) ──
  function drawOscilloscopeRing() {
    const vinylR = config.vinylRadius || VINYL_RADIUS;
    const cx = config.vinylX ?? CX;
    const cy = config.vinylY ?? CY_VINYL;
    const innerR = vinylR + 14 + eqKickPunch * 12;
    const maxOffset = 95 * (0.75 + (config.eqPunch ?? 1.0) * 0.35);
    const totalLen = timeDomainData.length;
    const numPoints = Math.min(200, totalLen);
    const step = totalLen / numPoints;
    const energy = bands.bass * 0.7 + bands.mid * 0.2 + bands.treble * 0.1;

    ctx.save();
    ctx.translate(cx, cy);
    if (config.eqRotate !== false) ctx.rotate(rotation);

    const traceOsc = () => {
      ctx.beginPath();
      for (let i = 0; i <= numPoints; i++) {
        const idx = Math.floor((i % numPoints) * step);
        const angle = (i / numPoints) * Math.PI * 2 - Math.PI / 2;
        const sample = timeDomainData[idx] ?? 0.5;
        const offset = (sample - 0.5) * 2 * maxOffset * (1 + energy * 0.55 + eqKickPunch * 0.5);
        const r = innerR + offset;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    // Outer glow pass
    traceOsc();
    ctx.strokeStyle = rgba(config.accentColor, 0.18 + energy * 0.16 + eqKickPunch * 0.15);
    ctx.lineWidth = 14;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Main line pass
    traceOsc();
    ctx.strokeStyle = rgba(config.accentColor, 0.88 + energy * 0.12);
    ctx.lineWidth = 2.8;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.restore();
  }

  // ══════════════════════════════════════════
  // BEAT FLASH
  // ══════════════════════════════════════════

  function drawBeatFlash() {
    if (beatFlash <= 0.01) return;
    const cx = config.vinylX ?? CX;
    const cy = config.vinylY ?? CY_VINYL;

    // Inner bright burst
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 800);
    glow.addColorStop(0,   rgba(config.accentColor, beatFlash * 0.75));
    glow.addColorStop(0.15, rgba(config.accentColor, beatFlash * 0.5));
    glow.addColorStop(0.5, rgba(config.accentColor, beatFlash * 0.15));
    glow.addColorStop(1,   'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Edge vignette flash (full screen rim)
    const edge = ctx.createRadialGradient(cx, cy, 400, cx, cy, W);
    edge.addColorStop(0,   'transparent');
    edge.addColorStop(1,   rgba(config.accentColor, beatFlash * 0.3));
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, W, H);

    beatFlash = Math.max(0, beatFlash - dt * 3.5); // ~285ms decay
  }

  // ══════════════════════════════════════════
  // RETRO / SCANLINE OVERLAY
  // ══════════════════════════════════════════

  function drawRetroOverlay() {
    if (!config.showScanlines) return;

    // ── Scanlines (pre-rendered offscreen, single blit instead of 640 fillRects/frame) ──
    ctx.drawImage(scanlinesCanvas, 0, 0);

    // ── Film grain (noise texture) ──
    ctx.save();
    ctx.globalAlpha = 0.025;
    const grainSize = 3;
    for (let i = 0; i < 600; i++) {
      const gx = Math.random() * W;
      const gy = Math.random() * H;
      const brightness = Math.random() > 0.5 ? 255 : 0;
      ctx.fillStyle = `rgb(${brightness},${brightness},${brightness})`;
      ctx.fillRect(gx, gy, grainSize, grainSize);
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    // ── Chromatic aberration on edges (subtle color shift) ──
    // We fake this with colored semi-transparent bars at the very edges
    const aberrationStrength = 0.03;
    ctx.save();
    ctx.globalAlpha = aberrationStrength;
    // Red shift left edge
    ctx.fillStyle = 'rgba(255,50,50,1)';
    ctx.fillRect(0, 0, 3, H);
    // Cyan shift right edge
    ctx.fillStyle = 'rgba(50,255,255,1)';
    ctx.fillRect(W - 3, 0, 3, H);
    ctx.globalAlpha = 1;
    ctx.restore();

    // ── CRT vignette (darker, more rounded than the cinematic one) ──
    const crtVig = ctx.createRadialGradient(CX, H / 2, H * 0.25, CX, H / 2, H * 0.65);
    crtVig.addColorStop(0, 'rgba(0,0,0,0)');
    crtVig.addColorStop(0.8, 'rgba(0,0,0,0.08)');
    crtVig.addColorStop(1, 'rgba(0,0,0,0.25)');
    ctx.fillStyle = crtVig;
    ctx.fillRect(0, 0, W, H);
  }

  // ══════════════════════════════════════════
  // TIMED EFFECTS
  // ══════════════════════════════════════════

  function drawTimedEffects() {
    const effects = config.effects;
    if (!effects || effects.length === 0 || !isPlaying) return;

    const currentTime = audioCurrentTime;

    effects.forEach(fx => {
      const elapsed = currentTime - fx.time;
      if (elapsed < 0 || elapsed > fx.duration) return;

      const progress = elapsed / fx.duration; // 0 → 1

      switch (fx.type) {
        case 'flash':
          drawEffectFlash(progress);
          break;
        case 'glitch':
          drawEffectGlitch(progress);
          break;
        case 'shake':
          drawEffectShake(progress);
          break;
        case 'invert':
          drawEffectInvert(progress);
          break;
        case 'zoom':
          drawEffectZoom(progress);
          break;
      }
    });
  }

  function drawEffectFlash(progress) {
    // Quick white flash that fades out
    const alpha = (1 - progress) * 0.7;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  function drawEffectGlitch(progress) {
    const intensity = (1 - progress);
    ctx.save();

    // RGB split
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.2 * intensity;
    const shift = 15 * intensity;
    ctx.drawImage(canvas, shift, 0, W, H, 0, 0, W, H);
    ctx.drawImage(canvas, -shift, 0, W, H, 0, 0, W, H);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // Random horizontal slices
    const numSlices = Math.floor(4 + Math.random() * 6 * intensity);
    for (let i = 0; i < numSlices; i++) {
      if (Math.random() > 0.5) continue;
      const sliceY = Math.random() * H;
      const sliceH = 5 + Math.random() * 50 * intensity;
      const offset = (Math.random() - 0.5) * 80 * intensity;
      ctx.drawImage(canvas, 0, sliceY, W, sliceH, offset, sliceY, W, sliceH);
    }

    // Noise burst
    ctx.globalAlpha = 0.08 * intensity;
    for (let i = 0; i < 60; i++) {
      const brightness = Math.random() * 255;
      ctx.fillStyle = `rgb(${brightness},${brightness},${brightness})`;
      ctx.fillRect(Math.random() * W, Math.random() * H, Math.random() * 10 + 2, 2);
    }
    ctx.globalAlpha = 1;

    ctx.restore();
  }

  function drawEffectShake(progress) {
    // We can't really "shake" after drawing, but we can simulate it
    // by drawing a displaced copy. This is applied next frame via a flag.
    const intensity = (1 - progress) * 20;
    const shakeX = (Math.random() - 0.5) * intensity;
    const shakeY = (Math.random() - 0.5) * intensity;

    ctx.save();
    ctx.drawImage(canvas, shakeX, shakeY);
    // Fill the edges
    ctx.fillStyle = '#06060c';
    if (shakeX > 0) ctx.fillRect(0, 0, shakeX, H);
    else ctx.fillRect(W + shakeX, 0, -shakeX, H);
    if (shakeY > 0) ctx.fillRect(0, 0, W, shakeY);
    else ctx.fillRect(0, H + shakeY, W, -shakeY);
    ctx.restore();
  }

  function drawEffectInvert(progress) {
    // Color inversion with fade
    const alpha = 0.8 * (progress < 0.5 ? progress * 2 : (1 - progress) * 2);
    ctx.save();
    ctx.globalCompositeOperation = 'difference';
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
  }

  function drawEffectZoom(progress) {
    // Quick zoom pulse — zooms in then back out
    const t = progress < 0.5 ? progress * 2 : (1 - progress) * 2;
    const scale = 1 + t * 0.08;
    const offsetX = (W - W * scale) / 2;
    const offsetY = (H - H * scale) / 2;

    ctx.save();
    ctx.drawImage(canvas, offsetX, offsetY, W * scale, H * scale, 0, 0, W, H);
    ctx.restore();
  }

  function drawBeatSyncEffects() {
    if (beatSyncQueue.length === 0) return;
    beatSyncQueue = beatSyncQueue.filter(fx => {
      const elapsed = time - fx.startTime;
      if (elapsed < 0 || elapsed > fx.duration) return false;
      const progress = elapsed / fx.duration;
      switch (fx.type) {
        case 'flash':  drawEffectFlash(progress);  break;
        case 'glitch': drawEffectGlitch(progress); break;
        case 'zoom':   drawEffectZoom(progress);   break;
        case 'shake':  drawEffectShake(progress);  break;
      }
      return true;
    });
  }

  // ══════════════════════════════════════════
  // HOOK INTRO SYSTEM
  // ══════════════════════════════════════════

  let hookStartTime = null;
  function resetHookIntro() {
    hookStartTime = null;
    startTime = null;
    cardProgress = 0;
    hookTransitionTime = null;
    introGlitchFired = false;
  }

  // ══════════════════════════════════════════
  // B-ROLL VISUAL INSERTS (card or fullscreen, 0.18s transition)
  // ══════════════════════════════════════════
  function drawBrollInserts() {
    const inserts = config.brollInserts;
    if (!inserts || inserts.length === 0) return;

    const relElapsed = (isPlaying && startTime !== null)
      ? (time - startTime)
      : Math.max(0, audioCurrentTime - (config.exportStart || 0));

    const accent = config.accentColor || '#a78bfa';

    for (let i = 0; i < inserts.length; i++) {
      const ins = inserts[i];
      if (!ins || !ins.id) continue;
      const start = Math.max(0, Number(ins.startTime) || 0);
      const dur = Math.max(0.2, Number(ins.duration) || 2);
      const localT = relElapsed - start;
      if (localT < 0 || localT > dur) continue;

      const media = brollMediaMap[ins.id];
      if (!media) continue;
      if (media instanceof HTMLVideoElement && media.readyState < 2) continue;
      if (media instanceof HTMLImageElement && (!media.complete || !media.naturalWidth)) continue;

      const trans = Math.min(0.18, dur * 0.25);
      const inT = trans > 0 ? Math.min(1, localT / trans) : 1;
      const outT = trans > 0 ? Math.min(1, (dur - localT) / trans) : 1;
      const alpha = easeOutCubic(Math.max(0, Math.min(inT, outT)));
      const popScale = 0.94 + 0.06 * easeOutCubic(inT);

      ctx.save();
      ctx.globalAlpha = alpha;

      if (ins.mode === 'fullscreen') {
        // Fullscreen B-roll over background & vinyl, keeping subtitles legible above
        ctx.translate(CX, H / 2);
        ctx.scale(popScale, popScale);
        ctx.translate(-CX, -H / 2);
        drawImageCover(ctx, media, 0, 0, W, H);

        // Subtle readability scrim at top & bottom for Hook / Subtitles / CTA
        const scrim = ctx.createLinearGradient(0, 0, 0, H);
        scrim.addColorStop(0, 'rgba(4,4,12,0.42)');
        scrim.addColorStop(0.28, 'rgba(4,4,12,0.08)');
        scrim.addColorStop(0.65, 'rgba(4,4,12,0.12)');
        scrim.addColorStop(1, 'rgba(4,4,12,0.58)');
        ctx.fillStyle = scrim;
        ctx.fillRect(0, 0, W, H);
      } else {
        // Crisp rounded B-roll card centered cleanly above/over the vinyl
        const cardW = 840;
        const cardH = 510;
        const cardCx = CX;
        const cardCy = Math.round(H * 0.34);
        const x = cardCx - cardW / 2;
        const y = cardCy - cardH / 2;
        const rad = 26;

        ctx.translate(cardCx, cardCy);
        ctx.scale(popScale, popScale);
        ctx.translate(-cardCx, -cardCy);

        // Deep drop shadow
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.78)';
        ctx.shadowBlur = 46;
        ctx.shadowOffsetY = 16;
        ctx.fillStyle = '#090914';
        ctx.beginPath();
        ctx.roundRect(x, y, cardW, cardH, rad);
        ctx.fill();
        ctx.restore();

        // Clipped crisp media
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, y, cardW, cardH, rad);
        ctx.clip();
        drawImageCover(ctx, media, x, y, cardW, cardH);
        ctx.restore();

        // Clean outer accent frame
        ctx.beginPath();
        ctx.roundRect(x, y, cardW, cardH, rad);
        ctx.strokeStyle = rgba(accent, 0.85);
        ctx.lineWidth = 4;
        ctx.stroke();

        // Inner crisp white edge highlight
        ctx.beginPath();
        ctx.roundRect(x + 2, y + 2, cardW - 4, cardH - 4, rad - 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  function drawHookIntro() {
    if (!config.showHookIntro) return;
    if (!isPlaying) { hookStartTime = null; return; }

    if (hookStartTime === null) hookStartTime = time;
    const elapsed = time - hookStartTime;

    const hookDuration = config.hookDuration || 5;
    const font = config.cardFont || "'Outfit', sans-serif";
    const fontColor = config.fontColor || '#ffffff';

    if (elapsed > hookDuration) return;
    if (config.showHookText === false) return;

    // Top-weighted readability veil so vinyl, background & equalizer stay vivid from frame 0
    const maxAlpha = config.hookOverlayOpacity ?? 0.35;
    const hookAlpha = elapsed < hookDuration * 0.85
      ? maxAlpha
      : maxAlpha * (1 - (elapsed - hookDuration * 0.85) / (hookDuration * 0.15));
    ctx.save();
    if (hookAlpha > 0.005) {
      const veilGrad = ctx.createLinearGradient(0, 0, 0, H);
      veilGrad.addColorStop(0, `rgba(6, 6, 12, ${Math.min(0.95, hookAlpha * 1.35)})`);
      veilGrad.addColorStop(0.38, `rgba(6, 6, 12, ${hookAlpha * 0.72})`);
      veilGrad.addColorStop(0.75, `rgba(6, 6, 12, ${hookAlpha * 0.25})`);
      veilGrad.addColorStop(1, `rgba(6, 6, 12, ${hookAlpha * 0.35})`);
      ctx.fillStyle = veilGrad;
      ctx.fillRect(0, 0, W, H);
    }

    const progress = Math.min(elapsed / hookDuration, 1);
    drawHookPhaseText(font, fontColor, progress, elapsed, hookDuration);

    ctx.restore();
  }

  // Dynamic CapCut-style text overlay (works with OR without Hook Intro!)
  // Supports exact ElevenLabs word-level timestamp sync when active,
  // or accelerated word speed (default 1.25×) + anti-cut end padding (default 1.35s).
  function drawHookTextOverlay() {
    if (!config.afterHookEnabled) return;
    if (!isPlaying || startTime === null) return;

    const voiceSynced = isVoiceSyncActive(config, ttsSync);
    const sub = getSubtitleTiming(config, voiceSynced ? ttsSync : null);
    if (!sub.enabled) return;

    const style = config.afterHookStyle || 'capcut'; // 'capcut' | 'karaoke' | 'bounce' | 'classic'
    const uppercase = Boolean(config.afterHookUppercase);
    const font = config.afterHookFont || config.cardFont || "'Outfit', sans-serif";
    const fontColor = config.fontColor || '#ffffff';
    const accent = config.accentColor || '#a78bfa';
    const highlightColor = config.afterHookHighlightColor || accent;
    const fontSize = config.afterHookFontSize || 44;
    const baseY = H * (config.afterHookPositionY ?? 0.78);

    let lines;
    let lineIdx = 0;
    let words = [];
    let activeWordIdx = 0;
    let wordLocalP = 1;
    let alpha = 1;
    let lineEntranceScale = 1;

    if (voiceSynced) {
      // ── EXACT ELEVENLABS WORD-LEVEL TIMESTAMP SYNC ──
      // In live preview, lock directly to the playing ElevenLabs audio clock for 0ms drift!
      const liveVoiceReady = !offlineMode && ttsAudioEl && !ttsAudioEl.paused && !ttsAudioEl.ended && Number.isFinite(ttsAudioEl.currentTime);
      const tNow = liveVoiceReady
        ? (ttsSync.delaySec + ttsAudioEl.currentTime)
        : (time - startTime);

      const visibleStart = Math.max(0, ttsSync.subStart - 0.08);
      const visibleEnd = ttsSync.subEnd + sub.endPadding;
      if (tNow < visibleStart || tNow > visibleEnd) return;

      const alignedLines = ttsSync.subLines;
      lines = alignedLines.map(l => uppercase ? l.text.toUpperCase() : l.text);

      // Active line = last line whose start <= tNow + 0.04 (keeps line visible cleanly across pauses)
      lineIdx = 0;
      for (let i = 0; i < alignedLines.length; i++) {
        if (tNow + 0.04 >= alignedLines[i].start) lineIdx = i;
        else break;
      }

      const curLine = alignedLines[lineIdx];
      const alignedWords = curLine.words || [];
      words = alignedWords.map(w => uppercase ? w.text.toUpperCase() : w.text);
      if (words.length === 0) return;

      const inEndPadding = tNow > ttsSync.subEnd;
      if (inEndPadding) {
        activeWordIdx = words.length - 1;
        wordLocalP = 1;
      } else {
        activeWordIdx = 0;
        for (let i = 0; i < alignedWords.length; i++) {
          if (tNow + 0.02 >= alignedWords[i].start) activeWordIdx = i;
          else break;
        }
        const aw = alignedWords[activeWordIdx];
        wordLocalP = Math.max(0, Math.min(1, (tNow - aw.start) / Math.max(0.05, aw.end - aw.start)));
      }

      // Smooth line entrance & tail fade-out
      const sinceLineStart = Math.max(0, tNow - curLine.start);
      const timeRemaining = visibleEnd - tNow;
      const fadeOutTail = Math.min(0.25, Math.max(0.12, sub.endPadding * 0.3));
      if (sinceLineStart < 0.08) alpha = sinceLineStart / 0.08;
      else if (timeRemaining < fadeOutTail) alpha = timeRemaining / fadeOutTail;
      alpha = Math.max(0, Math.min(1, alpha));
      lineEntranceScale = sinceLineStart < 0.12
        ? 0.88 + 0.12 * easeOutBack(sinceLineStart / 0.12)
        : 1;
    } else {
      // ── TEXT-ONLY / UNSYNCED TIMING (accelerated speed + end padding) ──
      const elapsed = time - startTime;
      const overlayElapsed = elapsed - sub.start;
      if (overlayElapsed < 0 || overlayElapsed > sub.totalVisibleDur) return;

      lines = uppercase ? sub.lines.map(l => l.toUpperCase()) : sub.lines;

      const weights = lines.map(l => Math.max(3, l.split(/\s+/).length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);

      const inEndPadding = overlayElapsed > sub.speakSpan;
      const p = Math.min(1, overlayElapsed / Math.max(0.1, sub.speakSpan));

      let acc = 0;
      lineIdx = lines.length - 1;
      let sliceStart = 0;
      let sliceSpan = 1;
      for (let i = 0; i < lines.length; i++) {
        const span = weights[i] / totalWeight;
        if (p <= acc + span || i === lines.length - 1) {
          lineIdx = i;
          sliceStart = acc;
          sliceSpan = span;
          break;
        }
        acc += span;
      }

      const line = lines[lineIdx];
      const lp = inEndPadding ? 1 : Math.max(0, Math.min(1, (p - sliceStart) / Math.max(0.001, sliceSpan)));

      const fadeOutTail = Math.min(0.25, Math.max(0.12, sub.endPadding * 0.3));
      const timeRemaining = sub.totalVisibleDur - overlayElapsed;
      if (lp < 0.08 && !inEndPadding) alpha = lp / 0.08;
      else if (lp > 0.90 && lineIdx < lines.length - 1) alpha = (1 - lp) / 0.10;
      else if (timeRemaining < fadeOutTail) alpha = timeRemaining / fadeOutTail;
      alpha = Math.max(0, Math.min(1, alpha));

      lineEntranceScale = (!inEndPadding && lp < 0.12) ? 0.88 + 0.12 * easeOutBack(lp / 0.12) : 1;

      words = line.split(/\s+/).filter(Boolean);
      if (words.length === 0) return;

      const activePhase = inEndPadding ? 1 : Math.max(0, Math.min(1, (lp - 0.04) / 0.90));
      const exactWordPos = activePhase * words.length;
      activeWordIdx = Math.min(words.length - 1, Math.floor(exactWordPos));
      wordLocalP = inEndPadding ? 1 : Math.max(0, Math.min(1, exactWordPos - activeWordIdx));
    }

    ctx.save();
    const fontWeight = style === 'classic' ? 700 : 900;
    ctx.font = `${fontWeight} ${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    // Pre-wrap the FULL line once so words never jump lines mid-sentence
    const maxTextW = W - 120;
    const spaceW = ctx.measureText(' ').width;
    const wrappedRows = []; // Array of Array<{ text, idx, w }>
    let currentRow = [];
    let currentRowW = 0;

    words.forEach((word, idx) => {
      const ww = ctx.measureText(word).width;
      const addW = currentRow.length === 0 ? ww : spaceW + ww;
      if (currentRow.length > 0 && currentRowW + addW > maxTextW) {
        wrappedRows.push({ words: currentRow, totalW: currentRowW });
        currentRow = [{ text: word, idx, w: ww }];
        currentRowW = ww;
      } else {
        currentRow.push({ text: word, idx, w: ww });
        currentRowW += addW;
      }
    });
    if (currentRow.length > 0) wrappedRows.push({ words: currentRow, totalW: currentRowW });

    const lineH = fontSize * 1.36;
    const maxLineW = Math.max(...wrappedRows.map(r => r.totalW));
    const totalTextH = wrappedRows.length * lineH;

    // Apply entrance bounce centered on baseY
    ctx.translate(CX, baseY);
    ctx.scale(lineEntranceScale, lineEntranceScale);
    ctx.translate(-CX, -baseY);

    // Optional background pill for 'classic' style
    let dotsAnchorBottomY = baseY + totalTextH / 2 + 16;
    if (style === 'classic') {
      const padX = 48;
      const padY = 20;
      const radius = 14;
      const badgeW = Math.min(maxLineW + padX * 2, W - 40);
      const badgeH = totalTextH + padY * 2;
      const badgeX = CX - badgeW / 2;
      const badgeY = baseY - badgeH / 2;
      dotsAnchorBottomY = badgeY + badgeH + 16;

      ctx.globalAlpha = alpha * 0.88;
      ctx.fillStyle = 'rgba(0,0,0,0.78)';
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, radius);
      ctx.fill();

      ctx.globalAlpha = alpha;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, radius);
      ctx.stroke();
    }

    // Draw words row by row with per-word CapCut highlight & spring bounce
    const textStartY = baseY - ((wrappedRows.length - 1) * lineH) / 2;
    const strokeW = Math.max(6, Math.round(fontSize * 0.20));

    wrappedRows.forEach((row, rowIdx) => {
      const rowY = textStartY + rowIdx * lineH;
      let cursorX = CX - row.totalW / 2;

      row.words.forEach((wObj) => {
        const wordCenterX = cursorX + wObj.w / 2;
        cursorX += wObj.w + spaceW;

        const isActive = wObj.idx === activeWordIdx;
        const isPast = wObj.idx < activeWordIdx;
        const isFuture = wObj.idx > activeWordIdx;

        // In 'bounce' (progressive) mode, future words are hidden until their turn
        if (style === 'bounce' && isFuture) return;

        // Elastic pop curve on the active word (peaks early, settles smoothly)
        const popT = isActive ? Math.min(1, wordLocalP / 0.32) : 1;
        let wordScale = 1;
        let wordOffsetY = 0;

        if (isActive) {
          if (style === 'bounce') {
            wordScale = 0.55 + 0.45 * easeOutBack(popT);
            wordOffsetY = (1 - easeOutCubic(popT)) * 14;
          } else {
            // Subtle energetic CapCut punch: 1.0 → 1.16 → 1.06
            const punch = popT < 0.5 ? (popT / 0.5) : 1 - ((popT - 0.5) / 0.5) * 0.55;
            wordScale = 1 + 0.16 * punch;
            wordOffsetY = -5 * punch;
          }
        }

        ctx.save();
        ctx.translate(wordCenterX, rowY + wordOffsetY);
        ctx.scale(wordScale, wordScale);

        if (style === 'karaoke' && isActive) {
          // CapCut "Highlight Box": vibrant rounded pill behind the active word
          const pillPadX = Math.round(fontSize * 0.24);
          const pillPadY = Math.round(fontSize * 0.16);
          const pw = wObj.w + pillPadX * 2;
          const ph = fontSize + pillPadY * 2;
          ctx.globalAlpha = alpha;
          ctx.fillStyle = highlightColor;
          ctx.shadowColor = highlightColor;
          ctx.shadowBlur = 18;
          ctx.beginPath();
          ctx.roundRect(-pw / 2, -ph / 2, pw, ph, Math.round(fontSize * 0.24));
          ctx.fill();
          ctx.shadowBlur = 0;

          // High-contrast dark ink on bright highlight pill (or white if dark)
          const { r, g, b } = hexToRgb(highlightColor);
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          ctx.fillStyle = lum > 0.58 ? '#0a0a12' : '#ffffff';
          ctx.fillText(wObj.text, 0, 1);
          ctx.restore();
          return;
        }

        // Opacity: gently dim upcoming words in capcut/karaoke so the eye tracks naturally
        const wordAlpha = isFuture && style !== 'classic' ? alpha * 0.48 : alpha;
        ctx.globalAlpha = wordAlpha;

        if (style !== 'classic') {
          // Thick rounded black outline + crisp drop shadow for TikTok/Shorts legibility over any video
          ctx.shadowColor = 'rgba(0,0,0,0.85)';
          ctx.shadowBlur = 14;
          ctx.shadowOffsetY = 4;
          ctx.strokeStyle = 'rgba(0,0,0,0.95)';
          ctx.lineWidth = strokeW;
          ctx.strokeText(wObj.text, 0, 0);
          ctx.shadowOffsetY = 0;
          ctx.shadowBlur = 0;
        }

        if (isActive) {
          ctx.fillStyle = highlightColor;
          ctx.shadowColor = highlightColor;
          ctx.shadowBlur = style === 'classic' ? 14 : 18;
        } else {
          ctx.fillStyle = isPast || style === 'classic' ? fontColor : '#ffffff';
          ctx.shadowColor = style === 'classic' ? accent : 'transparent';
          ctx.shadowBlur = style === 'classic' ? 8 : 0;
        }
        ctx.fillText(wObj.text, 0, 0);
        ctx.restore();
      });
    });

    // Progress dots (which anecdote line we're on)
    if (lines.length > 1) {
      const dotR = 5;
      const dotGap = 18;
      const dotsW = lines.length * dotGap - (dotGap - dotR * 2);
      let dotX = CX - dotsW / 2 + dotR;
      const dotY = dotsAnchorBottomY;
      lines.forEach((_, i) => {
        ctx.globalAlpha = alpha * (i === lineIdx ? 1 : 0.35);
        ctx.fillStyle = i === lineIdx ? highlightColor : fontColor;
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
        ctx.fill();
        dotX += dotGap;
      });
    }

    ctx.restore();
  }

  // ══════════════════════════════════════════
  // FINAL QUESTION / CTA BLOCK (last 2s of video)
  // ══════════════════════════════════════════
  function drawOutroCTA() {
    const timing = getEffectiveExportDuration(config, audioDuration, ttsSync);
    if (!timing.hasCta) return;
    if (!isPlaying || startTime === null) return;

    const elapsed = time - startTime;
    const localT = elapsed - timing.ctaStart;
    if (localT < 0 || localT > timing.ctaDuration + 0.15) return;

    const accent = config.accentColor || '#a78bfa';
    const font = config.cardFont || "'Outfit', sans-serif";
    const fontColor = config.fontColor || '#ffffff';

    const inT = Math.min(1, localT / 0.24);
    const popScale = 0.84 + 0.16 * easeOutBack(inT);
    const alpha = easeOutCubic(inT);

    const fontSize = 44;
    const lineH = fontSize * 1.32;
    const maxTextW = W - 200;

    ctx.save();
    ctx.font = `800 ${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Wrap CTA text cleanly
    const words = timing.ctaText.split(/\s+/).filter(Boolean);
    const rows = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width > maxTextW && cur) {
        rows.push(cur);
        cur = w;
      } else {
        cur = test;
      }
    }
    if (cur) rows.push(cur);

    const widest = Math.max(360, ...rows.map(r => ctx.measureText(r).width));
    const padX = 56;
    const padTop = 58;
    const padBottom = 34;
    const boxW = Math.min(W - 80, widest + padX * 2);
    const boxH = rows.length * lineH + padTop + padBottom;
    const centerY = Math.round(H * 0.56);
    const boxX = CX - boxW / 2;
    const boxY = centerY - boxH / 2;

    ctx.globalAlpha = alpha;
    ctx.translate(CX, centerY);
    ctx.scale(popScale, popScale);
    ctx.translate(-CX, -centerY);

    // Dark glass CTA card with glowing accent rim
    ctx.save();
    ctx.shadowColor = rgba(accent, 0.55);
    ctx.shadowBlur = 36;
    ctx.fillStyle = 'rgba(8, 8, 18, 0.90)';
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 24);
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 24);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Small glowing pill tag at top center
    const tagText = '💬  DIS-LE EN COMMENTAIRE';
    ctx.font = `700 18px 'Space Mono', monospace`;
    const tagW = ctx.measureText(tagText).width + 32;
    const tagH = 34;
    const tagY = boxY - tagH / 2;
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(CX - tagW / 2, tagY, tagW, tagH, 17);
    ctx.fill();

    const { r: ar, g: ag, b: ab } = hexToRgb(accent);
    const lum = (0.299 * ar + 0.587 * ag + 0.114 * ab) / 255;
    ctx.fillStyle = lum > 0.58 ? '#0a0a12' : '#ffffff';
    ctx.fillText(tagText, CX, tagY + tagH / 2 + 1);

    // Bold CTA question text
    ctx.font = `800 ${fontSize}px ${font}`;
    ctx.fillStyle = fontColor;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 3;
    const firstRowY = boxY + padTop + lineH / 2 - 4;
    rows.forEach((row, idx) => {
      ctx.fillText(row, CX, firstRowY + idx * lineH);
    });

    ctx.restore();
  }

  function drawHookPhaseText(font, fontColor, progress, elapsed = 0, hookDuration = 5) {
    const hookText = config.hookText || "You forgot this masterpiece...";
    const fontSize = config.hookTextFontSize ?? 58;
    const animStyle = config.hookAnimStyle || 'typewriter';
    const accent = config.accentColor || '#a78bfa';
    const readableAccent = ensureReadableAccent(accent);
    const lineHeight = fontSize * 1.28;
    const maxWidth = W - 110; // crisp mobile safe margins

    ctx.font = `800 ${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    // Pre-compute wrapped lines from full text (respects explicit \n breaks)
    const wrappedLines = [];
    for (const para of String(hookText).split('\n')) {
      const words = para.split(/\s+/).filter(Boolean);
      if (words.length === 0) continue;
      let currentLine = '';
      for (const word of words) {
        const test = currentLine ? `${currentLine} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && currentLine) {
          wrappedLines.push(currentLine);
          currentLine = word;
        } else {
          currentLine = test;
        }
      }
      if (currentLine) wrappedLines.push(currentLine);
    }
    if (wrappedLines.length === 0) return;

    const totalHeight = wrappedLines.length * lineHeight;
    const anchorY = H * (config.hookPositionY ?? 0.22);
    const startY = anchorY - totalHeight / 2 + lineHeight / 2;
    const textFade = progress > 0.86 ? Math.max(0, 1 - (progress - 0.86) / 0.14) : 1;
    const strokeW = Math.max(8, Math.round(fontSize * 0.20));

    // ── STYLE 2: POP MOT-À-MOT (CapCut kinetic word pop + accent highlight) ──
    if (animStyle === 'pop') {
      const lineWords = wrappedLines.map(l => l.split(' '));
      const totalWords = lineWords.reduce((s, arr) => s + arr.length, 0);
      const revealDur = Math.min(hookDuration * 0.56, Math.max(0.85, totalWords * 0.17));
      const spaceW = ctx.measureText(' ').width;

      let wordIdx = 0;
      const activeWordIdx = Math.min(totalWords - 1, Math.floor((elapsed / Math.max(0.01, revealDur)) * totalWords));
      const highlightActive = elapsed < revealDur + 0.35;

      for (let li = 0; li < lineWords.length; li++) {
        const words = lineWords[li];
        const lineY = startY + li * lineHeight;
        const widths = words.map(w => ctx.measureText(w).width);
        const totalLineW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, words.length - 1);
        let curX = CX - totalLineW / 2;

        for (let wi = 0; wi < words.length; wi++) {
          const w = words[wi];
          const ww = widths[wi];
          const wStart = (wordIdx / Math.max(1, totalWords)) * revealDur;
          const localElapsed = elapsed - wStart;

          if (localElapsed >= 0) {
            const lp = Math.min(1, localElapsed / 0.18);
            const popScale = 0.55 + 0.45 * easeOutBack(lp);
            const liftY = (1 - easeOutCubic(lp)) * 18;
            const isActive = highlightActive && wordIdx === activeWordIdx;

            ctx.save();
            ctx.globalAlpha = textFade * Math.min(1, lp * 2.2);
            ctx.translate(curX + ww / 2, lineY + liftY);
            ctx.scale(popScale * (isActive ? 1.06 : 1), popScale * (isActive ? 1.06 : 1));
            ctx.shadowColor = isActive ? accent : 'rgba(0,0,0,0.92)';
            ctx.shadowBlur = isActive ? 22 : 16;
            ctx.shadowOffsetY = isActive ? 2 : 5;
            ctx.strokeStyle = 'rgba(0,0,0,0.96)';
            ctx.lineWidth = strokeW;
            ctx.strokeText(w, 0, 0);
            ctx.shadowBlur = isActive ? 14 : 0;
            ctx.shadowOffsetY = 0;
            ctx.fillStyle = isActive ? readableAccent : fontColor;
            ctx.fillText(w, 0, 0);
            ctx.restore();
          }

          curX += ww + spaceW;
          wordIdx++;
        }
      }
      ctx.globalAlpha = 1;
      return;
    }

    // ── STYLE 3: IMPACT SLAM (instant punch zoom-in + accent shockwave) ──
    if (animStyle === 'slam') {
      const slamP = Math.min(1, elapsed / 0.24);
      let scale = 1 + Math.pow(1 - slamP, 2.4) * 0.65;
      if (elapsed > 0.24 && elapsed < 0.44) {
        const rb = (elapsed - 0.24) / 0.20;
        scale += Math.sin(rb * Math.PI) * 0.045;
      }
      const shakeAmt = (elapsed >= 0.16 && elapsed < 0.36)
        ? (1 - (elapsed - 0.16) / 0.20) * 9
        : 0;
      const shakeX = shakeAmt ? Math.sin(elapsed * 95) * shakeAmt : 0;
      const shakeY = shakeAmt ? Math.cos(elapsed * 115) * shakeAmt * 0.6 : 0;

      // Subtle expanding accent shockwave glow behind text on landing
      if (elapsed >= 0.16 && elapsed < 0.62) {
        const waveP = (elapsed - 0.16) / 0.46;
        ctx.save();
        ctx.globalAlpha = (1 - waveP) * 0.45 * textFade;
        const glowR = 160 + waveP * 320;
        const g = ctx.createRadialGradient(CX, anchorY, 10, CX, anchorY, glowR);
        g.addColorStop(0, rgba(accent, 0.7));
        g.addColorStop(0.55, rgba(accent, 0.18));
        g.addColorStop(1, 'transparent');
        ctx.fillStyle = g;
        ctx.fillRect(CX - glowR, anchorY - glowR, glowR * 2, glowR * 2);
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha = textFade * Math.min(1, slamP * 2.5);
      ctx.translate(CX + shakeX, anchorY + shakeY);
      ctx.scale(scale, scale);

      const impactFlash = elapsed >= 0.18 && elapsed < 0.34 ? (1 - (elapsed - 0.18) / 0.16) : 0;
      for (let i = 0; i < wrappedLines.length; i++) {
        const relY = (startY + i * lineHeight) - anchorY;
        ctx.shadowColor = impactFlash > 0 ? accent : 'rgba(0,0,0,0.92)';
        ctx.shadowBlur = impactFlash > 0 ? 28 : 18;
        ctx.shadowOffsetY = impactFlash > 0 ? 0 : 5;
        ctx.strokeStyle = 'rgba(0,0,0,0.96)';
        ctx.lineWidth = strokeW;
        ctx.strokeText(wrappedLines[i], 0, relY);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = impactFlash > 0.55 ? readableAccent : fontColor;
        ctx.fillText(wrappedLines[i], 0, relY);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
      return;
    }

    // ── STYLE 4: DÉCODAGE GLITCH (deterministic arcade/cyberpunk reveal) ──
    if (animStyle === 'glitch') {
      const decodeDur = Math.min(hookDuration * 0.42, 1.25);
      const decodeP = Math.min(1, elapsed / Math.max(0.01, decodeDur));
      const glyphs = '#/\\|[]<>_01=+*X';
      const tick = Math.floor(elapsed * 22);
      const flatLen = wrappedLines.reduce((s, l) => s + l.length, 0);
      const settledCount = Math.floor(Math.pow(decodeP, 0.85) * flatLen);
      const isDecoding = decodeP < 1;

      let idxOffset = 0;
      for (let i = 0; i < wrappedLines.length; i++) {
        const line = wrappedLines[i];
        const lineY = startY + i * lineHeight;
        let out = '';
        for (let c = 0; c < line.length; c++) {
          const ch = line[c];
          const globalIdx = idxOffset + c;
          if (ch === ' ' || globalIdx < settledCount) {
            out += ch;
          } else {
            out += glyphs[(tick * 31 + globalIdx * 17) % glyphs.length];
          }
        }
        idxOffset += line.length;

        ctx.save();
        ctx.globalAlpha = textFade;
        // Subtle RGB chromatic split during active decode
        if (isDecoding) {
          const jitter = Math.sin(tick * 3.7 + i) * 5;
          ctx.fillStyle = rgba(accent, 0.55);
          ctx.fillText(out, CX + 4 + jitter, lineY);
          ctx.fillStyle = 'rgba(34, 211, 238, 0.45)';
          ctx.fillText(out, CX - 4 - jitter, lineY);
        }

        ctx.shadowColor = isDecoding ? accent : 'rgba(0,0,0,0.92)';
        ctx.shadowBlur = isDecoding ? 20 : 18;
        ctx.shadowOffsetY = 5;
        ctx.strokeStyle = 'rgba(0,0,0,0.96)';
        ctx.lineWidth = strokeW;
        ctx.strokeText(out, CX, lineY);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        ctx.fillStyle = fontColor;
        ctx.fillText(out, CX, lineY);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      return;
    }

    // ── STYLE 1 (DEFAULT): MACHINE À ÉCRIRE (classic typewriter + blinking cursor) ──
    const totalChars = wrappedLines.reduce((s, l) => s + l.length, 0);
    const charsToShow = Math.floor(progress * totalChars * 1.55);
    const visibleChars = Math.min(charsToShow, totalChars);

    let charsLeft = visibleChars;
    let lastLineIdx = 0;
    let lastLineVisible = '';

    for (let i = 0; i < wrappedLines.length; i++) {
      if (charsLeft <= 0) break;
      const lineText = wrappedLines[i];
      const visibleLine = lineText.substring(0, charsLeft);
      charsLeft -= lineText.length;
      lastLineIdx = i;
      lastLineVisible = visibleLine;

      const lineY = startY + i * lineHeight;

      // High-contrast dark outline + drop shadow (readable over bright video without dark veil)
      ctx.save();
      ctx.globalAlpha = textFade;
      ctx.shadowColor = 'rgba(0,0,0,0.92)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.96)';
      ctx.lineWidth = strokeW;
      ctx.strokeText(visibleLine, CX, lineY);
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.fillStyle = fontColor;
      ctx.fillText(visibleLine, CX, lineY);
      ctx.restore();
    }

    // Blinking cursor while typing
    if (charsToShow <= totalChars && Math.floor(time * 5) % 2 === 0) {
      const cursorLineY = startY + lastLineIdx * lineHeight;
      const cursorX = CX + ctx.measureText(lastLineVisible).width / 2 + 6;
      ctx.globalAlpha = textFade;
      ctx.fillStyle = accent;
      ctx.fillRect(cursorX, cursorLineY - fontSize * 0.45, 4, fontSize * 0.9);
    }

    ctx.globalAlpha = 1;
  }

  function drawHookTransition() {
    if (!config.showHookIntro || hookTransitionTime === null) return;
    const elapsed = time - hookTransitionTime;
    if (elapsed > HOOK_TRANSITION_DUR) return;
    const p = elapsed / HOOK_TRANSITION_DUR; // 0→1

    const accent = config.accentColor || '#a78bfa';

    // 1. White flash that fades quickly
    const flashA = Math.max(0, 1 - p * 3.5);
    if (flashA > 0) {
      ctx.save();
      ctx.globalAlpha = flashA * 0.55;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // 2. Radial ripple expanding from center
    const rippleR = p * H * 0.8;
    const rippleA = Math.max(0, (1 - p) * 0.6);
    if (rippleA > 0) {
      ctx.save();
      ctx.globalAlpha = rippleA;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3 * (1 - p);
      ctx.shadowBlur = 20;
      ctx.shadowColor = accent;
      ctx.beginPath();
      ctx.arc(CX, H * 0.38, rippleR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Second ripple with slight delay
    const p2 = Math.max(0, p - 0.15);
    const ripple2R = p2 * H * 0.7;
    const ripple2A = Math.max(0, (1 - p2) * 0.35);
    if (ripple2A > 0 && p2 > 0) {
      ctx.save();
      ctx.globalAlpha = ripple2A;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2 * (1 - p2);
      ctx.shadowBlur = 12;
      ctx.shadowColor = accent;
      ctx.beginPath();
      ctx.arc(CX, H * 0.38, ripple2R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawWatermark() {
    if (!watermarkImg || !config.watermarkEnabled) return;
    const opacity  = config.watermarkOpacity ?? 0.8;
    const size     = config.watermarkSize    ?? 120;
    const posX     = config.watermarkX       ?? 0.85; // 0-1 of W
    const posY     = config.watermarkY       ?? 0.06; // 0-1 of H

    const ratio = watermarkImg.naturalWidth / watermarkImg.naturalHeight;
    const imgW = size;
    const imgH = size / ratio;
    const x = posX * W - imgW / 2;
    const y = posY * H - imgH / 2;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.drawImage(watermarkImg, x, y, imgW, imgH);
    ctx.restore();
  }

  function drawFade() {
    if (fadeMode === 'none') return;

    if (fadeMode === 'hold-black') {
      ctx.fillStyle = 'rgb(6, 6, 12)';
      ctx.fillRect(0, 0, W, H);
      return;
    }

    const elapsed = time - fadeStart;
    const t = Math.min(elapsed / Math.max(0.01, fadeDuration), 1);

    if (fadeMode === 'in') {
      fadeAlpha = 1 - easeOutCubic(t);
      if (t >= 1) { fadeMode = 'none'; fadeAlpha = 0; }
    } else if (fadeMode === 'out') {
      fadeAlpha = easeInCubic(t);
      // Stay black once fade-out completes so the final frame never flashes back to full brightness
      if (t >= 1) { fadeMode = 'hold-black'; fadeAlpha = 1; }
    }

    if (fadeAlpha > 0.001) {
      ctx.fillStyle = `rgba(6, 6, 12, ${fadeAlpha})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  // ══════════════════════════════════════════
  // COLOR FILTER + VIGNETTE
  // ══════════════════════════════════════════

  const FILTER_COLORS = {
    warm:    [255, 160,  50],
    cold:    [ 80, 140, 255],
    vintage: [200, 130,  60],
    neon:    [180,  40, 255],
    pastel:  [255, 255, 255],
  };

  function drawColorFilter() {
    const filter = config.colorFilter;
    if (!filter || filter === 'none') return;
    const intensity = config.colorFilterIntensity ?? 0.15;
    if (intensity <= 0) return;
    const [r, g, b] = FILTER_COLORS[filter] || FILTER_COLORS.warm;
    ctx.save();
    ctx.globalCompositeOperation = filter === 'pastel' ? 'screen' : 'multiply';
    ctx.globalAlpha = intensity;
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  function drawVignette() {
    const intensity = config.vignetteIntensity ?? 0;
    if (intensity <= 0) return;
    const grad = ctx.createRadialGradient(CX, H * 0.5, H * 0.25, CX, H * 0.5, H * 0.85);
    grad.addColorStop(0, 'transparent');
    grad.addColorStop(1, `rgba(0,0,0,${intensity})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  // ══════════════════════════════════════════
  // MAIN RENDER LOOP
  // ══════════════════════════════════════════

  let animFrame = null;
  let exportInterval = null;
  let lastTimestamp = 0;
  let dt = 0; // module-level so draw functions (drawBeatFlash etc.) can access it
  let captureStreamTrack = null; // for manual frame signaling
  let onFrameCallback = null; // runs every tick (both rAF preview AND setInterval background export)

  function setOnFrame(fn) { onFrameCallback = fn; }

  function getActiveThumbnailSnapshot(thumb) {
    if (thumb.freezeMode === 'timestamp' && thumbAudioSnapshot) {
      return thumbAudioSnapshot;
    }
    const key = `${thumb.eqIntensity ?? 0.85}|${thumb.eqSeed ?? 1}`;
    if (!thumbSimSnapshot || thumbSimCacheKey !== key) {
      thumbSimSnapshot = buildSimulatedSpectrum(thumb.eqIntensity ?? 0.85, thumb.eqSeed ?? 1);
      thumbSimCacheKey = key;
    }
    return thumbSimSnapshot;
  }

  function drawThumbnailComposite(configOverride = null) {
    const savedConfig = config;
    const savedRotation = rotation;
    const savedIsPlaying = isPlaying;
    const savedBands = bands;
    const savedEqLevels = eqLevels;
    const savedPeakDots = peakDots;
    const savedTimeDomainData = timeDomainData;
    const savedEqKickPunch = eqKickPunch;
    const savedIntroProgress = introProgress;
    const savedCardProgress = cardProgress;

    const activeCfg = configOverride || config;
    const thumb = mergeThumbnailConfig(activeCfg.thumbnail);
    const snap = getActiveThumbnailSnapshot(thumb);

    try {
      inThumbRender = true;
      isPlaying = false;
      rotation = ((Number(thumb.discAngle) || 0) * Math.PI) / 180;
      bands = snap.bands;
      eqLevels = snap.eqLevels;
      peakDots = snap.peakDots;
      timeDomainData = snap.timeDomainData;
      eqKickPunch = snap.eqKickPunch;
      introProgress = 1;
      cardProgress = 1;

      const vinylOffsetY = Number(thumb.vinylOffsetY) || 0;
      config = vinylOffsetY !== 0
        ? { ...activeCfg, vinylY: (activeCfg.vinylY ?? CY_VINYL) + vinylOffsetY }
        : activeCfg;

      ctx.fillStyle = '#06060c';
      ctx.fillRect(0, 0, W, H);

      drawBackground();
      drawBlob();
      drawCircularEQ();
      drawVinyl();
      drawParticles();
      if (!thumb.hideCard) drawGlassCard();
      drawRetroOverlay();
      drawColorFilter();
      drawVignette();
      drawWatermark();
      drawThumbnailLayers(ctx, activeCfg, thumbStickerImages, thumbStickerCache);
    } catch (e) {
      console.error('[Renderer] Thumbnail draw error:', e);
    } finally {
      inThumbRender = false;
      config = savedConfig;
      rotation = savedRotation;
      isPlaying = savedIsPlaying;
      bands = savedBands;
      eqLevels = savedEqLevels;
      peakDots = savedPeakDots;
      timeDomainData = savedTimeDomainData;
      eqKickPunch = savedEqKickPunch;
      introProgress = savedIntroProgress;
      cardProgress = savedCardProgress;
    }
  }

  /**
   * Synchronously renders a clean 1080×1920 thumbnail frame onto the canvas
   * regardless of whether the editor is currently in thumbnail preview mode.
   */
  function renderThumbnailFrame(configOverride = null) {
    drawThumbnailComposite(configOverride);
  }

  function drawFrame() {
    if (thumbnailMode && !offlineMode && !exportInterval) {
      drawThumbnailComposite();
      return;
    }

    // Intro progress (vinyl zoom-in)
    if (startTime === null) startTime = time;

    // If hook intro is active + vinylIntro enabled, delay vinyl zoom until after hook
    const vinylIntroDelay = (config.showHookIntro && config.vinylIntro)
      ? (config.hookDuration || 5)
      : 0;
    const vinylIntroStart = startTime + vinylIntroDelay;
    const introDur = config.vinylIntro
      ? (config.vinylIntroDuration || 1.5)
      : INTRO_DURATION;
    introProgress = Math.min(Math.max(0, (time - vinylIntroStart) / introDur), 1);

    // Fire glitch + flash at the moment the vinyl intro begins
    if (config.vinylIntro && !introGlitchFired && time >= vinylIntroStart) {
      const dur = config.vinylIntroDuration || INTRO_DURATION;
      beatSyncQueue.push({ type: 'glitch', startTime: time, duration: dur });
      beatSyncQueue.push({ type: 'flash',  startTime: time, duration: 0.3 });
      introGlitchFired = true;
    }

    // Card progress — starts after hook ends (or immediately if hook is off)
    const hookDelay = config.showHookIntro ? (config.hookDuration || 5) : 0;
    const cardStartAt = startTime + hookDelay;
    cardProgress = Math.min(Math.max(0, (time - cardStartAt) / CARD_ANIM_DURATION), 1);

    // Detect hook→card transition moment (first frame cardProgress > 0 with hook enabled)
    if (config.showHookIntro && cardProgress > 0 && hookTransitionTime === null) {
      hookTransitionTime = time;
    }

    // ── Clear ──
    ctx.fillStyle = '#06060c';
    ctx.fillRect(0, 0, W, H);

    // ── Draw layers in order ──
    try {
      drawBackground();
      drawBlob();
      drawCircularEQ();
      drawVinyl();
      drawParticles();
      drawBeatFlash();
      drawGlassCard();
      drawRetroOverlay();
      drawColorFilter();
      drawVignette();
      drawTimedEffects();
      drawBeatSyncEffects();
      drawBrollInserts();
      drawHookIntro();
      drawHookTextOverlay();
      drawOutroCTA();
      drawHookTransition();
      drawWatermark();
      drawFade();
    } catch (e) {
      console.error('[Renderer] Draw error:', e);
    }
  }

  let offlineMode = false;

  function render() {
    if (offlineMode) return;
    // Always reschedule first so a draw error never kills the loop
    if (!exportInterval) {
      animFrame = requestAnimationFrame(render);
    }

    const now = performance.now();
    dt = Math.min((now - lastTimestamp) / 1000, 0.05);
    lastTimestamp = now;
    time += dt;

    // Run audio sampling / beat detection / progress sync inside the active loop
    // so exports stay 60fps audio-reactive even when the window is minimized.
    if (onFrameCallback) {
      try { onFrameCallback(dt); } catch (e) { console.error('[Renderer] onFrame error:', e); }
    }

    drawFrame();

    // ── Signal new frame to captureStream (mode 0 = manual) ──
    if (captureStreamTrack) {
      try { captureStreamTrack.requestFrame(); } catch (e) {}
    }
  }

  /**
   * Enter deterministic offline rendering mode (stops rAF preview, resets timeline/effects).
   */
  function beginOfflineExport() {
    offlineMode = true;
    isPlaying = true;
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
    if (exportInterval) { clearInterval(exportInterval); exportInterval = null; }
    captureStreamTrack = null;

    // Reset animation state for a clean, deterministic start at t=0
    time = 0;
    dt = 0;
    rotation = 0;
    startTime = null;
    introProgress = 0;
    cardProgress = 0;
    hookStartTime = null;
    hookTransitionTime = null;
    introGlitchFired = false;
    beatFlash = 0;
    beatSyncQueue = [];
    burstParticles = [];
    peakDots.forEach(p => { p.height = 0; p.vel = 0; });
    eqRaw.fill(0);
    eqSpatial.fill(0);
    eqLevels.fill(0);
    eqBassEma = 0;
    eqKickPunch = 0;
    fadeMode = 'none';
    fadeAlpha = 0;
  }

  /**
   * Advance the simulation by an exact fixed timestep and draw one frame synchronously.
   */
  function renderOfflineFrame(fixedDt) {
    dt = fixedDt;
    time += fixedDt;
    drawFrame();
  }

  /**
   * Exit offline rendering mode and resume normal rAF preview loop.
   */
  function endOfflineExport() {
    offlineMode = false;
    isPlaying = false;
    fadeMode = 'none';
    fadeAlpha = 0;
    lastTimestamp = performance.now();
    if (!animFrame && !exportInterval) {
      animFrame = requestAnimationFrame(render);
    }
  }

  function start() {
    startTime = null;
    lastTimestamp = performance.now();
    animFrame = requestAnimationFrame(render);
  }

  function stop() {
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
    if (exportInterval) { clearInterval(exportInterval); exportInterval = null; }
  }

  /**
   * Returns a MediaStream from the canvas in manual-frame mode.
   * Switches the render loop from requestAnimationFrame to setInterval
   * at a fixed 60fps so the loop stays stable even if the window is
   * backgrounded (rAF gets throttled to 1fps by Chromium when hidden).
   */
  function getStream() {
    const stream = canvas.captureStream(0);
    const tracks = stream.getVideoTracks();
    if (tracks.length > 0) {
      captureStreamTrack = tracks[0];
    }
    // Cancel rAF and switch to fixed-rate interval for export
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
    lastTimestamp = performance.now();
    exportInterval = setInterval(render, 1000 / 60);
    return stream;
  }

  function stopStream() {
    if (exportInterval) { clearInterval(exportInterval); exportInterval = null; }
    captureStreamTrack = null;
    // Resume normal rAF preview loop
    lastTimestamp = performance.now();
    animFrame = requestAnimationFrame(render);
  }

  // ══════════════════════════════════════════
  // HELPERS
  // ══════════════════════════════════════════

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function easeOutBack(t) {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function easeInCubic(t) {
    return t * t * t;
  }

  // ══════════════════════════════════════════
  // PUBLIC API
  // ══════════════════════════════════════════

  return {
    start,
    stop,
    setBands,
    setFreqData,
    setTimeDomainData,
    setAudioTime,
    setPlaying,
    setConfig,
    setCoverArt,
    setGameImage,
    setGameplayVideo,
    setBackground,
    setBackgroundVideo,
    setWatermark,
    setBrollMedia,
    setTtsSync,
    setTtsAudioElement,
    setThumbnailMode,
    setThumbnailAudioSnapshot,
    setThumbnailStickers,
    renderThumbnailFrame,
    drawFrame,
    startFadeIn,
    startFadeOut,
    resetFade,
    setOnFrame,
    triggerBeat,
    triggerBeatSyncEffect,
    resetHookIntro,
    getStream,
    stopStream,
    beginOfflineExport,
    renderOfflineFrame,
    endOfflineExport,
    canvas,
    W,
    H,
  };
}
