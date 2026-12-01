// ═══════════════════════════════════════════════════════════════
// Shared Timeline & Duration Utilities (v1.6.2)
// Keeps CanvasRenderer, OfflineExporter, PreviewTimeline, and App
// 100% synchronized on subtitle timing, ElevenLabs voice alignment,
// end padding, CTA & effective export duration.
// ═══════════════════════════════════════════════════════════════

/**
 * Return true when ElevenLabs word-level timestamp sync should drive subtitles.
 */
export function isVoiceSyncActive(config, ttsSync) {
  return Boolean(
    config?.hookTTS &&
    (config?.hookTTSProvider || 'elevenlabs') === 'elevenlabs' &&
    config?.syncSubtitlesToVoice !== false &&
    ttsSync &&
    Array.isArray(ttsSync.subLines) &&
    ttsSync.subLines.length > 0
  );
}

/**
 * Compute subtitle start, speaking span, end hold padding,
 * and total visible window (all relative to export start = 0).
 */
export function getSubtitleTiming(config, ttsSync = null) {
  const rawLines = (config?.afterHookLines || []).map(l => (l || '').trim()).filter(Boolean);
  const enabled = Boolean(config?.afterHookEnabled) && rawLines.length > 0;
  const endPadding = Math.max(0, Math.min(3.0, config?.afterHookEndPadding ?? 1.35));

  if (enabled && isVoiceSyncActive(config, ttsSync)) {
    const start = Math.max(0, ttsSync.subStart ?? 0);
    const speakEnd = Math.max(start + 0.2, ttsSync.subEnd ?? start + 0.2);
    const speakSpan = speakEnd - start;
    const totalVisibleDur = speakSpan + endPadding;
    return {
      enabled,
      voiceSynced: true,
      lines: rawLines,
      start,
      baseDur: speakSpan,
      speed: 1,
      speakSpan,
      endPadding,
      totalVisibleDur,
      end: speakEnd + endPadding,
    };
  }

  const useAfterHook = Boolean(config?.showHookIntro) && (config?.afterHookAutoStart !== false);
  const start = useAfterHook
    ? (config?.hookDuration ?? 5)
    : Math.max(0, config?.afterHookStart ?? 0);

  const baseDur = Math.max(0.5, config?.afterHookDuration ?? 4);
  const speed = Math.max(0.5, Math.min(2.5, config?.afterHookSpeed ?? 1.25));

  // Word-by-word highlight runs across speakSpan (accelerated by speed);
  // then the last word stays cleanly held for endPadding before fading out.
  const speakSpan = baseDur / speed;
  const totalVisibleDur = speakSpan + endPadding;
  const end = start + totalVisibleDur;

  return {
    enabled,
    voiceSynced: false,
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
 * Compute effective video duration including automatic anti-cut end padding,
 * optional ElevenLabs speech duration, and optional final Question / CTA block.
 */
export function getEffectiveExportDuration(config, audioDuration = 0, ttsSync = null) {
  const exportStart = Math.max(0, config?.exportStart || 0);
  const exportEnd = config?.exportEnd || audioDuration || 30;
  const baseDuration = Math.max(1, exportEnd - exportStart);

  const sub = getSubtitleTiming(config, ttsSync);
  const ctaText = (config?.outroCtaText || '').trim();
  const hasCta = Boolean(ctaText);
  const ctaDuration = hasCta ? Math.max(1.0, Math.min(5.0, config?.outroCtaDuration ?? 2.0)) : 0;

  let effectiveDuration = baseDuration;
  const minSpeechEnd = (config?.hookTTS && ttsSync?.speechEnd) ? (ttsSync.speechEnd + 0.4) : 0;

  if (sub.enabled) {
    const contentEnd = Math.max(sub.end, minSpeechEnd);
    const minNeeded = hasCta ? (contentEnd + ctaDuration) : contentEnd;
    if (minNeeded > effectiveDuration) {
      effectiveDuration = Math.ceil(minNeeded * 10) / 10;
    }
  } else {
    const minNeeded = hasCta ? Math.max(ctaDuration, minSpeechEnd + ctaDuration) : minSpeechEnd;
    if (minNeeded > effectiveDuration) {
      effectiveDuration = Math.ceil(minNeeded * 10) / 10;
    }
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
