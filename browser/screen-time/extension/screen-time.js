const HOST = "com.tzz.meerkat.screen_time";
const PERIOD = 2000;
const COOLDOWN = 15000;

export function hostname(url) {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    // URL.hostname normalizes international names to ASCII and removes credentials and ports.
    const host = parsed.hostname.replace(/\.$/, "");
    const labels = host.split(".");
    if (host.length > 253 || labels.length < 2 || host.endsWith(".localhost") || host.endsWith(".local")) return null;
    if (!/[a-z]/.test(labels.at(-1))) return null;
    return labels.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ? host : null;
  } catch {
    return null;
  }
}

function usable(win) {
  return win?.focused === true && win.incognito === false && win.type === "normal"
    && Number.isInteger(win.id) && win.id >= 0 && win.state !== "minimized";
}

export function install(api, clock = globalThis) {
  let session;
  let revision = 0;
  let lastSent = 0;
  let retryAfter = 0;
  let retryTimer;
  const now = () => clock.Date.now();

  function cancelRetry() {
    clock.clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  function stop(disconnected = false) {
    cancelRetry();
    ++revision;
    const old = session;
    session = undefined;
    if (!old) return;
    clock.clearInterval(old.timer);
    clock.clearTimeout(old.delay);
    if (!disconnected) {
      // The host also expires the previous sample on disconnect or missed heartbeat.
      try {
        const atMs = now();
        if (atMs > lastSent) {
          old.port.postMessage({ host: null, atMs });
          lastSent = atMs;
        }
      } catch { /* The port already closed. */ }
      old.port.disconnect();
    }
  }

  function send(s, host) {
    const atMs = now();
    if (atMs < lastSent || atMs - s.validatedAt >= 2 * PERIOD) {
      stop();
      return;
    }
    if (atMs === lastSent) {
      // Never invent a future timestamp, even on a synchronous acknowledgement.
      clock.clearTimeout(s.delay);
      s.delay = clock.setTimeout(() => {
        if (session !== s) return;
        if (s.resample || s.blurred) invalidate();
        else void sample(s);
      }, 1);
      return;
    }
    try {
      lastSent = atMs;
      s.outstanding++;
      s.cleared = host === null;
      s.port.postMessage({ host, atMs });
    } catch {
      stop();
    }
  }

  async function sample(s) {
    if (s.outstanding) return;
    if (s.blurred || !s.active) return send(s, null);
    const version = ++revision;
    try {
      const win = await api.windows.getLastFocused();
      if (version !== revision) return;
      if (!usable(win)) {
        s.blurred = true;
        return send(s, null);
      }
      const tabs = await api.tabs.query({ windowId: win.id, active: true });
      if (version !== revision) return;
      const tab = tabs[0];
      const safe = tabs.length === 1 && tab?.active === true && tab.incognito === false
        && tab.windowId === win.id && tab.status === "complete"
        && !tab.pendingUrl && !tab.discarded && !tab.frozen;
      send(s, safe ? hostname(tab.url) : null);
    } catch {
      if (version === revision) stop();
    }
  }

  function invalidate() {
    const s = session;
    if (!s) return;
    ++revision; // A late query for a previous tab must never replace the clear.
    s.resample = !s.blurred;
    if (!(s.outstanding && s.cleared)) send(s, null);
  }

  async function connect(explicit = false) {
    if (session || (!explicit && now() < retryAfter)) return;
    cancelRetry();
    const version = ++revision;
    try {
      if (!await api.permissions.contains({ permissions: ["tabs"] })) return;
      const win = await api.windows.getLastFocused();
      if (version !== revision || !usable(win)) return;
      retryAfter = now() + COOLDOWN;
      const port = api.runtime.connectNative(HOST);
      const s = { port, outstanding: 0, blurred: false, resample: true, validatedAt: now(), ready: false };
      session = s;
      port.onDisconnect.addListener(() => {
        void api.runtime.lastError;
        if (session === s) {
          retryAfter = now() + COOLDOWN;
          stop(true);
        }
      });
      port.onMessage.addListener((reply) => {
        if (session !== s) return;
        if (!s.outstanding || reply?.ok !== true || now() - s.validatedAt >= 2 * PERIOD) {
          retryAfter = now() + COOLDOWN;
          stop();
          return;
        }
        retryAfter = 0;
        s.outstanding--;
        s.validatedAt = now();
        s.ready = true;
        const wasActive = s.active;
        s.active = reply.active === true;
        if (!s.active) {
          ++revision;
          return;
        }
        if (!s.outstanding && !s.blurred && (s.resample || !wasActive)) {
          s.resample = false;
          void sample(s);
        }
      });
      s.timer = clock.setInterval(() => {
        if (session !== s) return;
        if (now() - s.validatedAt >= 2 * PERIOD) return stop();
        void sample(s);
      }, PERIOD);
      // No tab query before Meerkat confirms it accepts site events.
      send(s, null);
    } catch {
      if (version === revision) stop();
    }
  }

  api.runtime.onStartup.addListener(() => void connect());
  api.runtime.onSuspend?.addListener(() => stop());
  api.permissions.onAdded.addListener(({ permissions }) => {
    if (permissions?.includes("tabs")) void connect(true);
  });
  api.permissions.onRemoved.addListener(({ permissions }) => {
    if (permissions?.includes("tabs")) stop();
  });
  api.runtime.onMessage.addListener((request, sender, respond) => {
    if (sender.url !== api.runtime.getURL("popup.html") || sender.id !== api.runtime.id) return;
    if (request === "reconnect") void connect(true);
    respond(session?.ready === true);
  });
  api.windows.onFocusChanged.addListener((id) => {
    const blurred = id === api.windows.WINDOW_ID_NONE;
    if (session) {
      // Preserve connectivity while Meerkat is foreground. Only blank heartbeats
      // are allowed until a regular browser window regains focus.
      session.blurred = blurred;
      invalidate();
    } else if (blurred) {
      stop();
    } else {
      // A focus event during cooldown earns a single delayed check. A failed
      // attempt never schedules itself, even while the browser stays focused.
      const remaining = retryAfter - now();
      if (remaining <= 0) void connect();
      else if (retryTimer === undefined) {
        retryTimer = clock.setTimeout(() => {
          retryTimer = undefined;
          void connect();
        }, Math.min(remaining, COOLDOWN));
      }
    }
  });
  function tabChanged() {
    if (session && !session.blurred) invalidate();
  }
  api.tabs.onActivated.addListener(tabChanged);
  api.tabs.onDetached.addListener(tabChanged);
  api.tabs.onRemoved.addListener(tabChanged);
  api.tabs.onReplaced.addListener(tabChanged);
  api.tabs.onUpdated.addListener((_id, changes, tab) => {
    if (session && !session.blurred && tab.active && ["url", "status", "discarded", "frozen"].some((key) => key in changes)) {
      invalidate();
    }
  });
}
