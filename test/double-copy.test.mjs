import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import {
  fetchUrlText,
  flush,
  liveCaptionRun,
  livePill,
  playbackRequestIdNow,
  plugin,
  test,
  wordEntries
} from "./harness.mjs";

const REPLY_TEXT = "Hello there friend";
const REPLY_WORDS = wordEntries(REPLY_TEXT, [
  [0, 5, 0, 400],
  [6, 11, 450, 900],
  [12, 18, 950, 1400]
]);

function makeWorld(saved = {}) {
  const dom = new JSDOM(
    '<!doctype html><html><body>' +
      '<div data-session-anchor="workspace">' +
      '<div data-slot="aui_assistant-message-root" data-role="assistant">' +
      `<div class="aui-md"><p id="reply-p">${REPLY_TEXT}</p></div>` +
      '<div class="aui-message-actions-desktop"></div>' +
      "</div>" +
      "</div>" +
      '<p id="outside">Outside text</p>' +
      "</body></html>",
    { url: "https://hermes.local", pretendToBeVisual: true }
  );
  const window = dom.window;
  const document = window.document;
  globalThis.window = window;
  globalThis.document = document;
  globalThis.NodeFilter = window.NodeFilter;
  globalThis.localStorage = { getItem: () => null };

  window.CSS = { highlights: new Map() };
  window.Highlight = class Highlight {
    constructor(range) {
      this.range = range;
    }
  };
  window.matchMedia = () => ({ matches: false });
  window.Range.prototype.getClientRects = () => [];
  let rafQueue = [];
  let nextRaf = 1;
  window.requestAnimationFrame = (fn) => {
    const id = nextRaf;
    nextRaf += 1;
    rafQueue.push({ id: id, fn: fn });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    rafQueue = rafQueue.filter((frame) => frame.id !== id);
  };

  const notifications = [];
  globalThis.host = {
    state: {
      focusedSessionId: { get: () => "s1" },
      focusedStoredSessionId: { get: () => "s1" },
      activeSessionId: { get: () => "s1" }
    },
    notify: (notice) => notifications.push(notice)
  };

  const requests = [];
  const pendingStatus = [];
  globalThis.fetch = (url) => {
    const href = fetchUrlText(url);
    requests.push(href);
    if (href.endsWith("/speak")) return Promise.resolve({ ok: true });
    if (href.endsWith("/status")) {
      return new Promise((resolve) => {
        pendingStatus.push((answer) =>
          resolve({ ok: true, json: () => Promise.resolve(answer) })
        );
      });
    }
    return Promise.resolve({ ok: true });
  };

  const timers = [];
  const disposers = [];
  const data = new Map([["settings", saved]]);
  const ctx = {
    storage: {
      get: (key, fallback) => (data.has(key) ? data.get(key) : fallback),
      set: (key, value) => data.set(key, value)
    },
    onEvent: () => {},
    onDispose: (fn) => disposers.push(fn),
    addEventListener: (target, type, fn, options) => {
      target.addEventListener(type, fn, options);
    },
    setInterval: (fn) => {
      const timer = { fn: fn, disposed: false };
      timers.push(timer);
      return () => {
        timer.disposed = true;
      };
    },
    register: () => {},
    registerSettingsPage: () => {}
  };
  plugin.register(ctx);

  const select = (id, start, end) => {
    const element = document.getElementById(id);
    const range = document.createRange();
    range.setStart(element.firstChild, start);
    range.setEnd(element.firstChild, end);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };
  const copy = () => {
    document.dispatchEvent(new window.Event("copy"));
  };
  const pollStatus = async (body) => {
    const timer = timers.filter((t) => !t.disposed).at(-1);
    assert.ok(timer, "a caption poll is running");
    timer.fn();
    await flush();
    assert.ok(pendingStatus.length > 0, "the poll requested /status");
    pendingStatus.shift()(body);
    await flush();
    await flush();
  };
  return {
    dom,
    window,
    document,
    requests,
    notifications,
    select,
    copy,
    pollStatus,
    dispose() {
      for (const dispose of disposers.slice().reverse()) dispose();
      dom.window.close();
    }
  };
}

const replyStatus = (position) => ({
  active: true,
  position_ms: position,
  fragment_index: 0,
  captions: { text: REPLY_TEXT, words: REPLY_WORDS }
});

test("double-copy in a reply follows CopySpeech with the glide pill and posts no /speak", async () => {
  const originalNow = Date.now;
  let now = 9000000;
  Date.now = () => now;
  const world = makeWorld({
    selectionRead: true,
    captions: true,
    glide: false,
    follow: false,
    messageButtons: true
  });
  try {
    world.select("reply-p", 0, REPLY_TEXT.length);
    world.copy();
    await flush();
    assert.equal(liveCaptionRun(), null, "one copy does not start a follow");
    assert.equal(
      world.requests.some((url) => url.endsWith("/speak")),
      false,
      "one copy posts no speech"
    );

    now += 200;
    world.copy();
    await flush();
    const run = liveCaptionRun();
    assert.notEqual(run, null, "the second copy starts a follow run");
    assert.equal(run.target.kind, "selection", "the run paints the selected words");
    assert.equal(run.mode, "glide", "the follow always uses the glide pill");
    assert.equal(run.forceGlide, true);
    assert.equal(
      world.requests.some((url) => url.endsWith("/speak")),
      false,
      "the plugin never posts its own /speak for a double-copy"
    );
    assert.equal(playbackRequestIdNow(), null, "no plugin playback record or bar");

    await world.pollStatus(replyStatus(100));
    assert.equal(run.pillToken?.text, "Hello", "the spoken word is painted on the selection");
    assert.notEqual(livePill(), null, "the glide pill exists");
    assert.equal(world.window.CSS.highlights.size, 0, "glide does not use the CSS highlight");
  } finally {
    world.dispose();
    Date.now = originalNow;
  }
});

test("double-copy ignores copies under 50 ms apart and copies more than 1.5 s apart", async () => {
  const originalNow = Date.now;
  let now = 9000000;
  Date.now = () => now;
  const world = makeWorld({ selectionRead: true, captions: true, glide: false, follow: false });
  try {
    world.select("reply-p", 0, REPLY_TEXT.length);
    now = 9300000;
    world.copy();
    await flush();

    now += 20;
    world.copy();
    await flush();
    assert.equal(liveCaptionRun(), null, "a copy under 50 ms apart is ignored");

    now += 80;
    world.copy();
    await flush();
    assert.notEqual(liveCaptionRun(), null, "the ignored copy left the first copy armed");

    // End the follow run before the window check: wait for two inactive reports
    // after a live one.
    await world.pollStatus(replyStatus(100));
    await world.pollStatus({ active: false, captions: null });
    await world.pollStatus({ active: false, captions: null });
    assert.equal(liveCaptionRun(), null);

    now = 9400000;
    world.copy();
    await flush();
    assert.equal(liveCaptionRun(), null, "a single copy after a gap arms only");

    now += 1600;
    world.copy();
    await flush();
    assert.equal(liveCaptionRun(), null, "copies 1.6 s apart do not trigger");
  } finally {
    world.dispose();
    Date.now = originalNow;
  }
});

test("double-copy outside a reply or with selection reads off does not follow", async () => {
  const originalNow = Date.now;
  let now = 9700000;
  Date.now = () => now;
  const world = makeWorld({ selectionRead: true, captions: true, glide: false, follow: false });
  try {
    world.select("outside", 0, "Outside text".length);
    world.copy();
    now += 200;
    world.copy();
    await flush();
    assert.equal(liveCaptionRun(), null, "a selection outside a reply is not followed");
  } finally {
    world.dispose();

    const offWorld = makeWorld({
      selectionRead: false,
      captions: true,
      glide: false,
      follow: false
    });
    try {
      offWorld.select("reply-p", 0, REPLY_TEXT.length);
      offWorld.copy();
      now += 200;
      offWorld.copy();
      await flush();
      assert.equal(liveCaptionRun(), null, "selection reads off disables double-copy follow");
    } finally {
      offWorld.dispose();
      Date.now = originalNow;
    }
  }
});
