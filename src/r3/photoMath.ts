/** The photos of a find are square cut-outs of this many px (RoomProcessor.CROP twice); `cropAt` counts in them. */
export const CUT = 240;

/** Where the thing is in its photo, 0 to 1 across and down. Not told = the middle: that is how the photos are cut. */
export const thingIn = (cropAt: readonly [number, number] | null | undefined): [number, number] => {
  const part = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? Math.min(1, Math.max(0, v / CUT)) : 0.5);
  return [part(cropAt?.[0]), part(cropAt?.[1])];
};

/** `cropAt` of a cut-out round (x, y) of a frame of this size: near the edge it is not the middle (GlintPipeline.cropOffset). */
export function cutAt(x: number, y: number, width: number, height: number): [number, number] {
  const from = (v: number, size: number) => { const f = Math.min(Math.max(0, size - CUT), Math.max(0, v - CUT / 2)); return f - (f % 2); };
  return [x - from(x, width), y - from(y, height)];
}

/** Where the line between the two photos rests, 0 to 1: a quarter of the photo to the right of the thing, so that it is seen lit. */
export const restBeside = (across: number): number => Math.min(0.94, across + 0.25);

/** A square photo as wide as its box, moved up so that the thing is as near the middle as it can be. dp. */
export function squareAt(width: number, height: number, [across, down]: readonly [number, number]): { top: number; x: number; y: number } {
  const top = Math.min(0, Math.max(height - width, height / 2 - down * width));
  return { top, x: across * width, y: top + down * width };
}
