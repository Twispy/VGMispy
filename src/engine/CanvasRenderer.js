// ═══════════════════════════════════════════════════════════════
// VGM Vinyl Creator — Mono-Canvas Renderer
// Everything drawn on a single 1080×1920 canvas.
// This canvas IS the export target — what you see is what you get.
// ═══════════════════════════════════════════════════════════════

import { getSubtitleTiming, getEffectiveExportDuration, isVoiceSyncActive } from './timelineUtils';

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

    // Update blob points (framerate-independent)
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
      const pts = blobPoints;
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

    // ── Outer glow (audio reactive, drawn before rotation) ──
    if (bass > 0.1) {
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
    // STYLE 4 & 5: OPTICAL DISCS — CD HOLOGRAPHIQUE / PS1 NOIR
    // ═══════════════════════════════════════════════════
    if (discStyle === 'cd' || discStyle === 'cd-ps1') {
      const isPS1 = discStyle === 'cd-ps1';
      const holeR = r * 0.145;
      const innerClampR = r * 0.31;
      const artOuterR = isPS1
        ? Math.max(innerClampR + 24, Math.min(r * 0.86, r * (0.48 + labelRatio * 0.45)))
        : r * 0.93;
      const artInnerR = isPS1 ? innerClampR * 1.04 : r * 0.35;

      // Clip to optical disc ring so real background shows through the center hole
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.arc(0, 0, holeR, 0, Math.PI * 2, true);
      ctx.clip('evenodd');

      // Base surface (silver chrome for CD, glossy jet-black polycarbonate for PS1)
      const baseGrad = ctx.createRadialGradient(0, 0, innerClampR, 0, 0, r);
      if (isPS1) {
        baseGrad.addColorStop(0, '#14141d');
        baseGrad.addColorStop(0.45, '#0b0b12');
        baseGrad.addColorStop(0.82, '#13131c');
        baseGrad.addColorStop(1, '#07070c');
      } else {
        baseGrad.addColorStop(0, '#c6cfdd');
        baseGrad.addColorStop(0.45, '#edf2fa');
        baseGrad.addColorStop(0.82, '#b4c0d4');
        baseGrad.addColorStop(1, '#dde4f0');
      }
      ctx.fillStyle = baseGrad;
      ctx.fillRect(-r, -r, r * 2, r * 2);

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
        ctx.globalAlpha = isPS1 ? 0.86 : 0.76;
        drawCoverInCircle(artOuterR, artOuterR / Math.max(labelR, 1));
        ctx.globalAlpha = 1;
      } else {
        const fallbackGrad = ctx.createRadialGradient(0, 0, artInnerR, 0, 0, artOuterR);
        fallbackGrad.addColorStop(0, rgba(config.accentColor, isPS1 ? 0.35 : 0.42));
        fallbackGrad.addColorStop(1, rgba(config.accentColor, isPS1 ? 0.1 : 0.16));
        ctx.fillStyle = fallbackGrad;
        ctx.fillRect(-artOuterR, -artOuterR, artOuterR * 2, artOuterR * 2);

        ctx.save();
        if (config.rotateCover) ctx.rotate(-rotation);
        ctx.fillStyle = isPS1 ? 'rgba(255,255,255,0.65)' : 'rgba(15,20,35,0.55)';
        ctx.font = `800 ${Math.round(r * 0.085)}px 'Outfit', sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(isPS1 ? 'PLAYSTATION DISC' : 'COMPACT DISC', 0, -r * 0.56);
        ctx.font = `600 ${Math.round(r * 0.055)}px 'Space Mono', monospace`;
        ctx.fillText('DIGITAL AUDIO • VGM', 0, r * 0.58);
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
      // ── Classic Black Vinyl OR Colored/Marbled Vinyl ──
      const isColored = discStyle === 'vinyl-colored';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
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

        // Crisp translucent rim highlight
        ctx.beginPath();
        ctx.arc(0, 0, r - 1, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // ── Grooves ──
      for (let i = 0; i < GROOVE_COUNT; i++) {
        const t = i / GROOVE_COUNT;
        const gr = labelR + (r - labelR - 8) * t;
        const wave = Math.sin(t * 15 + rotation * 2.5) * 0.5 + 0.5;
        const intensity = isColored
          ? 0.05 + mid * 0.14 * wave
          : 0.025 + mid * 0.12 * wave;

        ctx.beginPath();
        ctx.arc(0, 0, gr, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,255,255,${intensity})`;
        ctx.lineWidth = isColored ? 0.75 : 0.65;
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
      // Physics (framerate-independent)
      p.x += (p.vx + Math.sin(time * 0.8 + p.phase) * 0.3) * frameScale;
      p.y += (p.vy - energy * 2) * frameScale;
      p.phase += 0.01 * frameScale;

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
      if (p.y < -20 || p.x < -20 || p.x > W + 20) {
        Object.assign(p, spawnParticle());
        p.y = H + 20;
      }
    });

    // Burst particles (short-lived, from beat)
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

    ctx.restore();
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

    // Noise
    ctx.save();
    ctx.globalAlpha = 0.05;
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

    let textY = slideY + 35;

    ctx.fillStyle = fontColor;
    ctx.font = `900 48px ${font}`;
    ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 4;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, 56) + 12;
    ctx.shadowBlur = 0;

    ctx.fillStyle = rgba(fontColor, 0.9);
    ctx.font = `700 32px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, 38) + 12;

    ctx.fillStyle = rgba(fontColor, 0.75);
    ctx.font = `700 28px ${font}`;
    textY = wrapText(ctx, config.gameName, textX, textY, textMaxW, 34) + 8;

    if (config.gameStudio) {
      ctx.fillStyle = rgba(fontColor, 0.6);
      ctx.font = `600 22px ${font}`;
      textY = wrapText(ctx, config.gameStudio, textX, textY, textMaxW, 28) + 8;
    }

    if (config.gameYear) {
      ctx.fillStyle = rgba(fontColor, 0.7);
      ctx.font = `800 36px ${font}`;
      ctx.textAlign = 'right';
      ctx.fillText(config.gameYear, W - 40, textY, textMaxW);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 2: GLASSMORPHISM FLOATING
  // ═══════════════════════════════════════
  function drawCardGlass(font, fontColor, introSlide) {
    const cardW = 750;
    const cardH = config.cardHeight || 240;
    const cardX = CX - cardW / 2;
    const cardY = H * (config.cardPositionY ?? 0.68) + (1 - introSlide) * 80;
    const r = 22;

    // Glass background
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fill();

    // Accent top border
    ctx.save();
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.clip();
    const borderGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY);
    borderGrad.addColorStop(0, 'transparent');
    borderGrad.addColorStop(0.3, rgba(config.accentColor, 0.4));
    borderGrad.addColorStop(0.7, rgba(config.cardBgColor || config.accentColor, 0.3));
    borderGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = borderGrad;
    ctx.fillRect(cardX, cardY, cardW, 2);
    ctx.restore();

    // Border stroke
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Gameplay on left
    const gpMargin = 20;
    const gpW = config.gameplayW || 180;
    const gpH = config.gameplayH || (cardH - gpMargin * 2);
    const gpX = cardX + gpMargin;
    const gpY = cardY + gpMargin;
    const hasGP = drawGameplayInRect(gpX, gpY, gpW, gpH, 12);

    // Text
    const textX = hasGP ? gpX + gpW + 20 : cardX + 30;
    const textMaxW = cardX + cardW - textX - 30;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    let textY = cardY + 25;

    ctx.fillStyle = fontColor;
    ctx.font = `bold 34px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, 40) + 8;

    ctx.fillStyle = rgba(fontColor, 0.7);
    ctx.font = `500 24px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, 30) + 10;

    // Divider
    const divGrad = ctx.createLinearGradient(textX, 0, textX + textMaxW, 0);
    divGrad.addColorStop(0, rgba(fontColor, 0.1));
    divGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = divGrad;
    ctx.fillRect(textX, textY, textMaxW, 1);
    textY += 12;

    ctx.fillStyle = rgba(fontColor, 0.4);
    ctx.font = `400 16px 'Space Mono', monospace`;
    textY = wrapText(ctx, (config.gameName || '').toUpperCase(), textX, textY, textMaxW, 22) + 6;

    if (config.gameStudio) {
      ctx.fillStyle = rgba(fontColor, 0.3);
      ctx.font = `400 14px 'Space Mono', monospace`;
      textY = wrapText(ctx, config.gameStudio, textX, textY, textMaxW, 20) + 4;
    }

    if (config.gameYear) {
      ctx.fillStyle = rgba(fontColor, 0.25);
      ctx.font = `400 14px 'Space Mono', monospace`;
      wrapText(ctx, config.gameYear, textX, textY, textMaxW, 20);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 3: MINIMAL — text only, no panel
  // ═══════════════════════════════════════
  function drawCardMinimal(font, fontColor, introSlide) {
    const baseY = H * (config.cardPositionY ?? 0.82) + (1 - introSlide) * 60;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    let textY = baseY;

    // Title
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = fontColor;
    ctx.font = `900 54px ${font}`;
    textY = wrapText(ctx, config.trackTitle, CX, textY, W - 80, 62);
    ctx.restore();
    textY += 8;

    // Artist
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.7)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = rgba(fontColor, 0.75);
    ctx.font = `600 30px ${font}`;
    textY = wrapText(ctx, config.artist, CX, textY, W - 80, 36);
    ctx.restore();
    textY += 16;

    // Accent separator line
    const lineW = 120;
    const lineGrad = ctx.createLinearGradient(CX - lineW, textY, CX + lineW, textY);
    lineGrad.addColorStop(0, 'transparent');
    lineGrad.addColorStop(0.5, rgba(config.accentColor, 0.8));
    lineGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(CX - lineW, textY, lineW * 2, 2);
    textY += 14;

    // Game name + year
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.7)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = rgba(config.accentColor, 0.9);
    ctx.font = `700 22px 'Space Mono', monospace`;
    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join('  ·  ');
    wrapText(ctx, gameStr, CX, textY, W - 80, 28);
    ctx.restore();
  }

  // ═══════════════════════════════════════
  // STYLE 6: NEON — floating with glow border
  // ═══════════════════════════════════════
  function drawCardNeon(font, fontColor, introSlide) {
    const cardW = 720;
    const cardH = config.cardHeight || 210;
    const cardX = CX - cardW / 2;
    const cardY = H * (config.cardPositionY ?? 0.70) + (1 - introSlide) * 80;
    const r = 16;
    const accent = config.accentColor || '#a78bfa';

    // Dark background
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.fillStyle = 'rgba(4, 4, 14, 0.88)';
    ctx.fill();

    // Multi-layer neon glow border
    [
      { width: 12, alpha: 0.06 },
      { width:  6, alpha: 0.12 },
      { width:  2, alpha: 0.5  },
      { width:  1, alpha: 0.9  },
    ].forEach(({ width, alpha }) => {
      roundRect(ctx, cardX, cardY, cardW, cardH, r);
      ctx.strokeStyle = rgba(accent, alpha);
      ctx.lineWidth = width;
      ctx.stroke();
    });

    // Corner accent marks
    const mk = 18, mkT = 2;
    ctx.fillStyle = accent;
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
    const gpW = config.gameplayW || 170;
    const gpH = cardH - gpMargin * 2;
    const hasGP = drawGameplayInRect(cardX + gpMargin, cardY + gpMargin, gpW, gpH, 10);

    const textX = hasGP ? cardX + gpMargin + gpW + 20 : cardX + 28;
    const textMaxW = cardX + cardW - textX - 24;

    // Accent label
    ctx.fillStyle = rgba(accent, 0.7);
    ctx.font = `600 11px 'Space Mono', monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('NOW PLAYING', textX, cardY + 18, textMaxW);

    let textY = cardY + 38;

    // Title with glow
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 10;
    ctx.fillStyle = fontColor;
    ctx.font = `800 36px ${font}`;
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, 42) + 8;
    ctx.restore();

    ctx.fillStyle = rgba(fontColor, 0.65);
    ctx.font = `500 22px ${font}`;
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, 28) + 10;

    // Neon divider
    const divGrad = ctx.createLinearGradient(textX, 0, textX + 200, 0);
    divGrad.addColorStop(0, rgba(accent, 0.6));
    divGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = divGrad;
    ctx.fillRect(textX, textY, 200, 1);
    textY += 10;

    ctx.fillStyle = rgba(accent, 0.55);
    ctx.font = `500 14px 'Space Mono', monospace`;
    textY = wrapText(ctx, (config.gameName || '').toUpperCase(), textX, textY, textMaxW, 20) + 6;

    if (config.gameStudio) {
      ctx.fillStyle = rgba(fontColor, 0.3);
      ctx.font = `400 12px 'Space Mono', monospace`;
      textY = wrapText(ctx, config.gameStudio, textX, textY, textMaxW, 18);
    }

    if (config.gameYear) {
      ctx.fillStyle = rgba(accent, 0.4);
      ctx.font = `700 28px ${font}`;
      ctx.textAlign = 'right';
      ctx.fillText(config.gameYear, cardX + cardW - 24, cardY + cardH - 44, 120);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 5: SPLIT — left text / right album art or gameplay
  // ═══════════════════════════════════════
  function drawCardSplit(font, fontColor, introSlide) {
    const cardW  = 860;
    const cardH  = config.cardHeight || 230;
    const cardX  = CX - cardW / 2 + (1 - introSlide) * -80;
    const cardY  = H * (config.cardPositionY ?? 0.70);
    const r      = 18;
    const accent = config.accentColor || '#a78bfa';

    // Card background
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.fillStyle = 'rgba(8,8,20,0.90)';
    ctx.fill();

    // Accent border
    roundRect(ctx, cardX, cardY, cardW, cardH, r);
    ctx.strokeStyle = rgba(accent, 0.35);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Vertical divider
    const divX = cardX + cardW * 0.62;
    ctx.fillStyle = rgba(accent, 0.18);
    ctx.fillRect(divX, cardY + 20, 1.5, cardH - 40);

    // ── Left: text content ──
    const textX   = cardX + 28;
    const textMaxW = divX - textX - 20;
    let   textY   = cardY + 22;

    ctx.textAlign    = 'left';
    ctx.textBaseline = 'top';

    // Label pill
    ctx.save();
    const pillW = 90; const pillH = 18;
    roundRect(ctx, textX, textY, pillW, pillH, 5);
    ctx.fillStyle = rgba(accent, 0.22);
    ctx.fill();
    ctx.fillStyle = rgba(accent, 0.9);
    ctx.font      = `600 10px 'Space Mono', monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('NOW PLAYING', textX + pillW / 2, textY + 4);
    ctx.restore();
    textY += 28;

    // Track title
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur  = 8;
    ctx.fillStyle   = fontColor;
    ctx.font        = `800 34px ${font}`;
    ctx.textAlign   = 'left';
    textY = wrapText(ctx, config.trackTitle, textX, textY, textMaxW, 40) + 6;
    ctx.restore();

    // Artist
    ctx.fillStyle = rgba(fontColor, 0.70);
    ctx.font      = `500 20px ${font}`;
    ctx.textAlign = 'left';
    textY = wrapText(ctx, config.artist, textX, textY, textMaxW, 26) + 10;

    // Game info row
    ctx.fillStyle = rgba(accent, 0.75);
    ctx.font      = `600 13px 'Space Mono', monospace`;
    const gameStr = [config.gameName, config.gameYear].filter(Boolean).join('  ·  ');
    wrapText(ctx, gameStr.toUpperCase(), textX, textY, textMaxW, 18);

    // ── Right: gameplay thumbnail or accent block ──
    const thumbX = divX + 18;
    const thumbW = cardX + cardW - thumbX - 18;
    const thumbH = cardH - 40;
    const thumbY = cardY + 20;
    const thumbR = 12;

    const didDraw = drawGameplayInRect(thumbX, thumbY, thumbW, thumbH, thumbR);
    if (!didDraw) {
      // Fallback: accent gradient block
      roundRect(ctx, thumbX, thumbY, thumbW, thumbH, thumbR);
      const grad = ctx.createLinearGradient(thumbX, thumbY, thumbX + thumbW, thumbY + thumbH);
      grad.addColorStop(0, rgba(accent, 0.30));
      grad.addColorStop(1, rgba(accent, 0.05));
      ctx.fillStyle = grad;
      ctx.fill();

      // Centered game name short
      ctx.fillStyle = rgba(fontColor, 0.35);
      ctx.font      = `700 16px ${font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(config.gameName || '', thumbX + thumbW / 2, thumbY + thumbH / 2);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 6: CINEMATIC — full-width banner with letterbox bars
  // ═══════════════════════════════════════
  function drawCardCinematic(font, fontColor, introSlide) {
    const barH   = config.cardHeight || 200;
    const barY   = H * (config.cardPositionY ?? 0.74) + (1 - introSlide) * 60;
    const accent = config.accentColor || '#a78bfa';

    // Letterbox bars
    const topBarH = 4;
    ctx.fillStyle = rgba(accent, 0.6);
    ctx.fillRect(0, barY - topBarH, W, topBarH);
    ctx.fillRect(0, barY + barH, W, topBarH);

    // Dark cinematic strip
    const grad = ctx.createLinearGradient(0, barY, 0, barY + barH);
    grad.addColorStop(0,   'rgba(0,0,0,0.92)');
    grad.addColorStop(0.5, 'rgba(4,4,16,0.96)');
    grad.addColorStop(1,   'rgba(0,0,0,0.92)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, barY, W, barH);

    // Subtle left-side accent glow
    const glowGrad = ctx.createLinearGradient(0, barY, 200, barY);
    glowGrad.addColorStop(0, rgba(accent, 0.25));
    glowGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, barY, 200, barH);

    const padX = 60;
    const midY = barY + barH / 2;

    // Director-style uppercase game name top-left
    ctx.textAlign    = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle    = rgba(accent, 0.55);
    ctx.font         = `400 12px 'Space Mono', monospace`;
    // Simulate letter-spacing by drawing each char with offset
    const gameName = (config.gameName || '').toUpperCase();
    let cx = padX;
    for (const ch of gameName) {
      ctx.fillText(ch, cx, barY + 18);
      cx += ctx.measureText(ch).width + 3;
    }

    // Large title centered vertically
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur  = 20;
    ctx.fillStyle   = fontColor;
    ctx.font        = `900 58px ${font}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(config.trackTitle || '', padX, midY - 4, W - padX * 2);
    ctx.restore();

    // Artist bottom-left
    ctx.fillStyle    = rgba(fontColor, 0.55);
    ctx.font         = `400 20px ${font}`;
    ctx.textBaseline = 'bottom';
    ctx.fillText(config.artist || '', padX, barY + barH - 18, W - padX * 2);

    // Year badge top-right
    if (config.gameYear) {
      ctx.textAlign    = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle    = rgba(accent, 0.40);
      ctx.font         = `700 32px ${font}`;
      ctx.fillText(config.gameYear, W - padX, barY + 18);
    }
  }

  // ═══════════════════════════════════════
  // STYLE 7: POLAROID — photo card with white border
  // ═══════════════════════════════════════
  function drawCardPolaroid(font, fontColor, introSlide) {
    const cardW    = 480;
    const padding  = 18;
    const photoSize = cardW - padding * 2;
    const textAreaH = 110;
    const cardH    = padding + photoSize + 10 + textAreaH + padding;
    const cardX    = CX - cardW / 2;
    const cardY    = H * (config.cardPositionY ?? 0.52) + (1 - introSlide) * 80;
    const tilt     = (2 * Math.PI) / 180;

    ctx.save();
    ctx.translate(CX, cardY + cardH / 2);
    ctx.rotate(tilt);
    ctx.translate(-CX, -(cardY + cardH / 2));

    // Drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur   = 28;
    ctx.shadowOffsetX = 6;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#f0ebe3';
    ctx.fillRect(cardX, cardY, cardW, cardH);
    ctx.restore();

    // Paper background
    ctx.fillStyle = '#f0ebe3';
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
      ctx.fillStyle = 'rgba(160,100,40,0.07)';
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
    ctx.strokeStyle = 'rgba(0,0,0,0.1)';
    ctx.lineWidth = 1;
    ctx.strokeRect(photoX, photoY, photoSize, photoSize);

    // Text area (dark ink on white)
    let textY = photoY + photoSize + 12;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    ctx.fillStyle = '#1a1510';
    ctx.font = `800 26px ${font}`;
    textY = wrapText(ctx, config.trackTitle, cardX + padding, textY, cardW - padding * 2, 32) + 3;

    ctx.fillStyle = '#4a4035';
    ctx.font = `500 17px ${font}`;
    textY = wrapText(ctx, config.artist, cardX + padding, textY, cardW - padding * 2, 22) + 4;

    ctx.fillStyle = '#7a6a55';
    ctx.font = `500 13px 'Space Mono', monospace`;
    wrapText(ctx, (config.gameName || '').toUpperCase(), cardX + padding, textY, cardW - padding * 2, 17);

    ctx.restore();
  }

  // ══════════════════════════════════════════
  // CIRCULAR EQUALIZER
  // ══════════════════════════════════════════

  // ── Beat-realistic Circular EQ state (persists between frames, zero GC) ──
  const NUM_BARS_EQ = 120;
  const HALF_BARS_EQ = NUM_BARS_EQ / 2;
  const peakDots = Array.from({ length: NUM_BARS_EQ }, () => ({ height: 0, vel: 0 }));
  const eqRaw = new Float32Array(HALF_BARS_EQ);
  const eqSpatial = new Float32Array(HALF_BARS_EQ);
  const eqLevels = new Float32Array(HALF_BARS_EQ);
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
    updateEqSpectrum();
    if (style === 'oscilloscope') drawOscilloscopeRing();
    else if (style === 'wave') drawCircularEQWave();
    else drawCircularEQBars();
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

      // Update peak dot with gravity (framerate-independent)
      const peak = peakDots[i];
      if (barH > peak.height) {
        peak.height = barH;
        peak.vel = 0;
      } else {
        peak.vel += 0.22 * frameScale;
        peak.height = Math.max(0, peak.height - peak.vel * frameScale);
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

    const activePhases = ['hooktext', 'gamename', 'nostalgia'].filter(p => {
      if (p === 'hooktext') return config.showHookText !== false;
      if (p === 'gamename') return config.showHookGameName !== false;
      if (p === 'nostalgia') return config.showHookNostalgia !== false;
      return false;
    });

    if (activePhases.length === 0) return;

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

    // Divide time equally among active phases
    const phaseTime = hookDuration / activePhases.length;
    const currentPhaseIdx = Math.min(Math.floor(elapsed / phaseTime), activePhases.length - 1);
    const currentPhase = activePhases[currentPhaseIdx];
    const phaseElapsed = elapsed - currentPhaseIdx * phaseTime;
    const phaseProgress = Math.min(phaseElapsed / phaseTime, 1);

    if (currentPhase === 'hooktext') drawHookPhaseText(font, fontColor, phaseProgress);
    else if (currentPhase === 'gamename') drawHookPhaseGameName(font, fontColor, phaseProgress);
    else if (currentPhase === 'nostalgia') drawHookPhaseNostalgia(font, fontColor, phaseProgress);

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

  function drawHookPhaseText(font, fontColor, progress) {
    const hookText = config.hookText || "You forgot this masterpiece...";
    const fontSize = config.hookTextFontSize ?? 58;
    const lineHeight = fontSize * 1.28;
    const maxWidth = W - 110; // crisp mobile safe margins

    ctx.font = `800 ${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    // Pre-compute wrapped lines from full text
    const words = hookText.split(' ');
    const wrappedLines = [];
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

    const totalChars = hookText.length;
    const charsToShow = Math.floor(progress * totalChars * 1.45);
    const visibleChars = Math.min(charsToShow, totalChars);

    // Upper-third mobile positioning (default Y = 0.22) + subtle pop-in
    const totalHeight = wrappedLines.length * lineHeight;
    const anchorY = H * (config.hookPositionY ?? 0.22);
    const startY = anchorY - totalHeight / 2 + lineHeight / 2;
    const textFade = progress > 0.86 ? Math.max(0, 1 - (progress - 0.86) / 0.14) : 1;
    const strokeW = Math.max(8, Math.round(fontSize * 0.20));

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
      ctx.fillStyle = config.accentColor || fontColor;
      ctx.fillRect(cursorX, cursorLineY - fontSize * 0.45, 4, fontSize * 0.9);
    }

    ctx.globalAlpha = 1;
  }

  function drawHookPhaseGameName(font, fontColor, progress) {
    const gameName = config.gameName || 'GAME';
    const posY = H * (config.hookPositionY ?? 0.22);
    const glitchChars = '█▓░▒╔╗╚╝║═!@#$%&*?<>';
    const settledRatio = Math.pow(progress, 0.6);

    let displayText = '';
    for (let i = 0; i < gameName.length; i++) {
      if ((i / gameName.length) < settledRatio) displayText += gameName[i];
      else displayText += glitchChars[Math.floor(Math.random() * glitchChars.length)];
    }

    const shakeX = progress < 0.5 ? (Math.random() - 0.5) * 10 * (1 - progress * 2) : 0;
    const shakeY = progress < 0.5 ? (Math.random() - 0.5) * 6 * (1 - progress * 2) : 0;
    const scale = 1 + (1 - progress) * 0.3;

    ctx.save();
    ctx.translate(CX + shakeX, posY + shakeY);
    ctx.scale(scale, scale);
    ctx.shadowColor = config.accentColor;
    ctx.shadowBlur = 30 * (1 - progress);
    ctx.fillStyle = fontColor;
    ctx.font = `900 72px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(displayText.toUpperCase(), 0, 0);
    ctx.shadowBlur = 0;
    ctx.restore();

    // Glitch lines
    if (progress < 0.4) {
      const intensity = (1 - progress / 0.4);
      for (let i = 0; i < 3; i++) {
        if (Math.random() > 0.5) continue;
        const sy = Math.random() * H;
        const sh = 3 + Math.random() * 20;
        ctx.drawImage(canvas, 0, sy, W, sh, (Math.random() - 0.5) * 40 * intensity, sy, W, sh);
      }
    }

    if (progress > 0.85) {
      ctx.fillStyle = `rgba(6, 6, 12, ${(progress - 0.85) / 0.15 * 0.9})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  function drawHookPhaseNostalgia(font, fontColor, progress) {
    const currentYear = new Date().getFullYear();
    const gameYear = parseInt(config.gameYear) || currentYear;
    const yearsAgo = currentYear - gameYear;
    if (yearsAgo <= 0) return;
    const posY = H * (config.hookPositionY ?? 0.22);

    const displayNum = Math.min(Math.floor(progress * 3 * yearsAgo), yearsAgo);
    const fadeIn = Math.min(progress * 3, 1);
    ctx.globalAlpha = fadeIn;

    ctx.fillStyle = rgba(fontColor, 0.5);
    ctx.font = `500 28px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Released', CX, posY - H * 0.05);

    ctx.fillStyle = config.accentColor;
    ctx.font = `900 120px ${font}`;
    ctx.fillText(displayNum.toString(), CX, posY + H * 0.03);

    ctx.fillStyle = rgba(fontColor, 0.5);
    ctx.font = `500 28px ${font}`;
    ctx.fillText('years ago', CX, posY + H * 0.10);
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

  function drawFrame() {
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
