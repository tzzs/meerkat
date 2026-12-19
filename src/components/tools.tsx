import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Bluetooth, FolderOpen, Gauge, RefreshCw, RotateCcw, Search, ShieldCheck, Trash2, Volume2 } from "lucide-react";
import { ipc, listenEvent } from "../lib/ipc";
import { subscribe } from "../lib/subscribe";
import {
  STARTUP_SOURCES,
  filterStartup,
  startupCommand,
  startupErrorKey,
  startupModifiedKey,
  startupRiskKey,
  startupSourceKey,
  type StartupSourceFilter,
  type StartupStatusFilter,
} from "../lib/startup";
import type { StartupBackup, StartupErrorCode, StartupItem, StartupSnapshot, StartupWarning } from "../lib/types";
import { useStore } from "../lib/store";
import type { Key } from "../i18n/en";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Card, Pill } from "./ui";
import { Dialog, DialogActions, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Hint } from "./ui/tooltip";

type ToolId = "sound" | "bluetooth" | "perf" | "startup";

const TOOL_ICONS: Record<ToolId, ReactNode> = {
  sound: <Volume2 size={22} strokeWidth={1.8} />,
  bluetooth: <Bluetooth size={22} strokeWidth={1.8} />,
  perf: <Gauge size={22} strokeWidth={1.8} />,
  startup: <ShieldCheck size={22} strokeWidth={1.8} />,
};

const TOOLS: Array<{ id: ToolId; name: Key; description: Key }> = [
  { id: "sound", name: "tools.sound.name", description: "tools.sound.description" },
  { id: "bluetooth", name: "tools.bluetooth.name", description: "tools.bluetooth.description" },
  { id: "perf", name: "tools.perf.name", description: "tools.perf.description" },
  { id: "startup", name: "tools.startup.name", description: "tools.startup.description" },
];

export function ToolsTab({ onOpenTool }: { onOpenTool: (tool: ToolId) => void }) {
  const { t } = useStore();
  return (
    <div className="stack tools-page">
      <header className="tools-heading">
        <h1>{t("tools.title")}</h1>
        <p className="muted">{t("tools.subtitle")}</p>
      </header>
      <div className="tools-grid">
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className="tool-card"
            aria-label={t("tools.open", { name: t(tool.name) })}
            onClick={() => onOpenTool(tool.id)}
          >
            <span className="tool-icon" aria-hidden="true">
              {TOOL_ICONS[tool.id]}
            </span>
            <span className="tool-name">{t(tool.name)}</span>
            <span className="tool-description">{t(tool.description)}</span>
            <Badge variant={ipc.enabled ? "accent" : "faint"}>{ipc.enabled ? t("tools.available") : t("tools.desktopOnly")}</Badge>
          </button>
        ))}
      </div>
    </div>
  );
}

function warningText(t: (key: Key, params?: Record<string, string | number>) => string, warning: StartupWarning): string {
  const reason = t(startupErrorKey(warning.code));
  if (!warning.source) return reason;
  return t("startup.warningSource", { source: t(startupSourceKey(warning.source)), reason });
}

function dateTime(ms: number | null, locale: string): string {
  if (ms === null) return "—";
  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(ms);
}

function dateTimeShort(ms: number | null, locale: string): string {
  if (ms === null) return "—";
  return new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ms);
}

function StartupSwitch({
  item,
  pending,
  onToggle,
  label,
}: {
  item: StartupItem;
  pending: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="startup-switch"
      aria-checked={item.enabled}
      aria-label={label}
      disabled={!item.canToggle || pending || item.protected}
      onClick={onToggle}
    >
      <span />
    </button>
  );
}

export function StartupManager({ onBack }: { onBack: () => void }) {
  const { t, units } = useStore();
  const [snapshot, setSnapshot] = useState<StartupSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<StartupSourceFilter>("all");
  const [status, setStatus] = useState<StartupStatusFilter>("all");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleteItem, setDeleteItem] = useState<StartupItem | null>(null);
  const [restoreBackup, setRestoreBackup] = useState<StartupBackup | null>(null);
  const sequence = useRef(0);
  const mutationBusy = useRef(false);

  const load = useCallback(async () => {
    const seq = ++sequence.current;
    const result = await ipc.startupList();
    if (seq !== sequence.current) return;
    if (!result.ok) {
      setLoadError(t(startupErrorKey("unavailable")));
      setLoading(false);
      return;
    }
    if (!result.value) {
      setLoadError(t(startupErrorKey("unavailable")));
      setLoading(false);
      return;
    }
    setSnapshot(result.value);
    setLoadError(null);
    setLoading(false);
  }, [t]);

  useEffect(() => {
    void load();
    return subscribe(() => listenEvent("window-shown", () => void load()));
  }, [load]);

  const refresh = () => {
    setLoading(true);
    setActionError(null);
    void load();
  };

  const run = async (id: string, action: () => Promise<StartupErrorCode | null>) => {
    if (mutationBusy.current) return;
    mutationBusy.current = true;
    setPendingId(id);
    setActionError(null);
    const error = await action();
    if (error) setActionError(t(startupErrorKey(error)));
    await load();
    mutationBusy.current = false;
    setPendingId(null);
  };

  const toggle = (item: StartupItem) => {
    void run(item.id, () => ipc.startupSetEnabled(item.id, !item.enabled, item.revision));
  };

  const confirmDelete = () => {
    if (!deleteItem) return;
    const item = deleteItem;
    setDeleteItem(null);
    void run(item.id, () => ipc.startupDelete(item.id, item.revision));
  };

  const confirmRestore = () => {
    if (!restoreBackup) return;
    const backup = restoreBackup;
    setRestoreBackup(null);
    void run(backup.id, () => ipc.startupRestore(backup.id));
  };

  const items = filterStartup(snapshot?.items ?? [], query, source, status);
  const deletedBackups = snapshot?.backups.filter((backup) => backup.operation === "delete") ?? [];

  return (
    <div className="stack startup-page">
      <header className="startup-heading">
        <Hint label={t("startup.back")}>
          <Button variant="mute" aria-label={t("startup.back")} onClick={onBack}>
            <ArrowLeft size={16} />
          </Button>
        </Hint>
        <div>
          <h1>{t("startup.title")}</h1>
          <p className="muted">{t("startup.subtitle")}</p>
        </div>
      </header>

      <div className="startup-toolbar">
        <label className="startup-search">
          <Search size={14} aria-hidden="true" />
          <span className="sr-only">{t("startup.search")}</span>
          <input
            className="find"
            type="search"
            placeholder={t("startup.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="startup-filter">
          <Select value={source} onValueChange={(next) => setSource(next as StartupSourceFilter)}>
            <SelectTrigger className="h-[30px] w-full min-w-0 text-[12px]" aria-label={t("startup.source")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("startup.filter.allSources")}</SelectItem>
              {STARTUP_SOURCES.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {t(startupSourceKey(entry))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="startup-filter">
          <Select value={status} onValueChange={(next) => setStatus(next as StartupStatusFilter)}>
            <SelectTrigger className="h-[30px] w-full min-w-0 text-[12px]" aria-label={t("startup.status")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("startup.filter.allStates")}</SelectItem>
              <SelectItem value="enabled">{t("startup.filter.enabled")}</SelectItem>
              <SelectItem value="disabled">{t("startup.filter.disabled")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button variant="chip" className="startup-refresh" onClick={refresh} disabled={loading}>
          <RefreshCw size={13} aria-hidden="true" />
          {t("startup.refresh")}
        </Button>
        <span className="faint startup-count">
          {t("startup.count", { shown: items.length, total: snapshot?.items.length ?? 0 })}
        </span>
      </div>

      {loadError && (
        <p className="startup-alert" role="alert">
          {loadError}
        </p>
      )}
      {actionError && (
        <p className="startup-alert" role="alert">
          {actionError}
        </p>
      )}
      {snapshot?.warnings.map((warning) => (
        <p key={`${warning.source ?? "all"}:${warning.code}`} className="startup-warning" role="status">
          {t("startup.warning", { reason: warningText(t, warning) })}
        </p>
      ))}

      <div className="startup-table-wrap">
        {loading ? (
          <div className="startup-skeleton" role="status" aria-label={t("startup.loading")}>
            {Array.from({ length: 6 }).map((_, index) => (
              <span key={index} />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="empty">{snapshot?.items.length ? t("startup.noMatch") : t("startup.empty")}</p>
        ) : (
          <table className="startup-table">
            <caption className="sr-only">{t("startup.title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("startup.table.name")}</th>
                <th scope="col">{t("startup.table.source")}</th>
                <th scope="col">{t("startup.table.state")}</th>
                <th scope="col">{t("startup.table.risk")}</th>
                <th scope="col">{t("startup.table.command")}</th>
                <th scope="col">{t("startup.table.modified")}</th>
                <th scope="col">{t("startup.table.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const pending = pendingId === item.id;
                return (
                  <tr key={item.id} className={pending ? "pending" : undefined}>
                    <td>
                      <span className="startup-name">{item.name}</span>
                      <span className="startup-location" title={item.location}>
                        {item.location}
                      </span>
                    </td>
                    <td>{t(startupSourceKey(item.source))}</td>
                    <td>
                      {item.protected ? (
                        <Badge variant="faint">{t("startup.state.protected")}</Badge>
                      ) : (
                        <Badge variant={item.enabled ? "accent" : "default"}>
                          {item.enabled ? t("startup.state.on") : t("startup.state.off")}
                        </Badge>
                      )}
                    </td>
                    <td>
                      <span className="startup-risks">
                        {item.risks.length === 0 ? (
                          <span className="faint">{t("startup.noRisk")}</span>
                        ) : (
                          item.risks.map((risk) => (
                            <Pill key={risk} tone={risk === "affectsAllUsers" || risk === "destinationExists" ? "note" : "warn"}>
                              {t(startupRiskKey(risk))}
                            </Pill>
                          ))
                        )}
                      </span>
                    </td>
                    <td>
                      <span className="startup-command" title={startupCommand(item)}>
                        {startupCommand(item) || "—"}
                      </span>
                    </td>
                    <td>
                      <span className="startup-time" title={`${dateTime(item.modifiedAtMs, units.locale)} · ${t(startupModifiedKey(item.modifiedTimeKind))}`}>
                        {dateTimeShort(item.modifiedAtMs, units.locale)}
                      </span>
                    </td>
                    <td>
                      <span className="startup-actions">
                        <StartupSwitch
                          item={item}
                          pending={pending}
                          onToggle={() => toggle(item)}
                          label={t(item.enabled ? "startup.toggleOff" : "startup.toggleOn", { name: item.name })}
                        />
                        <Hint label={t("startup.reveal")}>
                          <Button
                            variant="mute"
                            aria-label={t("startup.reveal")}
                            disabled={!item.revealPath || pending}
                            onClick={() => void run(item.id, () => ipc.startupReveal(item.id, item.revision))}
                          >
                            <FolderOpen size={14} />
                          </Button>
                        </Hint>
                        <Hint label={t("startup.delete", { name: item.name })}>
                          <Button
                            variant="mute"
                            aria-label={t("startup.delete", { name: item.name })}
                            disabled={!item.canDelete || pending}
                            onClick={() => setDeleteItem(item)}
                          >
                            <Trash2 size={14} />
                          </Button>
                        </Hint>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Card title={t("startup.backups.title")}>
        <p className="hint faint">{t("startup.backups.hint")}</p>
        {deletedBackups.length === 0 ? (
          <p className="empty faint">{t("startup.backups.empty")}</p>
        ) : (
          <div className="startup-backups">
            {deletedBackups.map((backup) => (
              <div key={backup.id} className="startup-backup">
                <div>
                  <span className="startup-backup-name">{backup.name}</span>
                  <span className="faint">
                    {t(startupSourceKey(backup.source))} · {t("startup.backups.created", { time: dateTime(backup.createdAtMs, units.locale) })}
                  </span>
                </div>
                <Button variant="chip" onClick={() => setRestoreBackup(backup)}>
                  <RotateCcw size={13} aria-hidden="true" />
                  {t("startup.backups.restore")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Dialog open={deleteItem !== null} onOpenChange={(open) => !open && setDeleteItem(null)}>
        <DialogContent label={t("startup.delete.title")}>
          <DialogHeader>
            <DialogTitle>{t("startup.delete.title")}</DialogTitle>
            <DialogDescription>{t("startup.delete.body", { name: deleteItem?.name ?? "" })}</DialogDescription>
          </DialogHeader>
          {deleteItem && deleteItem.risks.includes("affectsAllUsers") && (
            <p className="startup-dialog-warning">{t("startup.delete.allUsers")}</p>
          )}
          <DialogActions>
            <DialogClose>
              <Button variant="chip" data-autofocus autoFocus>
                {t("action.cancel")}
              </Button>
            </DialogClose>
            <span className="spacer" />
            <Button variant="danger" onClick={confirmDelete}>
              {t("startup.delete.confirm")}
            </Button>
          </DialogActions>
        </DialogContent>
      </Dialog>

      <Dialog open={restoreBackup !== null} onOpenChange={(open) => !open && setRestoreBackup(null)}>
        <DialogContent label={t("startup.restore.title")}>
          <DialogHeader>
            <DialogTitle>{t("startup.restore.title")}</DialogTitle>
            <DialogDescription>{t("startup.restore.body", { name: restoreBackup?.name ?? "" })}</DialogDescription>
          </DialogHeader>
          <DialogActions>
            <DialogClose>
              <Button variant="chip" data-autofocus autoFocus>
                {t("action.cancel")}
              </Button>
            </DialogClose>
            <span className="spacer" />
            <Button variant="primary" onClick={confirmRestore}>
              {t("startup.restore.confirm")}
            </Button>
          </DialogActions>
        </DialogContent>
      </Dialog>
    </div>
  );
}
