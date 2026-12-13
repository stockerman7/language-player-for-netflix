// Pure subtitle parsing, HLS manifest parsing, normalization, and binary search.

export const MIN_CUE_DURATION = 0.15;

export function fnv1a(input) {
  let hash = 0x811c9dc5;
  const str = String(input);
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function resolveUrl(ref, baseUrl) {
  if (!ref || typeof ref !== 'string') return '';
  try {
    return new URL(ref.trim(), baseUrl).href;
  } catch {
    return ref.trim();
  }
}

export function parseHlsAttributes(raw) {
  const attrs = {};
  if (!raw || typeof raw !== 'string') return attrs;
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const key = match[1].toUpperCase();
    const val = match[3] !== undefined ? match[3] : match[2].trim();
    attrs[key] = val;
  }
  return attrs;
}

export function parseMasterManifest(text, baseUrl) {
  if (!text || typeof text !== 'string') return [];
  const lines = text.split(/\r?\n/);
  const seenUrls = new Set();
  const tracks = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = parseHlsAttributes(line.slice('#EXT-X-MEDIA:'.length));
    if ((attrs.TYPE || '').toUpperCase() !== 'SUBTITLES') continue;
    if (!attrs.URI) continue;

    const url = resolveUrl(attrs.URI, baseUrl);
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const language = (attrs.LANGUAGE || 'und').trim();
    const forced = (attrs.FORCED || '').toUpperCase() === 'YES';
    const isDefault = (attrs.DEFAULT || '').toUpperCase() === 'YES';
    const characteristics = (attrs.CHARACTERISTICS || '').trim();
    const isSDH = /describes-music-and-sound|transcribes-spoken-dialog/i.test(characteristics);
    const rawName = (attrs.NAME || language).trim();
    const label = rawName;

    const id = fnv1a(`${language}|${label}|${forced ? 'F' : ''}|${url}`);
    tracks.push({
      id,
      language,
      label,
      url,
      forced,
      default: isDefault,
      groupId: attrs['GROUP-ID'] || '',
      characteristics,
      isSDH,
    });
  }

  return tracks;
}

export function parseMediaPlaylist(text, baseUrl) {
  if (!text || typeof text !== 'string') {
    return { targetDuration: 0, mediaSequence: 0, totalDuration: 0, segments: [] };
  }

  const lines = text.split(/\r?\n/);
  let targetDuration = 0;
  let mediaSequence = 0;
  let cumulativeTime = 0;
  let pendingDuration = null;
  let pendingDiscontinuity = false;
  let segmentIndex = 0;
  const segments = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const val = Number(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(val)) targetDuration = val;
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const val = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length));
      if (Number.isFinite(val)) mediaSequence = val;
      continue;
    }

    if (line === '#EXT-X-DISCONTINUITY') {
      pendingDiscontinuity = true;
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const body = line.slice('#EXTINF:'.length);
      const commaIdx = body.indexOf(',');
      const durStr = commaIdx >= 0 ? body.slice(0, commaIdx) : body;
      const dur = Number(durStr.trim());
      pendingDuration = Number.isFinite(dur) && dur >= 0 ? dur : 0;
      continue;
    }

    if (line.startsWith('#')) continue;

    if (pendingDuration !== null) {
      const url = resolveUrl(line, baseUrl);
      segments.push({
        index: segmentIndex,
        sequence: mediaSequence + segmentIndex,
        url,
        duration: pendingDuration,
        timelineStart: cumulativeTime,
        discontinuity: pendingDiscontinuity,
      });
      cumulativeTime += pendingDuration;
      segmentIndex += 1;
      pendingDuration = null;
      pendingDiscontinuity = false;
    }
  }

  return {
    targetDuration,
    mediaSequence,
    totalDuration: cumulativeTime,
    segments,
  };
}

export function parseTimecode(str) {
  if (!str || typeof str !== 'string') return NaN;
  const clean = str.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h * 3600 + m * 60 + s;
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return m * 60 + s;
    }
  }
  return NaN;
}

export function parseTimestampMap(text) {
  if (!text || typeof text !== 'string') return null;
  const match = text.match(/X-TIMESTAMP-MAP=([^\r\n]+)/i);
  if (!match) return null;
  const line = match[1];
  const localMatch = line.match(/LOCAL:([0-9:.]+)/i);
  const mpegMatch = line.match(/MPEGTS:(\d+)/i);
  if (!localMatch || !mpegMatch) return null;

  const localSeconds = parseTimecode(localMatch[1]);
  const mpegts = Number(mpegMatch[1]);
  if (!Number.isFinite(localSeconds) || !Number.isFinite(mpegts)) return null;

  const mpegSeconds = mpegts / 90_000;
  return {
    localSeconds,
    mpegts,
    mpegSeconds,
    offset: mpegSeconds - localSeconds,
  };
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lrm: '',
  rlm: '',
};

export function decodeHtmlEntities(text) {
  if (!text || typeof text !== 'string') return '';
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity[0] === '#') {
      const codePoint =
        entity[1] === 'x' || entity[1] === 'X'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
      return full;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
      ? NAMED_ENTITIES[lower]
      : full;
  });
}

export function cleanSubtitleText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const withoutTags = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip WebVTT cue payload tags (<c.color>, <i>, </b>, <v Speaker>, <00:01:02.000>)
    .replace(/<\/?[^>\n]+>/g, '');
  const decoded = decodeHtmlEntities(withoutTags);
  const lines = decoded
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  return lines.join('\n').trim();
}

export function parseVtt(text) {
  if (!text || typeof text !== 'string') {
    return { timestampMap: null, cues: [] };
  }
  const clean = text.replace(/^\uFEFF/, '');
  const timestampMap = parseTimestampMap(clean);
  const blocks = clean.split(/\r?\n\s*\r?\n/);
  const cues = [];

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;

    const firstTrim = lines[0].trim();
    if (
      firstTrim.startsWith('WEBVTT') ||
      firstTrim.startsWith('NOTE') ||
      firstTrim.startsWith('STYLE') ||
      firstTrim.startsWith('REGION') ||
      firstTrim.startsWith('X-TIMESTAMP-MAP')
    ) {
      continue;
    }

    let timingIdx = 0;
    if (!lines[0].includes('-->')) {
      if (lines.length >= 2 && lines[1].includes('-->')) {
        timingIdx = 1;
      } else {
        continue;
      }
    }

    const timingLine = lines[timingIdx];
    const arrowParts = timingLine.split('-->');
    if (arrowParts.length < 2) continue;

    const start = parseTimecode(arrowParts[0].trim());
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const end = parseTimecode(endToken);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    const rawText = lines.slice(timingIdx + 1).join('\n');
    const cleaned = cleanSubtitleText(rawText);
    if (!cleaned) continue;

    cues.push({ start, end, text: cleaned });
  }

  return { timestampMap, cues };
}

export function parseSrt(text) {
  if (!text || typeof text !== 'string') {
    return { timestampMap: null, cues: [] };
  }
  const clean = text.replace(/^\uFEFF/, '');
  const blocks = clean.split(/\r?\n\s*\r?\n/);
  const cues = [];

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length < 2) continue;

    let timingIdx = 0;
    if (!lines[0].includes('-->')) {
      if (lines[1].includes('-->')) timingIdx = 1;
      else continue;
    }

    const arrowParts = lines[timingIdx].split('-->');
    if (arrowParts.length < 2) continue;

    const start = parseTimecode(arrowParts[0].trim());
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const end = parseTimecode(endToken);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    const rawText = lines.slice(timingIdx + 1).join('\n');
    const cleaned = cleanSubtitleText(rawText);
    if (!cleaned) continue;

    cues.push({ start, end, text: cleaned });
  }

  return { timestampMap: null, cues };
}

export function parseSubtitleSegment(text) {
  if (!text || typeof text !== 'string') {
    return { timestampMap: null, cues: [] };
  }
  const head = text.replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('WEBVTT')) return parseVtt(text);
  return parseSrt(text);
}

export function normalizeCues(rawCues, { minDuration = MIN_CUE_DURATION } = {}) {
  if (!Array.isArray(rawCues) || rawCues.length === 0) return [];

  const cleaned = [];
  for (const cue of rawCues) {
    if (!cue || typeof cue !== 'object') continue;
    const start = Number(cue.start);
    const rawEnd = Number(cue.end);
    const text = typeof cue.text === 'string' ? cue.text.trim() : '';
    if (!text || !Number.isFinite(start) || !Number.isFinite(rawEnd)) continue;
    if (start < 0) continue;
    const end = Math.max(rawEnd, start + minDuration);
    const baseStart = Number.isFinite(Number(cue.baseStart)) ? Math.max(0, Number(cue.baseStart)) : start;
    const baseEnd = Number.isFinite(Number(cue.baseEnd))
      ? Math.max(baseStart + minDuration, Number(cue.baseEnd))
      : Math.max(baseStart + minDuration, end);
    cleaned.push({ start, end, baseStart, baseEnd, text });
  }

  cleaned.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return a.end - b.end;
    return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
  });

  // Deduplicate exact/near-duplicate cues and merge identical text split across HLS segments
  const merged = [];
  for (const cue of cleaned) {
    let absorbed = false;
    for (let i = merged.length - 1; i >= 0 && i >= merged.length - 6; i--) {
      const prev = merged[i];
      if (prev.text === cue.text) {
        const sameTiming =
          Math.abs(prev.start - cue.start) <= 0.05 &&
          Math.abs(prev.end - cue.end) <= 0.05;
        const contiguousOverlap = cue.start <= prev.end + 0.08 && cue.start >= prev.start - 0.05;
        if (sameTiming || contiguousOverlap) {
          prev.start = Math.min(prev.start, cue.start);
          prev.end = Math.max(prev.end, cue.end);
          prev.baseStart = Math.min(prev.baseStart, cue.baseStart);
          prev.baseEnd = Math.max(prev.baseEnd, cue.baseEnd);
          absorbed = true;
          break;
        }
      }
      if (cue.start - prev.end > 0.2) break;
    }
    if (!absorbed) {
      merged.push({
        start: cue.start,
        end: cue.end,
        baseStart: cue.baseStart,
        baseEnd: cue.baseEnd,
        text: cue.text,
      });
    }
  }

  // Deterministic sync-invariant FNV-1a ID assignment based on original unshifted (baseStart|baseEnd|text).
  // When a sync offset is active, also attach `legacyId` (shifted start|end|text) so previously cached
  // chunks under shifted IDs can be transparently migrated via reconcileShiftedChunkCache().
  const idCounts = new Map();
  const legacyCounts = new Map();
  return merged.map((cue) => {
    const baseKey = `${cue.baseStart.toFixed(3)}|${cue.baseEnd.toFixed(3)}|${cue.text}`;
    const count = idCounts.get(baseKey) || 0;
    idCounts.set(baseKey, count + 1);
    const id = fnv1a(count === 0 ? baseKey : `${baseKey}#${count}`);

    const shiftedKey = `${cue.start.toFixed(3)}|${cue.end.toFixed(3)}|${cue.text}`;
    const lCount = legacyCounts.get(shiftedKey) || 0;
    legacyCounts.set(shiftedKey, lCount + 1);

    const isShifted =
      Math.abs(cue.start - cue.baseStart) >= 0.005 || Math.abs(cue.end - cue.baseEnd) >= 0.005;
    const legacyId = isShifted ? fnv1a(lCount === 0 ? shiftedKey : `${shiftedKey}#${lCount}`) : null;

    const out = {
      id,
      start: cue.start,
      end: cue.end,
      baseStart: cue.baseStart,
      baseEnd: cue.baseEnd,
      text: cue.text,
    };
    if (legacyId && legacyId !== id) {
      out.legacyId = legacyId;
    }
    return out;
  });
}

export function cueIndexAt(cues, time) {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(time)) {
    return -1;
  }

  // Binary search for the rightmost cue with cue.start <= time
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= time) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return -1;

  // Walk backwards across a short window to handle overlapping cues where an earlier cue is still active
  for (let i = candidate; i >= 0 && i >= candidate - 8; i--) {
    if (cues[i].start <= time && time < cues[i].end) {
      return i;
    }
  }

  return -1;
}

export function formatTimestamp(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatTimestampPrecise(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.00';
  const totalCentis = Math.round(seconds * 100);
  const cs = totalCentis % 100;
  const totalSec = Math.floor(totalCentis / 100);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  const cc = String(cs).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}.${cc}` : `${mm}:${ss}.${cc}`;
}
