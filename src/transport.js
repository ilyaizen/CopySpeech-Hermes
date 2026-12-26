import { CONTROL_URL, HEALTH_URL, STATUS_URL } from "./constants.js";

// Control-server transport. Direct loopback fetch works in Hermes Desktop.
// In the browser webapp, content blockers (uBlock Lite blocks third-party
// loopback requests) or browser local-network policy can reject that fetch
// while the CopySpeech browser extension is enabled. The extension's content
// script and service worker can relay the same control routes; the page pings
// it once, then retries through it. A direct success keeps the old fast path.

const RELAY_CHANNEL = 1;
const RELAY_PING_TIMEOUT_MS = 300;
const RELAY_REPLY_TIMEOUT_MS = 1500;
const RELAY_SPEAK_TIMEOUT_MS = 650000;
const RELAY_RETRY_MS = 5000;

let stateWindow = null;
let listeningWindow = null;
let preferred = null;
let relaySeq = 0;
let relayReady = false;
let relayPingFailedAt = 0;
let relayPending = new Map();

function resetIfWindowChanged() {
  if (stateWindow === window) return;
  stateWindow = window;
  listeningWindow = null;
  preferred = null;
  relaySeq = 0;
  relayReady = false;
  relayPingFailedAt = 0;
  relayPending = new Map();
}

function sameWindow(event) {
  return event.source === window;
}

function ensureRelayListener() {
  if (listeningWindow === window || typeof window.addEventListener !== "function") return;
  listeningWindow = window;
  window.addEventListener("message", (event) => {
    if (!sameWindow(event)) return;
    const data = event.data;
    if (
      data === null ||
      typeof data !== "object" ||
      data.__copyspeechRelay !== RELAY_CHANNEL ||
      data.type !== "response"
    ) {
      return;
    }
    const pending = relayPending.get(data.id);
    if (pending === undefined) return;
    relayPending.delete(data.id);
    pending.settle(data);
  });
}

function relayTargetOrigin() {
  return window.location && window.location.origin ? window.location.origin : "*";
}

function relayPost(message, timeoutMs, signal) {
  ensureRelayListener();
  if (typeof window.postMessage !== "function") return Promise.resolve(null);
  if (signal !== undefined && signal !== null && signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = (relaySeq += 1);
    let done = false;
    let timer = null;
    const settle = (value) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      relayPending.delete(id);
      if (signal !== undefined && signal !== null)
        signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => settle(null);
    if (signal !== undefined && signal !== null) signal.addEventListener("abort", onAbort);
    timer = setTimeout(() => settle(null), timeoutMs);
    relayPending.set(id, { settle: settle });
    try {
      window.postMessage({ __copyspeechRelay: RELAY_CHANNEL, ...message, id: id }, relayTargetOrigin());
    } catch {
      settle(null);
    }
  });
}

async function ensureRelay() {
  if (relayReady) return true;
  if (relayPingFailedAt !== 0 && Date.now() - relayPingFailedAt < RELAY_RETRY_MS) return false;
  const reply = await relayPost(
    { type: "ping" },
    RELAY_PING_TIMEOUT_MS,
    undefined
  );
  if (reply !== null && reply.ok === true) {
    relayReady = true;
    relayPingFailedAt = 0;
    return true;
  }
  relayPingFailedAt = Date.now();
  return false;
}

async function relayControl(method, path, body, signal) {
  if (!(await ensureRelay())) return null;
  const timeout = path === "/speak" ? RELAY_SPEAK_TIMEOUT_MS : RELAY_REPLY_TIMEOUT_MS;
  const reply = await relayPost({ type: "request", method: method, path: path, body: body }, timeout, signal);
  if (reply === null && !(signal !== undefined && signal !== null && signal.aborted)) {
    relayReady = false;
    relayPingFailedAt = Date.now();
  }
  return reply;
}

async function directPost(path, body, signal) {
  try {
    await fetch(CONTROL_URL + path, {
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(body),
      signal: signal
    });
    return true;
  } catch {
    return false;
  }
}

async function directStatus() {
  try {
    const response = await fetch(STATUS_URL, { mode: "cors", cache: "no-store" });
    return { body: response.ok ? await response.json() : null };
  } catch {
    return null;
  }
}

async function directHealth() {
  try {
    await fetch(HEALTH_URL, { mode: "no-cors", cache: "no-store" });
    return true;
  } catch {
    return false;
  }
}

function parseStatusBody(reply) {
  if (reply === null || reply.ok !== true) return null;
  try {
    return JSON.parse(reply.body);
  } catch {
    return null;
  }
}

export function controlPost(path, body, signal) {
  resetIfWindowChanged();
  const bodyText = JSON.stringify(body);
  const attempt = async () => {
    if (preferred === "relay") {
      const reply = await relayControl("POST", path, bodyText, signal);
      if (reply !== null) return reply.ok === true;
      if (signal !== undefined && signal !== null && signal.aborted) return false;
      preferred = null;
    }
    if (await directPost(path, body, signal)) return true;
    if (signal !== undefined && signal !== null && signal.aborted) return false;
    const reply = await relayControl("POST", path, bodyText, signal);
    if (reply === null) return false;
    if (reply.ok === true) preferred = "relay";
    return reply.ok === true;
  };
  return attempt();
}

export function controlStatus() {
  resetIfWindowChanged();
  const attempt = async () => {
    if (preferred === "relay") {
      const reply = await relayControl("GET", "/status", "", undefined);
      if (reply !== null) return parseStatusBody(reply);
      preferred = null;
    }
    const direct = await directStatus();
    if (direct !== null) return direct.body;
    const reply = await relayControl("GET", "/status", "", undefined);
    if (reply === null) return null;
    if (reply.ok === true) preferred = "relay";
    return parseStatusBody(reply);
  };
  return attempt().catch(() => null);
}

export function stopReading(requestId) {
  return controlPost("/stop", { request_id: requestId });
}

export function probeCopySpeech() {
  resetIfWindowChanged();
  const attempt = async () => {
    if (preferred === "relay") {
      const reply = await relayControl("GET", "/health", "", undefined);
      if (reply !== null) return reply.ok === true;
      preferred = null;
    }
    if (await directHealth()) return true;
    const reply = await relayControl("GET", "/health", "", undefined);
    if (reply === null) return false;
    if (reply.ok === true) preferred = "relay";
    return reply.ok === true;
  };
  return attempt().catch(() => false);
}
