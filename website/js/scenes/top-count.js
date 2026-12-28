// How many times the app was downloaded: GitHub's own count, every APK of every release added up.
// It counts downloads, not people and not installs. The app itself reports nothing, and that stays so.
const API = 'https://api.github.com/repos/Pavankumar07s/glintguard/releases?per_page=100';
const KEY = 'gg-downloads'; const FRESH = 5 * 60e3; // GitHub allows 60 questions an hour for each address
let said; let reel; let rolling; let started = false; let known = null; let asked = 0;

const store = (v) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const make = (tag, text = '') => { const e = document.createElement(tag); e.textContent = text; return e; };

/** Digits roll like an old counter; commas and the plus stand still. The plus says: this is an older number, by now it may be more. */
function draw() {
  const s = known.n.toLocaleString('en'); said.textContent = s + (known.plus ? '+' : '');
  if (!rolling) { reel.textContent = said.textContent; return; }
  const shape = s.replace(/\d/g, '0');
  if (reel.dataset.shape !== shape) {
    reel.dataset.shape = shape;
    reel.replaceChildren(...[...s].map((c) => { if (!/\d/.test(c)) return make('span', c); const i = make('i'); i.append(make('b', [...'0123456789'].join('\n'))); return i; }), make('em', '+'));
    reel.getBoundingClientRect(); // laid out at 0 first, so that there is something to roll
  }
  reel.lastChild.hidden = !known.plus;
  if (started) [...reel.querySelectorAll('b')].forEach((b, i) => { b.style.transitionDelay = `${i * 90}ms`; b.style.transform = `translateY(${-10 * s.replace(/\D/g, '')[i]}%)`; });
}

async function ask() {
  if (Date.now() - asked < FRESH) return;
  asked = Date.now();
  try {
    const r = await fetch(API, { signal: AbortSignal.timeout?.(8000) }); if (!r.ok) return;
    const n = (await r.json()).flatMap((x) => x.assets).filter((a) => a.name.endsWith('.apk')).reduce((sum, a) => sum + a.download_count, 0);
    if (n > 0) { known = { n, plus: false }; store({ n, at: asked }); draw(); }
  } catch { /* offline, or asked too often: the last number we know stays, with its plus */ }
}

export function count(box, still) {
  rolling = !still; const last = store(); const page = +box.dataset.n;
  if (last?.n > 0 && Date.now() - last.at < FRESH) { known = { n: last.n, plus: false }; asked = last.at; } else known = { n: Math.max(page, last?.n || 0), plus: true };
  said = make('span'); said.className = 'sr'; reel = make('span'); reel.className = 'reel'; reel.setAttribute('aria-hidden', 'true');
  box.replaceChildren(said, reel); draw(); ask();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ask(); });
}
/** The words are on the screen now: let it roll. */
export function startCount() { if (!started && reel) { started = true; draw(); } }
