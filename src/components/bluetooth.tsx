import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ipc } from "../lib/ipc";
import { visibleSections } from "../lib/sections";
import { useStore } from "../lib/store";
import type { BluetoothBattery, BluetoothDevice } from "../lib/types";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import { Card, Meter, Pill, Sections } from "./ui";

/**
 * The Bluetooth tab: what is connected, and what can honestly be said about each battery.
 *
 * A percentage only exists for devices that expose the standard Battery Service. For the rest —
 * AirPods, most headsets, anything behind a 2.4 GHz receiver — the row says why instead of
 * printing a zero, because a zero is a claim about a battery nobody read.
 */
export function BluetoothTab() {
  const { settings, t } = useStore();
  const order = visibleSections(settings, "bluetooth");
  const [devices, setDevices] = useState<BluetoothDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(async (force: boolean) => {
    const seq = ++seqRef.current;
    if (force) setRefreshing(true);
    try {
      const next = await ipc.bluetoothDevices(force);
      if (seq !== seqRef.current) return;
      setDevices(next);
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(false);
    // Two minutes: a battery moves by a percent or two over hours, and every ask opens a radio
    // link, which costs the very battery being reported.
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load(false);
    }, 120_000);
    return () => {
      seqRef.current += 1;
      window.clearInterval(timer);
    };
  }, [load]);

  const rows = useMemo(() => [...devices].sort(byBattery), [devices]);
  const reading = rows.filter((d) => d.battery.state === "percent").length;

  return (
    <div className="stack">
      <Sections
        order={order}
        parts={{
          devices: (
            <Card
              title={t("section.bluetooth.devices")}
              right={
                <div className="flex items-center gap-2">
                  {rows.length > 0 && (
                    <span className="faint num">
                      {reading}/{rows.length}
                    </span>
                  )}
                  <Button
                    variant="chip"
                    className="border-input"
                    disabled={loading || refreshing}
                    onClick={() => void load(true)}
                  >
                    <RefreshCw size={13} aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
                    {t("bluetooth.refresh")}
                  </Button>
                </div>
              }
            >
              {loading || (refreshing && rows.length === 0) ? (
                <EmptyState kind="loading" title={t("bluetooth.reading")} />
              ) : rows.length === 0 ? (
                <EmptyState kind="empty" title={t("bluetooth.empty")} />
              ) : (
                <div className="rows">
                  {rows.map((device, index) => {
                    const pct = device.battery.state === "percent" ? device.battery.percent : null;
                    const low = pct !== null && pct < 20;
                    const critical = pct !== null && pct <= 10;
                    const meterColor = critical
                      ? "var(--m-danger)"
                      : low
                        ? "var(--m-warn)"
                        : "var(--m-bluetooth, var(--m-network))";
                    return (
                      <div className="row bt-row" key={device.id || `${device.kind}:${device.name}:${index}`}>
                        <span className="bt-kind">{device.kind === "le" ? "LE" : "BT"}</span>
                        <div className="row-main">
                          <span className="flex items-center gap-2 min-w-0">
                            <span className="row-name">{device.name || t("bluetooth.classic")}</span>
                            <Pill tone={device.connected ? "accent" : "faint"} className="shrink-0">
                              {device.connected ? t("bluetooth.connected") : t("bluetooth.paired")}
                            </Pill>
                          </span>
                          <span className="row-sub">
                            {device.kind === "le" ? t("bluetooth.le") : t("bluetooth.classic")}
                            {device.battery.state !== "percent" ? ` · ${batteryNote(device.battery, t)}` : ""}
                          </span>
                        </div>
                        <div className="row-meter">
                          {pct !== null && <Meter ratio={pct / 100} color={meterColor} />}
                        </div>
                        <span
                          className="row-value num"
                          style={low ? { color: critical ? "var(--badge-danger)" : "var(--badge-warn)" } : undefined}
                        >
                          {pct !== null ? `${pct}%` : "—"}
                        </span>
                        <span />
                      </div>
                    );
                  })}
                </div>
              )}
              <p className="hint faint">{t("bluetooth.help")}</p>
            </Card>
          ),
        }}
      />
    </div>
  );
}

/**
 * Devices with a reading first, lowest battery first — the one about to die is the one worth
 * seeing. Everything else follows by name, so the list does not reshuffle between reads.
 */
function byBattery(a: BluetoothDevice, b: BluetoothDevice): number {
  const pa = a.battery.state === "percent" ? a.battery.percent : null;
  const pb = b.battery.state === "percent" ? b.battery.percent : null;
  if (pa !== null && pb !== null) return pa - pb || a.name.localeCompare(b.name);
  if (pa !== null) return -1;
  if (pb !== null) return 1;
  return a.name.localeCompare(b.name);
}

/** Why there is no number, in the words the tab already has for it. */
function batteryNote(battery: BluetoothBattery, t: ReturnType<typeof useStore>["t"]): string {
  switch (battery.state) {
    case "percent":
      return `${battery.percent}%`;
    case "noService":
      return t("bluetooth.noService");
    case "unreadable":
      return t("bluetooth.unreadable");
    case "noAnswer":
      return t("bluetooth.noAnswer");
  }
}
