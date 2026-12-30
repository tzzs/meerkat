import { memo, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { duration } from "../lib/screenUsage";
import "../styles/usage-calendar.css";

type Props = {
  period: "month" | "year";
  start: string;
  today: string;
  days: [string, number][];
  zh: boolean;
  onDay: (iso: string) => void;
};

const hour = 3_600_000;

type Day = {
  day: number; iso: string; index: number; level: string | number; ms: number;
  reading: string; label: string; weekday: number; week: number;
};

function calendar({ period, start, today, days, zh }: Omit<Props, "onDay">) {
  // UTC arithmetic on calendar labels keeps spring and autumn clock changes
  // from creating gaps or duplicate days. No sample timestamps are converted.
  const date = new Date(start + "T00:00:00Z");
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const offset = (date.getUTCDay() + 6) % 7;
  const monthly = period === "month";
  const totals = new Map(days);
  const format = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", {
    month: "short", day: "numeric", weekday: "short", year: "numeric", timeZone: "UTC",
  });
  const cells: Day[] = [];
  let latest: Day | undefined;
  const months: { month: number; week: number }[] = [];
  while (date.getUTCFullYear() === year && (!monthly || date.getUTCMonth() === month)) {
    const iso = date.toISOString().slice(0, 10);
    const future = iso > today;
    const rawMs = totals.get(iso) ?? 0;
    const ms = future || !Number.isFinite(rawMs) || rawMs <= 0 ? 0 : rawMs;
    const level = future ? "future" : ms <= 0 ? 0 : Math.min(5, 1 + Math.floor(ms / (2 * hour)));
    const reading = future ? (zh ? "未来" : "Future") : ms > 0 ? duration(ms, zh) : (zh ? "无记录" : "No record");
    const index = cells.length;
    const slot = offset + index;
    const day = date.getUTCDate();
    if (!monthly && day === 1) {
      // Label a month at its first Monday. Never split a week when the
      // responsive layout wraps the year into halves or quarters.
      months.push({ month: date.getUTCMonth(), week: index ? Math.ceil(slot / 7) : 0 });
    }
    cells.push({
      day, iso, index, level, ms, reading, label: format.format(date) + " · " + reading,
      weekday: slot % 7, week: Math.floor(slot / 7),
    });
    if (ms > 0) latest = cells[index];
    date.setUTCDate(day + 1);
  }
  const quarters = months.filter(item => item.month % 3 === 0).map(({ month, week }) => {
    const end = months[month + 3]?.week ?? Math.ceil((offset + cells.length) / 7);
    return {
      week, width: end - week, labels: months.slice(month, month + 3),
      dates: cells.filter(d => d.week >= week && d.week < end),
    };
  });
  return { cells, quarters, latest };
}

export const UsageCalendar = memo(function UsageCalendar({ period, start, today, days, zh, onDay }: Props) {
  const { cells, quarters, latest } = useMemo(() => calendar({ period, start, today, days, zh }), [period, start, today, days, zh]);
  const [focused, setFocused] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const monthly = period === "month";
  const current = cells.find(d => d.iso === focused) ?? latest
    ?? cells.find(d => d.iso === today) ?? cells[0];
  const preview = cells.find(d => d.iso === hovered) ?? current;
  const weekdays = zh ? ["一", "二", "三", "四", "五", "六", "日"] : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const legend = zh ? ["无记录", "<2 小时", "2–4", "4–6", "6–8", "≥8 小时", "未来"]
    : ["No record", "<2h", "2–4h", "4–6h", "6–8h", "≥8h", "Future"];

  function move(event: KeyboardEvent, index: number) {
    const dx = monthly ? 1 : 7;
    const dy = monthly ? 7 : 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = index - dx; break;
      case "ArrowRight": next = index + dx; break;
      case "ArrowUp": next = index - dy; break;
      case "ArrowDown": next = index + dy; break;
      case "Home": next = 0; break;
      case "End": next = cells.length - 1; break;
      default: return;
    }
    event.preventDefault();
    root.current?.querySelector<HTMLButtonElement>('[data-day="' + next + '"]')?.focus();
  }

  function cell(d: Day, firstWeek: number) {
    return (
      <button key={d.iso} type="button" className="uc-cell" data-day={d.index} data-level={d.level}
        style={{ gridColumn: monthly ? d.weekday + 1 : d.week - firstWeek + 1, gridRow: monthly ? d.week + 2 : d.weekday + 2 }}
        aria-label={d.label} aria-current={d.iso === today ? "date" : undefined} aria-disabled={d.ms <= 0}
        tabIndex={d === current ? 0 : -1} onClick={() => { if (d.ms > 0) onDay(d.iso); }}
        onKeyDown={event => move(event, d.index)} onMouseEnter={() => setHovered(d.iso)}
        onFocus={() => { setHovered(undefined); setFocused(d.iso); }}>
        {monthly && <><b>{d.day}</b>{d.ms > 0 && <span>{d.reading}</span>}</>}
      </button>
    );
  }

  return (
    <div className="usage-calendar" role="group" ref={root}
      aria-label={zh ? "使用时长日历。按方向键查看，按回车打开有记录的日期。" : "Usage calendar. Use arrow keys to explore and Enter to open a recorded day."}>
      <div className="uc-heading">
        <h2>{zh ? "每日使用时长" : "Daily usage"}</h2>
        <strong>{preview.label}</strong>
      </div>
      {monthly ? (
        <div className="uc-month" onMouseLeave={() => setHovered(undefined)}>
          {weekdays.map(name => <span key={name} aria-hidden="true">{name}</span>)}
          {cells.map(d => cell(d, 0))}
        </div>
      ) : (
        <div className="uc-year" onMouseLeave={() => setHovered(undefined)}>
          {quarters.map(q => (
            <div key={q.week} className="uc-quarter" style={{ gridTemplateColumns: "repeat(" + q.width + ", minmax(0, 1fr))" }}>
              <div className="uc-axis" aria-hidden="true">
                {weekdays.map((name, i) => i % 2 ? null : <span key={name} style={{ gridRow: i + 2 }}>{name}</span>)}
              </div>
              {q.labels.map(({ month, week }) => (
                <span key={month} aria-hidden="true" style={{ gridColumn: (week - q.week + 1) + " / span 3", gridRow: 1 }}>
                  {zh ? month + 1 + "月" : monthNames[month]}
                </span>
              ))}
              {q.dates.map(d => cell(d, q.week))}
            </div>
          ))}
        </div>
      )}
      <div className="uc-footer">
        <span>{zh ? "选择有记录的日期查看详情" : "Select a recorded day for details"}</span>
        <div className="uc-legend">
          {legend.map((label, i) => (
            <span key={label}><i data-level={i === 6 ? "future" : i} aria-hidden="true" />{label}</span>
          ))}
        </div>
      </div>
    </div>
  );
});
