// Clean-Room Netflix subtitle parser for IMSC 1.1 / TTML (.nfimsc, .dfxp, .ttml2)
// and Netflix WebVTT (.nfvtt, .vtt).
//
// Features:
// - Dynamic ttp:tickRate reading (never hardcoded)
// - 3-priority TTML timestamp parsing: tick (t) -> offset (h|m|s|ms) -> clock ([[HH:]MM:]SS[.mmm])
// - Namespace-agnostic <p> collection & tts:origin vertical Y sorting for simultaneous lines
// - Simultaneous cue merging (top-to-bottom) for single-index cueIndexAt / SubtitleOverlay compatibility
// - <style> tts:ruby role resolution with base-only flattening (omits furigana reading spans)
// - Empty/control-only cue filtering and WebVTT RTL/tag cleanup
// - Works in both Browser (DOMParser) and Node.js unit tests (pure-JS XML fallback)

import { decodeHtmlEntities, parseVtt } from '../core/subtitles.js';

const TTML_PARAM_NS = 'http://www.w3.org/ns/ttml#parameter';
const TTML_STYLE_NS = 'http://www.w3.org/ns/ttml#styling';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

const TICK_RE = /^([0-9]+(?:\.[0-9]+)?)t$/;
const OFFSET_RE = /^([0-9]+(?:\.[0-9]+)?)(h|m|s|ms)$/;
const ORIGIN_PCT_RE = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)%\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+))%\s*$/;
const RUBY_OMIT_ROLES = new Set(['text', 'textcontainer', 'delimiter']);
const RUBY_OMIT_TAGS = new Set(['rt', 'rp']);

/**
 * Parse a TTML timestamp into an integer millisecond value (Math.floor),
 * or NaN if invalid.
 *
 * Priority:
 *  1. Tick unit (`t`) using dynamic `tickRate`
 *  2. Offset unit (`h`, `m`, `s`, `ms`)
 *  3. Clock format (`[[HH:]MM:]SS[.mmm]`)
 */
export function parseTtmlTimestampMs(raw, tickRate = undefined) {
  if (typeof raw !== 'string') return NaN;
  const s = raw.trim();
  if (!s) return NaN;

  // 1. Tick unit (e.g. "123456789t")
  const tickMatch = s.match(TICK_RE);
  if (tickMatch) {
    if (typeof tickRate !== 'number' || !Number.isFinite(tickRate) || tickRate <= 0) {
      return NaN;
    }
    const ticks = Number(tickMatch[1]);
    if (!Number.isFinite(ticks)) return NaN;
    return Math.floor((ticks / tickRate) * 1000);
  }

  // 2. Offset unit (e.g. "1.5s", "500ms", "2m", "1h")
  const offsetMatch = s.match(OFFSET_RE);
  if (offsetMatch) {
    const val = Number(offsetMatch[1]);
    if (!Number.isFinite(val)) return NaN;
    const unit = offsetMatch[2];
    if (unit === 'h') return Math.floor(val * 3_600_000);
    if (unit === 'm') return Math.floor(val * 60_000);
    if (unit === 's') return Math.floor(val * 1_000);
    if (unit === 'ms') return Math.floor(val);
    return NaN;
  }

  // 3. Clock format ("[[HH:]MM:]SS[.mmm]")
  if (s.includes(':')) {
    const parts = s.split(':');
    if (parts.length < 2 || parts.length > 3) return NaN;
    let hours = 0;
    let minutes = 0;
    let seconds = NaN;
    if (parts.length === 3) {
      hours = Number(parts[0]);
      minutes = Number(parts[1]);
      seconds = parseFloat(parts[2]);
    } else {
      minutes = Number(parts[0]);
      seconds = parseFloat(parts[1]);
    }
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
      return NaN;
    }
    return Math.floor(seconds * 1000) + Math.floor(minutes) * 60_000 + Math.floor(hours) * 3_600_000;
  }

  return NaN;
}

/**
 * Strip invisible/control characters to test whether a subtitle cue has actual visible text.
 */
export function hasVisibleSubtitleContent(text) {
  if (typeof text !== 'string' || !text) return false;
  const visible = text
    .replace(/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]+/gu, '')
    .trim();
  return visible.length > 0;
}

function localTagName(rawName) {
  if (!rawName || typeof rawName !== 'string') return '';
  const idx = rawName.indexOf(':');
  return (idx >= 0 ? rawName.slice(idx + 1) : rawName).toLowerCase();
}

/**
 * Lightweight pure-JS XML parser fallback (for Node.js unit tests where DOMParser is absent).
 * Produces lightweight element/text nodes matching our minimal traversal helpers.
 */
function parseXmlFallback(xmlText) {
  const root = { type: 'element', name: '#document', localName: '#document', attrs: {}, children: [] };
  const stack = [root];
  const tokenRe =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)\s*>|([^<]+)/g;

  let match;
  while ((match = tokenRe.exec(xmlText)) !== null) {
    const parent = stack[stack.length - 1];
    if (match[1] !== undefined) {
      // CDATA
      parent.children.push({ type: 'text', value: match[1] });
    } else if (match[2] !== undefined) {
      // Closing tag
      const closeLocal = localTagName(match[2]);
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].localName === closeLocal) {
          stack.length = i;
          break;
        }
      }
    } else if (match[3] !== undefined) {
      // Opening or self-closing tag
      const rawName = match[3];
      const rawAttrs = match[4] || '';
      const selfClosing = match[5] === '/';
      const attrs = {};
      const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let am;
      while ((am = attrRe.exec(rawAttrs)) !== null) {
        attrs[am[1]] = decodeHtmlEntities(am[2] !== undefined ? am[2] : am[3]);
      }
      const el = {
        type: 'element',
        name: rawName,
        localName: localTagName(rawName),
        attrs,
        children: [],
      };
      parent.children.push(el);
      if (!selfClosing) {
        stack.push(el);
      }
    } else if (match[6] !== undefined) {
      // Text node
      parent.children.push({ type: 'text', value: decodeHtmlEntities(match[6]) });
    }
  }

  return root;
}

function domNodeToAst(node) {
  if (!node) return null;
  if (node.nodeType === 3 || node.nodeType === 4) {
    return { type: 'text', value: node.nodeValue || '' };
  }
  if (node.nodeType !== 1) return null;

  const attrs = {};
  if (node.attributes) {
    for (let i = 0; i < node.attributes.length; i++) {
      const a = node.attributes[i];
      attrs[a.name] = a.value;
    }
  }

  // Also explicitly capture standard namespaced attributes for uniform lookup
  if (typeof node.getAttributeNS === 'function') {
    const tickRate = node.getAttributeNS(TTML_PARAM_NS, 'tickRate');
    if (tickRate !== null) attrs['ttp:tickRate'] = tickRate;
    const xmlId = node.getAttributeNS(XML_NS, 'id');
    if (xmlId !== null) attrs['xml:id'] = xmlId;
    const origin = node.getAttributeNS(TTML_STYLE_NS, 'origin');
    if (origin !== null) attrs['tts:origin'] = origin;
    const ruby = node.getAttributeNS(TTML_STYLE_NS, 'ruby');
    if (ruby !== null) attrs['tts:ruby'] = ruby;
  }

  const children = [];
  if (node.childNodes) {
    for (let i = 0; i < node.childNodes.length; i++) {
      const childAst = domNodeToAst(node.childNodes[i]);
      if (childAst) children.push(childAst);
    }
  }

  return {
    type: 'element',
    name: node.tagName || '',
    localName: localTagName(node.localName || node.tagName || ''),
    attrs,
    children,
  };
}

function parseXmlToAst(xmlText) {
  if (typeof DOMParser === 'function') {
    try {
      const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
      if (doc && doc.documentElement && localTagName(doc.documentElement.tagName) !== 'parsererror') {
        const hasParserError = doc.getElementsByTagName('parsererror').length > 0;
        if (!hasParserError) {
          const rootEl = domNodeToAst(doc.documentElement);
          if (rootEl) {
            return { type: 'element', name: '#document', localName: '#document', attrs: {}, children: [rootEl] };
          }
        }
      }
    } catch {
      // Fall back to pure-JS XML parser
    }
  }
  return parseXmlFallback(xmlText);
}

function getAttrByLocalName(el, localName, preferredNames = []) {
  if (!el || !el.attrs) return null;
  for (const name of preferredNames) {
    if (Object.prototype.hasOwnProperty.call(el.attrs, name)) {
      return el.attrs[name];
    }
  }
  const target = localName.toLowerCase();
  for (const [k, v] of Object.entries(el.attrs)) {
    if (localTagName(k) === target) return v;
  }
  return null;
}

function collectElementsByLocalName(root, targetLocal, out = [], ancestorRegion = null) {
  if (!root || root.type !== 'element') return out;
  const ownRegion = getAttrByLocalName(root, 'region', ['region']);
  const effectiveRegion = ownRegion || ancestorRegion;

  if (root.localName === targetLocal) {
    out.push({ el: root, inheritedRegion: effectiveRegion });
  }
  for (const child of root.children) {
    if (child.type === 'element') {
      collectElementsByLocalName(child, targetLocal, out, effectiveRegion);
    }
  }
  return out;
}

function parseRegionOriginY(originStr) {
  if (typeof originStr !== 'string') return NaN;
  const m = originStr.match(ORIGIN_PCT_RE);
  if (!m) return NaN;
  const y = Number(m[1]);
  return Number.isFinite(y) ? y : NaN;
}

function resolveRubyRole(el, styleRubyMap) {
  const inlineRuby = getAttrByLocalName(el, 'ruby', ['tts:ruby']);
  if (inlineRuby) return String(inlineRuby).trim().toLowerCase();

  const styleAttr = getAttrByLocalName(el, 'style', ['style']);
  if (!styleAttr) return '';

  const ids = String(styleAttr).trim().split(/\s+/);
  for (const id of ids) {
    if (id && styleRubyMap.has(id)) {
      return styleRubyMap.get(id);
    }
  }
  return '';
}

/**
 * Recursively flatten a <p> element into plain text:
 * - <br> -> '\n'
 * - ruby reading spans (tts:ruby="text" / <rt> / <rp>) -> omitted (base text only)
 */
function flattenParagraphText(node, styleRubyMap) {
  if (!node) return '';
  if (node.type === 'text') {
    return node.value || '';
  }
  if (node.type !== 'element') return '';

  const tag = node.localName;
  if (tag === 'br') return '\n';
  if (RUBY_OMIT_TAGS.has(tag)) return '';

  const rubyRole = resolveRubyRole(node, styleRubyMap);
  if (rubyRole && RUBY_OMIT_ROLES.has(rubyRole)) {
    return '';
  }

  let out = '';
  for (const child of node.children) {
    out += flattenParagraphText(child, styleRubyMap);
  }
  return out;
}

function cleanCueText(rawText) {
  if (typeof rawText !== 'string' || !rawText) return '';
  const normalized = rawText
    .replace(/\u2063/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const lines = normalized
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => hasVisibleSubtitleContent(line));

  return lines.join('\n').trim();
}

/**
 * Parse Netflix IMSC 1.1 / TTML / DFXP XML into raw cues in seconds:
 *   Array<{ start: number, end: number, text: string }>
 */
export function parseNetflixTtml(xmlText) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) return [];
  const cleanXml = xmlText.replace(/^\uFEFF/, '');
  const ast = parseXmlToAst(cleanXml);

  // 1. Locate <tt> root and read dynamic ttp:tickRate
  const ttNodes = collectElementsByLocalName(ast, 'tt');
  const ttRoot = ttNodes.length > 0 ? ttNodes[0].el : ast;
  const rawTickRate = getAttrByLocalName(ttRoot, 'tickRate', ['ttp:tickRate', 'tickRate']);
  const parsedTickRate = Number(rawTickRate || '');
  const tickRate = Number.isFinite(parsedTickRate) && parsedTickRate > 0 ? parsedTickRate : undefined;

  // 2. Collect <region> xml:id -> vertical Y% (tts:origin)
  const regionYById = new Map();
  const regionNodes = collectElementsByLocalName(ast, 'region');
  for (const { el } of regionNodes) {
    const id = getAttrByLocalName(el, 'id', ['xml:id', 'id']);
    const origin = getAttrByLocalName(el, 'origin', ['tts:origin', 'origin']);
    if (!id || !origin) continue;
    const y = parseRegionOriginY(origin);
    if (Number.isFinite(y)) {
      regionYById.set(String(id), y);
    }
  }

  // 3. Collect <style> xml:id -> tts:ruby role
  const styleRubyMap = new Map();
  const styleNodes = collectElementsByLocalName(ast, 'style');
  for (const { el } of styleNodes) {
    const id = getAttrByLocalName(el, 'id', ['xml:id', 'id']);
    const ruby = getAttrByLocalName(el, 'ruby', ['tts:ruby', 'ruby']);
    if (id && ruby) {
      styleRubyMap.set(String(id), String(ruby).trim().toLowerCase());
    }
  }

  // 4. Collect all <p> elements regardless of namespace or nested <div> structure
  const pNodes = collectElementsByLocalName(ast, 'p');
  const rawItems = [];

  for (let i = 0; i < pNodes.length; i++) {
    const { el, inheritedRegion } = pNodes[i];
    const beginAttr = getAttrByLocalName(el, 'begin', ['begin']);
    const endAttr = getAttrByLocalName(el, 'end', ['end']);
    const durAttr = getAttrByLocalName(el, 'dur', ['dur']);

    if (!beginAttr || (!endAttr && !durAttr)) continue;

    const startMs = parseTtmlTimestampMs(beginAttr, tickRate);
    let endMs = NaN;
    if (endAttr) {
      endMs = parseTtmlTimestampMs(endAttr, tickRate);
    } else if (durAttr && Number.isFinite(startMs)) {
      const durMs = parseTtmlTimestampMs(durAttr, tickRate);
      if (Number.isFinite(durMs)) {
        endMs = startMs + durMs;
      }
    }

    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) {
      continue;
    }

    const text = cleanCueText(flattenParagraphText(el, styleRubyMap));
    if (!text) continue;

    let regionY = NaN;
    const inlineOrigin = getAttrByLocalName(el, 'origin', ['tts:origin']);
    if (inlineOrigin) {
      regionY = parseRegionOriginY(inlineOrigin);
    }
    if (!Number.isFinite(regionY) && inheritedRegion && regionYById.has(inheritedRegion)) {
      regionY = regionYById.get(inheritedRegion);
    }

    rawItems.push({
      startMs,
      endMs,
      text,
      regionY,
      sourceIndex: i,
    });
  }

  if (rawItems.length === 0) return [];

  // 5. Primary sort by (startMs ASC, sourceIndex ASC)
  rawItems.sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.sourceIndex - b.sourceIndex;
  });

  // 6. Re-sort simultaneous startMs groups by (regionY ASC, sourceIndex ASC) when ALL items have valid regionY
  let idx = 0;
  while (idx < rawItems.length) {
    let endIdx = idx + 1;
    while (endIdx < rawItems.length && rawItems[endIdx].startMs === rawItems[idx].startMs) {
      endIdx += 1;
    }
    if (endIdx - idx >= 2) {
      let allHaveY = true;
      for (let k = idx; k < endIdx; k++) {
        if (!Number.isFinite(rawItems[k].regionY)) {
          allHaveY = false;
          break;
        }
      }
      if (allHaveY) {
        const group = rawItems.slice(idx, endIdx);
        group.sort((a, b) => {
          if (a.regionY !== b.regionY) return a.regionY - b.regionY;
          return a.sourceIndex - b.sourceIndex;
        });
        for (let k = 0; k < group.length; k++) {
          rawItems[idx + k] = group[k];
        }
      }
    }
    idx = endIdx;
  }

  // 7. Merge simultaneous cues with identical (startMs, endMs) into top-to-bottom multi-line cues
  //    so single-index cueIndexAt() and SubtitleOverlay show all simultaneous lines.
  const merged = [];
  for (const item of rawItems) {
    const prev = merged.length > 0 ? merged[merged.length - 1] : null;
    if (prev && prev.startMs === item.startMs && prev.endMs === item.endMs) {
      if (prev.text !== item.text && !prev.lines.includes(item.text)) {
        prev.lines.push(item.text);
        prev.text = prev.lines.join('\n');
      }
    } else {
      merged.push({
        startMs: item.startMs,
        endMs: item.endMs,
        lines: [item.text],
        text: item.text,
      });
    }
  }

  return merged.map((m) => ({
    start: m.startMs / 1000,
    end: m.endMs / 1000,
    text: m.text,
  }));
}

function applyNetflixVttBidi(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .split('\n')
    .map((line) => {
      let out = line;
      if (out.includes('&lrm;')) {
        out = `\u202A${out.replace(/&lrm;/gi, '')}\u202C`;
      }
      if (out.includes('&rlm;')) {
        out = `\u202B${out.replace(/&rlm;/gi, '')}\u202C`;
      }
      return out;
    })
    .join('\n');
}

/**
 * Parse Netflix WebVTT (.nfvtt / .vtt) fallback payload into raw cues in seconds.
 */
export function parseNetflixVtt(vttText) {
  if (typeof vttText !== 'string' || !vttText.trim()) return [];
  const preprocessed = applyNetflixVttBidi(
    vttText
      // Strip escaped inline VTT timestamps (&lt;00:01:02.345&gt;)
      .replace(/&lt;\d{1,2}:\d{2}:\d{2}\.\d{3}&gt;/g, '')
  );
  const { cues } = parseVtt(preprocessed);
  const filtered = [];
  for (const cue of cues) {
    if (!hasVisibleSubtitleContent(cue.text)) continue;
    const prev = filtered.length > 0 ? filtered[filtered.length - 1] : null;
    if (
      prev &&
      Math.floor(prev.start * 1000) === Math.floor(cue.start * 1000) &&
      Math.floor(prev.end * 1000) === Math.floor(cue.end * 1000)
    ) {
      if (prev.text !== cue.text) {
        prev.text = `${prev.text}\n${cue.text}`;
      }
    } else {
      filtered.push({ start: cue.start, end: cue.end, text: cue.text });
    }
  }
  return filtered;
}

/**
 * Auto-detect Netflix subtitle format (IMSC 1.1 / TTML XML vs WebVTT) and parse into
 * raw cues in seconds (`Array<{ start, end, text }>`).
 */
export function parseNetflixSubtitle(text, formatHint = '') {
  if (typeof text !== 'string' || !text.trim()) return [];
  const head = text.replace(/^\uFEFF/, '').trimStart();
  const hint = String(formatHint || '').toLowerCase();

  if (hint === 'nfvtt' || hint === 'vtt' || head.startsWith('WEBVTT')) {
    return parseNetflixVtt(text);
  }
  if (head.startsWith('<') || hint === 'nfimsc' || hint === 'dfxp' || hint === 'ttml2') {
    return parseNetflixTtml(text);
  }
  return parseNetflixVtt(text);
}
