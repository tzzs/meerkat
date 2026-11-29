import { describe, expect, it } from "vitest";
import { filterStartup, startupCommand, startupErrorKey, startupSourceKey } from "./startup";
import type { StartupItem } from "./types";

function item(overrides: Partial<StartupItem>): StartupItem {
  return {
    id: "id",
    revision: "revision",
    name: "App",
    command: "C:\\Apps\\app.exe",
    arguments: "",
    source: "userRun",
    location: "HKCU\\Run",
    enabled: true,
    modifiedAtMs: null,
    modifiedTimeKind: "unknown",
    filePath: "C:\\Apps\\app.exe",
    revealPath: "C:\\Apps\\app.exe",
    risks: [],
    canToggle: true,
    canDelete: true,
    protected: false,
    ...overrides,
  };
}

describe("filterStartup", () => {
  const items = [
    item({ id: "one", name: "Sync", source: "userRun" }),
    item({ id: "two", name: "Chat", command: "C:\\Tools\\chat.exe", enabled: false, source: "machineRun64" }),
    item({ id: "three", name: "Backup", arguments: "--quiet", source: "userStartupFolder", location: "C:\\Users\\me\\Startup" }),
  ];

  it("finds a name, command, argument, or location without regard to case", () => {
    expect(filterStartup(items, "sync", "all", "all").map((entry) => entry.id)).toEqual(["one"]);
    expect(filterStartup(items, "TOOLS\\CHAT", "all", "all").map((entry) => entry.id)).toEqual(["two"]);
    expect(filterStartup(items, "--QUIET", "all", "all").map((entry) => entry.id)).toEqual(["three"]);
    expect(filterStartup(items, "startup", "all", "all").map((entry) => entry.id)).toEqual(["three"]);
  });

  it("combines source and enabled state with the search", () => {
    expect(filterStartup(items, "", "machineRun64", "all").map((entry) => entry.id)).toEqual(["two"]);
    expect(filterStartup(items, "", "all", "disabled").map((entry) => entry.id)).toEqual(["two"]);
    expect(filterStartup(items, "chat", "userRun", "all")).toEqual([]);
  });

  it("returns every item for the empty filter", () => {
    expect(filterStartup(items, "  ", "all", "all")).toHaveLength(3);
  });
});

describe("startup display helpers", () => {
  it("joins the command and its arguments", () => {
    expect(startupCommand(item({ command: "app.exe", arguments: "--hidden" }))).toBe("app.exe --hidden");
    expect(startupCommand(item({ command: null }))).toBe("");
  });

  it("gives every source and error its own translation key", () => {
    expect(startupSourceKey("userRun")).not.toBe(startupSourceKey("machineRun64"));
    expect(startupErrorKey("accessDenied")).not.toBe(startupErrorKey("backupFailed"));
  });
});
