// Puts the room's discs in order, far to near, and leaves out the ones that face away. Runs in a worker; where that is not
// possible, room-gl.js calls Sorter directly. One counting pass over 16 bit keys, no memory thrown away between runs.
export class Sorter {
  /** raw: the file's four bands as RGBA bytes, W pixels wide; the first n discs are used. band: bytes in one band. lo, hi: the corners of the room */
  constructor(raw, W, n, lo, hi, band = n * 4) {
    this.n = n; const X = this.X = new Float32Array(n * 3); const N = this.N = new Int8Array(n * 3); this.wall = new Uint8Array(n);
    this.key = new Uint16Array(n); this.pick = new Uint32Array(n); this.z = new Float32Array(n); this.cnt = new Uint32Array(65537);
    for (let i = 0; i < n; i++) {
      const o = i * 4; const j = i * 3;
      for (let k = 0; k < 3; k++) X[j + k] = lo[k] + ((raw[o + k] * 256 + raw[band + o + k]) / 65520) * (hi[k] - lo[k]);
      let a = (raw[band * 3 + o] / 255) * 2 - 1; let b = (raw[band * 3 + o + 1] / 255) * 2 - 1; const c = 1 - Math.abs(a) - Math.abs(b);
      if (c < 0) { const t = a; a = (1 - Math.abs(b)) * Math.sign(a); b = (1 - Math.abs(t)) * Math.sign(b); }
      const l = 100 / Math.hypot(a, b, c); N[j] = a * l; N[j + 1] = b * l; N[j + 2] = c * l; const w = this.wall[i] = raw[band * 3 + o + 2] >> 5;
      if (w) { N[j] = w === 1 ? 100 : w === 2 ? -100 : 0; N[j + 1] = w === 3 ? 100 : w === 4 ? -100 : 0; N[j + 2] = 0; }
    }
  }
  /** P: where the eye is, d: which way it looks, cull: leave out what faces away. Fills out, returns how many */
  run(P, d, cull, out) {
    const { n, X, N, key, pick, z, cnt } = this; const [px, py, pz] = P; const [dx, dy, dz] = d; let a = 1e9; let b = -1e9; let m = 0;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      const x = X[j] - px; const y = X[j + 1] - py; const h = X[j + 2] - pz;
      if (cull) { const f = N[j] * x + N[j + 1] * y + N[j + 2] * h; if (f > 14 * (Math.abs(x) + Math.abs(y) + Math.abs(h))) continue; }
      const q = x * dx + y * dy + h * dz; z[m] = q; pick[m++] = i; if (q < a) a = q; if (q > b) b = q;
    }
    cnt.fill(0); const s = 65534 / Math.max(1e-6, b - a);
    for (let i = 0; i < m; i++) { const q = (65534 - (z[i] - a) * s) | 0; key[i] = q; cnt[q + 1]++; }
    for (let i = 1; i < 65537; i++) cnt[i] += cnt[i - 1];
    for (let i = 0; i < m; i++) out[cnt[key[i]]++] = pick[i];
    return m;
  }
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let S; self.onmessage = ({ data: m }) => {
    if (m.raw) { S = new Sorter(m.raw, m.W, m.n, m.lo, m.hi, m.band); postMessage({ ready: true }); return; }
    const out = m.buf ? new Uint32Array(m.buf) : new Uint32Array(S.n); const n = S.run(m.P, m.d, m.cull, out); postMessage({ n, buf: out.buffer }, [out.buffer]);
  };
}
