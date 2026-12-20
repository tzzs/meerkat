const zh = chrome.i18n.getUILanguage().startsWith("zh");
const strings = zh ? {
  heading: "Meerkat 屏幕使用时间",
  notice: "启用后，扩展会从前台标签页的网址中提取主机名（含子域名），仅发给本机已开启网站统计的 Meerkat。扩展不保存网址，也不读取浏览历史或隐私窗口。",
  on: "已连接本机 Meerkat",
  off: "此浏览器已关闭网站统计",
  waiting: "已启用，尚未连接。请检查 Meerkat 的网站统计设置。",
  enable: "在此浏览器启用",
  disable: "停止共享",
  retry: "重新连接",
  error: "无法确认状态，请检查扩展权限。",
} : {
  heading: "Meerkat Screen Time",
  notice: "When enabled, the extension extracts the hostname (including subdomains) from the focused tab’s URL. It shares it only with the local Meerkat app when site tracking is on. It never saves URLs or reads history or private windows.",
  on: "Connected to Meerkat on this PC",
  off: "Site tracking is off in this browser",
  waiting: "Enabled but disconnected. Check site tracking in Meerkat.",
  enable: "Enable in this browser",
  disable: "Stop sharing",
  retry: "Reconnect",
  error: "Unable to check status. Review extension permissions.",
};

document.documentElement.lang = zh ? "zh-Hans" : "en";
document.querySelector("h1").textContent = strings.heading;
document.querySelector("#notice").textContent = strings.notice;
const toggle = document.querySelector("#toggle");
const retry = document.querySelector("#retry");
const status = document.querySelector("#status");
retry.textContent = strings.retry;
const grant = { permissions: ["tabs"] };
let enabled = false;
let changing = false;
let revision = 0;

async function render() {
  if (changing) return;
  const current = ++revision;
  try {
    const allowed = await chrome.permissions.contains(grant);
    const connected = allowed && await chrome.runtime.sendMessage("connected").catch(() => false);
    if (current !== revision) return;
    enabled = allowed;
    status.textContent = !enabled ? strings.off : connected ? strings.on : strings.waiting;
    retry.hidden = !enabled || connected;
    toggle.textContent = enabled ? strings.disable : strings.enable;
    toggle.disabled = false;
  } catch {
    if (current === revision) status.textContent = strings.error;
  }
}

toggle.addEventListener("click", async () => {
  toggle.disabled = true;
  changing = true;
  ++revision;
  try {
    // The optional permission itself is the opt-in. No extension storage is needed.
    if (enabled) await chrome.permissions.remove(grant);
    else await chrome.permissions.request(grant);
  } catch {
    status.textContent = strings.error;
  } finally {
    changing = false;
    toggle.disabled = false;
    await render();
  }
});
retry.addEventListener("click", () => chrome.runtime.sendMessage("reconnect").catch(() => {
  status.textContent = strings.error;
}));

void render();
setInterval(render, 1000);
