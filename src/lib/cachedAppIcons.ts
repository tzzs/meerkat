import { useMemo, useSyncExternalStore } from "react";
import type { AppIconReply, IconTier } from "./icons";

// The monitor owns these replies. Screen Time may display an existing PNG,
// but cannot request a path lookup or extend storage on disk.
const replies = new Map<string, AppIconReply>();
export const iconReplies: ReadonlyMap<string, AppIconReply> = replies;
type Source = { path: string; best?: { key: string; tier: IconTier } };
// Do not evict conflicts on churn. A new name beyond capacity falls back
// without interfering with the monitor's original cache.
const sourceLimit = 1024;
const sources = new Map<string, Source | null>();
const listeners = new Set<() => void>();
let version = 0;
const snapshot = () => version;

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
  version++;
  listeners.forEach(notify => notify());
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
