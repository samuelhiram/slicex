// While a "Copia temporal" is active: an orange frame around the timeline
// and, below, the notice that says so with its two ways out. Its own
// component, so starting or ending one never re-renders the shell.
import * as React from "react";
import { Notice } from "../../ui/notice";
import type { Futures } from "../futures";
import { useActiveTrial, useTrialActions } from "../trial";

export interface TrialNoticeProps {
  futures: Futures;
  /** Gets the focus when a button of the notice goes away with it. */
  fallbackFocus?: () => HTMLElement | null;
}

export function TrialNotice({ futures, fallbackFocus }: TrialNoticeProps) {
  const active = useActiveTrial(futures);
  const { keep, discard } = useTrialActions(futures, active);
  if (!active) return null;
  const leave = (action: () => void) => () => {
    action();
    fallbackFocus?.()?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="fin-trial-frame" aria-hidden="true" />
      <Notice
        kind="trial"
        say="Probando con copia temporal. Puedes descartar los cambios cuando quieras."
        actions={
          <button type="button" className="fin-button fin-button--primary" onClick={leave(keep)}>
            Quedarme con los cambios
          </button>
        }
        exit={{ label: "Descartar", coveredLabel: "Descartar copia", run: leave(discard) }}
      >
        <strong>Probando con copia temporal.</strong> Puedes descartar los cambios cuando quieras.
      </Notice>
    </>
  );
}
