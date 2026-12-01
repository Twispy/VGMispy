// ═══════════════════════════════════════════════════════════════
// Shared Timeline & Duration Utilities (v1.6.0)
// Keeps CanvasRenderer, OfflineExporter, PreviewTimeline, and App
// 100% synchronized on subtitle timing, end padding, CTA & duration.
// ═══════════════════════════════════════════════════════════════

/**
 * Compute subtitle start, accelerated speaking span, end hold padding,
 * and total visible window (all relative to export start = 0).
 */
export function getSubtitleTiming(config) {
  const rawLines = (config?.afterHookLines || []).map(l => (l || '').trim()).filter(Boolean);
  const enabled = Boolean(config?.afterHookEnabled) && rawLines.length > 0;
  const useAfterHook = Boolean(config?.showHookIntro) && (config?.afterHookAutoStart !== false);
  const start = useAfterHook
    ? (config?.hookDuration ?? 5)
    : Math.max(0, config?.afterHookStart ?? 0);

  const baseDur = Math.max(0.5, config?.afterHookDuration ?? 4);
  const speed = Math.max(0.5, Math.min(2.5, config?.afterHookSpeed ?? 1.25));
  const endPadding = Math.max(0, Math.min(3.0, config?.afterHookEndPadding ?? 1.35));

  // Word-by-word highlight runs across speakSpan (accelerated by speed);
  // then the last word stays cleanly held for endPadding before fading out.
  const speakSpan = baseDur / speed;
  const totalVisibleDur = speakSpan + endPadding;
  const end = start + totalVisibleDur;

  return {
    enabled,
    lines: rawLines,
    start,
    baseDur,
    speed,
    speakSpan,
    endPadding,
    totalVisibleDur,
    end,
  };
}

/**
 * Compute effective video duration including automatic anti-cut end padding
 * and optional final Question / CTA block (default 2.0s at the end).
 */
export function getEffectiveExportDuration(config, audioDuration = 0) {
  const exportStart = Math.max(0, config?.exportStart || 0);
  const exportEnd = config?.exportEnd || audioDuration || 30;
  const baseDuration = Math.max(1, exportEnd - exportStart);

  const sub = getSubtitleTiming(config);
  const ctaText = (config?.outroCtaText || '').trim();
  const hasCta = Boolean(ctaText);
  const ctaDuration = hasCta ? Math.max(1.0, Math.min(5.0, config?.outroCtaDuration ?? 2.0)) : 0;

  let effectiveDuration = baseDuration;
  if (sub.enabled) {
    // Ensure subtitles + end padding never get cut off; if CTA is set, leave room after subtitles
    const minNeeded = hasCta ? (sub.end + ctaDuration) : sub.end;
    if (minNeeded > effectiveDuration) {
      effectiveDuration = Math.ceil(minNeeded * 10) / 10;
    }
  } else if (hasCta && ctaDuration > effectiveDuration) {
    effectiveDuration = ctaDuration;
  }

  const ctaStart = hasCta ? Math.max(0, effectiveDuration - ctaDuration) : effectiveDuration;
  const ctaEnd = effectiveDuration;
  const extendedBy = Math.max(0, effectiveDuration - baseDuration);

  return {
    exportStart,
    baseDuration,
    effectiveDuration,
    extendedBy,
    sub,
    hasCta,
    ctaText,
    ctaDuration,
    ctaStart,
    ctaEnd,
  };
}
