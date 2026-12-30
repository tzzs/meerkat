export function duration(ms: number, zh: boolean) {
  if (!Number.isFinite(ms) || ms <= 0) return zh ? "0 秒" : "0s";
  if (ms < 1000) return zh ? "不到 1 秒" : "<1s";
  const seconds = Math.floor(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  if (!h && !m) return seconds + (zh ? " 秒" : "s");
  return [h ? h.toLocaleString(zh ? "zh-CN" : "en-US") + (zh ? " 小时" : "h") : "",
    m ? m + (zh ? " 分钟" : "m") : ""].filter(Boolean).join(" ");
}

// Keys stay stable across languages and version-resource changes. Chrome and
// Edge are the two browser identities verified before their intervals count.
export function appName(key: string, displayName?: string | null) {
  const name = displayName?.trim();
  if (name && !/\.exe$/i.test(name)) return name;
  switch (key.toLowerCase()) {
    case "chrome.exe": return "Google Chrome";
    case "msedge.exe": return "Microsoft Edge";
  }
  const stem = key.replace(/\.exe$/i, "");
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : key;
}
