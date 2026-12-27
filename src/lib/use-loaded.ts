import { useCallback, useEffect, useState } from "react";
import type { IpcOutcome } from "./ipc";

/**
 * What a read has to say about itself: still being asked, answered, refused, or not talking to
 * a backend at all.
 *
 * The distinction the old hook could not make was between "not yet" and "there is nothing":
 * both arrived as the same empty value, so a page showed "no data" for a backend that had not
 * answered yet, and "no data" for one that had refused. The first is a moment, the second is
 * a fact about the machine, and the third is a problem worth reporting.
 */
export type Loaded<T> =
  | { status: "loading"; value: null; error: null }
  | { status: "ready"; value: T | null; error: null }
  | { status: "failed"; value: null; error: string }
  | { status: "disconnected"; value: null; error: null };

/**
 * The same answer, in the shape a page reads. The hook below and the pages that read on their
 * own schedule — a list that refreshes when something happens rather than on a timer — both
 * need it, and they must agree on what a refusal looks like.
 */
export function toLoaded<T>(answer: IpcOutcome<T>): Loaded<T> {
  if (answer.status === "value") return { status: "ready", value: answer.value, error: null };
  if (answer.status === "error") return { status: "failed", value: null, error: answer.error };
  return { status: "disconnected", value: null, error: null };
}

/**
 * Runs `run` now and again every `everyMs`, for as long as the page is on screen: the views
 * that read stored history move once a minute, so polling any faster would only repeat the
 * same answer.
 *
 * `alive` turns false once the effect is torn down, so a slow answer cannot write into a page
 * that has gone. A hidden window is not asked either: nobody is looking at it.
 */
function usePoll(run: (alive: () => boolean) => void, deps: unknown[], everyMs: number): void {
  useEffect(() => {
    let alive = true;
    const isAlive = () => alive;
    const tick = () => {
      if (document.visibilityState !== "hidden") run(isAlive);
    };
    run(isAlive);
    if (everyMs <= 0) {
      return () => {
        alive = false;
      };
    }
    const timer = window.setInterval(tick, everyMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
    // The loader is a new closure every render; what it reads is what the caller lists in deps.
  }, [...deps, everyMs]);
}

/**
 * A value read from the backend when `deps` change and again every `everyMs`, for the views that
 * show stored history rather than the live sample: history moves once a minute, so polling it
 * any faster would only repeat the same answer.
 *
 * The value is the answer and nothing else: a read that fails leaves the last good value on
 * screen, and a caller that needs to tell a failure from an absence should use `useOutcome`.
 */
export function useLoaded<T>(load: () => Promise<T>, initial: T, deps: unknown[], everyMs = 60_000): T {
  const [value, setValue] = useState<T>(initial);
  usePoll((alive) => {
    void load().then((next) => {
      if (alive()) setValue(next);
    });
  }, deps, everyMs);
  return value;
}

/**
 * A read that keeps its four answers apart, for the pages that have to tell "not yet" from
 * "nothing there" from "it failed" from "there is no backend".
 *
 * `refresh` asks again without waiting for the next poll, which is what a page needs after it
 * changed something the backend is holding, and what a retry button needs.
 */
export function useOutcome<T>(
  load: () => Promise<IpcOutcome<T>>,
  deps: unknown[],
  everyMs = 60_000,
): { state: Loaded<T>; refresh: () => void } {
  const [state, setState] = useState<Loaded<T>>({ status: "loading", value: null, error: null });
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce((count) => count + 1), []);
  // What is on screen stops answering the question the moment the thing being read changes: the
  // old rows belong to another app and the old chart to another period. The read below starts
  // in the same commit, so the page never shows one subject's figures under another's name.
  useEffect(() => {
    setState((current) =>
      current.status === "loading" ? current : { status: "loading", value: null, error: null },
    );
  }, [...deps, nonce]);
  usePoll((alive) => {
    void load().then(
      (answer) => {
        if (alive()) setState(toLoaded(answer));
      },
      (error: unknown) => {
        if (!alive()) return;
        // A loader that throws is a loader that never reached the backend, which is a failure
        // the page has to be told about rather than one it is left to guess at.
        setState({
          status: "failed",
          value: null,
          error: typeof error === "string" ? error : String(error),
        });
      },
    );
  }, [...deps, nonce], everyMs);
  return { state, refresh };
}
