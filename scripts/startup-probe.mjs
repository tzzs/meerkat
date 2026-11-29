// Drives the real Meerkat window through the Tools Center and a disposable startup entry.
//   MEERKAT_CDP=9334 node scripts/startup-probe.mjs --exercise
// --exercise toggles, deletes, and restores only entries whose names start with the fixture
// prefix. Without it this script reads and screenshots only.
import { mkdirSync, writeFileSync } from "node:fs";

const PORT = process.env.MEERKAT_CDP ?? "9334";
const EXERCISE = process.argv.includes("--exercise");
const PREFIX = "Meerkat Startup Test";
const OUT = "shots";

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((response) => response.json()).catch(() => null);
if (!targets) {
  console.log(`no DevTools endpoint on ${PORT}`);
  process.exit(1);
}
const page = targets.find((target) => target.type === "page" && !target.url.includes("panel"));
if (!page) {
  console.log("no main page target");
  process.exit(1);
}
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let nextId = 1;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const send = (method, params = {}) => {
  const id = nextId++;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
};
const evaluate = async (fn, ...args) => {
  const expression = `(${fn.toString()})(${args.map((value) => JSON.stringify(value)).join(",")})`;
  const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.exception?.description ?? "evaluate failed");
  return response.result?.result?.value;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = async (name) => {
  const response = await send("Page.captureScreenshot", { format: "png" });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(response.result.data, "base64"));
};
const until = async (fn, label, timeout = 8000, ...args) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(fn, ...args)) return;
    await wait(150);
  }
  throw new Error(`timed out waiting for ${label}`);
};

await send("Page.enable");
await send("Page.navigate", { url: "http://localhost:1420/?tab=tools" });
await wait(1800);

const report = {};
report.tools = await evaluate(() => {
  const cards = [...document.querySelectorAll(".tools-grid .tool-card")];
  return { count: cards.length, names: cards.map((card) => card.querySelector(".tool-name")?.textContent?.trim()) };
});
if (report.tools.count !== 4) throw new Error(`Tools Center showed ${report.tools.count} cards`);
await shot("tools-center");

const opened = await evaluate(() => {
  const card = [...document.querySelectorAll(".tools-grid .tool-card")].find((entry) =>
    /启动项|Startup items/.test(entry.textContent ?? ""),
  );
  card?.click();
  return Boolean(card);
});
if (!opened) throw new Error("no Startup items card");
await until(() => Boolean(document.querySelector(".startup-table")), "startup table");

report.search = await evaluate((prefix) => {
  const input = document.querySelector(".startup-search input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, prefix);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input.value;
}, PREFIX);
await wait(350);

const rows = () => [...document.querySelectorAll(".startup-table tbody tr")];
report.fixture = await evaluate((prefix) => {
  const rows = [...document.querySelectorAll(".startup-table tbody tr")];
  return rows.map((row) => ({
    name: row.querySelector(".startup-name")?.textContent?.trim(),
    state: row.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
    source: row.children[1]?.textContent?.trim(),
  })).filter((row) => row.name?.startsWith(prefix));
}, PREFIX);
if (report.fixture.length < 1) throw new Error(`no rows starting with ${PREFIX}`);
await shot("startup-manager");

if (EXERCISE) {
  const TARGET = report.fixture[0].name;
  const toggleFixture = () => evaluate(async (target) => {
    const row = () => [...document.querySelectorAll(".startup-table tbody tr")].find((entry) =>
      entry.querySelector(".startup-name")?.textContent?.trim() === target,
    );
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const before = row()?.querySelector('[role="switch"]')?.getAttribute("aria-checked");
    row()?.querySelector('[role="switch"]')?.click();
    for (let index = 0; index < 150; index++) {
      await sleep(100);
      const state = row()?.querySelector('[role="switch"]')?.getAttribute("aria-checked");
      if (state && state !== before && !row()?.classList.contains("pending")) {
        return { before, after: state };
      }
    }
    return { before, after: before, alert: document.querySelector(".startup-alert")?.textContent };
  }, TARGET);

  report.toggleOff = await toggleFixture();
  if (report.toggleOff.after === report.toggleOff.before) throw new Error(`disable failed: ${JSON.stringify(report.toggleOff)}`);
  await shot("startup-disabled");

  report.toggleOn = await toggleFixture();
  if (report.toggleOn.after !== report.toggleOff.before) throw new Error(`re-enable failed: ${JSON.stringify(report.toggleOn)}`);

  await evaluate((target) => {
    const row = [...document.querySelectorAll(".startup-table tbody tr")].find((entry) =>
      entry.querySelector(".startup-name")?.textContent?.trim() === target,
    );
    [...row.querySelectorAll("button")].find((button) => /删除|Delete/.test(button.getAttribute("aria-label") ?? ""))?.click();
  }, TARGET);
  await until(() => Boolean(document.querySelector('[role="dialog"]')), "delete dialog");
  await wait(350);
  report.deleteDialog = await evaluate(() => document.querySelector('[role="dialog"]')?.innerText?.slice(0, 240));
  await shot("startup-delete-confirm");

  await evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    [...dialog.querySelectorAll("button")].find((button) => /^(删除|Delete)$/.test(button.textContent?.trim() ?? ""))?.click();
  });
  await until((target) => {
    const names = [...document.querySelectorAll(".startup-table tbody tr .startup-name")].map((node) => node.textContent?.trim());
    return !names.includes(target);
  }, "deleted row", 12000, TARGET);

  await until((target) => {
    return [...document.querySelectorAll(".startup-backup")].some((backup) => backup.textContent?.includes(target));
  }, "delete backup", 12000, TARGET);
  report.backups = await evaluate(() => {
    const backups = [...document.querySelectorAll(".startup-backup")];
    return backups.map((entry) => entry.innerText?.split("\n")[0]);
  });
  const restore = await evaluate((target) => {
    const entry = [...document.querySelectorAll(".startup-backup")].find((backup) => backup.textContent?.includes(target));
    if (!entry) return false;
    [...entry.querySelectorAll("button")].find((button) => /恢复|Restore/.test(button.textContent ?? ""))?.click();
    return true;
  }, TARGET);
  if (!restore) throw new Error("no backup for the deleted fixture");
  await until(() => Boolean(document.querySelector('[role="dialog"]')), "restore dialog");
  await evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    [...dialog.querySelectorAll("button")].find((button) => /^(恢复|Restore)$/.test(button.textContent?.trim() ?? ""))?.click();
  });
  await until((target) => {
    const names = [...document.querySelectorAll(".startup-table tbody tr .startup-name")].map((node) => node.textContent?.trim());
    return names.includes(target);
  }, "restored row", 12000, TARGET);
  await wait(500);
  report.restored = await evaluate((target) => {
    const row = [...document.querySelectorAll(".startup-table tbody tr")].find((entry) =>
      entry.querySelector(".startup-name")?.textContent?.trim() === target,
    );
    return { name: row?.querySelector(".startup-name")?.textContent?.trim(), state: row?.querySelector('[role="switch"]')?.getAttribute("aria-checked") };
  }, TARGET);
  await shot("startup-restored");
}

report.finalRows = await evaluate((prefix) => {
  return [...document.querySelectorAll(".startup-table tbody tr .startup-name")].map((node) => node.textContent?.trim()).filter((name) => name?.startsWith(prefix));
}, PREFIX);
console.log(JSON.stringify(report, null, 2));
socket.close();
