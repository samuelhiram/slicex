// How a session starts: the saved plan rolled forward to today ("Rec"
// assumes everything happened as planned until the person says otherwise),
// or — on a first visit — the example year plus the onboarding banner.
// Pure apart from the bridge calls in applyRecCorrections.
import {
  createExampleYearDocument,
  happenedMovements,
  itemOfMovement,
  rebuildHistory,
  rollForward,
  type ActualRecord,
  type FinancialDocument,
  type FinancialItem,
  type FinancialProjectionPoint,
  type ISODate,
  type LedgerEntry,
  type Movement,
} from "@slicex/core";
import type { FinancialBridgeApi } from "./bridge-api";
import type { FinancialTrackLayout } from "./mapping";
import type { SavedPlan } from "./persistence";

export interface RecState {
  /** Day the plan was saved on (its old start). */
  since: ISODate;
  /** The plan as saved (before rolling forward). */
  original: FinancialDocument;
  /** Past events the person may correct. */
  pending: FinancialProjectionPoint[];
  /** Ledger as rolled (everything "planned"). */
  ledger: LedgerEntry[];
}

export interface PlanBootstrap {
  doc: FinancialDocument;
  /** The active future's rows and placements (null: default layout). */
  layout: FinancialTrackLayout | null;
  /** The saved plan with every future rolled to today (null on a first visit). */
  saved: SavedPlan | null;
  rec: RecState | null;
  firstVisit: boolean;
}

export function bootstrapPlan(today: ISODate, saved: SavedPlan | null): PlanBootstrap {
  if (!saved) {
    return {
      // "El año de ejemplo" (also what "Reiniciar con el ejemplo…" opens).
      doc: createExampleYearDocument(today),
      layout: null,
      saved: null,
      rec: null,
      firstVisit: true,
    };
  }
  const active = saved.branches.find((branch) => branch.id === saved.activeId) ?? saved.branches[0]!;
  let rec: RecState | null = null;
  const reality = settleRegistered(active.doc, saved.movements ?? [], today);
  const branches = saved.branches.map((branch) => {
    const known = remembered(branch.doc, saved);
    // Recorded today before it was an object of the plan: on the timeline
    // now. Its money is in today's figures already (nothing to book).
    const doc =
      reality.items.length > 0 && known.startDate === today
        ? { ...known, items: [...known.items, ...reality.items] }
        : known;
    if (doc.startDate >= today) return doc === branch.doc ? branch : { ...branch, doc };
    // Rolling forward leaves the days behind in the plan's memory.
    const rolled = rollForward(doc, today);
    if (branch.id === active.id) {
      rec = {
        since: doc.startDate,
        original: doc,
        pending: rolled.pending,
        ledger: rolled.ledger,
      };
    }
    return { ...branch, doc: rolled.doc };
  });
  const doc = branches.find((branch) => branch.id === active.id)!.doc;
  const ledger = rec ? [...saved.ledger, ...(rec as RecState).ledger] : saved.ledger;
  return {
    doc,
    layout: active.layout ?? null,
    saved: { ...saved, activeId: active.id, branches, ledger, movements: reality.journal },
    rec,
    firstVisit: false,
  };
}

/**
 * Where each recorded movement lives today: the ones on the plan whose day
 * was left behind go to the journal (rolling the plan forward takes them off
 * the timeline); the journal's of today become items of the plan.
 */
function settleRegistered(
  doc: FinancialDocument,
  journal: readonly Movement[],
  today: ISODate,
): { journal: Movement[]; items: FinancialItem[] } {
  const taken = new Set(doc.items.map((item) => item.id));
  const items: FinancialItem[] = [];
  const kept: Movement[] = [];
  for (const movement of journal) {
    const item =
      doc.startDate === today && movement.date === today && !taken.has(movement.id)
        ? itemOfMovement(movement, today)
        : null;
    if (item) items.push(item);
    else kept.push(movement);
  }
  if (doc.startDate < today) {
    const ids = new Set(kept.map((movement) => movement.id));
    for (const movement of happenedMovements(doc)) {
      let id = movement.id;
      for (let n = 2; ids.has(id); n += 1) id = `${movement.id}-${n}`;
      ids.add(id);
      kept.push({ ...movement, id });
    }
  }
  return { journal: kept, items };
}

/**
 * A plan saved before it had a memory (FinancialDocument.history) gets its
 * past back, once: rebuilt backward from today's cash through what Rec
 * booked and the movements recorded (`rebuildHistory`). A plan that has one
 * (even empty) is kept as is.
 */
function remembered(doc: FinancialDocument, saved: SavedPlan): FinancialDocument {
  if (doc.history !== undefined) return doc;
  const history = rebuildHistory(doc, saved.ledger, saved.movements ?? []);
  return history ? { ...doc, history } : doc;
}

function balanceOf(item: FinancialItem): number | null {
  if (item.kind === "credit-card") return item.balance;
  if (item.kind === "loan" && item.balance !== undefined) return item.balance;
  return null;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** What Rec assumed at load ("todo pasó como lo planeaste"); memoize per Rec. */
export function recAssumed(rec: RecState, today: ISODate) {
  return rollForward(rec.original, today);
}

/**
 * Today's cash once the corrections are applied (UX-02):
 * - with `cashOverride` (the "Saldo real hoy" typed), THAT is today's cash:
 *   an absolute value, whatever was edited before (the header's "Liquidez
 *   hoy" included) — it "manda sobre todo lo demás";
 * - without it, the rows' corrections ("No pasó", "Otro monto") move the
 *   CURRENT cash by their difference against what was assumed at load, so
 *   edits made since are kept.
 * Pure. `assumed` = `recAssumed(rec, today)` (pass it to skip one roll).
 */
export function recResultCash(
  rec: RecState,
  today: ISODate,
  actuals: readonly ActualRecord[],
  cashOverride: number | undefined,
  currentCash: number,
  assumed: ReturnType<typeof recAssumed> = recAssumed(rec, today),
): number {
  if (cashOverride !== undefined && Number.isFinite(cashOverride)) return roundCents(cashOverride);
  if (actuals.length === 0) return currentCash;
  const corrected = rollForward(rec.original, today, { actuals: [...actuals] });
  const delta = corrected.doc.initialCash - assumed.doc.initialCash;
  return Math.abs(delta) > 0.004 ? roundCents(currentCash + delta) : currentCash;
}

/**
 * Applies the person's corrections ("no pasó", "otro monto", real balance)
 * to the CURRENT plan. Today's cash: see `recResultCash` (the real balance
 * typed is absolute; row corrections are deltas). Debts (card / loan
 * balances, MSI counters) move by their difference against what was
 * assumed at load, so edits made since are kept. Returns the corrected
 * ledger entries. Several bridge writes: wrap the call in ONE undo step.
 */
export function applyRecCorrections(
  bridge: FinancialBridgeApi,
  rec: RecState,
  today: ISODate,
  actuals: ActualRecord[],
  cashOverride: number | undefined,
): LedgerEntry[] {
  const assumed = recAssumed(rec, today);
  const corrected = rollForward(rec.original, today, { actuals, cashOverride });

  const current = bridge.getDocument().initialCash;
  const nextCash = recResultCash(rec, today, actuals, cashOverride, current, assumed);
  if (Math.abs(nextCash - current) > 0.004) bridge.setInitialCash(nextCash);
  // The days corrected already happened: the plan's memory says them as
  // they really were ("no pasó" gives that day its money back).
  if (actuals.length > 0) bridge.setHistory(corrected.doc.history);

  const assumedById = new Map<string, FinancialItem>();
  for (const item of assumed.doc.items) assumedById.set(item.id, item);
  for (const item of corrected.doc.items) {
    const before = assumedById.get(item.id);
    const current = bridge.getItem(item.id);
    if (!before || !current) continue;
    const correctedBalance = balanceOf(item);
    const assumedBalance = balanceOf(before);
    const currentBalance = balanceOf(current);
    if (correctedBalance !== null && assumedBalance !== null && currentBalance !== null) {
      const delta = correctedBalance - assumedBalance;
      if (Math.abs(delta) > 0.004) {
        bridge.replaceItem({
          ...current,
          balance: Math.max(0, Math.round((currentBalance + delta) * 100) / 100),
        } as FinancialItem);
      }
    }
    if (
      item.kind === "installment-plan" &&
      before.kind === "installment-plan" &&
      current.kind === "installment-plan" &&
      item.installmentsPaid !== before.installmentsPaid
    ) {
      bridge.replaceItem({
        ...current,
        installmentsPaid: Math.max(
          0,
          current.installmentsPaid + item.installmentsPaid - before.installmentsPaid,
        ),
      });
    }
  }
  return corrected.ledger;
}
