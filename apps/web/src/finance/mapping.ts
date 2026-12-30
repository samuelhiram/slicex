// Pure mapping between financial items and playlist clips.
//
// Time model: 1 beat = 1 day, beat 0 = doc.startDate ("today").
//
// Geometry of an item's clip:
// - Point items (frequency "once", except cards / MSI which are windows):
//   the clip is a fixed-width marker that starts at the occurrence date.
// - Window items (recurring, cards, MSI): the clip spans the recurrence
//   window [startDate, endDate]; an indefinite window runs to the horizon.
// - The schedule phase (anchor) is encoded as content position, exactly like
//   FL encodes where the sample sits inside a clip:
//     anchorBeat = clip.start − contentOffset / stretchRatio
//   so MOVING a clip shifts the paydays, CROPPING an edge does not (the
//   playlist keeps content in place on a left crop), SLIP shifts the paydays
//   inside a fixed window, and SLICE keeps both halves in phase.
// Clips cannot start before beat 0, so a window that began in the past is
// clamped to 0 and its anchor is carried by the content offset.
import {
  addDays,
  diffDays,
  getProjectionRange,
  historyStart,
  isScheduledOn,
  ruleOccurrenceDates,
  type FinancialDocument,
  type FinancialItem,
  type FinancialItemKind,
  type FinancialRecurrence,
  type ISODate,
} from "@slicex/core";
import {
  DEFAULT_PLAYLIST_METRICS,
  createDemoPlaylistState,
  type PlaylistClip,
  type PlaylistMetrics,
  type PlaylistState,
  type PlaylistTrack,
} from "@slicex/canvas";
import { isAutoRowLabel, KIND_COLORS, KIND_LABELS, KIND_ORDER } from "./labels";

// Weeks as "bars", zoom out far enough to see a whole year.
export const FINANCE_PLAYLIST_METRICS: PlaylistMetrics = {
  ...DEFAULT_PLAYLIST_METRICS,
  beatsPerBar: 7,
  minPxPerBeat: 1.5,
  // ONE-row calendar ruler (2026-11-20): "dic 2026" sticky at the left in
  // the same row as the days (rulerSingleRow). 25 px (2026-12-29; it was
  // 34): the 18 px pills with ~3 px of air, centred to the pixel. And a header column wide enough for the item name + its yearly
  // impact.
  rulerHeight: 25,
  rulerSingleRow: true,
  trackHeaderWidth: 216,
  // 3 px of air above and below each card (2026-11-20; it was 7: rows of
  // empty space around a thin bar). A card of 78 px at the normal 84: its
  // label on top (name, amount, dates), its bar under it.
  clipPaddingY: 3,
  trackHeight: 84,
  // The floor for every event line (2026-11-20): 38 px — a 32 px card, its
  // compact label (name, amount, lock) over a 16 px bar. The pad, the
  // arrows, a row's own resize and a saved plan never go below it (the
  // core clamps to it).
  trackMinHeight: 38,
  // The horizontal scrollbar is the timeline navigator (miniature of the
  // year + zoomable window): thicker than the vertical bar, so it is easy
  // to grab and to wheel over (the wheel there moves time).
  scrollbarSize: 20,
  horizontalScrollbarHeight: 28,
};

/**
 * Visual width (days) of a one-time event clip: a week, so at the default
 * zoom the card fits its name and the whole amount.
 */
export const POINT_CLIP_DAYS = 7;
/** Default zoom: ~10 px per day. */
export const FINANCE_DEFAULT_PX_PER_DAY = 10;

export interface ClipGeometry {
  start: number;
  duration: number;
  contentOffset: number;
}

export function isPointItem(item: FinancialItem): boolean {
  return (
    item.recurrence.frequency === "once" &&
    item.kind !== "credit-card" &&
    item.kind !== "installment-plan"
  );
}

/**
 * Whether slicing the clip is financially meaningful. Splitting a
 * one-time event would emit it twice; splitting a card, an MSI plan or a
 * loan with an explicit balance would duplicate a debt stock. Those clips
 * carry `noSlice` so the playlist's Slice tool / Insert cut skip them.
 */
export function isSliceable(item: FinancialItem): boolean {
  if (isPointItem(item)) return false;
  if (item.kind === "credit-card" || item.kind === "installment-plan") return false;
  if (item.kind === "loan" && item.balance !== undefined) return false;
  return true;
}

/**
 * Debts whose clip ENDS WHERE THEY ARE PAID OFF: revolving cards and loans
 * with an explicit balance and no end date. Their right edge is derived
 * (the bridge pins it to the payoff) and dragging it is a goal-seek: "free
 * on that date" → the payment that gets you there. Their recurrence end is
 * therefore never read from the clip.
 */
export function isPayoffPinned(item: FinancialItem): boolean {
  if (item.kind === "credit-card") return item.recurrence.endDate === undefined;
  return (
    item.kind === "loan" &&
    item.balance !== undefined &&
    item.recurrence.endDate === undefined
  );
}

/**
 * Whether its dates are fixed on the timeline when the person never chose:
 * a window with a start AND an end (an expense "until June", a loan with
 * its last payment) and an MSI plan (its months are its range) are fixed;
 * a one-time event (one date) and anything open-ended — revolving cards and
 * balance loans included, whose end is a result (their right edge is the
 * "free by then" goal-seek) — move freely.
 */
export function datesLockedByDefault(item: FinancialItem): boolean {
  if (item.kind === "installment-plan") return true;
  if (isPointItem(item) || isPayoffPinned(item)) return false;
  return item.recurrence.endDate !== undefined;
}

/** Whether dragging it on the timeline leaves its dates alone (its clip's lock). */
export function isDatesLocked(item: FinancialItem): boolean {
  return item.lockDates ?? datesLockedByDefault(item);
}

/**
 * `item` with its lock set to `locked`: stored (lockDates) only when it
 * differs from the default, so a lock put back where it was leaves no
 * trace. The same item when nothing changes.
 */
export function withDatesLocked<T extends FinancialItem>(item: T, locked: boolean): T {
  const explicit = locked !== datesLockedByDefault(item);
  if (explicit ? item.lockDates === locked : item.lockDates === undefined) return item;
  const next = { ...item };
  if (explicit) next.lockDates = locked;
  else delete next.lockDates;
  return next;
}

export function beatOf(doc: FinancialDocument, date: ISODate): number {
  return diffDays(doc.startDate, date);
}

export function dateOf(doc: FinancialDocument, beat: number): ISODate {
  return addDays(doc.startDate, Math.floor(beat));
}

/** Exclusive end beat of the projection range. */
export function horizonBeat(doc: FinancialDocument): number {
  return diffDays(doc.startDate, getProjectionRange(doc).to) + 1;
}

/**
 * Where an open-ended ("indefinido") window is drawn to: one day PAST the
 * horizon. That keeps "indefinite" a geometric fact (it survives undo,
 * paste and slice) and distinct from a finite window that ends exactly on
 * the horizon date.
 */
export function openEndBeat(doc: FinancialDocument): number {
  return horizonBeat(doc) + 1;
}

/**
 * How far back the timeline goes: the beat (< 0) of the plan's first
 * remembered day (FinancialDocument.history), or 0 when it has no past.
 */
export function pastStartBeat(doc: FinancialDocument): number {
  const start = historyStart(doc);
  return start === null ? 0 : Math.min(0, beatOf(doc, start));
}

export function itemColor(item: FinancialItem): string {
  return item.color ?? KIND_COLORS[item.kind];
}

/**
 * Canonical stored form. One-time events are `{ once, startDate, endDate:
 * startDate }` with no anchor (the date the editor shows is the date that
 * happens). With the plan (`doc`), a recurring income / expense / card
 * purchase starts at its first payment (startsAtFirstPayment). Everything
 * else is kept as is.
 */
export function canonicalItem<T extends FinancialItem>(item: T, doc?: FinancialDocument): T {
  if (!isPointItem(item)) return doc ? startingAtFirstPayment(doc, item) : item;
  const rule = item.recurrence;
  if (rule.anchorDate === undefined && rule.endDate === rule.startDate) return item;
  return {
    ...item,
    recurrence: { frequency: "once", startDate: rule.startDate, endDate: rule.startDate },
  };
}

/**
 * Recurring incomes, expenses and card purchases start where they start
 * having effect: their first payment (2026-11-23 — a quincena "desde hoy",
 * 23 nov, used to open with a week of nothing before its 30 nov). A debt
 * has effect from its start (its balance; its line shows it), a one-time
 * event is its own day.
 */
export function startsAtFirstPayment(item: FinancialItem): boolean {
  return (
    !isPointItem(item) &&
    (item.kind === "income" || item.kind === "expense" || item.kind === "card-purchase")
  );
}

// Every cadence but "cada N días / meses" pays within two months: looked at first.
const FIRST_PAYMENT_LOOKAHEAD_DAYS = 62;

/**
 * The beat of the first payment of `item` drawn from `fromBeat` to `toBeat`
 * (exclusive) — where it starts having effect — when that is after
 * `fromBeat`; null when it starts on a payment already, for the kinds that
 * have effect from their start, or with no payment in there.
 */
export function firstPaymentBeat(
  doc: FinancialDocument,
  item: FinancialItem,
  fromBeat: number,
  toBeat: number,
): number | null {
  if (!startsAtFirstPayment(item)) return null;
  const first = Math.ceil(fromBeat - EPS);
  const last = Math.ceil(toBeat - EPS) - 1;
  if (last < first) return null;
  const from = dateOf(doc, first);
  // The common case — it starts on a payday — costs one day's check.
  if (isScheduledOn(item, from)) return null;
  const to = dateOf(doc, last);
  const near = addDays(from, FIRST_PAYMENT_LOOKAHEAD_DAYS);
  let dates = ruleOccurrenceDates(item, { from, to: near < to ? near : to });
  if (dates.length === 0 && near < to) dates = ruleOccurrenceDates(item, { from: addDays(near, 1), to });
  if (dates.length === 0) return null;
  const date = dates[0]!;
  // A rule change ("a partir de aquí") at or before it: its segments start
  // where they were set; the window is left as is.
  if (item.ruleChanges?.some((change) => change.from <= date)) return null;
  const beat = beatOf(doc, date);
  return beat > first ? beat : null;
}

/**
 * `item` starting at its first payment (startsAtFirstPayment), the phase
 * kept (its anchor stays where it was): the same object when it does
 * already. The form `deriveRecurrence` gives a clip trimmed to it.
 */
function startingAtFirstPayment<T extends FinancialItem>(doc: FinancialDocument, item: T): T {
  if (!startsAtFirstPayment(item)) return item;
  const rule = item.recurrence;
  const start = Math.max(0, beatOf(doc, rule.startDate));
  const end = rule.endDate !== undefined ? beatOf(doc, rule.endDate) + 1 : openEndBeat(doc);
  const first = firstPaymentBeat(doc, item, start, end);
  if (first === null) return item;
  const startDate = dateOf(doc, first);
  const anchor = rule.anchorDate ?? rule.startDate;
  const recurrence: FinancialRecurrence = { ...rule, startDate };
  if (anchor !== startDate) recurrence.anchorDate = anchor;
  else delete recurrence.anchorDate;
  return { ...item, recurrence };
}

export function itemClipGeometry(
  doc: FinancialDocument,
  item: FinancialItem,
): ClipGeometry {
  const rule = item.recurrence;
  if (isPointItem(item)) {
    const date = beatOf(doc, rule.anchorDate ?? rule.startDate);
    const start = Math.max(0, date);
    return { start, duration: POINT_CLIP_DAYS, contentOffset: start - date };
  }
  const anchorBeat = beatOf(doc, rule.anchorDate ?? rule.startDate);
  const startBeat = beatOf(doc, rule.startDate);
  const endExclusive =
    rule.endDate !== undefined ? beatOf(doc, rule.endDate) + 1 : openEndBeat(doc);
  // Where it starts having effect: today at the earliest, a recurring
  // income / expense / purchase at its first payment.
  const from = Math.max(0, startBeat);
  const start = firstPaymentBeat(doc, item, from, endExclusive) ?? from;
  const end = Math.max(start + 1, endExclusive);
  return { start, duration: end - start, contentOffset: start - anchorBeat };
}

export interface ObservedGeometry {
  start: number;
  duration: number;
}

const EPS = 1e-6;

/** Anchor (phase) of the clip's content, in beats. */
export function clipAnchorBeat(clip: PlaylistClip): number {
  const ratio = clip.stretchRatio && clip.stretchRatio > 0 ? clip.stretchRatio : 1;
  return clip.start - (clip.contentOffset ?? 0) / ratio;
}

/**
 * Date (beat) of a one-time event drawn as `clip`: its left edge. Only a
 * clip clamped at beat 0 carries a past date in its content offset. A
 * moved / pasted / slipped event is therefore dated where it is drawn.
 */
export function pointDateBeat(clip: PlaylistClip): number {
  return clip.start > EPS ? clip.start : clipAnchorBeat(clip);
}

/** True when the clip is exactly where `itemClipGeometry` would draw the item. */
export function clipMatchesItem(
  doc: FinancialDocument,
  item: FinancialItem,
  clip: PlaylistClip,
): boolean {
  if (isPointItem(item)) {
    const rule = item.recurrence;
    const date = beatOf(doc, rule.anchorDate ?? rule.startDate);
    return Math.abs(pointDateBeat(clip) - date) <= EPS;
  }
  const geometry = itemClipGeometry(doc, item);
  if (Math.abs(clip.start - geometry.start) > EPS) return false;
  if (Math.abs(clipAnchorBeat(clip) - (geometry.start - geometry.contentOffset)) > EPS) {
    return false;
  }
  // A payoff-pinned debt's length is derived, not part of the item.
  if (isPayoffPinned(item)) return true;
  return Math.abs(clip.duration - geometry.duration) <= EPS;
}

/**
 * Inverse of itemClipGeometry: the recurrence implied by a clip. Returns
 * the SAME object when nothing changed (callers use identity to detect
 * changes); a clip sitting exactly where the item would be drawn always
 * returns the rule untouched, so an item is never rewritten by an
 * unrelated edit.
 *
 * `wasIndefinite`: the item's (for a new clip: its template's)
 * open-endedness before this change. `previous`: the geometry last seen
 * for this clip, or for a brand-new clip its template's (null if none).
 * Open-ended stays open-ended while the clip keeps reaching past the
 * horizon or keeps its length (a move of any size); a finite window
 * becomes open-ended only by ending exactly on the open-end sentinel.
 */
export function deriveRecurrence(
  doc: FinancialDocument,
  item: FinancialItem,
  clip: PlaylistClip,
  previous: ObservedGeometry | null,
  wasIndefinite: boolean,
): FinancialRecurrence {
  const rule = item.recurrence;
  if (clipMatchesItem(doc, item, clip)) return rule;

  if (isPointItem(item)) {
    const date = dateOf(doc, Math.round(pointDateBeat(clip)));
    if (rule.startDate === date && rule.endDate === date && rule.anchorDate === undefined) {
      return rule;
    }
    return { frequency: "once", startDate: date, endDate: date };
  }

  const anchorBeat = Math.round(clipAnchorBeat(clip));
  const anchorDate = dateOf(doc, anchorBeat);

  const startBeat = Math.round(clip.start);
  const endExclusive = Math.round(clip.start + clip.duration);
  // A window that began before today is drawn clamped at 0. Keep the real
  // past start as long as the clip still sits at 0.
  const startDate =
    startBeat <= 0 && beatOf(doc, rule.startDate) < 0
      ? rule.startDate
      : dateOf(doc, startBeat);

  const openEnd = openEndBeat(doc);
  const sameLength =
    previous !== null && Math.abs(previous.duration - clip.duration) <= EPS;
  const indefinite = isPayoffPinned(item)
    ? true
    : wasIndefinite
      ? endExclusive >= openEnd || sameLength
      : endExclusive === openEnd;
  const endDate = indefinite ? undefined : dateOf(doc, endExclusive - 1);

  const nextAnchor = anchorDate === startDate ? undefined : anchorDate;
  if (
    rule.startDate === startDate &&
    rule.endDate === endDate &&
    (rule.anchorDate ?? rule.startDate) === (nextAnchor ?? startDate)
  ) {
    return rule;
  }
  const next: FinancialRecurrence = { frequency: rule.frequency, startDate };
  if (rule.interval !== undefined) next.interval = rule.interval;
  if (rule.flexibleDay === true) next.flexibleDay = true;
  if (endDate !== undefined) next.endDate = endDate;
  if (nextAnchor !== undefined) next.anchorDate = nextAnchor;
  return next;
}

const POINT_TRACK_LABELS: Readonly<Record<FinancialItemKind, string>> = {
  income: "Ingresos únicos",
  expense: "Gastos únicos",
  loan: "Pagos de préstamo",
  "credit-card": "Tarjetas",
  "card-purchase": "Compras con tarjeta",
  "installment-plan": "MSI",
};

export function pointTrackId(kind: FinancialItemKind, lane = 0): string {
  return lane === 0 ? `trk-once-${kind}` : `trk-once-${kind}-${lane + 1}`;
}

/** True when `trackId` is one of the shared one-time lanes of `kind`. */
export function isPointTrackOf(trackId: string, kind: FinancialItemKind): boolean {
  const base = pointTrackId(kind);
  return trackId === base || trackId.startsWith(`${base}-`);
}

/**
 * Whether a saved row's label was given by the app, not by the person: the
 * app used to name rows after their first item ("Sueldo", "Nu") or kind
 * ("Gastos únicos", "Gastos únicos 2"). Such rows now take the automatic
 * name ("Línea de evento" / "… de eventos"); a name the person typed stays.
 * - shared one-time rows: their kind's default name (± a number);
 * - a row made for one item (`trk-<itemId>`): that item's name, or the
 *   item is gone (nothing left to tell it apart);
 * - any other row named exactly like one of the plan's items.
 */
function appGivenRowLabel(
  track: PlaylistTrack,
  doc: FinancialDocument,
  itemNames: ReadonlySet<string>,
): boolean {
  if (isAutoRowLabel(track.label)) return true;
  // Rows a one-time item opened when its kind had none ("Gasto (único)").
  for (const kind of KIND_ORDER) {
    if (track.label === `${KIND_LABELS[kind]} (único)`) return true;
  }
  for (const kind of KIND_ORDER) {
    if (!isPointTrackOf(track.id, kind)) continue;
    const base = POINT_TRACK_LABELS[kind];
    return track.label === base || new RegExp(`^${base} \\d+$`).test(track.label);
  }
  if (track.id.startsWith("trk-")) {
    const item = doc.items.find((candidate) => `trk-${candidate.id}` === track.id);
    if (!item || item.name === track.label) return true;
  }
  return itemNames.has(track.label);
}

export function itemTrackId(item: FinancialItem): string {
  return isPointItem(item) ? pointTrackId(item.kind) : `trk-${item.id}`;
}

export function itemToClip(
  doc: FinancialDocument,
  item: FinancialItem,
  trackId: string,
): PlaylistClip {
  const geometry = itemClipGeometry(doc, item);
  const clip: PlaylistClip = {
    id: item.id,
    type: "pattern",
    trackId,
    start: geometry.start,
    duration: geometry.duration,
    label: item.name,
    color: itemColor(item),
    sourceId: item.id,
  };
  if (geometry.contentOffset !== 0) clip.contentOffset = geometry.contentOffset;
  if (item.enabled === false) clip.muted = true;
  if (!isSliceable(item)) clip.noSlice = true;
  if (isDatesLocked(item)) clip.timeLocked = true;
  return clip;
}

/**
 * Where the person put things: every track (row) of the playlist, empty
 * ones included, and the track each item's clip sits on. Persisted with
 * the plan so rows never vanish on reload or when switching futures — like
 * FL's playlist, tracks are a place, not a by-product of the items.
 */
export interface FinancialTrackLayout {
  tracks: PlaylistTrack[];
  /** item id -> track id */
  placement: Record<string, string>;
  /** The lines' height the corner pad set (rows without their own too). */
  rowHeight?: number;
}

/**
 * Playlist state for a financial document. With a saved `layout`, its
 * tracks come first (in order, empty ones too) and every item whose track
 * still exists and is free at its dates goes back there. Everything else
 * (new items, a first visit) gets the default placement below them: one
 * track per window item (grouped by kind) and shared lanes per kind for
 * one-time events.
 */
export function createFinancialPlaylistState(
  doc: FinancialDocument,
  layout: FinancialTrackLayout | null = null,
): PlaylistState {
  const base = createDemoPlaylistState();
  // Lanes are the engine's business (it stacks clips that meet in time and
  // sizes each row to its lanes): never trust a stored count. Names the app
  // gave become automatic again (see appGivenRowLabel).
  const itemNames = new Set(doc.items.map((item) => item.name));
  const tracks: PlaylistTrack[] = layout
    ? layout.tracks.map(({ lanes: _lanes, ...track }) =>
        appGivenRowLabel(track, doc, itemNames) ? { ...track, label: "" } : { ...track },
      )
    : [];
  const trackIds = new Set(tracks.map((track) => track.id));
  const clips: PlaylistClip[] = [];
  const uniqueId = (id: string): string => {
    let candidate = id;
    for (let n = 2; trackIds.has(candidate); n += 1) candidate = `${id}-${n}`;
    return candidate;
  };

  const pending: FinancialItem[] = [];
  for (const item of doc.items) {
    const trackId = layout?.placement[item.id];
    if (trackId !== undefined && trackIds.has(trackId)) {
      // Back on its row even if it meets another item there: they stack.
      clips.push(itemToClip(doc, item, trackId));
      continue;
    }
    pending.push(item);
  }

  for (const kind of KIND_ORDER) {
    // One-time events share ONE row per kind ("Gastos únicos"): those that
    // meet in time stack in lanes of that row instead of spilling into
    // "Gastos únicos 2", "… 3" rows.
    const pointClips: PlaylistClip[] = [];
    for (const item of pending) {
      if (item.kind !== kind) continue;
      if (isPointItem(item)) {
        pointClips.push(itemToClip(doc, item, ""));
        continue;
      }
      const trackId = uniqueId(itemTrackId(item));
      trackIds.add(trackId);
      // Unnamed: "Línea de evento" until the person names it (labels.ts).
      tracks.push({ id: trackId, label: "", color: KIND_COLORS[kind] });
      clips.push(itemToClip(doc, item, trackId));
    }
    pointClips.sort((a, b) => a.start - b.start);
    for (const clip of pointClips) {
      let track = tracks.find(
        (candidate) => isPointTrackOf(candidate.id, kind) && !candidate.locked,
      );
      if (!track) {
        let lane = 0;
        while (trackIds.has(pointTrackId(kind, lane))) lane += 1;
        track = {
          id: pointTrackId(kind, lane),
          label: "",
          color: KIND_COLORS[kind],
        };
        trackIds.add(track.id);
        tracks.push(track);
      }
      clips.push({ ...clip, trackId: track.id });
    }
  }

  return {
    ...base,
    tracks: tracks.length > 0 ? tracks : [{ id: "trk-empty", label: "", color: "#888888" }],
    clips,
    // "Today" is drawn by the calendar axis (a pill on the ruler).
    markers: [],
    // It opens on today; the remembered past is to the left of it.
    viewport: {
      ...base.viewport,
      scrollX: 0,
      scrollY: 0,
      pxPerBeat: FINANCE_DEFAULT_PX_PER_DAY,
      ...(pastStartBeat(doc) < 0 ? { minBeat: pastStartBeat(doc) } : {}),
    },
    snap: { mode: "beat", lastActiveMode: "beat" },
    selection: { clipIds: [], automationPointIds: [] },
    playPosition: { time: 0, isRunning: false },
    // The lines' height the corner pad left (the core takes it as its rows'
    // default).
    ...(layout?.rowHeight !== undefined ? { rowHeight: layout.rowHeight } : {}),
  };
}

/** The layout of a playlist state (see FinancialTrackLayout). */
/**
 * "Ordenar por tipo" (2026-11-20): every item on an event line of its own,
 * grouped by kind — incomes, expenses, then the debts (KIND_ORDER) — and,
 * within a kind, in the plan's order, whatever the rows held before. The
 * items fill the FIRST lines, one after another, nothing empty in between;
 * lines the person named that end up empty go after them; plain empty lines
 * go (the endless rows below draw the same). Each new line keeps what its
 * item's line said — excluded, solo, locked, its height — and a name the
 * person gave when that line held only this item. Pure; null when the rows
 * already are like this.
 */
export function arrangementByKind(
  doc: FinancialDocument,
  state: PlaylistState,
): { tracks: PlaylistTrack[]; placement: Record<string, string> } | null {
  const trackById = new Map(state.tracks.map((track) => [track.id, track]));
  const clipById = new Map(state.clips.map((clip) => [clip.id, clip]));
  const itemIds = new Set(doc.items.map((item) => item.id));
  const clipsPerTrack = new Map<string, number>();
  const holdsOthers = new Set<string>();
  for (const clip of state.clips) {
    clipsPerTrack.set(clip.trackId, (clipsPerTrack.get(clip.trackId) ?? 0) + 1);
    if (!itemIds.has(clip.id)) holdsOthers.add(clip.trackId);
  }
  // Kept as they are, after the items: lines holding something that is not
  // an item (never in a plan), and named lines left empty.
  const kept = state.tracks.filter(
    (track) =>
      holdsOthers.has(track.id) || ((clipsPerTrack.get(track.id) ?? 0) === 0 && !isAutoRowLabel(track.label)),
  );
  const used = new Set(kept.map((track) => track.id));
  const tracks: PlaylistTrack[] = [];
  const placement: Record<string, string> = {};
  for (const kind of KIND_ORDER) {
    for (const item of doc.items) {
      if (item.kind !== kind || !clipById.has(item.id)) continue;
      const from = trackById.get(clipById.get(item.id)!.trackId);
      let id = `trk-${item.id}`;
      for (let n = 2; used.has(id); n += 1) id = `trk-${item.id}-${n}`;
      used.add(id);
      const alone = from !== undefined && clipsPerTrack.get(from.id) === 1;
      const track: PlaylistTrack = {
        id,
        label: alone && !isAutoRowLabel(from.label) ? from.label : "",
        color: KIND_COLORS[kind],
      };
      if (from?.muted) track.muted = true;
      if (from?.soloed) track.soloed = true;
      if (from?.locked) track.locked = true;
      if (from?.height !== undefined) track.height = from.height;
      tracks.push(track);
      placement[item.id] = id;
    }
  }
  tracks.push(...kept);
  // Already so: the same lines on top, each item on its own, and nothing
  // below them but plain empty lines.
  const same =
    tracks.every((track, index) => state.tracks[index]?.id === track.id) &&
    state.tracks
      .slice(tracks.length)
      .every((track) => (clipsPerTrack.get(track.id) ?? 0) === 0 && isAutoRowLabel(track.label)) &&
    Object.entries(placement).every(
      ([itemId, trackId]) => clipById.get(itemId)!.trackId === trackId && (clipById.get(itemId)!.lane ?? 0) === 0,
    );
  return same ? null : { tracks, placement };
}

export function trackLayoutOf(
  state: PlaylistState,
  isItem: (clipId: string) => boolean,
): FinancialTrackLayout {
  const placement: Record<string, string> = {};
  const used = new Set<string>();
  for (const clip of state.clips) {
    used.add(clip.trackId);
    if (isItem(clip.id)) placement[clip.id] = clip.trackId;
  }
  // Trailing rows that are still plain endless rows (empty, auto-named,
  // untouched — e.g. materialised by a right-click) are not saved: the
  // endless rows below draw the same thing anyway.
  let end = state.tracks.length;
  while (end > 1) {
    const track = state.tracks[end - 1]!;
    const pristine =
      !used.has(track.id) &&
      track.id.startsWith("track-") &&
      isAutoRowLabel(track.label) &&
      track.muted !== true &&
      track.locked !== true &&
      track.height === undefined;
    if (!pristine) break;
    end -= 1;
  }
  return {
    // Solo is a listening mode, not part of the plan; lanes are derived by
    // the engine from the clips (rebuilt on load).
    tracks: state.tracks
      .slice(0, end)
      .map(({ soloed: _soloed, lanes: _lanes, ...track }) => track),
    placement,
    ...(state.rowHeight !== undefined ? { rowHeight: state.rowHeight } : {}),
  };
}

/** A FinancialTrackLayout read back from storage, or null when malformed. */
export function parseTrackLayout(value: unknown): FinancialTrackLayout | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { tracks?: unknown; placement?: unknown; rowHeight?: unknown };
  if (!Array.isArray(raw.tracks) || !raw.placement || typeof raw.placement !== "object") return null;
  const tracks: PlaylistTrack[] = [];
  const seen = new Set<string>();
  for (const entry of raw.tracks) {
    if (!entry || typeof entry !== "object") continue;
    const track = entry as Partial<PlaylistTrack>;
    if (typeof track.id !== "string" || seen.has(track.id)) continue;
    seen.add(track.id);
    const next: PlaylistTrack = {
      id: track.id,
      label: typeof track.label === "string" ? track.label : track.id,
      color: typeof track.color === "string" ? track.color : "#888888",
    };
    if (track.muted === true) next.muted = true;
    if (track.locked === true) next.locked = true;
    if (typeof track.height === "number" && Number.isFinite(track.height)) next.height = track.height;
    tracks.push(next);
  }
  const placement: Record<string, string> = {};
  for (const [itemId, trackId] of Object.entries(raw.placement as Record<string, unknown>)) {
    if (typeof trackId === "string" && seen.has(trackId)) placement[itemId] = trackId;
  }
  const rowHeight =
    typeof raw.rowHeight === "number" && Number.isFinite(raw.rowHeight) && raw.rowHeight > 0
      ? raw.rowHeight
      : undefined;
  return rowHeight !== undefined ? { tracks, placement, rowHeight } : { tracks, placement };
}
