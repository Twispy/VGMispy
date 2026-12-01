// ═══════════════════════════════════════════════════════════════
// ElevenLabs Word-Level Timestamp Alignment Parser (v1.6.2)
// Converts /v1/text-to-speech/{voice_id}/with-timestamps payloads
// into exact per-line and per-word start/end timestamps.
// ═══════════════════════════════════════════════════════════════

/**
 * Decode a base64 string into a Blob (safe in Electron renderer).
 */
export function base64ToBlob(base64, mime = 'audio/mpeg') {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Build the combined script string + segment table for ElevenLabs.
 * Joining segments with '\n' gives natural spoken pauses while keeping
 * exact character boundaries for alignment parsing.
 *
 * @param {object} cfg - App config
 * @param {Array<string>} subLines - Trimmed non-empty subtitle lines
 * @param {number} defaultSubStart - Fallback start time when scope === 'subtitles'
 */
export function buildTtsSegments(cfg, subLines, defaultSubStart = 0) {
  const scope = cfg?.ttsScope || 'hook';
  const hookTxt = (cfg?.hookText || '').trim();
  const segments = [];

  if (scope === 'subtitles') {
    subLines.forEach((line, idx) => {
      segments.push({ kind: 'sub', lineIdx: idx, text: line });
    });
    return {
      text: segments.map(s => s.text).join('\n'),
      segments,
      delaySec: Math.max(0, defaultSubStart || 0),
      includesSubtitles: segments.length > 0,
    };
  }

  if (scope === 'both') {
    const includeHook = Boolean(cfg?.showHookIntro && hookTxt);
    if (includeHook) {
      segments.push({ kind: 'hook', text: hookTxt });
    }
    subLines.forEach((line, idx) => {
      segments.push({ kind: 'sub', lineIdx: idx, text: line });
    });
    return {
      text: segments.map(s => s.text).join('\n'),
      segments,
      delaySec: includeHook ? 0 : Math.max(0, defaultSubStart || 0),
      includesSubtitles: subLines.length > 0,
    };
  }

  // Default 'hook'
  const txt = hookTxt || 'You forgot this masterpiece...';
  segments.push({ kind: 'hook', text: txt });
  return {
    text: txt,
    segments,
    delaySec: 0,
    includesSubtitles: false,
  };
}

/**
 * Parse ElevenLabs `alignment` ({ characters, character_start_times_seconds,
 * character_end_times_seconds }) into exact word-level timestamps per subtitle line.
 *
 * All returned timestamps are shifted by `delaySec` so they are directly
 * relative to export start (t = 0).
 */
export function parseElevenLabsAlignment(alignment, segments, delaySec = 0) {
  if (!alignment || !Array.isArray(alignment.characters) || alignment.characters.length === 0) {
    return null;
  }

  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds || [];
  const ends = alignment.character_end_times_seconds || [];
  const n = chars.length;

  // Compute total spoken duration from alignment array
  let rawSpeechEnd = 0;
  for (let i = n - 1; i >= 0; i--) {
    const e = Number(ends[i]);
    if (Number.isFinite(e) && e > 0) {
      rawSpeechEnd = e;
      break;
    }
  }

  // Helper: advance monotonic cursor through `chars` to match a non-whitespace word
  let cursor = 0;
  function matchWord(wordText) {
    const target = wordText.toLowerCase();
    const tLen = target.length;
    if (tLen === 0) return null;

    // Skip whitespace / newlines in alignment stream
    while (cursor < n && /\s/.test(chars[cursor])) cursor++;
    if (cursor >= n) return null;

    // Search forward within a small lookahead window for the first character of the word
    const maxLook = Math.min(n - 1, cursor + 24);
    let startIdx = -1;
    const firstChar = target[0];
    for (let i = cursor; i <= maxLook; i++) {
      if ((chars[i] || '').toLowerCase() === firstChar) {
        startIdx = i;
        break;
      }
    }
    if (startIdx === -1) return null;

    // Match remaining characters of the word monotonically
    let endIdx = startIdx;
    let pos = startIdx + 1;
    for (let k = 1; k < tLen && pos < n; k++) {
      const ch = target[k];
      // Look ahead a few chars in case ElevenLabs inserted/dropped punctuation
      const lim = Math.min(n - 1, pos + 4);
      for (let j = pos; j <= lim; j++) {
        if ((chars[j] || '').toLowerCase() === ch) {
          endIdx = j;
          pos = j + 1;
          break;
        }
      }
    }

    cursor = endIdx + 1;
    const s = Number(starts[startIdx]);
    const e = Number(ends[endIdx]);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
    return {
      start: delaySec + s,
      end: delaySec + Math.max(e, s + 0.04),
    };
  }

  let hookStart = null;
  let hookEnd = null;
  const subLines = [];

  for (const seg of segments) {
    const rawWords = (seg.text || '').split(/\s+/).filter(Boolean);
    const matchedWords = rawWords.map((w) => {
      const span = matchWord(w);
      return { text: w, start: span ? span.start : null, end: span ? span.end : null };
    });

    // Fill any unmatched word gracefully by interpolating between neighbors
    let lastKnownEnd = delaySec;
    for (let i = 0; i < matchedWords.length; i++) {
      if (matchedWords[i].start !== null) {
        lastKnownEnd = matchedWords[i].end;
      } else {
        // Find next known start
        let nextKnownStart = null;
        let gapCount = 1;
        for (let j = i + 1; j < matchedWords.length; j++) {
          if (matchedWords[j].start !== null) {
            nextKnownStart = matchedWords[j].start;
            break;
          }
          gapCount++;
        }
        const spanDur = nextKnownStart !== null && nextKnownStart > lastKnownEnd
          ? (nextKnownStart - lastKnownEnd) / gapCount
          : 0.22;
        matchedWords[i].start = lastKnownEnd;
        matchedWords[i].end = lastKnownEnd + Math.max(0.06, spanDur);
        lastKnownEnd = matchedWords[i].end;
      }
    }

    if (matchedWords.length === 0) continue;

    const segStart = matchedWords[0].start;
    const segEnd = matchedWords[matchedWords.length - 1].end;

    if (seg.kind === 'hook') {
      hookStart = segStart;
      hookEnd = segEnd;
    } else if (seg.kind === 'sub') {
      subLines.push({
        lineIdx: seg.lineIdx,
        text: seg.text,
        start: segStart,
        end: segEnd,
        words: matchedWords,
      });
    }
  }

  const subStart = subLines.length > 0 ? subLines[0].start : delaySec;
  const subEnd = subLines.length > 0 ? subLines[subLines.length - 1].end : delaySec + rawSpeechEnd;

  return {
    delaySec,
    speechDuration: rawSpeechEnd,
    speechEnd: delaySec + rawSpeechEnd,
    hookStart,
    hookEnd,
    subLines,
    subStart,
    subEnd,
  };
}
