// PlaylistInteractionOptions.rightButton: "menu" — the right button opens
// the context menu wherever it is pressed, whatever the tool: a clip's menu
// on a clip, the empty space's menu elsewhere. It never deletes or mutes
// (FL's right-button sweeps of Draw / Paint / Mute). The Zoom tool keeps
// "right button zooms out". The default ("tool") keeps FL parity.
//
// rightButton: "mute" — the right button is the silencer: held, the cursor
// is the Mute tool's and a clip flips (muted ⇄ counted) each time the
// pointer enters it — passing over it again without letting go flips it
// back; one undo entry, reported as a "mute" edit (what ended different);
// never a menu over the timeline, whatever the tool (Zoom zooms out).
//
// rightButton: "delete" — a click on a clip deletes it; a double click with
// the second press held is that silencer, anywhere over the timeline.
import { describe, expect, it } from "vitest";
import {
  createDemoPlaylistState,
  createPlaylistCore,
  DEFAULT_PLAYLIST_METRICS,
  type PlaylistClip,
  type PlaylistState,
  type PlaylistToolId,
} from "../src/playlist-core";
import { createPlaylistInteractionController, type PlaylistEditEvent } from "../src/playlist-interaction";

const M = DEFAULT_PLAYLIST_METRICS;
const WIDTH = 1200;
const HEIGHT = 700;
const PX = 20;

type Listener = (event: Event) => void;

function pointer(x: number, y: number, button: number, timeStamp = 0): PointerEvent {
  return {
    pointerId: 1,
    button,
    detail: 1,
    timeStamp,
    clientX: x,
    clientY: y,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    pointerType: "mouse",
    preventDefault() {},
  } as unknown as PointerEvent;
}

function setup(tool: PlaylistToolId, rightButton?: "tool" | "menu" | "mute" | "delete") {
  const base = createDemoPlaylistState();
  const clips: PlaylistClip[] = [0, 1].map((index) => ({
    id: `c${index}`,
    type: "pattern",
    trackId: base.tracks[0]!.id,
    start: 4 + index * 10,
    duration: 6,
    label: `Clip ${index}`,
    color: "#46b871",
  }));
  const state: PlaylistState = {
    ...base,
    clips,
    selection: { clipIds: [], automationPointIds: [] },
    snap: { mode: "none", lastActiveMode: "beat" },
    markers: [],
  };
  const core = createPlaylistCore(state, { metrics: M });
  core.setViewportSize(WIDTH, HEIGHT);
  core.updateViewport({ pxPerBeat: PX, scrollX: 0, scrollY: 0 });
  core.setTool(tool);
  const listeners = new Map<string, Listener>();
  const host = {
    style: {} as Record<string, string>,
    focus() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: WIDTH, height: HEIGHT }),
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
    setPointerCapture() {},
    releasePointerCapture() {},
    dispatchEvent: () => true,
  } as unknown as HTMLElement;
  const edits: PlaylistEditEvent[] = [];
  const silencer: boolean[] = [];
  // The undo position when each edit was reported.
  const tokens: unknown[] = [];
  const pending: Array<string[] | null> = [];
  const controller = createPlaylistInteractionController(
    host,
    core,
    rightButton
      ? {
          rightButton,
          onEdit: (edit) => {
            edits.push(edit);
            tokens.push(core.historyToken());
          },
          onSilencer: (active) => silencer.push(active),
          onPendingChange: (next) => pending.push(next ? [...next.clipIds] : null),
          toolCursors: { mute: "mute-cursor" },
        }
      : {},
  );
  const centre = (id: string) => {
    const view = core.getPresentation().clipViewsById.get(id)!;
    return { x: view.bodyRect.x + view.bodyRect.width / 2, y: view.bodyRect.y + view.bodyRect.height / 2 };
  };
  // A right-button press on the first clip that sweeps over the second.
  const rightSweep = () => {
    const from = centre("c0");
    const to = centre("c1");
    listeners.get("pointerdown")?.(pointer(from.x, from.y, 2));
    listeners.get("pointermove")?.(pointer(to.x, to.y, 2));
    listeners.get("pointerup")?.(pointer(to.x, to.y, 2));
  };
  // Three rows under the first clip: empty space (taken before any delete).
  const empty = (({ x, y }) => ({ x, y: y + M.trackHeight * 3 }))(centre("c0"));
  const rightClickEmpty = () => {
    listeners.get("pointerdown")?.(pointer(empty.x, empty.y, 2));
    listeners.get("pointerup")?.(pointer(empty.x, empty.y, 2));
  };
  // A right-button press on empty space that sweeps across both clips.
  const rightSweepFromEmpty = () => {
    const a = centre("c0");
    const b = centre("c1");
    listeners.get("pointerdown")?.(pointer(a.x - 3 * PX, a.y, 2));
    listeners.get("pointermove")?.(pointer(a.x, a.y, 2));
    expect(host.style.cursor).toBe("mute-cursor");
    listeners.get("pointermove")?.(pointer(b.x, b.y, 2));
    listeners.get("pointerup")?.(pointer(b.x, b.y, 2));
  };
  const press = (x: number, y: number, at = 0) => listeners.get("pointerdown")?.(pointer(x, y, 2, at));
  const cancel = (x: number, y: number) => listeners.get("pointercancel")?.(pointer(x, y, 2));
  const move = (x: number, y: number) => listeners.get("pointermove")?.(pointer(x, y, 2));
  const release = (x: number, y: number) => listeners.get("pointerup")?.(pointer(x, y, 2));
  return { core, controller, rightSweep, rightClickEmpty, rightSweepFromEmpty, edits, centre, press, move, release, cancel, silencer, pending, tokens, host };
}

describe("rightButton 'menu': the context menu, whatever the tool", () => {
  for (const tool of ["select", "draw", "paint", "mute", "delete", "slice", "slip"] as const) {
    it(`${tool}: a clip's menu on a clip (nothing deleted or muted); the space's menu on empty space`, () => {
      const { core, controller, rightSweep, rightClickEmpty } = setup(tool, "menu");
      rightSweep();
      expect(core.getState().clips.map((clip) => clip.id)).toEqual(["c0", "c1"]);
      expect(core.getState().clips.some((clip) => clip.muted === true)).toBe(false);
      expect(core.getState().contextMenu).toMatchObject({ kind: "clip", clipId: "c0" });
      core.closeContextMenu();
      rightClickEmpty();
      expect(core.getState().contextMenu).toMatchObject({ kind: "background" });
      controller.destroy();
    });
  }

  it("zoom keeps 'right button zooms out'", () => {
    const { core, controller, rightClickEmpty } = setup("zoom", "menu");
    const before = core.getState().viewport.pxPerBeat;
    rightClickEmpty();
    expect(core.getState().viewport.pxPerBeat).toBeLessThan(before);
    expect(core.getState().contextMenu).toBeNull();
    controller.destroy();
  });

  it("the default keeps FL parity: a right-button sweep with Mute deletes, no menu on empty space", () => {
    const { core, controller, rightSweep, rightClickEmpty } = setup("mute");
    rightSweep();
    expect(core.getState().clips).toHaveLength(0);
    rightClickEmpty();
    expect(core.getState().contextMenu).toBeNull();
    controller.destroy();
  });
});

describe("rightButton 'mute': the silencer, whatever the tool", () => {
  for (const tool of ["select", "draw", "paint", "mute", "delete", "slice", "slip"] as const) {
    it(`${tool}: a sweep from empty space mutes what it crosses (one undo, reported); never a menu`, () => {
      const { core, controller, rightSweepFromEmpty, rightClickEmpty, edits } = setup(tool, "mute");
      rightSweepFromEmpty();
      expect(core.getState().clips.map((clip) => [clip.id, clip.muted === true])).toEqual([
        ["c0", true],
        ["c1", true],
      ]);
      expect(core.getState().contextMenu).toBeNull();
      expect(edits).toEqual([
        { kind: "mute", clipIds: ["c0", "c1"], labels: ["Clip 0", "Clip 1"], muted: [true, true] },
      ]);
      rightClickEmpty();
      expect(core.getState().contextMenu).toBeNull();
      core.undo();
      expect(core.getState().clips.some((clip) => clip.muted === true)).toBe(false);
      controller.destroy();
    });
  }

  it("each clip flips: a muted one counts again, a counted one is muted", () => {
    const { core, controller, rightSweep, edits } = setup("select", "mute");
    core.setClipsMuted(["c0"], true);
    rightSweep();
    expect(core.getState().clips.map((clip) => [clip.id, clip.muted === true])).toEqual([
      ["c0", false],
      ["c1", true],
    ]);
    expect(edits).toEqual([
      { kind: "mute", clipIds: ["c0", "c1"], labels: ["Clip 0", "Clip 1"], muted: [false, true] },
    ]);
    controller.destroy();
  });

  it("without letting go, entering it again flips it back; resting on it does not", () => {
    const { core, controller, edits, centre, press, move, release } = setup("select", "mute");
    const muted = () => core.getState().clips.find((clip) => clip.id === "c0")!.muted === true;
    const c0 = centre("c0");
    const outside = { x: c0.x - 4 * PX, y: c0.y };
    press(outside.x, outside.y);
    move(c0.x, c0.y);
    expect(muted()).toBe(true);
    move(c0.x + 5, c0.y);
    move(c0.x - 5, c0.y + 2);
    expect(muted()).toBe(true);
    move(outside.x, outside.y);
    move(c0.x, c0.y);
    expect(muted()).toBe(false);
    move(outside.x, outside.y);
    release(outside.x, outside.y);
    // Back to how it was: nothing to report.
    expect(edits).toEqual([]);
    controller.destroy();
  });

  it("zoom keeps 'right button zooms out'", () => {
    const { core, controller, rightClickEmpty } = setup("zoom", "mute");
    const before = core.getState().viewport.pxPerBeat;
    rightClickEmpty();
    expect(core.getState().viewport.pxPerBeat).toBeLessThan(before);
    controller.destroy();
  });
});

describe("rightButton 'delete': click deletes, double click held silences", () => {
  const ids = (core: { getState(): PlaylistState }) => core.getState().clips.map((clip) => clip.id);
  const muted = (core: { getState(): PlaylistState }) =>
    core.getState().clips.filter((clip) => clip.muted === true).map((clip) => clip.id);

  for (const tool of ["select", "draw", "paint", "mute", "delete", "slice", "slip"] as const) {
    it(`${tool}: a click deletes that clip on release (one undo, reported), never what it is dragged over`, () => {
      const t = setup(tool, "delete");
      const c0 = t.centre("c0");
      t.press(c0.x, c0.y);
      expect(t.pending).toEqual([["c0"]]);
      expect(ids(t.core)).toEqual(["c0", "c1"]);
      t.release(c0.x, c0.y);
      expect(ids(t.core)).toEqual(["c1"]);
      expect(t.edits).toEqual([{ kind: "delete", clipIds: ["c0"], labels: ["Clip 0"] }]);
      expect(t.core.getState().contextMenu).toBeNull();
      t.core.undo();
      expect(ids(t.core)).toEqual(["c0", "c1"]);
      t.controller.destroy();
    });
  }

  it("letting go off the clip, or losing the pointer, deletes nothing; coming back to it does", () => {
    const t = setup("select", "delete");
    const c0 = t.centre("c0");
    const c1 = t.centre("c1");
    t.press(c0.x, c0.y, 0);
    t.move(c1.x, c1.y);
    t.release(c1.x, c1.y);
    t.press(c0.x, c0.y, 5000);
    t.cancel(c0.x, c0.y);
    expect(ids(t.core)).toEqual(["c0", "c1"]);
    expect(t.edits).toEqual([]);
    expect(t.core.canUndo()).toBe(false);
    t.press(c0.x, c0.y, 10000);
    t.move(c1.x, c1.y);
    t.move(c0.x, c0.y);
    t.release(c0.x, c0.y);
    expect(ids(t.core)).toEqual(["c1"]);
    t.controller.destroy();
  });

  it("empty space: one click does nothing; the second, held, silences what it crosses", () => {
    const t = setup("select", "delete");
    const [c0, c1] = [t.centre("c0"), t.centre("c1")];
    const at = { x: c0.x - 4 * PX, y: c0.y };
    t.press(at.x, at.y, 0);
    t.move(c0.x, c0.y);
    t.release(at.x, at.y);
    expect(muted(t.core)).toEqual([]);
    t.press(at.x + 1, at.y, 200);
    expect(t.silencer).toEqual([true]);
    expect(t.host.style.cursor).toBe("mute-cursor");
    t.move(c0.x, c0.y);
    t.move(c1.x, c1.y);
    t.release(c1.x, c1.y);
    expect(t.silencer).toEqual([true, false]);
    expect(ids(t.core)).toEqual(["c0", "c1"]);
    expect(muted(t.core)).toEqual(["c0", "c1"]);
    expect(t.edits.map((edit) => edit.kind)).toEqual(["mute"]);
    t.controller.destroy();
  });

  it("on a clip: what the first click deleted comes back, and is silenced instead", () => {
    const t = setup("select", "delete");
    const c0 = t.centre("c0");
    t.press(c0.x, c0.y, 0);
    t.release(c0.x, c0.y);
    expect(ids(t.core)).toEqual(["c1"]);
    t.press(c0.x, c0.y, 200);
    expect(ids(t.core)).toEqual(["c0", "c1"]);
    expect(muted(t.core)).toEqual(["c0"]);
    t.release(c0.x, c0.y);
    expect(t.edits.map((edit) => edit.kind)).toEqual(["delete", "restore", "mute"]);
    // One step back: as before both clicks.
    t.core.undo();
    expect(ids(t.core)).toEqual(["c0", "c1"]);
    expect(muted(t.core)).toEqual([]);
    expect(t.core.canUndo()).toBe(false);
    t.controller.destroy();
  });

  it("an edit is reported once its undo step exists: the host's 'Deshacer' stays valid", () => {
    const t = setup("select", "delete");
    const [c0, c1] = [t.centre("c0"), t.centre("c1")];
    t.press(c0.x, c0.y, 0);
    t.release(c0.x, c0.y);
    expect(t.tokens).toEqual([t.core.historyToken()]);
    t.press(c1.x - 5 * PX, c1.y, 5000);
    t.release(c1.x - 5 * PX, c1.y);
    t.press(c1.x - 5 * PX, c1.y, 5200);
    t.move(c1.x, c1.y);
    t.release(c1.x, c1.y);
    expect(t.edits.at(-1)!.kind).toBe("mute");
    expect(t.tokens.at(-1)).toBe(t.core.historyToken());
    t.controller.destroy();
  });

  it("two clicks far apart in time or place are two clicks", () => {
    const t = setup("select", "delete");
    const [c0, c1] = [t.centre("c0"), t.centre("c1")];
    t.press(c0.x, c0.y, 0);
    t.release(c0.x, c0.y);
    t.press(c1.x, c1.y, 200);
    t.release(c1.x, c1.y);
    expect(ids(t.core)).toEqual([]);
    t.press(c1.x, c1.y, 5000);
    expect(t.silencer).toEqual([]);
    t.controller.destroy();
  });

  it("something else changed in between: it is not undone", () => {
    const t = setup("select", "delete");
    const c0 = t.centre("c0");
    t.press(c0.x, c0.y, 0);
    t.release(c0.x, c0.y);
    t.core.setClipsMuted(["c1"], true);
    t.press(c0.x, c0.y, 200);
    expect(ids(t.core)).toEqual(["c1"]);
    expect(muted(t.core)).toEqual(["c1"]);
    t.controller.destroy();
  });

  it("zoom keeps 'right button zooms out'", () => {
    const t = setup("zoom", "delete");
    const before = t.core.getState().viewport.pxPerBeat;
    const c0 = t.centre("c0");
    t.press(c0.x, c0.y);
    t.release(c0.x, c0.y);
    expect(t.core.getState().viewport.pxPerBeat).toBeLessThan(before);
    expect(ids(t.core)).toEqual(["c0", "c1"]);
    t.controller.destroy();
  });
});
