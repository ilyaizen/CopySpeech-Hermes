import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import {
  captionOf,
  fetchUrlText,
  flush,
  norms,
  plugin,
  speechForRead,
  test,
  thoughtTokens,
  wordEntries
} from "./harness.mjs";

function thoughtHtml(open) {
  const body = open
    ? '<div data-slot="aui_thinking-body"><div><div data-slot="aui_reasoning-text" class="aui-md"><p>First thought line.</p><p>Second <strong>bold</strong> line.</p><pre><code>const x = 1;</code></pre></div></div></div>'
    : "";
  return (
    '<div data-slot="aui_assistant-message-root" data-role="assistant">' +
    '<div data-slot="aui_thinking-disclosure">' +
    '<div data-slot="disclosure-row">' +
    '<button data-slot="disclosure-row-toggle" type="button" aria-expanded="' +
    (open ? "true" : "false") +
    '">Thought for 4s</button>' +
    '<span class="trailing">2:31 PM</span>' +
    "</div>" +
    body +
    "</div>" +
    '<div class="aui-md"><p>Reply body.</p></div>' +
    '<div class="aui-message-actions-desktop"></div>' +
    "</div>"
  );
}

function makeWorld(html) {
  const dom = new JSDOM(html, { url: "https://hermes.local", pretendToBeVisual: true });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.NodeFilter = dom.window.NodeFilter;
  const notifies = [];
  const speaks = [];
  const stops = [];
  const statusCalls = [];
  globalThis.host = {
    state: { focusedSessionId: { get: () => "s1" } },
    notify: (notice) => notifies.push(notice)
  };
  globalThis.fetch = (url, options) => {
    const target = fetchUrlText(url);
    if (target.endsWith("/speak")) {
      speaks.push(JSON.parse(options.body));
      return new Promise(() => {});
    }
    if (target.endsWith("/stop")) {
      stops.push(JSON.parse(options.body));
      return Promise.resolve({ ok: true });
    }
    if (target.endsWith("/status")) {
      return new Promise((resolve) => {
        statusCalls.push((answer) => resolve({ ok: true, json: () => Promise.resolve(answer) }));
      });
    }
    return Promise.resolve({ ok: true });
  };
  const timers = [];
  const disposers = [];
  const ctx = {
    storage: { get: (_key, fallback) => fallback, set() {} },
    onEvent() {},
    onDispose(fn) {
      disposers.push(fn);
    },
    addEventListener() {},
    setInterval(fn) {
      timers.push(fn);
      return () => {};
    },
    register() {},
    registerSettingsPage() {}
  };
  plugin.register(ctx);
  return {
    dom,
    notifies,
    speaks,
    stops,
    statusCalls,
    timers,
    dispose() {
      for (const dispose of disposers) dispose();
      dom.window.close();
    }
  };
}

test("thought play button sits in the disclosure row and reads the expanded thought in full", async () => {
  const world = makeWorld(thoughtHtml(true));
  const disclosure = document.querySelector('[data-slot="aui_thinking-disclosure"]');
  const button = disclosure.querySelector("button[data-copyspeech-thought-play]");
  assert.ok(button, "the Thought header gets a play button");
  assert.equal(button.parentElement.getAttribute("data-slot"), "disclosure-row");
  assert.equal(button.getAttribute("aria-label"), "Read thought aloud with CopySpeech");
  assert.equal(button.getAttribute("aria-pressed"), "false");
  button.click();
  await flush();
  assert.equal(world.speaks.length, 1);
  assert.equal(world.speaks[0].text, "First thought line.\n\nSecond bold line.");
  assert.equal(world.speaks[0].wait, true);
  assert.equal(button.getAttribute("aria-label"), "Stop CopySpeech reading");
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(button.querySelector("path").getAttribute("fill"), "currentColor");
  button.click();
  await flush();
  assert.equal(world.stops.length, 1);
  assert.equal(world.stops[0].request_id, world.speaks[0].request_id);
  assert.equal(button.getAttribute("aria-label"), "Read thought aloud with CopySpeech");
  world.dispose();
});

test("thought play button pauses after a heading and keeps list items separate", async () => {
  const world = makeWorld(
    '<div data-slot="aui_assistant-message-root" data-role="assistant">' +
      '<div data-slot="aui_thinking-disclosure">' +
      '<div data-slot="disclosure-row">' +
      '<button data-slot="disclosure-row-toggle" type="button" aria-expanded="true">Thought</button>' +
      "</div>" +
      '<div data-slot="aui_thinking-body"><div><div data-slot="aui_reasoning-text" class="aui-md">' +
      "<h2>Plan</h2><p>Do it.</p><ul><li>first</li><li>second</li></ul>" +
      "</div></div></div>" +
      "</div>" +
      '<div class="aui-md"><p>Reply body.</p></div>' +
      "</div>"
  );
  const button = document.querySelector("button[data-copyspeech-thought-play]");
  button.click();
  await flush();
  assert.equal(world.speaks.length, 1);
  assert.equal(world.speaks[0].text, "Plan.\n\nDo it.\n\nfirst\nsecond");
  world.dispose();
});

test("thought play opens a collapsed disclosure before reading", async () => {
  const world = makeWorld(thoughtHtml(false));
  const disclosure = document.querySelector('[data-slot="aui_thinking-disclosure"]');
  const toggle = disclosure.querySelector('[data-slot="disclosure-row-toggle"]');
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-expanded", "true");
    const body = document.createElement("div");
    body.setAttribute("data-slot", "aui_thinking-body");
    const inner = document.createElement("div");
    const md = document.createElement("div");
    md.className = "aui-md";
    md.setAttribute("data-slot", "aui_reasoning-text");
    const p = document.createElement("p");
    p.textContent = "Hidden plan works.";
    md.appendChild(p);
    inner.appendChild(md);
    body.appendChild(inner);
    disclosure.appendChild(body);
  });
  const button = disclosure.querySelector("button[data-copyspeech-thought-play]");
  button.click();
  await flush();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(world.speaks.length, 1);
  assert.equal(world.speaks[0].text, "Hidden plan works.");
  world.dispose();
});

test("thought captions paint inside the reasoning body, not the reply body", async () => {
  const world = makeWorld(
    '<div data-slot="aui_assistant-message-root" data-role="assistant">' +
      '<div data-slot="aui_thinking-disclosure">' +
      '<div data-slot="disclosure-row">' +
      '<button data-slot="disclosure-row-toggle" type="button" aria-expanded="true">Thought</button>' +
      "</div>" +
      '<div data-slot="aui_thinking-body"><div><div data-slot="aui_reasoning-text" class="aui-md"><p>Alpha beta.</p></div></div></div>' +
      "</div>" +
      '<div class="aui-md"><p>Other reply words.</p></div>' +
      "</div>"
  );
  const highlights = new Map();
  world.dom.window.CSS = { highlights: highlights };
  world.dom.window.Highlight = class Highlight {
    constructor(range) {
      this.range = range;
    }
  };
  const disclosure = document.querySelector('[data-slot="aui_thinking-disclosure"]');
  const thoughtNode = disclosure.querySelector('[data-slot="aui_thinking-body"] p').firstChild;
  const replyNode = document.querySelector(
    '[data-slot="aui_assistant-message-root"] > .aui-md p'
  ).firstChild;
  disclosure.querySelector("button[data-copyspeech-thought-play]").click();
  await flush();
  assert.equal(world.speaks.length, 1);
  assert.equal(world.timers.length, 1);
  world.timers[0]();
  assert.equal(world.statusCalls.length, 1);
  world.statusCalls[0]({
    active: true,
    position_ms: 100,
    fragment_index: 0,
    captions: captionOf(
      "Alpha beta.",
      wordEntries("Alpha beta.", [
        [0, 5, 0, 400],
        [6, 10, 450, 900]
      ])
    )
  });
  await flush();
  const painted = highlights.get("copyspeech-word");
  assert.ok(painted, "the spoken word is painted");
  assert.equal(painted.range.startContainer, thoughtNode);
  assert.notEqual(painted.range.startContainer, replyNode);
  world.dispose();
});

test("thoughtTokens takes the thought words and skips its code block", () => {
  const dom = new JSDOM(
    '<div data-slot="aui_thinking-disclosure">' +
      '<div data-slot="aui_thinking-body"><div><div data-slot="aui_reasoning-text" class="aui-md">' +
      "<p>First thought.</p><pre><code>ignored code</code></pre><p>Second.</p>" +
      "</div></div></div></div>"
  );
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.NodeFilter = dom.window.NodeFilter;
  const disclosure = document.querySelector('[data-slot="aui_thinking-disclosure"]');
  assert.deepEqual(norms(thoughtTokens(disclosure)), ["first", "thought", "second"]);
  dom.window.close();
});

test("a thought read ignores the reply excerpt and section skip settings", () => {
  const text = "one\n\ntwo\n\nthree\n\nfour";
  const settings = {
    excerpt: true,
    excerptMode: "top",
    excerptTop: 1,
    excerptBottom: 1,
    skipMarkdownSections: true
  };
  assert.equal(speechForRead("thought", text, settings), text);
  assert.notEqual(speechForRead("message", text, settings), text);
});
