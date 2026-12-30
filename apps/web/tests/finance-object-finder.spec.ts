// @vitest-environment jsdom
// Ctrl+F: the timeline's objects by name or amount.
import { afterEach, describe, expect, it } from "vitest";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FinancialDocument, FinancialItem } from "@slicex/core";
import { createPlaylistCore } from "@slicex/canvas";
import { ObjectFinder } from "../src/finance/components/ObjectFinder";
import { FinancialBridge } from "../src/finance/financial-bridge";
import { FINANCE_PLAYLIST_METRICS, createFinancialPlaylistState } from "../src/finance/mapping";
import { searchObjects } from "../src/finance/object-search";

const TODAY = "2026-11-18";
const monthly = { frequency: "monthly" as const, startDate: TODAY };
const once = { frequency: "once" as const, startDate: "2026-11-25", endDate: "2026-11-25" };
const items: FinancialItem[] = [
  { id: "cuarto", kind: "income", name: "Cuarto en renta", amount: 3200, recurrence: monthly },
  { id: "renta", kind: "expense", name: "Renta", amount: 8000, recurrence: monthly },
  { id: "luz", kind: "expense", name: "Electricidad", amount: 500.5, recurrence: monthly },
  { id: "super", kind: "expense", name: "Súper", amount: 5000, recurrence: once },
  { id: "cel", kind: "installment-plan", name: "Celular 18 MSI", originalAmount: 21600, installmentsTotal: 18, installmentsPaid: 5, recurrence: monthly },
  { id: "auto", kind: "loan", name: "Auto", paymentAmount: 4850, balance: 62000, recurrence: monthly },
];
const doc: FinancialDocument = { id: "t", name: "t", startDate: TODAY, initialCash: 1000, minimumCashReserve: 0, horizonMonths: 12, items };
const ids = (query: string) => searchObjects(doc, query, TODAY).map((item) => item.id);

describe("searchObjects", () => {
  it("by name: accents and case don't matter, the closest name first", () => {
    expect(ids("RENTA")).toEqual(["renta", "cuarto"]);
    expect(ids("super")).toEqual(["super"]);
    expect(ids("barco")).toEqual([]);
    expect(ids("  ")).toEqual(items.map((item) => item.id));
  });

  it("by amount: as written, from its first digits, the exact one first", () => {
    expect(ids("$5,000")).toEqual(["super"]);
    expect(ids("5k")).toEqual(["super"]);
    expect(ids("8 mil")).toEqual(["renta"]);
    expect(ids("500")).toEqual(["luz", "super"]);
    expect(ids("500.50")).toEqual(["luz"]);
    // Its debt, its monthly payment, its total: any of them finds it.
    expect(ids("62000")).toEqual(["auto"]);
    expect(ids("1200")).toEqual(["cel"]);
    expect(ids("21600")).toEqual(["cel"]);
  });

  it("name and amount together: both must match", () => {
    expect(ids("renta 3200")).toEqual(["cuarto"]);
    expect(ids("renta 5000")).toEqual([]);
    expect(ids("18 msi")).toEqual(["cel"]);
  });
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("ObjectFinder", () => {
  it("type, walk with the arrows, Enter picks; Esc closes", () => {
    const core = createPlaylistCore(createFinancialPlaylistState(doc), { metrics: FINANCE_PLAYLIST_METRICS, stretchEnabled: false });
    const bridge = new FinancialBridge(core, doc);
    const picked: string[] = [];
    let closed = 0;
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    act(() =>
      root!.render(
        React.createElement(ObjectFinder, { bridge, today: TODAY, onPick: (id) => picked.push(id), onClose: () => (closed += 1) }),
      ),
    );
    const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    expect(document.activeElement).toBe(input);
    const type = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const press = (key: string) =>
      act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
    type("renta");
    expect(document.querySelector('[role="status"]')!.textContent).toBe("2 objetos");
    press("Enter");
    press("ArrowDown");
    press("Enter");
    expect(picked).toEqual(["renta", "cuarto"]);
    type("nada");
    expect(document.querySelector('[role="status"]')!.textContent).toBe("Ningún objeto con ese nombre o monto.");
    press("Enter");
    expect(picked).toHaveLength(2);
    press("Escape");
    expect(closed).toBe(1);
  });
});
