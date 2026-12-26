import { ALIGN_WINDOW, RUN_NEEDED } from "../constants.js";
import { SPOKEN_SYMBOL_WORDS } from "../developer.js";

// Words as letter or digit runs. Each word keeps its character range in the text.
export function wordTokens(text) {
  const tokens = [];
  for (const match of String(text).matchAll(/[\p{L}\p{N}]+/gu)) {
    tokens.push({
      norm: match[0].toLowerCase(),
      text: match[0],
      start: match.index,
      end: match.index + match[0].length
    });
  }
  return tokens;
}

// The norms of a speech text, for the code-split merge on selection reads.
export function wordNorms(text) {
  return new Set(wordTokens(text).map((word) => word.norm));
}

// Group CopySpeech caption entries under each spoken word. ElevenLabs sends one
// entry per character; other engines send whole words. Both give one window per word.
// Entries are sorted once and scanned with a moving cursor, so a long fragment
// with per-character entries stays linear instead of comparing every word to
// every entry.
export function captionWords(caption) {
  const entries = Array.isArray(caption.words) ? caption.words : [];
  const words = [];
  const timed = entries
    .filter((entry) => entry.end_ms > entry.start_ms)
    .sort((a, b) => a.text_start - b.text_start);
  let cursor = 0;
  for (const token of wordTokens(caption.text)) {
    while (cursor < timed.length && timed[cursor].text_end <= token.start) cursor += 1;
    let startMs = Infinity;
    let endMs = -Infinity;
    for (let scan = cursor; scan < timed.length; scan += 1) {
      const entry = timed[scan];
      if (entry.text_start >= token.end) break;
      if (!(entry.text_end > token.start && entry.text_start < token.end)) continue;
      startMs = Math.min(startMs, entry.start_ms);
      endMs = Math.max(endMs, entry.end_ms);
    }
    if (endMs > startMs) words.push({ norm: token.norm, start_ms: startMs, end_ms: endMs });
  }
  return words;
}

export function activeWordIndex(words, position) {
  return words.findIndex((word) => position >= word.start_ms && position < word.end_ms);
}

function findNear(tokens, norm, from) {
  const highest = Math.min(tokens.length, from + ALIGN_WINDOW);
  for (let scan = from; scan < highest; scan += 1) {
    if (tokens[scan].norm === norm) return scan;
  }
  return -1;
}

// True when the next `need` words follow word i in order from token `at`.
// A word spoken for punctuation (slash, dot, dash, ...) may have no rendered
// token; skip it when it is not found instead of breaking the run.
function runAt(words, tokens, i, at, need) {
  let cursor = at + 1;
  for (let k = i + 1; k < i + need; k += 1) {
    const found = findNear(tokens, words[k].norm, cursor);
    if (found >= 0) {
      cursor = found + 1;
      continue;
    }
    if (SPOKEN_SYMBOL_WORDS.has(words[k].norm)) continue;
    return false;
  }
  return true;
}

function buildIndex(tokens) {
  const index = new Map();
  for (let i = 0; i < tokens.length; i += 1) {
    const list = index.get(tokens[i].norm);
    if (list === undefined) index.set(tokens[i].norm, [i]);
    else list.push(i);
  }
  return index;
}

function firstAtOrAfter(list, from) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid] < from) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Find word i far ahead of `from`. A run of words must follow it, so one common word cannot match alone.
// A fragment with fewer words left than RUN_NEEDED needs all of them; a single word never anchors
// unless it follows a spoken punctuation word (e.g. the "mjs" in "star dot mjs").
// Uses a norm index so a failed alignment does not scan every token for every word.
function resync(words, tokens, i, from, index) {
  const need = Math.min(RUN_NEEDED, words.length - i);
  if (need < 2) {
    const afterSymbol = i > 0 && SPOKEN_SYMBOL_WORDS.has(words[i - 1].norm);
    if (need !== 1 || !afterSymbol) return -1;
  }
  const list = index.get(words[i].norm);
  if (list === undefined) return -1;
  for (let pos = firstAtOrAfter(list, from); pos < list.length; pos += 1) {
    const scan = list[pos];
    if (runAt(words, tokens, i, scan, need)) return scan;
  }
  return -1;
}

// Map each caption word to a rendered token, in order. Reports the counts even on failure.
// The first word of each fragment uses resync, so an excerpt gap cannot pull the anchor onto a common word.
export function alignDetail(words, tokens, from) {
  const map = words.map(() => -1);
  let cursor = from;
  let mapped = 0;
  let content = 0;
  for (const word of words) {
    if (!SPOKEN_SYMBOL_WORDS.has(word.norm)) content += 1;
  }
  let mappedContent = 0;
  let index = null;
  const resyncAt = (i, at) => {
    if (index === null) index = buildIndex(tokens);
    return resync(words, tokens, i, at, index);
  };
  for (let i = 0; i < words.length; i += 1) {
    let at = mapped === 0 ? -1 : findNear(tokens, words[i].norm, cursor);
    // A near match anchors only when the following words follow it. A common
    // word inside a skipped excerpt gap fails this check, so resync finds the
    // real run. With no later run, keep the near match (TTS may respell a word).
    if (at >= 0 && !runAt(words, tokens, i, at, Math.min(RUN_NEEDED, words.length - i))) {
      const far = resyncAt(i, cursor);
      if (far >= 0) at = far;
    }
    if (at < 0) at = resyncAt(i, cursor);
    if (at < 0) continue;
    map[i] = at;
    cursor = at + 1;
    mapped += 1;
    if (!SPOKEN_SYMBOL_WORDS.has(words[i].norm)) mappedContent += 1;
  }
  const ok =
    content > 0 ? mappedContent > 0 && mappedContent * 2 >= content : mapped > 0;
  return { ok: ok, map: map, cursor: cursor, mapped: mapped };
}
