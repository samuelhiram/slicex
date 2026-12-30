// Canvas density of the finance shell: picked from the window height so
// short laptop windows (125–150 % scaling) show more rows.
import { describe, expect, it } from "vitest";
import { FINANCE_PLAYLIST_METRICS } from "../src/finance/mapping";
import {
  COMFORTABLE_MIN_HEIGHT,
  COMPACT_MIN_HEIGHT,
  financeShellMetrics,
  NARROW_HEADER_WIDTH,
  NARROW_MAX_WIDTH,
  type ShellDensity,
  shellDensityFor,
  shellLayoutStyle,
} from "../src/finance/shell-metrics";

describe("shellDensityFor", () => {
  it("tall windows stay comfortable; laptops get compact; very short get tight", () => {
    expect(shellDensityFor(1080)).toBe("comfortable");
    expect(shellDensityFor(COMFORTABLE_MIN_HEIGHT)).toBe("comfortable");
    expect(shellDensityFor(COMFORTABLE_MIN_HEIGHT - 1)).toBe("compact");
    // 1920×1080 at 125 % → ~1536×738 of viewport.
    expect(shellDensityFor(738)).toBe("compact");
    expect(shellDensityFor(COMPACT_MIN_HEIGHT)).toBe("compact");
    expect(shellDensityFor(COMPACT_MIN_HEIGHT - 1)).toBe("tight");
    expect(shellDensityFor(600)).toBe("tight");
  });

  it("an unknown height (no window) falls back to comfortable", () => {
    expect(shellDensityFor(Number.NaN)).toBe("comfortable");
    expect(shellDensityFor(Number.POSITIVE_INFINITY)).toBe("comfortable");
  });
});

/** The column with the names (HEADER_COLUMN "names"), as before the trial. */
const named = (density: ShellDensity, width = Number.POSITIVE_INFINITY) =>
  financeShellMetrics(density, width, "names");

describe("financeShellMetrics", () => {
  it("only the row height (and the money lane) change with the density", () => {
    const comfortable = named("comfortable");
    expect(comfortable).toEqual({ ...FINANCE_PLAYLIST_METRICS, overviewLaneHeight: 40 });
    expect(named("compact")).toEqual({
      ...FINANCE_PLAYLIST_METRICS,
      trackHeight: 60,
      overviewLaneHeight: 40,
    });
    expect(named("tight")).toEqual({
      ...FINANCE_PLAYLIST_METRICS,
      trackHeight: 60,
      overviewLaneHeight: 40,
    });
  });

  it("rows never go below what the track header needs for name + subtitle + meter", () => {
    // track-rows.ts hides the subtitle and the meter under 58 px.
    for (const density of ["comfortable", "compact", "tight"] as const) {
      const metrics = financeShellMetrics(density);
      expect(metrics.trackHeight).toBeGreaterThanOrEqual(58);
      expect(metrics.trackHeight).toBeGreaterThanOrEqual(metrics.trackMinHeight);
      // A slim strip: its cell's 32 px buttons fit, and no more than that.
      expect(metrics.overviewLaneHeight).toBeGreaterThanOrEqual(32);
      expect(metrics.overviewLaneHeight).toBeLessThanOrEqual(40);
    }
  });
});

describe("shellLayoutStyle", () => {
  it("exposes ruler, lane and header width as CSS variables for the overlays", () => {
    const style = shellLayoutStyle(named("compact")) as Record<string, string>;
    expect(style["--pl-ruler-h"]).toBe(`${FINANCE_PLAYLIST_METRICS.rulerHeight}px`);
    expect(style["--pl-lane-h"]).toBe("40px");
    expect(style["--pl-header-w"]).toBe(`${FINANCE_PLAYLIST_METRICS.trackHeaderWidth}px`);
  });
});

describe("the header column on narrow windows", () => {
  it("a phone-width window narrows it (the timeline keeps room); wider ones keep 216 px", () => {
    expect(named("comfortable", 390).trackHeaderWidth).toBe(NARROW_HEADER_WIDTH);
    expect(named("comfortable", NARROW_MAX_WIDTH).trackHeaderWidth).toBe(NARROW_HEADER_WIDTH);
    expect(named("comfortable", NARROW_MAX_WIDTH + 1).trackHeaderWidth).toBe(
      FINANCE_PLAYLIST_METRICS.trackHeaderWidth,
    );
    expect(named("comfortable").trackHeaderWidth).toBe(FINANCE_PLAYLIST_METRICS.trackHeaderWidth);
    // The overlays follow it.
    expect((shellLayoutStyle(named("tight", 390)) as Record<string, string>)["--pl-header-w"]).toBe(`${NARROW_HEADER_WIDTH}px`);
  });
});

describe("the header column with controls only", () => {
  it("is as wide as its four controls at any window width; nothing else changes", () => {
    for (const density of ["comfortable", "compact", "tight", "short"] as const) {
      const metrics = financeShellMetrics(density, 1440, "controls");
      expect(metrics).toEqual({
        ...named(density),
        trackHeaderControlsOnly: true,
        trackHeaderWidth: 120,
      });
      expect(financeShellMetrics(density, 390, "controls")).toEqual(metrics);
    }
  });
});
