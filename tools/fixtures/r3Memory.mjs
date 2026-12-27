// The storage of src/r3/data/db.ts in memory, with the vault's rules: writes are all or nothing, an entry that can't be
// opened rejects, and it stays there. `history` has a copy of everything after each step: "the app was killed here".
export class Memory {
  constructor(from) {
    this.entries = new Map(from?.entries ?? []);
    this.images = new Map(from?.images ?? []);
    this.broken = new Set();
    this.fail = () => null; // (op, name) => error code or null
    this.history = [];
    this.n = from?.n ?? 0;
  }

  async #step(op, name, run) {
    await null;
    const code = this.fail(op, name);
    if (code) throw Object.assign(new Error(code), { code });
    const out = run();
    if (op !== 'read' && op !== 'list') this.history.push({ entries: new Map(this.entries), images: new Map(this.images), n: this.n, op, name });
    return out;
  }

  read(name) {
    return this.#step('read', name, () => {
      if (this.broken.has(name)) throw Object.assign(new Error('damaged'), { code: 'E_VAULT_CORRUPT' });
      return this.entries.get(name) ?? null;
    });
  }
  write(name, text) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) throw new Error(`bad entry name ${name}`);
    return this.#step('write', name, () => { this.broken.delete(name); this.entries.set(name, text); });
  }
  remove(name) { return this.#step('remove', name, () => { this.broken.delete(name); this.entries.delete(name); }); }
  list(prefix) { return this.#step('list', prefix, () => [...this.entries.keys()].filter((n) => n.startsWith(prefix)).sort()); }
  putImage(uri) {
    return this.#step('putImage', '', () => { const id = `p${++this.n}`; this.images.set(id, uri); return { id, sha256: `sha-${uri}`, bytes: uri.length }; });
  }
  removeImage(id) { return this.#step('removeImage', id, () => { this.images.delete(id); }); }
  wipe() { return this.#step('wipe', '', () => { this.entries.clear(); this.images.clear(); return true; }); }
}

/** A clock and timers that only move when told to. */
export function fakeTime(start = Date.UTC(2026, 11, 25, 17, 11)) {
  let t = start;
  let timers = [];
  return {
    now: () => t,
    set: (x) => { t = x; },
    after(ms, run) {
      const x = { at: t + ms, run };
      timers.push(x);
      return () => { timers = timers.filter((y) => y !== x); };
    },
    pass(ms) {
      t += ms;
      const due = timers.filter((x) => x.at <= t);
      timers = timers.filter((x) => x.at > t);
      due.forEach((x) => x.run());
    },
  };
}
