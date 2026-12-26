import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import {
  REPLY_RECT,
  bodyAt,
  captionOf,
  freshWorld,
  plugin,
  stopCaptions,
  test,
  wordEntries
} from "./harness.mjs";

// Regression proof for the renderer overhead fix: streaming mutations must not
// trigger a document-wide scan or an animation-frame scan per mutation. Only
// elements that can hold a reply action row or a Thought header are inspected.

const REPLIES = 25;

function replyHtml(i) {
  return (
    `<div data-slot="aui_assistant-message-root" data-role="assistant">` +
    `<div data-slot="aui_thinking-disclosure">` +
    `<div data-slot="disclosure-row">` +
    `<button data-slot="disclosure-row-toggle" type="button" aria-expanded="false">Thought ${i}</button>` +
    `</div>` +
    `</div>` +
    `<div class="aui-md"><p>Reply ${i}.</p></div>` +
    `<div class="aui-message-actions-desktop"><button type="button">Copy</button></div>` +
    `</div>`
  );
}

function makeWorld(html) {
  const dom = new JSDOM(html, { url: "https://hermes.local", pretendToBeVisual: true });
  const window = dom.window;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.NodeFilter = window.NodeFilter;
  globalThis.host = {
    state: { focusedSessionId: { get: () => "s1" } },
    notify() {}
  };
  globalThis.fetch = () => Promise.resolve({ ok: true });

  let rafQueue = [];
  let nextRaf = 1;
  let rafRequests = 0;
  window.requestAnimationFrame = (fn) => {
    rafRequests += 1;
    const id = nextRaf;
    nextRaf += 1;
    rafQueue.push({ id: id, fn: fn });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    rafQueue = rafQueue.filter((frame) => frame.id !== id);
  };
  const flushRaf = () => {
    const due = rafQueue;
    rafQueue = [];
    for (const frame of due) frame.fn();
    return due.length;
  };

  const disposers = [];
  const ctx = {
    storage: { get: (_key, fallback) => fallback, set() {} },
    onEvent() {},
    onDispose(fn) {
      disposers.push(fn);
    },
    addEventListener() {},
    setInterval() {
      return () => {};
    },
    register() {},
    registerSettingsPage() {}
  };
  plugin.register(ctx);
  return {
    dom,
    window,
    document: window.document,
    flushRaf: flushRaf,
    rafRequests: () => rafRequests,
    dispose() {
      for (const dispose of disposers.reverse()) dispose();
      dom.window.close();
    }
  };
}

test("streaming mutations cause no document-wide scan and no rAF scan", async () => {
  const parts = ['<div data-session-anchor="workspace">'];
  for (let i = 0; i < REPLIES; i += 1) parts.push(replyHtml(i));
  parts.push(
    `<div data-slot="aui_assistant-message-root" data-role="assistant" id="streaming">` +
      `<div class="aui-md"><p id="stream-p">Streaming start</p></div>` +
      `</div>`
  );
  parts.push("</div>");
  const world = makeWorld(parts.join(""));
  const document = world.document;

  // Let the observer callback for the initial injection settle outside the counters.
  await Promise.resolve();
  world.flushRaf();

  const buttons = document.querySelectorAll(
    "button[data-copyspeech-play], button[data-copyspeech-thought-play]"
  );
  assert.equal(buttons.length, REPLIES * 2, "initial scan injects every reply and thought");
  const beforeRaf = world.rafRequests();
  document.querySelectorAll = countingQuerySelectorAll(document);

  const p = document.getElementById("stream-p");
  for (let frame = 0; frame < 40; frame += 1) {
    p.appendChild(document.createTextNode(" token" + frame));
    const span = document.createElement("span");
    span.textContent = "chunk" + frame;
    p.appendChild(span);
    await Promise.resolve();
    world.flushRaf();
  }

  assert.equal(
    document.querySelectorAll.count,
    0,
    "no document.querySelectorAll per streaming frame"
  );
  assert.equal(world.rafRequests() - beforeRaf, 0, "mutation observer schedules no rAF scan");
  assert.equal(
    document.querySelectorAll(
      "button[data-copyspeech-play], button[data-copyspeech-thought-play]"
    ).length,
    REPLIES * 2,
    "streaming leaves the injected buttons in place"
  );
  world.dispose();
});

test("added rows and Thought headers get buttons, and host re-renders repair them", async () => {
  const world = makeWorld(
    '<div data-session-anchor="workspace">' +
      '<div data-slot="aui_assistant-message-root" data-role="assistant" id="first">' +
      '<div class="aui-md"><p>First reply.</p></div>' +
      "</div>" +
      "</div>"
  );
  const document = world.document;
  const first = document.getElementById("first");
  assert.equal(first.querySelector("button[data-copyspeech-play]"), null, "no row yet");

  // The host mounts the action row when the reply settles.
  const row = document.createElement("div");
  row.className = "aui-message-actions-desktop";
  first.appendChild(row);
  await Promise.resolve();
  const messageButton = row.querySelector("button[data-copyspeech-play]");
  assert.ok(messageButton, "an added action row gets its play button");

  // A new reply arrives with a Thought disclosure nested in a wrapper. The
  // fixture is static test markup, not untrusted input.
  const added = document.createElement("div");
  added.innerHTML = replyHtml(1);
  document.querySelector('[data-session-anchor="workspace"]').appendChild(added);
  await Promise.resolve();
  const addedMessage = added.querySelector("button[data-copyspeech-play]");
  const addedThought = added.querySelector("button[data-copyspeech-thought-play]");
  assert.ok(addedMessage, "a new reply row gets its play button");
  assert.ok(addedThought, "a new Thought header gets its play button");

  // The host re-renders the row and drops the injected button: it is restored.
  messageButton.remove();
  await Promise.resolve();
  assert.equal(
    row.querySelectorAll("button[data-copyspeech-play]").length,
    1,
    "a removed reply button is re-injected"
  );

  const disclosure = added.querySelector('[data-slot="aui_thinking-disclosure"]');
  const disclosureRow = disclosure.querySelector('[data-slot="disclosure-row"]');
  addedThought.remove();
  await Promise.resolve();
  const restoredThought = disclosure.querySelector("button[data-copyspeech-thought-play]");
  assert.ok(restoredThought, "a removed Thought button is re-injected");
  assert.equal(restoredThought.parentElement, disclosureRow, "the Thought button stays in its row");

  world.dispose();
  assert.equal(
    document.querySelectorAll(
      "button[data-copyspeech-play], button[data-copyspeech-thought-play]"
    ).length,
    0,
    "dispose removes every injected button"
  );
});

function countingQuerySelectorAll(document) {
  const original = document.querySelectorAll.bind(document);
  const wrapper = (selector) => {
    wrapper.count += 1;
    return original(selector);
  };
  wrapper.count = 0;
  return wrapper;
}

test("a multi-fragment caption run walks the reply text once", async () => {
  const world = freshWorld();
  const reply = world.addReply(REPLY_RECT, "Hello there friend");
  let walks = 0;
  const original = globalThis.document.createTreeWalker;
  globalThis.document.createTreeWalker = (...args) => {
    walks += 1;
    return original(...args);
  };
  try {
    world.startRun();
    await world.tick(bodyAt(100));
    const afterFirst = walks;
    assert.ok(afterFirst >= 1, "the first fragment tokenizes the reply");

    const secondText = "Hello there friend again";
    const secondWords = wordEntries(secondText, [
      [0, 5, 0, 400],
      [6, 11, 450, 900],
      [12, 18, 950, 1400],
      [19, 24, 1450, 1900]
    ]);
    await world.tick({
      active: true,
      position_ms: 100,
      fragment_index: 1,
      captions: captionOf(secondText, secondWords)
    });
    assert.equal(walks, afterFirst, "the next fragment reuses cached reply tokens");
    assert.equal(
      world.highlights.get("copyspeech-word")?.range.startContainer,
      reply.texts[0],
      "the next fragment still paints"
    );
  } finally {
    stopCaptions();
    globalThis.document.createTreeWalker = original;
  }
});
