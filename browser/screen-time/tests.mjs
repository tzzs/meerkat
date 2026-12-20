import test from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname, install } from "./extension/screen-time.js";

const extensionId = "feodamkapiidlbghgaklofmmpjdkpkca";
const flush = () => new Promise((resolve) => setImmediate(resolve));
const event = () => {
  const listeners = [];
  return {
    addListener: (handler) => listeners.push(handler),
    emit: (...args) => listeners.forEach((handler) => handler(...args)),
  };
};

function fixture() {
  const ports = [];
  const win = { focused: true, incognito: false, type: "normal", id: 7 };
  const tab = {
    status: "complete", active: true, incognito: false, windowId: 7,
    url: "https://user:secret@Inbox.Example.org:443/path?q=secret#fragment",
    get title() { throw Error("must not inspect titles"); },
  };
  const state = { permitted: false, queries: 0 };
  let time = 100000;
  const repeat = new Set();
  const delayed = new Map();
  const clock = {
    Date: { now: () => time },
    setInterval: (run, ms) => { assert.equal(ms, 2000); repeat.add(run); return run; },
    setTimeout: (run, ms) => { delayed.set(run, time + ms); return run; },
    clearInterval: (run) => repeat.delete(run),
    clearTimeout: (run) => delayed.delete(run),
  };
  const api = {
    runtime: {
      id: extensionId,
      getURL: (name) => "chrome-extension://" + extensionId + "/" + name,
      onStartup: event(), onSuspend: event(), onMessage: event(),
      connectNative(name) {
        assert.equal(name, "com.tzz.meerkat.screen_time");
        const port = {
          sent: [], closed: false, onMessage: event(), onDisconnect: event(),
          disconnect() { port.closed = true; },
          postMessage(message) {
            assert.equal(port.closed, false);
            assert.deepEqual(Object.keys(message).sort(), ["atMs", "host"]);
            assert.equal(message.atMs, time);
            assert.ok(message.atMs > (port.sent.at(-1)?.atMs ?? 0));
            port.sent.push(message);
          },
        };
        ports.push(port);
        return port;
      },
    },
    windows: { getLastFocused: async () => win, onFocusChanged: event(), WINDOW_ID_NONE: -1 },
    tabs: {
      onActivated: event(), onUpdated: event(), onReplaced: event(), onRemoved: event(), onDetached: event(),
      query: async (query) => {
        state.queries++;
        assert.deepEqual(query, { windowId: 7, active: true });
        return [tab];
      },
    },
    permissions: {
      contains: async ({ permissions }) => state.permitted && permissions[0] === "tabs",
      onAdded: event(), onRemoved: event(),
    },
  };
  install(api, clock);
  async function enable() {
    state.permitted = true;
    api.permissions.onAdded.emit({ permissions: ["tabs"] });
    await flush();
    return ports.at(-1);
  }
  async function advance(ms = 1) {
    time += ms;
    for (const [run, due] of [...delayed]) {
      if (time < due) continue;
      delayed.delete(run);
      run();
    }
    if (ms >= 2000) repeat.forEach((run) => run());
    await flush();
  }
  async function ack(reply = { ok: true, active: true }, ms = 1) {
    time += ms;
    ports.at(-1).onMessage.emit(reply);
    await flush();
  }
  return { state, ports, api, win, tab, enable, advance, ack };
}

test("fixed public extension identity, explicit opt-in, no history, private windows or page access", () => {
  const manifest = JSON.parse(readFileSync(new URL("./extension/manifest.json", import.meta.url)));
  const id = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex")
    .slice(0, 32).replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
  assert.equal(id, extensionId);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.incognito, "not_allowed");
  assert.deepEqual(manifest.permissions, ["nativeMessaging"]);
  assert.deepEqual(manifest.optional_permissions, ["tabs"]);
  for (const key of ["host_permissions", "optional_host_permissions", "content_scripts", "externally_connectable"]) {
    assert.equal(manifest[key], undefined);
  }
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
});

test("extracts just normalized hostname, rejecting private schemes, IPs and invalid labels", () => {
  assert.equal(hostname("http://bücher.Example.:8200/secret?a=b#c"), "xn--bcher-kva.example");
  for (const url of [undefined, "", "https://", "about:blank", "file:///C:/test.txt", "chrome://example.org",
    "edge://settings", "blob:https://example.org/123", "http://localhost", "http://sub.localhost", "http://printer.local", "http://foo.4", "http://foo.1-2",
    "http://127.1", "http://[::1]", "http://intranet", "http://-h.net", "http://foo_.net",
    "https://" + "a".repeat(64) + ".org/"]) {
    assert.equal(hostname(url), null);
  }
});

test("browser opt-in and affirmative desktop handshake must precede any tab query", async () => {
  const f = fixture();
  f.api.runtime.onStartup.emit();
  f.api.windows.onFocusChanged.emit(7);
  await flush();
  assert.equal(f.ports.length, 0);
  const port = await f.enable();
  assert.deepEqual(port.sent, [{ host: null, atMs: 100000 }]);
  assert.equal(f.state.queries, 0);
  await f.ack({ ok: false });
  assert.ok(port.closed);
  f.api.windows.onFocusChanged.emit(7);
  await f.advance(2000);
  assert.equal(f.ports.length, 1);
  assert.equal(f.state.queries, 0);
  assert.ok(port.sent.every((frame) => frame.host === null));
});

test("locked, remote, idle or unknown console sends blank pings and resumes without reconnect", async () => {
  const f = fixture();
  const port = await f.enable();
  for (const reply of [{ ok: true }, { ok: true, active: false }]) {
    await f.ack(reply);
    await f.advance(2000);
    assert.equal(f.state.queries, 0);
    assert.equal(port.sent.at(-1).host, null);
  }
  await f.ack();
  assert.equal(f.state.queries, 1);
  assert.equal(port.sent.at(-1).host, "inbox.example.org");
  await f.ack({ ok: true, active: false });
  await f.advance(2000);
  assert.equal(f.state.queries, 1);
  assert.equal(port.sent.at(-1).host, null);
  assert.equal(port.closed, false);
});

test("sends only a hostname on acknowledgement and fresh heartbeats, clears on navigation", async () => {
  const f = fixture();
  const port = await f.enable();
  await f.ack();
  assert.deepEqual(port.sent.at(-1), { host: "inbox.example.org", atMs: 100001 });
  await f.ack();
  await f.advance(2000);
  assert.deepEqual(port.sent.at(-1), { host: "inbox.example.org", atMs: 102002 });
  await f.advance();
  f.tab.pendingUrl = "https://never.example/private";
  f.api.tabs.onUpdated.emit(1, { status: "loading" }, f.tab);
  assert.equal(port.sent.at(-1).host, null);
  await f.ack();
  await f.ack();
  assert.equal(port.sent.at(-1).host, null);
  assert.equal(JSON.stringify(port.sent).includes("secret"), false);
});

test("a late query for the previous tab cannot overwrite a clear", async () => {
  const f = fixture();
  const port = await f.enable();
  let finish;
  const query = f.api.tabs.query;
  f.api.tabs.query = () => new Promise((resolve) => { finish = resolve; });
  await f.ack();
  f.api.tabs.onActivated.emit();
  finish([f.tab]);
  await flush();
  assert.ok(port.sent.every((frame) => frame.host === null));
  f.api.tabs.query = query;
  f.tab.url = "https://next.example.com/future";
  await f.ack();
  assert.equal(port.sent.at(-1).host, "next.example.com");
});

test("filters out private, inactive, missing, suspended, loading and ambiguous tabs", async () => {
  for (const changes of [{ incognito: true }, { active: false }, { url: undefined }, { windowId: 8 },
    { discarded: true }, { frozen: true }, { pendingUrl: "https://pending.example" }, { status: "loading" }]) {
    const f = fixture();
    Object.assign(f.tab, changes);
    const port = await f.enable();
    await f.ack();
    assert.equal(port.sent.at(-1).host, null);
  }
  for (const count of [0, 2]) {
    const f = fixture();
    f.api.tabs.query = async () => Array(count).fill(f.tab);
    const port = await f.enable();
    await f.ack();
    assert.equal(port.sent.at(-1).host, null);
  }
});

test("no connection for unfocused, private, minimized or nonstandard windows", async () => {
  for (const changes of [{ focused: false }, { incognito: true }, { state: "minimized" }, { type: "devtools" }]) {
    const f = fixture();
    Object.assign(f.win, changes);
    await f.enable();
    assert.equal(f.ports.length, 0);
  }
});

test("suspension, revocation, host failure and long sleep end the session", async () => {
  for (const reason of ["suspend", "disable", "disconnect", "sleep", "badAck"]) {
    const f = fixture();
    const port = await f.enable();
    await f.ack();
    await f.advance();
    switch (reason) {
      case "suspend": f.api.runtime.onSuspend.emit(); break;
      case "disable": f.api.permissions.onRemoved.emit({ permissions: ["tabs"] }); break;
      case "disconnect": port.onDisconnect.emit(); break;
      case "sleep": await f.advance(10000); break;
      case "badAck": await f.ack({ ok: "true" }); break;
    }
    if (reason !== "disconnect") {
      assert.ok(port.closed);
      assert.equal(port.sent.at(-1).host, null);
    }
    await f.ack();
    f.api.tabs.onActivated.emit();
    await f.advance(2000);
    assert.equal(f.state.queries, 1);
    assert.equal(port.sent.filter((frame) => frame.host !== null).length, 1);
  }
});

test("same-millisecond ack is deferred without replay or a future timestamp", async () => {
  const f = fixture();
  const port = await f.enable();
  await f.ack({ ok: true, active: true }, 0);
  assert.equal(port.sent.length, 1);
  await f.advance();
  assert.deepEqual(port.sent.at(-1), { host: "inbox.example.org", atMs: 100001 });
});

test("revocation while the window query is pending cancels connection", async () => {
  const f = fixture();
  let finish;
  f.api.windows.getLastFocused = () => new Promise((resolve) => { finish = resolve; });
  await f.enable();
  f.api.permissions.onRemoved.emit({ permissions: ["tabs"] });
  finish(f.win);
  await flush();
  assert.equal(f.ports.length, 0);
  assert.equal(f.state.queries, 0);
});

test("opt-in only requests tabs on a click and can be revoked even with the worker offline", async () => {
  const elements = new Map();
  const document = {
    documentElement: {},
    querySelector(name) {
      if (!elements.has(name)) elements.set(name, {
        addEventListener(event, handler) { this[event] = handler; },
      });
      return elements.get(name);
    },
  };
  let optedIn = false;
  const calls = [];
  const chrome = {
    i18n: { getUILanguage: () => "zh-CN" },
    permissions: {
      contains: async () => optedIn,
      request: async (grant) => { calls.push(["grant", ...grant.permissions]); optedIn = true; return true; },
      remove: async (grant) => { calls.push(["revoke", ...grant.permissions]); optedIn = false; return true; },
    },
    runtime: { sendMessage: async () => { throw Error("simulated worker failure"); } },
  };
  runInNewContext(readFileSync(new URL("./extension/popup.js", import.meta.url), "utf8"), {
    document, chrome, setInterval() {},
  });
  await flush();
  const toggle = elements.get("#toggle");
  assert.equal(toggle.textContent, "在此浏览器启用");
  assert.deepEqual(calls, []);
  await toggle.click();
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.textContent, "停止共享");
  await toggle.click();
  assert.equal(optedIn, false);
  assert.deepEqual(calls, [["grant", "tabs"], ["revoke", "tabs"]]);
});

test("blur clears immediately and keeps the host alive without background queries", async () => {
  const f = fixture();
  const port = await f.enable();
  await f.ack();
  await f.ack();
  f.api.windows.onFocusChanged.emit(-1);
  assert.equal(port.sent.at(-1).host, null);
  await f.ack();
  f.api.tabs.onActivated.emit();
  for (let i = 0; i < 4; i++) {
    await f.advance(2000);
    assert.deepEqual(port.sent.at(-1), { host: null, atMs: 102003 + i * 2001 });
    await f.ack();
  }
  assert.equal(port.closed, false);
  assert.equal(f.state.queries, 1);
  f.tab.url = "https://resume.example.org/";
  f.api.windows.onFocusChanged.emit(7);
  await f.ack();
  assert.equal(port.sent.at(-1).host, "resume.example.org");
  assert.equal(f.ports.length, 1);
});

test("an incognito tab URL is never accessed", async () => {
  const f = fixture();
  let accessed = false;
  f.tab.incognito = true;
  Object.defineProperty(f.tab, "url", { get() { accessed = true; return "https://private.example.org"; } });
  const port = await f.enable();
  await f.ack();
  assert.equal(accessed, false);
  assert.equal(port.sent.at(-1).host, null);
});

test("an early refocus retries exactly once after cooldown and waits for fresh approval", async () => {
  const f = fixture();
  await f.enable();
  await f.ack({ ok: false });
  await f.advance(3000);
  f.api.windows.onFocusChanged.emit(7);
  f.api.windows.onFocusChanged.emit(7);
  await f.advance(11999);
  assert.equal(f.ports.length, 1);
  await f.advance(1);
  assert.equal(f.ports.length, 2);
  assert.deepEqual(f.ports[1].sent, [{ host: null, atMs: 115001 }]);
  assert.equal(f.state.queries, 0);
  await f.ack();
  assert.equal(f.ports[1].sent.at(-1).host, "inbox.example.org");
  f.ports[1].onDisconnect.emit();
  await f.advance(16000);
  assert.equal(f.ports.length, 2);
});

test("a scheduled retry rechecks permission and focus and is cancelled on blur, revocation or suspension", async () => {
  for (const reason of ["permission", "focus", "private", "blur", "revocation", "suspend"]) {
    const f = fixture();
    const port = await f.enable();
    port.onDisconnect.emit();
    f.api.windows.onFocusChanged.emit(7);
    switch (reason) {
      case "permission": f.state.permitted = false; break;
      case "focus": f.win.focused = false; break;
      case "private": f.win.incognito = true; break;
      case "blur": f.api.windows.onFocusChanged.emit(-1); break;
      case "revocation": f.api.permissions.onRemoved.emit({ permissions: ["tabs"] }); break;
      case "suspend": f.api.runtime.onSuspend.emit(); break;
    }
    await f.advance(15000);
    assert.equal(f.ports.length, 1, reason);
    assert.equal(f.state.queries, 0, reason);
  }
});

test("explicit popup reconnect bypasses cooldown and cancels any scheduled attempt", async () => {
  const f = fixture();
  await f.enable();
  await f.ack({ ok: false });
  f.api.windows.onFocusChanged.emit(7);
  await f.advance(10);
  const { id, getURL, onMessage } = f.api.runtime;
  onMessage.emit("reconnect", { id, url: getURL("popup.html") }, () => {});
  await flush();
  assert.equal(f.ports.length, 2);
  assert.equal(f.state.queries, 0);
  await f.ack({ ok: false });
  await f.advance(16000);
  assert.equal(f.ports.length, 2);
});
