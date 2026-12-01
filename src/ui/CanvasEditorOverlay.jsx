import React, { useState, useRef, useEffect, useCallback } from 'react';

// Native canvas resolution (must match CanvasRenderer.js)
const W = 1080;
const H = 1920;
const CX = W / 2;
const DEFAULT_VINYL_Y = Math.round(H * 0.32); // 614
const SNAP_THRESHOLD = 18; // native px

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function snapValue(val, targets, disabled) {
  if (disabled) return { value: val, guide: null };
  for (const t of targets) {
    if (Math.abs(val - t.pos) <= SNAP_THRESHOLD) {
      return { value: t.pos, guide: t };
    }
  }
  return { value: val, guide: null };
}

function getCardBox(config) {
  const style = config.cardStyle || 'fullwidth';
  if (style === 'fullwidth') {
    const h = config.cardHeight || 340;
    return { x: 0, y: H - h, w: W, h, resizableHeight: true, bottomAnchored: true };
  }
  if (style === 'glass') {
    const w = 750, h = config.cardHeight || 240;
    return { x: CX - w / 2, y: H * (config.cardPositionY ?? 0.68), w, h, resizableHeight: true, bottomAnchored: false };
  }
  if (style === 'minimal') {
    const w = 920, h = 230;
    return { x: CX - w / 2, y: H * (config.cardPositionY ?? 0.82), w, h, resizableHeight: false, bottomAnchored: false };
  }
  if (style === 'neon') {
    const w = 720, h = config.cardHeight || 210;
    return { x: CX - w / 2, y: H * (config.cardPositionY ?? 0.70), w, h, resizableHeight: true, bottomAnchored: false };
  }
  if (style === 'split') {
    const w = 860, h = config.cardHeight || 230;
    return { x: CX - w / 2, y: H * (config.cardPositionY ?? 0.70), w, h, resizableHeight: true, bottomAnchored: false };
  }
  if (style === 'cinematic') {
    const w = W, h = config.cardHeight || 200;
    return { x: 0, y: H * (config.cardPositionY ?? 0.74), w, h, resizableHeight: true, bottomAnchored: false };
  }
  // polaroid
  const w = 480, h = 598;
  return { x: CX - w / 2, y: H * (config.cardPositionY ?? 0.52), w, h, resizableHeight: false, bottomAnchored: false };
}

const DEFAULT_CARD_Y = {
  glass: 0.68,
  minimal: 0.82,
  neon: 0.70,
  split: 0.70,
  cinematic: 0.74,
  polaroid: 0.52,
};
const DEFAULT_CARD_H = {
  fullwidth: 340,
  glass: 240,
  neon: 210,
  split: 230,
  cinematic: 200,
};

/**
 * CanvasEditorOverlay — interactive preview-only Figma/CapCut-style direct manipulation layer.
 * Never exported (renders in DOM above <canvas>, never drawn onto the canvas itself).
 */
export default function CanvasEditorOverlay({
  config,
  onConfigChange,
  canvasDisplaySize,
  hasGameplay,
  enabled,
  isExporting,
}) {
  const [hoveredId, setHoveredId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [activeDrag, setActiveDrag] = useState(null); // { id, mode, hudText }
  const [guides, setGuides] = useState({ v: null, h: null });

  const configRef = useRef(config);
  configRef.current = config;

  // Deselect on Escape & micro-nudge selected item with Shift + Arrow keys
  useEffect(() => {
    if (!enabled || isExporting || !selectedId) return;

    const onKeyDown = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if (e.code === 'Escape') {
        setSelectedId(null);
        return;
      }
      if (!e.shiftKey) return;
      const step = e.altKey ? 1 : 5;
      let dx = 0, dy = 0;
      if (e.code === 'ArrowLeft')  dx = -step;
      else if (e.code === 'ArrowRight') dx = step;
      else if (e.code === 'ArrowUp')    dy = -step;
      else if (e.code === 'ArrowDown')  dy = step;
      else return;

      e.preventDefault();
      e.stopPropagation();

      onConfigChange(prev => {
        if (selectedId === 'vinyl') {
          return {
            ...prev,
            vinylX: clamp(Math.round((prev.vinylX ?? CX) + dx), 100, 980),
            vinylY: clamp(Math.round((prev.vinylY ?? DEFAULT_VINYL_Y) + dy), 200, 1500),
          };
        }
        if (selectedId === 'card') {
          const style = prev.cardStyle || 'fullwidth';
          if (style === 'fullwidth') {
            return { ...prev, cardHeight: clamp(Math.round((prev.cardHeight || 340) - dy), 100, 600) };
          }
          const curY = H * (prev.cardPositionY ?? DEFAULT_CARD_Y[style] ?? 0.70);
          return { ...prev, cardPositionY: clamp(Math.round(((curY + dy) / H) * 1000) / 1000, 0.10, 0.92) };
        }
        if (selectedId === 'watermark') {
          const curX = (prev.watermarkX ?? 0.85) * W;
          const curY = (prev.watermarkY ?? 0.06) * H;
          return {
            ...prev,
            watermarkX: clamp(Math.round(((curX + dx) / W) * 1000) / 1000, 0, 1),
            watermarkY: clamp(Math.round(((curY + dy) / H) * 1000) / 1000, 0, 1),
          };
        }
        if (selectedId === 'gameplay') {
          return {
            ...prev,
            gameplayX: clamp(Math.round((prev.gameplayX ?? 30) + dx), 0, 800),
            gameplayY: clamp(Math.round((prev.gameplayY ?? 30) + dy), 0, 300),
          };
        }
        if (selectedId === 'hook') {
          const curY = H * (prev.hookPositionY ?? 0.22);
          return { ...prev, hookPositionY: clamp(Math.round(((curY + dy) / H) * 1000) / 1000, 0.10, 0.85) };
        }
        if (selectedId === 'afterHook') {
          const curY = H * (prev.afterHookPositionY ?? 0.78);
          return { ...prev, afterHookPositionY: clamp(Math.round(((curY + dy) / H) * 1000) / 1000, 0.10, 0.95) };
        }
        return prev;
      });
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, isExporting, selectedId, onConfigChange]);

  const startDrag = useCallback((id, mode, e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedId(id);

    const scale = canvasDisplaySize.w / W;
    if (!scale) return;

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const snap0 = { ...configRef.current };
    const cardBox0 = getCardBox(snap0);

    const onMove = (ev) => {
      const dx = (ev.clientX - startClientX) / scale;
      const dy = (ev.clientY - startClientY) / scale;
      const noSnap = ev.altKey;

      let vGuide = null;
      let hGuide = null;
      let hudText = '';

      if (id === 'vinyl' && mode === 'move') {
        const rawX = clamp((snap0.vinylX ?? CX) + dx, 100, 980);
        const rawY = clamp((snap0.vinylY ?? DEFAULT_VINYL_Y) + dy, 200, 1500);
        const sx = snapValue(rawX, [{ pos: CX, label: 'Centre X' }], noSnap);
        const sy = snapValue(rawY, [
          { pos: DEFAULT_VINYL_Y, label: 'Défaut' },
          { pos: H / 2, label: 'Centre Y' },
        ], noSnap);
        vGuide = sx.guide;
        hGuide = sy.guide;
        const nx = Math.round(sx.value);
        const ny = Math.round(sy.value);
        hudText = `💿 Vinyle  X:${nx}px  Y:${ny}px`;
        onConfigChange(prev => ({ ...prev, vinylX: nx, vinylY: ny }));
      } else if (id === 'vinyl' && mode === 'resize') {
        const deltaR = (dx + dy) * 0.5;
        const nr = clamp(Math.round((snap0.vinylRadius || 340) + deltaR), 150, 450);
        hudText = `💿 Vinyle  Rayon: ${nr}px`;
        onConfigChange(prev => ({ ...prev, vinylRadius: nr }));
      } else if (id === 'card' && mode === 'move') {
        const style = snap0.cardStyle || 'fullwidth';
        if (style === 'fullwidth') {
          // Bottom-anchored: dragging up increases height
          const nh = clamp(Math.round((snap0.cardHeight || 340) - dy), 100, 600);
          hudText = `📋 Carte  Hauteur: ${nh}px`;
          onConfigChange(prev => ({ ...prev, cardHeight: nh }));
        } else {
          const basePosY = snap0.cardPositionY ?? DEFAULT_CARD_Y[style] ?? 0.70;
          const rawTop = clamp(H * basePosY + dy, H * 0.10, H * 0.92);
          const rawCenter = rawTop + cardBox0.h / 2;
          const syCenter = snapValue(rawCenter, [{ pos: H / 2, label: 'Centre Y' }], noSnap);
          let finalTop = rawTop;
          if (syCenter.guide) {
            finalTop = syCenter.value - cardBox0.h / 2;
            hGuide = syCenter.guide;
          } else {
            const syTop = snapValue(rawTop, [
              { pos: H * (DEFAULT_CARD_Y[style] ?? 0.70), label: 'Défaut' },
            ], noSnap);
            finalTop = syTop.value;
            hGuide = syTop.guide;
          }
          const pct = clamp(Math.round((finalTop / H) * 1000) / 1000, 0.10, 0.92);
          hudText = `📋 Carte  Y: ${Math.round(pct * 100)}%`;
          onConfigChange(prev => ({ ...prev, cardPositionY: pct }));
        }
      } else if (id === 'card' && mode === 'resize-h') {
        const style = snap0.cardStyle || 'fullwidth';
        const baseH = snap0.cardHeight || DEFAULT_CARD_H[style] || 240;
        const nh = style === 'fullwidth'
          ? clamp(Math.round(baseH - dy), 100, 600)
          : clamp(Math.round(baseH + dy), 100, 600);
        hudText = `📋 Carte  Hauteur: ${nh}px`;
        onConfigChange(prev => ({ ...prev, cardHeight: nh }));
      } else if (id === 'watermark' && mode === 'move') {
        const rawX = clamp((snap0.watermarkX ?? 0.85) * W + dx, 0, W);
        const rawY = clamp((snap0.watermarkY ?? 0.06) * H + dy, 0, H);
        const sx = snapValue(rawX, [
          { pos: CX, label: 'Centre X' },
          { pos: W * 0.12, label: 'Marge G' },
          { pos: W * 0.88, label: 'Marge D' },
        ], noSnap);
        const sy = snapValue(rawY, [
          { pos: H / 2, label: 'Centre Y' },
          { pos: H * 0.06, label: 'Haut' },
          { pos: H * 0.94, label: 'Bas' },
        ], noSnap);
        vGuide = sx.guide;
        hGuide = sy.guide;
        const wx = Math.round((sx.value / W) * 1000) / 1000;
        const wy = Math.round((sy.value / H) * 1000) / 1000;
        hudText = `🖼️ Logo  X:${Math.round(wx * 100)}%  Y:${Math.round(wy * 100)}%`;
        onConfigChange(prev => ({ ...prev, watermarkX: wx, watermarkY: wy }));
      } else if (id === 'watermark' && mode === 'resize') {
        const nSize = clamp(Math.round((snap0.watermarkSize ?? 120) + (dx + dy) * 0.6), 30, 400);
        hudText = `🖼️ Logo  Taille: ${nSize}px`;
        onConfigChange(prev => ({ ...prev, watermarkSize: nSize }));
      } else if (id === 'gameplay' && mode === 'move') {
        const nx = clamp(Math.round((snap0.gameplayX ?? 30) + dx), 0, 800);
        const ny = clamp(Math.round((snap0.gameplayY ?? 30) + dy), 0, 300);
        hudText = `🎬 Gameplay  X:${nx}px  Y:${ny}px`;
        onConfigChange(prev => ({ ...prev, gameplayX: nx, gameplayY: ny }));
      } else if (id === 'gameplay' && mode === 'resize') {
        const nw = clamp(Math.round((snap0.gameplayW || 340) + dx), 100, 600);
        const nh = clamp(Math.round((snap0.gameplayH || ((snap0.cardHeight || 340) - 60)) + dy), 80, 320);
        hudText = `🎬 Gameplay  ${nw}×${nh}px`;
        onConfigChange(prev => ({ ...prev, gameplayW: nw, gameplayH: nh }));
      } else if (id === 'hook' && mode === 'move') {
        const rawY = clamp(H * (snap0.hookPositionY ?? 0.22) + dy, H * 0.10, H * 0.85);
        const sy = snapValue(rawY, [
          { pos: H * 0.22, label: 'Tiers haut' },
          { pos: H / 2, label: 'Centre Y' },
        ], noSnap);
        hGuide = sy.guide;
        const pct = Math.round((sy.value / H) * 1000) / 1000;
        hudText = `🎬 Hook  Y: ${Math.round(pct * 100)}%`;
        onConfigChange(prev => ({ ...prev, hookPositionY: pct }));
      } else if (id === 'afterHook' && mode === 'move') {
        const rawY = clamp(H * (snap0.afterHookPositionY ?? 0.78) + dy, H * 0.10, H * 0.95);
        const sy = snapValue(rawY, [
          { pos: H * 0.78, label: 'Défaut' },
          { pos: H / 2, label: 'Centre Y' },
        ], noSnap);
        hGuide = sy.guide;
        const pct = Math.round((sy.value / H) * 1000) / 1000;
        hudText = `💬 Sous-titres  Y: ${Math.round(pct * 100)}%`;
        onConfigChange(prev => ({ ...prev, afterHookPositionY: pct }));
      }

      setGuides({ v: vGuide, h: hGuide });
      setActiveDrag({ id, mode, hudText });
    };

    const onUp = () => {
      setActiveDrag(null);
      setGuides({ v: null, h: null });
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [canvasDisplaySize.w, onConfigChange]);

  const handleReset = useCallback((id, e) => {
    e.preventDefault();
    e.stopPropagation();
    onConfigChange(prev => {
      if (id === 'vinyl') return { ...prev, vinylX: CX, vinylY: DEFAULT_VINYL_Y, vinylRadius: 340 };
      if (id === 'card') {
        const style = prev.cardStyle || 'fullwidth';
        return {
          ...prev,
          cardPositionY: DEFAULT_CARD_Y[style] ?? 0.70,
          cardHeight: DEFAULT_CARD_H[style] ?? 340,
        };
      }
      if (id === 'watermark') return { ...prev, watermarkX: 0.85, watermarkY: 0.06, watermarkSize: 120 };
      if (id === 'gameplay') return { ...prev, gameplayX: 30, gameplayY: 30, gameplayW: 340, gameplayH: 280 };
      if (id === 'hook') return { ...prev, hookPositionY: 0.22 };
      if (id === 'afterHook') return { ...prev, afterHookPositionY: 0.78 };
      return prev;
    });
  }, [onConfigChange]);

  const handleWheel = useCallback((id, e) => {
    if (id !== 'vinyl' && id !== 'watermark') return;
    e.stopPropagation();
    const dir = e.deltaY < 0 ? 1 : -1;
    onConfigChange(prev => {
      if (id === 'vinyl') {
        return { ...prev, vinylRadius: clamp((prev.vinylRadius || 340) + dir * 10, 150, 450) };
      }
      if (id === 'watermark') {
        return { ...prev, watermarkSize: clamp((prev.watermarkSize ?? 120) + dir * 10, 30, 400) };
      }
      return prev;
    });
  }, [onConfigChange]);

  if (!enabled || isExporting || !canvasDisplaySize?.w || !canvasDisplaySize?.h) return null;

  const { w, h } = canvasDisplaySize;
  const s = w / W;
  const accent = config.accentColor || '#a78bfa';

  // Compute native bounding boxes
  const vinylX = config.vinylX ?? CX;
  const vinylY = config.vinylY ?? DEFAULT_VINYL_Y;
  const vinylR = config.vinylRadius || 340;
  const cardBox = getCardBox(config);
  const cardStyle = config.cardStyle || 'fullwidth';

  const showGameplayBox = config.showGameplay !== false && hasGameplay && cardStyle === 'fullwidth';
  const gpX = config.gameplayX ?? 30;
  const gpY = cardBox.y + (config.gameplayY ?? 30);
  const gpW = config.gameplayW || 340;
  const gpH = config.gameplayH || (cardBox.h - 60);

  const wmSize = config.watermarkSize ?? 120;
  const wmCx = (config.watermarkX ?? 0.85) * W;
  const wmCy = (config.watermarkY ?? 0.06) * H;
  const wmHit = Math.max(wmSize, 42 / s); // ensure easy grab on small logos

  const hookCy = H * (config.hookPositionY ?? 0.22);
  const afterHookCy = H * (config.afterHookPositionY ?? 0.78);

  const isVisibleOutline = (id) => hoveredId === id || selectedId === id || activeDrag?.id === id;

  const outlineStyle = (id) => {
    const active = activeDrag?.id === id || selectedId === id;
    const hover = hoveredId === id;
    if (!active && !hover) return { border: '1.5px solid transparent', background: 'transparent' };
    return {
      border: active ? `1.5px solid ${accent}` : `1.5px dashed ${accent}aa`,
      background: active ? `${accent}12` : `${accent}08`,
      boxShadow: active ? `0 0 12px ${accent}40` : 'none',
    };
  };

  const tagPill = (text, placeBelow = false) => (
    <div style={{
      position: 'absolute',
      ...(placeBelow ? { bottom: -22 } : { top: -22 }),
      left: '50%', transform: 'translateX(-50%)',
      background: 'rgba(10, 10, 18, 0.9)', border: `1px solid ${accent}80`,
      color: '#f1f0f5', fontSize: 9, fontFamily: "'Space Mono', monospace",
      padding: '2px 7px', borderRadius: 4, whiteSpace: 'nowrap', pointerEvents: 'none',
      boxShadow: '0 2px 8px rgba(0,0,0,0.45)',
    }}>
      {text}
    </div>
  );

  const cornerHandle = (id, mode, cursor = 'nwse-resize', posStyle = { right: -5, bottom: -5 }) => (
    <div
      onMouseDown={(e) => startDrag(id, mode, e)}
      title="Glisser pour redimensionner"
      style={{
        position: 'absolute', width: 10, height: 10, borderRadius: 3,
        background: '#ffffff', border: `2px solid ${accent}`,
        boxShadow: '0 1px 4px rgba(0,0,0,0.6)',
        cursor, zIndex: 20, ...posStyle,
      }}
    />
  );

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setSelectedId(null);
      }}
      style={{
        position: 'absolute', width: w, height: h,
        zIndex: 56, borderRadius: 6, overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {/* ── Smart Magnetic Snap Guides (SVG) ── */}
      {(guides.v || guides.h) && (
        <svg
          width={w} height={h}
          viewBox={`0 0 ${W} ${H}`}
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 30 }}
        >
          {guides.v && (
            <>
              <line x1={guides.v.pos} y1={0} x2={guides.v.pos} y2={H}
                stroke="#00f5ff" strokeWidth={2.5 / s} strokeDasharray={`${10 / s} ${6 / s}`} opacity={0.9} />
            </>
          )}
          {guides.h && (
            <>
              <line x1={0} y1={guides.h.pos} x2={W} y2={guides.h.pos}
                stroke="#00f5ff" strokeWidth={2.5 / s} strokeDasharray={`${10 / s} ${6 / s}`} opacity={0.9} />
            </>
          )}
        </svg>
      )}

      {/* ── Live Drag HUD Pill ── */}
      {activeDrag?.hudText && (
        <div style={{
          position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)',
          zIndex: 40, pointerEvents: 'none',
          background: 'rgba(10, 10, 18, 0.92)', border: `1px solid ${accent}`,
          borderRadius: 8, padding: '5px 12px',
          fontSize: 10, color: '#ffffff', fontFamily: "'Space Mono', monospace",
          boxShadow: '0 4px 16px rgba(0,0,0,0.55)', whiteSpace: 'nowrap',
        }}>
          {activeDrag.hudText}
          <span style={{ color: 'rgba(255,255,255,0.4)', marginLeft: 8 }}>Alt: libre</span>
        </div>
      )}

      {/* ── 1. VINYL ── */}
      <div
        onMouseEnter={() => setHoveredId('vinyl')}
        onMouseLeave={() => setHoveredId(h => h === 'vinyl' ? null : h)}
        onMouseDown={(e) => startDrag('vinyl', 'move', e)}
        onDoubleClick={(e) => handleReset('vinyl', e)}
        onWheel={(e) => handleWheel('vinyl', e)}
        style={{
          position: 'absolute',
          left: (vinylX - vinylR) * s,
          top: (vinylY - vinylR) * s,
          width: vinylR * 2 * s,
          height: vinylR * 2 * s,
          borderRadius: '50%',
          cursor: activeDrag?.id === 'vinyl' ? 'grabbing' : 'grab',
          zIndex: 10,
          transition: activeDrag ? 'none' : 'border-color 0.12s',
          ...outlineStyle('vinyl'),
        }}
      >
        {isVisibleOutline('vinyl') && !activeDrag && tagPill(`💿 Vinyle • molette = taille • 2×clic = reset`)}
        {isVisibleOutline('vinyl') && cornerHandle('vinyl', 'resize', 'nwse-resize', {
          right: `${14.6}%`, bottom: `${14.6}%`, transform: 'translate(50%, 50%)',
        })}
      </div>

      {/* ── 2. INFO CARD ── */}
      <div
        onMouseEnter={() => setHoveredId('card')}
        onMouseLeave={() => setHoveredId(h => h === 'card' ? null : h)}
        onMouseDown={(e) => startDrag('card', 'move', e)}
        onDoubleClick={(e) => handleReset('card', e)}
        style={{
          position: 'absolute',
          left: cardBox.x * s,
          top: cardBox.y * s,
          width: cardBox.w * s,
          height: cardBox.h * s,
          borderRadius: cardStyle === 'fullwidth' || cardStyle === 'cinematic' ? 0 : 10,
          cursor: 'ns-resize',
          zIndex: 11,
          ...outlineStyle('card'),
        }}
      >
        {isVisibleOutline('card') && !activeDrag && tagPill(
          cardStyle === 'fullwidth'
            ? `📋 Carte • glisser = hauteur (${cardBox.h}px) • 2×clic = reset`
            : `📋 Carte • glisser ↕ = position • 2×clic = reset`
        )}
        {isVisibleOutline('card') && cardBox.resizableHeight && (
          <div
            onMouseDown={(e) => startDrag('card', 'resize-h', e)}
            title="Redimensionner la hauteur de la carte"
            style={{
              position: 'absolute',
              left: '50%', transform: 'translateX(-50%)',
              ...(cardBox.bottomAnchored ? { top: -4 } : { bottom: -4 }),
              width: 36, height: 7, borderRadius: 4,
              background: '#ffffff', border: `2px solid ${accent}`,
              cursor: 'ns-resize', zIndex: 20,
              boxShadow: '0 1px 4px rgba(0,0,0,0.6)',
            }}
          />
        )}
      </div>

      {/* ── 3. GAMEPLAY WINDOW (Full Width style) ── */}
      {showGameplayBox && (
        <div
          onMouseEnter={() => setHoveredId('gameplay')}
          onMouseLeave={() => setHoveredId(h => h === 'gameplay' ? null : h)}
          onMouseDown={(e) => startDrag('gameplay', 'move', e)}
          onDoubleClick={(e) => handleReset('gameplay', e)}
          style={{
            position: 'absolute',
            left: gpX * s,
            top: gpY * s,
            width: gpW * s,
            height: gpH * s,
            borderRadius: 6,
            cursor: activeDrag?.id === 'gameplay' ? 'grabbing' : 'grab',
            zIndex: 14,
            ...outlineStyle('gameplay'),
          }}
        >
          {isVisibleOutline('gameplay') && !activeDrag && tagPill(`🎬 Gameplay • 2×clic = reset`)}
          {isVisibleOutline('gameplay') && cornerHandle('gameplay', 'resize')}
        </div>
      )}

      {/* ── 4. HOOK INTRO TEXT ── */}
      {config.showHookIntro && (
        <div
          onMouseEnter={() => setHoveredId('hook')}
          onMouseLeave={() => setHoveredId(h => h === 'hook' ? null : h)}
          onMouseDown={(e) => startDrag('hook', 'move', e)}
          onDoubleClick={(e) => handleReset('hook', e)}
          style={{
            position: 'absolute',
            left: 80 * s,
            top: (hookCy - 65) * s,
            width: (W - 160) * s,
            height: 130 * s,
            borderRadius: 8,
            cursor: 'ns-resize',
            zIndex: 15,
            ...outlineStyle('hook'),
          }}
        >
          {isVisibleOutline('hook') && !activeDrag && tagPill(`🎬 Hook Intro (Y: ${Math.round((config.hookPositionY ?? 0.22) * 100)}%)`)}
        </div>
      )}

      {/* ── 5. DYNAMIC SUBTITLES (works with or without Hook Intro) ── */}
      {config.afterHookEnabled && (
        <div
          onMouseEnter={() => setHoveredId('afterHook')}
          onMouseLeave={() => setHoveredId(h => h === 'afterHook' ? null : h)}
          onMouseDown={(e) => startDrag('afterHook', 'move', e)}
          onDoubleClick={(e) => handleReset('afterHook', e)}
          style={{
            position: 'absolute',
            left: 80 * s,
            top: (afterHookCy - 55) * s,
            width: (W - 160) * s,
            height: 110 * s,
            borderRadius: 8,
            cursor: 'ns-resize',
            zIndex: 15,
            ...outlineStyle('afterHook'),
          }}
        >
          {isVisibleOutline('afterHook') && !activeDrag && tagPill(`💬 Sous-titres (Y: ${Math.round((config.afterHookPositionY ?? 0.78) * 100)}%)`)}
        </div>
      )}

      {/* ── 6. WATERMARK / LOGO ── */}
      {config.watermarkEnabled && (
        <div
          onMouseEnter={() => setHoveredId('watermark')}
          onMouseLeave={() => setHoveredId(h => h === 'watermark' ? null : h)}
          onMouseDown={(e) => startDrag('watermark', 'move', e)}
          onDoubleClick={(e) => handleReset('watermark', e)}
          onWheel={(e) => handleWheel('watermark', e)}
          style={{
            position: 'absolute',
            left: (wmCx - wmHit / 2) * s,
            top: (wmCy - wmHit / 2) * s,
            width: wmHit * s,
            height: wmHit * s,
            borderRadius: 6,
            cursor: activeDrag?.id === 'watermark' ? 'grabbing' : 'grab',
            zIndex: 18,
            ...outlineStyle('watermark'),
          }}
        >
          {isVisibleOutline('watermark') && !activeDrag && tagPill(`🖼️ Logo • molette = taille`, (wmCy - wmHit / 2) * s < 28)}
          {isVisibleOutline('watermark') && cornerHandle('watermark', 'resize')}
        </div>
      )}
    </div>
  );
}
