import type { Key } from "../i18n/en";
import type { StartupErrorCode, StartupItem, StartupModifiedTimeKind, StartupRisk, StartupSource } from "./types";

export type StartupStatusFilter = "all" | "enabled" | "disabled";
export type StartupSourceFilter = "all" | StartupSource;

export const STARTUP_SOURCES: readonly StartupSource[] = [
  "userRun",
  "machineRun64",
  "machineRun32",
  "userStartupFolder",
  "commonStartupFolder",
];

export function filterStartup(
  items: readonly StartupItem[],
  query: string,
  source: StartupSourceFilter,
  status: StartupStatusFilter,
): StartupItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    if (source !== "all" && item.source !== source) return false;
    if (status === "enabled" && !item.enabled) return false;
    if (status === "disabled" && item.enabled) return false;
    if (!needle) return true;
    return [item.name, item.command ?? "", item.arguments, item.location, item.filePath ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });
}

export function startupCommand(item: StartupItem): string {
  // Registry commands already contain their argument string.
  if (item.arguments && item.command?.endsWith(item.arguments)) return item.command;
  return [item.command ?? "", item.arguments].filter(Boolean).join(" ");
}

export function startupSourceKey(source: StartupSource): Key {
  switch (source) {
    case "userRun":
      return "startup.source.userRun";
    case "machineRun64":
      return "startup.source.machineRun64";
    case "machineRun32":
      return "startup.source.machineRun32";
    case "userStartupFolder":
      return "startup.source.userFolder";
    case "commonStartupFolder":
      return "startup.source.commonFolder";
  }
}

export function startupRiskKey(risk: StartupRisk): Key {
  switch (risk) {
    case "affectsAllUsers":
      return "startup.risk.allUsers";
    case "targetMissing":
      return "startup.risk.targetMissing";
    case "targetUnknown":
      return "startup.risk.targetUnknown";
    case "networkTarget":
      return "startup.risk.networkTarget";
    case "temporaryLocation":
      return "startup.risk.temporary";
    case "scriptTarget":
      return "startup.risk.script";
    case "ambiguousCommand":
      return "startup.risk.ambiguous";
    case "shortcutUnreadable":
      return "startup.risk.shortcut";
    case "unsupportedEntry":
      return "startup.risk.unsupported";
    case "destinationExists":
      return "startup.risk.conflict";
  }
}

export function startupErrorKey(code: StartupErrorCode): Key {
  switch (code) {
    case "cancelled":
      return "startup.cancelled";
    case "accessDenied":
      return "startup.error.accessDenied";
    case "notFound":
      return "startup.error.notFound";
    case "changed":
      return "startup.error.changed";
    case "destinationExists":
      return "startup.error.destinationExists";
    case "backupFailed":
      return "startup.error.backupFailed";
    case "backupUnavailable":
      return "startup.error.backupUnavailable";
    case "protected":
      return "startup.error.protected";
    case "unsupported":
      return "startup.error.unsupported";
    case "io":
      return "startup.error.io";
    case "unavailable":
      return "startup.error.unavailable";
  }
}

export function startupModifiedKey(kind: StartupModifiedTimeKind): Key {
  switch (kind) {
    case "file":
      return "startup.modified.file";
    case "registryKey":
      return "startup.modified.registry";
    case "unknown":
      return "startup.modified.unknown";
  }
}
