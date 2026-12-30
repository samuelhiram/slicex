// Ctrl+F: find an object of the timeline by its name or its amount. ↑/↓ walk
// the results, Enter (or a click) takes the timeline to it and selects it.
// Same surface as the "/" bar. Open / close contract: useOverlay "popover".
import * as React from "react";
import type { FinancialItem, ISODate } from "@slicex/core";
import type { FinancialBridgeApi } from "../bridge-api";
import { describeItem } from "../financial-bridge";
import { formatDateLong, formatMoneyWhole } from "../format";
import { iconDef } from "../icons";
import { isPointItem, itemColor } from "../mapping";
import { searchObjects } from "../object-search";
import { useFitInViewport } from "../../ui/fit-in-viewport";
import { useOverlay } from "../../ui/use-overlay";
import { useFinancialRevision } from "./FinancialUi";
import { ItemIcon } from "./ItemIcon";

/** Rows drawn at once: past it, one more word narrows better than scrolling. */
const MAX_ROWS = 50;

export interface ObjectFinderProps {
  bridge: FinancialBridgeApi;
  today: ISODate;
  /** The object chosen: show it on the timeline. */
  onPick: (itemId: string) => void;
  onClose: () => void;
  fallbackFocus?: () => HTMLElement | null;
}

function detailOf(item: FinancialItem, bridge: FinancialBridgeApi): string {
  const parts = [describeItem(item, bridge.getDocument())];
  if (item.kind === "installment-plan") parts.push(`total ${formatMoneyWhole(item.originalAmount)}`);
  const start = formatDateLong(item.recurrence.startDate);
  parts.push(isPointItem(item) ? start : `desde ${start}`);
  if (item.enabled === false) parts.push("no cuenta");
  return parts.join(" · ");
}

export function ObjectFinder({ bridge, today, onPick, onClose, fallbackFocus }: ObjectFinderProps) {
  const revision = useFinancialRevision(bridge);
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState(0);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listRef = React.useRef<HTMLUListElement | null>(null);
  const listId = React.useId();
  useFitInViewport(rootRef, true);
  useOverlay({ open: true, onClose, kind: "popover", containerRef: rootRef, initialFocusRef: inputRef, fallbackFocus });

  // `revision` covers every change of the document.
  const found = React.useMemo(
    () => searchObjects(bridge.getDocument(), query, today),
    [bridge, revision, query, today],
  );
  const rows = React.useMemo(
    () => found.slice(0, MAX_ROWS).map((item) => ({ item, detail: detailOf(item, bridge) })),
    [found, bridge],
  );
  const index = Math.min(selected, rows.length - 1);
  React.useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView?.({ block: "nearest" });
  }, [index, rows]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && rows.length > 0) {
      event.preventDefault();
      setSelected((index + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (rows[index]) onPick(rows[index].item.id);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      // Again: write another search over this one (never the browser's).
      event.preventDefault();
      inputRef.current?.select();
    }
  };

  const count =
    found.length === 0
      ? query.trim()
        ? "Ningún objeto con ese nombre o monto."
        : "Todavía no hay objetos en tu timeline."
      : `${found.length} ${found.length === 1 ? "objeto" : "objetos"}` +
        (found.length > MAX_ROWS ? ` · se ven los primeros ${MAX_ROWS}, escribe más para acotar` : "");

  return (
    <div ref={rootRef} className="fin-command fin-finder" role="dialog" aria-label="Buscar en el timeline" onKeyDown={onKeyDown}>
      <div className="fin-command__field">
        <svg className="fin-finder__glass" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5 14 14" />
        </svg>
        <div className="fin-command__input-wrap">
          <input
            ref={inputRef}
            className="fin-command__input"
            type="text"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-activedescendant={rows.length > 0 ? `${listId}-${index}` : undefined}
            aria-label="Buscar un objeto por nombre o monto"
            placeholder="Nombre o monto: renta, 5000…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setSelected(0);
            }}
          />
        </div>
        <kbd className="fin-command__key">{rows.length > 0 ? "Enter" : "Esc"}</kbd>
      </div>
      <p className="fin-command__label" role="status">
        {count}
      </p>
      <ul ref={listRef} id={listId} className="fin-finder__list" role="listbox" aria-label="Objetos">
        {rows.map(({ item, detail }, i) => (
          <li
            key={item.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === index}
            data-selected={i === index}
            className="fin-command__suggestion"
            onMouseMove={() => setSelected(i)}
            // The focus stays in the search box while choosing.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(item.id)}
          >
            <span className="fin-finder__icon" style={{ color: itemColor(item) }}>
              {iconDef(item.icon) ? (
                <ItemIcon id={item.icon} size={16} />
              ) : (
                <span className="fin-command__dot" style={{ background: itemColor(item) }} aria-hidden="true" />
              )}
            </span>
            <span className="fin-command__suggestion-text">
              <span className="fin-command__suggestion-title">{item.name}</span>
              <span className="fin-command__suggestion-why">{detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
