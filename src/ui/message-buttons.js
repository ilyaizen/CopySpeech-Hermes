import { host } from "@hermes/plugin-sdk";
import { thoughtText } from "../captions/dom.js";
import {
  MESSAGE_ACTIONS_SELECTOR,
  MESSAGE_BODY_SELECTOR,
  MESSAGE_ROOT_SELECTOR,
  PLAY_BUTTON_FLAG,
  REASONING_SELECTOR,
  THOUGHT_BUTTON_FLAG,
  THOUGHT_ROW_SELECTOR,
  THOUGHT_SELECTOR,
  THOUGHT_TOGGLE_SELECTOR
} from "../constants.js";
import { stopReadingNow } from "../playback.js";
import { toSpeech } from "../speech.js";
import { hooks, playback } from "../state.js";
import { ICON_PLAY, ICON_SPEAKER, ICON_STOP, ICON_STOP_MESSAGE, svgGlyph } from "./icons.js";

// ---- Reply and thought play buttons ----

const messageButtonSyncs = new Set();
let messageTooltip = null;
let messageTooltipTimer = null;
let messageTooltipPending = null;

export function hideMessageTooltip() {
  if (messageTooltipTimer !== null) {
    window.clearTimeout(messageTooltipTimer);
    messageTooltipTimer = null;
  }
  messageTooltipPending = null;
  if (messageTooltip !== null) {
    messageTooltip.el.remove();
    messageTooltip = null;
  }
}

function showMessageTooltip(button) {
  hideMessageTooltip();
  messageTooltipPending = button;
  messageTooltipTimer = window.setTimeout(() => {
    messageTooltipTimer = null;
    messageTooltipPending = null;
    if (!button.isConnected) return;
    const el = document.createElement("div");
    el.className = "csh-tooltip";
    el.setAttribute("role", "tooltip");
    el.textContent = button.getAttribute("aria-label");
    document.documentElement.appendChild(el);
    const target = button.getBoundingClientRect();
    const tip = el.getBoundingClientRect();
    const top = target.top - tip.height - 5;
    el.style.top = (top >= 8 ? top : target.bottom + 5) + "px";
    el.style.left =
      Math.max(
        8,
        Math.min(target.left + (target.width - tip.width) / 2, window.innerWidth - tip.width - 8)
      ) + "px";
    messageTooltip = { el: el, button: button };
  }, 200);
}

let buttonsObserver = null;

// The reply's rendered text for speech: the Markdown bodies' words, minus
// reasoning and code blocks, joined as paragraphs.
function spokenTextFromRoot(root) {
  const parts = [];
  for (const body of root.querySelectorAll(MESSAGE_BODY_SELECTOR)) {
    if (body.closest(REASONING_SELECTOR) !== null) continue;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.parentElement !== null && node.parentElement.closest("pre") !== null) continue;
      parts.push(node.nodeValue ?? "");
    }
    parts.push("\n\n");
  }
  return toSpeech(parts.join(""));
}

// Both injected buttons show the host-style tooltip on hover and focus.
function attachTooltip(button) {
  button.addEventListener("pointerenter", () => showMessageTooltip(button));
  button.addEventListener("pointerleave", () => {
    if (!button.matches(":focus-visible")) hideMessageTooltip();
  });
  button.addEventListener("focus", () => {
    if (button.matches(":focus-visible")) showMessageTooltip(button);
  });
  button.addEventListener("blur", hideMessageTooltip);
  button.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideMessageTooltip();
  });
}

function relabelButton(button, label) {
  button.setAttribute("aria-label", label);
  if (messageTooltip !== null && messageTooltip.button === button) {
    messageTooltip.el.textContent = label;
  }
}

export function makeMessageButton(root) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "csh-msg-play";
  button.setAttribute(PLAY_BUTTON_FLAG, "");
  const sync = () => {
    const active = playback.source === "message" && playback.root === root;
    relabelButton(button, active ? "Stop CopySpeech reading" : "Read aloud with CopySpeech");
    button.setAttribute("aria-pressed", active ? "true" : "false");
    button.dataset.active = active ? "true" : "false";
    button.replaceChildren(svgGlyph(active ? ICON_STOP_MESSAGE : ICON_SPEAKER, 15));
  };
  attachTooltip(button);
  button.addEventListener("click", () => {
    if (playback.source === "message" && playback.root === root) {
      void stopReadingNow();
      return;
    }
    if (hooks.beginRead === null) return;
    const speech = spokenTextFromRoot(root);
    if (speech === "") {
      host.notify({ kind: "warning", message: "Nothing to read aloud in this reply" });
      return;
    }
    hooks.beginRead({ source: "message", speech: speech, root: root });
  });
  messageButtonSyncs.add({ button: button, sync: sync });
  sync();
  return button;
}

// ---- Thought play buttons ----
// A Thought body mounts only while its disclosure is open. The button opens the
// block first, then reads the body, so captions and follow have words to paint.

const THOUGHT_OPEN_RETRIES = 40;
const THOUGHT_OPEN_DELAY_MS = 50;

function thoughtSpeech(disclosure) {
  return toSpeech(thoughtText(disclosure));
}

function readThought(disclosure) {
  const toggle = disclosure.querySelector(THOUGHT_TOGGLE_SELECTOR);
  if (toggle !== null && toggle.getAttribute("aria-expanded") === "false") toggle.click();
  let tries = 0;
  const attempt = () => {
    if (hooks.beginRead === null || !disclosure.isConnected) return;
    const speech = thoughtSpeech(disclosure);
    if (speech === "") {
      if (tries < THOUGHT_OPEN_RETRIES) {
        tries += 1;
        window.setTimeout(attempt, THOUGHT_OPEN_DELAY_MS);
        return;
      }
      host.notify({ kind: "warning", message: "Nothing to read aloud in this thought" });
      return;
    }
    hooks.beginRead({ source: "thought", speech: speech, root: disclosure });
  };
  attempt();
}

export function makeThoughtButton(disclosure) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "csh-thought-play";
  button.setAttribute(THOUGHT_BUTTON_FLAG, "");
  const sync = () => {
    const active = playback.source === "thought" && playback.root === disclosure;
    relabelButton(
      button,
      active ? "Stop CopySpeech reading" : "Read thought aloud with CopySpeech"
    );
    button.setAttribute("aria-pressed", active ? "true" : "false");
    button.dataset.active = active ? "true" : "false";
    button.replaceChildren(svgGlyph(active ? ICON_STOP : ICON_PLAY, 14));
  };
  attachTooltip(button);
  button.addEventListener("click", () => {
    if (playback.source === "thought" && playback.root === disclosure) {
      void stopReadingNow();
      return;
    }
    if (hooks.beginRead === null) return;
    readThought(disclosure);
  });
  messageButtonSyncs.add({ button: button, sync: sync });
  sync();
  return button;
}

function ensureMessageButton(row) {
  if (row.querySelector("button[" + PLAY_BUTTON_FLAG + "]") !== null) return;
  const root = row.closest(MESSAGE_ROOT_SELECTOR);
  if (root === null) return;
  row.appendChild(makeMessageButton(root));
}

function ensureThoughtButton(disclosure) {
  if (disclosure.querySelector("button[" + THOUGHT_BUTTON_FLAG + "]") !== null) return;
  const row = disclosure.querySelector(THOUGHT_ROW_SELECTOR);
  const toggle = row === null ? null : row.querySelector(THOUGHT_TOGGLE_SELECTOR);
  if (toggle === null) return;
  row.insertBefore(makeThoughtButton(disclosure), toggle.nextSibling);
}

function cleanupButtons() {
  if (messageTooltip !== null && !messageTooltip.button.isConnected) hideMessageTooltip();
  if (messageTooltipPending !== null && !messageTooltipPending.isConnected) hideMessageTooltip();
  for (const entry of messageButtonSyncs) {
    if (!entry.button.isConnected) messageButtonSyncs.delete(entry);
  }
}

// One injected button per hover action row. The row belongs to a settled
// reply, so buttons appear when replies finish and ride virtualization.
// Each Thought header gets its own play button in the disclosure row.
function scanMessageRows() {
  cleanupButtons();
  for (const row of document.querySelectorAll(MESSAGE_ACTIONS_SELECTOR)) {
    ensureMessageButton(row);
  }
  for (const disclosure of document.querySelectorAll(THOUGHT_SELECTOR)) {
    ensureThoughtButton(disclosure);
  }
}

// Inject into rows and Thought headers that appear, without rescanning the
// document on every streaming mutation. Only added elements that can contain a
// row or disclosure are queried; text nodes and streamed inline spans cost
// nothing. A removed plugin button means the host re-rendered its row, so the
// row gets its button back.
function processAddedElement(node) {
  if (node.hasAttribute(PLAY_BUTTON_FLAG) || node.hasAttribute(THOUGHT_BUTTON_FLAG)) return;
  if (node.matches(MESSAGE_ACTIONS_SELECTOR)) {
    ensureMessageButton(node);
  } else if (node.matches(THOUGHT_SELECTOR)) {
    ensureThoughtButton(node);
  } else if (
    node.matches(THOUGHT_ROW_SELECTOR) ||
    node.matches(THOUGHT_TOGGLE_SELECTOR)
  ) {
    const disclosure = node.closest(THOUGHT_SELECTOR);
    if (disclosure !== null) ensureThoughtButton(disclosure);
  }
  if (node.firstElementChild === null) return;
  for (const row of node.querySelectorAll(MESSAGE_ACTIONS_SELECTOR)) ensureMessageButton(row);
  for (const disclosure of node.querySelectorAll(THOUGHT_SELECTOR)) {
    ensureThoughtButton(disclosure);
  }
}

function containsPluginButton(node) {
  if (node.hasAttribute(PLAY_BUTTON_FLAG) || node.hasAttribute(THOUGHT_BUTTON_FLAG)) return true;
  if (node.firstElementChild === null) return false;
  return (
    node.querySelector("button[" + PLAY_BUTTON_FLAG + "], button[" + THOUGHT_BUTTON_FLAG + "]") !==
    null
  );
}

function repairRemovedButton(target) {
  if (target === null || target.nodeType !== 1 || !target.isConnected) return;
  if (target.matches(MESSAGE_ACTIONS_SELECTOR)) {
    ensureMessageButton(target);
    return;
  }
  if (target.matches(THOUGHT_ROW_SELECTOR) || target.matches(THOUGHT_SELECTOR)) {
    const disclosure = target.closest(THOUGHT_SELECTOR);
    if (disclosure !== null) ensureThoughtButton(disclosure);
  }
}

function onMutations(records) {
  let lostButton = false;
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType === 1) processAddedElement(node);
    }
    for (const node of record.removedNodes) {
      if (node.nodeType !== 1) continue;
      if (!containsPluginButton(node)) continue;
      lostButton = true;
      repairRemovedButton(record.target);
    }
  }
  if (lostButton) cleanupButtons();
}

export function installMessageButtons() {
  if (buttonsObserver !== null || window.MutationObserver === undefined) return;
  buttonsObserver = new window.MutationObserver(onMutations);
  const scope = document.body ?? document.documentElement;
  buttonsObserver.observe(scope, { childList: true, subtree: true });
  scanMessageRows();
}

export function removeMessageButtons() {
  hideMessageTooltip();
  if (buttonsObserver !== null) {
    buttonsObserver.disconnect();
    buttonsObserver = null;
  }
  for (const button of document.querySelectorAll(
    "button[" + PLAY_BUTTON_FLAG + "], button[" + THOUGHT_BUTTON_FLAG + "]"
  )) {
    button.remove();
  }
  messageButtonSyncs.clear();
}

export function syncMessageButtons() {
  for (const entry of messageButtonSyncs) {
    if (entry.button.isConnected) entry.sync();
    else messageButtonSyncs.delete(entry);
  }
}
