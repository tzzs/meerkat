import { useEffect, useMemo, useSyncExternalStore } from "react";
import { iconTierFor, type AppIconReply, type IconTier } from "./icons";
import { ipc } from "./ipc";

// The monitor owns these replies. Screen Time may display an existing PNG,
// and can also request persisted/active executable icons by filename via `useScreenAppIcons`.
const replies = new Map<string, AppIconReply>();
export const iconReplies: ReadonlyMap<string, AppIconReply> = replies;
type Source = { path: string; best?: { key: string; tier: IconTier } };
// Do not evict conflicts on churn. A new name beyond capacity falls back
// without interfering with the monitor's original cache.
const sourceLimit = 1024;
const NEGATIVE_RETRY_TTL_MS = 10_000;
const sources = new Map<string, Source | null>();
const fetchedByName = new Map<string, string>();
const retryAfterByName = new Map<string, number>();
const inFlightByName = new Set<string>();
const activeKeyCounts = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
const snapshot = () => version;

function notifyAll() {
  version++;
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

function filename(path: string) {
  if (!/^[a-z]:\\/i.test(path)) return;
  const parts = path.slice(3).split("\\");
  if (parts.some(p => !p || /[<>:"/|?*\x00-\x1f]|[. ]$/.test(p))) return;
  const name = parts[parts.length - 1].toLowerCase();
  if (name.length > 4 && name.endsWith(".exe")) return name;
}

function isPng(reply: AppIconReply) {
  return reply.status === "ok" && typeof reply.dataUrl === "string" && reply.dataUrl.length <= 512 * 1024 &&
    /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUg[A-Za-z0-9+/]+={0,2}$/.test(reply.dataUrl);
}

// Index just the largest usable tier per executable. Different executables
// sharing a filename are ambiguous for the lifetime of this window.
export function cacheAppIcon(key: string, path: string, tier: IconTier, reply: AppIconReply) {
  replies.set(key, reply);
  const name = filename(path);
  if (!name) return;
  const source = sources.get(name);
  if (source === null || (!source && sources.size >= sourceLimit)) return;
  if (source && source.path.toLowerCase() !== path.toLowerCase()) {
    sources.set(name, null);
  } else {
    const entry: Source = source ?? { path };
    sources.set(name, entry);
    if (isPng(reply)) {
      if (entry.best && entry.best.tier > tier) return;
      entry.best = { key, tier };
    } else if (entry.best?.key === key) {
      delete entry.best;
    } else return;
  }
  notifyAll();
}

export function useCachedAppIcons(keys: readonly string[]): ReadonlyMap<string, string> {
  const revision = useSyncExternalStore(subscribe, snapshot, snapshot);
  return useMemo(() => {
    const icons = new Map<string, string>();
    for (const key of keys) {
      const best = sources.get(key.toLowerCase())?.best;
      const reply = best && replies.get(best.key);
      if (reply?.status === "ok") icons.set(key, reply.dataUrl);
    }
    return icons;
  }, [keys, revision]);
}

function setBounded<V>(map: Map<string, V>, key: string, value: V) {
  if (map.has(key)) {
    map.delete(key);
    map.set(key, value);
    return;
  }
  const limit = Math.max(sourceLimit, activeKeyCounts.size);
  if (map.size >= limit) {
    for (const candidate of map.keys()) {
      if (!activeKeyCounts.has(candidate)) {
        map.delete(candidate);
        if (map.size < limit) break;
      }
    }
    if (map.size >= limit) {
      if (!activeKeyCounts.has(key)) return;
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
  map.set(key, value);
}

/**
 * Icon lookup for Screen Time: reuses any live monitor PNG first, and actively requests
 * persisted or running executable icons from the backend for entries not yet in memory.
 */
export function useScreenAppIcons(keys: readonly string[]): ReadonlyMap<string, string> {
  const revision = useSyncExternalStore(subscribe, snapshot, snapshot);
  const keySig = keys.join("\u0000");

  useEffect(() => {
    const unique = new Set<string>();
    for (const raw of keys) {
      const lower = raw.toLowerCase();
      if (lower) unique.add(lower);
    }
    for (const lower of unique) {
      activeKeyCounts.set(lower, (activeKeyCounts.get(lower) ?? 0) + 1);
    }
    return () => {
      for (const lower of unique) {
        const next = (activeKeyCounts.get(lower) ?? 1) - 1;
        if (next <= 0) activeKeyCounts.delete(lower);
        else activeKeyCounts.set(lower, next);
      }
    };
  }, [keySig]);

  useEffect(() => {
    if (!ipc.enabled || keys.length === 0) return;
    const tier = iconTierFor(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, 28);
    const now = Date.now();
    for (const raw of keys) {
      const lower = raw.toLowerCase();
      if (!lower || sources.get(lower)?.best || fetchedByName.has(lower) || inFlightByName.has(lower)) {
        continue;
      }
      const retryAt = retryAfterByName.get(lower);
      if (retryAt !== undefined && now < retryAt) {
        continue;
      }
      inFlightByName.add(lower);
      void ipc.appIconByName(raw, tier).then((reply) => {
        inFlightByName.delete(lower);
        if (isPng(reply) && reply.status === "ok") {
          retryAfterByName.delete(lower);
          setBounded(fetchedByName, lower, reply.dataUrl);
          notifyAll();
        } else {
          setBounded(retryAfterByName, lower, Date.now() + NEGATIVE_RETRY_TTL_MS);
        }
      }).catch(() => {
        inFlightByName.delete(lower);
        setBounded(retryAfterByName, lower, Date.now() + NEGATIVE_RETRY_TTL_MS);
      });
    }
  });

  return useMemo(() => {
    const icons = new Map<string, string>();
    for (const key of keys) {
      const lower = key.toLowerCase();
      const best = sources.get(lower)?.best;
      const reply = best && replies.get(best.key);
      if (reply?.status === "ok") {
        icons.set(key, reply.dataUrl);
        continue;
      }
      const fetched = fetchedByName.get(lower);
      if (fetched) icons.set(key, fetched);
    }
    return icons;
  }, [keys, revision]);
}
