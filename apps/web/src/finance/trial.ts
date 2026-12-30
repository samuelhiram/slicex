// The "Copia temporal" (UX-21) as the UI sees it: whether one is active and
// its two endings, announced with "Deshacer". Shared by the "Simular" rail
// and by the notice over the canvas, so both say and do the same.
import * as React from "react";
import { useAnnounce } from "../ui/announcer";
import type { Branch, Futures } from "./futures";

export interface ActiveTrial {
  trial: Branch;
  /** The future it copies (the one that stays untouched). */
  origin: Branch;
}

/** The active temporary copy, or null. Re-renders only when it changes. */
export function useActiveTrial(futures: Futures | null | undefined): ActiveTrial | null {
  const subscribe = React.useCallback(
    (listener: () => void) => (futures ? futures.subscribe(listener) : () => {}),
    [futures],
  );
  const trial = React.useSyncExternalStore(subscribe, () => futures?.activeTrial() ?? null);
  if (!trial || !futures) return null;
  const origin = futures.list().find((branch) => branch.id === trial.trialOf);
  return origin ? { trial, origin } : null;
}

export interface TrialActions {
  /** The copy's changes become the plan. */
  keep: () => void;
  /** The plan stays exactly as it was. */
  discard: () => void;
}

export function useTrialActions(futures: Futures | null | undefined, active: ActiveTrial | null): TrialActions {
  const announce = useAnnounce();
  const name = active?.origin.name;
  return React.useMemo(() => {
    const finish = (undo: ReturnType<Futures["keepTrial"]>, message: string) => {
      if (futures && undo) announce({ message, undo: () => futures.restore(undo) });
    };
    return {
      keep: () => {
        if (futures && name !== undefined) finish(futures.keepTrial(), `Cambios guardados en ${name}.`);
      },
      discard: () => {
        if (futures && name !== undefined) {
          finish(futures.discardTrial(), `Cambios descartados: ${name} quedó como antes.`);
        }
      },
    };
  }, [futures, name, announce]);
}
