// Developer-oriented text for speech. Commands, paths, flags, and identifiers
// read as words instead of being swallowed or misread by the TTS normalizer
// (which turns word/word into "word or word" and drops punctuation).
//
// The spoken words these rules add (slash, dot, dash, ...) are also the words
// caption alignment treats as optional, because the rendered reply keeps the
// punctuation and has no matching token for them.

const WORD_CHAR = /[\p{L}\p{N}]/u;

const CODE_SYMBOLS = {
  "/": "slash",
  "\\": "backslash",
  ".": "dot",
  "_": "underscore",
  "-": "dash",
  "=": "equals",
  ":": "colon",
  "@": "at",
  "#": "hash",
  "~": "tilde",
  "*": "star",
  "?": "question mark",
  "&": "and",
  "|": "pipe",
  "<": "less than",
  ">": "greater than",
  "(": "open paren",
  ")": "close paren",
  "[": "open bracket",
  "]": "close bracket",
  "{": "open brace",
  "}": "close brace",
  "+": "plus",
  "%": "percent",
  "$": "dollar",
  "^": "caret",
  "!": "bang"
};

// Prose keeps surrounding punctuation (parentheses, quotes, commas), so only
// the characters that make a token a path, flag, or identifier expand.
const PROSE_SYMBOLS = {
  "/": "slash",
  "\\": "backslash",
  ".": "dot",
  "_": "underscore",
  "-": "dash",
  "=": "equals",
  ":": "colon",
  "@": "at",
  "#": "hash",
  "~": "tilde",
  "*": "star",
  "?": "question mark",
  "&": "and",
  "|": "pipe",
  "!": "bang",
  "<": "less than",
  ">": "greater than",
  "+": "plus",
  "%": "percent",
  "$": "dollar"
};

// Words that may be spoken for punctuation or inserted by the TTS normalizer
// without a matching rendered token. Alignment skips them when they are absent.
export const SPOKEN_SYMBOL_WORDS = new Set([
  ...Object.values(CODE_SYMBOLS).flatMap((word) => word.split(" ")),
  "or",
  "per",
  "without",
  "with",
  "not",
  "applicable",
  "point"
]);

function isWordChar(ch) {
  return WORD_CHAR.test(ch);
}

// Expand one whitespace-free run with the given symbol table. Non-symbol
// punctuation stays in the spoken text so sentence pauses survive.
function expandRun(run, symbols) {
  let speak = "";
  let i = 0;
  while (i < run.length) {
    const ch = run[i];
    if (isWordChar(ch)) {
      let j = i + 1;
      while (j < run.length && isWordChar(run[j])) j += 1;
      speak += run.slice(i, j);
      i = j;
      continue;
    }
    const word = symbols[ch];
    if (word !== undefined) {
      speak += " " + word + " ";
      i += 1;
      continue;
    }
    speak += ch;
    i += 1;
  }
  return speak;
}

// Inline code is always code, so every mapped punctuation mark is spoken.
export function speakCode(text) {
  const parts = [];
  for (const match of String(text).matchAll(/\S+/gu)) {
    parts.push(expandRun(match[0], CODE_SYMBOLS));
  }
  return parts.join(" ").replace(/[ \t]+/g, " ").trim();
}

// Leading and trailing punctuation that wraps a prose token rather than
// belonging to it. A trailing period stays a sentence break, not "dot".
const EDGE_LEAD = new Set(["(", '"', "'", "[", "{", "<"]);
const EDGE_TAIL = new Set([")", '"', "'", "]", "}", ">", ",", ".", ";", ":", "!", "?"]);

function splitEdges(run) {
  let start = 0;
  let end = run.length;
  while (start < end && EDGE_LEAD.has(run[start])) start += 1;
  while (end > start && EDGE_TAIL.has(run[end - 1])) end -= 1;
  return { lead: run.slice(0, start), core: run.slice(start, end), tail: run.slice(end) };
}

// True when a dot joins parts of a file name, version, domain, or identifier.
// Single-letter segments are initialisms (e.g., U.S., e.g.), not extensions,
// unless the segment is a lowercase file extension after a real stem (foo.c).
function hasExpandableDot(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== ".") continue;
    const prev = i > 0 ? text[i - 1] : "";
    const next = i + 1 < text.length ? text[i + 1] : "";
    if (!isWordChar(prev) || !isWordChar(next)) continue;
    let end = i + 1;
    while (end < text.length && isWordChar(text[end])) end += 1;
    const nextLength = end - (i + 1);
    if (nextLength >= 2) return true;
    if (nextLength === 1 && next === next.toLowerCase() && next !== next.toUpperCase()) {
      let start = i - 1;
      while (start > 0 && isWordChar(text[start - 1])) start -= 1;
      if (i - start >= 2) return true;
    }
    if (nextLength === 1 && /\d/.test(prev) && /\d/.test(next)) return true;
  }
  return false;
}

const URL_START = /^[a-z][a-z0-9+.-]*:\/\//i;
const DEVELOPER_CORE = /[\/\\._=:@#~*?+%$&|!<>]/;

// A prose token worth spelling out: a path, flag, dotted name, identifier,
// assignment, host:port, variable, or C++/C# style name.
function looksLikeDeveloperRun(core) {
  if (core === "") return false;
  if (/^--?[A-Za-z]/.test(core)) return true;
  if (!DEVELOPER_CORE.test(core)) return false;
  if (URL_START.test(core) || /^www\./i.test(core)) return false;
  if (core.includes("\\")) return true;
  const slash = core.includes("/");
  const dotted = hasExpandableDot(core);
  const startsPath =
    (core.startsWith("/") && core.length > 1) ||
    core.startsWith("./") ||
    core.startsWith("../") ||
    core.startsWith("~/") ||
    /^[A-Za-z]:\\/.test(core);
  const slashCount = (core.match(/[\\/]/g) ?? []).length;
  if (slash && (startsPath || slashCount >= 2 || dotted || core.startsWith("@"))) return true;
  if (/[A-Za-z0-9]_[A-Za-z0-9]/.test(core)) return true;
  if (/^_[A-Za-z0-9]/.test(core) || /[A-Za-z0-9]_$/.test(core)) return true;
  if (dotted) return true;
  if (/[A-Za-z0-9]=[A-Za-z0-9]/.test(core)) return true;
  if (/^[A-Za-z][A-Za-z0-9.-]*:\d+$/.test(core)) return true;
  if (/^[A-Za-z][A-Za-z0-9_-]*:[A-Za-z0-9_-]+$/.test(core)) return true;
  if (/^\$[A-Za-z_]/.test(core) || /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(core)) return true;
  if (/^[A-Za-z]#$/.test(core) || /[A-Za-z]\+\+$/.test(core)) return true;
  if (/^\.[A-Za-z][A-Za-z0-9_-]*$/.test(core)) return true;
  if (/[?*]\.[A-Za-z0-9]/.test(core)) return true;
  if (/[?*]/.test(core) && (dotted || slash || /^[?*]/.test(core))) return true;
  if (/^(?:&&|\|\||!=|==|<=|>=|->|=>|::|[<>=])$/.test(core)) return true;
  if (/&&|\|\||!=|==|<=|>=|->|=>|::|[<>]/.test(core)) return true;
  return false;
}

// Expand developer tokens in prose. Normal words and prose punctuation are
// left alone; only tokens that look like code or paths are spelled out.
export function speakDeveloperText(text) {
  return String(text).replace(/\S+/gu, (run) => {
    if (/^[A-Za-z0-9]+$/.test(run)) return run;
    if (/^(?:&&|\|\||!=|==|<=|>=|->|=>|::|[<>=])$/.test(run)) {
      return expandRun(run, PROSE_SYMBOLS).replace(/[ \t]+/g, " ").trim();
    }
    const edges = splitEdges(run);
    if (!looksLikeDeveloperRun(edges.core)) return run;
    const spoken = expandRun(edges.core, PROSE_SYMBOLS).replace(/[ \t]+/g, " ").trim();
    return edges.lead + spoken + edges.tail;
  });
}
