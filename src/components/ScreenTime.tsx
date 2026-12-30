import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow, ArrowLeft, ArrowRight, CalendarDays, ChevronLeft, ChevronRight,
  CircleDot, Clock3, FolderOpen, Globe, ListOrdered, LockKeyhole, Pause, Play, Search, ShieldCheck, Trash2,
} from "lucide-react";
import { screenTime, type ScreenPrefs, type ScreenReport, type ScreenRow } from "../lib/screenTime";
import { AppCloud, AppMark, exactUsage } from "./AppCloud";
import { cloudLimit } from "../lib/appCloudLayout";
import { useScreenAppIcons } from "../lib/cachedAppIcons";
import { UsageCalendar } from "./UsageCalendar";
import { appName, duration } from "../lib/screenUsage";
import { useStore } from "../lib/store";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Dialog, DialogActions, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ToggleChip, ToggleGroup } from "./ui/toggle-group";
import "../styles/screen-time.css";

const periods = ["day", "week", "month", "year"] as const;
type Period = (typeof periods)[number];
type Translate = (en: string, zh: string) => string;
const pageSize = 6;

function localDay(ms = Date.now()) {
  const d = new Date(ms);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

// The service groups by the local calendar at capture time. Work with those labels
// as calendar dates, never as elapsed 24-hour windows around a local timestamp.
const calendar = (iso: string) => new Date(iso + "T00:00:00Z");
const dayKey = (date: Date) => date.toISOString().slice(0, 10);
function shift(day: string, period: Period, count: number) {
  const d = calendar(day);
  if (period === "year") d.setUTCFullYear(d.getUTCFullYear() + count);
  else if (period === "month") d.setUTCMonth(d.getUTCMonth() + count);
  else d.setUTCDate(d.getUTCDate() + count * (period === "week" ? 7 : 1));
  return dayKey(d);
}

function firstDay(day: string, period: Period) {
  if (period === "year") return day.slice(0, 4) + "-01-01";
  if (period === "month") return day.slice(0, 7) + "-01";
  if (period === "week") return shift(day, "day", -((calendar(day).getUTCDay() + 6) % 7));
  return day;
}

function formatDate(iso: string, zh: boolean, options: Intl.DateTimeFormatOptions) {
  return calendar(iso).toLocaleDateString(zh ? "zh-CN" : "en-US", { ...options, timeZone: "UTC" });
}

function periodLabel(start: string, period: Period, zh: boolean) {
  if (period === "year") return formatDate(start, zh, { year: "numeric" });
  if (period === "month") return formatDate(start, zh, { year: "numeric", month: "long" });
  const full = { month: "short", day: "numeric", year: "numeric" } as const;
  if (period === "day") return formatDate(start, zh, full);
  const last = shift(start, "day", 6);
  return formatDate(start, zh, { ...full, year: start.slice(0, 4) === last.slice(0, 4) ? undefined : "numeric" })
    + " – " + formatDate(last, zh, full);
}

function ranked(totals: Map<string, number>) {
  return [...totals.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

function summarize(rows: ScreenRow[], start: string, period: Period) {
  const apps = new Map<string, number>();
  const labels = new Map<string, string>();
  const sites = new Map<string, number>();
  const days = new Map<string, number>();
  const count = period === "month" ? calendar(shift(shift(start, "month", 1), "day", -1)).getUTCDate()
    : period === "week" ? 7 : period === "year" ? 12 : 24;
  const values = Array<number>(count).fill(0);
  let total = 0;
  let siteTotal = 0;
  for (const { date, hour, app, displayName, site, ms } of rows) {
    if (!Number.isFinite(ms) || ms <= 0) continue;
    // A domain is an attribute of a browser sample, never extra time.
    total += ms;
    if (displayName || !labels.has(app)) labels.set(app, appName(app, displayName));
    apps.set(app, (apps.get(app) ?? 0) + ms);
    if (site) {
      sites.set(site, (sites.get(site) ?? 0) + ms);
      siteTotal += ms;
    }
    days.set(date, (days.get(date) ?? 0) + ms);
    const i = period === "year" ? Number(date.slice(5, 7)) - 1
      : period === "week" ? (calendar(date).getUTCDay() + 6) % 7
      : period === "month" ? Number(date.slice(-2)) - 1 : hour;
    values[i] += ms;
  }
  const counts = new Map<string, number>();
  for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const [app, label] of labels) {
    if (counts.get(label)! > 1) labels.set(app, label + " (" + app + ")");
  }
  return { total, siteTotal, labels, apps: ranked(apps), sites: ranked(sites), days: ranked(days), values };
}

type Summary = ReturnType<typeof summarize>;
type ChartProps = { period: Period; start: string; summary: Summary; t: Translate; zh: boolean };

function UsageChart({ period, start, summary, t, zh }: ChartProps) {
  const { total, days, values } = summary;
  const [selected, setSelected] = useState<number>();
  const [hover, setHover] = useState<number>();
  const high = Math.max(...values);
  const peak = values.indexOf(high);
  const current = hover ?? selected ?? peak;
  const labels = useMemo(() => values.map((_, i) => {
    if (period === "day") return String(i).padStart(2, "0") + ":00";
    if (period === "year") return formatDate(shift(start, "month", i), zh, { month: "short" });
    if (period === "week") return formatDate(shift(start, "day", i), zh, { weekday: "short" });
    return String(i + 1);
  }), [values, period, start, zh]);
  const bucket = (i: number) => period === "month" || period === "week"
    ? formatDate(shift(start, "day", i), zh, { month: "short", day: "numeric", weekday: "short" })
    : labels[i];
  const reading = (i: number) => values[i] ? duration(values[i], zh) : t("No record", "无记录");
  const showTick = (i: number) => period === "day" ? i % 4 === 0 : period === "month" ? i % 5 === 0 : true;
  return (
    <div className={"st-hero st-hero-" + period}>
      <div className="st-figure">
        <span>{t("Active screen time", "前台使用时长")}</span>
        <strong>{total ? duration(total, zh) : "—"}</strong>
        {days.length > 0 && period !== "day" && (
          <span>{t("Per recorded day", "有记录日均")} · {duration(total / days.length, zh)}</span>
        )}
        <span>{period === "day"
          ? t("Idle after 60 seconds", "空闲 60 秒后停止计时")
          : t(`${days.length} ${days.length === 1 ? "day" : "days"} with records`, `${days.length} 天有记录`)}</span>
      </div>
      {total === 0 ? (
        <div className="st-empty">
          <span className="st-empty-icon" aria-hidden="true"><Clock3 size={20} strokeWidth={1.75} /></span>
          <p>{t("No activity recorded for this period.", "此时段没有使用记录。")}</p>
        </div>
      ) : (
        <div className="st-chart" role="group" aria-label={t("Activity chart. Use arrow keys to explore.", "使用时长图。使用方向键查看各时段。")}>
          <div className="st-chart-caption">
            <span>{current === peak ? t("Peak", "峰值") : t("Selected", "选中")} · {bucket(current)} <b>{reading(current)}</b></span>
            <span aria-hidden="true">{duration(high, zh)}</span>
          </div>
          <div className={"st-bars st-bars-" + period} onMouseLeave={() => setHover(undefined)}>
            {values.map((ms, i) => (
              <button key={i} type="button" tabIndex={(selected ?? peak) === i ? 0 : -1}
                aria-label={bucket(i) + " · " + reading(i)}
                aria-pressed={(selected ?? peak) === i}
                className={current === i ? "is-current" : ""}
                onMouseEnter={() => setHover(i)}
                onClick={() => setSelected(i)}
                onFocus={() => { setHover(undefined); setSelected(i); }}
                onKeyDown={(event) => {
                  const next = event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1
                    : event.key === "Home" ? 0 : event.key === "End" ? values.length - 1 : null;
                  if (next === null) return;
                  event.preventDefault();
                  const index = Math.max(0, Math.min(values.length - 1, next));
                  (event.currentTarget.parentElement?.children[index] as HTMLButtonElement).focus();
                }}>
                <span className="st-column" aria-hidden="true">
                  {ms > 0 && <i style={{ height: (100 * ms / high) + "%" }} />}
                </span>
                <span className="st-tick" aria-hidden="true">{showTick(i) ? labels[i] : ""}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function YearReview({ summary, t, zh, start }: ChartProps) {
  const [day, ms] = summary.days[0];
  const [app, appMs] = summary.apps[0];
  const site = summary.sites[0];
  return (
    <section className="st-review" aria-label={t("Year in review", "年度总结")}>
      <h2><CalendarDays aria-hidden="true" size={16} />{start.slice(0, 4)} {t("in review", "年度总结")}</h2>
      <dl>
        <div>
          <dt>{t("Most active day", "使用最久的一天")}</dt>
          <dd>{formatDate(day, zh, { month: "long", day: "numeric" })} · {duration(ms, zh)}</dd>
        </div>
        <div>
          <dt>{t("Top app", "最常用应用")}</dt>
          <dd><bdi title={app}>{summary.labels.get(app)}</bdi> · {duration(appMs, zh)}</dd>
        </div>
        <div>
          <dt>{t("Top website", "最常用网站")}</dt>
          <dd>{site ? <><bdi>{site[0]}</bdi> · {duration(site[1], zh)}</> : t("No records", "无记录")}</dd>
        </div>
      </dl>
    </section>
  );
}

function Ranking({ rows, labels, sites, total, t, zh, empty }: {
  rows: [string, number][]; labels?: Map<string, string>; sites?: boolean; total: number; t: Translate; zh: boolean; empty: string;
}) {
  const [cloud, setCloud] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const match = query.trim().toLowerCase();
  const filtered = useMemo(() => match ? rows.filter(([name]) =>
    name.toLowerCase().includes(match) || labels?.get(name)?.toLowerCase().includes(match)) : rows, [rows, labels, match]);
  const from = offset >= filtered.length ? 0 : offset;
  const visible = useMemo(() => cloud ? rows.slice(0, cloudLimit) : filtered.slice(from, from + pageSize),
    [cloud, rows, filtered, from]);
  const keys = useMemo(() => sites ? [] : visible.map(([app]) => app), [sites, visible]);
  const icons = useScreenAppIcons(keys);
  const showAll = () => {
    setCloud(false);
    setQuery("");
    setOffset(0);
    requestAnimationFrame(() => search.current?.focus());
  };
  const Icon = sites ? Globe : AppWindow;
  const label = sites ? t("Websites", "网站") : t("Apps", "应用");
  const find = sites ? t("Search domains", "搜索域名") : t("Search apps", "搜索应用");
  return (
    <Card className={sites ? "st-rank st-domains" : "st-rank st-apps"} aria-label={label}>
      <header>
        <h2><Icon aria-hidden="true" size={17} />{label} <span>{rows.length}</span></h2>
        {!sites && (
          <div className="st-app-views" role="group" aria-label={t("App view", "应用视图")}>
            <button type="button" aria-pressed={!cloud} onClick={() => setCloud(false)}>
              <ListOrdered aria-hidden="true" size={14} />{t("Ranking", "排行")}
            </button>
            <button type="button" aria-pressed={cloud} onClick={() => setCloud(true)}>
              <CircleDot aria-hidden="true" size={14} />{t("App cloud", "应用云")}
            </button>
          </div>
        )}
        {!cloud && (
          <label>
            <Search size={14} aria-hidden="true" />
            <input ref={search} type="search" aria-label={find} placeholder={find} value={query}
              onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
          </label>
        )}
      </header>
      {!visible.length ? (
        <div className="st-empty">
          <span className="st-empty-icon" aria-hidden="true">
            {rows.length ? <Search size={20} strokeWidth={1.75} /> : <Icon size={20} strokeWidth={1.75} />}
          </span>
          <p>{rows.length ? t("No matches", "没有匹配项") : empty}</p>
        </div>
      ) : cloud && labels ? (
        <AppCloud rows={visible} labels={labels} icons={icons} count={rows.length} zh={zh} showAll={showAll} />
      ) : (
        <ol start={from + 1}>
          {visible.map(([name, ms]) => {
            const share = 100 * ms / total;
            return (
              <li key={name}>
                {!sites && <AppMark app={name} name={labels?.get(name) ?? name} icon={icons.get(name)} />}
                <bdi title={sites ? undefined : name}>{labels?.get(name) ?? name}</bdi>
                <strong>{sites ? duration(ms, zh) : exactUsage(ms, zh)}</strong>
                <span className="st-meter" aria-hidden="true"><i style={{ width: share + "%" }} /></span>
                <span className="st-share">{share < 1 ? "<1" : Math.round(share)}%</span>
              </li>
            );
          })}
        </ol>
      )}
      {!cloud && filtered.length > pageSize && (
        <footer>
          <span>{from + 1}–{Math.min(from + pageSize, filtered.length)} / {filtered.length}</span>
          <Button variant="tool" disabled={!from} aria-label={t("Previous page", "上一页") + " · " + label}
            onClick={() => setOffset(from - pageSize)}><ArrowLeft size={15} aria-hidden="true" /></Button>
          <Button variant="tool" disabled={from + pageSize >= filtered.length} aria-label={t("Next page", "下一页") + " · " + label}
            onClick={() => setOffset(from + pageSize)}><ArrowRight size={15} aria-hidden="true" /></Button>
        </footer>
      )}
    </Card>
  );
}

type Decision = "clear" | "clearSites" | "disable" | "sites" | number;

export function ScreenTime() {
  const zh = useStore().lang === "zh-Hans";
  const t: Translate = (en, cn) => zh ? cn : en;
  const [today, setToday] = useState(() => localDay());
  const [period, setPeriod] = useState<Period>("day");
  const [anchor, setAnchor] = useState<string | null>(null);
  const [origin, setOrigin] = useState<"month" | "year" | null>(null);
  const focusDay = useRef<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [response, setResponse] = useState<{ key: string; data: ScreenReport }>();
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const [fallback, setFallback] = useState<ScreenPrefs>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [privacy, setPrivacy] = useState(false);
  const writing = useRef<"saving" | "readback" | null>(null);
  const generation = useRef(0);
  const start = firstDay(anchor ?? today, period);
  const end = shift(start, period, 1);
  const current = firstDay(today, period);
  const key = start + "/" + end;
  const data = response?.data;
  const matching = response?.key === key;
  const prefs = data?.prefs ?? fallback;
  const openDay = useCallback((iso: string) => {
    if (period !== "year" && period !== "month") return;
    setOrigin(period);
    setAnchor(iso);
    setPeriod("day");
    requestAnimationFrame(() => back.current?.focus());
  }, [period]);

  useEffect(() => {
    if (!matching || !focusDay.current || (period !== "month" && period !== "year")) return;
    const index = Math.round((calendar(focusDay.current).getTime() - calendar(start).getTime()) / 86400000);
    document.querySelector<HTMLButtonElement>('.usage-calendar [data-day="' + index + '"]')?.focus();
    focusDay.current = null;
  }, [matching, period, start]);
  const summary = useMemo(() => summarize(matching && data ? data.rows : [], start, period), [data, matching, start, period]);

  useEffect(() => {
    const version = ++generation.current;
    let pending = false;
    async function read() {
      if (writing.current === "saving" || pending) return;
      pending = true;
      setToday(localDay());
      try {
        const report = await screenTime.report(start, end);
        if (version === generation.current) {
          setResponse({ key, data: report });
          setFallback(undefined);
          setFailed(false);
        }
      } catch {
        if (version !== generation.current) return;
        // A large report can exceed the row cap while recording still works.
        // Keep the privacy controls independent of the analytics query.
        setResponse(undefined);
        setFallback(undefined);
        const latest = await screenTime.status().catch(() => undefined);
        if (version === generation.current) {
          setFallback(latest);
          setFailed(true);
        }
      } finally {
        pending = false;
        if (version === generation.current && writing.current === "readback") {
          writing.current = null;
          setBusy(false);
        }
      }
    }
    void read();
    const visibleRead = () => { if (!document.hidden) void read(); };
    const timer = window.setInterval(visibleRead, 15000);
    document.addEventListener("visibilitychange", visibleRead);
    return () => {
      ++generation.current;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibleRead);
    };
  }, [start, end, key, refresh]);

  // Invalidate pending reads before clearing. An older response must never put
  // a deleted domain back on screen. Confirm writes using the service's reply.
  async function change(action: () => Promise<void>, forget = false) {
    if (writing.current) return;
    writing.current = "saving";
    ++generation.current;
    setBusy(true);
    setMessage(null);
    setDecision(null);
    if (forget) setResponse(undefined);
    try {
      await action();
      if (forget) setMessage(t("Records cleared.", "记录已清除。"));
    } catch {
      setMessage(t("Could not confirm the change. Check the settings and try again.", "无法确认更改，请核对设置后重试。"));
    } finally {
      // configure sends the whole preference set. Do not let a follow-up
      // edit spread the values from before this write, even on failure.
      writing.current = "readback";
      setRefresh(n => n + 1);
    }
  }
  const configure = (update: Partial<ScreenPrefs>) => {
    if (prefs) void change(() => screenTime.configure({ ...prefs, ...update }));
  };
  const openExtension = async () => {
    try {
      await screenTime.openExtension();
    } catch {
      setMessage(t("The extension folder is unavailable in this build.", "此版本找不到扩展文件夹。"));
    }
  };
  const revealPrivacy = () => {
    setPrivacy(true);
    requestAnimationFrame(() => document.getElementById("st-privacy")?.focus());
  };
  const periodNames = zh ? ["日", "周", "月", "年"] : ["Day", "Week", "Month", "Year"];
  const resetLabel = (zh ? ["今天", "本周", "本月", "今年"] : ["Today", "This week", "This month", "This year"])[periods.indexOf(period)];
  const title = t("Screen Time", "屏幕时间");
  const days = (n: number) => zh ? n + " 天" : n + " days";
  const disabled = !prefs?.enabled;
  const status = data?.error ? t("Check recording", "记录异常")
    : disabled ? t("Off", "未开启") : prefs?.paused ? t("Paused", "已暂停") : !data ? t("Status unknown", "记录状态未知") : t("Recording", "正在记录");
  const connection = !prefs?.sites || disabled ? t("Websites off", "网站统计已关闭")
    : prefs.paused ? t("Websites paused", "网站统计已暂停")
    : !data ? t("Connection unknown", "连接状态未知")
    : !data.registered ? t("Browser host unavailable", "浏览器连接组件不可用")
    : data.connected ? t("Extension connected", "扩展已连接") : t("Extension disconnected", "扩展未连接");
  const explanation = t(
    "Stores foreground app filenames and available display names on this PC. Stops after 60 seconds idle, on lock or during sleep. Use one profile per browser with the Chrome or Edge extension. Other recognized browsers are excluded. No browsing history, window titles, keystrokes or page content.",
    "仅在本机保存前台应用的文件名和可用的显示名称。空闲 60 秒、锁屏或睡眠时停止。Chrome 和 Edge 需启用扩展，每款浏览器仅支持一个用户配置。已识别的其他浏览器不计时。不会读取浏览历史、窗口标题、按键或网页内容。",
  );
  const siteAdvice = t(
    "Records only the active domain in a focused, non-private Chrome or Edge window. Website time is already included in browser time. No full URLs are stored.",
    "只记录 Chrome 或 Edge 普通前台窗口当前标签页的域名。网站时长已计入浏览器用量，不保存完整网址。",
  );
  const confirm = typeof decision === "number" ? {
    title: t("Shorten retention?", "缩短保留期？"),
    body: t(`Records older than ${days(decision)} will be deleted permanently.`, `将永久删除 ${days(decision)}前的记录。`),
    run: () => configure({ retentionDays: decision }),
  } : decision === "sites" ? {
    title: t("Enable website tracking?", "开启网站统计？"),
    body: siteAdvice + " " + t(
      "Registers a local browser connector for this Windows account. Install and enable the extension in one profile per browser.",
      "将在当前 Windows 账户注册本机浏览器连接组件。还需手动安装并启用扩展，每款浏览器仅选择一个用户配置。",
    ),
    run: () => { setPrivacy(true); configure({ sites: true }); },
  } : decision === "disable" ? {
    title: t("Turn off Screen Time?", "关闭屏幕时间？"),
    body: t("Stops recording apps and websites. Existing data follows the retention setting.", "停止记录应用和网站。已有数据按照保留期处理。"),
    run: () => configure({ enabled: false, paused: false, sites: false }),
  } : {
    title: decision === "clearSites" ? t("Clear all website records?", "清除全部网站记录？") : t("Clear all Screen Time records?", "清除全部屏幕时间记录？"),
    body: decision === "clearSites"
      ? t("Removes domains from all dates. Browser app totals and recording settings stay unchanged.", "将永久清除所有日期的域名记录。浏览器应用时长和记录设置保持不变。")
      : t("Deletes app and website records across all dates permanently. Recording settings stay unchanged.", "将永久清除所有日期的应用与网站记录，记录设置保持不变。"),
    run: () => void change(() => screenTime.clear(decision === "clearSites"), true),
  };

  return (
    <div className="stack screen-time">
      <header className="st-heading">
        <h1>{title}</h1>
        {prefs && (
          <>
            <span className="st-status" data-live={prefs.enabled && !prefs.paused && !!data && !data.error}>
              <i aria-hidden="true" />{status}
            </span>
            <div className="st-actions">
              {!disabled && (
                <Button variant="chip" disabled={busy} onClick={() => configure({ paused: !prefs.paused })}>
                  {prefs.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
                  {prefs.paused ? t("Resume", "继续记录") : t("Pause", "暂停记录")}
                </Button>
              )}
              <Button variant="chip" aria-expanded={privacy} aria-controls="st-privacy" onClick={() => setPrivacy(!privacy)}>
                <ShieldCheck size={15} aria-hidden="true" />{t("Data & privacy", "数据与隐私")}
              </Button>
            </div>
          </>
        )}
      </header>
      {message && <div role="status">{message}</div>}
      {failed && (
        <Card>
          <p role="alert">{prefs
            ? t("This report is unavailable. Retry or switch to today.", "暂时无法读取此时段的统计，请重试或切换至今天。")
            : t("Screen Time is unavailable. Recording status is unknown.", "暂时无法读取屏幕时间，记录状态未知。")}</p>
          <div className="st-actions">
            <Button variant="chip" disabled={busy} onClick={() => setRefresh(n => n + 1)}>{t("Retry", "重试")}</Button>
            <Button variant="chip" disabled={busy} onClick={() => {
              setOrigin(null);
              setPeriod("day");
              setAnchor(null);
              setRefresh(n => n + 1);
            }}>{t("Today", "今天")}</Button>
            {!prefs && <Button variant="chip" disabled={busy} onClick={() => setDecision("clear")}>{t("Clear all records", "清除全部记录")}</Button>}
          </div>
        </Card>
      )}
      {!prefs && !failed && <span role="status">{t("Loading…", "正在读取…")}</span>}
      {prefs && (
        <>
          {data?.error && <p role="alert">{t("Some activity could not be recorded. Totals may be incomplete.", "部分活动未能记录，统计可能不完整。")}</p>}
          {disabled && (
            <Card className="st-intro">
              <span className="st-logo"><Clock3 size={31} strokeWidth={1.7} aria-hidden="true" /></span>
              <div>
                <h2>{t("See where your time goes", "了解时间花在哪儿")}</h2>
                <p>{explanation}</p>
                <p><LockKeyhole size={14} aria-hidden="true" /> {t("Local only", "仅保存在本机")} · {t("Kept for ", "保留 ")}{days(prefs.retentionDays)} · {t("Websites off", "网站统计已关闭")}</p>
                <Button variant="primary" disabled={busy} onClick={() => configure({ enabled: true, paused: false, sites: false })}>
                  {t("Start recording apps", "开启应用统计")}
                </Button>
              </div>
            </Card>
          )}
          <Card hidden={!privacy} id="st-privacy" className="st-privacy" tabIndex={-1} aria-label={t("Recording scope & retention", "统计范围与保留期")}>
            <h2>{t("Recording scope & retention", "统计范围与保留期")}</h2>
            {!disabled && <p>{explanation}</p>}
            <div className="st-setting">
              <span>{t("Keep records on this PC for", "本机记录保留期")}</span>
              <Select value={String(prefs.retentionDays)} disabled={busy} onValueChange={value => {
                const next = Number(value);
                if (next < prefs.retentionDays) setDecision(next);
                else if (next > prefs.retentionDays) configure({ retentionDays: next });
              }}>
                <SelectTrigger aria-label={t("Retention", "保留期")}><SelectValue /></SelectTrigger>
                <SelectContent>{[7, 30, 90, 365, 730].map(n => <SelectItem key={n} value={String(n)}>{days(n)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {!disabled && (
              <>
                <div className="st-setting">
                  <span>{connection}</span>
                  <Button variant="chip" disabled={busy} onClick={() => prefs.sites ? configure({ sites: false }) : setDecision("sites")}>
                    {prefs.sites ? t("Turn off websites", "关闭网站统计") : t("Enable websites", "开启网站统计")}
                  </Button>
                </div>
                <p>{siteAdvice}</p>
                {prefs.sites && (
                  <div className="st-extension">
                    <p>{t("In chrome://extensions or edge://extensions, turn on Developer mode and choose Load unpacked. Select this extension folder, then enable recording in the extension. Leave private access off.",
                      "在 chrome://extensions 或 edge://extensions 打开开发者模式，选择「加载解压缩的扩展」，选中下方的扩展文件夹，并在扩展中启用统计。请保持无痕访问关闭。")}</p>
                    <Button variant="chip" onClick={openExtension}><FolderOpen aria-hidden="true" size={15} />{t("Open extension folder", "打开扩展文件夹")}</Button>
                  </div>
                )}
              </>
            )}
            <div className="st-actions">
              <Button variant="chip" disabled={busy} onClick={() => setDecision("clearSites")}>{t("Clear website records", "清除网站记录")}</Button>
              <Button variant="chip" className="st-delete" disabled={busy} onClick={() => setDecision("clear")}>
                <Trash2 size={14} aria-hidden="true" />{t("Clear all records", "清除全部记录")}
              </Button>
              {!disabled && <Button variant="chip" disabled={busy} onClick={() => setDecision("disable")}>{t("Turn off Screen Time", "关闭屏幕时间")}</Button>}
            </div>
          </Card>
          {data && (!disabled || data.startedAt != null || summary.total > 0) && (
            <>
              <Card className="st-main" aria-busy={!matching}>
                <div className="st-navigation">
                  {origin && anchor && (
                    <Button ref={back} variant="chip" className="st-back" onClick={() => {
                      focusDay.current = anchor;
                      setPeriod(origin);
                      setOrigin(null);
                    }}>
                      <ArrowLeft size={14} aria-hidden="true" />
                      {origin === "year" ? t("Back to year", "返回年历") : t("Back to month", "返回月历")}
                    </Button>
                  )}
                  <ToggleGroup type="single" value={period} aria-label={t("Time range", "时间范围")}
                    onValueChange={value => { if (value) { setOrigin(null); setPeriod(value as Period); } }}>
                    {periods.map((p, i) => <ToggleChip key={p} value={p}>{periodNames[i]}</ToggleChip>)}
                  </ToggleGroup>
                  <div className="st-date">
                    <Button variant="tool" aria-label={t("Previous period", "上一时段")} disabled={busy || start <= shift(today, "day", 1 - prefs.retentionDays)}
                      onClick={() => { setOrigin(null); setAnchor(shift(start, period, -1)); }}><ChevronLeft size={17} aria-hidden="true" /></Button>
                    <span aria-live="polite">{periodLabel(start, period, zh)}</span>
                    <Button variant="tool" aria-label={t("Next period", "下一时段")} disabled={busy || start >= current}
                      onClick={() => { setOrigin(null); setAnchor(end >= current ? null : end); }}><ChevronRight size={17} aria-hidden="true" /></Button>
                    <Button variant="chip" disabled={busy || start === current} onClick={() => { setOrigin(null); setAnchor(null); }}>{resetLabel}</Button>
                  </div>
                </div>
                <UsageChart key={key} {...{ period, start, summary, t, zh }} />
                {matching && (period === "month" || period === "year") && (
                  <UsageCalendar key={"calendar-" + key} {...{ period, start, today, zh }} days={summary.days} onDay={openDay} />
                )}
                {period === "year" && summary.total > 0 && <YearReview {...{ period, start, summary, t, zh }} />}
                <footer className="st-coverage">
                  <span><LockKeyhole size={13} aria-hidden="true" />{t("Local only", "仅本机")} · {t("Kept for ", "保留 ")}{days(prefs.retentionDays)}</span>
                  {data.startedAt != null && <span>{t("Started", "开始记录于")} {localDay(data.startedAt)}</span>}
                  <button type="button" onClick={revealPrivacy} aria-controls="st-privacy">
                    <Globe size={13} aria-hidden="true" />{connection}
                  </button>
                </footer>
              </Card>
              <div className="st-lists">
                <Ranking rows={summary.apps} labels={summary.labels} total={summary.total} t={t} zh={zh} empty={t("No app activity recorded.", "没有应用使用记录。")} />
                <Ranking sites rows={summary.sites} total={summary.total} t={t} zh={zh}
                  empty={t("No domains recorded.", "没有网站使用记录。") + " " + connection} />
              </div>
              <p className="st-footnote">
                {t("Shares use total screen time. Website time", "百分比以总使用时长为基准。网站时长")}
                {summary.siteTotal > 0 && (zh ? "（" + duration(summary.siteTotal, zh) + "）" : " (" + duration(summary.siteTotal, zh) + ")")}
                {t(" is included in browser totals. Unverified browser activity is excluded.", "已包含在浏览器内，未获扩展确认的浏览器时段不计入统计。")}
              </p>
            </>
          )}
        </>
      )}
      <Dialog open={decision !== null} onOpenChange={open => { if (!open) setDecision(null); }}>
        <DialogContent label={confirm.title} className="st-confirm">
          <DialogHeader>
            <DialogTitle>{confirm.title}</DialogTitle>
            <DialogDescription>{confirm.body}</DialogDescription>
          </DialogHeader>
          <DialogActions>
            <DialogClose><Button variant="chip">{t("Cancel", "取消")}</Button></DialogClose>
            <Button variant={decision === "sites" ? "primary" : "danger"} disabled={busy || (!prefs && decision !== "clear")} onClick={confirm.run}>
              {decision === "sites" ? t("Enable", "允许开启") : decision === "disable" ? t("Turn off", "确认关闭") : t("Delete", "确认删除")}
            </Button>
          </DialogActions>
        </DialogContent>
      </Dialog>
    </div>
  );
}
