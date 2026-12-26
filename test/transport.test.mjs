import assert from "node:assert/strict";
import { test } from "./harness.mjs";
import { freshWorld, mod } from "./harness.mjs";

// A browser extension content script in the same window: answers the ping and
// forwards each relay request to the worker, which returns the control reply.
function installRelay(world, replyFor) {
  const win = globalThis.window;
  const origin = "https://hermes.example";
  const requests = [];
  win.location = { origin };
  win.postMessage = (message) => {
    if (message === null || typeof message !== "object" || message.__copyspeechRelay !== 1) return;
    if (message.type === "request") requests.push(message);
    const reply = message.type === "ping" ? { ok: true } : replyFor(message);
    if (reply === null) return;
    setTimeout(() => {
      for (const listener of world.listeners.filter((entry) => entry.type === "message")) {
        listener.fn({
          type: "message",
          source: win,
          origin,
          data: { __copyspeechRelay: 1, type: "response", id: message.id, status: 0, body: "", ...reply }
        });
      }
    }, 0);
  };
  return requests;
}

test("controlPost falls back to the browser extension relay when direct loopback fetch is blocked", async () => {
  const world = freshWorld();
  const fetches = [];
  globalThis.fetch = (url) => {
    fetches.push(String(url));
    return Promise.reject(new TypeError("Failed to fetch"));
  };
  const relays = installRelay(world, () => ({ ok: true }));
  assert.equal(await mod.controlPost("/stop", { request_id: "r1" }), true);
  assert.deepEqual(fetches, ["http://127.0.0.1:43117/stop"]);
  assert.deepEqual(
    relays.map((message) => [message.method, message.path]),
    [
      ["POST", "/stop"]
    ]
  );
  assert.equal(await mod.controlPost("/pause", { request_id: "r1" }), true);
  assert.equal(fetches.length, 1, "the relay stays preferred after it answers");
  assert.equal(relays.at(-1).path, "/pause");
});

test("controlStatus falls back to the extension relay and parses its JSON body", async () => {
  const world = freshWorld();
  globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
  const relays = installRelay(world, (message) => {
    if (message.path !== "/status") return { ok: false };
    return { ok: true, status: 200, body: JSON.stringify({ active: true, position_ms: 42 }) };
  });
  const body = await mod.controlStatus();
  assert.deepEqual(body, { active: true, position_ms: 42 });
  assert.deepEqual(
    relays.map((message) => [message.method, message.path]),
    [["GET", "/status"]]
  );
});

test("probeCopySpeech falls back to the extension relay when health is blocked", async () => {
  const world = freshWorld();
  globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
  installRelay(world, (message) => ({ ok: message.path === "/health" }));
  assert.equal(await mod.probeCopySpeech(), true);
});

test("an aborted relayed speak can still relay the immediate stop", async () => {
  const world = freshWorld();
  globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
  const relays = installRelay(world, (message) => (message.path === "/speak" ? null : { ok: true }));
  const abort = new AbortController();
  const speaking = mod.controlPost("/speak", { text: "still speaking" }, abort.signal);

  for (let attempt = 0; attempt < 50 && !relays.some((message) => message.path === "/speak"); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.ok(relays.some((message) => message.path === "/speak"), "speak reached the relay");

  abort.abort();
  assert.equal(await speaking, false);
  assert.equal(await mod.controlPost("/stop", { request_id: "r1" }), true);
  assert.deepEqual(
    relays.filter((message) => message.type === "request").map((message) => message.path),
    ["/speak", "/stop"]
  );
});
