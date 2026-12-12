/** Chrome's pixel delta for one notch of a mouse wheel. */
const NOTCH_PX = 100;
const LINE_PX = 16;
const PAGE_PX = 400;
/** A hard flick shouldn't slam a value into its end in one event. */
const MAX_NOTCHES = 4;

/**
 * Whole notches turned, up is positive, and what is left over. A trackpad sends many tiny deltas that
 * would each round to nothing, so the caller keeps `rest` and hands it back as `carried`.
 */
export function wheelNotches(event: WheelEvent, carried: number): { notches: number; rest: number } {
  // Shift+wheel is sideways scrolling in Chrome: the turn is in deltaX then.
  const turned = event.deltaY === 0 && event.shiftKey ? event.deltaX : event.deltaY;
  let px = -turned;
  if (event.deltaMode === 1) px *= LINE_PX;
  if (event.deltaMode === 2) px *= PAGE_PX;
  // Turning back is a new gesture: what was left from the other direction is dropped.
  const sum = (Math.sign(px) === Math.sign(carried) ? carried : 0) + px;
  const whole = Math.trunc(sum / NOTCH_PX) || 0; // never -0
  return { notches: Math.min(MAX_NOTCHES, Math.max(-MAX_NOTCHES, whole)), rest: sum - whole * NOTCH_PX };
}
