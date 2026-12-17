import React, { useRef, useState, useEffect, useCallback } from 'react';
import { STYLE_TEMPLATES, THEME_CATEGORIES } from '../styleTemplates';
import { randomHook } from '../hookLibrary';
import { getEffectiveExportDuration } from '../engine/timelineUtils';
import { mergeThumbnailConfig } from '../engine/thumbnailUtils';

// ══════════════════════════════════════════
// SHARED STYLES
// ══════════════════════════════════════════

const PANEL_WIDTH = 360;

const panelStyle = {
  position: 'fixed', top: 0, right: 0, width: PANEL_WIDTH, height: '100vh',
  background: 'rgba(10, 10, 18, 0.96)', borderLeft: '1px solid rgba(255,255,255,0.07)',
  backdropFilter: 'blur(30px)', WebkitBackdropFilter: 'blur(30px)',
  display: 'flex', flexDirection: 'column', zIndex: 100,
  fontFamily: "'Outfit', sans-serif", color: '#f1f0f5',
};

const labelStyle = { fontSize: 11, color: 'rgba(241,240,245,0.52)', marginBottom: 4, fontWeight: 500 };

const inputStyle = {
  width: '100%', padding: '8px 11px', borderRadius: 8,
  border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.04)',
  color: '#f1f0f5', fontSize: 12.5, outline: 'none', fontFamily: "'Outfit', sans-serif",
};

const textareaStyle = {
  ...inputStyle, resize: 'vertical', minHeight: 36, lineHeight: 1.4,
};

const cardBlock = {
  padding: 12, borderRadius: 10,
  background: 'rgba(255,255,255,0.025)',
  border: '1px solid rgba(255,255,255,0.06)',
  display: 'flex', flexDirection: 'column', gap: 9,
  flexShrink: 0,
};

const blockTitle = (accent) => ({
  fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em',
  color: accent || 'rgba(241,240,245,0.6)',
  borderLeft: `2.5px solid ${accent || 'rgba(241,240,245,0.35)'}`,
  paddingLeft: 8, marginBottom: 2,
});

const colorInputStyle = {
  width: 36, height: 34, borderRadius: 7,
  border: '1px solid rgba(255,255,255,0.12)', cursor: 'pointer',
  background: 'none', padding: 0,
};

const iconBtnStyle = (active, accent) => ({
  background: active ? `${accent}22` : 'rgba(255,255,255,0.04)',
  border: active ? `1px solid ${accent}70` : '1px solid rgba(255,255,255,0.08)',
  borderRadius: 7, width: 30, height: 30, cursor: 'pointer',
  fontSize: 13, color: active ? accent : 'rgba(241,240,245,0.65)',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  transition: 'all 0.15s', position: 'relative', flexShrink: 0,
});

// ══════════════════════════════════════════
// DATA & HELPERS
// ══════════════════════════════════════════

const TABS = [
  { id: 'projet',    icon: '📁', label: 'Projet'  },
  { id: 'style',     icon: '🎨', label: 'Style'   },
  { id: 'visuels',   icon: '⚡', label: 'Visuels' },
  { id: 'hook',      icon: '💬', label: 'Textes'  },
  { id: 'thumbnail', icon: '🖼', label: 'Miniat.' },
  { id: 'export',    icon: '⬇',  label: 'Export'  },
];

const STYLE_PRESETS = [
  { name: 'Lavande',  accent: '#c4b5fd', card: '#4c1d95', border: '#c4b5fd', fontColor: '#ffffff', colorFilter: 'pastel',  colorFilterIntensity: 0.10, vignetteIntensity: 0.30 },
  { name: 'Pêche',    accent: '#fda4af', card: '#881337', border: '#fda4af', fontColor: '#ffffff', colorFilter: 'warm',    colorFilterIntensity: 0.08, vignetteIntensity: 0.30 },
  { name: 'Menthe',   accent: '#86efac', card: '#14532d', border: '#86efac', fontColor: '#ffffff', colorFilter: 'pastel',  colorFilterIntensity: 0.08, vignetteIntensity: 0.25 },
  { name: 'Ciel',     accent: '#bae6fd', card: '#0c4a6e', border: '#bae6fd', fontColor: '#ffffff', colorFilter: 'cold',    colorFilterIntensity: 0.08, vignetteIntensity: 0.25 },
  { name: 'Lilas',    accent: '#e9d5ff', card: '#581c87', border: '#d8b4fe', fontColor: '#ffffff', colorFilter: 'pastel',  colorFilterIntensity: 0.12, vignetteIntensity: 0.35 },
  { name: 'Saumon',   accent: '#fca5a5', card: '#7f1d1d', border: '#fca5a5', fontColor: '#ffffff', colorFilter: 'warm',    colorFilterIntensity: 0.10, vignetteIntensity: 0.30 },
  { name: 'Rétro',    accent: '#fbbf24', card: '#451a03', border: '#d97706', fontColor: '#fef3c7', colorFilter: 'vintage', colorFilterIntensity: 0.25, vignetteIntensity: 0.55 },
  { name: 'Néon',     accent: '#f0abfc', card: '#4a044e', border: '#e879f9', fontColor: '#ffffff', colorFilter: 'neon',    colorFilterIntensity: 0.12, vignetteIntensity: 0.50 },
  { name: 'Minuit',   accent: '#818cf8', card: '#1e1b4b', border: '#818cf8', fontColor: '#e0e7ff', colorFilter: 'cold',    colorFilterIntensity: 0.15, vignetteIntensity: 0.55 },
  { name: 'Forêt',    accent: '#4ade80', card: '#14532d', border: '#4ade80', fontColor: '#f0fdf4', colorFilter: 'cold',    colorFilterIntensity: 0.06, vignetteIntensity: 0.40 },
];

const SHORTCUTS = [
  ['Espace',     'Lecture / Pause'],
  ['E',          'Activer / verrouiller l’édition canvas'],
  ['Shift+←↑→↓', 'Micro-déplacer l’élément sélectionné'],
  ['Alt + Drag', 'Déplacer sans aimantation'],
  ['2× Clic',    'Réinitialiser un élément sur le canvas'],
  ['R',          'Retour au début de la plage d’export'],
  ['L',          'Activer / désactiver la boucle'],
  ['← / →',      'Reculer / avancer de 5 s'],
  ['Ctrl+Z / Y', 'Annuler / Refaire'],
  ['Ctrl+S / O', 'Sauvegarder / Ouvrir un projet'],
];

const FONTS = [
  { v: "'Outfit', sans-serif",       l: 'Outfit (Défaut)' },
  { v: "'Space Mono', monospace",    l: 'Space Mono' },
  { v: 'Arial, sans-serif',          l: 'Arial' },
  { v: "'Georgia', serif",           l: 'Georgia' },
  { v: 'Impact, sans-serif',         l: 'Impact' },
  { v: "'Courier New', monospace",   l: 'Courier New' },
  { v: "'Trebuchet MS', sans-serif", l: 'Trebuchet MS' },
  { v: "'Verdana', sans-serif",      l: 'Verdana' },
  { v: "'Comic Sans MS', cursive",   l: 'Comic Sans MS' },
];

function toHex6(hex, fallback = '#a78bfa') {
  if (typeof hex !== 'string') return fallback;
  const h = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(h)) return h;
  if (/^#[0-9a-fA-F]{3}$/.test(h)) return `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
  return fallback;
}

const fmtSec = (s) => {
  const n = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

// ══════════════════════════════════════════
// REUSABLE SUB-COMPONENTS
// ══════════════════════════════════════════

function Toggle({ label: lbl, value, onChange, accentColor, hint }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '2px 0' }}>
      <div>
        <div style={{ fontSize: 12.5, color: 'rgba(241,240,245,0.82)' }}>{lbl}</div>
        {hint && <div style={{ fontSize: 10, color: 'rgba(241,240,245,0.35)', marginTop: 1 }}>{hint}</div>}
      </div>
      <button
        type="button"
        onClick={() => onChange(!value)}
        aria-pressed={Boolean(value)}
        style={{
          width: 38, height: 20, borderRadius: 10, cursor: 'pointer', position: 'relative', flexShrink: 0,
          background: value ? (accentColor || '#a78bfa') : 'rgba(255,255,255,0.1)',
          transition: 'background 0.2s', border: 'none', padding: 0,
        }}
      >
        <div style={{
          position: 'absolute', top: 2, left: value ? 20 : 2,
          width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'left 0.2s',
        }} />
      </button>
    </div>
  );
}

function Slider({ lbl, value, min, max, step, onChange, suffix, accentColor }) {
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'rgba(241,240,245,0.55)', marginBottom: 3 }}>
        <span>{lbl}</span>
        {suffix !== undefined && (
          <span style={{ fontFamily: "'Space Mono', monospace", fontSize: 10, color: 'rgba(241,240,245,0.45)' }}>
            {value}{suffix}
          </span>
        )}
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value} onChange={onChange}
        style={{ width: '100%', accentColor: accentColor || '#a78bfa', cursor: 'pointer' }}
      />
    </div>
  );
}

function SubAccordion({ title, defaultOpen = false, accentColor, badge, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{
      borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)',
      background: 'rgba(255,255,255,0.02)', overflow: 'hidden',
      flexShrink: 0,
    }}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        style={{
          width: '100%', padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          background: open ? 'rgba(255,255,255,0.03)' : 'transparent', cursor: 'pointer',
          color: open ? (accentColor || '#f1f0f5') : 'rgba(241,240,245,0.7)',
          fontSize: 12, fontWeight: 600, textAlign: 'left',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {title}
          {badge && (
            <span style={{
              fontSize: 9, fontFamily: "'Space Mono', monospace", padding: '1px 5px', borderRadius: 4,
              background: `${accentColor || '#a78bfa'}20`, color: accentColor || '#a78bfa',
            }}>{badge}</span>
          )}
        </span>
        <span style={{ fontSize: 10, opacity: 0.5, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▼</span>
      </button>
      {open && (
        <div style={{ padding: '10px 12px 12px', display: 'flex', flexDirection: 'column', gap: 9, borderTop: '1px solid rgba(255,255,255,0.05)' }}>
          {children}
        </div>
      )}
    </div>
  );
}

function MediaSlot({ icon, title, subtitle, valueName, onPick, onClear, accentColor, required }) {
  const loaded = Boolean(valueName);
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 9,
      background: loaded ? `${accentColor}12` : 'rgba(255,255,255,0.025)',
      border: loaded ? `1px solid ${accentColor}50` : `1px dashed ${required ? 'rgba(251,191,36,0.45)' : 'rgba(255,255,255,0.14)'}`,
      transition: 'all 0.15s',
    }}>
      <button
        type="button"
        onClick={onPick}
        style={{
          flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 9,
          textAlign: 'left', cursor: 'pointer', padding: 0,
        }}
      >
        <span style={{
          width: 30, height: 30, borderRadius: 7, flexShrink: 0,
          background: loaded ? `${accentColor}28` : 'rgba(255,255,255,0.05)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15,
        }}>{icon}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#f1f0f5' }}>{title}</span>
            {loaded ? (
              <span style={{ fontSize: 9, color: '#4ade80', fontFamily: "'Space Mono', monospace" }}>✓</span>
            ) : required ? (
              <span style={{ fontSize: 9, color: '#fbbf24', fontFamily: "'Space Mono', monospace" }}>REQUIS</span>
            ) : null}
          </div>
          <div style={{
            fontSize: 10, color: loaded ? 'rgba(241,240,245,0.62)' : 'rgba(241,240,245,0.35)',
            fontFamily: loaded ? "'Space Mono', monospace" : "'Outfit', sans-serif",
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1,
          }}>
            {loaded ? valueName : subtitle}
          </div>
        </div>
      </button>
      {loaded && onClear && (
        <button
          type="button"
          onClick={onClear}
          title={`Retirer ${title.toLowerCase()}`}
          style={{
            width: 24, height: 24, borderRadius: 6, flexShrink: 0,
            background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.3)',
            color: '#f87171', fontSize: 12, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >×</button>
      )}
    </div>
  );
}

function WaveformScrubber({ waveformData, duration, start, end, onChange, accentColor }) {
  const canvasRef = useRef(null);
  const draggingRef = useRef(null);
  const toRatio = (t) => duration > 0 ? t / duration : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    ctx.beginPath();
    ctx.roundRect(0, 0, W, H, 6);
    ctx.fill();

    const startX = toRatio(start) * W;
    const endX = toRatio(end) * W;

    if (waveformData && waveformData.length > 0) {
      const barW = W / waveformData.length;
      waveformData.forEach((v, i) => {
        const x = i * barW;
        const inRange = x >= startX && x <= endX;
        const barH = Math.max(2, v * (H - 8));
        ctx.fillStyle = inRange ? accentColor + 'cc' : 'rgba(255,255,255,0.12)';
        ctx.fillRect(x + 0.5, (H - barH) / 2, Math.max(1, barW - 1), barH);
      });
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(0, H / 2 - 1, W, 2);
      ctx.fillStyle = accentColor + '55';
      ctx.fillRect(startX, H / 2 - 1, Math.max(0, endX - startX), 2);
    }

    ctx.fillStyle = accentColor + '22';
    ctx.fillRect(startX, 0, Math.max(0, endX - startX), H);

    [[startX, '◀'], [endX, '▶']].forEach(([x, arrow]) => {
      ctx.fillStyle = accentColor;
      ctx.fillRect(x - 1, 0, 2, H);
      ctx.beginPath();
      ctx.arc(x, H / 2, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 8px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(arrow, x, H / 2);
    });
  }, [waveformData, duration, start, end, accentColor]);

  const getT = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return Math.round(ratio * duration);
  };

  const handleMouseDown = (e) => {
    const t = getT(e);
    draggingRef.current = Math.abs(t - start) <= Math.abs(t - end) ? 'start' : 'end';
  };
  const handleMouseMove = (e) => {
    if (!draggingRef.current) return;
    const t = getT(e);
    if (draggingRef.current === 'start') onChange({ start: Math.min(t, end - 1), end });
    else onChange({ start, end: Math.max(t, start + 1) });
  };
  const handleMouseUp = () => { draggingRef.current = null; };

  return (
    <canvas
      ref={canvasRef}
      width={308} height={54}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      style={{ width: '100%', height: 54, cursor: 'ew-resize', borderRadius: 6, display: 'block' }}
    />
  );
}

function useTTSVoices() {
  const [voices, setVoices] = useState([]);
  useEffect(() => {
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load);
  }, []);
  return voices;
}

// ══════════════════════════════════════════
// CONTROL PANEL (5-TAB STUDIO + STICKY EXPORT DOCK)
// ══════════════════════════════════════════

export default function ControlPanel({
  config, onConfigChange,
  thumbnailMode, onSetThumbnailMode, safeZoneMode, onSetSafeZoneMode,
  thumbSampling, onSampleThumbTimestamp, onPickThumbHighlight,
  onAddThumbSticker, onUpdateThumbSticker, onRemoveThumbSticker, onExportThumbnail,
  onLoadAudio, onLoadCover, onLoadBackground, onLoadGameplay, onLoadWatermark,
  onClearCover, onClearBackground, onClearGameplay, onClearWatermark,
  coverSwatches, onExtractCoverPalette, onPickCoverSwatch,
  onExport, onCancelExport, onFindHighlight,
  isExporting, exportProgress, exportPhase, exportStartTime, exportStats, encoderInfo,
  audioName, coverName, bgName, gameplayName, watermarkName,
  gameplayDuration, bgDuration, audioDuration, waveformData, normGain,
  getCurrentAudioTime,
  onSaveProject, onLoadProject, recentProjects, onLoadFromPath,
  onOpenApiKeys,
  onGenerateElevenLabs, hookTTSError, ttsSync,
  onAddBroll, onUpdateBroll, onRemoveBroll,
  onGenerateAnecdotes, anecdotesLoading, anecdotesError,
  onGenerateMetadata, metadataLoading, metadataError, metadataResult, onSaveMetadata, onCopyMetadata,
  onGenerateHooks, hookSuggestions, hookSuggestLoading, hookSuggestError, onPickHook,
  exportQueue, queueRunning, queueProgress, onAddToQueue, onRemoveFromQueue, onRunQueue,
  onSearchGame, gameSearchResults, gameSearchError, onSelectGame,
}) {
  const audioInputRef = useRef(null);
  const coverInputRef = useRef(null);
  const bgInputRef = useRef(null);
  const gameplayInputRef = useRef(null);
  const watermarkInputRef = useRef(null);
  const brollInputRef = useRef(null);
  const thumbStickerInputRef = useRef(null);
  const fxTimeInputRef = useRef(null);
  const fxDurInputRef = useRef(null);

  const ttsVoices = useTTSVoices();
  const [activeTab, setActiveTab] = useState('projet');
  const [styleSubTab, setStyleSubTab] = useState('themes'); // 'themes' | 'card' | 'colors' | 'disc'
  const [themeCategory, setThemeCategory] = useState('all');
  const [themeSearch, setThemeSearch] = useState('');
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  const [elVoices, setElVoices] = useState([]);
  const [elVoicesLoading, setElVoicesLoading] = useState(false);
  const [elVoicesError, setElVoicesError] = useState('');
  const [elPreviewLoading, setElPreviewLoading] = useState(false);
  const [exportElapsed, setExportElapsed] = useState(0);

  const accent = config.accentColor || '#a78bfa';
  const set = (key, val) => onConfigChange(prev => ({ ...prev, [key]: val }));
  const thumb = mergeThumbnailConfig(config.thumbnail);
  const setThumb = (key, val) => onConfigChange(prev => ({
    ...prev,
    thumbnail: { ...mergeThumbnailConfig(prev.thumbnail), [key]: val },
  }));

  useEffect(() => {
    if (!isExporting || !exportStartTime) { setExportElapsed(0); return; }
    const tick = () => setExportElapsed(Math.floor((Date.now() - exportStartTime) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isExporting, exportStartTime]);

  const fetchElVoices = useCallback(async (key) => {
    key = (key || '').trim();
    if (!key) return;
    setElVoicesLoading(true);
    setElVoicesError('');
    try {
      const res = await fetch('https://api.elevenlabs.io/v1/voices', {
        headers: { 'xi-api-key': key },
      });
      if (!res.ok) {
        let detail = '';
        try { detail = (await res.json())?.detail?.message || ''; } catch (_) {}
        const reason = detail || (
          res.status === 401 ? 'clé API invalide'
          : res.status === 403 ? 'clé désactivée / accès refusé'
          : res.status === 429 ? 'quota dépassé'
          : 'erreur serveur'
        );
        throw new Error(`Erreur ${res.status} — ${reason}`);
      }
      const data = await res.json();
      setElVoices(data.voices || []);
    } catch (e) {
      setElVoicesError(e.message);
    } finally {
      setElVoicesLoading(false);
    }
  }, []);

  const hasAnyKey = Boolean(
    (config.twitchClientId && config.twitchClientSecret) ||
    config.elevenLabsKey ||
    config.anthropicApiKey
  );

  const exportTiming = getEffectiveExportDuration(config, audioDuration, ttsSync);
  const exportDurSec = Math.max(1, Math.round(exportTiming.effectiveDuration));
  const voiceSyncActive = Boolean(exportTiming.sub?.voiceSynced);

  return (
    <div style={panelStyle}>
      {/* ── Hidden file inputs (mounted once across all tabs) ── */}
      <input ref={audioInputRef} type="file" accept="audio/*,.mp3,.wav,.ogg,.flac,.aac,.m4a,.opus,.wma,.aiff,.aif" hidden
        onChange={e => { if (e.target.files[0]) onLoadAudio(e.target.files[0]); e.target.value = ''; }} />
      <input ref={coverInputRef} type="file" accept="image/*" hidden
        onChange={e => { if (e.target.files[0]) onLoadCover(e.target.files[0]); e.target.value = ''; }} />
      <input ref={bgInputRef} type="file" accept="image/*,video/*,.mp4,.webm,.mkv,.mov,.avi,.wmv,.flv,.m4v,.jpg,.jpeg,.png,.webp,.gif" hidden
        onChange={e => { if (e.target.files[0]) onLoadBackground(e.target.files[0]); e.target.value = ''; }} />
      <input ref={gameplayInputRef} type="file" accept="video/*,.mp4,.webm,.mkv,.mov,.avi,.wmv,.flv,.m4v" hidden
        onChange={e => { if (e.target.files[0]) onLoadGameplay(e.target.files[0]); e.target.value = ''; }} />
      <input ref={watermarkInputRef} type="file" accept="image/png,image/webp,image/svg+xml" hidden
        onChange={e => { if (e.target.files[0]) onLoadWatermark(e.target.files[0]); e.target.value = ''; }} />
      <input ref={brollInputRef} type="file" accept="image/*,video/*,.mp4,.webm,.mkv,.mov,.avi,.m4v,.jpg,.jpeg,.png,.webp,.gif" hidden
        onChange={e => { if (e.target.files[0]) onAddBroll?.(e.target.files[0]); e.target.value = ''; }} />
      <input ref={thumbStickerInputRef} type="file" accept="image/png,image/webp,image/svg+xml" hidden
        onChange={e => { if (e.target.files[0]) onAddThumbSticker?.(e.target.files[0]); e.target.value = ''; }} />

      {/* ══════════════════════════════════════ */}
      {/* COMPACT HEADER */}
      {/* ══════════════════════════════════════ */}
      <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid rgba(255,255,255,0.06)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 800, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>🎵 VGM Vinyl</span>
              <span style={{
                fontSize: 9, fontFamily: "'Space Mono', monospace", fontWeight: 700,
                padding: '1px 5px', borderRadius: 4, background: `${accent}22`, color: accent,
              }}>v2.1</span>
            </div>
          </div>

          {/* Quick header toolbar */}
          <div style={{ display: 'flex', gap: 5 }}>
            <button title="Sauvegarder le projet (Ctrl+S)" onClick={onSaveProject} style={iconBtnStyle(false, accent)}>💾</button>
            <button title="Ouvrir un projet (Ctrl+O)" onClick={onLoadProject} style={iconBtnStyle(false, accent)}>📂</button>
            {recentProjects?.length > 0 && (
              <button title="Projets récents" onClick={() => { setShowRecent(v => !v); setShowShortcuts(false); }} style={iconBtnStyle(showRecent, accent)}>🕐</button>
            )}
            <button title="Clés API (IGDB, ElevenLabs, Claude)" onClick={onOpenApiKeys} style={iconBtnStyle(false, accent)}>
              ⚙
              {hasAnyKey && (
                <span style={{
                  position: 'absolute', top: 3, right: 3, width: 6, height: 6,
                  borderRadius: '50%', background: '#4ade80',
                }} />
              )}
            </button>
            <button title="Raccourcis clavier" onClick={() => { setShowShortcuts(v => !v); setShowRecent(false); }} style={iconBtnStyle(showShortcuts, accent)}>?</button>
          </div>
        </div>

        {/* Shortcuts popover */}
        {showShortcuts && (
          <div style={{
            marginTop: 8, borderRadius: 8, padding: '8px 10px',
            background: 'rgba(255,255,255,0.035)', border: '1px solid rgba(255,255,255,0.08)',
          }}>
            {SHORTCUTS.map(([key, desc]) => (
              <div key={key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2.5px 0', gap: 8 }}>
                <span style={{ fontFamily: "'Space Mono', monospace", fontSize: 9, color: accent, background: `${accent}18`, border: `1px solid ${accent}35`, borderRadius: 4, padding: '1px 5px', whiteSpace: 'nowrap' }}>{key}</span>
                <span style={{ fontSize: 10.5, color: 'rgba(241,240,245,0.6)', textAlign: 'right' }}>{desc}</span>
              </div>
            ))}
          </div>
        )}

        {/* Recent projects popover */}
        {showRecent && recentProjects?.length > 0 && (
          <div style={{ marginTop: 8, borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)', overflow: 'hidden' }}>
            {recentProjects.slice(0, 6).map((p, i) => (
              <div key={i} onClick={() => { onLoadFromPath(p.path); setShowRecent(false); }} style={{
                padding: '7px 10px', cursor: 'pointer', fontSize: 11.5,
                color: 'rgba(241,240,245,0.8)', borderBottom: '1px solid rgba(255,255,255,0.04)',
                background: 'rgba(255,255,255,0.025)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
              }}>
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title || 'Sans titre'}</span>
                <span style={{ fontSize: 9, color: 'rgba(241,240,245,0.35)', fontFamily: "'Space Mono', monospace", flexShrink: 0 }}>
                  {new Date(p.date).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ══════════════════════════════════════ */}
      {/* 6-TAB BAR (clear icon + label, 1 tab active at a time) */}
      {/* ══════════════════════════════════════ */}
      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 3,
        padding: '8px 8px', borderBottom: '1px solid rgba(255,255,255,0.07)',
        background: 'rgba(255,255,255,0.015)', flexShrink: 0,
      }}>
        {TABS.map(tab => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'thumbnail') onSetThumbnailMode?.(true);
                else if (thumbnailMode) onSetThumbnailMode?.(false);
              }}
              style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                padding: '6px 2px', borderRadius: 8, cursor: 'pointer',
                background: active ? `${accent}22` : 'transparent',
                border: active ? `1px solid ${accent}70` : '1px solid transparent',
                color: active ? accent : 'rgba(241,240,245,0.5)',
                transition: 'all 0.15s',
              }}
            >
              <span style={{ fontSize: 13.5, lineHeight: 1 }}>{tab.icon}</span>
              <span style={{ fontSize: 9.5, fontWeight: active ? 700 : 500 }}>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ══════════════════════════════════════ */}
      {/* ACTIVE TAB CONTENT (clean scrollable area) */}
      {/* ══════════════════════════════════════ */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '12px 14px 20px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>

        {/* ──────────────────────────────────── */}
        {/* TAB 1: PROJET (Médias + IGDB + Infos) */}
        {/* ──────────────────────────────────── */}
        {activeTab === 'projet' && (<>
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Médias du projet</div>
            <MediaSlot
              icon="🎵" title="Piste audio" subtitle="MP3, WAV, FLAC, OGG… (ou glisser-déposer)"
              valueName={audioName} required accentColor={accent}
              onPick={() => audioInputRef.current.click()}
            />
            <MediaSlot
              icon="🖼️" title="Pochette (centre vinyle)" subtitle="Image carrée ou jaquette IGDB"
              valueName={coverName} accentColor={accent}
              onPick={() => coverInputRef.current.click()}
              onClear={onClearCover}
            />
            <MediaSlot
              icon="🌄" title="Arrière-plan" subtitle="Image ou vidéo floutée derrière le vinyle"
              valueName={(config.bgMode || 'file') === 'color' ? `Couleur unie (${config.bgColor || '#0d0d1a'})` : bgName}
              accentColor={accent}
              onPick={() => bgInputRef.current.click()}
              onClear={(config.bgMode || 'file') === 'file' ? onClearBackground : undefined}
            />
            {/* Quick File / Color switch right under Background */}
            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              {[{ k: 'file', l: 'Fichier' }, { k: 'color', l: 'Couleur unie' }].map(m => {
                const active = (config.bgMode || 'file') === m.k;
                return (
                  <button key={m.k} onClick={() => set('bgMode', m.k)} style={{
                    flex: 1, padding: '5px', borderRadius: 6, fontSize: 11, fontWeight: 600,
                    border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                    background: active ? `${accent}18` : 'rgba(255,255,255,0.02)',
                    color: active ? accent : 'rgba(241,240,245,0.5)', cursor: 'pointer',
                  }}>{m.l}</button>
                );
              })}
              {(config.bgMode || 'file') === 'color' && (
                <input type="color" value={toHex6(config.bgColor, '#0d0d1a')} style={{ ...colorInputStyle, width: 32, height: 28 }}
                  onChange={e => set('bgColor', e.target.value)} />
              )}
            </div>
            <MediaSlot
              icon="🎮" title="Vidéo Gameplay" subtitle="Affichée dans la carte info"
              valueName={gameplayName} accentColor={accent}
              onPick={() => gameplayInputRef.current.click()}
              onClear={onClearGameplay}
            />
          </div>

          <div style={cardBlock}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={blockTitle(accent)}>Recherche rapide de jeu (IGDB)</div>
              {!(config.twitchClientId && config.twitchClientSecret) && (
                <button onClick={onOpenApiKeys} style={{ fontSize: 10, color: accent, cursor: 'pointer', textDecoration: 'underline' }}>
                  Configurer ⚙
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input id="game-search" style={{ ...inputStyle, flex: 1 }}
                placeholder="Ex : Hotline Miami, Zelda…"
                onKeyDown={e => { if (e.key === 'Enter') onSearchGame(e.target.value); }} />
              <button onClick={() => {
                const v = document.getElementById('game-search')?.value;
                if (v) onSearchGame(v);
              }} style={{
                padding: '0 12px', borderRadius: 8, border: `1px solid ${accent}50`,
                background: `${accent}18`, color: accent, fontSize: 12, fontWeight: 700, cursor: 'pointer',
              }}>Chercher</button>
            </div>
            {gameSearchError && (
              <div style={{ fontSize: 11, color: '#f87171' }}>{gameSearchError}</div>
            )}
            {gameSearchResults && gameSearchResults.length > 0 && (
              <div style={{ maxHeight: 240, overflowY: 'auto', borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)' }}>
                {gameSearchResults.map((g, i) => (
                  <div key={i} onClick={() => onSelectGame(g)} style={{
                    padding: '7px 9px', cursor: 'pointer', fontSize: 12,
                    color: 'rgba(241,240,245,0.85)', borderBottom: '1px solid rgba(255,255,255,0.04)',
                    background: 'rgba(255,255,255,0.02)', display: 'flex', alignItems: 'center', gap: 8,
                  }}>
                    {g.coverUrl ? (
                      <img src={g.coverUrl} alt="" style={{ width: 32, height: 42, borderRadius: 4, objectFit: 'cover', flexShrink: 0 }} />
                    ) : (
                      <div style={{ width: 32, height: 42, borderRadius: 4, background: 'rgba(255,255,255,0.05)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>🎮</div>
                    )}
                    <div style={{ overflow: 'hidden' }}>
                      <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{g.name}</div>
                      <div style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)', marginTop: 2 }}>
                        {[g.year, g.studio, g.platforms].filter(Boolean).join(' • ')}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Informations affichées</div>
            <div>
              <div style={labelStyle}>Titre du morceau</div>
              <textarea style={textareaStyle} rows={2} value={config.trackTitle}
                onChange={e => set('trackTitle', e.target.value)} placeholder="Ex : Dire Dire Docks" />
            </div>
            <div>
              <div style={labelStyle}>Compositeur / Artiste</div>
              <input style={inputStyle} value={config.artist}
                onChange={e => set('artist', e.target.value)} placeholder="Ex : Koji Kondo" />
            </div>
            <div>
              <div style={labelStyle}>Nom du jeu</div>
              <input style={inputStyle} value={config.gameName}
                onChange={e => set('gameName', e.target.value)} placeholder="Ex : Super Mario 64" />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ width: 92 }}>
                <div style={labelStyle}>Année</div>
                <input style={inputStyle} value={config.gameYear || ''}
                  onChange={e => set('gameYear', e.target.value)} placeholder="1996" />
              </div>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Studio</div>
                <input style={inputStyle} value={config.gameStudio || ''}
                  onChange={e => set('gameStudio', e.target.value)} placeholder="Nintendo EAD" />
              </div>
            </div>
          </div>
        </>)}

        {/* ──────────────────────────────────── */}
        {/* TAB 2: STYLE (Templates, Couleurs, Carte, Ambiance, Logo) */}
        {/* ──────────────────────────────────── */}
        {activeTab === 'style' && (() => {
          const q = themeSearch.trim().toLowerCase();
          const filteredThemes = STYLE_TEMPLATES.filter(t => {
            if (themeCategory !== 'all' && t.category !== themeCategory) return false;
            if (q && !t.name.toLowerCase().includes(q) && !(t.tag || '').toLowerCase().includes(q)) return false;
            return true;
          });
          const activeThemeObj = STYLE_TEMPLATES.find(t => t.id === config._templateId) || null;
          const applyTheme = (t) => onConfigChange(prev => ({ ...prev, ...t.config, _templateId: t.id }));
          const stepTheme = (dir) => {
            if (filteredThemes.length === 0) return;
            const curIdx = filteredThemes.findIndex(t => t.id === config._templateId);
            const nextIdx = curIdx === -1
              ? (dir > 0 ? 0 : filteredThemes.length - 1)
              : (curIdx + dir + filteredThemes.length) % filteredThemes.length;
            applyTheme(filteredThemes[nextIdx]);
          };
          const pickRandomTheme = () => {
            if (filteredThemes.length === 0) return;
            const pool = filteredThemes.length > 1
              ? filteredThemes.filter(t => t.id !== config._templateId)
              : filteredThemes;
            applyTheme(pool[Math.floor(Math.random() * pool.length)]);
          };

          return (<>
          {/* ── Clean 4-pill sub-navigation inside Style tab (zero endless scroll) ── */}
          <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4,
            padding: 4, borderRadius: 10,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(255,255,255,0.07)',
            flexShrink: 0,
          }}>
            {[
              { id: 'themes', icon: '✨', label: 'Thèmes' },
              { id: 'card',   icon: '🃏', label: 'Carte' },
              { id: 'colors', icon: '🎨', label: 'Couleurs' },
              { id: 'disc',   icon: '💿', label: 'Disque' },
            ].map(st => {
              const active = styleSubTab === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStyleSubTab(st.id)}
                  style={{
                    padding: '6px 2px', borderRadius: 7, cursor: 'pointer',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                    border: active ? `1px solid ${accent}80` : '1px solid transparent',
                    background: active ? `${accent}24` : 'transparent',
                    color: active ? '#ffffff' : 'rgba(241,240,245,0.52)',
                    fontSize: 10, fontWeight: active ? 700 : 500, transition: 'all 0.14s',
                  }}
                >
                  <span style={{ fontSize: 12, lineHeight: 1 }}>{st.icon}</span>
                  <span>{st.label}</span>
                </button>
              );
            })}
          </div>

          {/* ── SUB-TAB 1: THÈMES (Catégories + Stepper ◀ ▶ + Cartes 2 colonnes) ── */}
          {styleSubTab === 'themes' && (
            <div style={cardBlock}>
              {/* Active theme stepper bar */}
              <div style={{
                display: 'flex', alignItems: 'center', gap: 5,
                padding: '6px 8px', borderRadius: 8,
                background: 'rgba(255,255,255,0.035)',
                border: `1px solid ${activeThemeObj ? accent + '45' : 'rgba(255,255,255,0.08)'}`,
              }}>
                <button
                  type="button"
                  onClick={() => stepTheme(-1)}
                  title="Thème précédent"
                  style={{
                    width: 26, height: 26, borderRadius: 6, cursor: 'pointer', flexShrink: 0,
                    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
                    color: '#f1f0f5', fontSize: 11, fontWeight: 700,
                  }}
                >◀</button>
                <div style={{ flex: 1, minWidth: 0, textAlign: 'center' }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: '#f1f0f5', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {activeThemeObj ? activeThemeObj.name : 'Style personnalisé'}
                  </div>
                  <div style={{ fontSize: 9.5, color: 'rgba(241,240,245,0.45)', fontFamily: "'Space Mono', monospace" }}>
                    {activeThemeObj ? activeThemeObj.tag : 'Modifié manuellement'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => stepTheme(1)}
                  title="Thème suivant"
                  style={{
                    width: 26, height: 26, borderRadius: 6, cursor: 'pointer', flexShrink: 0,
                    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
                    color: '#f1f0f5', fontSize: 11, fontWeight: 700,
                  }}
                >▶</button>
                <button
                  type="button"
                  onClick={pickRandomTheme}
                  title="Thème aléatoire dans cette catégorie"
                  style={{
                    width: 26, height: 26, borderRadius: 6, cursor: 'pointer', flexShrink: 0,
                    background: `${accent}20`, border: `1px solid ${accent}50`,
                    color: accent, fontSize: 12,
                  }}
                >🎲</button>
              </div>

              {/* Category filter pills */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {THEME_CATEGORIES.map(cat => {
                  const active = themeCategory === cat.id;
                  const count = cat.id === 'all'
                    ? STYLE_TEMPLATES.length
                    : STYLE_TEMPLATES.filter(t => t.category === cat.id).length;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setThemeCategory(cat.id)}
                      style={{
                        padding: '4px 8px', borderRadius: 999, cursor: 'pointer',
                        fontSize: 10, fontWeight: active ? 700 : 500,
                        border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.09)',
                        background: active ? `${accent}24` : 'rgba(255,255,255,0.03)',
                        color: active ? '#ffffff' : 'rgba(241,240,245,0.6)',
                        display: 'flex', alignItems: 'center', gap: 4,
                      }}
                    >
                      <span>{cat.icon}</span>
                      <span>{cat.label}</span>
                      <span style={{ opacity: 0.55, fontSize: 9, fontFamily: "'Space Mono', monospace" }}>{count}</span>
                    </button>
                  );
                })}
              </div>

              {/* Instant theme search bar */}
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  value={themeSearch}
                  onChange={e => setThemeSearch(e.target.value)}
                  placeholder={`🔍 Filtrer parmi ${STYLE_TEMPLATES.length} thèmes (ex: Win95, Boss, Manga…)`}
                  style={{
                    ...inputStyle,
                    padding: '6px 26px 6px 9px',
                    fontSize: 11,
                  }}
                />
                {themeSearch && (
                  <button
                    type="button"
                    onClick={() => setThemeSearch('')}
                    title="Effacer la recherche"
                    style={{
                      position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
                      background: 'transparent', border: 'none', color: 'rgba(241,240,245,0.55)',
                      cursor: 'pointer', fontSize: 11, padding: 2,
                    }}
                  >✕</button>
                )}
              </div>

              {/* Rich 2-column theme cards */}
              {filteredThemes.length === 0 ? (
                <div style={{
                  padding: '14px 10px', textAlign: 'center', borderRadius: 8,
                  background: 'rgba(255,255,255,0.02)', border: '1px dashed rgba(255,255,255,0.1)',
                  fontSize: 11, color: 'rgba(241,240,245,0.45)',
                }}>
                  Aucun thème trouvé pour « {themeSearch} »
                </div>
              ) : (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
                {filteredThemes.map(t => {
                  const active = config._templateId === t.id;
                  const tAcc = t.config.accentColor || '#a78bfa';
                  const tSec = t.config.secondaryColor || tAcc;
                  const ds = t.config.discStyle || 'vinyl';
                  const isCD = ds === 'cd' || ds === 'cd-ps1' || ds === 'cd-gc' || ds === 'cd-gdrom';
                  const isSquareDisc = ds === 'minidisc' || ds === 'floppy';
                  const discDotBg = ds === 'vinyl-gold'
                    ? 'conic-gradient(from 0deg, #b45309, #fef08a, #d97706, #fef08a, #b45309)'
                    : ds === 'vinyl-split'
                      ? `linear-gradient(90deg, ${tAcc} 50%, ${tSec} 50%)`
                      : ds === 'vinyl-clear'
                        ? `radial-gradient(circle, rgba(255,255,255,0.45), ${tAcc}33)`
                        : ds === 'vinyl-splatter'
                          ? `conic-gradient(from 15deg, #161424, ${tAcc}, #161424, ${tSec}, #ffffff, #161424)`
                          : ds === 'vinyl-zoetrope'
                            ? `repeating-conic-gradient(from 0deg, ${tAcc} 0deg 22deg, #10101a 22deg 45deg)`
                            : ds === 'vinyl-holo'
                              ? 'conic-gradient(from 0deg, #111, #f472b6, #fde047, #34d399, #38bdf8, #a78bfa, #111)'
                              : ds === 'vinyl-galaxy'
                                ? `radial-gradient(circle at 35% 35%, ${tSec}aa, #120826 55%, #050510 100%)`
                                : ds === 'disc-sawblade'
                                  ? `conic-gradient(from 0deg, #475569, ${tAcc}, #1e293b, ${tSec}, #475569)`
                                  : ds === 'floppy'
                                    ? `linear-gradient(180deg, #cbd5e1 0%, #cbd5e1 35%, ${tAcc} 36%, #1e293b 100%)`
                                    : ds === 'disc-neon'
                                      ? `radial-gradient(circle, ${tAcc} 0%, #070912 45%, ${tSec} 78%, ${tAcc} 100%)`
                                      : isCD
                                        ? `conic-gradient(from 0deg, ${t.preview[0]}, ${tAcc}, ${tSec}, ${t.preview[0]})`
                                        : `radial-gradient(circle, ${tAcc} 0%, ${tAcc} 28%, #111118 34%, #09090d 100%)`;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => applyTheme(t)}
                      style={{
                        display: 'flex', flexDirection: 'column', gap: 6,
                        padding: 7, borderRadius: 9, cursor: 'pointer', textAlign: 'left',
                        position: 'relative', transition: 'all 0.14s',
                        border: active ? `1.5px solid ${tAcc}` : '1px solid rgba(255,255,255,0.08)',
                        background: active ? `${tAcc}1c` : 'rgba(255,255,255,0.025)',
                        boxShadow: active ? `0 0 14px ${tAcc}30` : 'none',
                      }}
                    >
                      {/* Mini visual preview banner */}
                      <div style={{
                        width: '100%', height: 32, borderRadius: 6, position: 'relative', overflow: 'hidden',
                        background: `linear-gradient(135deg, ${t.preview[0]} 30%, ${tAcc}66 100%)`,
                        border: '1px solid rgba(255,255,255,0.1)',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 8px',
                        boxSizing: 'border-box',
                      }}>
                        {/* Mini disc dot */}
                        <span style={{
                          width: 18, height: 18, borderRadius: isSquareDisc ? 4 : '50%', flexShrink: 0,
                          background: discDotBg,
                          border: `1.5px solid ${tAcc}cc`,
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                        }}>
                          <span style={{ width: 4, height: 4, borderRadius: '50%', background: '#09090d' }} />
                        </span>
                        {/* Mini card lines preview */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, width: '58%' }}>
                          <span style={{ height: 4, width: '90%', borderRadius: 2, background: t.config.fontColor || '#ffffff', opacity: 0.9 }} />
                          <span style={{ height: 3, width: '65%', borderRadius: 2, background: tAcc, opacity: 0.95 }} />
                        </div>
                        {active && (
                          <span style={{
                            position: 'absolute', top: 3, right: 4, fontSize: 9, fontWeight: 800,
                            color: '#ffffff', background: 'rgba(0,0,0,0.65)', padding: '0 4px', borderRadius: 4,
                          }}>✓</span>
                        )}
                      </div>

                      <div style={{ minWidth: 0 }}>
                        <div style={{
                          fontSize: 11.5, fontWeight: 700,
                          color: active ? '#ffffff' : 'rgba(241,240,245,0.88)',
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        }}>{t.name}</div>
                        <div style={{
                          fontSize: 9.5, fontFamily: "'Space Mono', monospace",
                          color: active ? tAcc : 'rgba(241,240,245,0.45)',
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          marginTop: 1,
                        }}>{t.tag}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
              )}
            </div>
          )}

          {/* ── SUB-TAB 2: CARTE INFO & TYPOGRAPHIE ── */}
          {styleSubTab === 'card' && (
            <div style={cardBlock}>
              <div style={blockTitle(accent)}>Style de la carte info (22)</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                {[
                  { k: 'win95',          l: 'Windows 95',  sub: 'Fenêtre 3D 95',   icon: () => <><rect x="2" y="3.5" width="20" height="12.5" fill="none" stroke="currentColor" strokeWidth="1.2"/><rect x="3" y="4.5" width="18" height="3" fill="currentColor" opacity=".75"/><rect x="17.5" y="5.2" width="2.2" height="1.6" fill="#0b0b12"/><line x1="4.5" y1="11" x2="17" y2="11" stroke="currentColor" strokeWidth="1.3"/><line x1="4.5" y1="13.5" x2="13" y2="13.5" stroke="currentColor" strokeWidth="1" opacity=".55"/></> },
                  { k: 'boss-bar',       l: 'Barre Boss',  sub: 'HP Souls / Elden',icon: () => <><line x1="5" y1="6.5" x2="19" y2="6.5" stroke="currentColor" strokeWidth="1.5"/><rect x="2.5" y="10.5" width="19" height="3.2" fill="none" stroke="currentColor" strokeWidth="1.1"/><rect x="3.5" y="11.3" width="12" height="1.6" fill="#ef4444"/><polygon points="2.5,12.1 1,12.1 2.5,10.5" fill="currentColor"/><polygon points="21.5,12.1 23,12.1 21.5,10.5" fill="currentColor"/></> },
                  { k: 'ticket',         l: 'Ticket',      sub: 'Concert & Arcade',icon: () => <><path d="M2 5h20v3a2 2 0 0 0 0 4v3H2v-3a2 2 0 0 0 0-4V5z" fill="none" stroke="currentColor" strokeWidth="1.2"/><line x1="16" y1="6" x2="16" y2="14" stroke="currentColor" strokeWidth="1" strokeDasharray="1.5 1.5" opacity=".7"/><line x1="5" y1="9" x2="13.5" y2="9" stroke="currentColor" strokeWidth="1.4"/><line x1="5" y1="11.8" x2="11" y2="11.8" stroke="currentColor" strokeWidth="1" opacity=".55"/></> },
                  { k: 'gameboy-screen', l: 'Écran GB',    sub: 'LCD Dot Matrix',  icon: () => <><path d="M2 4h20v9.5L19.5 16H2V4z" fill="none" stroke="currentColor" strokeWidth="1.2"/><rect x="6" y="6.2" width="13.5" height="7.4" fill="currentColor" opacity=".32"/><circle cx="4" cy="9.2" r="1" fill="#ef4444"/></> },
                  { k: 'manga',          l: 'Manga',       sub: 'Case & trame',    icon: () => <><rect x="4" y="5.5" width="18" height="11" fill="currentColor" opacity=".28"/><rect x="2" y="3.5" width="18" height="11" fill="none" stroke="currentColor" strokeWidth="1.5"/><polygon points="2,3.5 8,3.5 5.5,14.5 2,14.5" fill="currentColor" opacity=".65"/><line x1="9" y1="8.5" x2="18" y2="8.5" stroke="currentColor" strokeWidth="1.4"/></> },
                  { k: 'cyber-terminal', l: 'Terminal',    sub: 'Codec & Hacker',  icon: () => <><rect x="2" y="4" width="20" height="12" fill="none" stroke="currentColor" strokeWidth="1.2"/><path d="M5 8.5l2.2 1.8L5 12" fill="none" stroke="currentColor" strokeWidth="1.2"/><line x1="9" y1="12" x2="14" y2="12" stroke="currentColor" strokeWidth="1.4"/><rect x="15.5" y="6" width="1.2" height="2.2" fill="currentColor"/><rect x="17.5" y="5.2" width="1.2" height="3" fill="currentColor"/></> },
                  { k: 'cassette',     l: 'Cassette K7', sub: 'Bobines animées', icon: () => <><rect x="2" y="4" width="20" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".9"/><rect x="4" y="6" width="16" height="3" rx=".5" fill="currentColor" opacity=".45"/><circle cx="8.5" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.2"/><circle cx="15.5" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.2"/></> },
                  { k: 'dialogue',     l: 'Dialogue RPG',sub: 'Style FF7 / JRPG',icon: () => <><rect x="2" y="6" width="20" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4"/><rect x="4" y="3.5" width="9" height="3.5" rx="1" fill="currentColor" opacity=".85"/><polygon points="18,12 20.5,12 19.25,14" fill="currentColor"/></> },
                  { k: 'comic',        l: 'Comic Pop',   sub: 'Persona / JSR',   icon: () => <><rect x="4" y="6" width="17" height="10" fill="currentColor" opacity=".3"/><rect x="2" y="4.5" width="17" height="10" fill="none" stroke="currentColor" strokeWidth="1.4" transform="rotate(-3 10 9)"/><rect x="2" y="3" width="8" height="3" fill="currentColor" transform="rotate(-3 6 4)"/></> },
                  { k: 'vhs',          l: 'VHS / CRT',   sub: 'OSD & timecode',  icon: () => <><path d="M2 8V4h4M22 8V4h-4M2 12v4h4M22 12v4h-4" fill="none" stroke="currentColor" strokeWidth="1.4"/><circle cx="6.5" cy="7.5" r="1.4" fill="#ef4444"/><line x1="9.5" y1="7.5" x2="18" y2="7.5" stroke="currentColor" strokeWidth="1.2" opacity=".75"/><line x1="5" y1="12" x2="19" y2="12" stroke="currentColor" strokeWidth="1.4"/></> },
                  { k: 'vinyl-sleeve', l: 'Collector',   sub: 'Hi-Fi & N° Cat.', icon: () => <><rect x="2" y="4" width="20" height="12" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".85"/><line x1="4" y1="7.5" x2="20" y2="7.5" stroke="currentColor" strokeWidth=".8" opacity=".45"/><line x1="4" y1="10.5" x2="16" y2="10.5" stroke="currentColor" strokeWidth="1.6"/><line x1="4" y1="13.2" x2="12" y2="13.2" stroke="currentColor" strokeWidth="1" opacity=".6"/></> },
                  { k: 'player',       l: 'Player',      sub: 'Barre animée',    icon: () => <><rect x="2" y="5" width="20" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".85"/><rect x="4" y="7" width="5" height="5" rx="1" fill="currentColor" opacity=".35"/><line x1="4" y1="14" x2="20" y2="14" stroke="currentColor" strokeWidth="1.4" opacity=".85"/></> },
                  { k: 'retro-hud',    l: 'HUD Rétro',   sub: 'Cadre RPG',       icon: () => <><rect x="2" y="5" width="20" height="11" fill="none" stroke="currentColor" strokeWidth="1.4"/><rect x="3.5" y="6.5" width="17" height="2.5" fill="currentColor" opacity=".4"/><rect x="4" y="10.5" width="10" height="1.5" fill="currentColor" opacity=".8"/></> },
                  { k: 'pill',         l: 'Pilule',      sub: 'Capsule ronde',   icon: () => <><rect x="2" y="7" width="20" height="8" rx="4" fill="none" stroke="currentColor" strokeWidth="1.3" opacity=".9"/><circle cx="6.5" cy="11" r="2.2" fill="currentColor" opacity=".45"/><line x1="10.5" y1="10" x2="18.5" y2="10" stroke="currentColor" strokeWidth="1.3"/><line x1="10.5" y1="12.5" x2="16" y2="12.5" stroke="currentColor" strokeWidth="1" opacity=".6"/></> },
                  { k: 'editorial',    l: 'Éditorial',   sub: 'Badge & titre',   icon: () => <><rect x="2" y="5" width="20" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.1" opacity=".75"/><rect x="2" y="5" width="2.6" height="11" rx=".6" fill="currentColor"/><rect x="6.5" y="7" width="7" height="2.2" rx=".8" fill="currentColor" opacity=".6"/><line x1="6.5" y1="11.5" x2="19" y2="11.5" stroke="currentColor" strokeWidth="1.5"/></> },
                  { k: 'fullwidth',    l: 'Plein',       sub: 'Bandeau bas',     icon: () => <rect x="1" y="11" width="22" height="6" rx="1" fill="currentColor" opacity=".9"/> },
                  { k: 'glass',        l: 'Verre',       sub: 'Verre fumé',      icon: () => <><rect x="3" y="7" width="18" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".7"/><rect x="3" y="7" width="18" height="2" rx="1" fill="currentColor" opacity=".3"/></> },
                  { k: 'neon',         l: 'Néon',        sub: 'Bordure glow',    icon: () => <><rect x="3" y="7" width="18" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5"/><rect x="3" y="7" width="18" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="4" opacity=".18"/></> },
                  { k: 'split',        l: 'Split',       sub: 'Texte + média',   icon: () => <><rect x="2" y="7" width="12" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".8"/><rect x="15" y="7" width="7" height="9" rx="1.5" fill="currentColor" opacity=".25"/></> },
                  { k: 'cinematic',    l: 'Cinéma',      sub: 'Bandes film',     icon: () => <><rect x="1" y="9" width="22" height="7" fill="currentColor" opacity=".85"/><rect x="1" y="7" width="22" height="2" fill="currentColor" opacity=".3"/><rect x="1" y="16" width="22" height="2" fill="currentColor" opacity=".3"/></> },
                  { k: 'minimal',      l: 'Minimal',     sub: 'Texte épuré',     icon: () => <><text x="12" y="11" textAnchor="middle" fontSize="6" fill="currentColor" fontWeight="bold" opacity=".9">Aa</text><text x="12" y="16" textAnchor="middle" fontSize="4" fill="currentColor" opacity=".5">artiste</text></> },
                  { k: 'polaroid',     l: 'Polaroid',    sub: 'Photo rétro',     icon: () => <><rect x="5" y="5" width="14" height="13" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".8"/><rect x="6" y="6" width="12" height="8" fill="currentColor" opacity=".2"/></> },
                ].map(s => {
                  const active = (config.cardStyle || 'fullwidth') === s.k;
                  return (
                    <button key={s.k} type="button" onClick={() => set('cardStyle', s.k)} style={{
                      padding: '7px 8px', borderRadius: 8, cursor: 'pointer', textAlign: 'left',
                      border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.07)',
                      background: active ? `${accent}1e` : 'rgba(255,255,255,0.025)',
                      color: active ? accent : 'rgba(241,240,245,0.68)',
                      display: 'flex', alignItems: 'center', gap: 8,
                    }}>
                      <svg width="24" height="18" viewBox="0 0 24 18" style={{ flexShrink: 0 }}>{s.icon()}</svg>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: active ? '#ffffff' : 'rgba(241,240,245,0.86)' }}>{s.l}</div>
                        <div style={{ fontSize: 9.5, color: active ? accent : 'rgba(241,240,245,0.42)' }}>{s.sub}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div style={{ marginTop: 4 }}>
                <div style={labelStyle}>Police d’écriture</div>
                <select value={config.cardFont || "'Outfit', sans-serif"} onChange={e => set('cardFont', e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
                  {FONTS.map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
                </select>
              </div>
              <Slider
                accentColor={accent}
                lbl="Taille du texte (carte)"
                value={Math.round((config.cardTextScale ?? 1.0) * 100)}
                min={80} max={140} step={5} suffix="%"
                onChange={e => set('cardTextScale', parseInt(e.target.value, 10) / 100)}
              />
            </div>
          )}

          {/* ── SUB-TAB 3: COULEURS & AMBIANCE ── */}
          {styleSubTab === 'colors' && (<>
            <div style={cardBlock}>
              <div style={blockTitle(accent)}>Palette & couleurs</div>

              {/* Auto-palette from cover art */}
              <div style={{
                padding: 9, borderRadius: 8, background: `${accent}0d`,
                border: `1px solid ${accent}30`, display: 'flex', flexDirection: 'column', gap: 7,
              }}>
                <button
                  type="button"
                  onClick={onExtractCoverPalette}
                  disabled={!coverName}
                  style={{
                    width: '100%', padding: '7px 10px', borderRadius: 7,
                    cursor: coverName ? 'pointer' : 'not-allowed', opacity: coverName ? 1 : 0.45,
                    border: `1px solid ${accent}60`, background: `${accent}22`, color: accent,
                    fontSize: 11.5, fontWeight: 700,
                  }}
                >
                  🎨 Adapter les couleurs à la pochette
                </button>
                <Toggle
                  accentColor={accent}
                  label="Auto au changement de pochette"
                  value={config.autoPaletteFromCover || false}
                  onChange={v => set('autoPaletteFromCover', v)}
                />
                {coverSwatches && coverSwatches.length > 0 && (
                  <div>
                    <div style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)', marginBottom: 5 }}>
                      Teintes extraites (cliquer pour choisir l’accent) :
                    </div>
                    <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                      {coverSwatches.map((hex, i) => {
                        const active = toHex6(config.accentColor) === hex.toLowerCase();
                        return (
                          <button
                            key={i}
                            type="button"
                            title={`Utiliser ${hex}`}
                            onClick={() => onPickCoverSwatch(hex)}
                            style={{
                              width: 26, height: 26, borderRadius: '50%', background: hex, cursor: 'pointer',
                              border: active ? '2.5px solid #ffffff' : '1.5px solid rgba(255,255,255,0.28)',
                              boxShadow: active ? `0 0 10px ${hex}` : '0 2px 6px rgba(0,0,0,0.4)',
                              transition: 'transform 0.12s',
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                {[
                  { lbl: 'Accent',  key: 'accentColor',     def: '#a78bfa' },
                  { lbl: 'Texte',   key: 'fontColor',       def: '#ffffff' },
                  { lbl: 'Carte',   key: 'cardBgColor',     def: accent    },
                  { lbl: 'Bordure', key: 'cardBorderColor', def: accent    },
                ].map(({ lbl, key, def }) => (
                  <div key={key} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                    <input type="color" value={toHex6(config[key], def)} style={colorInputStyle}
                      onChange={e => set(key, e.target.value)} />
                    <span style={{ fontSize: 10, color: 'rgba(241,240,245,0.5)' }}>{lbl}</span>
                  </div>
                ))}
              </div>

              <SubAccordion title="Palettes rapides (10 ambiances)" accentColor={accent}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                  {STYLE_PRESETS.map(p => {
                    const active = config.accentColor === p.accent;
                    return (
                      <button key={p.name} onClick={() => onConfigChange(prev => ({
                        ...prev,
                        accentColor: p.accent, cardBgColor: p.card, cardBorderColor: p.border,
                        fontColor: p.fontColor, colorFilter: p.colorFilter,
                        colorFilterIntensity: p.colorFilterIntensity, vignetteIntensity: p.vignetteIntensity,
                      }))} style={{
                        display: 'flex', alignItems: 'center', gap: 7, padding: '6px 8px', borderRadius: 7, cursor: 'pointer',
                        border: active ? `1px solid ${p.accent}` : '1px solid rgba(255,255,255,0.07)',
                        background: active ? `${p.accent}18` : 'rgba(255,255,255,0.025)',
                        color: active ? p.accent : 'rgba(241,240,245,0.65)', fontSize: 11, fontWeight: 600,
                      }}>
                        <span style={{ width: 12, height: 12, borderRadius: '50%', background: `linear-gradient(135deg, ${p.accent}, ${p.card})`, flexShrink: 0 }} />
                        {p.name}
                      </button>
                    );
                  })}
                </div>
              </SubAccordion>
            </div>

            <div style={cardBlock}>
              <div style={blockTitle(accent)}>Ambiance & filtres globaux</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
                {[
                  { k: 'none',    l: 'Aucun',   c: 'rgba(255,255,255,0.15)' },
                  { k: 'pastel',  l: 'Pastel',  c: '#fdf4ff' },
                  { k: 'warm',    l: 'Chaud',   c: '#fbbf24' },
                  { k: 'cold',    l: 'Froid',   c: '#60a5fa' },
                  { k: 'vintage', l: 'Vintage', c: '#d97706' },
                  { k: 'neon',    l: 'Néon',    c: '#e879f9' },
                ].map(f => {
                  const active = (config.colorFilter || 'none') === f.k;
                  return (
                    <button key={f.k} onClick={() => set('colorFilter', f.k)} style={{
                      padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 600, cursor: 'pointer',
                      border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.07)',
                      background: active ? `${accent}1c` : 'rgba(255,255,255,0.025)',
                      color: active ? accent : 'rgba(241,240,245,0.55)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                    }}>
                      <span style={{ width: 9, height: 9, borderRadius: '50%', background: f.c }} />
                      {f.l}
                    </button>
                  );
                })}
              </div>
              {config.colorFilter && config.colorFilter !== 'none' && (
                <Slider accentColor={accent} lbl="Intensité du filtre" value={Math.round((config.colorFilterIntensity ?? 0.15) * 100)} min={1} max={60} step={1} suffix="%"
                  onChange={e => set('colorFilterIntensity', parseInt(e.target.value) / 100)} />
              )}
              <Slider accentColor={accent} lbl="Vignette" value={Math.round((config.vignetteIntensity ?? 0) * 100)} min={0} max={90} step={5} suffix="%"
                onChange={e => set('vignetteIntensity', parseInt(e.target.value) / 100)} />
              <Toggle accentColor={accent} label="Scanlines & grain rétro CRT" value={config.showScanlines} onChange={v => set('showScanlines', v)} />
            </div>
          </>)}

          {/* ── SUB-TAB 4: DISQUE & LOGO ── */}
          {styleSubTab === 'disc' && (<>
            <div style={cardBlock}>
              <div style={blockTitle(accent)}>Style du disque (18)</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                {[
                  {
                    k: 'floppy', l: 'Disquette 3.5"', sub: 'PC-98 / Win95', square: true,
                    preview: `linear-gradient(180deg, #cbd5e1 0%, #cbd5e1 34%, ${accent} 36%, #1e293b 100%)`,
                  },
                  {
                    k: 'vinyl-zoetrope', l: 'Zoetrope', sub: 'Optique 60fps',
                    preview: `repeating-conic-gradient(from 0deg, ${accent} 0deg 22deg, #10101a 22deg 45deg)`,
                  },
                  {
                    k: 'vinyl-holo', l: 'Holo Prisme', sub: 'Vinyle irisé',
                    preview: 'conic-gradient(from 0deg, #111118, #f472b6, #fde047, #34d399, #38bdf8, #a78bfa, #111118)',
                  },
                  {
                    k: 'vinyl-galaxy', l: 'Galaxie', sub: 'Nébuleuse étoiles',
                    preview: `radial-gradient(circle at 35% 35%, ${config.secondaryColor || '#c084fc'}cc 0%, ${accent}88 35%, #120826 68%, #04040c 100%)`,
                  },
                  {
                    k: 'disc-sawblade', l: 'Lame Scie', sub: 'Boss / Mecha',
                    preview: `conic-gradient(from 0deg, #475569, ${accent}, #1e293b, ${config.secondaryColor || '#f97316'}, #475569)`,
                  },
                  {
                    k: 'cd-gdrom', l: 'CD Spirale', sub: 'Sega GD-ROM',
                    preview: `conic-gradient(from 20deg, #cbd5e1, ${accent}, #e2e8f0, ${config.secondaryColor || '#38bdf8'}, #cbd5e1)`,
                  },
                  {
                    k: 'vinyl', l: 'Vinyle noir', sub: 'Classique 33T',
                    preview: 'radial-gradient(circle, #3f3f46 0%, #3f3f46 28%, #141418 30%, #09090d 100%)',
                  },
                  {
                    k: 'vinyl-colored', l: 'Vinyle coloré', sub: 'Teinte custom',
                    preview: `radial-gradient(circle, #ffffff33 0%, ${toHex6(config.discColor, accent)} 30%, #12121a 100%)`,
                  },
                  {
                    k: 'vinyl-splatter', l: 'Splatter', sub: 'Collector limité',
                    preview: `conic-gradient(from 10deg, #161424 0deg, ${accent} 45deg, #161424 90deg, ${config.secondaryColor || '#f472b6'} 150deg, #ffffff 180deg, #161424 220deg, ${accent} 290deg, #161424 360deg)`,
                  },
                  {
                    k: 'vinyl-split', l: 'Split Bi-Ton', sub: 'Half & Half',
                    preview: `linear-gradient(90deg, ${accent} 50%, ${config.secondaryColor || '#f472b6'} 50%)`,
                  },
                  {
                    k: 'vinyl-gold', l: 'Disque d’Or', sub: 'Métal doré',
                    preview: 'conic-gradient(from 25deg, #92400e, #fef08a, #d97706, #fef08a, #78350f, #f59e0b, #92400e)',
                  },
                  {
                    k: 'vinyl-clear', l: 'Crystal Verre', sub: 'Transparent',
                    preview: `radial-gradient(circle, rgba(255,255,255,0.48) 0%, ${accent}28 52%, rgba(255,255,255,0.52) 100%)`,
                  },
                  {
                    k: 'vinyl-picture', l: 'Picture Disc', sub: 'Pochette pleine',
                    preview: `conic-gradient(from 45deg, ${accent}, #f472b6, #38bdf8, ${accent})`,
                  },
                  {
                    k: 'cd', l: 'CD Holo', sub: 'Reflets prisme',
                    preview: 'conic-gradient(from 0deg, #e2e8f0, #f472b6, #fde047, #34d399, #38bdf8, #a78bfa, #e2e8f0)',
                  },
                  {
                    k: 'cd-ps1', l: 'Disque PS1', sub: 'Noir optique',
                    preview: 'conic-gradient(from 20deg, #0b0b12, #1e1b4b, #38bdf855, #09090f, #a78bfa55, #0b0b12)',
                  },
                  {
                    k: 'cd-gc', l: 'GameCube', sub: 'Mini-DVD violet',
                    preview: 'conic-gradient(from 15deg, #312e81, #818cf8, #c7d2fe, #4f46e5, #312e81)',
                  },
                  {
                    k: 'minidisc', l: 'MiniDisc / MD', sub: 'Boîtier 90s', square: true,
                    preview: `linear-gradient(135deg, ${accent}55 0%, #111827 55%, #cbd5e1 100%)`,
                  },
                  {
                    k: 'disc-neon', l: 'Disque Néon', sub: 'Anneaux HUD',
                    preview: `radial-gradient(circle, ${accent} 0%, #070912 36%, ${config.secondaryColor || '#ff6b00'} 62%, #070912 78%, ${accent} 100%)`,
                  },
                ].map(d => {
                  const active = (config.discStyle || 'vinyl') === d.k;
                  const isCD = d.k === 'cd' || d.k === 'cd-ps1' || d.k === 'cd-gc' || d.k === 'cd-gdrom';
                  return (
                    <button
                      key={d.k}
                      type="button"
                      onClick={() => set('discStyle', d.k)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 9,
                        padding: '8px 9px', borderRadius: 8, cursor: 'pointer', textAlign: 'left',
                        border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.07)',
                        background: active ? `${accent}1e` : 'rgba(255,255,255,0.025)',
                        color: active ? accent : 'rgba(241,240,245,0.68)',
                      }}
                    >
                      <span style={{
                        width: 26, height: 26, borderRadius: d.square ? 5 : '50%', flexShrink: 0,
                        background: d.preview,
                        border: '1px solid rgba(255,255,255,0.28)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        boxShadow: active ? `0 0 10px ${accent}55` : '0 2px 5px rgba(0,0,0,0.45)',
                      }}>
                        <span style={{
                          width: isCD ? 7 : 4, height: isCD ? 7 : 4, borderRadius: '50%',
                          background: '#0a0a12', border: '1px solid rgba(255,255,255,0.3)',
                        }} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: active ? '#ffffff' : 'rgba(241,240,245,0.88)' }}>{d.l}</div>
                        <div style={{ fontSize: 9.5, color: active ? accent : 'rgba(241,240,245,0.42)' }}>{d.sub}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {config.discStyle === 'vinyl-colored' && (
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                  padding: '6px 9px', borderRadius: 7, background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.07)',
                }}>
                  <span style={{ fontSize: 11, color: 'rgba(241,240,245,0.72)' }}>Teinte du vinyle</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="color"
                      value={toHex6(config.discColor, accent)}
                      onChange={e => set('discColor', e.target.value)}
                      style={{ width: 26, height: 22, padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                    />
                    {config.discColor ? (
                      <button
                        type="button"
                        onClick={() => set('discColor', '')}
                        style={{
                          padding: '3px 7px', borderRadius: 5, fontSize: 10, cursor: 'pointer',
                          border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(255,255,255,0.05)',
                          color: 'rgba(241,240,245,0.75)',
                        }}
                      >Auto</button>
                    ) : (
                      <span style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)' }}>Suit l’accent</span>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div style={cardBlock}>
              <div style={blockTitle(accent)}>Logo / Filigrane</div>
              <Toggle accentColor={accent} label="Afficher le filigrane" value={config.watermarkEnabled || false} onChange={v => set('watermarkEnabled', v)}
                hint="Déplaçable à la souris directement sur l’aperçu" />
              <MediaSlot
                icon="🏷️" title="Image du logo" subtitle="PNG, WebP ou SVG transparent"
                valueName={watermarkName} accentColor={accent}
                onPick={() => watermarkInputRef.current.click()}
                onClear={onClearWatermark}
              />
              {config.watermarkEnabled && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <Slider accentColor={accent} lbl="Taille" value={config.watermarkSize ?? 120} min={30} max={400} step={10} suffix="px"
                    onChange={e => set('watermarkSize', parseFloat(e.target.value))} />
                  <Slider accentColor={accent} lbl="Opacité" value={Math.round((config.watermarkOpacity ?? 0.8) * 100)} min={10} max={100} step={5} suffix="%"
                    onChange={e => set('watermarkOpacity', parseFloat(e.target.value) / 100)} />
                </div>
              )}
            </div>
          </>)}
        </>); })()}

        {/* ──────────────────────────────────── */}
        {/* TAB 3: VISUELS (Audio-réactif + Effets timeline + Réglages fins) */}
        {/* ──────────────────────────────────── */}
        {activeTab === 'visuels' && (<>
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Effets audio-réactifs</div>
            <Toggle accentColor={accent} label="Égaliseur circulaire" value={config.showEqualizer} onChange={v => set('showEqualizer', v)} />
            {config.showEqualizer && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7, paddingLeft: 10 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
                  {[
                    { k: 'bars',         l: '📊 Barres' },
                    { k: 'wave',         l: '🌊 Onde Bass' },
                    { k: 'oscilloscope', l: '〰️ Oscillo' },
                    { k: 'led-blocks',   l: '🟩 LED 8-Bit' },
                    { k: 'mirror',       l: '🪞 Miroir' },
                    { k: 'dots',         l: '✨ Étoiles' },
                  ].map(st => {
                    const active = (config.equalizerStyle || 'bars') === st.k;
                    return (
                      <button
                        key={st.k}
                        type="button"
                        onClick={() => set('equalizerStyle', st.k)}
                        style={{
                          padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 600, cursor: 'pointer',
                          border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                          background: active ? `${accent}20` : 'rgba(255,255,255,0.025)',
                          color: active ? accent : 'rgba(241,240,245,0.68)',
                        }}
                      >
                        {st.l}
                      </button>
                    );
                  })}
                </div>
                <Slider
                  accentColor={accent}
                  lbl="Punch / Réactivité aux beats"
                  value={Math.round((config.eqPunch ?? 1.0) * 100)}
                  min={50} max={200} step={10} suffix="%"
                  onChange={e => set('eqPunch', parseInt(e.target.value) / 100)}
                />
                <Toggle
                  accentColor={accent}
                  label="Faire tourner l’égaliseur avec le disque"
                  value={config.eqRotate !== false}
                  onChange={v => set('eqRotate', v)}
                />
              </div>
            )}
            <Toggle accentColor={accent} label="Halo organique (Blob)" value={config.showBlob} onChange={v => set('showBlob', v)} />
            <Toggle accentColor={accent} label="Particules flottantes" value={config.showParticles} onChange={v => set('showParticles', v)} />
            <Toggle accentColor={accent} label="Flash sur les beats" value={config.beatEffects !== false} onChange={v => set('beatEffects', v)} />
            {config.beatEffects !== false && (
              <div style={{ display: 'flex', gap: 8, paddingLeft: 10 }}>
                <Slider accentColor={accent} lbl="Sensibilité" value={Math.round((config.beatSensitivity ?? 1.2) * 10)} min={10} max={20} step={1} suffix=""
                  onChange={e => set('beatSensitivity', parseInt(e.target.value) / 10)} />
                <Slider accentColor={accent} lbl="Intensité" value={Math.round((config.beatIntensity ?? 1.0) * 10)} min={2} max={20} step={1} suffix=""
                  onChange={e => set('beatIntensity', parseInt(e.target.value) / 10)} />
              </div>
            )}
            <Toggle accentColor={accent} label="Effets auto sur chaque beat" value={config.beatSyncEffects || false} onChange={v => set('beatSyncEffects', v)} />
            {config.beatSyncEffects && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', paddingLeft: 10 }}>
                {['zoom', 'flash', 'glitch', 'shake'].map(t => {
                  const active = (config.beatSyncTypes || ['zoom']).includes(t);
                  return (
                    <button key={t} onClick={() => {
                      const types = config.beatSyncTypes || ['zoom'];
                      const next = active ? types.filter(x => x !== t) : [...types, t];
                      set('beatSyncTypes', next.length ? next : [t]);
                    }} style={{
                      padding: '4px 10px', borderRadius: 6, fontSize: 10, cursor: 'pointer',
                      border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                      background: active ? `${accent}22` : 'rgba(255,255,255,0.03)',
                      color: active ? accent : 'rgba(241,240,245,0.5)', fontFamily: "'Space Mono', monospace",
                    }}>{t}</button>
                  );
                })}
              </div>
            )}
            <Toggle accentColor={accent} label="Intro vinyle animée (glitch)" value={config.vinylIntro || false} onChange={v => set('vinylIntro', v)} />
            {config.vinylIntro && (
              <Slider accentColor={accent} lbl="Durée intro vinyle" value={config.vinylIntroDuration ?? 1.5} min={0.5} max={4} step={0.5} suffix="s"
                onChange={e => set('vinylIntroDuration', parseFloat(e.target.value))} />
            )}
            <Slider accentColor={accent} lbl="Vitesse de rotation du vinyle" value={Math.round((config.vinylSpeed ?? 1) * 100)} min={0} max={300} step={10} suffix="%"
              onChange={e => set('vinylSpeed', parseInt(e.target.value) / 100)} />
            <Toggle accentColor={accent} label="Tourner aussi la pochette au centre" value={config.rotateCover || false} onChange={v => set('rotateCover', v)} />
          </div>

          {/* Timed effects with "Current time" quick-fill */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Effets à un instant précis</div>
            {(config.effects || []).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {(config.effects || []).map((fx, i) => (
                  <div key={i} style={{
                    display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px',
                    background: 'rgba(255,255,255,0.03)', borderRadius: 7, border: '1px solid rgba(255,255,255,0.06)',
                  }}>
                    <span style={{ color: accent, fontWeight: 700, fontFamily: "'Space Mono', monospace", fontSize: 10 }}>{fx.time}s</span>
                    <span style={{ flex: 1, fontSize: 11.5, color: 'rgba(241,240,245,0.75)' }}>
                      {fx.type === 'flash' ? '⚡ Flash' : fx.type === 'glitch' ? '📺 Glitch' : fx.type === 'shake' ? '🫨 Secousse' : fx.type === 'invert' ? '🔄 Inversion' : '🔍 Zoom'}
                      {fx.duration ? ` (${fx.duration}s)` : ''}
                    </span>
                    <button onClick={() => {
                      const next = [...(config.effects || [])];
                      next.splice(i, 1);
                      set('effects', next);
                    }} style={{
                      width: 22, height: 22, borderRadius: 5, fontSize: 11,
                      background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.28)',
                      color: '#f87171', cursor: 'pointer',
                    }}>×</button>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Instant (s)</div>
                <input ref={fxTimeInputRef} type="number" min="0" step="0.1" defaultValue="5" style={{ ...inputStyle, padding: '6px 9px' }} />
              </div>
              <button
                type="button"
                title="Remplir avec la position actuelle de lecture"
                onClick={() => {
                  const t = Math.round((getCurrentAudioTime?.() || 0) * 10) / 10;
                  if (fxTimeInputRef.current) fxTimeInputRef.current.value = String(t);
                }}
                style={{
                  padding: '7px 9px', borderRadius: 8, fontSize: 10.5, fontWeight: 700, cursor: 'pointer',
                  border: `1px solid ${accent}45`, background: `${accent}18`, color: accent, whiteSpace: 'nowrap',
                }}
              >⏱ Maintenant</button>
              <div style={{ width: 72 }}>
                <div style={labelStyle}>Durée (s)</div>
                <input ref={fxDurInputRef} type="number" min="0.1" max="5" step="0.1" defaultValue="0.5" style={{ ...inputStyle, padding: '6px 9px' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {[
                { k: 'flash', l: '⚡ Flash' }, { k: 'glitch', l: '📺 Glitch' },
                { k: 'shake', l: '🫨 Secousse' }, { k: 'invert', l: '🔄 Inverser' }, { k: 'zoom', l: '🔍 Zoom' },
              ].map(fx => (
                <button key={fx.k} onClick={() => {
                  const t = Math.max(0, parseFloat(fxTimeInputRef.current?.value) || 0);
                  const d = Math.max(0.1, parseFloat(fxDurInputRef.current?.value) || 0.5);
                  const next = [...(config.effects || []), { type: fx.k, time: t, duration: d }].sort((a, b) => a.time - b.time);
                  set('effects', next);
                }} style={{
                  padding: '6px 9px', borderRadius: 7, fontSize: 10.5, fontWeight: 600,
                  border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.035)',
                  color: 'rgba(241,240,245,0.75)', cursor: 'pointer',
                }}>+ {fx.l}</button>
              ))}
            </div>
          </div>

          {/* B-roll Visual Inserts */}
          <div style={cardBlock}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={blockTitle(accent)}>Inserts visuels (B-roll)</div>
              <span style={{ fontSize: 10, color: 'rgba(241,240,245,0.4)', fontFamily: "'Space Mono', monospace" }}>
                {(config.brollInserts || []).length} actif{(config.brollInserts || []).length > 1 ? 's' : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => brollInputRef.current?.click()}
              style={{
                width: '100%', padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                border: `1px dashed ${accent}60`, background: `${accent}14`, color: accent,
                fontSize: 11.5, fontWeight: 700,
              }}
            >
              🎞️ + Ajouter une image ou vidéo B-roll
            </button>

            {(config.brollInserts || []).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {(config.brollInserts || []).map((ins) => (
                  <div key={ins.id} style={{
                    padding: '8px 9px', borderRadius: 8, background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.08)', display: 'flex', flexDirection: 'column', gap: 6,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 13 }}>{ins.type === 'video' ? '🎬' : '🖼️'}</span>
                      <span style={{
                        flex: 1, fontSize: 11, fontWeight: 600, color: '#f1f0f5',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }} title={ins.name}>{ins.name}</span>
                      <button
                        type="button"
                        onClick={() => onRemoveBroll?.(ins.id)}
                        style={{
                          width: 22, height: 22, borderRadius: 5, fontSize: 11, cursor: 'pointer',
                          background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)', color: '#f87171',
                        }}
                      >×</button>
                    </div>
                    <div style={{ display: 'flex', gap: 5, alignItems: 'flex-end' }}>
                      <div style={{ flex: 1 }}>
                        <div style={labelStyle}>Début (s)</div>
                        <input
                          type="number" min="0" step="0.1" value={ins.startTime ?? 0}
                          onChange={e => onUpdateBroll?.(ins.id, { startTime: Math.max(0, parseFloat(e.target.value) || 0) })}
                          style={{ ...inputStyle, padding: '5px 7px', fontSize: 11.5 }}
                        />
                      </div>
                      <button
                        type="button"
                        title="Placer au moment actuel de lecture"
                        onClick={() => {
                          const rel = Math.max(0, Math.round(((getCurrentAudioTime?.() || 0) - (config.exportStart || 0)) * 10) / 10);
                          onUpdateBroll?.(ins.id, { startTime: rel });
                        }}
                        style={{
                          padding: '6px 7px', borderRadius: 7, fontSize: 10, fontWeight: 700, cursor: 'pointer',
                          border: `1px solid ${accent}45`, background: `${accent}18`, color: accent,
                        }}
                      >⏱</button>
                      <div style={{ flex: 1 }}>
                        <div style={labelStyle}>Durée (s)</div>
                        <input
                          type="number" min="0.2" max="30" step="0.1" value={ins.duration ?? 2.5}
                          onChange={e => onUpdateBroll?.(ins.id, { duration: Math.max(0.2, parseFloat(e.target.value) || 2) })}
                          style={{ ...inputStyle, padding: '5px 7px', fontSize: 11.5 }}
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 5 }}>
                      {[{ k: 'card', l: '🃏 Cadre sur vinyle' }, { k: 'fullscreen', l: '🖥️ Plein écran' }].map(m => {
                        const active = (ins.mode || 'card') === m.k;
                        return (
                          <button
                            key={m.k}
                            type="button"
                            onClick={() => onUpdateBroll?.(ins.id, { mode: m.k })}
                            style={{
                              flex: 1, padding: '5px 4px', borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: 'pointer',
                              border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                              background: active ? `${accent}20` : 'rgba(255,255,255,0.025)',
                              color: active ? accent : 'rgba(241,240,245,0.6)',
                            }}
                          >{m.l}</button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Collapsible advanced fine-tuning sections */}
          <SubAccordion title="🌄 Réglages de l’arrière-plan" accentColor={accent} badge={bgDuration > 0 ? 'Vidéo' : undefined}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Flou" value={config.bgBlur ?? 60} min={0} max={120} step={5} suffix="px"
                onChange={e => set('bgBlur', parseInt(e.target.value))} />
              <Slider accentColor={accent} lbl="Luminosité" value={Math.round((config.bgBrightness ?? 0.3) * 100)} min={5} max={100} step={5} suffix="%"
                onChange={e => set('bgBrightness', parseInt(e.target.value) / 100)} />
            </div>
            <Slider accentColor={accent} lbl="Zoom" value={Math.round((config.bgZoom ?? 1) * 100)} min={50} max={300} step={5} suffix="%"
              onChange={e => set('bgZoom', parseInt(e.target.value) / 100)} />
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Décalage X" value={config.bgPanX ?? 0} min={-500} max={500} step={10} suffix="px"
                onChange={e => set('bgPanX', parseInt(e.target.value))} />
              <Slider accentColor={accent} lbl="Décalage Y" value={config.bgPanY ?? 0} min={-500} max={500} step={10} suffix="px"
                onChange={e => set('bgPanY', parseInt(e.target.value))} />
            </div>
            {bgDuration > 0 && (config.bgMode || 'file') === 'file' && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={labelStyle}>Boucle vidéo arrière-plan</span>
                  <span style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)', fontFamily: "'Space Mono', monospace" }}>
                    {fmtSec(config.bgTrimStart ?? 0)} → {fmtSec(config.bgTrimEnd ?? bgDuration)}
                  </span>
                </div>
                <WaveformScrubber waveformData={null} duration={bgDuration}
                  start={config.bgTrimStart ?? 0} end={config.bgTrimEnd ?? bgDuration} accentColor={accent}
                  onChange={({ start, end }) => onConfigChange(prev => ({ ...prev, bgTrimStart: start, bgTrimEnd: end }))} />
              </div>
            )}
          </SubAccordion>

          <SubAccordion title="🎮 Réglages de la vidéo Gameplay" accentColor={accent} badge={gameplayName ? 'Actif' : undefined}>
            <Toggle accentColor={accent} label="Afficher la fenêtre Gameplay" value={config.showGameplay} onChange={v => set('showGameplay', v)} />
            <Toggle accentColor={accent} label="Bordure lumineuse (Glow)" value={config.gameplayGlow !== false} onChange={v => set('gameplayGlow', v)} />
            {config.gameplayGlow !== false && (
              <Slider accentColor={accent} lbl="Intensité glow" value={config.gameplayGlowSize ?? 16} min={0} max={40} step={2} suffix="px"
                onChange={e => set('gameplayGlowSize', parseInt(e.target.value))} />
            )}
            <Slider accentColor={accent} lbl="Zoom gameplay" value={Math.round((config.gameplayZoom ?? 1) * 100)} min={50} max={300} step={5} suffix="%"
              onChange={e => set('gameplayZoom', parseInt(e.target.value) / 100)} />
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Pan X" value={config.gameplayPanX ?? 0} min={-200} max={200} step={5} suffix="px"
                onChange={e => set('gameplayPanX', parseInt(e.target.value))} />
              <Slider accentColor={accent} lbl="Pan Y" value={config.gameplayPanY ?? 0} min={-200} max={200} step={5} suffix="px"
                onChange={e => set('gameplayPanY', parseInt(e.target.value))} />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Luminosité" value={Math.round((config.gameplayBrightness ?? 1) * 100)} min={20} max={200} step={5} suffix="%"
                onChange={e => set('gameplayBrightness', parseInt(e.target.value) / 100)} />
              <Slider accentColor={accent} lbl="Contraste" value={Math.round((config.gameplayContrast ?? 1) * 100)} min={20} max={200} step={5} suffix="%"
                onChange={e => set('gameplayContrast', parseInt(e.target.value) / 100)} />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Saturation" value={Math.round((config.gameplaySaturation ?? 1) * 100)} min={0} max={300} step={5} suffix="%"
                onChange={e => set('gameplaySaturation', parseInt(e.target.value) / 100)} />
              <Slider accentColor={accent} lbl="Teinte" value={config.gameplayHue ?? 0} min={-180} max={180} step={5} suffix="°"
                onChange={e => set('gameplayHue', parseInt(e.target.value))} />
            </div>
            {gameplayDuration > 0 && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={labelStyle}>Boucle vidéo gameplay</span>
                  <span style={{ fontSize: 10, color: 'rgba(241,240,245,0.45)', fontFamily: "'Space Mono', monospace" }}>
                    {fmtSec(config.gameplayTrimStart ?? 0)} → {fmtSec(config.gameplayTrimEnd ?? gameplayDuration)}
                  </span>
                </div>
                <WaveformScrubber waveformData={null} duration={gameplayDuration}
                  start={config.gameplayTrimStart ?? 0} end={config.gameplayTrimEnd ?? gameplayDuration} accentColor={accent}
                  onChange={({ start, end }) => onConfigChange(prev => ({ ...prev, gameplayTrimStart: start, gameplayTrimEnd: end }))} />
              </div>
            )}
          </SubAccordion>

          <SubAccordion title="📐 Positions & recadrage précis" accentColor={accent}>
            <div style={{ fontSize: 10.5, color: 'rgba(241,240,245,0.45)', lineHeight: 1.35 }}>
              💡 Astuce : tu peux aussi déplacer le vinyle, la carte et le logo directement à la souris sur l’aperçu.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Rayon vinyle" value={config.vinylRadius || 340} min={150} max={450} step={5} suffix="px"
                onChange={e => set('vinylRadius', parseInt(e.target.value))} />
              <Slider accentColor={accent} lbl="Taille label" value={Math.round((config.labelRatio || 0.36) * 100)} min={20} max={60} step={1} suffix="%"
                onChange={e => set('labelRatio', parseInt(e.target.value) / 100)} />
            </div>
            <Slider accentColor={accent} lbl="Zoom pochette" value={Math.round((config.coverZoom ?? 1) * 100)} min={50} max={300} step={5} suffix="%"
              onChange={e => set('coverZoom', parseInt(e.target.value) / 100)} />
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Pochette X" value={config.coverPanX ?? 0} min={-200} max={200} step={5} suffix="px"
                onChange={e => set('coverPanX', parseInt(e.target.value))} />
              <Slider accentColor={accent} lbl="Pochette Y" value={config.coverPanY ?? 0} min={-200} max={200} step={5} suffix="px"
                onChange={e => set('coverPanY', parseInt(e.target.value))} />
            </div>
            <Slider accentColor={accent} lbl="Hauteur carte" value={config.cardHeight || 340} min={100} max={600} step={10} suffix="px"
              onChange={e => set('cardHeight', parseInt(e.target.value))} />
          </SubAccordion>
        </>)}

        {/* ──────────────────────────────────── */}
        {/* TAB 4: HOOK (Intro + Voix TTS + Sous-titres / Anecdotes) */}
        {/* ──────────────────────────────────── */}
        {activeTab === 'hook' && (<>
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Intro d’accroche (Hook)</div>
            <Toggle accentColor={accent} label="Activer le Hook d’intro" value={config.showHookIntro || false} onChange={v => set('showHookIntro', v)}
              hint="Écran d’accroche dans les premières secondes avant la carte" />

            {config.showHookIntro && (<>
              <div style={{ display: 'flex', gap: 8 }}>
                <Slider accentColor={accent} lbl="Durée" value={config.hookDuration || 5} min={2} max={12} step={0.5} suffix="s"
                  onChange={e => set('hookDuration', parseFloat(e.target.value))} />
                <Slider accentColor={accent} lbl="Voile haut" value={Math.round((config.hookOverlayOpacity ?? 0.35) * 100)} min={0} max={100} step={5} suffix="%"
                  onChange={e => set('hookOverlayOpacity', parseInt(e.target.value) / 100)} />
              </div>

              <Toggle accentColor={accent} label="✍️ Phrase d’accroche" value={config.showHookText !== false} onChange={v => set('showHookText', v)} />
              {config.showHookText !== false && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <textarea style={textareaStyle} rows={2} value={config.hookText || 'You forgot this masterpiece...'}
                    onChange={e => set('hookText', e.target.value)} placeholder="Ex : You forgot this masterpiece..." />
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={() => set('hookText', randomHook(config.hookText))} style={{
                      flex: 1, padding: '6px 0', borderRadius: 6, cursor: 'pointer',
                      border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(255,255,255,0.04)',
                      color: 'rgba(241,240,245,0.75)', fontSize: 10.5, fontWeight: 600,
                    }}>🎲 Aléatoire (gratuit)</button>
                    <button onClick={onGenerateHooks} disabled={hookSuggestLoading} style={{
                      flex: 1, padding: '6px 0', borderRadius: 6, cursor: hookSuggestLoading ? 'wait' : 'pointer',
                      border: `1px solid ${accent}45`, background: `${accent}18`, color: accent, fontSize: 10.5, fontWeight: 700,
                    }}>{hookSuggestLoading ? '⏳ Génération…' : '✨ Idées IA'}</button>
                  </div>
                  {hookSuggestError && <div style={{ fontSize: 10.5, color: '#f87171' }}>{hookSuggestError}</div>}
                  {hookSuggestions && hookSuggestions.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {hookSuggestions.map((h, i) => (
                        <button key={i} onClick={() => onPickHook(h)} style={{
                          textAlign: 'left', padding: '6px 9px', borderRadius: 6, cursor: 'pointer',
                          border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)',
                          color: 'rgba(241,240,245,0.8)', fontSize: 11,
                        }}>{h}</button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div>
                <div style={labelStyle}>Animation du Hook</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                  {[
                    { k: 'typewriter', l: '⌨️ Machine à écrire' },
                    { k: 'pop',        l: '💥 Pop mot-à-mot' },
                    { k: 'slam',       l: '⚡ Impact Slam' },
                    { k: 'glitch',     l: '👾 Décodage Glitch' },
                  ].map(a => {
                    const active = (config.hookAnimStyle || 'typewriter') === a.k;
                    return (
                      <button
                        key={a.k}
                        type="button"
                        onClick={() => set('hookAnimStyle', a.k)}
                        style={{
                          padding: '6px 6px', borderRadius: 7, fontSize: 10.5, fontWeight: active ? 700 : 500, cursor: 'pointer',
                          border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                          background: active ? `${accent}20` : 'rgba(255,255,255,0.025)',
                          color: active ? '#ffffff' : 'rgba(241,240,245,0.68)',
                        }}
                      >
                        {a.l}
                      </button>
                    );
                  })}
                </div>
              </div>
              <Slider accentColor={accent} lbl="Taille du texte" value={config.hookTextFontSize ?? 58} min={24} max={96} step={2} suffix="px"
                onChange={e => set('hookTextFontSize', parseInt(e.target.value))} />
            </>)}
          </div>

          {/* Voiceover ElevenLabs / TTS + FFmpeg sidechain auto-ducking (always available) */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Voix off (ElevenLabs / TTS)</div>
            <Toggle accentColor={accent} label="Activer la voix off" value={config.hookTTS || false} onChange={v => set('hookTTS', v)}
              hint="Auto-ducking FFmpeg (-12 à -15 dB quand la voix parle)" />

            {config.hookTTS && (<>
              <div>
                <div style={labelStyle}>Texte lu par la voix off</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
                  {[
                    { k: 'hook', l: 'Hook' },
                    { k: 'subtitles', l: 'Sous-titres' },
                    { k: 'both', l: 'Les deux' },
                  ].map(sc => {
                    const active = (config.ttsScope || 'hook') === sc.k;
                    return (
                      <button key={sc.k} type="button" onClick={() => set('ttsScope', sc.k)} style={{
                        padding: '5px 3px', borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: 'pointer',
                        border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                        background: active ? `${accent}20` : 'rgba(255,255,255,0.025)',
                        color: active ? accent : 'rgba(241,240,245,0.6)',
                      }}>{sc.l}</button>
                    );
                  })}
                </div>
              </div>

              <Toggle
                accentColor={accent}
                label="Synchroniser les sous-titres sur la voix"
                value={config.syncSubtitlesToVoice !== false}
                onChange={v => set('syncSubtitlesToVoice', v)}
                hint="Calage mot-à-mot exact via timestamps ElevenLabs"
              />

              <Slider
                accentColor={accent}
                lbl="Volume de la voix"
                value={Math.round((config.voiceVolume ?? 1.4) * 100)}
                min={50} max={300} step={5} suffix="%"
                onChange={e => set('voiceVolume', parseInt(e.target.value, 10) / 100)}
              />
              <Toggle
                accentColor={accent}
                label="Boost clarté voix (anti-saturation)"
                value={config.voiceBoost !== false}
                onChange={v => set('voiceBoost', v)}
                hint="Égalise les syllabes douces + limiteur propre en aperçu et export"
              />

              <Toggle
                accentColor={accent}
                label="Auto-ducking musique (FFmpeg)"
                value={config.autoDucking !== false}
                onChange={v => set('autoDucking', v)}
                hint="Baisse la musique pendant la voix, remonte sur le drop"
              />
              {config.autoDucking !== false && (
                <Slider
                  accentColor={accent}
                  lbl="Atténuation musique"
                  value={config.duckingDb ?? -14}
                  min={-24} max={-6} step={1} suffix=" dB"
                  onChange={e => set('duckingDb', parseInt(e.target.value))}
                />
              )}

              <div style={{ display: 'flex', gap: 6 }}>
                {[{ k: 'elevenlabs', l: '⚡ ElevenLabs (Exporté)' }, { k: 'system', l: '🖥 Système (Aperçu)' }].map(p => {
                  const active = (config.hookTTSProvider || 'elevenlabs') === p.k;
                  return (
                    <button key={p.k} onClick={() => set('hookTTSProvider', p.k)} style={{
                      flex: 1, padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 600, cursor: 'pointer',
                      border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                      background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                      color: active ? accent : 'rgba(241,240,245,0.55)',
                    }}>{p.l}</button>
                  );
                })}
              </div>

              {(config.hookTTSProvider || 'elevenlabs') === 'system' ? (<>
                  <div style={{ fontSize: 10, color: '#fde68a', lineHeight: 1.35 }}>
                    ⚠️ La voix système fonctionne en prévisualisation mais n’est pas enregistrée dans le MP4 (choisis ElevenLabs pour l’export).
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Slider accentColor={accent} lbl="Vitesse" value={config.hookTTSRate ?? 0.9} min={0.5} max={2} step={0.1} suffix="×"
                      onChange={e => set('hookTTSRate', parseFloat(e.target.value))} />
                    <Slider accentColor={accent} lbl="Hauteur" value={config.hookTTSPitch ?? 1.0} min={0.5} max={2} step={0.1} suffix=""
                      onChange={e => set('hookTTSPitch', parseFloat(e.target.value))} />
                  </div>
                  {ttsVoices.length > 0 && (
                    <select value={config.hookTTSVoice || ''} onChange={e => set('hookTTSVoice', e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
                      <option value="">Voix par défaut</option>
                      {ttsVoices.map(v => <option key={v.name} value={v.name}>{v.name} ({v.lang})</option>)}
                    </select>
                  )}
                  <button onClick={() => {
                    window.speechSynthesis.cancel();
                    const utt = new SpeechSynthesisUtterance(config.hookText || 'You forgot this masterpiece...');
                    utt.rate = config.hookTTSRate ?? 0.9;
                    utt.pitch = config.hookTTSPitch ?? 1.0;
                    if (config.hookTTSVoice) {
                      const match = window.speechSynthesis.getVoices().find(v => v.name === config.hookTTSVoice);
                      if (match) utt.voice = match;
                    }
                    window.speechSynthesis.speak(utt);
                  }} style={{
                    padding: '6px 0', borderRadius: 7, background: `${accent}18`,
                    border: `1px solid ${accent}45`, color: accent, fontSize: 11, fontWeight: 600, cursor: 'pointer',
                  }}>▶ Écouter un aperçu</button>
                </>) : (<>
                  {!(config.elevenLabsKey || '').trim() ? (
                    <button onClick={onOpenApiKeys} style={{
                      padding: '8px', borderRadius: 7, background: 'rgba(251,191,36,0.12)',
                      border: '1px solid rgba(251,191,36,0.4)', color: '#fde68a', fontSize: 11, fontWeight: 600, cursor: 'pointer',
                    }}>⚙ Configurer ta clé API ElevenLabs</button>
                  ) : (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button onClick={() => fetchElVoices(config.elevenLabsKey)} style={{
                        flex: 1, padding: '6px 10px', borderRadius: 7, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                        border: `1px solid ${accent}45`, background: `${accent}18`, color: accent,
                      }}>{elVoicesLoading ? '⏳ Chargement…' : '🔄 Charger mes voix ElevenLabs'}</button>
                    </div>
                  )}
                  {elVoicesError && <div style={{ fontSize: 10.5, color: '#f87171' }}>{elVoicesError}</div>}
                  {elVoices.length > 0 && (
                    <select value={config.hookTTSVoiceId || ''} onChange={e => set('hookTTSVoiceId', e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
                      <option value="">-- Choisir une voix --</option>
                      {elVoices.map(v => <option key={v.voice_id} value={v.voice_id}>{v.name}</option>)}
                    </select>
                  )}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Slider accentColor={accent} lbl="Stabilité" value={Math.round((config.hookTTSStability ?? 0.5) * 100)} min={0} max={100} step={5} suffix="%"
                      onChange={e => set('hookTTSStability', parseInt(e.target.value) / 100)} />
                    <Slider accentColor={accent} lbl="Clarté" value={Math.round((config.hookTTSSimilarity ?? 0.75) * 100)} min={0} max={100} step={5} suffix="%"
                      onChange={e => set('hookTTSSimilarity', parseInt(e.target.value) / 100)} />
                  </div>
                  <button onClick={async () => {
                    if (!config.elevenLabsKey || !config.hookTTSVoiceId) return;
                    setElPreviewLoading(true);
                    const url = await onGenerateElevenLabs();
                    setElPreviewLoading(false);
                    if (url) {
                      const a = new Audio(url);
                      try {
                        const ac = new (window.AudioContext || window.webkitAudioContext)();
                        const src = ac.createMediaElementSource(a);
                        const g = ac.createGain();
                        g.gain.value = (config.voiceVolume ?? 1.4) * (config.voiceBoost !== false ? 1.18 : 1.0);
                        const lim = ac.createDynamicsCompressor();
                        lim.threshold.value = -1.5; lim.ratio.value = 20;
                        src.connect(g); g.connect(lim); lim.connect(ac.destination);
                        a.addEventListener('ended', () => ac.close().catch(() => {}), { once: true });
                      } catch (_) {}
                      a.play().catch(() => {});
                    }
                  }} style={{
                    padding: '7px 0', borderRadius: 7, background: `${accent}20`,
                    border: `1px solid ${accent}55`, color: accent, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                  }}>{elPreviewLoading ? '⏳ Génération & synchro…' : '⚡ Générer, synchroniser & écouter'}</button>
                  {ttsSync && ttsSync.subLines?.length > 0 && (
                    <div style={{
                      fontSize: 10, color: '#4ade80', background: 'rgba(74,222,128,0.1)',
                      border: '1px solid rgba(74,222,128,0.3)', borderRadius: 6, padding: '5px 8px',
                    }}>
                      ✓ Synchro mot-à-mot prête ({ttsSync.subLines.length} ligne{ttsSync.subLines.length > 1 ? 's' : ''}, {ttsSync.speechDuration.toFixed(1)}s)
                    </div>
                  )}
                  {hookTTSError && <div style={{ fontSize: 10.5, color: '#f87171' }}>{hookTTSError}</div>}
                </>)}
              </>)}
            </div>

          {/* Independent CapCut subtitles — available with OR without Hook Intro */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Sous-titres dynamiques / Anecdotes</div>
            <Toggle accentColor={accent} label="Activer les sous-titres" value={config.afterHookEnabled || false} onChange={v => set('afterHookEnabled', v)}
              hint="Fonctionne avec ou sans Hook d’intro" />
            {config.afterHookEnabled && (<>
              {voiceSyncActive && (
                <div style={{
                  fontSize: 10.5, color: '#4ade80', background: 'rgba(74,222,128,0.1)',
                  border: '1px solid rgba(74,222,128,0.3)', borderRadius: 7, padding: '6px 9px', lineHeight: 1.35,
                }}>
                  🎙️ <strong>Synchro mot-à-mot ElevenLabs active</strong> : chaque mot s’allume exactement quand la voix le prononce ({exportTiming.sub.speakSpan.toFixed(1)}s + {exportTiming.sub.endPadding.toFixed(2)}s de marge).
                </div>
              )}
              <button onClick={onGenerateAnecdotes} disabled={anecdotesLoading} style={{
                padding: '7px 0', borderRadius: 7, cursor: anecdotesLoading ? 'wait' : 'pointer',
                border: `1px solid ${accent}45`, background: `${accent}18`, color: accent, fontSize: 11, fontWeight: 700,
              }}>{anecdotesLoading ? '⏳ Génération…' : '✨ Générer des anecdotes sur le jeu (IA)'}</button>
              {anecdotesError && <div style={{ fontSize: 10.5, color: '#f87171' }}>{anecdotesError}</div>}

              {config.showHookIntro && (
                <Toggle
                  accentColor={accent}
                  label="Démarrer juste après le hook"
                  value={config.afterHookAutoStart !== false}
                  onChange={v => set('afterHookAutoStart', v)}
                />
              )}

              {(!config.showHookIntro || config.afterHookAutoStart === false) && (
                <Slider
                  accentColor={accent}
                  lbl="Départ"
                  value={config.afterHookStart ?? 0.5}
                  min={0}
                  max={Math.max(15, exportDurSec - 1)}
                  step={0.5}
                  suffix="s"
                  onChange={e => set('afterHookStart', parseFloat(e.target.value))}
                />
              )}

              <div style={{ display: 'flex', gap: 8 }}>
                <Slider accentColor={accent} lbl="Durée de base" value={config.afterHookDuration ?? 4} min={1} max={30} step={0.5} suffix="s"
                  onChange={e => set('afterHookDuration', parseFloat(e.target.value))} />
                <Slider accentColor={accent} lbl="Taille" value={config.afterHookFontSize ?? 44} min={20} max={90} step={2} suffix="px"
                  onChange={e => set('afterHookFontSize', parseFloat(e.target.value))} />
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <Slider
                  accentColor={accent}
                  lbl="Vitesse mots"
                  value={Math.round((config.afterHookSpeed ?? 1.25) * 100)}
                  min={75} max={200} step={5} suffix="%"
                  onChange={e => set('afterHookSpeed', parseInt(e.target.value) / 100)}
                />
                <Slider
                  accentColor={accent}
                  lbl="Marge fin"
                  value={config.afterHookEndPadding ?? 1.35}
                  min={0} max={2.5} step={0.15} suffix="s"
                  onChange={e => set('afterHookEndPadding', parseFloat(e.target.value))}
                />
              </div>

                {/* CapCut animation style */}
                <div>
                  <div style={labelStyle}>Style d’animation</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    {[
                      { k: 'capcut',  l: '⚡ CapCut Pop'     },
                      { k: 'karaoke', l: '🟨 Pilule mot'     },
                      { k: 'bounce',  l: '💥 Pop progressif' },
                      { k: 'classic', l: '▭ Boîte classique' },
                    ].map(st => {
                      const active = (config.afterHookStyle || 'capcut') === st.k;
                      return (
                        <button key={st.k} type="button" onClick={() => set('afterHookStyle', st.k)} style={{
                          padding: '6px 5px', borderRadius: 7, fontSize: 10.5, fontWeight: 600, cursor: 'pointer',
                          border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                          background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                          color: active ? accent : 'rgba(241,240,245,0.6)',
                        }}>{st.l}</button>
                      );
                    })}
                  </div>
                </div>

                <Toggle accentColor={accent} label="Texte en MAJUSCULES" value={Boolean(config.afterHookUppercase)}
                  onChange={v => set('afterHookUppercase', v)} />

                {/* Active word highlight color */}
                <div>
                  <div style={labelStyle}>Couleur du mot actif</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => set('afterHookHighlightColor', '')}
                      style={{
                        padding: '4px 8px', borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: 'pointer',
                        border: !config.afterHookHighlightColor ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.1)',
                        background: !config.afterHookHighlightColor ? `${accent}22` : 'rgba(255,255,255,0.03)',
                        color: !config.afterHookHighlightColor ? accent : 'rgba(241,240,245,0.55)',
                      }}
                    >Accent</button>
                    {['#facc15', '#22d3ee', '#4ade80', '#f472b6'].map(hex => {
                      const active = (config.afterHookHighlightColor || '').toLowerCase() === hex;
                      return (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => set('afterHookHighlightColor', hex)}
                          title={hex}
                          style={{
                            width: 22, height: 22, borderRadius: '50%', background: hex, cursor: 'pointer',
                            border: active ? '2px solid #ffffff' : '1.5px solid rgba(255,255,255,0.25)',
                            boxShadow: active ? `0 0 8px ${hex}` : 'none',
                          }}
                        />
                      );
                    })}
                    <input
                      type="color"
                      title="Couleur personnalisée"
                      value={toHex6(config.afterHookHighlightColor || accent, accent)}
                      onChange={e => set('afterHookHighlightColor', e.target.value)}
                      style={{ ...colorInputStyle, width: 26, height: 24, marginLeft: 'auto' }}
                    />
                  </div>
                </div>

                <select value={config.afterHookFont || "'Outfit', sans-serif"} onChange={e => set('afterHookFont', e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
                  {FONTS.map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
                </select>
                {(config.afterHookLines || ['']).map((line, i) => {
                  const lines = config.afterHookLines || [''];
                  return (
                    <div key={i} style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                      <input style={{ ...inputStyle, flex: 1 }} value={line}
                        onChange={e => { const next = [...lines]; next[i] = e.target.value; set('afterHookLines', next); }}
                        placeholder={`Ligne ${i + 1}…`} />
                      {lines.length > 1 && (
                        <button onClick={() => set('afterHookLines', lines.filter((_, j) => j !== i))} style={{
                          width: 24, height: 24, borderRadius: 6, background: 'rgba(239,68,68,0.14)',
                          border: '1px solid rgba(239,68,68,0.3)', color: '#f87171', cursor: 'pointer', flexShrink: 0,
                        }}>×</button>
                      )}
                    </div>
                  );
                })}
              <button onClick={() => set('afterHookLines', [...(config.afterHookLines || ['']), ''])} style={{
                padding: '5px 0', borderRadius: 6, background: `${accent}12`,
                border: `1px dashed ${accent}45`, color: 'rgba(241,240,245,0.6)', fontSize: 10.5, cursor: 'pointer',
              }}>+ Ajouter une ligne</button>
            </>)}
          </div>

          {/* Final Question / CTA block (last 2s of video) */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Question finale / CTA</div>
            <textarea
              style={textareaStyle}
              rows={2}
              value={config.outroCtaText || ''}
              onChange={e => set('outroCtaText', e.target.value)}
              placeholder="Laisse vide pour désactiver. Ex : Tu reconnais ce jeu ? Dis-le en commentaire 👇"
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {[
                'Tu reconnais ce jeu ? 👇',
                'Quelle OST tu veux ensuite ? 🎵',
                'Note cette OST sur 10 ! 🔥',
                'Ton meilleur souvenir sur ce jeu ? 💬',
              ].map((preset, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => set('outroCtaText', preset)}
                  style={{
                    padding: '4px 7px', borderRadius: 6, fontSize: 10, cursor: 'pointer',
                    border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)',
                    color: 'rgba(241,240,245,0.72)',
                  }}
                >{preset}</button>
              ))}
            </div>
            {(config.outroCtaText || '').trim() && (
              <>
                <Slider
                  accentColor={accent}
                  lbl="Durée d’affichage en fin de vidéo"
                  value={config.outroCtaDuration ?? 2.0}
                  min={1.5} max={4.0} step={0.5} suffix="s"
                  onChange={e => set('outroCtaDuration', parseFloat(e.target.value))}
                />
                {exportTiming.extendedBy > 0.05 && (
                  <div style={{ fontSize: 10, color: '#4ade80', lineHeight: 1.35 }}>
                    ✓ Durée totale étendue automatiquement à {exportTiming.effectiveDuration.toFixed(1)}s (+{exportTiming.extendedBy.toFixed(1)}s) pour ne rien couper.
                  </div>
                )}
              </>
            )}
          </div>
        </>)}

        {/* ──────────────────────────────────── */}
        {/* TAB 5: MINIATURE 9:16 (Mode non destructif, Titre, Pilule, Stickers, Export) */}
        {/* ──────────────────────────────────── */}
        {activeTab === 'thumbnail' && (<>
          {/* Scene Freeze & Safe Zone */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Aperçu & gel de scène</div>
            <div style={{ fontSize: 10.5, color: 'rgba(241,240,245,0.48)', lineHeight: 1.4 }}>
              Non destructif : les sous-titres CapCut, le hook vidéo et le CTA de fin sont masqués automatiquement sans modifier ta vidéo.
            </div>
            <Toggle
              accentColor={accent}
              label="Aperçu Mode Miniature"
              value={Boolean(thumbnailMode)}
              onChange={v => onSetThumbnailMode?.(v)}
            />
            <Toggle
              accentColor={accent}
              label="Guide Safe Zone 2:3"
              hint="Cadre central grille YouTube Shorts / recherche"
              value={safeZoneMode === 'thumb'}
              onChange={v => onSetSafeZoneMode?.(v ? 'thumb' : null)}
            />
            <Toggle
              accentColor={accent}
              label="Retirer la carte info & gameplay"
              hint="Supprime nom du jeu + vidéo gameplay pour libérer le bas"
              value={Boolean(thumb.hideCard)}
              onChange={v => setThumb('hideCard', v)}
            />

            <div>
              <div style={labelStyle}>Mise en page rapide (1 clic)</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                {[
                  {
                    l: '⬇ Titre en bas',
                    title: 'Retire la carte info/gameplay et place le titre + badge à sa place en bas (zone 2:3)',
                    active: Boolean(thumb.hideCard) && (thumb.titleY ?? 265) >= 1100,
                    apply: () => onConfigChange(prev => ({
                      ...prev,
                      thumbnail: {
                        ...mergeThumbnailConfig(prev.thumbnail),
                        hideCard: true,
                        vinylOffsetY: 80,
                        titleX: 540,
                        titleY: 1445,
                        badgeX: 540,
                        badgeY: 1630,
                      },
                    })),
                  },
                  {
                    l: '⬆ Titre + carte',
                    title: 'Garde la carte info/gameplay en bas et place le titre + badge en haut',
                    active: !thumb.hideCard && (thumb.titleY ?? 265) < 700,
                    apply: () => onConfigChange(prev => ({
                      ...prev,
                      thumbnail: {
                        ...mergeThumbnailConfig(prev.thumbnail),
                        hideCard: false,
                        vinylOffsetY: 220,
                        titleX: 540,
                        titleY: 255,
                        badgeX: 540,
                        badgeY: 410,
                      },
                    })),
                  },
                  {
                    l: '✨ Haut & Bas',
                    title: 'Retire la carte info/gameplay : titre au-dessus du vinyle, badge en dessous',
                    active: Boolean(thumb.hideCard) && (thumb.titleY ?? 265) < 700 && (thumb.badgeY ?? 435) >= 1100,
                    apply: () => onConfigChange(prev => ({
                      ...prev,
                      thumbnail: {
                        ...mergeThumbnailConfig(prev.thumbnail),
                        hideCard: true,
                        vinylOffsetY: 260,
                        titleX: 540,
                        titleY: 265,
                        badgeX: 540,
                        badgeY: 1550,
                      },
                    })),
                  },
                ].map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    title={preset.title}
                    onClick={preset.apply}
                    style={{
                      padding: '6px 4px', borderRadius: 7, fontSize: 10, fontWeight: 700, cursor: 'pointer',
                      border: preset.active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.09)',
                      background: preset.active ? `${accent}22` : 'rgba(255,255,255,0.03)',
                      color: preset.active ? accent : 'rgba(241,240,245,0.7)',
                    }}
                  >{preset.l}</button>
                ))}
              </div>
            </div>

            <div>
              <div style={labelStyle}>Égaliseur figé sur</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {[
                  { k: 'simulated', l: '⚡ Pic de basse simulé' },
                  { k: 'timestamp', l: '⏱ Timestamp audio' },
                ].map(m => {
                  const active = (thumb.freezeMode || 'simulated') === m.k;
                  return (
                    <button key={m.k} type="button" onClick={() => setThumb('freezeMode', m.k)} style={{
                      flex: 1, padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 600, cursor: 'pointer',
                      border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                      background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                      color: active ? accent : 'rgba(241,240,245,0.58)',
                    }}>{m.l}</button>
                  );
                })}
              </div>
            </div>

            {(thumb.freezeMode || 'simulated') === 'simulated' ? (
              <>
                <Slider
                  accentColor={accent}
                  lbl="Intensité du pic EQ"
                  value={Math.round((thumb.eqIntensity ?? 0.85) * 100)}
                  min={25} max={140} step={5} suffix="%"
                  onChange={e => setThumb('eqIntensity', parseInt(e.target.value, 10) / 100)}
                />
                <div style={{ display: 'flex', gap: 4 }}>
                  {[1, 2, 3, 4, 5].map(seed => {
                    const active = (thumb.eqSeed ?? 1) === seed;
                    return (
                      <button key={seed} type="button" onClick={() => setThumb('eqSeed', seed)} style={{
                        flex: 1, padding: '4px 0', borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: 'pointer',
                        fontFamily: "'Space Mono', monospace",
                        border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                        background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                        color: active ? accent : 'rgba(241,240,245,0.5)',
                      }}>Pic {seed}</button>
                    );
                  })}
                </div>
              </>
            ) : (
              <>
                <Slider
                  accentColor={accent}
                  lbl="Instant de la piste"
                  value={Number((typeof thumb.timestamp === 'number' ? thumb.timestamp : (config.exportStart || 0)).toFixed(1))}
                  min={0}
                  max={Math.max(1, audioDuration || 30)}
                  step={0.1}
                  suffix="s"
                  onChange={e => setThumb('timestamp', parseFloat(e.target.value))}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    disabled={!waveformData}
                    onClick={() => onPickThumbHighlight?.()}
                    style={{
                      flex: 1, padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 700,
                      cursor: waveformData ? 'pointer' : 'not-allowed', opacity: waveformData ? 1 : 0.4,
                      border: `1px solid ${accent}45`, background: `${accent}18`, color: accent,
                    }}
                  >🎯 Meilleur passage</button>
                  <button
                    type="button"
                    disabled={!audioDuration}
                    onClick={() => {
                      const t = Math.round((getCurrentAudioTime?.() || 0) * 10) / 10;
                      setThumb('timestamp', t);
                      onSampleThumbTimestamp?.(t);
                    }}
                    style={{
                      flex: 1, padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 600,
                      cursor: audioDuration ? 'pointer' : 'not-allowed', opacity: audioDuration ? 1 : 0.4,
                      border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(255,255,255,0.04)',
                      color: 'rgba(241,240,245,0.75)',
                    }}
                  >⏱ Instant actuel</button>
                </div>
                {thumbSampling && (
                  <div style={{ fontSize: 10, color: accent, fontFamily: "'Space Mono', monospace" }}>
                    ⏳ Échantillonnage du spectre audio…
                  </div>
                )}
              </>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <Slider
                accentColor={accent}
                lbl="Angle disque"
                value={thumb.discAngle ?? 0}
                min={-180} max={180} step={5} suffix="°"
                onChange={e => setThumb('discAngle', parseInt(e.target.value, 10))}
              />
              <Slider
                accentColor={accent}
                lbl="Vinyle ↕"
                value={thumb.vinylOffsetY ?? 0}
                min={-300} max={300} step={5} suffix="px"
                onChange={e => setThumb('vinylOffsetY', parseInt(e.target.value, 10))}
              />
            </div>
          </div>

          {/* Giant Hook Title */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Titre Hook géant</div>
            <Toggle
              accentColor={accent}
              label="Afficher le titre Hook"
              value={thumb.titleEnabled !== false}
              onChange={v => setThumb('titleEnabled', v)}
            />
            {thumb.titleEnabled !== false && (<>
              <textarea
                style={textareaStyle}
                rows={2}
                value={thumb.titleText || ''}
                onChange={e => setThumb('titleText', e.target.value)}
                placeholder="Ex : A 1998 RAVE GAME?! (1 à 2 lignes max)"
              />
              <select
                value={thumb.titleFont || "'Outfit', sans-serif"}
                onChange={e => setThumb('titleFont', e.target.value)}
                style={{ ...inputStyle, cursor: 'pointer' }}
              >
                {FONTS.map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
              </select>
              <div style={{ display: 'flex', gap: 8 }}>
                <Slider
                  accentColor={accent}
                  lbl="Taille"
                  value={thumb.titleFontSize ?? 96}
                  min={42} max={165} step={2} suffix="px"
                  onChange={e => setThumb('titleFontSize', parseInt(e.target.value, 10))}
                />
                <Slider
                  accentColor={accent}
                  lbl="Interligne"
                  value={Number((thumb.titleLineHeight ?? 1.06).toFixed(2))}
                  min={0.85} max={1.45} step={0.02} suffix="×"
                  onChange={e => setThumb('titleLineHeight', parseFloat(e.target.value))}
                />
              </div>
              <Slider
                accentColor={accent}
                lbl="Contour noir épais"
                value={thumb.titleStrokeWidth ?? 16}
                min={0} max={32} step={1} suffix="px"
                onChange={e => setThumb('titleStrokeWidth', parseInt(e.target.value, 10))}
              />
              <Toggle
                accentColor={accent}
                label="Texte en MAJUSCULES"
                value={thumb.titleUppercase !== false}
                onChange={v => setThumb('titleUppercase', v)}
              />
              <Toggle
                accentColor={accent}
                label="Dégradé Blanc → Couleur accent"
                value={thumb.titleGradient !== false}
                onChange={v => setThumb('titleGradient', v)}
              />
              {thumb.titleGradient === false && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ ...labelStyle, marginBottom: 0 }}>Couleur du titre</span>
                  <input
                    type="color"
                    value={toHex6(thumb.titleColor || '#ffffff', '#ffffff')}
                    onChange={e => setThumb('titleColor', e.target.value)}
                    style={{ ...colorInputStyle, width: 32, height: 26 }}
                  />
                </div>
              )}
            </>)}
          </div>

          {/* Pill Badge */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Badge pilule (sous-titre)</div>
            <Toggle
              accentColor={accent}
              label="Afficher le badge pilule"
              value={thumb.badgeEnabled !== false}
              onChange={v => setThumb('badgeEnabled', v)}
            />
            {thumb.badgeEnabled !== false && (<>
              <input
                style={inputStyle}
                value={thumb.badgeText || ''}
                onChange={e => setThumb('badgeText', e.target.value)}
                placeholder="Ex : DRUM & BASS ou 5 CHANNELS ONLY"
              />
              <Slider
                accentColor={accent}
                lbl="Taille du badge"
                value={thumb.badgeFontSize ?? 34}
                min={20} max={64} step={1} suffix="px"
                onChange={e => setThumb('badgeFontSize', parseInt(e.target.value, 10))}
              />
              <div>
                <div style={labelStyle}>Couleur de la pilule (texte contrasté auto)</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setThumb('badgeColor', '')}
                    style={{
                      padding: '4px 8px', borderRadius: 6, fontSize: 10, fontWeight: 600, cursor: 'pointer',
                      border: !thumb.badgeColor ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.1)',
                      background: !thumb.badgeColor ? `${accent}22` : 'rgba(255,255,255,0.03)',
                      color: !thumb.badgeColor ? accent : 'rgba(241,240,245,0.55)',
                    }}
                  >Accent</button>
                  {(coverSwatches && coverSwatches.length > 0 ? coverSwatches : ['#facc15', '#22d3ee', '#f472b6', '#4ade80']).map(hex => {
                    const active = (thumb.badgeColor || '').toLowerCase() === hex.toLowerCase();
                    return (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setThumb('badgeColor', hex)}
                        title={hex}
                        style={{
                          width: 22, height: 22, borderRadius: '50%', background: hex, cursor: 'pointer',
                          border: active ? '2px solid #ffffff' : '1.5px solid rgba(255,255,255,0.25)',
                          boxShadow: active ? `0 0 8px ${hex}` : 'none',
                        }}
                      />
                    );
                  })}
                  <input
                    type="color"
                    title="Couleur personnalisée"
                    value={toHex6(thumb.badgeColor || accent, accent)}
                    onChange={e => setThumb('badgeColor', e.target.value)}
                    style={{ ...colorInputStyle, width: 26, height: 24, marginLeft: 'auto' }}
                  />
                </div>
              </div>
            </>)}
          </div>

          {/* PNG Stickers (max 2) */}
          <div style={cardBlock}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={blockTitle(accent)}>Stickers / Badges PNG</div>
              <span style={{ fontSize: 10, fontFamily: "'Space Mono', monospace", color: 'rgba(241,240,245,0.45)' }}>
                {(thumb.stickers || []).length}/2
              </span>
            </div>
            <button
              type="button"
              disabled={(thumb.stickers || []).length >= 2}
              onClick={() => thumbStickerInputRef.current?.click()}
              style={{
                padding: '7px 0', borderRadius: 7, fontSize: 11, fontWeight: 700,
                cursor: (thumb.stickers || []).length >= 2 ? 'not-allowed' : 'pointer',
                opacity: (thumb.stickers || []).length >= 2 ? 0.4 : 1,
                border: `1px dashed ${accent}55`, background: `${accent}14`, color: accent,
              }}
            >➕ Importer un sticker PNG (logo, icône…)</button>

            {(thumb.stickers || []).map((st, idx) => (
              <div key={st.id} style={{
                padding: '9px 10px', borderRadius: 8,
                background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)',
                display: 'flex', flexDirection: 'column', gap: 7,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: accent }}>#{idx + 1}</span>
                  <span style={{
                    flex: 1, fontSize: 11, color: '#f1f0f5',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>{st.name}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveThumbSticker?.(st.id)}
                    title="Retirer le sticker"
                    style={{
                      width: 22, height: 22, borderRadius: 5, cursor: 'pointer',
                      background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.3)',
                      color: '#f87171', fontSize: 12,
                    }}
                  >×</button>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Slider
                    accentColor={accent}
                    lbl="Taille"
                    value={st.size ?? 220}
                    min={60} max={560} step={5} suffix="px"
                    onChange={e => onUpdateThumbSticker?.(st.id, { size: parseInt(e.target.value, 10) })}
                  />
                  <Slider
                    accentColor={accent}
                    lbl="Rotation"
                    value={st.rotation ?? 0}
                    min={-35} max={35} step={1} suffix="°"
                    onChange={e => onUpdateThumbSticker?.(st.id, { rotation: parseInt(e.target.value, 10) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Slider
                    accentColor={accent}
                    lbl="Contour sticker"
                    value={st.outlineWidth ?? 12}
                    min={0} max={28} step={1} suffix="px"
                    onChange={e => onUpdateThumbSticker?.(st.id, { outlineWidth: parseInt(e.target.value, 10) })}
                  />
                  <input
                    type="color"
                    title="Couleur du contour sticker"
                    value={toHex6(st.outlineColor || '#ffffff', '#ffffff')}
                    onChange={e => onUpdateThumbSticker?.(st.id, { outlineColor: e.target.value })}
                    style={{ ...colorInputStyle, width: 28, height: 26, flexShrink: 0 }}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Thumbnail Export Block */}
          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Export Miniature (1080×1920)</div>
            <div style={{ display: 'flex', gap: 6 }}>
              {[
                { k: 'jpg', l: 'JPG (< 2 Mo YouTube)' },
                { k: 'png', l: 'PNG (sans perte)' },
              ].map(f => {
                const active = (thumb.exportFormat || 'jpg') === f.k;
                return (
                  <button key={f.k} type="button" onClick={() => setThumb('exportFormat', f.k)} style={{
                    flex: 1, padding: '6px 4px', borderRadius: 7, fontSize: 10.5, fontWeight: 700, cursor: 'pointer',
                    border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                    background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                    color: active ? accent : 'rgba(241,240,245,0.58)',
                  }}>{f.l}</button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => onExportThumbnail?.({ format: thumb.exportFormat || 'jpg' })}
              style={{
                width: '100%', padding: '10px 12px', borderRadius: 9, border: 'none', cursor: 'pointer',
                background: `linear-gradient(135deg, ${accent} 0%, ${config.secondaryColor || '#f472b6'} 100%)`,
                color: '#ffffff', fontSize: 12.5, fontWeight: 800,
                boxShadow: `0 4px 16px ${accent}35`,
              }}
            >⬇ Exporter Miniature ({(thumb.exportFormat || 'jpg').toUpperCase()})</button>
            <Toggle
              accentColor={accent}
              label="Auto-exporter <jeu_morceau>_minia.jpg"
              hint="Sauvegarde aussi la miniature à côté du .mp4 / Batch"
              value={Boolean(thumb.autoExportWithVideo)}
              onChange={v => setThumb('autoExportWithVideo', v)}
            />
          </div>
        </>)}

        {/* ──────────────────────────────────── */}
        {/* TAB 6: EXPORT (Plage, Audio, Moteur GPU, Batch, Métadonnées) */}
        {/* ──────────────────────────────────── */}
        {activeTab === 'export' && (<>
          <div style={cardBlock}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={blockTitle(accent)}>Extrait à exporter</div>
              <button onClick={onFindHighlight} disabled={!waveformData} style={{
                padding: '3px 9px', borderRadius: 6, fontSize: 10, fontWeight: 700,
                cursor: waveformData ? 'pointer' : 'not-allowed', opacity: waveformData ? 1 : 0.4,
                border: `1px solid ${accent}45`, background: `${accent}18`, color: accent,
              }}>🎯 Meilleur passage</button>
            </div>
            <WaveformScrubber
              waveformData={waveformData}
              duration={audioDuration || 30}
              start={config.exportStart || 0}
              end={config.exportEnd || audioDuration || 30}
              accentColor={accent}
              onChange={({ start, end }) => onConfigChange(prev => ({ ...prev, exportStart: start, exportEnd: end }))}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Début (s)</div>
                <input style={inputStyle} type="number" min="0" max={audioDuration || 999} step="1"
                  value={Math.round(config.exportStart || 0)}
                  onChange={e => set('exportStart', Math.max(0, parseFloat(e.target.value) || 0))} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Fin (s) — durée {exportDurSec}s</div>
                <input style={inputStyle} type="number" min="1" max={audioDuration || 999} step="1"
                  value={Math.round(config.exportEnd || audioDuration || 30)}
                  onChange={e => set('exportEnd', Math.max(1, parseFloat(e.target.value) || 30))} />
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Toggle accentColor={accent} label="Normaliser le volume (-1 dBFS)" value={config.normalizeAudio || false} onChange={v => set('normalizeAudio', v)} />
              {normGain != null && normGain !== 1 && (
                <span style={{ fontSize: 10, fontFamily: "'Space Mono', monospace", color: config.normalizeAudio ? accent : 'rgba(241,240,245,0.35)' }}>
                  {(20 * Math.log10(normGain) >= 0 ? '+' : '') + (20 * Math.log10(normGain)).toFixed(1)} dB
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Slider accentColor={accent} lbl="Fondu entrée" value={config.exportFadeIn ?? 0} min={0} max={3} step={0.5} suffix="s"
                onChange={e => set('exportFadeIn', parseFloat(e.target.value))} />
              <Slider accentColor={accent} lbl="Fondu sortie" value={config.exportFadeOut ?? 1} min={0} max={3} step={0.5} suffix="s"
                onChange={e => set('exportFadeOut', parseFloat(e.target.value))} />
            </div>
          </div>

          <div style={cardBlock}>
            <div style={blockTitle(accent)}>Moteur & qualité vidéo</div>
            <div style={{ display: 'flex', gap: 6 }}>
              {[{ k: 'offline', l: '⚡ Hors temps réel' }, { k: 'realtime', l: '🎥 Temps réel' }].map(m => {
                const active = (config.exportMode || 'offline') === m.k;
                return (
                  <button key={m.k} onClick={() => set('exportMode', m.k)} style={{
                    flex: 1, padding: '7px 4px', borderRadius: 7, fontSize: 11, fontWeight: 600, cursor: 'pointer',
                    border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                    background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                    color: active ? accent : 'rgba(241,240,245,0.55)',
                  }}>{m.l}</button>
                );
              })}
            </div>

            {(config.exportFormat || 'mp4') === 'mp4' && encoderInfo && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ ...labelStyle, marginBottom: 0 }}>Encodeur matériel</span>
                  {encoderInfo.recommended !== 'libx264' && (
                    <span style={{
                      fontSize: 9, fontFamily: "'Space Mono', monospace", padding: '1px 5px', borderRadius: 4,
                      background: 'rgba(74,222,128,0.14)', border: '1px solid rgba(74,222,128,0.35)', color: '#4ade80',
                    }}>GPU OK</span>
                  )}
                </div>
                <select value={config.exportEncoder || 'auto'} onChange={e => set('exportEncoder', e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
                  <option value="auto">⚡ Auto ({encoderInfo.labels?.[encoderInfo.recommended] || encoderInfo.recommended})</option>
                  {(encoderInfo.available || ['libx264']).map(enc => (
                    <option key={enc} value={enc}>{encoderInfo.labels?.[enc] || enc}</option>
                  ))}
                </select>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6 }}>
              {['mp4', 'webm'].map(f => {
                const active = (config.exportFormat || 'mp4') === f;
                return (
                  <button key={f} onClick={() => set('exportFormat', f)} style={{
                    flex: 1, padding: '6px', borderRadius: 7, fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', cursor: 'pointer',
                    border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                    background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                    color: active ? accent : 'rgba(241,240,245,0.55)',
                  }}>{f}</button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {[{ k: 'high', l: 'Haute' }, { k: 'medium', l: 'Moyenne' }, { k: 'draft', l: 'Rapide' }].map(q => {
                const active = (config.exportQuality || 'high') === q.k;
                return (
                  <button key={q.k} onClick={() => set('exportQuality', q.k)} style={{
                    flex: 1, padding: '6px', borderRadius: 7, fontSize: 11, fontWeight: 600, cursor: 'pointer',
                    border: active ? `1px solid ${accent}` : '1px solid rgba(255,255,255,0.08)',
                    background: active ? `${accent}20` : 'rgba(255,255,255,0.03)',
                    color: active ? accent : 'rgba(241,240,245,0.55)',
                  }}>{q.l}</button>
                );
              })}
            </div>
            <Toggle
              accentColor={accent}
              label="Exporter aussi <jeu_morceau>_minia.jpg"
              hint="Génère la miniature 1080×1920 (< 2 Mo) à côté de la vidéo"
              value={Boolean(thumb.autoExportWithVideo)}
              onChange={v => setThumb('autoExportWithVideo', v)}
            />
          </div>

          <SubAccordion title="📦 File d’export en lot (Batch)" accentColor={accent} badge={exportQueue.length > 0 ? `${exportQueue.length}` : undefined}>
            <div style={{ fontSize: 10.5, color: 'rgba(241,240,245,0.45)', lineHeight: 1.4 }}>
              Empile plusieurs morceaux puis lance toute la file d’affilée sans rester devant l’écran.
            </div>
            <Toggle
              accentColor={accent}
              label="Inclure _minia.jpg pour chaque vidéo"
              value={Boolean(thumb.autoExportWithVideo)}
              onChange={v => setThumb('autoExportWithVideo', v)}
            />
            <button onClick={onAddToQueue} disabled={queueRunning} style={{
              padding: '7px 0', borderRadius: 7, cursor: queueRunning ? 'not-allowed' : 'pointer',
              border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)',
              color: 'rgba(241,240,245,0.8)', fontSize: 11, fontWeight: 600,
            }}>➕ Ajouter ce morceau à la file</button>
            {exportQueue.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {exportQueue.map((item, i) => (
                  <div key={item.id} style={{
                    display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', borderRadius: 6,
                    border: '1px solid rgba(255,255,255,0.08)',
                    background: queueRunning && queueProgress?.index === i ? `${accent}1e` : 'rgba(255,255,255,0.03)',
                  }}>
                    <span style={{ fontSize: 10, color: 'rgba(241,240,245,0.4)', fontFamily: "'Space Mono', monospace" }}>{i + 1}.</span>
                    <span style={{ flex: 1, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.trackTitle}</span>
                    {!queueRunning && (
                      <button onClick={() => onRemoveFromQueue(item.id)} style={{
                        width: 20, height: 20, borderRadius: 4, background: 'rgba(239,68,68,0.15)',
                        border: '1px solid rgba(239,68,68,0.3)', color: '#f87171', cursor: 'pointer',
                      }}>×</button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <button onClick={onRunQueue} disabled={exportQueue.length === 0 || queueRunning} style={{
              padding: '8px 0', borderRadius: 7, fontSize: 11.5, fontWeight: 700,
              cursor: (exportQueue.length === 0 || queueRunning) ? 'not-allowed' : 'pointer',
              opacity: exportQueue.length === 0 ? 0.4 : 1,
              border: `1px solid ${accent}50`, background: `${accent}1e`, color: accent,
            }}>
              {queueRunning
                ? `⏳ Export ${(queueProgress?.index ?? 0) + 1}/${queueProgress?.total} — ${queueProgress?.name}`
                : `▶ Lancer la file (${exportQueue.length})`}
            </button>
          </SubAccordion>

          <SubAccordion title="📝 Métadonnées d’upload (IA)" accentColor={accent}>
            <button onClick={onGenerateMetadata} disabled={metadataLoading} style={{
              padding: '7px 0', borderRadius: 7, cursor: metadataLoading ? 'wait' : 'pointer',
              border: `1px solid ${accent}45`, background: `${accent}18`, color: accent, fontSize: 11, fontWeight: 700,
            }}>{metadataLoading ? '⏳ Génération…' : '✨ Générer titre, description & hashtags'}</button>
            {metadataError && <div style={{ fontSize: 10.5, color: '#f87171' }}>{metadataError}</div>}
            {metadataResult && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea style={{ ...inputStyle, minHeight: 34 }} value={metadataResult.title} readOnly />
                <textarea style={{ ...inputStyle, minHeight: 58 }} value={metadataResult.description} readOnly />
                <textarea style={{ ...inputStyle, minHeight: 42 }} value={(metadataResult.hashtags || []).join(' ')} readOnly />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={onCopyMetadata} style={{
                    flex: 1, padding: '6px 0', borderRadius: 6, cursor: 'pointer',
                    border: `1px solid ${accent}45`, background: `${accent}18`, color: accent, fontSize: 10.5, fontWeight: 700,
                  }}>📋 Copier</button>
                  <button onClick={onSaveMetadata} style={{
                    flex: 1, padding: '6px 0', borderRadius: 6, cursor: 'pointer',
                    border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.05)',
                    color: 'rgba(241,240,245,0.8)', fontSize: 10.5, fontWeight: 600,
                  }}>💾 Enregistrer .txt</button>
                </div>
              </div>
            )}
          </SubAccordion>
        </>)}
        </div>
      </div>

      {/* ══════════════════════════════════════ */}
      {/* STICKY BOTTOM EXPORT DOCK (always reachable from any tab!) */}
      {/* ══════════════════════════════════════ */}
      <div style={{
        padding: '10px 14px 12px', flexShrink: 0,
        borderTop: '1px solid rgba(255,255,255,0.08)',
        background: 'rgba(8, 8, 16, 0.98)',
        display: 'flex', flexDirection: 'column', gap: 7,
      }}>
        <div style={{ display: 'flex', gap: 7 }}>
          <button
            type="button"
            onClick={() => onExport()}
            disabled={isExporting}
            style={{
              flex: 1, padding: '11px 12px', borderRadius: 10, border: 'none',
              background: isExporting
                ? 'rgba(255,255,255,0.08)'
                : !audioName
                  ? 'rgba(255,255,255,0.08)'
                  : `linear-gradient(135deg, ${accent} 0%, ${config.secondaryColor || '#f472b6'} 100%)`,
              color: !audioName && !isExporting ? 'rgba(241,240,245,0.45)' : '#ffffff',
              fontSize: 13.5, fontWeight: 800, cursor: isExporting ? 'wait' : 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              boxShadow: audioName && !isExporting ? `0 4px 20px ${accent}35` : 'none',
            }}
          >
            {isExporting ? (
              <span>
                {exportPhase === 'preparing' ? '⚙ Préparation…'
                  : exportPhase === 'rendering' ? '⚡ Rendu en cours…'
                  : exportPhase === 'finalizing' ? '📦 Finalisation…'
                  : exportPhase === 'converting' ? '🔄 Conversion…'
                  : exportPhase === 'saving' ? '💾 Enregistrement…'
                  : '⏺ Enregistrement…'}
              </span>
            ) : !audioName ? (
              <span>🎵 Charge un audio pour exporter</span>
            ) : (
              <>
                <span>⬇ Exporter {(config.exportFormat || 'mp4').toUpperCase()}</span>
                <span style={{
                  fontSize: 10, fontFamily: "'Space Mono', monospace", fontWeight: 600,
                  padding: '2px 6px', borderRadius: 5, background: 'rgba(0,0,0,0.28)',
                }}>{exportDurSec}s</span>
              </>
            )}
          </button>

          {isExporting && (
            <button onClick={onCancelExport} style={{
              padding: '0 14px', borderRadius: 10, border: '1px solid rgba(239,68,68,0.45)',
              background: 'rgba(239,68,68,0.14)', color: '#f87171', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            }}>✕ Stop</button>
          )}
        </div>

        {isExporting && (() => {
          const pct = Math.round(exportProgress * 100);
          const eta = exportElapsed > 0 && exportProgress > 0.02
            ? Math.round(exportElapsed / exportProgress * (1 - exportProgress))
            : null;
          const fmtT = s => s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ width: '100%', height: 5, borderRadius: 3, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                <div style={{
                  width: `${pct}%`, height: '100%', borderRadius: 3, transition: 'width 0.25s',
                  background: `linear-gradient(90deg, ${accent}, ${config.secondaryColor || accent})`,
                }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'rgba(241,240,245,0.55)', fontFamily: "'Space Mono', monospace" }}>
                <span>{pct}%</span>
                <span>écoulé {fmtT(exportElapsed)}</span>
                {eta !== null && <span>~{fmtT(eta)} restant</span>}
              </div>
              {exportStats && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'rgba(241,240,245,0.42)', fontFamily: "'Space Mono', monospace" }}>
                  <span>{exportStats.frame}/{exportStats.totalFrames} f</span>
                  <span style={{ color: accent }}>{exportStats.renderFps} fps ({exportStats.speedX.toFixed(1)}×)</span>
                  <span>{exportStats.encoderUsed}</span>
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}
