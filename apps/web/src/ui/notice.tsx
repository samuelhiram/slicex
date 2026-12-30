// THE way the app tells you something over the canvas: one surface, one
// place (bottom centre of the stage), one at a time. Whatever has something
// to say renders a `<Notice kind=…>`; when several do, only the most
// important shows and the others wait their turn (NOTICE_RANK):
//
//   error    the canvas failed
//   peek     "Ver mi año sin esto", while it lasts
//   result   what just happened, with "Deshacer" (ui/announcer.tsx)
//   mode     a tool other than Seleccionar is on
//   trial    a "Copia temporal" is active, while it lasts
//   review   Rec: what was assumed since the last visit
//   welcome  this is an example year
//   hint     a gesture worth knowing, once
//
// Same anatomy for all: the text, its actions (`.fin-button`), and × when it
// can be put away. A result covering a tool's mode keeps the way out of the
// tool ("Salir de Borrar"): the next click still deletes.
//
// Not notices: what belongs to a control (a field's error, a dialog's
// preview) stays beside that control.
//
// Performance: a Notice re-renders only when it starts or stops being the
// one shown (boolean snapshot); the registry changes when one mounts,
// unmounts or changes its `exit` label — never per frame.
import * as React from "react";
import { createPortal } from "react-dom";

export type NoticeKind = "error" | "peek" | "result" | "mode" | "trial" | "review" | "welcome" | "hint";

/** Lower shows first; same kind: the one that came first. */
const NOTICE_RANK: Record<NoticeKind, number> = {
  error: 0,
  peek: 1,
  result: 2,
  mode: 3,
  trial: 4,
  review: 5,
  welcome: 6,
  hint: 7,
};

/** The way out of a lasting state; a result that covers it still offers it. */
export interface NoticeExit {
  /** On its own notice ("Salir"). */
  label: string;
  /** On the result that covers it ("Salir de Borrar"). */
  coveredLabel: string;
  run: () => void;
}

interface NoticeEntry {
  id: string;
  kind: NoticeKind;
  exit: NoticeExit | null;
}

export interface NoticeRegistry {
  add(entry: NoticeEntry): () => void;
  subscribe(listener: () => void): () => void;
  /** Id of the notice to show, or null. */
  topId(): string | null;
  /** The exit of the tool mode that is on, else of the trial (stable object while unchanged). */
  modeExit(): NoticeExit | null;
}

export function createNoticeRegistry(): NoticeRegistry {
  let entries: readonly NoticeEntry[] = [];
  let top: NoticeEntry | null = null;
  const listeners = new Set<() => void>();
  const update = (next: readonly NoticeEntry[]) => {
    entries = next;
    top = null;
    for (const entry of entries) {
      if (top === null || NOTICE_RANK[entry.kind] < NOTICE_RANK[top.kind]) top = entry;
    }
    for (const listener of listeners) listener();
  };
  return {
    add(entry) {
      update([...entries, entry]);
      return () => update(entries.filter((candidate) => candidate !== entry));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    topId: () => top?.id ?? null,
    modeExit: () =>
      (entries.find((entry) => entry.kind === "mode") ?? entries.find((entry) => entry.kind === "trial"))?.exit ??
      null,
  };
}

export interface NoticeHost {
  registry: NoticeRegistry;
  /** Where the notice renders; null = not mounted yet, undefined = in place. */
  slot: HTMLElement | null | undefined;
  /** Says it in the app's one live region. */
  say: (text: string) => void;
  /** Puts the last result away (a newer state replaces it). */
  clearResult: () => void;
}

export const NoticeHostContext = React.createContext<NoticeHost | null>(null);

const NO_SUBSCRIPTION = () => () => {};

export interface NoticeProps
  extends Pick<React.HTMLAttributes<HTMLDivElement>, "onFocus" | "onBlur" | "tabIndex"> {
  kind: NoticeKind;
  /** Accessible name (default: its own text). */
  label?: string;
  /** The text. */
  children: React.ReactNode;
  /** Its buttons (`.fin-button`; the main one, `.fin-button--primary`). */
  actions?: React.ReactNode;
  /** The way out of the state it describes, as its last action. */
  exit?: NoticeExit;
  /** × puts it away. */
  onClose?: () => void;
  /** What × means here (default "Cerrar aviso"). */
  closeLabel?: string;
  /** Said aloud the first time it shows, and again when it changes. */
  say?: string;
  /** Extra detail for the styles (the tool of a mode). */
  tone?: string;
  surfaceRef?: React.Ref<HTMLDivElement>;
  closeRef?: React.Ref<HTMLButtonElement>;
}

/**
 * A notice. Renders nothing while a more important one shows.
 *
 * @example
 * <Notice kind="welcome" onClose={dismiss} actions={<button className="fin-button">Empezar</button>}>
 *   <strong>Este es un año de ejemplo.</strong> ¿Armamos el tuyo?
 * </Notice>
 */
export function Notice({
  kind,
  label,
  children,
  actions,
  exit,
  onClose,
  closeLabel = "Cerrar aviso",
  say,
  tone,
  surfaceRef,
  closeRef,
  onFocus,
  onBlur,
  tabIndex,
}: NoticeProps) {
  const host = React.useContext(NoticeHostContext);
  const id = React.useId();
  const registry = host?.registry;

  // The registered exit runs the latest `run`; only its words re-register.
  const runExitRef = React.useRef(exit?.run);
  runExitRef.current = exit?.run;
  const exitLabel = exit?.label;
  const exitCovered = exit?.coveredLabel;
  React.useLayoutEffect(() => {
    if (!registry) return undefined;
    return registry.add({
      id,
      kind,
      exit:
        exitLabel !== undefined && exitCovered !== undefined
          ? { label: exitLabel, coveredLabel: exitCovered, run: () => runExitRef.current?.() }
          : null,
    });
  }, [registry, id, kind, exitLabel, exitCovered]);

  const subscribe = registry?.subscribe ?? NO_SUBSCRIPTION;
  const shown = React.useSyncExternalStore(subscribe, () => (registry ? registry.topId() === id : true));
  const coveredExit = React.useSyncExternalStore(subscribe, () =>
    kind === "result" && registry ? registry.modeExit() : null,
  );

  // Picking a tool is newer than the last result: what the next click does
  // matters more than what the previous one did.
  const clearResult = host?.clearResult;
  React.useEffect(() => {
    if (kind === "mode") clearResult?.();
  }, [kind, exitCovered, clearResult]);

  const saidRef = React.useRef<string | undefined>(undefined);
  const speak = host?.say;
  React.useEffect(() => {
    if (!shown || !say || saidRef.current === say) return;
    saidRef.current = say;
    speak?.(say);
  }, [shown, say, speak]);

  if (!shown || host?.slot === null) return null;
  const shownExit = exit
    ? { text: exit.label, run: exit.run }
    : coveredExit
      ? { text: coveredExit.coveredLabel, run: coveredExit.run }
      : null;
  const surface = (
    <div
      ref={surfaceRef}
      className="fin-notice"
      data-kind={kind}
      data-tone={tone}
      role={kind === "error" ? "alert" : "group"}
      aria-label={label}
      aria-labelledby={label ? undefined : `${id}text`}
      tabIndex={tabIndex}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      <div id={`${id}text`} className="fin-notice__text">
        {children}
      </div>
      {actions || shownExit ? (
        <div className="fin-notice__actions">
          {actions}
          {shownExit ? (
            <button type="button" className="fin-button" onClick={shownExit.run}>
              {shownExit.text}
            </button>
          ) : null}
        </div>
      ) : null}
      {onClose ? (
        <button
          ref={closeRef}
          type="button"
          className="fin-icon-button fin-notice__close"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M5 5l10 10M15 5 5 15" />
          </svg>
        </button>
      ) : null}
    </div>
  );
  return host?.slot ? createPortal(surface, host.slot) : surface;
}
