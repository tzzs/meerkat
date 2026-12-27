import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import zh from "../i18n/zh-Hans";
import { SECTION_TREE, sectionLabelKey } from "./sections";

/**
 * The window's tabs and the file each of them is drawn in. The tabs of the window itself are
 * all in one file, and the rest have one of their own.
 */
const TAB_FILES = ["tabs.tsx", "history.tsx", "sound.tsx", "bluetooth.tsx", "perf.tsx"];

/** A file next to this one, read as text. */
function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf-8");
}

/** The string literal a `visibleSections(settings, "…")` call names. */
const ORDER_CALL = /visibleSections\(\s*settings\s*,\s*"([a-z]+)"\s*\)/g;

/** The keys of an object literal's top level, in the order they are written. */
function topLevelKeys(body: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let at = 0;
  let afterComma = true;
  while (at < body.length) {
    const ch = body[at];
    if (ch === '"' || ch === "'" || ch === "`") {
      // A string is skipped whole: a brace inside it is text, not structure.
      const quote = ch;
      at++;
      while (at < body.length && body[at] !== quote) {
        if (body[at] === "\\") at++;
        at++;
      }
      at++;
      afterComma = false;
      continue;
    }
    if (ch === "{") {
      depth++;
      at++;
      continue;
    }
    if (ch === "}") {
      depth--;
      at++;
      continue;
    }
    if (depth === 0 && afterComma) {
      const key = /^\s*([A-Za-z_$][\w$]*)\s*:/.exec(body.slice(at));
      if (key) {
        keys.push(key[1]);
        at += key[0].length;
        afterComma = false;
        continue;
      }
    }
    if (depth === 0 && ch === ",") afterComma = true;
    at++;
  }
  return keys;
}

/** The keys of every `parts` object in a file, in the order they appear. */
function partsBlocks(source: string): { at: number; keys: string[] }[] {
  const blocks: { at: number; keys: string[] }[] = [];
  const marker = "parts={{";
  let at = source.indexOf(marker);
  while (at !== -1) {
    const start = at + marker.length;
    let depth = 1;
    let end = start;
    while (end < source.length && depth > 0) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}") depth--;
      end++;
    }
    blocks.push({ at, keys: topLevelKeys(source.slice(start, end - 1)) });
    at = source.indexOf(marker, end);
  }
  return blocks;
}

/**
 * The sections each tab draws, read out of the components themselves. A tab's sections are the
 * keys of the `parts` object of its `Sections` call, and the tab it belongs to is the one whose
 * order was asked for just above it.
 */
function drawnSections(): Map<string, string[]> {
  const drawn = new Map<string, string[]>();
  for (const file of TAB_FILES) {
    const source = read(`../components/${file}`);
    const orders = [...source.matchAll(ORDER_CALL)].map((match) => ({
      tab: match[1],
      at: match.index ?? 0,
    }));
    for (const block of partsBlocks(source)) {
      const tab = [...orders].reverse().find((order) => order.at < block.at)?.tab;
      if (!tab) throw new Error(`${file}: a parts object with no tab above it`);
      drawn.set(tab, block.keys);
    }
  }
  return drawn;
}

describe("the authority and the window", () => {
  const drawn = drawnSections();

  it("knows every tab the window draws", () => {
    expect([...drawn.keys()].sort()).toEqual(Object.keys(SECTION_TREE).sort());
  });

  // A section the authority lists but the tab does not draw is a card that can never appear; a
  // section the tab draws but the authority does not list is a card the user can never hide.
  it("lists exactly the sections each tab draws", () => {
    for (const [tab, ids] of Object.entries(SECTION_TREE)) {
      expect(drawn.get(tab)?.slice().sort(), tab).toEqual([...ids].sort());
    }
  });

  it("gives every section a name in both languages", () => {
    for (const [tab, ids] of Object.entries(SECTION_TREE)) {
      for (const id of ids) {
        const key = sectionLabelKey(tab, id);
        expect(key, `${tab}.${id}`).not.toBeNull();
        expect(zh[key!], `${tab}.${id}`).toBeTruthy();
      }
    }
  });

  // The window's list and the one the Rust side writes to disk are one list. The Rust test in
  // `src-tauri/src/settings.rs` reads this file to prove it; this is the same proof from the
  // other side, so `pnpm test` catches a drift without a Rust toolchain.
  it("has the same list in the Rust defaults", () => {
    const rust = read("../../src-tauri/src/settings.rs");
    const defaults = /pub fn default_sections[\s\S]*?\n}/.exec(rust)?.[0] ?? "";
    expect(defaults, "the Rust defaults are gone").not.toBe("");
    for (const [tab, ids] of Object.entries(SECTION_TREE)) {
      const block = new RegExp(`"${tab}" => vec!\\[([^\\]]*)\\]`).exec(defaults);
      expect(block, tab).not.toBeNull();
      const rustIds = [...(block?.[1].match(/"[A-Za-z]+"/g) ?? [])].map((id) => id.replace(/"/g, ""));
      expect(rustIds, tab).toEqual([...ids]);
    }
  });
});
