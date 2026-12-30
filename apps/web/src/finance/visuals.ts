// Pure builders for what the canvas draws about money: the cash waveform
// (overview lane), each clip's content, the effect of a gesture, track
// header meta and the playhead-aware clip detail. No caching here — the
// bridge caches per revision / playhead day and keeps object identity
// stable (the renderer repaints on reference change).
import {
  accountActivity,
  cardCycleDates,
  happenedMovements,
  historyStart,
  itemRuleAmount,
  occurrenceEditAmounts,
  ruleOccurrenceDates,
  ruleSegmentAt,
  ruleSegments,
  sortedRuleChanges,
  summarizeProjection,
  toDayNumber,
  type DebtPayoffEstimate,
  type FinancialDocument,
  type FinancialEventType,
  type FinancialItem,
  type FinancialProjection,
  type ISODate,
  type LiquidityWarning,
} from "@slicex/core";
import type {
  PlaylistClipCells,
  PlaylistClipContent,
  PlaylistDragAnnotation,
  PlaylistOverviewAnnotation,
  PlaylistOverviewColors,
  PlaylistOverviewData,
  PlaylistStepSeries,
  PlaylistTrackMeta,
} from "@slicex/canvas";
import {
  formatDateShort,
  formatMoney,
  formatMoneyWhole,
  formatSignedMoneyWhole,
} from "./format";
import { derivedRowTitle, frequencyShort, KIND_ACCENT } from "./labels";
import { beatOf, horizonBeat, pastStartBeat } from "./mapping";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "AGO 2028" */
export function formatMonthYear(iso: ISODate): string {
  return `${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""} ${iso.slice(0, 4)}`;
}

/** "$24k", "-$1.3k", "$1.2M", "$800" */
export function compactMoney(value: number): string {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs / 1000)}k`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

/**
 * date → beat for a run over projection points. Points are sorted by date
 * and ~15k points share ~366 dates, so: reuse the previous answer when the
 * date repeats, memoise the rest. Never parses the same string twice.
 */
function beatResolver(doc: FinancialDocument): (date: ISODate) => number {
  const origin = toDayNumber(doc.startDate);
  const memo = new Map<string, number>();
  let lastDate = "";
  let lastBeat = 0;
  return (date) => {
    if (date === lastDate) return lastBeat;
    let beat = memo.get(date);
    if (beat === undefined) {
      beat = toDayNumber(date) - origin;
      memo.set(date, beat);
    }
    lastDate = date;
    lastBeat = beat;
    return beat;
  };
}

function isDebtKind(item: FinancialItem): boolean {
  return (
    item.kind === "credit-card" ||
    item.kind === "installment-plan" ||
    (item.kind === "loan" && item.balance !== undefined)
  );
}

// --- overview lane -------------------------------------------------------

function endOfDaySeries(
  doc: FinancialDocument,
  projection: FinancialProjection,
  initial: number,
  pick: (index: number) => number,
): PlaylistStepSeries {
  const beats: number[] = [];
  const values: number[] = [];
  const points = projection.points;
  const beatAt = beatResolver(doc);
  for (let i = 0; i < points.length; i += 1) {
    const beat = beatAt(points[i]!.date);
    const value = pick(i);
    if (beats.length > 0 && beats[beats.length - 1] === beat) {
      values[values.length - 1] = value;
    } else {
      beats.push(beat);
      values.push(value);
    }
  }
  return { initial, beats, values };
}

/**
 * Where inside its day an event / mark is drawn (beats): at the day's start,
 * on the same line as the playhead, the hover line and the step of the cash
 * curve.
 */
export const EVENT_DAY_OFFSET = 0;

/**
 * Cash at the end of each day with events — from the plan's first
 * remembered day (FinancialDocument.history) when it has a past: there the
 * curve starts with what that day opened with, and each remembered day's
 * opening is the end of the day before it (the same step the projection
 * draws: a day shows how it closed). The day before today closes with
 * today's opening cash.
 */
export function cashSeries(
  doc: FinancialDocument,
  projection: FinancialProjection,
): PlaylistStepSeries {
  const future = endOfDaySeries(doc, projection, projection.initialCash, (i) => projection.points[i]!.cashAfter);
  const history = doc.history;
  if (historyStart(doc) === null || !history) return future;
  const beats: number[] = [];
  const values: number[] = [];
  const step = (beat: number, value: number): void => {
    if (beats.length > 0 && beats[beats.length - 1] === beat) values[values.length - 1] = value;
    else if ((values.length > 0 ? values[values.length - 1] : history[0]!.cash) !== value) {
      beats.push(beat);
      values.push(value);
    }
  };
  for (let i = 1; i < history.length; i += 1) {
    const entry = history[i]!;
    if (entry.date >= doc.startDate) break;
    step(beatOf(doc, entry.date) - 1, entry.cash);
  }
  step(-1, projection.initialCash);
  for (let i = 0; i < future.beats.length; i += 1) {
    beats.push(future.beats[i]!);
    values.push(future.values[i]!);
  }
  return { initial: history[0]!.cash, beats, values };
}

/** Total debt at the end of each day with events (no past: the memory is the cash's). */
export function debtSeries(
  doc: FinancialDocument,
  projection: FinancialProjection,
): PlaylistStepSeries {
  const series = endOfDaySeries(doc, projection, projection.initialDebt, (i) => projection.points[i]!.debtAfter);
  return historyStart(doc) === null ? series : { ...series, from: 0 };
}

// --- scale of the money lane ---------------------------------------------

/** Smallest 1 / 2 / 5 × 10^k at or above `value` (> 0). */
export function niceCeil(value: number): number {
  if (!(value > 0)) return 0;
  const power = Math.pow(10, Math.floor(Math.log10(value)));
  for (const step of [1, 2, 5, 10]) {
    if (step * power >= value - 1e-9) return step * power;
  }
  return 10 * power;
}

export interface OverviewDomain {
  min: number;
  max: number;
}

// Below this share of the current bound, the bound comes down a step.
const DOMAIN_SHRINK = 0.4;

/**
 * Bounds of the money lane in round steps, with hysteresis: the scale only
 * moves when the data leaves its step ("cambio de tramo") — it grows past
 * the bound, or falls under 40% of it. An edit far away no longer redraws
 * the rest of the year higher or lower.
 */
export function overviewDomain(
  dataMin: number,
  dataMax: number,
  previous: OverviewDomain | null,
): OverviewDomain {
  const bound = (value: number, prev: number | undefined): number => {
    // `value` and `prev` are magnitudes (≥ 0) on one side of zero.
    if (!(value > 0)) return prev !== undefined && prev > 0 && value > prev * DOMAIN_SHRINK ? prev : 0;
    if (prev !== undefined && prev > 0 && value <= prev && value >= prev * DOMAIN_SHRINK) return prev;
    return niceCeil(value);
  };
  const max = bound(Math.max(0, dataMax), previous ? previous.max : undefined);
  const min = -bound(Math.max(0, -dataMin), previous ? -previous.min : undefined);
  return { min: min === 0 ? 0 : min, max };
}

/**
 * Up to 4 round amounts to draw as labelled guides on a symlog lane: from
 * the top of the domain down, each far enough (in the lane's own scale)
 * from the others and from the reserve / zero lines.
 */
export function overviewGuides(domain: OverviewDomain, reserve: number, constant: number): number[] {
  const t = (value: number) =>
    value < 0 ? -Math.log1p(-value / constant) : Math.log1p(value / constant);
  const span = t(domain.max) - t(Math.min(0, domain.min));
  if (!(span > 0)) return [];
  const minGap = span / 7;
  const taken = [t(0), t(reserve)];
  const guides: number[] = [];
  const candidates: number[] = [];
  for (let power = 100; power <= domain.max * 10; power *= 10) {
    for (const step of [1, 2, 5]) {
      const value = step * power;
      if (value <= domain.max + 1e-9) candidates.push(value);
    }
  }
  candidates.sort((a, b) => b - a);
  for (const value of candidates) {
    if (guides.length >= 4) break;
    const y = t(value);
    if (taken.some((other) => Math.abs(other - y) < minGap)) continue;
    taken.push(y);
    guides.push(value);
  }
  return guides.sort((a, b) => a - b);
}

function seriesExtent(series: PlaylistStepSeries, acc: { min: number; max: number }): void {
  if (series.initial < acc.min) acc.min = series.initial;
  if (series.initial > acc.max) acc.max = series.initial;
  for (const value of series.values) {
    if (value < acc.min) acc.min = value;
    if (value > acc.max) acc.max = value;
  }
}

/**
 * What the money lane shows besides the cash curve and the $0 line (the
 * chart's settings, chart-settings.ts): its lowest points (pins + pills),
 * the debt line, the reserve (its line, label and the warning tone under
 * it), the compared future's ghost, the round-amount scale — and the
 * colours of each. The scale's shape never changes with them.
 */
export interface OverviewView {
  minimums: boolean;
  debt: boolean;
  reserve: boolean;
  alternate: boolean;
  scale: boolean;
  colors?: PlaylistOverviewColors;
  /** A box at the lane's top-left kept clear of labels (the settings button). */
  corner?: { width: number; height: number };
}

/** Everything on, theme colours (the bridge's default; the app sets the person's view). */
export const FULL_OVERVIEW_VIEW: OverviewView = {
  minimums: true,
  debt: true,
  reserve: true,
  alternate: true,
  scale: true,
};

export function buildOverview(
  doc: FinancialDocument,
  projection: FinancialProjection,
  warnings: readonly LiquidityWarning[],
  baseline: PlaylistStepSeries | null,
  // The lane's previous bounds (hysteresis, see overviewDomain); null = fresh.
  previousDomain: OverviewDomain | null = null,
  view: OverviewView = FULL_OVERVIEW_VIEW,
): PlaylistOverviewData {
  const reserve = doc.minimumCashReserve;
  const annotations: PlaylistOverviewAnnotation[] = !view.minimums
    ? []
    : warnings.map((warning) => ({
        beat: beatOf(doc, warning.date),
        value: warning.cash,
        label: `${formatMoneyWhole(warning.cash)} · ${formatDateShort(warning.date)}`,
        tone: warning.severity === "negative" ? "danger" : "warning",
      }));
  if (view.minimums && annotations.length === 0 && projection.points.length > 0) {
    const min = projection.minimumCash;
    annotations.push({
      beat: beatOf(doc, min.date),
      value: min.cash,
      label: `Mín ${formatMoneyWhole(min.cash)} · ${formatDateShort(min.date)}`,
      tone: "info",
    });
  }
  const primary = cashSeries(doc, projection);
  const extent = { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY };
  seriesExtent(primary, extent);
  if (baseline) seriesExtent(baseline, extent);
  const domain = overviewDomain(
    Number.isFinite(extent.min) ? extent.min : 0,
    Number.isFinite(extent.max) ? extent.max : 0,
    previousDomain,
  );
  const constant = Math.max(1000, reserve);
  const data: PlaylistOverviewData = {
    // The lane's header cell is the shell's ("Plano de eventos" + its
    // buttons, TimelineCell): no title drawn on the canvas.
    title: "",
    primary,
    secondary: view.debt ? debtSeries(doc, projection) : null,
    baseline,
    // Without the reserve: no line, no label, no warning tone — the area
    // keeps one colour down to $0 (under it: the danger tone, always).
    thresholds: view.reserve
      ? [
          { value: reserve, tone: "warning", label: `Reserva ${compactMoney(reserve)}` },
          { value: 0, tone: "danger" },
        ]
      : [{ value: 0, tone: "danger" }],
    annotations,
    formatValue: compactMoney,
    // Detail near the reserve and the valleys matters more than the size
    // of the year-end pile: log beyond ~the reserve. Round guides make
    // the non-linear scale readable; the bounds move only by steps.
    scale: { kind: "symlog", constant },
    domain,
    endBeat: horizonBeat(doc),
    // The remembered past (0: none), drawn left of today.
    startBeat: pastStartBeat(doc),
  };
  if (view.scale) data.guides = overviewGuides(domain, reserve, constant);
  else data.scaleLabels = false;
  if (view.colors) data.colors = view.colors;
  if (view.corner) data.corner = view.corner;
  return data;
}

// --- gesture effect ------------------------------------------------------

export interface DragAnnotationOptions {
  /**
   * The gesture changes a debt: also say what happens to the debt and its
   * interest, and judge the tone by the net (cash − debt), so paying a debt
   * off sooner never reads as a loss.
   */
  debt?: boolean;
  /** Interest of the debts after − before (negative = saved). */
  interestDelta?: number;
}

export function dragAnnotation(
  doc: FinancialDocument,
  base: FinancialProjection,
  current: FinancialProjection,
  options: DragAnnotationOptions = {},
): PlaylistDragAnnotation {
  const before = summarizeProjection(base);
  const after = summarizeProjection(current);
  const reserve = doc.minimumCashReserve;
  const minDelta = after.minimumCash - before.minimumCash;
  const finalDelta = after.finalCash - before.finalCash;
  const debtDelta = after.finalDebt - before.finalDebt;
  const parts: string[] = [];
  if (Math.abs(minDelta) >= 0.5) {
    parts.push(
      `Mín ${formatMoneyWhole(before.minimumCash)} → ${formatMoneyWhole(after.minimumCash)}`,
    );
  }
  if (Math.abs(finalDelta) >= 0.5) {
    parts.push(`horizonte ${formatSignedMoneyWhole(finalDelta)}`);
  }
  if (before.minimumCash < 0 && after.minimumCash >= 0) parts.push("sales del rojo");
  else if (before.minimumCash >= 0 && after.minimumCash < 0) parts.push("entras en rojo");
  else if (before.minimumCash >= reserve && after.minimumCash < reserve) parts.push("rompes tu reserva");
  else if (before.minimumCash < reserve && after.minimumCash >= reserve) parts.push("recuperas tu reserva");

  if (options.debt) {
    if (Math.abs(debtDelta) >= 0.5) {
      parts.push(`deuda al horizonte ${formatSignedMoneyWhole(debtDelta)}`);
    }
    const interest = options.interestDelta ?? 0;
    if (Math.abs(interest) >= 0.5) parts.push(`intereses ${formatSignedMoneyWhole(interest)}`);
    // Net worth at the horizon: cash minus what is still owed.
    const net = finalDelta - debtDelta;
    const tone = net > 0.5 ? "positive" : net < -0.5 ? "negative" : "neutral";
    return { text: parts.length > 0 ? parts.join(" · ") : "Sin efecto en tu caja", tone };
  }

  const tone =
    minDelta > 0.5 || (Math.abs(minDelta) < 0.5 && finalDelta > 0.5)
      ? "positive"
      : minDelta < -0.5 || finalDelta < -0.5
        ? "negative"
        : "neutral";
  return { text: parts.length > 0 ? parts.join(" · ") : "Sin efecto en tu caja", tone };
}

// --- clip content ---------------------------------------------------------

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

const NO_MARKS: readonly number[] = [];

function sameCells(a: PlaylistClipCells | undefined, b: PlaylistClipCells | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (!sameNumbers(a.beats, b.beats) || a.labels.length !== b.labels.length) return false;
  for (let i = 0; i < a.labels.length; i += 1) if (a.labels[i] !== b.labels[i]) return false;
  const sa = a.strong;
  const sb = b.strong;
  if (sa === sb) return true;
  if (!sa || !sb || sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i += 1) if (sa[i] !== sb[i]) return false;
  return true;
}

function sameContent(a: PlaylistClipContent, b: PlaylistClipContent): boolean {
  if (!sameNumbers(a.marks ?? NO_MARKS, b.marks ?? NO_MARKS)) return false;
  if (!sameCells(a.cells, b.cells)) return false;
  if (a.accent !== b.accent) return false;
  if (a.kind === "events" && b.kind === "events") {
    return (
      a.extent === b.extent &&
      sameNumbers(a.beats, b.beats) &&
      sameNumbers(a.values, b.values)
    );
  }
  if (a.kind === "level" && b.kind === "level") {
    return (
      a.max === b.max &&
      a.series.initial === b.series.initial &&
      sameNumbers(a.series.beats, b.series.beats) &&
      sameNumbers(a.series.values, b.series.values)
    );
  }
  return false;
}

/**
 * Payments at their real dates (signed, log-scaled to the largest event
 * in the document) for cash items; remaining debt over time for debt
 * accounts. Reuses `previous` objects that didn't change.
 */
export function buildClipContents(
  doc: FinancialDocument,
  projection: FinancialProjection,
  previous: ReadonlyMap<string, PlaylistClipContent>,
): Map<string, PlaylistClipContent> {
  const debtItems = new Set<string>();
  for (const item of doc.items) if (isDebtKind(item)) debtItems.add(item.id);
  const openings = new Map<string, number>();
  for (const account of projection.accounts) openings.set(account.id, account.openingDebt);

  const eventBeats = new Map<string, number[]>();
  const eventSigned = new Map<string, number[]>();
  const levelBeats = new Map<string, number[]>();
  const levelValues = new Map<string, number[]>();
  let maxMagnitude = 0;
  const beatAt = beatResolver(doc);

  for (const point of projection.points) {
    const beat = beatAt(point.date);
    if (point.accountId !== undefined && debtItems.has(point.accountId)) {
      const id = point.accountId;
      if (point.accountDebtAfter === undefined) continue;
      let beats = levelBeats.get(id);
      let values = levelValues.get(id);
      if (!beats || !values) {
        beats = [];
        values = [];
        levelBeats.set(id, beats);
        levelValues.set(id, values);
      }
      if (beats.length > 0 && beats[beats.length - 1] === beat) {
        values[values.length - 1] = point.accountDebtAfter;
      } else {
        beats.push(beat);
        values.push(point.accountDebtAfter);
      }
      continue;
    }
    if (point.type === "credit-card-interest" || point.type === "debt-opening") continue;
    const signed = point.cashDelta !== 0 ? point.cashDelta : -Math.abs(point.debtDelta);
    if (signed === 0) continue;
    maxMagnitude = Math.max(maxMagnitude, Math.abs(signed));
    let beats = eventBeats.get(point.itemId);
    let values = eventSigned.get(point.itemId);
    if (!beats || !values) {
      beats = [];
      values = [];
      eventBeats.set(point.itemId, beats);
      eventSigned.set(point.itemId, values);
    }
    beats.push(beat + EVENT_DAY_OFFSET);
    values.push(signed);
  }

  const contents = new Map<string, PlaylistClipContent>();
  const scale = Math.log1p(maxMagnitude);
  const itemById = new Map<string, FinancialItem>();
  for (const item of doc.items) itemById.set(item.id, item);
  for (const [id, beats] of eventBeats) {
    const signed = eventSigned.get(id)!;
    const values = signed.map((v) => {
      const relative = scale > 0 ? Math.log1p(Math.abs(v)) / scale : 1;
      return Math.sign(v) * (0.18 + 0.82 * relative);
    });
    const item = itemById.get(id);
    // A one-time event is a tag as wide as its name and amount
    // (clipMinWidth), the WHOLE tag in its kind's colour like its siblings
    // (2026-11-18: no faint "rest of the tag" any more; UX-41's one-day
    // extent is gone): its day is its left edge, where the accent bar sits.
    const content: PlaylistClipContent = { kind: "events", beats, values };
    if (item && KIND_ACCENT[item.kind] !== "solid") content.accent = KIND_ACCENT[item.kind];
    contents.set(id, content);
  }
  // A card's billing cuts ("la tarjeta como compás"): guide marks.
  const cutBeats = new Map<string, number[]>();
  for (const item of doc.items) {
    if (item.kind !== "credit-card") continue;
    const cuts = cardCycleDates(item, doc.startDate, projection.endDate).cuts;
    cutBeats.set(item.id, cuts.map((date) => beatAt(date) + EVENT_DAY_OFFSET));
  }
  for (const id of debtItems) {
    const beats = levelBeats.get(id) ?? [];
    const values = levelValues.get(id) ?? [];
    const initial = openings.get(id) ?? 0;
    let max = initial;
    for (const v of values) if (v > max) max = v;
    const marks = cutBeats.get(id);
    const debtItem = itemById.get(id);
    const accent = debtItem ? KIND_ACCENT[debtItem.kind] : "solid";
    if (max <= 0) {
      // A card with nothing owed still shows its cycles.
      if (marks && marks.length > 0) {
        const content: PlaylistClipContent = { kind: "events", beats: [], values: [], marks };
        if (accent !== "solid") content.accent = accent;
        contents.set(id, content);
      }
      continue;
    }
    const content: PlaylistClipContent = marks
      ? { kind: "level", series: { initial, beats, values }, max, marks }
      : { kind: "level", series: { initial, beats, values }, max };
    if (accent !== "solid") content.accent = accent;
    contents.set(id, content);
  }

  // Payments set to 0 one by one ("este no lo pago"): the cell stays, its
  // mark dashed like a guide (the projection has no point for them). Not on
  // cards: their guide marks are the billing cuts.
  for (const item of doc.items) {
    const edits = item.occurrenceEdits;
    if (!edits || edits.length === 0 || item.kind === "credit-card" || item.recurrence.frequency === "once") continue;
    let skipped: number[] | null = null;
    for (const edit of edits) {
      if (!edit || edit.amount !== 0 || edit.date < projection.startDate || edit.date > projection.endDate) continue;
      if (ruleOccurrenceDates(item, { from: edit.date, to: edit.date }).length === 0) continue;
      (skipped ??= []).push(beatAt(edit.date) + EVENT_DAY_OFFSET);
    }
    if (skipped === null) continue;
    skipped.sort((a, b) => a - b);
    const content = contents.get(item.id);
    if (content) {
      const marks = content.marks ? [...content.marks, ...skipped].sort((a, b) => a - b) : skipped;
      contents.set(item.id, { ...content, marks });
    } else {
      const fresh: PlaylistClipContent = { kind: "events", beats: [], values: [], marks: skipped };
      if (KIND_ACCENT[item.kind] !== "solid") fresh.accent = KIND_ACCENT[item.kind];
      contents.set(item.id, fresh);
    }
  }

  // Each payment's amount written in its cell ("−$550"), see buildCells.
  for (const [id, cells] of buildCells(doc, projection, beatAt, itemById)) {
    const content = contents.get(id);
    if (content) {
      contents.set(id, { ...content, cells });
      continue;
    }
    // A recurring card purchase books on its card: its own clip gets a mark
    // per charge with its amount.
    const item = itemById.get(id);
    const fresh: PlaylistClipContent = {
      kind: "events",
      beats: cells.beats,
      values: cells.beats.map(() => -0.6),
      cells,
    };
    if (item && KIND_ACCENT[item.kind] !== "solid") fresh.accent = KIND_ACCENT[item.kind];
    contents.set(id, fresh);
  }

  for (const [id, content] of contents) {
    const old = previous.get(id);
    if (old && sameContent(old, content)) contents.set(id, old);
  }
  return contents;
}

/** Event types that are an item's own payments / charges: one cell each. */
const CELL_TYPES: ReadonlySet<FinancialEventType> = new Set<FinancialEventType>([
  "income",
  "expense",
  "loan-payment",
  "credit-card-payment",
  "credit-card-purchase",
  "installment-payment",
]);

/** "+$11,000" / "−$550" / "$0" by signed whole pesos (amounts repeat: cached). */
const cellLabelCache = new Map<number, string>();
function cellLabel(signed: number): string {
  const key = Math.round(signed);
  let label = cellLabelCache.get(key);
  if (label === undefined) {
    if (cellLabelCache.size > 4096) cellLabelCache.clear();
    label = key === 0 ? "$0" : `${key > 0 ? "+" : "−"}${formatMoneyWhole(Math.abs(key))}`;
    cellLabelCache.set(key, label);
  }
  return label;
}

/** A whole count with one decimal when it has one: 1.2 → "1.2", 11.0 → "11". */
function oneDecimal(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * The short form of a cell label, for cells too narrow for the whole one:
 * "+$11k" / "−$1.2k" / "−$9.8k" / "+$1.5M" / "−$899" / "$0" (cached).
 */
const cellShortLabelCache = new Map<number, string>();
export function cellShortLabel(signed: number): string {
  const key = Math.round(signed);
  let label = cellShortLabelCache.get(key);
  if (label === undefined) {
    if (cellShortLabelCache.size > 4096) cellShortLabelCache.clear();
    const abs = Math.abs(key);
    const sign = key > 0 ? "+" : key < 0 ? "−" : "";
    const body =
      abs >= 1_000_000
        ? `${oneDecimal(abs / 1_000_000)}M`
        : abs >= 10_000
          ? `${Math.round(abs / 1000)}k`
          : abs >= 1000
            ? `${oneDecimal(abs / 1000)}k`
            : String(abs);
    label = `${sign}$${body}`;
    cellShortLabelCache.set(key, label);
  }
  return label;
}

/**
 * Cells of every recurring item: one per payment / charge the projection
 * applied (what really moves: a loan's last payment capped at what is owed,
 * a "statement" card's statement), signed by direction, plus the payments
 * set to 0 one by one ("$0"). Emphasised: the payments that differ from
 * their rule — a one-off edit — and the first payment of a rule change. A
 * one-time item has no cells (its label carries its amount).
 */
function buildCells(
  doc: FinancialDocument,
  projection: FinancialProjection,
  beatAt: (date: ISODate) => number,
  itemById: ReadonlyMap<string, FinancialItem>,
): Map<string, PlaylistClipCells> {
  const beatsBy = new Map<string, number[]>();
  const amountsBy = new Map<string, number[]>();
  const datesBy = new Map<string, ISODate[]>();
  for (const point of projection.points) {
    if (!CELL_TYPES.has(point.type)) continue;
    const item = itemById.get(point.itemId);
    if (!item || isOneTime(item)) continue;
    const signed = point.cashDelta !== 0 ? point.cashDelta : -Math.abs(point.debtDelta);
    const beat = beatAt(point.date) + EVENT_DAY_OFFSET;
    let beats = beatsBy.get(item.id);
    let amounts = amountsBy.get(item.id);
    let dates = datesBy.get(item.id);
    if (!beats || !amounts || !dates) {
      beats = [];
      amounts = [];
      dates = [];
      beatsBy.set(item.id, beats);
      amountsBy.set(item.id, amounts);
      datesBy.set(item.id, dates);
    }
    // Two events of one item on one day (rare): one cell, their sum.
    if (beats.length > 0 && beats[beats.length - 1] === beat) {
      amounts[amounts.length - 1] += signed;
    } else {
      beats.push(beat);
      amounts.push(signed);
      dates.push(point.date);
    }
  }

  const out = new Map<string, PlaylistClipCells>();
  for (const item of doc.items) {
    if (isOneTime(item)) continue;
    let beats = beatsBy.get(item.id) ?? [];
    let amounts = amountsBy.get(item.id) ?? [];
    let dates = datesBy.get(item.id) ?? [];
    const edits = occurrenceEditAmounts(item);
    const changes = sortedRuleChanges(item);
    // Payments set to 0: no point in the projection, still a cell.
    if (edits !== null && item.kind !== "credit-card") {
      const skipped: ISODate[] = [];
      for (const [date, amount] of edits) {
        if (amount !== 0 || date < projection.startDate || date > projection.endDate) continue;
        if (ruleOccurrenceDates(item, { from: date, to: date }).length === 0) continue;
        skipped.push(date);
      }
      if (skipped.length > 0) {
        const merged = dates.map((date, i) => ({ date, beat: beats[i]!, amount: amounts[i]! }));
        for (const date of skipped) merged.push({ date, beat: beatAt(date) + EVENT_DAY_OFFSET, amount: 0 });
        merged.sort((a, b) => a.beat - b.beat);
        beats = merged.map((m) => m.beat);
        amounts = merged.map((m) => m.amount);
        dates = merged.map((m) => m.date);
      }
    }
    if (beats.length === 0) continue;
    const labels = amounts.map(cellLabel);
    const cells: PlaylistClipCells = { beats, labels, shortLabels: amounts.map(cellShortLabel) };
    if (edits !== null || changes.length > 0) {
      const marked = new Set<ISODate>();
      if (edits !== null) for (const date of edits.keys()) marked.add(date);
      for (const change of changes) marked.add(change.from);
      if (marked.size > 0) cells.strong = dates.map((date) => marked.has(date));
    }
    out.set(item.id, cells);
  }
  return out;
}

/** A one-time income / expense / purchase / loan payment (cards and MSI repeat by definition). */
function isOneTime(item: FinancialItem): boolean {
  return item.recurrence.frequency === "once" && item.kind !== "credit-card" && item.kind !== "installment-plan";
}

/**
 * The amount and cadence in force on `date` ("+$9,000 /quincena"), and the
 * next rule change after it when there is one ("→ $12,000 (12 dic)").
 */
function ruleText(item: FinancialItem, date: ISODate, sign: "+" | "−"): string {
  const segment = ruleSegmentAt(item, date);
  const amount = segment.amount ?? itemRuleAmount(item) ?? 0;
  let text = `${sign}${formatMoney(amount)} ${frequencyShort(segment.recurrence)}`;
  const next = ruleSegments(item).find((candidate) => candidate.from > date && candidate.change !== undefined);
  if (next) {
    const nextAmount = next.amount ?? amount;
    const cadence = next.recurrence.frequency !== segment.recurrence.frequency || next.recurrence.interval !== segment.recurrence.interval;
    const what = cadence ? `${sign}${formatMoney(nextAmount)} ${frequencyShort(next.recurrence)}` : `${sign}${formatMoney(nextAmount)}`;
    text += ` → ${what} (${formatDateShort(next.from)})`;
  }
  return text;
}

// --- playhead-aware clip detail -------------------------------------------

export function describeItemAt(
  item: FinancialItem,
  doc: FinancialDocument,
  projection: FinancialProjection,
  date: ISODate,
  debtAt: ReadonlyMap<string, number>,
): string {
  // A one-time event is a narrow card: just the amount, whole pesos (the
  // editor shows the cents), so it fits instead of being cut.
  const once = item.recurrence.frequency === "once";
  // Figures that follow the playhead say which day they describe when it is
  // not today ("Al 2 mar: debes $25,513"), next to "Deuda hoy" in the header.
  const at = date === doc.startDate ? "" : `al ${formatDateShort(date)}: `;
  const At = at ? `Al ${formatDateShort(date)}: ` : "";
  switch (item.kind) {
    case "income":
      return once ? `+${formatMoneyWhole(item.amount)}` : ruleText(item, date, "+");
    case "expense":
      return once ? `−${formatMoneyWhole(item.amount)}` : ruleText(item, date, "−");
    case "card-purchase": {
      // An outflow too: "−", and the card it is charged to.
      const card = doc.items.find((candidate) => candidate.id === item.cardId);
      const amount = once ? item.amount : (ruleSegmentAt(item, date).amount ?? item.amount);
      return card
        ? `−${formatMoney(amount)} con ${card.name}`
        : `−${formatMoney(amount)} (sin tarjeta)`;
    }
    case "loan": {
      const debt = debtAt.get(item.id);
      const rule = ruleText(item, date, "−");
      return debt !== undefined && debt > 0 ? `${rule} · ${at}resta ${formatMoneyWhole(debt)}` : rule;
    }
    case "credit-card": {
      const debt = debtAt.get(item.id) ?? item.balance;
      if (item.paymentMode === "statement") {
        // Totalero: the next statement paid in full, never interest.
        for (const point of projection.points) {
          if (point.date < date || point.itemId !== item.id) continue;
          if (point.type !== "credit-card-payment" || point.cashDelta >= 0) continue;
          return `Totalero · pagas ${formatMoneyWhole(-point.cashDelta)} el ${formatDateShort(point.date)} · sin intereses`;
        }
        return debt > 0.5
          ? `Totalero · ${at}debes ${formatMoneyWhole(debt)} · sin intereses`
          : "Totalero · sin saldo";
      }
      if (debt <= 0.5) return `${At ? `${At}liquidada` : "Liquidada"} · tasa ${item.annualRate}%`;
      // Of a typical monthly payment, how much only feeds the interest
      // (a month of interest on today's balance, same 360-day basis).
      const payment = ruleSegmentAt(item, date).amount ?? item.paymentAmount ?? item.minimumPayment;
      const monthlyInterest = (debt * item.annualRate) / 100 / 12;
      let interest = "";
      if (payment > 0 && monthlyInterest > 0) {
        const share = Math.round((100 * monthlyInterest) / payment);
        interest =
          share >= 100
            ? " · tu pago no cubre el interés"
            : ` · ${share}% de tu pago es interés`;
      }
      return `${At ? `${At}debes` : "Debes"} ${formatMoneyWhole(debt)}${interest} · tasa ${item.annualRate}%`;
    }
    case "installment-plan": {
      const monthly =
        item.installmentsTotal > 0 ? item.originalAmount / item.installmentsTotal : 0;
      const paidSince =
        monthly > 0
          ? Math.round(accountActivity(projection, item.id, doc.startDate, date).payments / monthly)
          : 0;
      const paid = Math.min(item.installmentsTotal, item.installmentsPaid + paidSince);
      // A payment out of your cash every month: "−", and a unit on the count.
      return `−${formatMoney(monthly)}/mes · ${at}${paid} de ${item.installmentsTotal} pagos`;
    }
  }
}

// --- track header meta -----------------------------------------------------

function sameMeta(a: PlaylistTrackMeta, b: PlaylistTrackMeta): boolean {
  return a.title === b.title && a.subtitle === b.subtitle && a.meter === b.meter;
}

// Weight of an item for naming its row: the largest yearly cash impact,
// then the document order.
function mainFirst(
  items: readonly FinancialItem[],
  impacts: ReadonlyMap<string, number>,
): FinancialItem[] {
  return items
    .map((item, index) => ({ item, index, weight: Math.abs(impacts.get(item.id) ?? 0) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map((entry) => entry.item);
}

/** Signed cash impact of every item over the projection. */
export function itemImpacts(projection: FinancialProjection): Map<string, number> {
  const impacts = new Map<string, number>();
  for (const point of projection.points) {
    if (point.cashDelta === 0) continue;
    impacts.set(point.itemId, (impacts.get(point.itemId) ?? 0) + point.cashDelta);
  }
  return impacts;
}

export function buildTrackMeta(
  doc: FinancialDocument,
  projection: FinancialProjection,
  trackOfItem: ReadonlyMap<string, string>,
  payoffs: ReadonlyMap<string, DebtPayoffEstimate>,
  previous: ReadonlyMap<string, PlaylistTrackMeta>,
  // Rows the person never named: their name follows what they hold.
  autoRows: ReadonlySet<string> = new Set(),
): Map<string, PlaylistTrackMeta> {
  const impacts = itemImpacts(projection);
  // What already happened has no event ahead: its row still says its amount.
  for (const movement of happenedMovements(doc)) {
    if (movement.cardId !== undefined) continue;
    impacts.set(movement.id, movement.kind === "income" ? movement.amount : -movement.amount);
  }
  const period = doc.horizonMonths === 12 ? "/año" : ` en ${doc.horizonMonths} meses`;
  const byTrack = new Map<string, FinancialItem[]>();
  for (const item of doc.items) {
    const trackId = trackOfItem.get(item.id);
    if (!trackId) continue;
    let list = byTrack.get(trackId);
    if (!list) {
      list = [];
      byTrack.set(trackId, list);
    }
    list.push(item);
  }

  const trackImpact = new Map<string, number>();
  for (const [trackId, items] of byTrack) {
    let sum = 0;
    for (const item of items) if (item.enabled !== false) sum += impacts.get(item.id) ?? 0;
    trackImpact.set(trackId, sum);
  }

  const metas = new Map<string, PlaylistTrackMeta>();
  for (const [trackId, items] of byTrack) {
    const impact = trackImpact.get(trackId) ?? 0;
    let subtitle: string;
    const only = items.length === 1 ? items[0]! : null;
    if (only && only.enabled === false) {
      subtitle = "Silenciado";
    } else if (only && isDebtKind(only)) {
      const payoff = payoffs.get(only.id);
      if (!payoff) {
        subtitle = `${compactMoney(impact)}${period}`;
      } else if (payoff.payoffDate === null) {
        subtitle = "No se liquida";
      } else {
        // The header is ~20 characters wide: the payoff date is the news.
        subtitle = `Libre en ${formatMonthYear(payoff.payoffDate)}`;
      }
    } else if (only) {
      subtitle = `${impact > 0 ? "+" : ""}${compactMoney(impact)}${period}`;
    } else {
      subtitle = `${items.length} eventos · ${impact > 0 ? "+" : ""}${compactMoney(impact)}`;
    }
    // No meter: an unlabelled 3 px bar read as a fader (UX-44); the
    // subtitle already says the row's weight in words.
    const meta: PlaylistTrackMeta = { subtitle };
    // A row the person never named is titled after what it holds, live
    // (never stored): "Sueldo", "Pago Tarjeta Plata +1". Their own name
    // always wins; an empty row stays "Línea de evento".
    if (autoRows.has(trackId)) {
      const title = derivedRowTitle(mainFirst(items, impacts).map((item) => item.name));
      if (title !== null) meta.title = title;
    }
    const old = previous.get(trackId);
    metas.set(trackId, old && sameMeta(old, meta) ? old : meta);
  }
  return metas;
}

