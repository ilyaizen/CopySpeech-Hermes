import { host } from "@hermes/plugin-sdk";
import { wordTokens } from "./words.js";
import {
  MESSAGE_BODY_SELECTOR,
  MESSAGE_ROOT_SELECTOR,
  REASONING_SELECTOR,
  THOUGHT_BODY_SELECTOR
} from "../constants.js";

// Document lookups for captions and reads: the reply roots, the rendered word
// tokens, and the ranges a token paints.
//
// A token is one word: { node, start, endNode, end, text, norm, code }. `node`
// and `start` mark its first character. `endNode` and `end` mark its last one.
// A word that a syntax highlighter split across text nodes has its own
// `endNode`. `text` holds the word as the node held it, or null for a merged
// token, which has no single slice to check.

// The words inside one cloned selection range, in document order. Code tokens
// carry a flag, because syntax highlighters split one word across text nodes.
export function tokensFromRange(range, speechNorms) {
  const tokens = [];
  if (range === null) return tokens;
  const root = range.commonAncestorContainer;
  if (root === null || !root.isConnected) return tokens;
  const area = root.nodeType === 3 ? root.parentElement : root;
  if (area === null) return tokens;
  const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const text = node.nodeValue ?? "";
    const first = node === range.startContainer ? range.startOffset : 0;
    const last = node === range.endContainer ? range.endOffset : text.length;
    if (last <= first) continue;
    const inCode = node.parentElement !== null && node.parentElement.closest("code, pre") !== null;
    const slice = text.slice(first, last);
    for (const token of wordTokens(slice)) {
      tokens.push({
        node: node,
        start: first + token.start,
        endNode: node,
        end: first + token.end,
        text: token.text,
        norm: token.norm,
        code: inCode
      });
    }
  }
  return mergeCodeSplits(tokens, speechNorms);
}

// Syntax highlighters split one code word across several text nodes, so the
// per-node tokens never match the spoken word ("keep" + "_mark" vs "keepmark").
// Merge adjacent code tokens while their concatenated norm exists in the spoken
// stream. The merge can only create a spoken match, never break one.
function mergeCodeSplits(tokens, speechNorms) {
  if (speechNorms === undefined || speechNorms === null || speechNorms.size === 0) {
    return tokens;
  }
  const out = [];
  let index = 0;
  while (index < tokens.length) {
    const first = tokens[index];
    if (first.code !== true) {
      out.push(first);
      index += 1;
      continue;
    }
    let merged = first;
    let cursor = index + 1;
    while (cursor < tokens.length) {
      const next = tokens[cursor];
      if (next.code !== true) break;
      const joined = merged.norm + next.norm;
      if (!speechNorms.has(joined)) break;
      merged = {
        node: first.node,
        start: first.start,
        endNode: next.endNode,
        end: next.end,
        text: null,
        norm: joined,
        code: true
      };
      cursor += 1;
    }
    out.push(merged);
    index = cursor;
  }
  return out;
}

// The chat pane the user works in. Hermes marks each chat pane with data-session-anchor:
// `session-tile:<storedId>` for a tile, `workspace` for the primary. A focused tile has
// focusedStoredSessionId = its storedId; otherwise that id is the primary's selection.
// With no anchors at all (an older Hermes), the whole document is the scope.
// Null when anchors exist but none matches, so no caption paints in the wrong chat.
function focusedPane() {
  if (document.querySelectorAll("[data-session-anchor]").length === 0) return document;
  const stored = host.state.focusedStoredSessionId?.get?.() ?? null;
  const tile = stored ? document.querySelector(anchorSelector("session-tile:" + stored)) : null;
  return tile ?? document.querySelector(anchorSelector("workspace")) ?? null;
}

function anchorSelector(anchor) {
  return '[data-session-anchor="' + String(anchor).replace(/["\\]/g, "\\$&") + '"]';
}

// The session the chat shows. Hosts without focusedSessionId fall back to activeSessionId.
export function focusedSession() {
  const atom =
    host.state.focusedSessionId !== undefined
      ? host.state.focusedSessionId
      : host.state.activeSessionId;
  return atom.get();
}

// The newest `count` assistant replies in the focused pane, oldest first.
export function recentReplyRoots(count) {
  const scope = focusedPane();
  if (scope === null) return [];
  const roots = Array.from(scope.querySelectorAll(MESSAGE_ROOT_SELECTOR));
  return roots.slice(Math.max(0, roots.length - count));
}

// Text tokens of a reply root, minus reasoning and, when asked, code blocks.
// Words keep their node and range. Code blocks are skipped for the same reason
// the spoken text skips them: CopySpeech never reads them, so a code word must
// not pull the highlight.
export function rootTokens(root, skipCode) {
  const tokens = [];
  if (root === undefined || root === null) return tokens;
  for (const body of root.querySelectorAll(MESSAGE_BODY_SELECTOR)) {
    if (body.closest(REASONING_SELECTOR) !== null) continue;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (skipCode && node.parentElement !== null && node.parentElement.closest("pre") !== null) {
        continue;
      }
      for (const token of wordTokens(node.nodeValue ?? "")) tokens.push({ ...token, node: node });
    }
  }
  return tokens;
}

// Text nodes of an expanded thought body, minus code blocks, in document order.
// The body mounts only while the disclosure is open, so a closed thought has none.
export function thoughtTextNodes(disclosure) {
  const nodes = [];
  if (disclosure === undefined || disclosure === null) return nodes;
  const body = disclosure.querySelector(THOUGHT_BODY_SELECTOR);
  if (body === null) return nodes;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement !== null && node.parentElement.closest("pre") !== null) continue;
    nodes.push(node);
  }
  return nodes;
}

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "MAIN",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "NAV",
  "UL",
  "OL",
  "LI",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "HR",
  "FIGURE",
  "FIGCAPTION",
  "DL",
  "DT",
  "DD",
  "DETAILS",
  "SUMMARY"
]);

function isBlockElement(element) {
  return BLOCK_TAGS.has(element.tagName);
}

function isHeading(element) {
  return /^H[1-6]$/.test(element.tagName);
}

function textValue(node, range) {
  const value = node.nodeValue ?? "";
  if (range === null || range === undefined) return value;
  if (!range.intersectsNode(node)) return "";
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : value.length;
  return end > start ? value.slice(start, end) : "";
}

// Text of an element or text node for one block, skipping code blocks and,
// for replies, reasoning. Block children get spaces around them so nested
// blocks never merge their words.
function inlineText(node, options) {
  if (node.nodeType === 3) return textValue(node, options.range);
  if (node.nodeType !== 1) return "";
  if (options.skipReasoning && node.matches(REASONING_SELECTOR)) return "";
  if (node.tagName === "SCRIPT" || node.tagName === "STYLE") return "";
  if (options.skipCode && node.tagName === "PRE") return "";
  if (node.tagName === "BR") return " ";
  if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
  let text = "";
  for (const child of node.childNodes) {
    const part = inlineText(child, options);
    if (part === "") continue;
    if (child.nodeType === 1 && isBlockElement(child)) text += " " + part + " ";
    else text += part;
  }
  return text;
}

function serializeBlock(element, out, options) {
  if (options.skipReasoning && element.matches(REASONING_SELECTOR)) return;
  const tag = element.tagName;
  if (tag === "SCRIPT" || tag === "STYLE") return;
  if (tag === "PRE") {
    if (options.skipCode) return;
    const text = inlineText(element, options).replace(/\s+/g, " ").trim();
    if (text !== "") out.push(text);
    return;
  }
  if (isHeading(element)) {
    const text = inlineText(element, options).replace(/\s+/g, " ").trim();
    if (text !== "") out.push("#".repeat(Number(tag[1])) + " " + text);
    return;
  }
  if (tag === "HR") {
    if (options.range === null || options.range === undefined || options.range.intersectsNode(element)) {
      out.push("---");
    }
    return;
  }
  if (tag === "UL" || tag === "OL") {
    const lines = [];
    for (const child of element.children) {
      if (child.tagName !== "LI") continue;
      if (options.skipReasoning && child.matches(REASONING_SELECTOR)) continue;
      const text = inlineText(child, options).replace(/\s+/g, " ").trim();
      if (text !== "") lines.push("- " + text);
    }
    if (lines.length > 0) out.push(lines.join("\n"));
    return;
  }
  if (tag === "TABLE") {
    const lines = [];
    for (const row of element.querySelectorAll("tr")) {
      const cells = [];
      for (const cell of row.children) {
        if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
        const text = inlineText(cell, options).replace(/\s+/g, " ").trim();
        if (text !== "") cells.push(text);
      }
      if (cells.length > 0) lines.push("| " + cells.join(" | ") + " |");
    }
    if (lines.length > 0) out.push(lines.join("\n"));
    return;
  }
  if (tag === "LI") {
    const text = inlineText(element, options).replace(/\s+/g, " ").trim();
    if (text !== "") out.push("- " + text);
    return;
  }
  if (tag === "BLOCKQUOTE" || hasBlockChild(element)) {
    serializeChildren(element, out, options);
    return;
  }
  const text = inlineText(element, options).replace(/\s+/g, " ").trim();
  if (text !== "") out.push(text);
}

function hasBlockChild(element) {
  for (const child of element.children) {
    if (isBlockElement(child)) return true;
  }
  return false;
}

function serializeChildren(parent, out, options) {
  let inline = "";
  const flush = () => {
    const text = inline.replace(/\s+/g, " ").trim();
    if (text !== "") out.push(text);
    inline = "";
  };
  for (const child of parent.childNodes) {
    if (child.nodeType === 3) {
      inline += textValue(child, options.range);
      continue;
    }
    if (child.nodeType !== 1) continue;
    if (options.skipReasoning && child.matches(REASONING_SELECTOR)) continue;
    if (child.tagName === "SCRIPT" || child.tagName === "STYLE") continue;
    if (options.skipCode && child.tagName === "PRE") continue;
    if (options.range && !options.range.intersectsNode(child)) continue;
    if (isBlockElement(child)) {
      flush();
      serializeBlock(child, out, options);
    } else if (child.tagName === "BR") {
      inline += " ";
    } else {
      inline += inlineText(child, options);
    }
  }
  flush();
}

function renderElement(element, options) {
  if (element === undefined || element === null) return "";
  const blocks = [];
  serializeChildren(element, blocks, options);
  return blocks.join("\n\n");
}

// Rendered Markdown text of one element, with headings, list items, table
// rows, and rules written back as Markdown so speech preparation can skip
// them and add sentence breaks. Blocks are separated by blank lines.
export function renderedMarkdown(element, skipReasoning) {
  return renderElement(element, {
    skipReasoning: skipReasoning === true,
    skipCode: true,
    range: null
  });
}

// Rendered Markdown text of a selection range, keeping code blocks the user
// selected. Block boundaries and heading markers survive, so a selection that
// spans a heading and a paragraph reads with a pause between them.
export function renderedMarkdownRange(range) {
  if (range === null || range === undefined || range.collapsed) return "";
  const root = range.commonAncestorContainer;
  if (root === null || !root.isConnected) return "";
  const area = root.nodeType === 3 ? root.parentElement : root;
  if (area === null) return "";
  return renderElement(area, {
    skipReasoning: false,
    skipCode: false,
    range: range
  });
}

// The rendered reply's Markdown-like text, minus reasoning and code blocks.
export function replyMarkdown(root) {
  if (root === undefined || root === null) return "";
  const blocks = [];
  for (const body of root.querySelectorAll(MESSAGE_BODY_SELECTOR)) {
    if (body.closest(REASONING_SELECTOR) !== null) continue;
    const text = renderedMarkdown(body, true);
    if (text !== "") blocks.push(text);
  }
  return blocks.join("\n\n");
}

// A thought's raw text, separated at block boundaries, or "" while closed.
export function thoughtText(disclosure) {
  if (disclosure === undefined || disclosure === null) return "";
  const body = disclosure.querySelector(THOUGHT_BODY_SELECTOR);
  if (body === null) return "";
  return renderedMarkdown(body, false);
}

// Word tokens of a thought body. Unlike rootTokens, reasoning is the target, so
// nothing is skipped for being inside a reasoning block.
export function thoughtTokens(disclosure) {
  const tokens = [];
  for (const node of thoughtTextNodes(disclosure)) {
    for (const token of wordTokens(node.nodeValue ?? "")) tokens.push({ ...token, node: node });
  }
  return tokens;
}

export function tokenRange(token) {
  const range = document.createRange();
  range.setStart(token.node, token.start);
  range.setEnd(token.endNode ?? token.node, token.end);
  return range;
}

function fitsNode(node, offset) {
  const value = node.nodeValue;
  return value !== null && value !== undefined && offset >= 0 && offset <= value.length;
}

// True while the token still points at its words. Markdown re-renders can change
// a text node in place, and a range over stale offsets throws. A caller that
// sees false must drop its alignment and align again.
export function tokenLive(token) {
  const endNode = token.endNode ?? token.node;
  if (!token.node.isConnected || !endNode.isConnected) return false;
  if (!fitsNode(token.node, token.start) || !fitsNode(endNode, token.end)) return false;
  if (token.text === null || token.text === undefined) return true;
  return token.node.nodeValue.slice(token.start, token.end) === token.text;
}

export function liveStyle(el) {
  return window.getComputedStyle(el);
}

// Scroll behaviour for the reply: smooth, or an instant jump when the OS asks for reduced motion.
// "instant" overrides the page's CSS scroll-behavior; "auto" would keep a page's smooth default.
export function motionBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

// The nearest ancestor that scrolls its content vertically, or null.
export function findScroller(element) {
  let node = element.parentElement;
  while (node !== null) {
    const style = window.getComputedStyle(node);
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}
