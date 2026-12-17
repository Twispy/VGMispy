import React, { useState, useRef, useEffect, useCallback } from 'react';
import ControlPanel from './ui/ControlPanel';
import PreviewTimeline from './ui/PreviewTimeline';
import CanvasEditorOverlay from './ui/CanvasEditorOverlay';
import { ToastStack, ExportWarningsModal, ApiKeysModal } from './ui/ToastAndModals';
import { createRenderer } from './engine/CanvasRenderer';
import { createAudioAnalyzer } from './engine/AudioAnalyzer';
import { createExporter } from './engine/VideoExporter';
import { createOfflineExporter } from './engine/OfflineExporter';
import { findBestHighlight } from './engine/highlightDetector';
import { getExportWarnings } from './engine/exportChecklist';
import Anthropic from '@anthropic-ai/sdk';
import { generateAnecdotes } from './engine/anecdoteGenerator';
import { generateMetadata, formatMetadataText } from './engine/metadataGenerator';
import { generateHooks } from './engine/hookGenerator';
import { extractPaletteFromSrc, buildPaletteFromAccent } from './engine/paletteExtractor';
import { getSubtitleTiming, getEffectiveExportDuration } from './engine/timelineUtils';
import { base64ToBlob, buildTtsSegments, parseElevenLabsAlignment } from './engine/ttsAlignment';
import { createOfflineAudioFFT } from './engine/OfflineAudioFFT';
import {
  DEFAULT_THUMBNAIL,
  createDefaultSticker,
  mergeThumbnailConfig,
  buildSnapshotFromFftSample,
  encodeThumbnailCanvas,
  formatBytesCompact,
  buildProjectBaseName,
} from './engine/thumbnailUtils';

// ── Turns an Anthropic SDK error into a short, user-facing French message ──
function describeAnthropicError(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'Clé API Anthropic invalide.';
  if (e instanceof Anthropic.RateLimitError) return 'Limite de requêtes atteinte — réessaie dans un instant.';
  if (e instanceof Anthropic.APIError) return `Erreur API (${e.status}) : ${e.message}`;
  return e.message || 'Erreur inconnue';
}
export { STYLE_TEMPLATES } from './styleTemplates';

// Keys kept strictly in localStorage — never written to project .json / autosave
// and never overwritten when loading a project file.
const CREDENTIAL_KEYS = ['elevenLabsKey', 'twitchClientId', 'twitchClientSecret', 'anthropicApiKey'];
function stripCredentials(cfg) {
  if (!cfg) return {};
  const copy = { ...cfg };
  for (const k of CREDENTIAL_KEYS) delete copy[k];
  return copy;
}

function mergeLoadedProjectConfig(prev, loaded) {
  const clean = stripCredentials(loaded);
  return {
    ...prev,
    ...clean,
    thumbnail: mergeThumbnailConfig(clean.thumbnail),
  };
}

function guessMimeFromName(name = '') {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v'].includes(ext)) return `video/${ext === 'mov' ? 'quicktime' : ext}`;
  if (['jpg', 'jpeg'].includes(ext)) return 'image/jpeg';
  if (['png', 'webp', 'gif'].includes(ext)) return `image/${ext}`;
  if (ext === 'svg') return 'image/svg+xml';
  if (['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'opus'].includes(ext)) return `audio/${ext}`;
  return '';
}

const DEFAULT_CONFIG = {
  trackTitle: 'Dire Dire Docks',
  artist: 'Koji Kondo',
  gameName: 'Super Mario 64',
  gameYear: '1996',
  gameStudio: 'Nintendo EAD',
  accentColor: '#a78bfa',
  fontColor: '#ffffff',
  cardBgColor: '#7c3aed',
  cardBorderColor: '#a78bfa',
  cardStyle: 'fullwidth',
  cardPositionY: 0.70,
  cardTextScale: 1.0,
  showParticles: true,
  showBlob: true,
  showEqualizer: true,
  showGameplay: true,
  showScanlines: true,
  equalizerStyle: 'bars',
  eqPunch: 1.0,
  eqRotate: true,
  rotateCover: false,
  beatEffects: true,
  beatSensitivity: 1.2,
  beatIntensity: 1.0,
  colorFilter: 'none',
  colorFilterIntensity: 0.15,
  vignetteIntensity: 0.0,
  bgMode: 'file',
  bgColor: '#0d0d1a',
  autoPaletteFromCover: false,
  discStyle: 'vinyl',          // 'vinyl' | 'vinyl-colored' | 'vinyl-picture' | 'cd' | 'cd-ps1'
  discColor: '',               // empty = follows accentColor (for vinyl-colored)
  showHookIntro: false,
  hookText: "You forgot this masterpiece...",
  hookAnimStyle: 'typewriter', // 'typewriter' | 'pop' | 'slam' | 'glitch'
  hookTextFontSize: 58,
  hookPositionY: 0.22,
  hookDuration: 5,
  hookOverlayOpacity: 0.35,
  afterHookEnabled: false,
  afterHookLines: [""],
  afterHookAutoStart: true,        // when Hook Intro is ON: start right after hook; otherwise use afterHookStart
  afterHookStart: 0.5,             // start time in seconds (relative to export start) when independent
  afterHookDuration: 4,
  afterHookSpeed: 1.25,            // +25% snappier word-by-word highlighting by default
  afterHookEndPadding: 1.35,       // 1.35s anti-cut hold after last word finishes
  afterHookPositionY: 0.78,
  afterHookFontSize: 44,
  afterHookFont: "'Outfit', sans-serif",
  afterHookStyle: 'capcut',        // 'capcut' | 'karaoke' | 'bounce' | 'classic'
  afterHookUppercase: false,
  afterHookHighlightColor: '',     // empty = follows accentColor
  outroCtaText: '',                // optional final question / CTA shown during last 2s
  outroCtaDuration: 2.0,
  brollInserts: [],                // [{ id, filePath, name, type: 'image'|'video', startTime, duration, mode: 'card'|'fullscreen', trimStart }]
  hookTTS: false,
  hookTTSProvider: 'elevenlabs',   // 'system' | 'elevenlabs'
  ttsScope: 'hook',                // 'hook' | 'subtitles' | 'both'
  syncSubtitlesToVoice: true,      // word-level sync using ElevenLabs /with-timestamps
  autoDucking: true,               // FFmpeg sidechaincompress auto-ducking (-12 to -15 dB)
  duckingDb: -14,
  voiceVolume: 1.4,                // 140% default vocal gain (50%..300%, Web Audio + FFmpeg)
  voiceBoost: true,                // broadcast vocal presence compressor + anti-clipping limiter
  hookTTSRate: 0.9,
  hookTTSPitch: 1.0,
  hookTTSVoice: '',
  hookTTSVoiceId: '',         // ElevenLabs voice ID
  hookTTSStability: 0.5,
  hookTTSSimilarity: 0.75,
  elevenLabsKey: '',
  anthropicApiKey: '',
  watermarkEnabled: false,
  watermarkOpacity: 0.8,
  watermarkSize: 120,
  watermarkX: 0.85,
  watermarkY: 0.06,
  gameplayBrightness: 1,
  gameplayContrast: 1,
  gameplaySaturation: 1,
  gameplayHue: 0,
  beatSyncEffects: false,
  beatSyncTypes: ['zoom'],
  exportFormat: 'mp4',
  exportQuality: 'high',
  exportMode: 'offline',     // 'offline' (frame-by-frame GPU pipe) | 'realtime' (classic MediaRecorder)
  exportEncoder: 'auto',     // 'auto' | 'h264_nvenc' | 'h264_amf' | 'h264_qsv' | 'libx264'
  exportStart: 0,
  exportEnd: 30,
  exportFadeIn: 0,
  exportFadeOut: 1,
  normalizeAudio: false,
  vinylIntro: false,
  vinylIntroDuration: 1.5,
  gameplayTrimStart: 0,
  gameplayTrimEnd: 0,
  bgTrimStart: 0,
  bgTrimEnd: 0,
  thumbnail: { ...DEFAULT_THUMBNAIL, stickers: [] },
};

// ── Parse a VGM rip filename into { gameName, trackTitle, artist, gameYear } ──
// Handles the common conventions: "Game - Title - Composer.mp3", "Game - Title.mp3",
// with an optional leading track number ("01 - ", "03. ", "(3) ") and an optional
// bare year segment ("(1996)") anywhere in the dash-separated parts.
function parseAudioFilename(filename) {
  let name = (filename || '').replace(/\.[^.]+$/, '').trim(); // strip extension
  name = name.replace(/^\s*(?:track\s*)?\(?\d{1,3}\)?[.\-)]?\s+/i, '').trim(); // leading track number

  const parts = name.split(/\s+-\s+/).map(p => p.trim()).filter(Boolean);
  const yearPart = parts.find(p => /^\(?(19|20)\d{2}\)?$/.test(p));
  const rest = parts.filter(p => p !== yearPart);

  const result = {};
  if (yearPart) result.gameYear = yearPart.replace(/[()]/g, '');
  if (rest.length >= 3) {
    result.gameName = rest[0];
    result.trackTitle = rest[1];
    result.artist = rest[2];
  } else if (rest.length === 2) {
    result.gameName = rest[0];
    result.trackTitle = rest[1];
  } else if (rest.length === 1) {
    result.trackTitle = rest[0];
  }
  return result;
}

export default function App() {
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioName, setAudioName] = useState('');
  const [coverName, setCoverName] = useState('');
  const [bgName, setBgName] = useState('');
  const [gameImageName, setGameImageName] = useState('');
  const [watermarkName, setWatermarkName] = useState('');
  const [coverSwatches, setCoverSwatches] = useState([]);
  const [showApiKeys, setShowApiKeys] = useState(false);
  const [pendingWarnings, setPendingWarnings] = useState(null); // { warnings, opts }
  const [toasts, setToasts] = useState([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const quickAudioInputRef = useRef(null);

  const dismissToast = useCallback((id) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const addToast = useCallback((message, type = 'info', action = null) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts(prev => [...prev.slice(-3), {
      id, message, type,
      actionLabel: action?.actionLabel || null,
      onAction: action?.onAction || null,
    }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, action ? 6500 : 3500);
  }, []);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportPhase, setExportPhase] = useState('');
  const [exportStartTime, setExportStartTime] = useState(null);
  const [exportStats, setExportStats] = useState(null);
  const [encoderInfo, setEncoderInfo] = useState(null);
  const [loopPreview, setLoopPreview] = useState(false);
  const loopPreviewRef = useRef(false);
  const [safeZoneMode, setSafeZoneMode] = useState(null); // null | 'tiktok' | 'shorts' | 'thumb'
  const [thumbnailMode, setThumbnailMode] = useState(false);
  const thumbnailModeRef = useRef(false);
  const [thumbSampling, setThumbSampling] = useState(false);
  const [thumbStickerSizes, setThumbStickerSizes] = useState({});
  const [canvasEditMode, setCanvasEditMode] = useState(true);
  const [canvasDisplaySize, setCanvasDisplaySize] = useState({ w: 0, h: 0 });
  const hookVoiceRef = useRef(null);       // HTMLAudioElement for ElevenLabs hook audio
  const hookVoiceCacheRef = useRef(null);  // { key, url, rawAlignment, segments } – avoid regenerating same audio
  const triggerHookTTSRef = useRef(null);  // callable from rAF loop for loop-triggered TTS
  const [hookTTSError, setHookTTSError] = useState('');
  const [ttsSync, setTtsSync] = useState(null);
  const ttsSyncRef = useRef(null);

  // Refs
  const canvasContainerRef = useRef(null);
  const canvasRef = useRef(null);
  const audioRef = useRef(null);
  const rendererRef = useRef(null);
  const analyzerRef = useRef(null);
  const exporterRef = useRef(null);
  const offlineExporterRef = useRef(null);
  const audioFileRef = useRef(null);
  const bgVideoRef = useRef(null);
  const audioUrlRef = useRef(null);
  const coverUrlRef = useRef(null);
  const coverHttpUrlRef = useRef(null);
  const coverSrcRef = useRef(null); // current CORS-safe src (blob URL or data URL) for palette extraction
  const bgUrlRef = useRef(null);
  const gameplayUrlRef = useRef(null);
  const watermarkUrlRef = useRef(null);
  const gameImgUrlRef = useRef(null);
  const audioPathRef = useRef(null);  // real filesystem path (Electron File.path) — for batch export & project reload
  const coverPathRef = useRef(null);
  const bgPathRef = useRef(null);
  const gameplayPathRef = useRef(null);
  const watermarkPathRef = useRef(null);
  const fadeOutTimerRef = useRef(null);
  const ttsDelayTimerRef = useRef(null);
  const ttsExportElRef = useRef(null);
  const brollMediaRef = useRef({});   // { [insertId]: HTMLImageElement | HTMLVideoElement }
  const brollUrlsRef = useRef({});    // { [insertId]: blobUrl }
  const thumbStickerMediaRef = useRef({}); // { [stickerId]: HTMLImageElement }
  const thumbStickerUrlsRef = useRef({});  // { [stickerId]: blobUrl }
  const isExportingRef = useRef(false);
  const configRef = useRef(config);
  const beatStateRef = useRef({ history: new Float32Array(60), idx: 0, lastBeat: 0 });

  // ── Undo / Redo ──
  const historyRef      = useRef([config]);
  const historyIdxRef   = useRef(0);
  const isUndoRedoRef   = useRef(false);
  const historyDebounce = useRef(null);
  const bgFileRef = useRef({ url: null, type: null }); // last loaded bg file, for restoring from color mode
  const progressFillRef = useRef(null);  // direct DOM update — no re-render
  const progressThumbRef = useRef(null);
  const progressTimeRef = useRef(null);
  const progressBarRef = useRef(null);
  const progressDraggingRef = useRef(false);
  const timelineCursorRef = useRef(null); // direct DOM update for timeline cursor
  const timelineTimeRef = useRef(null);   // direct DOM update for timeline time label

  // ══════════════════════════════════════════
  // NORMALIZATION + GPU ENCODER DETECTION
  // ══════════════════════════════════════════
  const [normGain, setNormGain] = useState(1);
  const normGainRef = useRef(1);
  useEffect(() => {
    normGainRef.current = normGain;
    const gain = config.normalizeAudio ? normGain : 1;
    analyzerRef.current?.setNormGain(gain);
  }, [config.normalizeAudio, normGain]);

  useEffect(() => {
    if (window.electronAPI?.detectEncoders) {
      window.electronAPI.detectEncoders().then(info => {
        if (info) setEncoderInfo(info);
      }).catch(() => {});
    }
  }, []);

  // ══════════════════════════════════════════
  // CREDENTIALS PERSISTENCE
  // ══════════════════════════════════════════
  useEffect(() => {
    const saved = {
      elevenLabsKey:     localStorage.getItem('cred_elevenLabsKey')     || '',
      twitchClientId:    localStorage.getItem('cred_twitchClientId')    || '',
      twitchClientSecret:localStorage.getItem('cred_twitchClientSecret')|| '',
      anthropicApiKey:   localStorage.getItem('cred_anthropicApiKey')   || '',
    };
    if (saved.elevenLabsKey || saved.twitchClientId || saved.twitchClientSecret || saved.anthropicApiKey) {
      setConfig(prev => ({ ...prev, ...saved }));
    }
  }, []);

  useEffect(() => {
    if (config.elevenLabsKey     !== undefined) localStorage.setItem('cred_elevenLabsKey',      config.elevenLabsKey);
    if (config.twitchClientId    !== undefined) localStorage.setItem('cred_twitchClientId',     config.twitchClientId);
    if (config.twitchClientSecret!== undefined) localStorage.setItem('cred_twitchClientSecret', config.twitchClientSecret);
    if (config.anthropicApiKey   !== undefined) localStorage.setItem('cred_anthropicApiKey',     config.anthropicApiKey);
  }, [config.elevenLabsKey, config.twitchClientId, config.twitchClientSecret, config.anthropicApiKey]);

  // ══════════════════════════════════════════
  // INIT RENDERER
  // ══════════════════════════════════════════
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvasRef.current = canvas;
    canvasContainerRef.current.appendChild(canvas);

    const renderer = createRenderer(canvas);
    rendererRef.current = renderer;
    renderer.setConfig(configRef.current);
    renderer.start();

    analyzerRef.current = createAudioAnalyzer();
    exporterRef.current = createExporter();
    offlineExporterRef.current = createOfflineExporter();

    // Audio bands + frequency data + time → driven by renderer's active loop
    // (works in both rAF preview AND setInterval 60fps export when window is minimized)
    renderer.setOnFrame(() => {
      if (analyzerRef.current) {
        const { bands, freqData, timeData } = analyzerRef.current.sample();
        renderer.setBands(bands);
        renderer.setFreqData(freqData);
        renderer.setTimeDomainData(timeData);

        // Beat detection — transient: fast avg vs slow avg
        if (configRef.current.beatEffects !== false) {
          const state = beatStateRef.current;
          const slot = state.idx % 60;
          state.history[slot] = bands.bass;
          state.idx++;

          // Slow average: full 60-frame window (~1s)
          let slowSum = 0;
          for (let k = 0; k < 60; k++) slowSum += state.history[k];
          const slowAvg = slowSum / 60;

          // Fast average: last 8 frames (~130ms) — reacts to transients
          let fastSum = 0;
          for (let k = 0; k < 8; k++) fastSum += state.history[((state.idx - 1 - k) + 60) % 60];
          const fastAvg = fastSum / 8;

          // sensitivity 1.0 = fire on any spike above baseline
          // sensitivity 2.0 = only strong spikes
          const sensitivity = configRef.current.beatSensitivity ?? 1.2;
          const now = performance.now();
          if (fastAvg > slowAvg * sensitivity && fastAvg > 0.08 && now - state.lastBeat > 220) {
            state.lastBeat = now;
            renderer.triggerBeat(fastAvg);
            if (configRef.current.beatSyncEffects) {
              const types = configRef.current.beatSyncTypes || ['zoom'];
              const type = types[Math.floor(Math.random() * types.length)];
              renderer.triggerBeatSyncEffect(type, 0.28);
            }
          }
        }
      }
      // Send audio time for timed effects & UI progress bars
      if (audioRef.current && !isNaN(audioRef.current.duration)) {
        const ct = audioRef.current.currentTime || 0;
        const dur = audioRef.current.duration || 0;
        renderer.setAudioTime(ct, dur);

        // Update HTML progress bar — direct DOM, no React re-render
        if (!progressDraggingRef.current && dur > 0) {
          const pct = ct / dur * 100;
          if (progressFillRef.current) progressFillRef.current.style.width = pct + '%';
          if (progressThumbRef.current) progressThumbRef.current.style.left = pct + '%';
          if (progressTimeRef.current) {
            const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
            progressTimeRef.current.textContent = `${fmt(ct)} / ${fmt(dur)}`;
          }
          // Update timeline cursor
          const cfg = configRef.current;
          const tlTiming = getEffectiveExportDuration(cfg, dur, ttsSyncRef.current);
          const expStart = tlTiming.exportStart;
          const expDur   = tlTiming.effectiveDuration;
          const tlPct    = Math.max(0, Math.min(100, ((ct - expStart) / expDur) * 100));
          if (timelineCursorRef.current) timelineCursorRef.current.style.left = tlPct + '%';
          if (timelineTimeRef.current) {
            const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(Math.max(0,s) % 60)).padStart(2, '0')}`;
            timelineTimeRef.current.textContent = `${fmt(ct - expStart)} / ${fmt(expDur)} export`;
          }
        }
      }
      // Sync preview B-roll <video> elements with current playback timeline
      if (!isExportingRef.current && audioRef.current && !isNaN(audioRef.current.duration)) {
        const cfgNow = configRef.current;
        const inserts = cfgNow.brollInserts;
        if (inserts && inserts.length > 0) {
          const relT = Math.max(0, audioRef.current.currentTime - (cfgNow.exportStart || 0));
          for (let bi = 0; bi < inserts.length; bi++) {
            const ins = inserts[bi];
            if (ins?.type !== 'video') continue;
            const vid = brollMediaRef.current[ins.id];
            if (!vid) continue;
            const bStart = Math.max(0, Number(ins.startTime) || 0);
            const bDur = Math.max(0.2, Number(ins.duration) || 2);
            const inWin = relT >= bStart && relT <= bStart + bDur;
            if (inWin && !audioRef.current.paused) {
              const targetT = (Number(ins.trimStart) || 0) + (relT - bStart);
              const wrappedT = (vid.duration && vid.duration > 0) ? (targetT % vid.duration) : targetT;
              if (vid.paused) {
                if (vid.readyState >= 1) vid.currentTime = wrappedT;
                vid.play().catch(() => {});
              } else if (vid.readyState >= 1 && Math.abs(vid.currentTime - wrappedT) > 0.35) {
                vid.currentTime = wrappedT;
              }
            } else if (!vid.paused) {
              vid.pause();
            }
          }
        }
      }

      // Preview loop: jump back to exportStart when reaching effective export end (disabled during export)
      if (!isExportingRef.current && loopPreviewRef.current && audioRef.current && !isNaN(audioRef.current.duration)) {
        const timing = getEffectiveExportDuration(configRef.current, audioRef.current.duration, ttsSyncRef.current);
        const start = timing.exportStart;
        const end = start + timing.effectiveDuration;
        if (end > start && audioRef.current.currentTime >= end) {
          audioRef.current.currentTime = start;
          // Reset hook intro animation + re-trigger TTS at each loop
          rendererRef.current?.resetHookIntro();
          if (triggerHookTTSRef.current) triggerHookTTSRef.current();
        }
      }
    });

    // Style the canvas to fit the preview area (scaled down from 1080×1920)
    function resizeCanvas() {
      const container = canvasContainerRef.current;
      if (!container) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      const aspect = 1080 / 1920;

      let displayW, displayH;
      if (cw / ch < aspect) {
        displayW = cw;
        displayH = cw / aspect;
      } else {
        displayH = ch;
        displayW = ch * aspect;
      }

      canvas.style.width = `${displayW}px`;
      canvas.style.height = `${displayH}px`;
      canvas.style.borderRadius = '6px';
      canvas.style.cursor = 'pointer';
      canvas.style.boxShadow = '0 0 80px rgba(0,0,0,0.6)';
      setCanvasDisplaySize({ w: displayW, h: displayH });
    }
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    return () => {
      renderer.setOnFrame(null);
      renderer.stop();
      if (fadeOutTimerRef.current) clearTimeout(fadeOutTimerRef.current);
      window.removeEventListener('resize', resizeCanvas);
      canvas.remove();
      // Revoke any allocated blob URLs on unmount
      [audioUrlRef, coverUrlRef, bgUrlRef, gameplayUrlRef, watermarkUrlRef, gameImgUrlRef].forEach(ref => {
        if (ref.current) { URL.revokeObjectURL(ref.current); ref.current = null; }
      });
      Object.values(thumbStickerUrlsRef.current).forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
      thumbStickerUrlsRef.current = {};
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sync config to renderer + configRef ──
  useEffect(() => {
    rendererRef.current?.setConfig(config);
    configRef.current = config;

    // Push to undo history (debounced 400ms, skip if triggered by undo/redo)
    if (isUndoRedoRef.current) { isUndoRedoRef.current = false; return; }
    clearTimeout(historyDebounce.current);
    historyDebounce.current = setTimeout(() => {
      const next = historyRef.current.slice(0, historyIdxRef.current + 1);
      next.push({ ...config });
      historyRef.current = next.slice(-60); // keep last 60 states
      historyIdxRef.current = historyRef.current.length - 1;
      setCanUndo(historyIdxRef.current > 0);
      setCanRedo(false);
    }, 400);
  }, [config]);

  const handleUndo = useCallback(() => {
    const idx = historyIdxRef.current;
    if (idx > 0) {
      historyIdxRef.current = idx - 1;
      isUndoRedoRef.current = true;
      setConfig(historyRef.current[historyIdxRef.current]);
      setCanUndo(historyIdxRef.current > 0);
      setCanRedo(historyIdxRef.current < historyRef.current.length - 1);
    }
  }, []);

  const handleRedo = useCallback(() => {
    const idx = historyIdxRef.current;
    if (idx < historyRef.current.length - 1) {
      historyIdxRef.current = idx + 1;
      isUndoRedoRef.current = true;
      setConfig(historyRef.current[historyIdxRef.current]);
      setCanUndo(historyIdxRef.current > 0);
      setCanRedo(historyIdxRef.current < historyRef.current.length - 1);
    }
  }, []);

  // ── Sync loopPreview to ref (accessible in rAF closure) ──
  useEffect(() => { loopPreviewRef.current = loopPreview; }, [loopPreview]);

  // ── Sync background mode ──
  useEffect(() => {
    if (!rendererRef.current) return;
    if (config.bgMode === 'color') {
      rendererRef.current.setBackground(null, 'color');
    } else if (bgFileRef.current.url) {
      // Restore last loaded file when switching back from color mode
      if (bgFileRef.current.type === 'video' && bgVideoRef.current) {
        rendererRef.current.setBackgroundVideo(bgVideoRef.current);
      } else if (bgFileRef.current.url) {
        rendererRef.current.setBackground(bgFileRef.current.url, 'image');
      }
    }
  }, [config.bgMode]);

  // ── Sync playing state ──
  useEffect(() => {
    rendererRef.current?.setPlaying(isPlaying);
  }, [isPlaying]);

  // ── Sync thumbnail preview mode ──
  useEffect(() => {
    thumbnailModeRef.current = thumbnailMode;
    rendererRef.current?.setThumbnailMode?.(thumbnailMode);
  }, [thumbnailMode]);

  // ══════════════════════════════════════════
  // THUMBNAIL STUDIO: STICKERS & AUDIO TIMESTAMP SAMPLING
  // ══════════════════════════════════════════
  const clearThumbStickers = useCallback(() => {
    Object.values(thumbStickerUrlsRef.current).forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
    thumbStickerUrlsRef.current = {};
    thumbStickerMediaRef.current = {};
    setThumbStickerSizes({});
    rendererRef.current?.setThumbnailStickers?.({});
  }, []);

  const mountThumbSticker = useCallback((id, file) => new Promise((resolve) => {
    if (thumbStickerUrlsRef.current[id]) {
      URL.revokeObjectURL(thumbStickerUrlsRef.current[id]);
    }
    const url = URL.createObjectURL(file);
    thumbStickerUrlsRef.current[id] = url;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      thumbStickerMediaRef.current = { ...thumbStickerMediaRef.current, [id]: img };
      setThumbStickerSizes(prev => ({ ...prev, [id]: { w: img.naturalWidth, h: img.naturalHeight } }));
      rendererRef.current?.setThumbnailStickers?.(thumbStickerMediaRef.current);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = url;
  }), []);

  const handleAddThumbSticker = useCallback(async (file, opts = {}) => {
    if (!file) return;
    const curThumb = mergeThumbnailConfig(configRef.current.thumbnail);
    if (!opts.mediaOnly && curThumb.stickers.length >= 2) {
      addToast('Maximum 2 stickers par miniature.', 'info');
      return;
    }
    const idx = opts.mediaOnly ? (opts._idx ?? 0) : curThumb.stickers.length;
    const sticker = createDefaultSticker({
      ...opts,
      name: opts.name || file.name || `Sticker ${idx + 1}`,
      filePath: opts.filePath || file.path || null,
    }, idx);

    await mountThumbSticker(sticker.id, file);

    if (!opts.mediaOnly) {
      setConfig(prev => {
        const t = mergeThumbnailConfig(prev.thumbnail);
        if (t.stickers.length >= 2) return prev;
        return { ...prev, thumbnail: { ...t, stickers: [...t.stickers, sticker] } };
      });
      addToast(`Sticker « ${sticker.name} » ajouté à la miniature`, 'success');
    }
  }, [mountThumbSticker, addToast]);

  const handleUpdateThumbSticker = useCallback((id, patch) => {
    setConfig(prev => {
      const t = mergeThumbnailConfig(prev.thumbnail);
      return {
        ...prev,
        thumbnail: {
          ...t,
          stickers: t.stickers.map(s => s.id === id ? { ...s, ...patch } : s),
        },
      };
    });
  }, []);

  const handleRemoveThumbSticker = useCallback((id) => {
    if (thumbStickerUrlsRef.current[id]) {
      URL.revokeObjectURL(thumbStickerUrlsRef.current[id]);
      delete thumbStickerUrlsRef.current[id];
    }
    const nextMedia = { ...thumbStickerMediaRef.current };
    delete nextMedia[id];
    thumbStickerMediaRef.current = nextMedia;
    setThumbStickerSizes(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    rendererRef.current?.setThumbnailStickers?.(nextMedia);
    setConfig(prev => {
      const t = mergeThumbnailConfig(prev.thumbnail);
      return { ...prev, thumbnail: { ...t, stickers: t.stickers.filter(s => s.id !== id) } };
    });
  }, []);

  const sampleThumbnailAtTimestamp = useCallback(async (timeSec, cfgOverride = null) => {
    const cfg = cfgOverride || configRef.current;
    const targetSec = Math.max(0, Number(timeSec) || 0);
    if (!window.electronAPI?.offlineExportDecodeAudio || !audioPathRef.current) {
      rendererRef.current?.setThumbnailAudioSnapshot?.(null);
      return null;
    }

    setThumbSampling(true);
    try {
      const sliceStart = Math.max(0, targetSec - 0.35);
      const pcmRes = await window.electronAPI.offlineExportDecodeAudio({
        audioPath: audioPathRef.current,
        startTime: sliceStart,
        duration: 0.55,
      });
      if (!pcmRes?.success) return null;

      const fft = createOfflineAudioFFT({
        sampleRate: pcmRes.sampleRate,
        pcmInt16: pcmRes.pcmInt16,
      });
      const relT = Math.max(0.06, targetSec - sliceStart);
      const gain = cfg.normalizeAudio ? (normGainRef.current || 1) : 1;
      // 3 micro-steps so the FFT smoothing envelope settles faithfully at targetSec
      fft.sampleAt(Math.max(0.02, relT - 0.04), gain);
      fft.sampleAt(Math.max(0.04, relT - 0.02), gain);
      const sample = fft.sampleAt(relT, gain);
      const snapshot = buildSnapshotFromFftSample(sample, cfg.eqPunch ?? 1.0);
      rendererRef.current?.setThumbnailAudioSnapshot?.(snapshot);
      return snapshot;
    } catch (e) {
      console.warn('[Thumbnail] Timestamp FFT sampling failed:', e);
      return null;
    } finally {
      setThumbSampling(false);
    }
  }, []);

  // Auto-sample real audio EQ when freezeMode === 'timestamp' and timestamp changes
  const thumbFreezeMode = config.thumbnail?.freezeMode || 'simulated';
  const thumbTimestamp = config.thumbnail?.timestamp;
  useEffect(() => {
    if (thumbFreezeMode !== 'timestamp') {
      rendererRef.current?.setThumbnailAudioSnapshot?.(null);
      return;
    }
    if (!thumbnailMode || !audioPathRef.current) return;
    const tSec = typeof thumbTimestamp === 'number' ? thumbTimestamp : (configRef.current.exportStart || 0);
    const id = setTimeout(() => {
      sampleThumbnailAtTimestamp(tSec);
    }, 140);
    return () => clearTimeout(id);
  }, [thumbnailMode, thumbFreezeMode, thumbTimestamp, config.eqPunch, audioName, sampleThumbnailAtTimestamp]);

  // ══════════════════════════════════════════
  // AUDIO
  // ══════════════════════════════════════════
  const [audioDuration, setAudioDuration] = useState(0);
  const [waveformData, setWaveformData] = useState(null);


  // Returns a Promise that resolves once loadedmetadata fires — lets the
  // batch export queue and project loader await the audio actually being ready.
  const handleLoadAudio = useCallback((file, explicitPath = null, opts = {}) => new Promise((resolve) => {
    // Clean up previous audio element
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);

    const url = URL.createObjectURL(file);
    audioUrlRef.current = url;
    audioFileRef.current = file;
    audioPathRef.current = explicitPath || file.path || null; // Electron exposes .path on File — used to reload later (batch queue / project)
    setAudioName(file.name);
    setIsPlaying(false);
    setNormGain(1);

    // Auto-fill track title / game / artist / year from the filename, but
    // only for fields still at their untouched default — never clobber
    // info the user already typed in (or when reloading a saved project/batch item).
    if (!opts.preserveConfig) {
      const parsed = parseAudioFilename(file.name);
      setConfig(prev => {
        const next = { ...prev };
        if (parsed.trackTitle && (!prev.trackTitle || prev.trackTitle === DEFAULT_CONFIG.trackTitle)) next.trackTitle = parsed.trackTitle;
        if (parsed.gameName && (!prev.gameName || prev.gameName === DEFAULT_CONFIG.gameName)) next.gameName = parsed.gameName;
        if (parsed.artist && (!prev.artist || prev.artist === DEFAULT_CONFIG.artist)) next.artist = parsed.artist;
        if (parsed.gameYear && (!prev.gameYear || prev.gameYear === DEFAULT_CONFIG.gameYear)) next.gameYear = parsed.gameYear;
        return next;
      });
    }

    // Create fresh audio element and connect immediately (safe for batch export)
    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.src = url;
    analyzerRef.current.connect(audio);
    audio.addEventListener('loadedmetadata', () => {
      const dur = Math.floor(audio.duration);
      setAudioDuration(dur);
      if (!opts.preserveConfig) {
        // Auto-set export end to full track duration
        setConfig(prev => ({ ...prev, exportEnd: dur }));
      }
      resolve(dur);
    });
    audio.addEventListener('error', () => resolve(0), { once: true });
    audio.addEventListener('ended', () => setIsPlaying(false));
    audioRef.current = audio;

    // Generate waveform + compute peak for -1 dBFS normalization in an isolated Worker
    setWaveformData(null);
    const worker = new Worker(new URL('./engine/waveform.worker.js', import.meta.url));
    worker.onmessage = ({ data }) => {
      if (data.bars) setWaveformData(data.bars);
      if (data.peak && data.peak > 0) {
        const TARGET_PEAK = Math.pow(10, -1 / 20); // -1 dBFS
        setNormGain(Math.min(TARGET_PEAK / data.peak, 4.0)); // cap at +12 dB
      } else {
        setNormGain(1);
      }
      worker.terminate();
    };
    worker.onerror = () => worker.terminate();
    // Use FileReader for Electron compatibility (file.arrayBuffer() can be unstable)
    const reader = new FileReader();
    reader.onload = () => {
      worker.postMessage({ buffer: reader.result }, [reader.result]);
    };
    reader.onerror = () => worker.terminate();
    reader.readAsArrayBuffer(file);
  }), []);

  const applyTtsSync = useCallback((sync) => {
    ttsSyncRef.current = sync || null;
    setTtsSync(sync || null);
    rendererRef.current?.setTtsSync?.(sync || null);
  }, []);

  const getTtsScriptInfo = useCallback((cfg) => {
    const rawSubLines = (cfg.afterHookLines || []).map(l => (l || '').trim()).filter(Boolean);
    const subTiming = getSubtitleTiming(cfg, null);
    return buildTtsSegments(cfg, rawSubLines, subTiming.start);
  }, []);

  // Re-shift cached ElevenLabs timestamps instantly when timing changes (0 API credits!),
  // or clear stale sync if the spoken script/voice changed.
  useEffect(() => {
    const cache = hookVoiceCacheRef.current;
    if (!cache) return;
    const key = (config.elevenLabsKey || '').trim();
    const { text, segments, delaySec } = getTtsScriptInfo(config);
    const curKey = `${key}|${config.hookTTSVoiceId}|${text}|${config.hookTTSStability}|${config.hookTTSSimilarity}`;
    if (cache.key === curKey && cache.rawAlignment) {
      const shifted = parseElevenLabsAlignment(cache.rawAlignment, segments, delaySec);
      applyTtsSync(shifted);
    } else if (ttsSyncRef.current) {
      applyTtsSync(null);
    }
  }, [
    config.elevenLabsKey, config.hookTTSVoiceId, config.hookTTSStability, config.hookTTSSimilarity,
    config.ttsScope, config.hookText, config.afterHookLines, config.showHookIntro,
    config.afterHookAutoStart, config.afterHookStart, config.hookDuration,
    getTtsScriptInfo, applyTtsSync,
  ]);

  const generateElevenLabsVoice = useCallback(async (cfgOverride = null) => {
    const cfg = cfgOverride || configRef.current;
    const key = (cfg.elevenLabsKey || '').trim();
    if (!key || !cfg.hookTTSVoiceId) return null;

    const { text, segments, delaySec } = getTtsScriptInfo(cfg);
    if (!text) return null;
    const cacheKey = `${key}|${cfg.hookTTSVoiceId}|${text}|${cfg.hookTTSStability}|${cfg.hookTTSSimilarity}`;

    if (hookVoiceCacheRef.current?.key === cacheKey) {
      if (hookVoiceCacheRef.current.rawAlignment) {
        const shifted = parseElevenLabsAlignment(hookVoiceCacheRef.current.rawAlignment, segments, delaySec);
        applyTtsSync(shifted);
      }
      return hookVoiceCacheRef.current.url;
    }

    setHookTTSError('');
    try {
      // Use ElevenLabs /with-timestamps to get exact character/word timing alongside the MP3!
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${cfg.hookTTSVoiceId}/with-timestamps`, {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: {
            stability: cfg.hookTTSStability ?? 0.5,
            similarity_boost: cfg.hookTTSSimilarity ?? 0.75,
          },
        }),
      });
      if (!res.ok) {
        let detail = '';
        try { detail = (await res.json())?.detail?.message || ''; } catch (_) { /* not JSON */ }
        throw new Error(`ElevenLabs ${res.status}${detail ? ' — ' + detail : ''}`);
      }
      const data = await res.json();
      if (!data?.audio_base64) {
        throw new Error('Réponse ElevenLabs invalide (audio_base64 manquant)');
      }
      const blob = base64ToBlob(data.audio_base64, 'audio/mpeg');
      const rawAlignment = data.alignment || data.normalized_alignment || null;
      const parsedSync = rawAlignment ? parseElevenLabsAlignment(rawAlignment, segments, delaySec) : null;

      if (hookVoiceCacheRef.current?.url) URL.revokeObjectURL(hookVoiceCacheRef.current.url);
      const url = URL.createObjectURL(blob);
      hookVoiceCacheRef.current = { key: cacheKey, url, rawAlignment, segments };
      applyTtsSync(parsedSync);
      return url;
    } catch (e) {
      console.error('ElevenLabs TTS error:', e);
      setHookTTSError(e.message || 'Erreur ElevenLabs inconnue');
      return null;
    }
  }, [getTtsScriptInfo, applyTtsSync]);

  // Shared TTS trigger — used by togglePlay AND loop detection
  const playHookTTS = useCallback((preloadedUrl = null) => {
    const cfg = configRef.current;
    clearTimeout(ttsDelayTimerRef.current);
    if (!cfg.hookTTS) return;
    const scope = cfg.ttsScope || 'hook';
    if (scope === 'hook' && !cfg.showHookIntro) return;
    const { text, delaySec } = getTtsScriptInfo(cfg);
    if (!text) return;

    const duckLin = cfg.autoDucking !== false
      ? Math.max(0.08, Math.min(0.8, Math.pow(10, (cfg.duckingDb ?? -14) / 20)))
      : 1.0;

    const startSpeaking = () => {
      if (!audioRef.current || audioRef.current.paused) return;
      if (cfg.hookTTSProvider === 'elevenlabs' && cfg.elevenLabsKey && cfg.hookTTSVoiceId) {
        const launchUrl = (url) => {
          if (!url || !audioRef.current || audioRef.current.paused) return;
          if (!hookVoiceRef.current) hookVoiceRef.current = new Audio();
          hookVoiceRef.current.src = url;
          hookVoiceRef.current.currentTime = 0;
          analyzerRef.current?.connectPreviewVoice?.(
            hookVoiceRef.current,
            cfg.voiceVolume ?? 1.4,
            cfg.voiceBoost !== false
          );
          rendererRef.current?.setTtsAudioElement?.(hookVoiceRef.current);
          analyzerRef.current.duckGain(duckLin, 0.12);
          hookVoiceRef.current.play().catch(() => {});
          hookVoiceRef.current.addEventListener('ended', () => {
            analyzerRef.current.duckGain(1.0, 0.3);
          }, { once: true });
        };
        if (preloadedUrl) launchUrl(preloadedUrl);
        else generateElevenLabsVoice(cfg).then(launchUrl);
      } else {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate   = cfg.hookTTSRate  ?? 0.9;
        utterance.pitch  = cfg.hookTTSPitch ?? 1.0;
        utterance.volume = Math.max(0.1, Math.min(1, cfg.voiceVolume ?? 1.4));
        if (cfg.hookTTSVoice) {
          const match = window.speechSynthesis.getVoices().find(v => v.name === cfg.hookTTSVoice);
          if (match) utterance.voice = match;
        }
        analyzerRef.current.duckGain(duckLin, 0.15);
        utterance.onend = () => analyzerRef.current.duckGain(1.0, 0.3);
        window.speechSynthesis.speak(utterance);
      }
    };

    if (delaySec > 0.05) {
      ttsDelayTimerRef.current = setTimeout(startSpeaking, delaySec * 1000);
    } else {
      startSpeaking();
    }
  }, [generateElevenLabsVoice, getTtsScriptInfo]);

  // Keep ref in sync so rAF loop can call it without stale closure
  useEffect(() => { triggerHookTTSRef.current = playHookTTS; }, [playHookTTS]);

  // Live-update preview voice volume / clarity boost when sliders change
  useEffect(() => {
    analyzerRef.current?.setVoiceMix?.(config.voiceVolume ?? 1.4, config.voiceBoost !== false);
  }, [config.voiceVolume, config.voiceBoost]);

  const togglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;

    analyzerRef.current.resume();

    if (audio.paused) {
      // Pre-fetch ElevenLabs voice + word timestamps BEFORE starting playback
      // so music, voice, and CapCut subtitles launch on the exact same millisecond!
      const cfg = configRef.current;
      let preloadedUrl = null;
      const scope = cfg.ttsScope || 'hook';
      const needsEl = cfg.hookTTS && cfg.hookTTSProvider === 'elevenlabs' && cfg.elevenLabsKey && cfg.hookTTSVoiceId && (scope !== 'hook' || cfg.showHookIntro);
      if (needsEl) {
        preloadedUrl = await generateElevenLabsVoice(cfg);
      }
      analyzerRef.current.resetFades();
      analyzerRef.current.duckGain(1.0, 0.05);
      rendererRef.current?.resetFade();
      rendererRef.current?.resetHookIntro();
      audio.play().then(() => {
        setIsPlaying(true);
        playHookTTS(preloadedUrl);
      }).catch(console.error);
    } else {
      clearTimeout(ttsDelayTimerRef.current);
      audio.pause();
      window.speechSynthesis.cancel();
      hookVoiceRef.current?.pause();
      rendererRef.current?.setTtsAudioElement?.(null);
      Object.values(brollMediaRef.current).forEach(m => {
        if (m && typeof m.pause === 'function') m.pause();
      });
      analyzerRef.current.duckGain(1.0);
      setIsPlaying(false);
    }
  }, [playHookTTS, generateElevenLabsVoice]);

  // ══════════════════════════════════════════
  // B-ROLL VISUAL INSERTS (Image / Video)
  // ══════════════════════════════════════════
  const mountBrollElement = useCallback((id, file, forcedType = null) => {
    if (brollUrlsRef.current[id]) {
      URL.revokeObjectURL(brollUrlsRef.current[id]);
    }
    const url = URL.createObjectURL(file);
    brollUrlsRef.current[id] = url;
    const isVideo = forcedType
      ? forcedType === 'video'
      : (file.type?.startsWith('video/') || /\.(mp4|webm|mkv|mov|avi|m4v)$/i.test(file.name || ''));

    if (isVideo) {
      const vid = document.createElement('video');
      vid.src = url;
      vid.crossOrigin = 'anonymous';
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      brollMediaRef.current = { ...brollMediaRef.current, [id]: vid };
    } else {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      brollMediaRef.current = { ...brollMediaRef.current, [id]: img };
    }
    rendererRef.current?.setBrollMedia(brollMediaRef.current);
    return isVideo ? 'video' : 'image';
  }, []);

  const handleAddBroll = useCallback((file, opts = {}) => {
    if (!file) return;
    const id = opts.id || `broll-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const type = mountBrollElement(id, file, opts.type || null);
    const cfgNow = configRef.current;
    const curRel = audioRef.current
      ? Math.max(0, Math.round((audioRef.current.currentTime - (cfgNow.exportStart || 0)) * 10) / 10)
      : 3;

    const newInsert = {
      id,
      filePath: opts.filePath || file.path || null,
      name: file.name || 'Insert',
      type,
      startTime: opts.startTime ?? curRel,
      duration: opts.duration ?? 2.5,
      mode: opts.mode || 'card',
      trimStart: opts.trimStart || 0,
    };

    if (!opts.mediaOnly) {
      setConfig(prev => ({
        ...prev,
        brollInserts: [...(prev.brollInserts || []), newInsert],
      }));
      addToast(`Insert B-roll « ${newInsert.name} » ajouté à ${newInsert.startTime}s`, 'success');
    }
  }, [mountBrollElement, addToast]);

  const handleUpdateBroll = useCallback((id, patch) => {
    setConfig(prev => ({
      ...prev,
      brollInserts: (prev.brollInserts || []).map(ins => ins.id === id ? { ...ins, ...patch } : ins),
    }));
  }, []);

  const handleRemoveBroll = useCallback((id) => {
    const el = brollMediaRef.current[id];
    if (el && typeof el.pause === 'function') {
      try { el.pause(); el.src = ''; } catch (_) {}
    }
    if (brollUrlsRef.current[id]) {
      URL.revokeObjectURL(brollUrlsRef.current[id]);
      delete brollUrlsRef.current[id];
    }
    const nextMap = { ...brollMediaRef.current };
    delete nextMap[id];
    brollMediaRef.current = nextMap;
    rendererRef.current?.setBrollMedia(nextMap);
    setConfig(prev => ({
      ...prev,
      brollInserts: (prev.brollInserts || []).filter(ins => ins.id !== id),
    }));
  }, []);

  // ══════════════════════════════════════════
  // COVER ART & WATERMARK (with clear handlers)
  // ══════════════════════════════════════════
  const handleLoadWatermark = useCallback((file, explicitPath = null) => {
    if (watermarkUrlRef.current) URL.revokeObjectURL(watermarkUrlRef.current);
    const url = URL.createObjectURL(file);
    watermarkUrlRef.current = url;
    watermarkPathRef.current = explicitPath || file.path || null;
    setWatermarkName(file.name);
    setConfig(prev => ({ ...prev, watermarkEnabled: true }));
    rendererRef.current?.setWatermark(url);
  }, []);

  const handleClearWatermark = useCallback(() => {
    if (watermarkUrlRef.current) { URL.revokeObjectURL(watermarkUrlRef.current); watermarkUrlRef.current = null; }
    watermarkPathRef.current = null;
    setWatermarkName('');
    setConfig(prev => ({ ...prev, watermarkEnabled: false }));
    rendererRef.current?.setWatermark(null);
  }, []);

  const applyCoverPalette = useCallback(async (src, { apply = true, silent = false } = {}) => {
    const targetSrc = src || coverSrcRef.current;
    if (!targetSrc) {
      if (!silent) addToast('Charge d’abord une pochette pour extraire sa palette !', 'info');
      return;
    }
    const pal = await extractPaletteFromSrc(targetSrc);
    if (!pal) {
      if (!silent) addToast('Impossible d’extraire des couleurs de cette image.', 'error');
      return;
    }
    setCoverSwatches(pal.swatches || []);
    if (apply) {
      setConfig(prev => ({
        ...prev,
        accentColor: pal.accentColor,
        secondaryColor: pal.secondaryColor,
        cardBgColor: pal.cardBgColor,
        cardBorderColor: pal.cardBorderColor,
        fontColor: pal.fontColor,
        _templateId: null,
      }));
      if (!silent) addToast('Palette adaptée aux couleurs de la pochette !', 'success');
    }
  }, [addToast]);

  const handlePickCoverSwatch = useCallback((hex) => {
    const other = coverSwatches.find(s => s !== hex) || null;
    const pal = buildPaletteFromAccent(hex, other);
    setConfig(prev => ({
      ...prev,
      accentColor: pal.accentColor,
      secondaryColor: pal.secondaryColor,
      cardBgColor: pal.cardBgColor,
      cardBorderColor: pal.cardBorderColor,
      fontColor: pal.fontColor,
      _templateId: null,
    }));
  }, [coverSwatches]);

  const handleLoadCover = useCallback((file, explicitPath = null) => {
    if (coverUrlRef.current) URL.revokeObjectURL(coverUrlRef.current);
    const url = URL.createObjectURL(file);
    coverUrlRef.current = url;
    coverSrcRef.current = url;
    coverHttpUrlRef.current = null;
    coverPathRef.current = explicitPath || file.path || null;
    setCoverName(file.name);
    const p = rendererRef.current?.setCoverArt(url);
    applyCoverPalette(url, { apply: Boolean(configRef.current.autoPaletteFromCover), silent: true });
    return p;
  }, [applyCoverPalette]);

  const handleClearCover = useCallback(() => {
    if (coverUrlRef.current) { URL.revokeObjectURL(coverUrlRef.current); coverUrlRef.current = null; }
    coverPathRef.current = null;
    coverHttpUrlRef.current = null;
    coverSrcRef.current = null;
    setCoverName('');
    setCoverSwatches([]);
    rendererRef.current?.setCoverArt(null);
  }, []);

  // ══════════════════════════════════════════
  // GAME IMAGE (card thumbnail)
  // ══════════════════════════════════════════
  const handleLoadGameImage = useCallback((file) => {
    if (gameImgUrlRef.current) URL.revokeObjectURL(gameImgUrlRef.current);
    const url = URL.createObjectURL(file);
    gameImgUrlRef.current = url;
    rendererRef.current?.setGameImage(url);
    setGameImageName(file.name);
  }, []);

  // ══════════════════════════════════════════
  // GAMEPLAY VIDEO (corner window)
  // ══════════════════════════════════════════
  const [gameplayName, setGameplayName] = useState('');
  const [gameplayDuration, setGameplayDuration] = useState(0);
  const gameplayVideoRef = useRef(null);
  const gameplayTrimRef = useRef({ start: 0, end: 0 });
  const [bgDuration, setBgDuration] = useState(0);
  const bgTrimRef = useRef({ start: 0, end: 0 });

  // Keep trim ref in sync with config (accessible in timeupdate closure)
  useEffect(() => {
    gameplayTrimRef.current = {
      start: config.gameplayTrimStart || 0,
      end: config.gameplayTrimEnd || 0,
    };
    // Seek immediately when trim start changes so the preview reflects the new in-point
    if (gameplayVideoRef.current && gameplayVideoRef.current.readyState >= 1) {
      gameplayVideoRef.current.currentTime = config.gameplayTrimStart || 0;
    }
  }, [config.gameplayTrimStart]);

  useEffect(() => {
    gameplayTrimRef.current = {
      start: config.gameplayTrimStart || 0,
      end: config.gameplayTrimEnd || 0,
    };
  }, [config.gameplayTrimEnd]);

  useEffect(() => {
    bgTrimRef.current = {
      start: config.bgTrimStart || 0,
      end: config.bgTrimEnd || 0,
    };
    // Seek immediately when trim start changes so the preview reflects the new in-point
    if (bgVideoRef.current && bgVideoRef.current.readyState >= 1) {
      bgVideoRef.current.currentTime = config.bgTrimStart || 0;
    }
  }, [config.bgTrimStart]);

  useEffect(() => {
    bgTrimRef.current = {
      start: config.bgTrimStart || 0,
      end: config.bgTrimEnd || 0,
    };
  }, [config.bgTrimEnd]);

  const handleLoadGameplay = useCallback((file, explicitPath = null, opts = {}) => {
    if (gameplayUrlRef.current) URL.revokeObjectURL(gameplayUrlRef.current);
    const url = URL.createObjectURL(file);
    gameplayUrlRef.current = url;
    gameplayPathRef.current = explicitPath || file.path || null;
    setGameplayName(file.name);

    if (gameplayVideoRef.current) {
      gameplayVideoRef.current.pause();
      gameplayVideoRef.current.src = '';
    }
    const video = document.createElement('video');
    video.src = url;
    video.crossOrigin = 'anonymous';
    video.loop = false; // manual loop so trim works
    video.muted = true;
    video.playsInline = true;

    video.addEventListener('loadedmetadata', () => {
      const dur = video.duration;
      setGameplayDuration(dur);
      if (!opts.preserveConfig) {
        // auto-set trim end to full duration on first load
        setConfig(prev => ({ ...prev, gameplayTrimEnd: dur }));
        gameplayTrimRef.current = { start: 0, end: dur };
      }
    });

    video.addEventListener('timeupdate', () => {
      const { start, end } = gameplayTrimRef.current;
      if (end > 0 && video.currentTime >= end) {
        video.currentTime = start;
        video.play().catch(() => {});
      }
    });

    video.addEventListener('ended', () => {
      video.currentTime = gameplayTrimRef.current.start;
      video.play().catch(() => {});
    });

    video.play();
    gameplayVideoRef.current = video;
    rendererRef.current?.setGameplayVideo(video);
  }, []);

  const handleClearGameplay = useCallback(() => {
    if (gameplayVideoRef.current) {
      gameplayVideoRef.current.pause();
      gameplayVideoRef.current.src = '';
      gameplayVideoRef.current = null;
    }
    if (gameplayUrlRef.current) { URL.revokeObjectURL(gameplayUrlRef.current); gameplayUrlRef.current = null; }
    gameplayPathRef.current = null;
    setGameplayName('');
    setGameplayDuration(0);
    rendererRef.current?.setGameplayVideo(null);
  }, []);

  // ══════════════════════════════════════════
  // BACKGROUND
  // ══════════════════════════════════════════
  const handleLoadBackground = useCallback((file, explicitPath = null, opts = {}) => {
    if (bgUrlRef.current) URL.revokeObjectURL(bgUrlRef.current);
    const url = URL.createObjectURL(file);
    bgUrlRef.current = url;
    bgPathRef.current = explicitPath || file.path || null;
    setBgName(file.name);
    if (!opts.preserveConfig) {
      setConfig(prev => ({ ...prev, bgMode: 'file' }));
    }

    const mime = file.type || guessMimeFromName(file.name);
    if (mime.startsWith('video')) {
      bgFileRef.current = { url, type: 'video' };
      // Create video element for background
      if (bgVideoRef.current) {
        bgVideoRef.current.pause();
        bgVideoRef.current.src = '';
      }
      const video = document.createElement('video');
      video.src = url;
      video.crossOrigin = 'anonymous';
      video.loop = false; // manual loop so trim works
      video.muted = true;
      video.playsInline = true;

      video.addEventListener('loadedmetadata', () => {
        const dur = video.duration;
        setBgDuration(dur);
        if (!opts.preserveConfig) {
          setConfig(prev => ({ ...prev, bgTrimEnd: dur }));
          bgTrimRef.current = { start: 0, end: dur };
        }
      });

      video.addEventListener('timeupdate', () => {
        const { start, end } = bgTrimRef.current;
        if (end > 0 && video.currentTime >= end) {
          video.currentTime = start;
          video.play().catch(() => {});
        }
      });

      video.addEventListener('ended', () => {
        video.currentTime = bgTrimRef.current.start;
        video.play().catch(() => {});
      });

      video.play();
      bgVideoRef.current = video;
      rendererRef.current?.setBackgroundVideo(video);
    } else {
      bgFileRef.current = { url, type: 'image' };
      setBgDuration(0);
      rendererRef.current?.setBackground(url, 'image');
    }
  }, []);

  const handleClearBackground = useCallback(() => {
    if (bgVideoRef.current) {
      bgVideoRef.current.pause();
      bgVideoRef.current.src = '';
      bgVideoRef.current = null;
    }
    if (bgUrlRef.current) { URL.revokeObjectURL(bgUrlRef.current); bgUrlRef.current = null; }
    bgFileRef.current = { url: null, type: null };
    bgPathRef.current = null;
    setBgName('');
    setBgDuration(0);
    rendererRef.current?.setBackground(null, 'none');
  }, []);

  // ══════════════════════════════════════════
  // EXPORT
  // ══════════════════════════════════════════
  const handleCancelExport = useCallback(() => {
    if (fadeOutTimerRef.current) { clearTimeout(fadeOutTimerRef.current); fadeOutTimerRef.current = null; }
    if (ttsExportElRef.current) { try { ttsExportElRef.current.pause(); } catch (_) {} ttsExportElRef.current = null; }
    isExportingRef.current = false;
    offlineExporterRef.current?.cancelExport();
    exporterRef.current?.cancelExport();
    audioRef.current?.pause();
    analyzerRef.current?.resetFades();
    analyzerRef.current?.duckGain(1.0, 0.05);
    rendererRef.current?.resetFade();
    setExportStats(null);
    setIsPlaying(false);
  }, []);

  // Suggest the best export window from the waveform's energy envelope —
  // keeps the currently selected export duration, just moves start/end.
  const handleFindHighlight = useCallback(() => {
    if (!waveformData || !audioDuration) return;
    const currentDuration = Math.max(1, (config.exportEnd || audioDuration || 30) - (config.exportStart || 0));
    const result = findBestHighlight(waveformData, audioDuration, currentDuration);
    if (result) {
      setConfig(prev => ({ ...prev, exportStart: result.start, exportEnd: result.end }));
      addToast('Meilleur passage détecté !', 'info');
    }
  }, [waveformData, audioDuration, config.exportStart, config.exportEnd, addToast]);

  // ── Clean synchronous thumbnail render & encode (never leaks guides/overlays) ──
  const renderAndEncodeThumbnail = useCallback(async (cfgOverride = null, formatOverride = null) => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (!renderer || !canvas) return null;

    const cfg = cfgOverride || configRef.current;
    const thumb = mergeThumbnailConfig(cfg.thumbnail);
    const fmt = formatOverride || thumb.exportFormat || 'jpg';

    if (thumb.freezeMode === 'timestamp' && audioPathRef.current) {
      const tSec = typeof thumb.timestamp === 'number' ? thumb.timestamp : (cfg.exportStart || 0);
      await sampleThumbnailAtTimestamp(tSec, cfg);
    }

    renderer.renderThumbnailFrame(cfg);
    const encoded = await encodeThumbnailCanvas(canvas, fmt);

    // Restore video frame immediately if we aren't in thumbnail preview mode
    if (!thumbnailModeRef.current) {
      renderer.drawFrame();
    }
    return encoded;
  }, [sampleThumbnailAtTimestamp]);

  const saveCompanionThumbnail = useCallback(async (videoPath, cfg) => {
    if (!videoPath || !window.electronAPI?.writeBlob) return null;
    try {
      const encoded = await renderAndEncodeThumbnail(cfg, 'jpg');
      if (!encoded) return null;
      const thumbPath = videoPath.replace(/\.[^.\\/]+$/, '') + '_minia.jpg';
      const res = await window.electronAPI.writeBlob(thumbPath, encoded.arrayBuffer);
      if (res?.success) {
        console.log(`Companion thumbnail saved (${formatBytesCompact(encoded.bytes)}):`, thumbPath);
        return { path: thumbPath, bytes: encoded.bytes };
      }
    } catch (e) {
      console.warn('[Thumbnail] Auto companion export failed:', e);
    }
    return null;
  }, [renderAndEncodeThumbnail]);

  // opts: { outputPath, silent, skipWarnings, configOverride, onDone }
  const handleExport = useCallback(async (opts = {}) => {
    const renderer = rendererRef.current;
    const audio = audioRef.current;
    const cfg = opts.configOverride || configRef.current;

    if (!renderer) return;
    if (!audio) {
      if (!opts.silent) addToast('Charge d’abord une piste audio (onglet Projet) !', 'info');
      opts.onDone?.({ success: false, error: 'No audio loaded' });
      return;
    }

    if (!opts.silent && !opts.skipWarnings) {
      const warnings = getExportWarnings(cfg, { coverName, audioDuration, defaults: DEFAULT_CONFIG });
      if (warnings.length > 0) {
        setPendingWarnings({ warnings, opts });
        return;
      }
    }

    const timing = getEffectiveExportDuration(cfg, audioDuration);
    const startTime = timing.exportStart;
    const duration = timing.effectiveDuration;
    const fadeInDur = Math.max(0, cfg.exportFadeIn || 0);
    const fadeOutDur = Math.max(0, cfg.exportFadeOut || 0);

    // Ensure renderer & configRef reflect cfg before recording starts
    configRef.current = cfg;
    renderer.setConfig(cfg);

    isExportingRef.current = true;
    setIsExporting(true);
    setExportProgress(0);
    setExportStats(null);
    setExportStartTime(Date.now());

    // ── OFFLINE FRAME-BY-FRAME + HARDWARE GPU PATH (default in Electron) ──
    const useOffline = window.electronAPI?.isElectron && (cfg.exportMode || 'offline') === 'offline';
    if (useOffline) {
      // Silent export: stop any preview playback first
      clearTimeout(ttsDelayTimerRef.current);
      audio.pause();
      window.speechSynthesis.cancel();
      hookVoiceRef.current?.pause();
      setIsPlaying(false);

      let ttsBlobUrl = null;
      let ttsDelaySec = 0;
      let exportTtsSync = null;
      const scope = cfg.ttsScope || 'hook';
      const ttsActive = cfg.hookTTS && cfg.hookTTSProvider === 'elevenlabs' && (scope !== 'hook' || cfg.showHookIntro);
      if (ttsActive) {
        const scriptInfo = getTtsScriptInfo(cfg);
        if (scriptInfo.text) {
          ttsBlobUrl = await generateElevenLabsVoice(cfg);
          ttsDelaySec = scriptInfo.delaySec || 0;
          exportTtsSync = ttsSyncRef.current;
        }
      }

      await offlineExporterRef.current.runExport({
        renderer,
        config: cfg,
        audioFile: audioFileRef.current,
        audioPath: audioPathRef.current,
        audioDuration,
        normGain: normGainRef.current,
        bgVideo: bgVideoRef.current,
        bgPath: bgPathRef.current,
        gameplayVideo: gameplayVideoRef.current,
        gameplayPath: gameplayPathRef.current,
        brollMedia: brollMediaRef.current,
        ttsBlobUrl,
        ttsDelaySec,
        ttsSync: exportTtsSync,
        outputPath: opts.outputPath || null,
      }, {
        onProgress: (p) => setExportProgress(p),
        onPhase: (phase) => setExportPhase(phase),
        onStats: (stats) => setExportStats(stats),
        onComplete: async (result) => {
          isExportingRef.current = false;
          setIsExporting(false);
          setExportPhase('');
          setExportStartTime(null);
          setExportStats(null);
          if (result.success) {
            console.log(`Offline export complete (${result.encoderUsed}):`, result.path);
            let thumbInfo = null;
            if (cfg.thumbnail?.autoExportWithVideo && result.path) {
              thumbInfo = await saveCompanionThumbnail(result.path, cfg);
            }
            if (!opts.silent) {
              const msg = thumbInfo
                ? `Vidéo + miniature JPG (${formatBytesCompact(thumbInfo.bytes)}) exportées !`
                : 'Vidéo exportée avec succès !';
              addToast(msg, 'success', {
                actionLabel: '📂 Ouvrir',
                onAction: () => window.electronAPI?.showInFolder?.(result.path),
              });
            }
          } else if (result.error !== 'Cancelled') {
            if (opts.silent) console.error('Batch offline export error:', result.error);
            else addToast('Erreur export : ' + result.error, 'error');
          }
          opts.onDone?.(result);
        },
      });
      return;
    }

    // ── CLASSIC REAL-TIME MEDIARECORDER PATH (fallback / browser mode) ──
    // Pre-generate ElevenLabs TTS and connect a fresh Audio element to the export stream
    let ttsExportEl = null;
    if (cfg.showHookIntro && cfg.hookTTS && cfg.hookTTSProvider === 'elevenlabs') {
      const url = await generateElevenLabsVoice();
      if (url) {
        ttsExportEl = analyzerRef.current.connectFreshAudioForExport(
          url,
          cfg.voiceVolume ?? 1.4,
          cfg.voiceBoost !== false
        );
        ttsExportElRef.current = ttsExportEl;
      }
    }

    // Get streams
    const videoStream = renderer.getStream();
    const audioStream = analyzerRef.current.getExportStream();

    exporterRef.current.setCleanup(() => {
      if (fadeOutTimerRef.current) { clearTimeout(fadeOutTimerRef.current); fadeOutTimerRef.current = null; }
      if (ttsExportElRef.current) { try { ttsExportElRef.current.pause(); } catch (_) {} ttsExportElRef.current = null; }
      renderer.stopStream();
      renderer.resetFade();
      analyzerRef.current?.resetFades();
      analyzerRef.current?.duckGain(1.0, 0.05);
    });

    // Reset animations/fades and start playback at the chosen start time
    renderer.resetFade();
    renderer.resetHookIntro();
    audio.currentTime = startTime;
    await analyzerRef.current.resume();
    analyzerRef.current.scheduleFades(fadeInDur, fadeOutDur, duration);

    try {
      await audio.play();
    } catch (e) {
      console.warn('[Export] audio.play failed:', e);
    }
    renderer.setPlaying(true);
    setIsPlaying(true);

    if (fadeInDur > 0) {
      renderer.startFadeIn(fadeInDur);
    }

    if (ttsExportEl) {
      analyzerRef.current.duckGain(0.15);
      ttsExportEl.play().catch(e => console.warn('[TTS] export play failed:', e));
      ttsExportEl.addEventListener('ended', () => {
        analyzerRef.current.duckGain(1.0);
      }, { once: true });
    }

    exporterRef.current.startExport(videoStream, audioStream, {
      duration,
      format: cfg.exportFormat || 'mp4',
      quality: cfg.exportQuality || 'high',
      encoder: cfg.exportEncoder || 'auto',
      outputPath: opts.outputPath || null,
      baseName: buildProjectBaseName(cfg),
    }, {
      onProgress: (p) => setExportProgress(p),
      onPhase: (phase) => setExportPhase(phase),
      onComplete: async (result) => {
        if (fadeOutTimerRef.current) { clearTimeout(fadeOutTimerRef.current); fadeOutTimerRef.current = null; }
        isExportingRef.current = false;
        setIsExporting(false);
        setExportPhase('');
        setExportStartTime(null);
        setExportStats(null);
        audio.pause();
        renderer.setPlaying(false);
        renderer.resetFade();
        analyzerRef.current?.resetFades();
        analyzerRef.current?.duckGain(1.0, 0.05);
        setIsPlaying(false);
        if (result.success) {
          console.log('Export complete:', result.path);
          let thumbInfo = null;
          if (cfg.thumbnail?.autoExportWithVideo && result.path) {
            thumbInfo = await saveCompanionThumbnail(result.path, cfg);
          }
          if (!opts.silent) {
            const msg = thumbInfo
              ? `Vidéo + miniature JPG (${formatBytesCompact(thumbInfo.bytes)}) exportées !`
              : 'Vidéo exportée avec succès !';
            addToast(msg, 'success', {
              actionLabel: '📂 Ouvrir',
              onAction: () => window.electronAPI?.showInFolder?.(result.path),
            });
          }
        } else if (result.error !== 'Cancelled') {
          if (opts.silent) console.error('Batch export error:', result.error);
          else addToast('Erreur export : ' + result.error, 'error');
        }
        opts.onDone?.(result);
      },
    });

    // Visual fade-out synced with audio fade-out (only if fadeOutDur > 0)
    if (fadeOutDur > 0 && duration > fadeOutDur) {
      fadeOutTimerRef.current = setTimeout(() => {
        renderer.startFadeOut(fadeOutDur);
      }, Math.max(0, (duration - fadeOutDur) * 1000));
    }
  }, [coverName, audioDuration, generateElevenLabsVoice, saveCompanionThumbnail, addToast]);

  // ══════════════════════════════════════════
  // BATCH EXPORT QUEUE
  // ══════════════════════════════════════════
  // Each queued item snapshots the current full config (without API keys) +
  // the real filesystem path for its audio and local path / IGDB URL for its cover.
  // Background/gameplay/watermark stay whatever is currently loaded.
  const [exportQueue, setExportQueue] = useState([]);
  const [queueRunning, setQueueRunning] = useState(false);
  const [queueProgress, setQueueProgress] = useState(null); // { index, total, name }

  const handleAddToQueue = useCallback(() => {
    if (!audioPathRef.current) {
      addToast("Recharge la piste audio depuis le bouton Piste audio pour l'ajouter à la file.", 'error');
      return;
    }
    const cfg = configRef.current;
    setExportQueue(prev => [...prev, {
      id: `${Date.now()}-${Math.random()}`,
      trackTitle: cfg.trackTitle || 'Sans titre',
      config: stripCredentials(cfg),
      audioPath: audioPathRef.current,
      coverPath: coverPathRef.current,
      coverHttpUrl: coverHttpUrlRef.current,
      coverName,
    }]);
    addToast(`« ${cfg.trackTitle || 'Sans titre'} » ajouté à la file`, 'info');
  }, [coverName, addToast]);

  const handleRemoveFromQueue = useCallback((id) => {
    setExportQueue(prev => prev.filter(item => item.id !== id));
  }, []);

  const handleRunQueue = useCallback(async () => {
    if (exportQueue.length === 0 || queueRunning) return;
    if (!window.electronAPI?.isElectron) return;

    const folder = await window.electronAPI.selectFolder();
    if (!folder) return;

    setQueueRunning(true);
    const queue = [...exportQueue];
    const usedNames = new Map();

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      setQueueProgress({ index: i, total: queue.length, name: item.trackTitle });

      try {
        // Reload the audio from its saved path and wait for metadata to be ready
        const audioRes = await window.electronAPI.readFile(item.audioPath);
        if (!audioRes.success) throw new Error('Audio introuvable : ' + item.audioPath);
        await handleLoadAudio(
          new File([audioRes.data], audioRes.name || 'audio.mp3', { type: guessMimeFromName(audioRes.name) }),
          item.audioPath,
          { preserveConfig: true }
        );

        // Reload the cover (local file OR IGDB URL), or explicitly clear if this item had none
        if (item.coverPath) {
          const coverRes = await window.electronAPI.readFile(item.coverPath);
          if (coverRes.success) {
            await handleLoadCover(
              new File([coverRes.data], coverRes.name || 'cover.png', { type: guessMimeFromName(coverRes.name) }),
              item.coverPath
            );
          } else {
            await rendererRef.current?.setCoverArt(null);
            setCoverName('');
          }
        } else if (item.coverHttpUrl) {
          coverPathRef.current = null;
          coverHttpUrlRef.current = item.coverHttpUrl;
          setCoverName(item.coverName || 'IGDB Cover');
          const fetched = await window.electronAPI.fetchImageDataUrl?.(item.coverHttpUrl);
          const safeSrc = fetched?.success && fetched.dataUrl ? fetched.dataUrl : item.coverHttpUrl;
          coverSrcRef.current = safeSrc;
          await rendererRef.current?.setCoverArt(safeSrc);
        } else {
          coverPathRef.current = null;
          coverHttpUrlRef.current = null;
          setCoverName('');
          await rendererRef.current?.setCoverArt(null);
        }

        // Merge item config while keeping live API credentials intact
        const mergedCfg = mergeLoadedProjectConfig(configRef.current, item.config);
        configRef.current = mergedCfg;
        rendererRef.current?.setConfig(mergedCfg);
        setConfig(mergedCfg);

        // Reload item thumbnail stickers if auto-thumbnail export is enabled
        if (mergedCfg.thumbnail?.autoExportWithVideo) {
          clearThumbStickers();
          const itemStickers = mergedCfg.thumbnail?.stickers || [];
          for (let si = 0; si < itemStickers.length; si++) {
            const st = itemStickers[si];
            if (!st?.filePath) continue;
            const stRes = await window.electronAPI.readFile(st.filePath);
            if (stRes.success) {
              await handleAddThumbSticker(
                new File([stRes.data], stRes.name || st.name || 'sticker.png', { type: guessMimeFromName(stRes.name || st.name) }),
                { ...st, _idx: si, mediaOnly: true }
              );
            }
          }
        }

        // Give Web Audio / canvas one beat to settle before recording
        await new Promise(r => setTimeout(r, 250));

        const baseName = buildProjectBaseName(mergedCfg);
        const count = (usedNames.get(baseName) || 0) + 1;
        usedNames.set(baseName, count);
        const uniqueName = count === 1 ? baseName : `${baseName}_${count}`;
        const ext = mergedCfg.exportFormat === 'webm' ? 'webm' : 'mp4';
        const outputPath = `${folder}\\${uniqueName}.${ext}`;

        await new Promise((resolve) => {
          handleExport({ outputPath, silent: true, configOverride: mergedCfg, onDone: resolve });
        });
      } catch (e) {
        console.error('Échec export batch pour', item.trackTitle, e);
      }
    }

    setQueueRunning(false);
    setQueueProgress(null);
    setExportQueue([]);
  }, [exportQueue, queueRunning, handleLoadAudio, handleLoadCover, handleExport, clearThumbStickers, handleAddThumbSticker]);

  // ══════════════════════════════════════════
  // THUMBNAIL EXPORT (1080×1920, JPG < 2 MB / PNG)
  // ══════════════════════════════════════════
  const handleExportThumbnail = useCallback(async (arg = {}) => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (!renderer || !canvas) return;

    const opts = typeof arg === 'boolean' ? { atHighlight: arg } : (arg || {});
    const cfg = configRef.current;
    const thumb = mergeThumbnailConfig(cfg.thumbnail);
    const fmt = opts.format || thumb.exportFormat || 'jpg';

    let cfgForRender = cfg;
    if (opts.atHighlight && waveformData && audioDuration) {
      const highlight = findBestHighlight(waveformData, audioDuration, 4);
      if (highlight) {
        const hlSec = (highlight.start + highlight.end) / 2;
        cfgForRender = {
          ...cfg,
          thumbnail: { ...thumb, freezeMode: 'timestamp', timestamp: hlSec },
        };
      }
    }

    try {
      const encoded = await renderAndEncodeThumbnail(cfgForRender, fmt);
      if (!encoded) return;

      const defaultName = `${buildProjectBaseName(cfg)}_minia.${encoded.format}`;

      if (window.electronAPI?.saveThumbnail) {
        const saveResult = await window.electronAPI.saveThumbnail({
          arrayBuffer: encoded.arrayBuffer,
          defaultName,
          format: encoded.format,
        });
        if (saveResult?.success) {
          const sizeLabel = formatBytesCompact(encoded.bytes);
          const warnBigPng = encoded.format === 'png' && !encoded.underLimit
            ? ' (> 2 Mo — préfère JPG pour YouTube)'
            : '';
          addToast(
            `Miniature ${encoded.format.toUpperCase()} enregistrée (${sizeLabel})${warnBigPng}`,
            encoded.underLimit ? 'success' : 'info',
            {
              actionLabel: '📂 Ouvrir',
              onAction: () => window.electronAPI?.showInFolder?.(saveResult.path),
            }
          );
        }
      } else {
        // Browser fallback download
        const mime = encoded.format === 'png' ? 'image/png' : 'image/jpeg';
        const blob = new Blob([encoded.arrayBuffer], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = defaultName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        addToast(`Miniature ${encoded.format.toUpperCase()} téléchargée (${formatBytesCompact(encoded.bytes)})`, 'success');
      }
    } catch (e) {
      console.error('[Thumbnail] Export failed:', e);
      addToast('Erreur export miniature : ' + (e.message || e), 'error');
    }
  }, [waveformData, audioDuration, renderAndEncodeThumbnail, addToast]);

  // ══════════════════════════════════════════
  // SAVE / LOAD PROJECT (credentials stripped, media paths saved for 1-click reload)
  // ══════════════════════════════════════════
  const [recentProjects, setRecentProjects] = useState([]);

  const refreshRecentProjects = useCallback(() => {
    if (window.electronAPI?.isElectron) {
      window.electronAPI.getRecentProjects().then(r => setRecentProjects(r || []));
    }
  }, []);

  useEffect(() => {
    refreshRecentProjects();
  }, [refreshRecentProjects]);

  const restoreProjectMedia = useCallback(async (proj) => {
    const mp = proj?.mediaPaths;
    if (!mp || !window.electronAPI?.isElectron) return;

    if (mp.audioPath) {
      const res = await window.electronAPI.readFile(mp.audioPath);
      if (res.success) {
        await handleLoadAudio(
          new File([res.data], res.name || proj.audioName || 'audio.mp3', { type: guessMimeFromName(res.name) }),
          mp.audioPath,
          { preserveConfig: true }
        );
      }
    }
    if (mp.coverPath) {
      const res = await window.electronAPI.readFile(mp.coverPath);
      if (res.success) {
        await handleLoadCover(
          new File([res.data], res.name || proj.coverName || 'cover.png', { type: guessMimeFromName(res.name) }),
          mp.coverPath
        );
      }
    } else if (mp.coverHttpUrl) {
      coverPathRef.current = null;
      coverHttpUrlRef.current = mp.coverHttpUrl;
      setCoverName(proj.coverName || 'IGDB Cover');
      const fetched = await window.electronAPI.fetchImageDataUrl?.(mp.coverHttpUrl);
      const safeSrc = fetched?.success && fetched.dataUrl ? fetched.dataUrl : mp.coverHttpUrl;
      coverSrcRef.current = safeSrc;
      await rendererRef.current?.setCoverArt(safeSrc);
      applyCoverPalette(safeSrc, { apply: false, silent: true });
    }
    if (mp.bgPath) {
      const res = await window.electronAPI.readFile(mp.bgPath);
      if (res.success) {
        handleLoadBackground(
          new File([res.data], res.name || proj.bgName || 'bg', { type: guessMimeFromName(res.name) }),
          mp.bgPath,
          { preserveConfig: true }
        );
      }
    }
    if (mp.gameplayPath) {
      const res = await window.electronAPI.readFile(mp.gameplayPath);
      if (res.success) {
        handleLoadGameplay(
          new File([res.data], res.name || proj.gameplayName || 'gameplay.mp4', { type: guessMimeFromName(res.name) }),
          mp.gameplayPath,
          { preserveConfig: true }
        );
      }
    }
    if (mp.watermarkPath) {
      const res = await window.electronAPI.readFile(mp.watermarkPath);
      if (res.success) {
        handleLoadWatermark(
          new File([res.data], res.name || 'watermark.png', { type: guessMimeFromName(res.name) }),
          mp.watermarkPath
        );
      }
    }
    const savedBrolls = proj?.config?.brollInserts;
    if (Array.isArray(savedBrolls) && savedBrolls.length > 0) {
      for (const ins of savedBrolls) {
        if (!ins?.filePath) continue;
        const res = await window.electronAPI.readFile(ins.filePath);
        if (res.success) {
          handleAddBroll(
            new File([res.data], res.name || ins.name || 'broll', { type: guessMimeFromName(res.name || ins.name) }),
            { ...ins, mediaOnly: true }
          );
        }
      }
    }
    clearThumbStickers();
    const savedStickers = proj?.config?.thumbnail?.stickers;
    if (Array.isArray(savedStickers) && savedStickers.length > 0) {
      for (let si = 0; si < savedStickers.length; si++) {
        const st = savedStickers[si];
        if (!st?.filePath) continue;
        const res = await window.electronAPI.readFile(st.filePath);
        if (res.success) {
          await handleAddThumbSticker(
            new File([res.data], res.name || st.name || 'sticker.png', { type: guessMimeFromName(res.name || st.name) }),
            { ...st, _idx: si, mediaOnly: true }
          );
        }
      }
    }
  }, [handleLoadAudio, handleLoadCover, handleLoadBackground, handleLoadGameplay, handleLoadWatermark, handleAddBroll, clearThumbStickers, handleAddThumbSticker]);

  const handleSaveProject = useCallback(async () => {
    if (!window.electronAPI?.isElectron) return;
    const projectData = {
      version: 7,
      config: stripCredentials(config),
      audioName,
      coverName,
      bgName,
      gameImageName,
      gameplayName,
      mediaPaths: {
        audioPath: audioPathRef.current,
        coverPath: coverPathRef.current,
        coverHttpUrl: coverHttpUrlRef.current,
        bgPath: bgPathRef.current,
        gameplayPath: gameplayPathRef.current,
        watermarkPath: watermarkPathRef.current,
      },
    };
    const result = await window.electronAPI.saveProject(projectData, `${buildProjectBaseName(config)}.json`);
    if (result.success) {
      console.log('Project saved:', result.path);
      refreshRecentProjects();
      addToast('Projet sauvegardé !', 'success');
    }
  }, [config, audioName, coverName, bgName, gameImageName, gameplayName, refreshRecentProjects, addToast]);

  const handleLoadProject = useCallback(async () => {
    if (!window.electronAPI?.isElectron) return;
    const result = await window.electronAPI.loadProject();
    if (result.success && result.data) {
      const proj = result.data;
      if (proj.config) setConfig(prev => mergeLoadedProjectConfig(prev, proj.config));
      await restoreProjectMedia(proj);
      refreshRecentProjects();
    }
  }, [restoreProjectMedia, refreshRecentProjects]);

  const handleLoadFromPath = useCallback(async (path) => {
    if (!window.electronAPI?.isElectron) return;
    const result = await window.electronAPI.loadProjectFromPath(path);
    if (result.success && result.data?.config) {
      setConfig(prev => mergeLoadedProjectConfig(prev, result.data.config));
      await restoreProjectMedia(result.data);
    }
  }, [restoreProjectMedia]);

  // ══════════════════════════════════════════
  // AUTO-SAVE / CRASH RECOVERY
  // ══════════════════════════════════════════
  // On launch: main process tells us whether last session ended without a
  // clean shutdown (crash, force-kill, power loss). If so, offer to restore
  // the config from the last silent autosave.
  const [recoveryData, setRecoveryData] = useState(null);
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    window.electronAPI.checkRecovery().then(res => {
      if (res?.hasRecovery && res.data?.config) setRecoveryData(res.data);
    });
  }, []);

  const handleRestoreRecovery = useCallback(async () => {
    if (recoveryData?.config) setConfig(prev => mergeLoadedProjectConfig(prev, recoveryData.config));
    if (recoveryData) await restoreProjectMedia(recoveryData);
    setRecoveryData(null);
  }, [recoveryData, restoreProjectMedia]);

  const handleDismissRecovery = useCallback(() => {
    setRecoveryData(null);
    window.electronAPI?.clearAutosave?.();
  }, []);

  // Debounced silent autosave — writes a few seconds after the user stops
  // changing anything, so it doesn't hammer disk I/O while dragging sliders.
  const autosaveTimerRef = useRef(null);
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      window.electronAPI.autosaveProject({
        version: 7,
        config: stripCredentials(config),
        audioName, coverName, bgName, gameImageName, gameplayName,
        mediaPaths: {
          audioPath: audioPathRef.current,
          coverPath: coverPathRef.current,
          coverHttpUrl: coverHttpUrlRef.current,
          bgPath: bgPathRef.current,
          gameplayPath: gameplayPathRef.current,
          watermarkPath: watermarkPathRef.current,
        },
        savedAt: Date.now(),
      });
    }, 3000);
    return () => clearTimeout(autosaveTimerRef.current);
  }, [config, audioName, coverName, bgName, gameImageName, gameplayName]);

  // ══════════════════════════════════════════
  // ANECDOTES (Claude API) — fills the after-hook subtitle lines
  // ══════════════════════════════════════════
  const [anecdotesLoading, setAnecdotesLoading] = useState(false);
  const [anecdotesError, setAnecdotesError] = useState('');

  const handleGenerateAnecdotes = useCallback(async () => {
    const key = (config.anthropicApiKey || '').trim();
    if (!key) {
      setAnecdotesError('Clé API Anthropic manquante (Settings).');
      return;
    }
    setAnecdotesLoading(true);
    setAnecdotesError('');
    try {
      const lines = await generateAnecdotes(key, {
        gameName: config.gameName,
        gameStudio: config.gameStudio,
        gameYear: config.gameYear,
        trackTitle: config.trackTitle,
        artist: config.artist,
      });
      if (lines.length > 0) {
        setConfig(prev => ({ ...prev, afterHookEnabled: true, afterHookLines: lines }));
      }
    } catch (e) {
      console.error('Anecdotes generation error:', e);
      setAnecdotesError(describeAnthropicError(e));
    } finally {
      setAnecdotesLoading(false);
    }
  }, [config.anthropicApiKey, config.gameName, config.gameStudio, config.gameYear, config.trackTitle, config.artist]);

  // ══════════════════════════════════════════
  // UPLOAD METADATA (Claude API) — title / description / hashtags
  // ══════════════════════════════════════════
  const [metadataLoading, setMetadataLoading] = useState(false);
  const [metadataError, setMetadataError] = useState('');
  const [metadataResult, setMetadataResult] = useState(null);

  const handleGenerateMetadata = useCallback(async () => {
    const key = (config.anthropicApiKey || '').trim();
    if (!key) {
      setMetadataError('Clé API Anthropic manquante (Settings).');
      return;
    }
    setMetadataLoading(true);
    setMetadataError('');
    try {
      const data = await generateMetadata(key, {
        gameName: config.gameName,
        gameStudio: config.gameStudio,
        gameYear: config.gameYear,
        trackTitle: config.trackTitle,
        artist: config.artist,
      });
      setMetadataResult(data);
    } catch (e) {
      console.error('Metadata generation error:', e);
      setMetadataError(describeAnthropicError(e));
    } finally {
      setMetadataLoading(false);
    }
  }, [config.anthropicApiKey, config.gameName, config.gameStudio, config.gameYear, config.trackTitle, config.artist]);

  const handleSaveMetadata = useCallback(async () => {
    if (!metadataResult || !window.electronAPI?.isElectron) return;
    const result = await window.electronAPI.saveMetadataText(
      formatMetadataText(metadataResult),
      `${buildProjectBaseName(config)}_metadata.txt`
    );
    if (result?.success) {
      console.log('Metadata saved:', result.path);
      addToast('Métadonnées enregistrées (.txt) !', 'success', {
        actionLabel: '📂 Ouvrir',
        onAction: () => window.electronAPI?.showInFolder?.(result.path),
      });
    }
  }, [metadataResult, config, addToast]);

  const handleCopyMetadata = useCallback(() => {
    if (!metadataResult) return;
    navigator.clipboard?.writeText(formatMetadataText(metadataResult)).then(() => {
      addToast('Métadonnées copiées dans le presse-papiers !', 'success');
    }).catch(() => {});
  }, [metadataResult, addToast]);

  const getCurrentAudioTime = useCallback(() => audioRef.current?.currentTime || 0, []);

  // ══════════════════════════════════════════
  // HOOK SUGGESTIONS (Claude API)
  // ══════════════════════════════════════════
  const [hookSuggestions, setHookSuggestions] = useState(null);
  const [hookSuggestLoading, setHookSuggestLoading] = useState(false);
  const [hookSuggestError, setHookSuggestError] = useState('');

  const handleGenerateHooks = useCallback(async () => {
    const key = (config.anthropicApiKey || '').trim();
    if (!key) {
      setHookSuggestError('Clé API Anthropic manquante (Settings).');
      return;
    }
    setHookSuggestLoading(true);
    setHookSuggestError('');
    try {
      const hooks = await generateHooks(key, {
        gameName: config.gameName,
        gameStudio: config.gameStudio,
        gameYear: config.gameYear,
        trackTitle: config.trackTitle,
        artist: config.artist,
      });
      setHookSuggestions(hooks);
    } catch (e) {
      console.error('Hook generation error:', e);
      setHookSuggestError(describeAnthropicError(e));
    } finally {
      setHookSuggestLoading(false);
    }
  }, [config.anthropicApiKey, config.gameName, config.gameStudio, config.gameYear, config.trackTitle, config.artist]);

  const handlePickHook = useCallback((text) => {
    setConfig(prev => ({ ...prev, hookText: text }));
  }, []);

  // ══════════════════════════════════════════
  // GAME SEARCH (IGDB via main process proxy — no CORS)
  // ══════════════════════════════════════════
  const [gameSearchResults, setGameSearchResults] = useState(null);
  const [gameSearchError, setGameSearchError] = useState('');

  const handleSearchGame = useCallback(async (query) => {
    if (!query) return;
    setGameSearchError('');

    const clientId = config.twitchClientId;
    const clientSecret = config.twitchClientSecret;
    if (!clientId || !clientSecret) {
      setGameSearchError('Twitch Client ID et Secret requis (Settings)');
      return;
    }

    try {
      const result = await window.electronAPI.searchGame(query, clientId, clientSecret);
      if (!result.success) {
        setGameSearchError(result.error || 'Recherche IGDB échouée');
        setGameSearchResults([]);
        return;
      }

      const results = (result.data || []).map(g => {
        const devCompany = g.involved_companies?.find(ic => ic.developer);
        const anyCompany = g.involved_companies?.[0];
        const year = g.first_release_date ? new Date(g.first_release_date * 1000).getFullYear().toString() : '';
        const coverUrl = g.cover?.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${g.cover.image_id}.jpg` : null;
        const platforms = (g.platforms || []).map(p => p.abbreviation).filter(Boolean).slice(0, 3).join(', ');

        return {
          name: g.name,
          year,
          platforms,
          studio: devCompany?.company?.name || anyCompany?.company?.name || '',
          coverUrl,
        };
      });

      setGameSearchResults(results);
    } catch (e) {
      setGameSearchError(e.message);
      setGameSearchResults([]);
    }
  }, [config.twitchClientId, config.twitchClientSecret]);

  const handleSelectGame = useCallback((game) => {
    setConfig(prev => ({
      ...prev,
      gameName: game.name || prev.gameName,
      gameYear: game.year || prev.gameYear,
      gameStudio: game.studio || prev.gameStudio,
    }));

    // Auto-load cover art from IGDB via Electron proxy (CORS-safe for palette & export)
    if (game.coverUrl) {
      if (coverUrlRef.current) { URL.revokeObjectURL(coverUrlRef.current); coverUrlRef.current = null; }
      coverPathRef.current = null;
      coverHttpUrlRef.current = game.coverUrl;
      setCoverName('IGDB: ' + game.name);

      if (window.electronAPI?.fetchImageDataUrl) {
        window.electronAPI.fetchImageDataUrl(game.coverUrl).then((res) => {
          const safeSrc = res?.success && res.dataUrl ? res.dataUrl : game.coverUrl;
          coverSrcRef.current = safeSrc;
          rendererRef.current?.setCoverArt(safeSrc);
          applyCoverPalette(safeSrc, { apply: Boolean(configRef.current.autoPaletteFromCover), silent: true });
        });
      } else {
        coverSrcRef.current = game.coverUrl;
        rendererRef.current?.setCoverArt(game.coverUrl);
      }
    }

    setGameSearchResults(null);
    console.log('Game selected:', game.name, game.year, game.studio);
  }, [applyCoverPalette]);


  // ══════════════════════════════════════════
  // KEYBOARD
  // ══════════════════════════════════════════
  useEffect(() => {
    function onKey(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      }
      // R = retour au début de la plage d'export
      if (e.code === 'KeyR' && !e.ctrlKey) {
        e.preventDefault();
        if (audioRef.current) {
          audioRef.current.currentTime = configRef.current.exportStart || 0;
          rendererRef.current?.resetHookIntro();
        }
      }
      // E = toggle direct canvas edit overlay
      if (e.code === 'KeyE' && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setCanvasEditMode(v => !v);
      }
      // L = toggle loop
      if (e.code === 'KeyL' && !e.ctrlKey) {
        e.preventDefault();
        setLoopPreview(v => !v);
      }
      // ← → = seek ±5s (skip when Shift is held so Shift+Arrows nudges selected canvas element)
      if (e.code === 'ArrowLeft' && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        if (audioRef.current) audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 5);
      }
      if (e.code === 'ArrowRight' && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        if (audioRef.current) audioRef.current.currentTime = Math.min(audioRef.current.duration || 0, audioRef.current.currentTime + 5);
      }
      // Ctrl+Z = undo
      if (e.ctrlKey && e.code === 'KeyZ' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      }
      // Ctrl+Y / Ctrl+Shift+Z = redo
      if ((e.ctrlKey && e.code === 'KeyY') || (e.ctrlKey && e.shiftKey && e.code === 'KeyZ')) {
        e.preventDefault();
        handleRedo();
      }
      // Ctrl+S = save project
      if (e.ctrlKey && e.code === 'KeyS') {
        e.preventDefault();
        handleSaveProject();
      }
      // Ctrl+O = load project
      if (e.ctrlKey && e.code === 'KeyO') {
        e.preventDefault();
        handleLoadProject();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, handleSaveProject, handleLoadProject, handleUndo, handleRedo]);

  // ══════════════════════════════════════════
  // RENDER
  // ══════════════════════════════════════════
  // DRAG & DROP
  // ══════════════════════════════════════════
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    files.forEach(file => {
      const type = file.type;
      if (type.startsWith('audio/')) {
        handleLoadAudio(file);
      } else if (type.startsWith('video/')) {
        // Check filename for hints
        const name = file.name.toLowerCase();
        if (name.includes('gameplay') || name.includes('game')) {
          handleLoadGameplay(file);
        } else {
          handleLoadBackground(file);
        }
      } else if (type.startsWith('image/')) {
        // First image = cover, subsequent = background
        if (!coverName) {
          handleLoadCover(file);
        } else {
          handleLoadBackground(file);
        }
      }
    });
  }, [handleLoadAudio, handleLoadCover, handleLoadBackground, handleLoadGameplay, coverName]);

  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragging(false);
  }, []);

  // ══════════════════════════════════════════
  return (
    <div
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      style={{
        display: 'flex', width: '100vw', height: '100vh',
        background: '#040408', overflow: 'hidden',
        position: 'relative',
        border: isDragging ? '3px dashed rgba(167,139,250,0.6)' : '3px solid transparent',
        transition: 'border-color 0.2s',
      }}
    >
      {/* ── Crash recovery banner ── */}
      {recoveryData && (
        <div style={{
          position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)',
          zIndex: 9999, display: 'flex', alignItems: 'center', gap: 12,
          background: '#14141c', border: `1px solid ${config.accentColor}60`,
          borderRadius: 10, padding: '10px 14px',
          boxShadow: '0 8px 24px rgba(0,0,0,0.5)', fontFamily: "'Outfit', sans-serif",
        }}>
          <span style={{ fontSize: 12, color: '#f1f0f5' }}>
            ⚠️ La session précédente s'est arrêtée brutalement — restaurer les réglages ?
          </span>
          <button onClick={handleRestoreRecovery} style={{
            padding: '5px 12px', borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: 'pointer',
            border: `1px solid ${config.accentColor}60`, background: config.accentColor + '20',
            color: config.accentColor, fontFamily: "'Outfit', sans-serif",
          }}>Restaurer</button>
          <button onClick={handleDismissRecovery} style={{
            padding: '5px 12px', borderRadius: 6, fontSize: 11, cursor: 'pointer',
            border: '1px solid rgba(255,255,255,0.15)', background: 'transparent',
            color: 'rgba(241,240,245,0.5)', fontFamily: "'Outfit', sans-serif",
          }}>Ignorer</button>
        </div>
      )}

      {/* ── Canvas Preview Area ── */}
      <div
        ref={canvasContainerRef}
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          paddingRight: 360, // room for 360px studio panel
          position: 'relative',
        }}
      >
        {/* Hidden quick-start audio picker for onboarding button */}
        <input
          ref={quickAudioInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.ogg,.flac,.aac,.m4a,.opus,.wma,.aiff,.aif"
          hidden
          onChange={e => { if (e.target.files[0]) handleLoadAudio(e.target.files[0]); e.target.value = ''; }}
        />

        {/* ── Top floating preview toolbar: Undo/Redo + Edit + Safe Zones ── */}
        <div style={{
          position: 'absolute', top: 14, left: '50%',
          transform: 'translateX(calc(-50% - 180px))',
          zIndex: 60, display: 'flex', gap: 5, alignItems: 'center',
          background: 'rgba(10, 10, 18, 0.72)', backdropFilter: 'blur(10px)',
          padding: '4px 6px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.08)',
        }}>
          <button
            onClick={handleUndo}
            disabled={!canUndo}
            title="Annuler (Ctrl+Z)"
            style={{
              padding: '4px 8px', fontSize: 12, cursor: canUndo ? 'pointer' : 'not-allowed', borderRadius: 6,
              opacity: canUndo ? 1 : 0.3,
              background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
              color: '#f1f0f5',
            }}
          >↩</button>
          <button
            onClick={handleRedo}
            disabled={!canRedo}
            title="Refaire (Ctrl+Y)"
            style={{
              padding: '4px 8px', fontSize: 12, cursor: canRedo ? 'pointer' : 'not-allowed', borderRadius: 6,
              opacity: canRedo ? 1 : 0.3,
              background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
              color: '#f1f0f5',
            }}
          >↪</button>
          <div style={{ width: 1, height: 16, background: 'rgba(255,255,255,0.1)', margin: '0 2px' }} />
          <button
            onClick={() => setThumbnailMode(v => !v)}
            title="Basculer l’aperçu en mode Miniature 9:16 (non destructif)"
            style={{
              padding: '4px 10px', fontSize: 11, cursor: 'pointer', borderRadius: 6,
              fontFamily: "'Space Mono', monospace", fontWeight: thumbnailMode ? 700 : 400,
              background: thumbnailMode ? `${config.accentColor || '#a78bfa'}38` : 'rgba(255,255,255,0.05)',
              border: `1px solid ${thumbnailMode ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.12)'}`,
              color: thumbnailMode ? '#ffffff' : 'rgba(255,255,255,0.55)',
              boxShadow: thumbnailMode ? `0 0 12px ${config.accentColor || '#a78bfa'}45` : 'none',
            }}
          >🖼 Miniature</button>
          <div style={{ width: 1, height: 16, background: 'rgba(255,255,255,0.1)', margin: '0 2px' }} />
          <button
            onClick={() => setCanvasEditMode(v => !v)}
            title="Activer/verrouiller le glisser-déposer direct sur l’aperçu (touche E)"
            style={{
              padding: '4px 10px', fontSize: 11, cursor: 'pointer', borderRadius: 6,
              fontFamily: "'Space Mono', monospace",
              background: canvasEditMode ? `${config.accentColor || '#a78bfa'}30` : 'rgba(255,255,255,0.05)',
              border: `1px solid ${canvasEditMode ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.12)'}`,
              color: canvasEditMode ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.45)',
            }}
          >✋ Éditer</button>
          {[
            { id: 'tiktok', label: '🎵 TikTok' },
            { id: 'shorts', label: '▶ Shorts' },
            { id: 'thumb',  label: '📐 2:3' },
          ].map(({ id, label }) => {
            const active = safeZoneMode === id;
            return (
              <button key={id} onClick={() => setSafeZoneMode(active ? null : id)} title={id === 'thumb' ? 'Guide Safe Zone Miniature 2:3 (grille YouTube Shorts / recherche)' : undefined} style={{
                padding: '4px 10px', fontSize: 11, cursor: 'pointer', borderRadius: 6,
                fontFamily: "'Space Mono', monospace",
                background: active ? `${config.accentColor || '#a78bfa'}30` : 'rgba(255,255,255,0.05)',
                border: `1px solid ${active ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.12)'}`,
                color: active ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.45)',
              }}>{label}</button>
            );
          })}
        </div>

        {/* ── Direct Canvas Manipulation Overlay (preview only, never exported) ── */}
        <CanvasEditorOverlay
          config={config}
          onConfigChange={setConfig}
          canvasDisplaySize={canvasDisplaySize}
          hasGameplay={Boolean(gameplayName)}
          enabled={canvasEditMode}
          isExporting={isExporting}
          thumbnailMode={thumbnailMode}
          thumbStickerSizes={thumbStickerSizes}
        />

        {/* ── Safe Zone overlay (preview only, never exported) ── */}
        {safeZoneMode && canvasDisplaySize.w > 0 && (() => {
          const { w, h } = canvasDisplaySize;
          const s = w / 1080; // scale factor
          const px = n => Math.round(n * s);
          const sp = (size, weight = 400) => ({
            fontSize: px(size), fontWeight: weight,
            fontFamily: 'system-ui, -apple-system, sans-serif',
            lineHeight: 1.2,
          });
          const mono = { fontFamily: "'Space Mono', monospace" };

          if (safeZoneMode === 'tiktok') {
            return (
              <div style={{ position: 'absolute', width: w, height: h, pointerEvents: 'none', zIndex: 55, overflow: 'hidden', borderRadius: 6 }}>
                {/* Bottom gradient */}
                <div style={{ position: 'absolute', bottom: 0, left: 0, width: '100%', height: px(700),
                  background: 'linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.5) 50%, transparent 100%)',
                }} />

                {/* Top bar */}
                <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: px(90),
                  background: 'linear-gradient(to bottom, rgba(0,0,0,0.5), transparent)',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: `0 ${px(32)}px`, boxSizing: 'border-box',
                }}>
                  <span style={{ color: '#fff', ...sp(36) }}>←</span>
                  <div style={{ display: 'flex', gap: px(40), alignItems: 'center' }}>
                    {['Abonnements', 'Pour toi'].map((t, i) => (
                      <span key={t} style={{ color: i === 1 ? '#fff' : 'rgba(255,255,255,0.6)', ...sp(28, i === 1 ? 700 : 400) }}>{t}</span>
                    ))}
                  </div>
                  <span style={{ color: '#fff', ...sp(32) }}>🔍</span>
                </div>
                {/* Tab underline */}
                <div style={{ position: 'absolute', top: px(82), left: '50%', transform: 'translateX(-50%)', width: px(80), height: px(3), background: '#fff', borderRadius: 2 }} />

                {/* Right side buttons */}
                {[
                  { icon: '🧡', label: '142K' },
                  { icon: '💬', label: '1824' },
                  { icon: '🔖', label: 'Enreg.' },
                  { icon: '↗', label: 'Partager' },
                  { icon: '⋯', label: '' },
                ].map(({ icon, label }, i) => (
                  <div key={i} style={{
                    position: 'absolute', right: px(20),
                    bottom: px(300 + (4 - i) * 145),
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(6),
                  }}>
                    {i === 0 && (
                      <div style={{ width: px(64), height: px(64), borderRadius: '50%', background: '#555', border: `${px(3)}px solid #fff`, marginBottom: px(4), overflow: 'hidden' }}>
                        <div style={{ width: '100%', height: '100%', background: 'linear-gradient(135deg,#888,#444)' }} />
                      </div>
                    )}
                    <div style={{ width: px(54), height: px(54), borderRadius: '50%', background: 'rgba(255,255,255,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <span style={{ ...sp(28) }}>{icon}</span>
                    </div>
                    {label && <span style={{ color: '#fff', ...sp(22, 600) }}>{label}</span>}
                  </div>
                ))}

                {/* Bottom info */}
                <div style={{ position: 'absolute', bottom: px(100), left: px(20), right: px(130), display: 'flex', flexDirection: 'column', gap: px(12) }}>
                  <span style={{ color: '#fff', ...sp(32, 700) }}>@twispy_vgm</span>
                  <span style={{ color: 'rgba(255,255,255,0.9)', ...sp(28) }}>🎮 Tu te souviens de cette musique ? 👇</span>
                  <span style={{ color: 'rgba(255,255,255,0.7)', ...sp(26) }}>#vgm #nostalgie #gaming</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(12), marginTop: px(4) }}>
                    <span style={{ ...sp(24) }}>🎵</span>
                    <span style={{ color: '#fff', ...sp(24) }}>Son original – twispy_vgm</span>
                  </div>
                </div>

                {/* Progress bar */}
                <div style={{ position: 'absolute', bottom: px(10), left: 0, width: '100%', height: px(3), background: 'rgba(255,255,255,0.3)' }}>
                  <div style={{ width: '45%', height: '100%', background: '#fff' }} />
                </div>

                {/* Bottom nav bar */}
                <div style={{ position: 'absolute', bottom: 0, left: 0, width: '100%', height: px(90),
                  background: 'rgba(0,0,0,0.9)', display: 'flex', alignItems: 'center', justifyContent: 'space-around',
                  borderTop: '1px solid rgba(255,255,255,0.1)',
                }}>
                  {[{ icon: '🏠', label: 'Accueil' }, { icon: '🔍', label: 'Recherche' }, { icon: null, label: null }, { icon: '📥', label: 'Boîte' }, { icon: '👤', label: 'Profil' }].map(({ icon, label }, i) =>
                    i === 2 ? (
                      <div key={i} style={{ width: px(88), height: px(48), borderRadius: px(12), background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <span style={{ color: '#000', ...sp(30, 700) }}>+</span>
                      </div>
                    ) : (
                      <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(4) }}>
                        <span style={{ ...sp(28) }}>{icon}</span>
                        <span style={{ color: i === 0 ? '#fff' : 'rgba(255,255,255,0.5)', ...sp(18) }}>{label}</span>
                      </div>
                    )
                  )}
                </div>
              </div>
            );
          }

          if (safeZoneMode === 'shorts') {
            return (
              <div style={{ position: 'absolute', width: w, height: h, pointerEvents: 'none', zIndex: 55, overflow: 'hidden', borderRadius: 6 }}>
                {/* Bottom gradient */}
                <div style={{ position: 'absolute', bottom: 0, left: 0, width: '100%', height: px(600),
                  background: 'linear-gradient(to top, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.5) 55%, transparent 100%)',
                }} />

                {/* Top bar */}
                <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: px(100),
                  background: 'linear-gradient(to bottom, rgba(0,0,0,0.6), transparent)',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: `0 ${px(28)}px`, boxSizing: 'border-box',
                }}>
                  <span style={{ color: '#fff', ...sp(38) }}>←</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(12) }}>
                    <span style={{ color: '#fff', ...sp(28, 700) }}>Shorts</span>
                  </div>
                  <span style={{ color: '#fff', ...sp(32) }}>⋯</span>
                </div>

                {/* Right side buttons */}
                {[
                  { icon: '👍', label: '24K' },
                  { icon: '👎', label: '' },
                  { icon: '💬', label: '312' },
                  { icon: '↗', label: 'Partager' },
                  { icon: '⋯', label: '' },
                ].map(({ icon, label }, i) => (
                  <div key={i} style={{
                    position: 'absolute', right: px(16),
                    bottom: px(280 + (4 - i) * 140),
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(6),
                  }}>
                    <div style={{ width: px(56), height: px(56), borderRadius: '50%', background: 'rgba(255,255,255,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <span style={{ ...sp(30) }}>{icon}</span>
                    </div>
                    {label && <span style={{ color: '#fff', ...sp(22, 600) }}>{label}</span>}
                  </div>
                ))}

                {/* Bottom info */}
                <div style={{ position: 'absolute', bottom: px(100), left: px(20), right: px(130), display: 'flex', flexDirection: 'column', gap: px(14) }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(16) }}>
                    <div style={{ width: px(52), height: px(52), borderRadius: '50%', background: 'linear-gradient(135deg,#888,#444)', border: `${px(2)}px solid rgba(255,255,255,0.3)` }} />
                    <span style={{ color: '#fff', ...sp(30, 700) }}>twispy_vgm</span>
                    <div style={{ padding: `${px(8)}px ${px(22)}px`, borderRadius: px(20), border: '1.5px solid #fff' }}>
                      <span style={{ color: '#fff', ...sp(24, 600) }}>S'abonner</span>
                    </div>
                  </div>
                  <span style={{ color: 'rgba(255,255,255,0.9)', ...sp(28) }}>🎮 Tu te souviens de cette musique ?</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(10) }}>
                    <span style={{ ...sp(22) }}>🎵</span>
                    <span style={{ color: 'rgba(255,255,255,0.7)', ...sp(24) }}>Son original</span>
                  </div>
                </div>

                {/* Progress bar (YouTube red) */}
                <div style={{ position: 'absolute', bottom: px(90), left: 0, width: '100%', height: px(3), background: 'rgba(255,255,255,0.2)' }}>
                  <div style={{ width: '35%', height: '100%', background: '#FF0000' }} />
                  <div style={{ position: 'absolute', top: '50%', left: '35%', transform: 'translate(-50%,-50%)', width: px(16), height: px(16), borderRadius: '50%', background: '#FF0000' }} />
                </div>

                {/* Bottom nav */}
                <div style={{ position: 'absolute', bottom: 0, left: 0, width: '100%', height: px(90),
                  background: '#0f0f0f', display: 'flex', alignItems: 'center', justifyContent: 'space-around',
                  borderTop: '1px solid rgba(255,255,255,0.08)',
                }}>
                  {[{ icon: '🏠', label: 'Accueil' }, { icon: '🔍', label: 'Explore' }, { icon: '➕', label: '' }, { icon: '📚', label: 'Abonnem.' }, { icon: '👤', label: 'Vous' }].map(({ icon, label }, i) => (
                    <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(4) }}>
                      <span style={{ ...sp(i === 2 ? 38 : 28) }}>{icon}</span>
                      {label && <span style={{ color: i === 0 ? '#fff' : 'rgba(255,255,255,0.5)', ...sp(18) }}>{label}</span>}
                    </div>
                  ))}
                </div>
              </div>
            );
          }

          if (safeZoneMode === 'thumb') {
            // Central 2:3 crop on 1080×1920 => 1080×1620 (top/bottom crop = 150px each)
            const cropBandH = px(150);
            const hatch = 'repeating-linear-gradient(-45deg, rgba(0,0,0,0.56), rgba(0,0,0,0.56) 6px, rgba(255,255,255,0.06) 6px, rgba(255,255,255,0.06) 12px)';
            const accentCol = config.accentColor || '#a78bfa';
            return (
              <div style={{
                position: 'absolute', width: w, height: h, pointerEvents: 'none', zIndex: 55,
                overflow: 'hidden', borderRadius: 6,
                boxShadow: 'inset 0 0 0 2px rgba(255,255,255,0.32)',
              }}>
                {/* Outer 9:16 label */}
                <div style={{
                  position: 'absolute', top: 6, right: 8, padding: '2px 6px', borderRadius: 4,
                  background: 'rgba(6,6,12,0.82)', border: '1px solid rgba(255,255,255,0.22)',
                  color: 'rgba(255,255,255,0.75)', fontSize: 9, ...mono,
                }}>9:16 (1080×1920)</div>

                {/* Top cropped band outside 2:3 */}
                <div style={{
                  position: 'absolute', top: 0, left: 0, width: '100%', height: cropBandH,
                  background: hatch, borderBottom: `2px dashed ${accentCol}`,
                  display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 4,
                  boxSizing: 'border-box',
                }}>
                  <span style={{
                    fontSize: 8.5, ...mono, color: '#fff',
                    background: 'rgba(6,6,12,0.85)', padding: '1px 6px', borderRadius: 4,
                  }}>▲ Recadré hors grille 2:3</span>
                </div>

                {/* Bottom cropped band outside 2:3 */}
                <div style={{
                  position: 'absolute', bottom: 0, left: 0, width: '100%', height: cropBandH,
                  background: hatch, borderTop: `2px dashed ${accentCol}`,
                  display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 4,
                  boxSizing: 'border-box',
                }}>
                  <span style={{
                    fontSize: 8.5, ...mono, color: '#fff',
                    background: 'rgba(6,6,12,0.85)', padding: '1px 6px', borderRadius: 4,
                  }}>▼ Recadré hors grille 2:3</span>
                </div>

                {/* Central 2:3 Safe Zone frame */}
                <div style={{
                  position: 'absolute', top: cropBandH, left: 0, right: 0, bottom: cropBandH,
                  borderLeft: `2px dashed ${accentCol}aa`,
                  borderRight: `2px dashed ${accentCol}aa`,
                  boxSizing: 'border-box',
                }}>
                  {/* Badge label */}
                  <div style={{
                    position: 'absolute', top: 6, left: 8, padding: '2px 7px', borderRadius: 4,
                    background: 'rgba(6,6,12,0.86)', border: `1px solid ${accentCol}`,
                    color: '#fff', fontSize: 9, fontWeight: 700, ...mono,
                  }}>SAFE ZONE 2:3 (Grille Shorts / Recherche)</div>

                  {/* Subtle upper-third headline guide */}
                  <div style={{
                    position: 'absolute', top: px(360), left: 0, right: 0,
                    borderTop: '1px dotted rgba(255,255,255,0.22)',
                  }} />

                  {/* Subtle YouTube Shorts grid bottom views badge area hint */}
                  <div style={{
                    position: 'absolute', bottom: px(16), left: px(20),
                    padding: `${px(10)}px ${px(18)}px`, borderRadius: px(10),
                    background: 'rgba(0,0,0,0.45)', border: '1px dashed rgba(255,255,255,0.3)',
                    color: 'rgba(255,255,255,0.65)', ...sp(20, 600),
                  }}>▶ 42K vues</div>
                </div>
              </div>
            );
          }
        })()}

        {/* Guided onboarding prompt when no audio is loaded yet */}
        {!audioName && (
          <button
            type="button"
            onClick={() => quickAudioInputRef.current?.click()}
            style={{
              position: 'absolute', bottom: 26, left: '50%',
              transform: 'translateX(calc(-50% - 180px))',
              background: 'rgba(12, 12, 22, 0.88)', border: `1px dashed ${config.accentColor || '#a78bfa'}80`,
              borderRadius: 12, padding: '10px 20px', backdropFilter: 'blur(12px)',
              fontSize: 12.5, fontWeight: 600, color: '#f1f0f5',
              fontFamily: "'Outfit', sans-serif", zIndex: 60, cursor: 'pointer',
              boxShadow: '0 8px 28px rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <span>🎵</span>
            <span>Glisse ton fichier audio ici ou clique pour commencer</span>
          </button>
        )}

        {/* ── Audio Playback Controls + Timeline (preview only, not exported) ── */}
        {audioDuration > 0 && (
          <div style={{
            position: 'absolute', bottom: 16, left: '50%',
            transform: 'translateX(calc(-50% - 180px))',
            width: 'min(440px, 68%)',
            zIndex: 60, userSelect: 'none',
            background: 'rgba(10, 10, 18, 0.78)', backdropFilter: 'blur(12px)',
            border: '1px solid rgba(255,255,255,0.08)', borderRadius: 12, padding: '10px 12px',
          }}>
            {/* ── Timeline ── */}
            <PreviewTimeline
              config={config}
              audioDuration={audioDuration}
              ttsSync={ttsSync}
              accentColor={config.accentColor}
              cursorRef={timelineCursorRef}
              timeRef={timelineTimeRef}
              onSeek={(t) => {
                if (audioRef.current) audioRef.current.currentTime = t;
              }}
              onConfigChange={setConfig}
            />
            {/* Clickable Playback Controls + Time + Quick actions */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  onClick={togglePlay}
                  title="Lecture / Pause (Espace)"
                  style={{
                    width: 28, height: 28, borderRadius: '50%', cursor: 'pointer',
                    background: config.accentColor || '#a78bfa', color: '#0a0a12',
                    fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center',
                    boxShadow: `0 0 12px ${config.accentColor || '#a78bfa'}55`, flexShrink: 0,
                  }}
                >{isPlaying ? '⏸' : '▶'}</button>
                <button
                  onClick={() => {
                    if (audioRef.current) {
                      audioRef.current.currentTime = configRef.current.exportStart || 0;
                      rendererRef.current?.resetHookIntro();
                    }
                  }}
                  title="Retour au début de la plage d’export (touche R)"
                  style={{
                    width: 24, height: 24, borderRadius: 6, cursor: 'pointer',
                    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                    color: 'rgba(241,240,245,0.75)', fontSize: 11,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}
                >⏮</button>
                <span ref={progressTimeRef} style={{
                  fontSize: 10, color: 'rgba(255,255,255,0.55)',
                  fontFamily: "'Space Mono', monospace",
                }}>0:00 / 0:00</span>
              </div>
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                {/* Loop toggle */}
                <button onClick={() => setLoopPreview(v => !v)} title="Boucler la plage d’export (touche L)" style={{
                  padding: '3px 8px', fontSize: 10, cursor: 'pointer', borderRadius: 5,
                  fontFamily: "'Space Mono', monospace",
                  background: loopPreview ? `${config.accentColor || '#a78bfa'}30` : 'rgba(255,255,255,0.06)',
                  border: `1px solid ${loopPreview ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.14)'}`,
                  color: loopPreview ? config.accentColor || '#a78bfa' : 'rgba(255,255,255,0.5)',
                }}>⟳ Boucle</button>
                {/* Quick Thumbnail Export */}
                <button onClick={() => handleExportThumbnail({ atHighlight: false })} title="Exporter la miniature 1080×1920" style={{
                  padding: '3px 7px', fontSize: 10, cursor: 'pointer', borderRadius: 5,
                  fontFamily: "'Space Mono', monospace",
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  color: 'rgba(255,255,255,0.55)',
                }}>🖼 {(config.thumbnail?.exportFormat || 'jpg').toUpperCase()}</button>
                <button onClick={() => handleExportThumbnail({ atHighlight: true })} disabled={!waveformData}
                  title="Exporter la miniature sur le meilleur passage audio détecté" style={{
                  padding: '3px 7px', fontSize: 10, cursor: waveformData ? 'pointer' : 'not-allowed',
                  opacity: waveformData ? 1 : 0.4, borderRadius: 5,
                  fontFamily: "'Space Mono', monospace",
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  color: 'rgba(255,255,255,0.55)',
                }}>🎯 {(config.thumbnail?.exportFormat || 'jpg').toUpperCase()}</button>
              </div>
            </div>

            {/* Track */}
            <div
              ref={progressBarRef}
              onMouseDown={e => {
                e.stopPropagation();
                progressDraggingRef.current = true;

                const seek = (clientX) => {
                  const rect = progressBarRef.current.getBoundingClientRect();
                  const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                  if (audioRef.current && !isNaN(audioRef.current.duration)) {
                    audioRef.current.currentTime = pct * audioRef.current.duration;
                  }
                  if (progressFillRef.current) progressFillRef.current.style.width = (pct * 100) + '%';
                  if (progressThumbRef.current) progressThumbRef.current.style.left = (pct * 100) + '%';
                  if (progressTimeRef.current && audioRef.current) {
                    const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
                    const dur = audioRef.current.duration || 0;
                    progressTimeRef.current.textContent = `${fmt(pct * dur)} / ${fmt(dur)}`;
                  }
                };

                seek(e.clientX);

                const onMove = ev => seek(ev.clientX);
                const onUp = () => {
                  progressDraggingRef.current = false;
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
              }}
              style={{
                position: 'relative', height: 6, borderRadius: 3,
                background: 'rgba(255,255,255,0.1)',
                cursor: 'pointer',
                marginTop: 6,
              }}
            >
              {/* Fill */}
              <div ref={progressFillRef} style={{
                position: 'absolute', left: 0, top: 0, height: '100%',
                borderRadius: 3,
                background: config.accentColor || '#a78bfa',
                width: '0%',
              }} />

              {/* Thumb */}
              <div ref={progressThumbRef} style={{
                position: 'absolute', top: '50%',
                width: 14, height: 14, borderRadius: '50%',
                background: '#fff',
                boxShadow: `0 0 6px ${config.accentColor || '#a78bfa'}`,
                transform: 'translate(-50%, -50%)',
                left: '0%',
                pointerEvents: 'none',
                transition: progressDraggingRef.current ? 'none' : undefined,
              }} />

              {/* Export start marker */}
              <div style={{
                position: 'absolute', top: -3, width: 2, height: 10,
                borderRadius: 1, background: 'rgba(255,255,255,0.6)',
                left: `${(config.exportStart / audioDuration) * 100}%`,
                pointerEvents: 'none',
              }} />
              {/* Export end marker */}
              <div style={{
                position: 'absolute', top: -3, width: 2, height: 10,
                borderRadius: 1, background: 'rgba(255,255,255,0.6)',
                left: `${(config.exportEnd / audioDuration) * 100}%`,
                pointerEvents: 'none',
              }} />

              {/* Export range highlight */}
              <div style={{
                position: 'absolute', top: 0, height: '100%',
                background: 'rgba(255,255,255,0.08)',
                left: `${(config.exportStart / audioDuration) * 100}%`,
                width: `${((config.exportEnd - config.exportStart) / audioDuration) * 100}%`,
                pointerEvents: 'none',
              }} />
            </div>
          </div>
        )}

        {/* Resolution / Mode badge */}
        <div style={{
          position: 'absolute', top: 14, left: 14,
          background: thumbnailMode ? `${config.accentColor || '#a78bfa'}28` : 'rgba(0,0,0,0.5)',
          border: thumbnailMode ? `1px solid ${config.accentColor || '#a78bfa'}80` : '1px solid transparent',
          borderRadius: 6,
          padding: '4px 10px', fontSize: 10,
          color: thumbnailMode ? '#ffffff' : 'rgba(255,255,255,0.38)',
          fontFamily: "'Space Mono', monospace",
          backdropFilter: 'blur(6px)', zIndex: 50,
        }}>
          {thumbnailMode ? '🖼 Miniature 1080×1920' : 'Aperçu 1080×1920'}
        </div>
      </div>

      {/* ── Control Panel (6-tab Studio) ── */}
      <ControlPanel
        config={config}
        onConfigChange={setConfig}
        thumbnailMode={thumbnailMode}
        onSetThumbnailMode={setThumbnailMode}
        safeZoneMode={safeZoneMode}
        onSetSafeZoneMode={setSafeZoneMode}
        thumbSampling={thumbSampling}
        onSampleThumbTimestamp={sampleThumbnailAtTimestamp}
        onPickThumbHighlight={() => {
          if (!waveformData || !audioDuration) return;
          const hl = findBestHighlight(waveformData, audioDuration, 4);
          if (!hl) return;
          const tSec = Math.round(((hl.start + hl.end) / 2) * 10) / 10;
          setConfig(prev => ({
            ...prev,
            thumbnail: { ...mergeThumbnailConfig(prev.thumbnail), freezeMode: 'timestamp', timestamp: tSec },
          }));
          addToast(`Pic audio capturé à ${tSec}s`, 'info');
        }}
        onAddThumbSticker={handleAddThumbSticker}
        onUpdateThumbSticker={handleUpdateThumbSticker}
        onRemoveThumbSticker={handleRemoveThumbSticker}
        onExportThumbnail={handleExportThumbnail}
        onLoadAudio={handleLoadAudio}
        onLoadCover={handleLoadCover}
        onLoadBackground={handleLoadBackground}
        onLoadWatermark={handleLoadWatermark}
        onLoadGameplay={handleLoadGameplay}
        onClearCover={handleClearCover}
        onClearBackground={handleClearBackground}
        onClearGameplay={handleClearGameplay}
        onClearWatermark={handleClearWatermark}
        coverSwatches={coverSwatches}
        onExtractCoverPalette={() => applyCoverPalette(null, { apply: true, silent: false })}
        onPickCoverSwatch={handlePickCoverSwatch}
        onExport={handleExport}
        onCancelExport={handleCancelExport}
        onFindHighlight={handleFindHighlight}
        isExporting={isExporting}
        exportProgress={exportProgress}
        exportPhase={exportPhase}
        exportStartTime={exportStartTime}
        exportStats={exportStats}
        encoderInfo={encoderInfo}
        audioName={audioName}
        coverName={coverName}
        bgName={bgName}
        gameplayName={gameplayName}
        watermarkName={watermarkName}
        gameplayDuration={gameplayDuration}
        bgDuration={bgDuration}
        audioDuration={audioDuration}
        waveformData={waveformData}
        normGain={normGain}
        getCurrentAudioTime={getCurrentAudioTime}
        onSaveProject={handleSaveProject}
        onLoadProject={handleLoadProject}
        recentProjects={recentProjects}
        onLoadFromPath={handleLoadFromPath}
        onOpenApiKeys={() => setShowApiKeys(true)}
        onGenerateElevenLabs={generateElevenLabsVoice}
        hookTTSError={hookTTSError}
        ttsSync={ttsSync}
        onAddBroll={handleAddBroll}
        onUpdateBroll={handleUpdateBroll}
        onRemoveBroll={handleRemoveBroll}
        onGenerateAnecdotes={handleGenerateAnecdotes}
        anecdotesLoading={anecdotesLoading}
        anecdotesError={anecdotesError}
        onGenerateMetadata={handleGenerateMetadata}
        metadataLoading={metadataLoading}
        metadataError={metadataError}
        metadataResult={metadataResult}
        onSaveMetadata={handleSaveMetadata}
        onCopyMetadata={handleCopyMetadata}
        onGenerateHooks={handleGenerateHooks}
        hookSuggestions={hookSuggestions}
        hookSuggestLoading={hookSuggestLoading}
        hookSuggestError={hookSuggestError}
        onPickHook={handlePickHook}
        exportQueue={exportQueue}
        queueRunning={queueRunning}
        queueProgress={queueProgress}
        onAddToQueue={handleAddToQueue}
        onRemoveFromQueue={handleRemoveFromQueue}
        onRunQueue={handleRunQueue}
        onSearchGame={handleSearchGame}
        gameSearchResults={gameSearchResults}
        gameSearchError={gameSearchError}
        onSelectGame={handleSelectGame}
      />

      {/* ── Non-blocking Toasts & Modals ── */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} accentColor={config.accentColor} />
      <ExportWarningsModal
        warnings={pendingWarnings?.warnings}
        accentColor={config.accentColor}
        onCancel={() => setPendingWarnings(null)}
        onProceed={() => {
          const opts = pendingWarnings?.opts || {};
          setPendingWarnings(null);
          handleExport({ ...opts, skipWarnings: true });
        }}
      />
      <ApiKeysModal
        open={showApiKeys}
        onClose={() => setShowApiKeys(false)}
        config={config}
        onConfigChange={setConfig}
      />
    </div>
  );
}
