// "Simular" (UX audit 2026-11-11, UX-47 — was "Análisis", then "Comparar y
// pagar deudas"): a rail with "Copia temporal" (trial future + comparison
// between futures) and the avalanche, simulated in that copy. ONE toggle button with `aria-expanded`, always mounted
// (UX-27: opening / closing never drops the focus): a button of the header
// bar (placement "header") or, standalone, a tab in the
// money lane's header cell. Open, the rail renders in `slot` — a column BESIDE the stage — so
// it pushes the canvas (the renderer's ResizeObserver follows) instead of
// covering the row headers; without a slot it overlays the stage as before.
// Escape from inside the rail (or its toggle) closes it (useOverlay
// "panel"); its title is a heading and its sections `h3 > button`.
import * as React from "react";
import { createPortal } from "react-dom";
import type { ISODate } from "@slicex/core";
import type { FinancialBridgeApi } from "../bridge-api";
import type { Futures } from "../futures";
import { useOverlay } from "../../ui/use-overlay";
import { DebtStrategyPanel } from "./DebtStrategyPanel";
import { ScenarioPanel } from "./ScenarioPanel";

export interface FinancialSidePanelProps {
  bridge: FinancialBridgeApi;
  /** The plan's futures ("Copia temporal" lives there). */
  futures?: Futures | null;
  today?: ISODate;
  /** Start expanded (default false, like the inspector). */
  defaultOpen?: boolean;
  /** Column beside the stage where the open rail renders (null: overlay). */
  slot?: HTMLElement | null;
  /** Where the toggle sits: a header-bar button, or the lane's tab (default). */
  placement?: "header" | "lane";
}

/** The rail's heading and its toggle's visible name. */
export const SIDE_PANEL_TITLE = "Simular";

export function FinancialSidePanel({
  bridge,
  futures = null,
  today,
  defaultOpen = false,
  slot = null,
  placement = "lane",
}: FinancialSidePanelProps) {
  const [open, setOpen] = React.useState(defaultOpen);
  const toggleRef = React.useRef<HTMLButtonElement | null>(null);
  const panelRef = React.useRef<HTMLElement | null>(null);
  const panelId = React.useId();
  const titleId = React.useId();
  const close = React.useCallback(() => setOpen(false), []);
  useOverlay({
    open,
    onClose: close,
    kind: "panel",
    containerRef: panelRef,
    triggerRef: toggleRef,
    // Opening moves the focus to the rail (it may sit far from the toggle).
    autoFocus: true,
  });

  const panel = open ? (
    <aside
      ref={panelRef}
      id={panelId}
      className={slot ? "fin-side fin-side--docked" : "fin-side"}
      aria-labelledby={titleId}
    >
      <header className="fin-side__header">
        <h2 id={titleId} className="fin-side__title">
          {SIDE_PANEL_TITLE}
        </h2>
        <button
          type="button"
          className="fin-side__close"
          onClick={() => {
            setOpen(false);
            toggleRef.current?.focus();
          }}
          aria-label={`Cerrar ${SIDE_PANEL_TITLE.toLowerCase()}`}
          title="Cerrar (Esc)"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M5 5l10 10M15 5 5 15" />
          </svg>
        </button>
      </header>
      <div className="fin-side__body">
        <ScenarioPanel bridge={bridge} futures={futures} today={today} />
        <DebtStrategyPanel bridge={bridge} futures={futures} today={today} />
      </div>
    </aside>
  ) : null;

  const title = open
    ? `Cerrar ${SIDE_PANEL_TITLE.toLowerCase()}`
    : `${SIDE_PANEL_TITLE}: prueba cambios en una copia temporal o ve qué deuda pagar primero, sin tocar tu plan`;
  if (placement === "header") {
    return (
      <>
        <button
          ref={toggleRef}
          type="button"
          className="fin-button fin-side__tab fin-side__tab--header"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((value) => !value)}
          title={title}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 2h4M6.5 2v4.2L3.2 12a1.3 1.3 0 0 0 1.1 2h7.4a1.3 1.3 0 0 0 1.1-2L9.5 6.2V2M5 10h6" />
          </svg>
          <span className="fin-side__tab-label">{SIDE_PANEL_TITLE}</span>
        </button>
        {panel && slot ? createPortal(panel, slot) : panel}
      </>
    );
  }

  return (
    <>
      <div className="fin-side fin-side--collapsed">
        <button
          ref={toggleRef}
          type="button"
          className="fin-side__tab"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((value) => !value)}
          title={title}
        >
          <span className="fin-side__tab-arrow" aria-hidden="true">
            {open ? "◀" : "▶"}
          </span>
          <span className="fin-side__tab-label">{SIDE_PANEL_TITLE}</span>
        </button>
      </div>
      {panel && slot ? createPortal(panel, slot) : panel}
    </>
  );
}
