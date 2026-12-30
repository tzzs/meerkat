import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Bluetooth, ChevronRight, FolderOpen, Gauge, RefreshCw, RotateCcw, Search, Shield, ShieldCheck, Trash2, Volume2 } from "lucide-react";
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
import { Alert } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Switch } from "./ui/switch";
import { Card, Pill } from "./ui";
import { Hint } from "./ui/tooltip";
import { Dialog, DialogActions, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export type ToolId = "sound" | "bluetooth" | "perf" | "startup";

/** The pages the Tools page holds. Sound, Bluetooth and Performance were tabs of the window's
 *  own bar until the bar grew past the number keys a keyboard has. */
const TOOL_PAGES: readonly ToolId[] = ["sound", "bluetooth", "perf", "startup"];

/** Whether a name is one of the tool pages. */
export function isToolPage(id: string | null | undefined): id is ToolId {
  return typeof id === "string" && (TOOL_PAGES as readonly string[]).includes(id);
}

const TOOL_ICONS: Record<ToolId, ReactNode> = {
  sound: <Volume2 size={22} strokeWidth={1.8} />,
  bluetooth: <Bluetooth size={22} strokeWidth={1.8} />,
  perf: <Gauge size={22} strokeWidth={1.8} />,
  startup: <ShieldCheck size={22} strokeWidth={1.8} />,
};

const TOOLS: Array<{ id: ToolId; name: Key; description: Key; tone: string }> = [
  { id: "sound", name: "tools.sound.name", description: "tools.sound.description", tone: "var(--m-cpu)" },
  { id: "bluetooth", name: "tools.bluetooth.name", description: "tools.bluetooth.description", tone: "var(--m-network)" },
  { id: "perf", name: "tools.perf.name", description: "tools.perf.description", tone: "var(--m-gpu)" },
  { id: "startup", name: "tools.startup.name", description: "tools.startup.description", tone: "var(--m-memory)" },
];

/**
 * The frame a tool page sits in: the way back to the Tools page, and the page itself. Every
 * tool page has one, so that they are all left the same way and all say where they are.
 */
export function ToolPage({
  title,
  subtitle,
  onBack,
  children,
}: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  children: ReactNode;
}) {
  const { t } = useStore();
  return (
    <div className="stack tools-page">
      <header className="tools-heading">
        <Hint label={t("nav.back")}>
          <Button variant="mute" aria-label={t("nav.back")} onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
          </Button>
        </Hint>
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
      </header>
      {children}
    </div>
  );
}

export function ToolsTab({ onOpenTool }: { onOpenTool: (tool: ToolId) => void }) {
  const { t } = useStore();
  return (
    <div className="stack tools-page">
      <header className="tools-heading">
        <div>
          <h1>{t("tools.title")}</h1>
          <p className="muted">{t("tools.subtitle")}</p>
        </div>
      </header>
      <div className="tools-grid">
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className="tool-card"
            data-tool={tool.id}
            style={{ ["--tool-tone" as string]: tool.tone }}
            aria-label={t("tools.open", { name: t(tool.name) })}
            onClick={() => onOpenTool(tool.id)}
          >
            <span className="tool-icon" aria-hidden="true">
              {TOOL_ICONS[tool.id]}
            </span>
            <span className="tool-name">{t(tool.name)}</span>
            <span className="tool-description">{t(tool.description)}</span>
            <span className="tool-meta">
              {!ipc.enabled && <Badge variant="faint">{t("tools.desktopOnly")}</Badge>}
              <ChevronRight size={15} className="tool-chevron" aria-hidden="true" />
            </span>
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

function StartupSwitch({
  item,
  pending,
  onToggle,
  label,
  describedBy,
}: {
  item: StartupItem;
  pending: boolean;
  onToggle: () => void;
  label: string;
  describedBy?: string;
}) {
  // The shared switch, not a hand-rolled one: it is a native checkbox, so the label names it,
  // Space toggles it, and the track and the knob come from the same rule as the settings rows.
  return (
    <Switch
      checked={item.enabled}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={!item.canToggle || pending || item.protected}
      onCheckedChange={onToggle}
    />
  );
}

export function StartupManager({ onBack }: { onBack: () => void }) {
  const { t, units } = useStore();
  const [snapshot, setSnapshot] = useState<StartupSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string; denied: boolean } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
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
    try {
      const error = await action();
      if (error === "cancelled") return;
      if (error) setActionError({ id, message: t(startupErrorKey(error)), denied: error === "accessDenied" || error === "protected" });
      await load();
    } finally {
      mutationBusy.current = false;
      setPendingId(null);
    }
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
    <ToolPage title={t("startup.title")} subtitle={t("startup.subtitle")} onBack={onBack}>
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
          {items.length === snapshot?.items.length
            ? t("startup.total", { count: items.length })
            : t("startup.count", { shown: items.length, total: snapshot?.items.length ?? 0 })}
        </span>
      </div>

      {loadError && <Alert>{loadError}</Alert>}
      {actionError && !items.some((item) => item.id === actionError.id) && (
        <Alert>{actionError.message}</Alert>
      )}
      {snapshot?.warnings.map((warning) => (
        <Alert key={`${warning.source ?? "all"}:${warning.code}`} variant="warning">
          {t("startup.warning", { reason: warningText(t, warning) })}
        </Alert>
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
                <th scope="col">{t("startup.table.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const pending = pendingId === item.id;
                const denied = actionError?.id === item.id && actionError.denied;
                const open = expanded === item.id;
                const machineRun = item.source === "machineRun64" || item.source === "machineRun32";
                const machineReadOnly = machineRun && !item.protected && (item.accessDenied || !item.canToggle);
                const reason = item.protected ? t("startup.error.protected")
                  : machineReadOnly ? t("startup.machineReadOnly")
                  : item.accessDenied ? t("startup.unwritable")
                  : !item.canToggle ? t("startup.error.unsupported") : null;
                const consent = machineRun && item.requiresElevation && !reason && !denied;
                const visibleRisks = item.risks.filter((risk) => risk !== "affectsAllUsers" && risk !== "unsupportedEntry");
                return (
                  <Fragment key={item.id}>
                    <tr className={pending ? "pending" : undefined}>
                      <td>
                        <span className="startup-name" title={item.name}>{item.name}</span>
                        {visibleRisks.length > 0 && (
                          <span className="startup-risks">
                            {visibleRisks.map((risk) => (
                              <Pill key={risk} tone="warn">{t(startupRiskKey(risk))}</Pill>
                            ))}
                          </span>
                        )}
                        {reason && <span className="startup-reason" id={"reason-" + item.id}>{reason}</span>}
                        {actionError?.id === item.id && <span className="startup-reason" role="alert">{actionError.message}</span>}
                      </td>
                      <td id={"scope-" + item.id}>
                        {t(startupSourceKey(item.source))}
                        {consent && (
                          <span className="startup-reason">
                            <Shield className="inline mr-1" size={14} aria-hidden />
                            {t("startup.consent")}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="startup-state">
                          <StartupSwitch item={item} pending={pendingId !== null || !!reason || denied}
                            describedBy={reason ? "reason-" + item.id : consent ? "scope-" + item.id : undefined}
                            onToggle={() => toggle(item)}
                            label={t(item.enabled ? "startup.toggleOff" : "startup.toggleOn", { name: item.name })} />
                          {t(item.enabled ? "startup.state.on" : "startup.state.off")}
                        </span>
                      </td>
                      <td>
                        <Button variant="chip" aria-expanded={open} aria-controls={open ? "detail-" + item.id : undefined}
                          aria-label={t("startup.details") + " · " + item.name}
                          onClick={() => setExpanded(open ? null : item.id)}>
                          {t(open ? "startup.closeDetails" : "startup.details")}
                        </Button>
                      </td>
                    </tr>
                    {open && (
                      <tr id={"detail-" + item.id}>
                        <td colSpan={4} className="startup-detail">
                          {machineReadOnly && <p>{t("startup.machineRequirements")}</p>}
                          <dl>
                            <dt>{t("startup.table.command")}</dt><dd>{startupCommand(item) || "—"}</dd>
                            <dt>{t("startup.location")}</dt><dd>{item.location}</dd>
                            <dt>{t("startup.table.modified")}</dt>
                            <dd>{dateTime(item.modifiedAtMs, units.locale)} · {t(startupModifiedKey(item.modifiedTimeKind))}</dd>
                          </dl>
                          <div className="startup-actions">
                            <Button variant="chip" disabled={!item.revealPath || pendingId !== null}
                              onClick={() => void run(item.id, () => ipc.startupReveal(item.id, item.revision))}>
                              <FolderOpen size={14} aria-hidden />{t("startup.reveal")}
                            </Button>
                            {item.canDelete && !denied && !item.protected && (!item.accessDenied || (item.source === "userRun" && !item.enabled)) && (
                              <Button variant="chip" disabled={pendingId !== null} onClick={() => setDeleteItem(item)}>
                                <Trash2 size={14} aria-hidden />{t("startup.delete", { name: item.name })}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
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
                {backup.source === "userRun" || backup.source === "userStartupFolder" ? (
                  <Button variant="chip" onClick={() => setRestoreBackup(backup)}>
                    <RotateCcw size={13} aria-hidden="true" />
                    {t("startup.backups.restore")}
                  </Button>
                ) : (
                  <span className="faint">{t("startup.backups.sharedReadOnly")}</span>
                )}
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
    </ToolPage>
  );
}
