import { AppWindow, Bell, Headphones, Mic, MicOff, Speaker, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ipc } from "../lib/ipc";
import { visibleSections } from "../lib/sections";
import { useStore } from "../lib/store";
import type { AudioEndpoint, AudioSession, AudioState } from "../lib/types";
import { AppIcon, Card, Pill, Sections } from "./ui";
import { Button } from "./ui/button";
import { Hint } from "./ui/tooltip";
import { Slider } from "./ui/slider";

/** Pointer handlers that tell the poll to stand down while a fader is under the hand. */
type Hold = Pick<
  React.ComponentProps<typeof Slider>,
  "onPointerDown" | "onPointerUp" | "onPointerCancel"
>;

/**
 * The mixer. Windows gives every application its own audio session, so this needs no
 * elevation and no helper — unlike the Mac version, which has to ask for a privileged
 * helper to see the same thing.
 */
export function SoundTab() {
  const { t, settings } = useStore();
  const order = visibleSections(settings, "sound");
  const [audio, setAudio] = useState<AudioState | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const dragging = useRef(false);

  useEffect(() => {
    let alive = true;
    // One read at a time. A read that took longer than a tick (the audio service busy, a device
    // being enumerated) used to be joined by one more every 250 ms, each queued behind the last.
    let reading = false;
    const load = async () => {
      // Nobody is looking at a hidden window's meters, and a hand on a fader owns the values.
      if (dragging.current || reading || document.visibilityState === "hidden") return;
      reading = true;
      try {
        const next = await ipc.audioState();
        if (!alive) return;
        if (next) {
          setAudio(next);
          setFailure(null);
        } else {
          setFailure(t("state.noData"));
        }
      } finally {
        reading = false;
      }
    };
    void load();
    // Four times a second rather than the snapshot's once: a level meter that updates once a
    // second looks broken even when it is accurate. Measured cost of one read is ~10ms on the
    // main thread, so this is about 4% of it while the tab is open and none at all otherwise.
    const timer = window.setInterval(load, 250);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [t]);

  const hold = {
    onPointerDown: () => {
      dragging.current = true;
    },
    onPointerUp: () => {
      dragging.current = false;
    },
    onPointerCancel: () => {
      dragging.current = false;
    },
  };

  if (!audio) {
    return (
      <div className="stack">
        <Card title={t("sound.title")}>
          <p className="empty">{failure ?? t("state.noData")}</p>
        </Card>
      </div>
    );
  }

  const byDefault = (a: AudioEndpoint, b: AudioEndpoint) => Number(b.isDefault) - Number(a.isDefault);
  const outputs = [...audio.outputEndpoints].sort(byDefault);
  const inputs = [...audio.inputEndpoints].sort(byDefault);
  const sessions = [...audio.render].sort((a, b) => Number(b.active) - Number(a.active));

  return (
    <div className="stack">
      <Sections
        order={order}
        parts={{
          output: (
            <Card title={t("sound.output")} right={<Pill>{outputs.length}</Pill>}>
              <div className="mix-list">
                {outputs.map((endpoint) => (
                  <EndpointRow key={endpoint.id} endpoint={endpoint} hold={hold} />
                ))}
                {outputs.length === 0 && <p className="empty">{t("state.noData")}</p>}
              </div>
            </Card>
          ),
          apps: (
            <Card title={t("sound.apps")} right={<Pill>{audio.render.length}</Pill>}>
              <div className="mix-list">
                {sessions.map((session) => (
                  <SessionRow key={`${session.id}-${session.pid}`} session={session} hold={hold} />
                ))}
                {audio.render.length === 0 && <p className="empty">{t("sound.noSessions")}</p>}
              </div>
              <p className="hint faint">{t("sound.persistHelp")}</p>
            </Card>
          ),
          input: (
            <Card title={t("sound.input")} right={<Pill>{inputs.length}</Pill>}>
              <div className="mix-list">
                {inputs.map((endpoint) => (
                  <EndpointRow input key={endpoint.id} endpoint={endpoint} hold={hold} />
                ))}
                {inputs.length === 0 && audio.capture.length === 0 && <p className="empty">{t("state.noData")}</p>}
              </div>
              {audio.capture.length > 0 && (
                <div className="mt-3">
                  <h4 className="section-title">{t("sound.micApps")}</h4>
                  <div className="mix-list">
                    {audio.capture.map((session) => (
                      <SessionRow key={`${session.id}-${session.pid}`} session={session} />
                    ))}
                  </div>
                </div>
              )}
              <p className="hint faint">{t("sound.micHelp")}</p>
            </Card>
          ),
        }}
      />
    </div>
  );
}

/**
 * The shown value follows the pointer, not the poll.
 *
 * The write is a round trip and the state that carries the real value only arrives a few times
 * a second, so a slider that waits for either lags behind the hand. The local echo is dropped
 * as soon as the poll agrees with it; if the write was refused the poll never agrees, and the
 * thumb stays where the user left it until something else changes it, which is the honest
 * reading of "we asked and Windows did not do it".
 */
function useOptimisticVolume(polled: number): { shown: number; setLocal: (n: number) => void; clear: () => void } {
  const [local, setLocal] = useState<number | null>(null);
  useEffect(() => {
    if (local !== null && Math.abs(polled - local) < 0.006) setLocal(null);
  }, [polled, local]);
  const clear = useCallback(() => setLocal(null), []);
  return { shown: local ?? polled, setLocal, clear };
}

/**
 * The same for the mute switch. It matters beyond the flicker: a fader dragged just after a
 * click on mute would otherwise write the polled state, which has not caught up, and undo it.
 */
function useOptimisticMute(polled: boolean): { shown: boolean; set: (muted: boolean) => void; clear: () => void } {
  const [local, setLocal] = useState<boolean | null>(null);
  useEffect(() => {
    if (local !== null && local === polled) setLocal(null);
  }, [polled, local]);
  const clear = useCallback(() => setLocal(null), []);
  return { shown: local ?? polled, set: setLocal, clear };
}

/** A message that goes away by itself: a refused write is worth a few seconds, not a fixture. */
function useTransientMessage(ms = 6000): [string | null, (message: string) => void] {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = useCallback(
    (next: string) => {
      window.clearTimeout(timer.current);
      setMessage(next);
      timer.current = window.setTimeout(() => setMessage(null), ms);
    },
    [ms],
  );
  return [message, show];
}

/** Why the last change to this row was refused, under the row it belongs to. */
function RowFailure({ message }: { message: string | null }) {
  const { t } = useStore();
  if (!message) return null;
  return (
    <span className="mix-error" role="alert">
      {t("sound.writeFailed")} <span className="faint">{message}</span>
    </span>
  );
}

/**
 * Coalesce a drag into one outstanding write.
 *
 * A fast drag fires a change per pointer sample; each Core Audio call takes about ten
 * milliseconds, so queueing them all would leave the mixer catching up for a second after the
 * hand stopped. Only the newest value is kept, and it goes out as a trailing write.
 */
function useWriteCoalescer(write: (next: number) => Promise<unknown>): (next: number) => void {
  const inFlight = useRef(false);
  const queued = useRef<number | null>(null);
  const latest = useRef(write);
  latest.current = write;

  const pump = () => {
    if (inFlight.current || queued.current === null) return;
    const next = queued.current;
    queued.current = null;
    inFlight.current = true;
    void latest.current(next).finally(() => {
      inFlight.current = false;
      pump();
    });
  };

  return (next: number) => {
    queued.current = next;
    pump();
  };
}

function Level({ peak, name }: { peak: number | null; name: string }) {
  const { t } = useStore();
  const percent = peak == null ? null : Math.round(peak * 100);
  return (
    <div className="mix-level">
      <span>{t("sound.level")}</span>
      {percent === null ? "—" : (
        <span role="meter" aria-label={name + " " + t("sound.level")} aria-valuenow={percent}
          aria-valuemin={0} aria-valuemax={100} aria-valuetext={percent + "%"}>
          <span style={{ width: percent + "%" }} />
        </span>
      )}
    </div>
  );
}

function Controls({ source, name, hold, write, input = false }: {
  source: AudioEndpoint | AudioSession;
  name: string;
  hold: Hold;
  write: (value: number, muted: boolean) => Promise<string | null>;
  input?: boolean;
}) {
  const { t } = useStore();
  const volume = useOptimisticVolume(source.volume);
  const mute = useOptimisticMute(source.muted);
  const [failure, showFailure] = useTransientMessage();
  const refused = (error: string | null) => {
    if (error === null) return;
    volume.clear();
    mute.clear();
    showFailure(error);
  };
  const send = useWriteCoalescer(async (next) => refused(await write(next, mute.shown)));
  const label = t(mute.shown ? "sound.unmuteAction" : "sound.muteAction") + " · " + name;
  const Icon = input ? (mute.shown ? MicOff : Mic) : (mute.shown ? VolumeX : Volume2);
  const percent = Math.round(volume.shown * 100);
  return (
    <>
      <Level peak={source.peak} name={name} />
      {source.controlsAvailable ? (
        <>
          <Slider
            label={name + " · " + t(input ? "sound.gain" : "sound.volume")}
            min={0} max={100} step={1} value={[percent]}
            onValueChange={([next]) => {
              volume.setLocal(next / 100);
              send(next / 100);
            }}
            {...hold}
          />
          <span className="mix-value num">{percent}%</span>
          <Hint label={label}>
            <Button variant="mute" on={mute.shown} aria-label={label} aria-pressed={mute.shown}
              onClick={() => {
                const next = !mute.shown;
                mute.set(next);
                void write(volume.shown, next).then(refused);
              }}>
              <Icon size={17} aria-hidden />
            </Button>
          </Hint>
        </>
      ) : <span className="mix-readonly hint faint">{t("sound.readOnly")}</span>}
      <RowFailure message={failure} />
    </>
  );
}

function EndpointRow({ endpoint, hold, input = false }: {
  endpoint: AudioEndpoint;
  hold: Hold;
  input?: boolean;
}) {
  const { t } = useStore();
  const name = endpoint.friendlyName;
  const Icon = input ? Mic : /headphones?|headset|耳机|耳麦/i.test(name) ? Headphones : Speaker;
  return (
    <div className="mix-row">
      <span className="mix-icon" aria-hidden><Icon size={18} /></span>
      <span className="mix-name">
        <span className="mix-label" title={name}>{name}</span>
        {endpoint.isDefault && <Pill tone="accent">{t("sound.default")}</Pill>}
      </span>
      <Controls source={endpoint} name={name} input={input} hold={hold}
        write={(value, muted) => ipc.audioSetEndpoint(endpoint.id, value, muted)} />
    </div>
  );
}

function SessionRow({ session, hold }: { session: AudioSession; hold?: Hold }) {
  const { t, snapshot } = useStore();
  const owner = snapshot?.apps.find((app) => app.pids.includes(session.pid));
  const name = owner?.name?.trim() || session.displayName?.trim() || t("label.pidName", { pid: session.pid });
  const capture = session.role === "capture" || !hold;
  return (
    <div className={capture ? "mix-row mix-capture-row" : "mix-row"}>
      <span className="mix-icon" aria-hidden>
        {session.displayName === "System Sounds" ? <Bell size={18} /> :
          <AppIcon name={name} seed={String(session.pid)} exePath={owner?.exePath || undefined}
            pid={session.pid} fallback={<AppWindow size={18} />} />}
      </span>
      <span className="mix-name">
        <span className="mix-label" title={name}>{name}</span>
        {!session.active && <Pill>{t("label.standby")}</Pill>}
      </span>
      {capture ? <span className="hint faint">{t("sound.session")}</span> :
        <Controls source={session} name={name} hold={hold}
          write={(value, muted) => ipc.audioSetVolume(session.role, session.id, session.pid, value, muted)} />}
    </div>
  );
}
