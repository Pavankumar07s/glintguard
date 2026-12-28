// Which part of the room each picture of the walk shows, in degrees: left, right, top, bottom (0, 0 = straight at the bed wall).
// Rendered and cut by work/room/final.sh, explained in work/room/SPEC.md. Sizes in pixels are free, these numbers are not.
export const SPAN = [[-78, 68, 12, -76], [-78, 68, 12, -76], [-64, 62, 12, -76], [-64, 62, 12, -76], [-64, 62, 12, -76], [-64, 62, 12, -76], [-64, 62, 12, -76], [-64, 62, 12, -76]]; // small pictures and maps
const wide = [[-78, 68, 12, -56], [-78, 68, 12, -58], [-64, 62, 12, -60], [-64, 62, 12, -60], [-64, 62, 12, -62], [-64, 62, 8, -64], [-64, 62, 6, -66], [-64, 62, 4, -68]];
const tall = [[-62, 46, 12, -76], [-62, 50, 12, -76], [-58, 56, 12, -76], [-56, 56, 12, -76], [-56, 56, 12, -76], [-56, 56, 12, -76], [-56, 56, 12, -76], [-56, 56, 12, -76]];
/** l: wide windows, 16 px a degree · m: wide windows on weak devices, 10 px · s: upright windows, 12 px */
export const WALK = { l: wide, m: wide, s: tall };
/** the room as a small house, seen from outside: 24 pictures around it, 15 degrees apart, each with a map of distances. Yaw of picture i: from + i * step.
 *  el: how steeply the eye looks down, degrees; d: how far away it is, metres; f: focal length in picture heights; far, deep: map value v (1..255) = far - deep * (v - 1) / 254 metres, 0 = nothing there */
export const HOUSE = { n: 24, from: -172.5, step: 15, el: 32, d: 15.5, f: 1691 / 900, far: 20, deep: 9 };
export const file = (f) => new URL(`../../assets/${f}`, import.meta.url).href;
