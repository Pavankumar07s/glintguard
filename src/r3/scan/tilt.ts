// The tilt guide of the floor turn: how far the phone has to look down, and what is still missing. Pure: Node runs it directly (tools/r3-camera.test.mjs).

/** Degrees below the horizon: from here to there the photos leave no hole under the feet (FloorTrack.steep in FloorLap.kt works it out from the lens). */
export type Aim = readonly [from: number, to: number];

/** Of the A52s: until the native side has said it. */
export const AIM: Aim = [56, 67];

export type Tilt = { /** 0 = straight ahead, 90 = straight down */ down: number; /** whole degrees still to go: over 0 = further down, under 0 = back up, 0 = right */ missing: number };

/** `elevation`: of the camera, over the horizon. */
export function tiltOf(elevation: number, aim: Aim): Tilt {
  const down = Math.min(90, Math.max(0, -elevation));
  const missing = down < aim[0] ? Math.ceil(aim[0] - down) : down > aim[1] ? -Math.ceil(down - aim[1]) : 0;
  return { down, missing };
}

/** A point on the arc round (x, y): 0 degrees to the right, 90 straight down. */
export function onArc(x: number, y: number, r: number, down: number): [number, number] {
  const a = (down * Math.PI) / 180;
  return [x + r * Math.cos(a), y + r * Math.sin(a)];
}

/** SVG path of the arc between two tilts. */
export function arcPath(x: number, y: number, r: number, from: number, to: number): string {
  const [x0, y0] = onArc(x, y, r, from);
  const [x1, y1] = onArc(x, y, r, to);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
