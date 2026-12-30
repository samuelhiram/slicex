// Play-position knob on the ruler (chromeGraphics): a small downward
// pointer at the bottom edge of the ruler, so the date labels stay legible.
// The full-height line lives on the overlay layer (drawTimelineOverlay) so
// it is clipped by the timeline mask.
import type { Graphics } from "pixi.js";
import type { PlaylistPresentation } from "../../playlist-core";
import { COLORS } from "../palette";

export const PLAY_KNOB_HALF_WIDTH = 5;
export const PLAY_KNOB_HEIGHT = 7;
/** A slim ruler gets a shorter knob: it stays under the date labels. */
const PLAY_KNOB_MAX_SHARE = 0.2;

export function drawPlayPositionRulerMarker(
  graphics: Graphics,
  presentation: PlaylistPresentation,
): void {
  const { metrics, playPosition } = presentation;
  if (!playPosition.isVisible) return;
  const x = playPosition.x + 0.5;
  const bottom = metrics.rulerHeight;
  const height = Math.min(PLAY_KNOB_HEIGHT, Math.round(bottom * PLAY_KNOB_MAX_SHARE));
  graphics
    .moveTo(x - PLAY_KNOB_HALF_WIDTH, bottom - height)
    .lineTo(x + PLAY_KNOB_HALF_WIDTH, bottom - height)
    .lineTo(x, bottom)
    .closePath()
    .fill({ color: COLORS.playPosition });
}
