// The explanation request queue (docs/LLM_SPEC.md §4.3, amended by docs/LLM_CRITIQUE.md M6, M9, M13), with every
// outside dependency injected so Node can test it (tools/explain-service.test.mjs). service.ts wires the real ones.
// Node loads this file through type stripping: only `import type`, nothing from react-native.
// The template is always emitted first; the model's text replaces it only after validate() passes.
import type {
  AiBudget, AiDownloadEvent, AiGenerateRequest, AiGenerateResult, AiModelId, AiModelInfo, AiStateEvent, AiStatus,
  AiTokenEvent,
} from '@glint';

import type * as Core from './core';
import type { ExplainState, ExplainStatus, Explained } from './types';

/** Tune after the A52s measurements (spec §6.3 T3). */
export const SAMPLING = {
  maxTokens: 160, temperature: 0.2, topK: 10, topP: 0.9, seed: 7, repetitionPenalty: 1.05,
  firstTokenTimeoutMs: 20000, totalTimeoutMs: 45000,
};
export const GUARD_MS = 90_000; // JS-side guard over the native timeouts
export const RELEASE_MS = 10_000; // after the guard, free the slot even if the native promise never settles
/** A pause that lands while the app is already in front retries after this long (fixer finding 8). */
export const RESUME_MS = 500;
/** At most one such automatic retry per facts within this window, so a camera that keeps cancelling cannot loop. */
export const RESUME_WINDOW_MS = 10_000;
const CACHE_MAX = 50;

type Sub = { remove(): void };
/** The part of the Glint native module the queue uses. */
export type GlintAi = {
  aiStatus(): AiStatus;
  aiBudget(): AiBudget;
  aiGenerate(req: AiGenerateRequest): Promise<AiGenerateResult>;
  aiCancel(requestId: string): void;
  aiTrace?(step: string, kv: string): void;
  addListener<K extends keyof AiEvents>(name: K, cb: AiEvents[K]): Sub;
};
type AiEvents = {
  onAiToken: (e: AiTokenEvent) => void; onAiState: (e: AiStateEvent) => void; onAiDownload: (e: AiDownloadEvent) => void;
};

export type ExplainDeps = {
  glint: GlintAi;
  core: Pick<typeof Core, 'buildRequest' | 'cacheKey' | 'hashKey' | 'previewSentences' | 'validate'>;
  settings(): { aiExplain: boolean; aiModel: AiModelId | null; aiGpu: boolean };
  /** Calls back each time the app comes to the front. */
  onAppActive(cb: () => void): void;
  isAppActive(): boolean;
  /** Calls back when the scan session is cleared (the cache is dropped then). */
  onSessionCleared(cb: () => void): void;
  now?(): number;
};

export type ExplainService = {
  request(ex: Explained, onUpdate: (s: ExplainState) => void, scope?: string): () => void;
  peek(ex: Explained): ExplainState;
  resumePaused(): void;
  /** "Try again": every explanation on the screen that was skipped, paused or failed asks once more. */
  retry(): void;
  cancelAll(): void;
  clearCache(): void;
};

/** settings.aiModel if installed, else the recommended model if installed, else the first installed one. */
export function pickInstalled(s: AiStatus, id: AiModelId | null): AiModelInfo | null {
  const order = [s.models.find((m) => m.id === id), s.models.find((m) => m.recommended), ...s.models];
  return order.find((m): m is AiModelInfo => !!m && m.installed) ?? null;
}

export const codeOf = (e: unknown): string | null => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : null;
};
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e ?? ''));

const BUDGET_TEXT: Record<AiBudget['reason'], string | null> = {
  ok: null, thermal: 'Phone is warm', power_save: 'Battery saver is on', battery: 'Battery is low', low_memory: 'Memory is low',
};

function base(ex: Explained, status: ExplainStatus, extra?: Partial<ExplainState>): ExplainState {
  return {
    text: ex.text, template: ex.text, source: 'template', status,
    modelName: null, modelId: null, detail: null, errorCode: null, ...extra,
  };
}

type Listener = {
  onUpdate: (s: ExplainState) => void; job: Job | null; done: boolean;
  /** Set while the gate answered no-model / downloading: a finished download asks again (fixer finding 9). */
  waiting: { ex: Explained; scope?: string } | null;
  /** Set while it has no answer because it was skipped (warm phone, battery saver, a newer request) or failed. */
  held: { ex: Explained; scope?: string; why: 'skipped' | 'error' } | null;
};
type Job = {
  key: string; ex: Explained; model: AiModelInfo; scope?: string; subs: Set<Listener>; last: ExplainState;
  requestId: string | null; abandoned: boolean; finished: boolean;
};

export function createExplainService(deps: ExplainDeps): ExplainService {
  const { glint, core } = deps;
  const now = deps.now ?? (() => Date.now());

  const aiAvailable = () => typeof (glint as { aiStatus?: unknown }).aiStatus === 'function';
  const trace = (step: string, kv: Record<string, string | number | boolean | null | undefined>) => {
    if (!aiAvailable() || typeof glint.aiTrace !== 'function') return;
    try {
      glint.aiTrace(step, Object.entries(kv).map(([k, v]) => `${k}=${String(v ?? '').replace(/\s+/g, '_')}`).join(' '));
    } catch {}
  };

  // ---- cache (LRU, keyed by PROMPT_VERSION|modelId|task|hash(prompt): critique M9) ----

  const cache = new Map<string, { text: string; modelId: AiModelId }>();
  const cacheGet = (key: string) => {
    const v = cache.get(key);
    if (v) { cache.delete(key); cache.set(key, v); }
    return v;
  };
  const cachePut = (key: string, v: { text: string; modelId: AiModelId }) => {
    cache.delete(key);
    cache.set(key, v);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  };

  // ---- gates ----

  type Go = { model: AiModelInfo; status: AiStatus; key: string };

  /** Everything that decides without running the model. Returns a final state, or what to run. */
  function gate(ex: Explained, touchCache: boolean): { state: ExplainState } | Go {
    if (!deps.settings().aiExplain) return { state: base(ex, 'off') };
    if (!aiAvailable()) return { state: base(ex, 'unsupported') };
    let st: AiStatus;
    try {
      st = glint.aiStatus();
    } catch (e) {
      return { state: base(ex, 'error', { errorCode: codeOf(e), detail: messageOf(e) }) };
    }
    if (!st.supported || st.state === 'unsupported') return { state: base(ex, 'unsupported') };
    const model = pickInstalled(st, deps.settings().aiModel);
    if (!model) {
      const d = st.downloading;
      return {
        state: d
          ? base(ex, 'downloading', { detail: `${d.total > 0 ? Math.min(100, Math.floor((d.bytes / d.total) * 100)) : 0}%` })
          : base(ex, 'no-model'),
      };
    }
    const key = core.cacheKey(model.id, ex.facts);
    const hit = touchCache ? cacheGet(key) : cache.get(key);
    if (hit) return { state: base(ex, 'cached', { text: hit.text, source: 'model', modelName: model.name, modelId: model.id }) };
    if (st.stuck) {
      return { state: base(ex, 'error', { errorCode: 'E_AI_STUCK', detail: st.lastError, modelName: model.name, modelId: model.id }) };
    }
    return { model, status: st, key };
  }

  // ---- queue: one running request and one pending slot ----

  let running: Job | null = null;
  let pending: Job | null = null;
  const paused = new Map<string, Job>();
  const waiting = new Set<Listener>();
  const held = new Set<Listener>();
  const autoResumed = new Map<string, number>();
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;

  /** Remembers who was turned away, so that the app coming back to the front or retry() can ask again. */
  function hold(sub: Listener, ex: Explained, scope: string | undefined, s: ExplainState) {
    if (sub.done || (s.status !== 'skipped' && s.status !== 'error')) return;
    sub.held = { ex, scope, why: s.status };
    held.add(sub);
  }

  /** `all` = also those that failed: only when the user asks, so that a model that can't load isn't tried over and over. */
  function askAgain(all: boolean) {
    const groups = new Map<Explained, { scope?: string; subs: Listener[] }>();
    held.forEach((sub) => {
      if (!sub.held || (!all && sub.held.why === 'error')) return;
      const g = groups.get(sub.held.ex) ?? { scope: sub.held.scope, subs: [] };
      g.subs.push(sub);
      groups.set(sub.held.ex, g);
    });
    groups.forEach((g, ex) => enqueue(ex, g.subs, g.scope));
  }

  function emit(job: Job, s: ExplainState) {
    job.last = s;
    job.subs.forEach((sub) => {
      if (sub.done) return;
      hold(sub, job.ex, job.scope, s);
      sub.onUpdate(s);
    });
  }

  /** Every subscriber left: drop the job. A running one is cancelled but keeps the slot until native settles (M6). */
  function abandon(job: Job) {
    job.abandoned = true;
    if (pending === job) pending = null;
    if (paused.get(job.key) === job) paused.delete(job.key);
    if (running === job && job.requestId) {
      try { glint.aiCancel(job.requestId); } catch {}
      trace('explain.cancel', { task: job.ex.facts.task, scope: job.scope });
    }
  }

  function release(job: Job) {
    if (running !== job) return;
    running = null;
    const next = pending;
    pending = null;
    if (next && !next.abandoned) start(next);
  }

  function finish(job: Job, s: ExplainState) {
    if (job.finished) return;
    job.finished = true;
    emit(job, s);
  }

  function pause(job: Job) {
    if (job.finished) return;
    job.finished = true;
    emit(job, base(job.ex, 'paused', { modelName: job.model.name, modelId: job.model.id }));
    if (job.abandoned) return;
    paused.set(job.key, job);
    // The 'active' event may already have fired (the background unload settled after the user came back), or the
    // camera cancelled it with the app in front: try again shortly, once per window (fixer finding 8).
    let active = false;
    try { active = deps.isAppActive(); } catch {}
    const lastAuto = autoResumed.get(job.key);
    if (active && (lastAuto == null || now() - lastAuto > RESUME_WINDOW_MS)) {
      autoResumed.set(job.key, now());
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        resumeTimer = null;
        let stillActive = false;
        try { stillActive = deps.isAppActive(); } catch {}
        if (stillActive) service.resumePaused();
      }, RESUME_MS);
    }
  }

  function start(job: Job) {
    running = job;
    const { ex, model } = job;
    const f = ex.facts;
    const requestId = `${f.task}-${core.hashKey(job.key)}-${now().toString(36)}`;
    job.requestId = requestId;
    const meta = { modelName: model.name, modelId: model.id };
    let loaded = false;
    try { const s = glint.aiStatus(); loaded = (s.state === 'ready' || s.state === 'busy') && s.modelId === model.id; } catch {}
    emit(job, base(ex, loaded ? 'writing' : 'loading', meta));

    let settled = false;
    let draft: string | null = null;
    const subs: Sub[] = [];
    try {
      subs.push(glint.addListener('onAiToken', (e: AiTokenEvent) => {
        if (e.requestId !== requestId || settled || job.finished || job.abandoned) return;
        const d = core.previewSentences(e.text, f);
        if (d && d !== draft) {
          draft = d;
          emit(job, base(ex, 'writing', { ...meta, text: d, source: 'draft' }));
        } else if (job.last.status === 'loading') {
          emit(job, { ...job.last, status: 'writing' });
        }
      }));
      subs.push(glint.addListener('onAiState', (e: AiStateEvent) => {
        if (settled || job.finished || job.abandoned || job.last.source === 'draft') return;
        if (e.state === 'loading' && job.last.status !== 'loading') emit(job, { ...job.last, status: 'loading' });
        else if (e.state === 'busy' && job.last.status === 'loading') emit(job, { ...job.last, status: 'writing' });
      }));
    } catch {}

    const gpu = deps.settings().aiGpu && model.gpu;
    trace('explain.facts', { task: f.task, lines: f.lines.length, scope: job.scope });
    trace('explain.request', { model: model.id, task: f.task, few_shot: model.fewShot, gpu });

    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    const guard = setTimeout(() => {
      if (settled) return;
      try { glint.aiCancel(requestId); } catch {}
      trace('explain.fallback', { why: 'guard' });
      finish(job, base(ex, 'fallback', { ...meta, detail: 'timeout' }));
      releaseTimer = setTimeout(() => { if (!settled) release(job); }, RELEASE_MS);
    }, GUARD_MS);

    let call: Promise<AiGenerateResult>;
    try {
      call = glint.aiGenerate({ requestId, modelId: model.id, preferGpu: gpu, ...core.buildRequest(f, model.fewShot), ...SAMPLING });
    } catch (e) {
      call = Promise.reject(e);
    }
    call.then(
      (r) => {
        if (job.abandoned || job.finished) return;
        if (r.finish === 'cancelled') { trace('explain.fallback', { why: 'cancelled' }); pause(job); return; }
        if (r.finish === 'timeout_first' || r.finish === 'timeout_total') {
          trace('explain.fallback', { why: r.finish });
          finish(job, base(ex, 'fallback', { ...meta, detail: 'timeout' }));
          return;
        }
        const v = core.validate(r.text, f);
        trace('explain.validate', {
          ok: v.ok, [v.ok ? 'repairs' : 'reason']: v.ok ? v.repairs.join(',') || 'none' : v.reason,
          first_ms: r.firstTokenMs, tps: r.decodeTokPerSec >= 0 ? r.decodeTokPerSec.toFixed(1) : -1, out: r.outputChunks,
          finish: r.finish, backend: r.backend,
        });
        // tuning aid (logcat only, never leaves the phone): what the model wrote when it was not used
        // Not with names in it: rooms, places and things people named are never logged
        if (!v.ok) console.log(`GLINT_AI_REJECTED ${JSON.stringify({ task: f.task, reason: v.reason, text: f.labels.length ? '' : r.text.slice(0, 200) })}`);
        if (v.ok) {
          cachePut(job.key, { text: v.text, modelId: model.id });
          finish(job, base(ex, 'done', { ...meta, text: v.text, source: 'model' }));
        } else {
          trace('explain.fallback', { why: v.reason });
          finish(job, base(ex, 'fallback', { ...meta, detail: v.reason }));
        }
      },
      (e: unknown) => {
        if (job.abandoned || job.finished) return;
        const code = codeOf(e);
        trace('explain.fallback', { why: code ?? 'error' });
        if (code === 'E_AI_CANCELLED') { pause(job); return; }
        finish(job, base(ex, 'error', { ...meta, errorCode: code ?? 'E_AI_GENERATE', detail: messageOf(e) }));
      },
    ).finally(() => {
      settled = true;
      clearTimeout(guard);
      if (releaseTimer) clearTimeout(releaseTimer);
      subs.forEach((s) => { try { s.remove(); } catch {} });
      release(job);
    });
  }

  /** Gates, then attaches the subscribers to a job for the same facts, or queues a new one. */
  function enqueue(ex: Explained, list: Listener[], scope?: string) {
    const live = list.filter((s) => !s.done);
    if (!live.length) return;
    live.forEach((s) => { s.held = null; held.delete(s); });
    const g = gate(ex, true);
    if ('state' in g) {
      const wait = g.state.status === 'no-model' || g.state.status === 'downloading';
      live.forEach((s) => {
        s.job = null;
        s.waiting = wait ? { ex, scope } : null;
        if (wait) waiting.add(s); else waiting.delete(s);
        s.onUpdate(g.state);
      });
      if (g.state.status === 'cached') trace('explain.cache_hit', { task: ex.facts.task, scope });
      return;
    }
    live.forEach((s) => { s.waiting = null; waiting.delete(s); });
    // same facts already queued or running: share it
    for (const job of [running, pending]) {
      if (job && job.key === g.key && !job.abandoned && !job.finished) {
        live.forEach((s) => { s.job = job; job.subs.add(s); s.onUpdate(job.last); });
        return;
      }
    }
    // a paused job for the same facts starts again with everyone who still waits for it
    const old = paused.get(g.key);
    if (old) {
      paused.delete(g.key);
      old.subs.forEach((s) => { if (!s.done && !live.includes(s)) live.push(s); });
    }
    let budget: AiBudget | null = null;
    try { budget = glint.aiBudget(); } catch {}
    if (budget && !budget.ok) {
      const s = base(ex, 'skipped', { detail: BUDGET_TEXT[budget.reason], modelName: g.model.name, modelId: g.model.id });
      live.forEach((sub) => { sub.job = null; hold(sub, ex, scope, s); sub.onUpdate(s); });
      trace('explain.skip', { reason: budget.reason, task: ex.facts.task });
      return;
    }
    const job: Job = {
      key: g.key, ex, model: g.model, scope, subs: new Set(live), requestId: null, abandoned: false, finished: false,
      last: base(ex, 'queued', { modelName: g.model.name, modelId: g.model.id }),
    };
    live.forEach((s) => { s.job = job; });
    if (!running) { start(job); return; }
    if (pending && !pending.abandoned) {
      // a newer request takes the pending slot; the older one keeps its template
      const prev = pending;
      prev.finished = true;
      emit(prev, base(prev.ex, 'skipped', { modelName: prev.model.name, modelId: prev.model.id }));
    }
    pending = job;
    emit(job, job.last);
  }

  /** A download finished, failed or paused: cards that showed no-model / downloading ask again (fixer finding 9). */
  function retryWaiting() {
    const groups = new Map<Explained, { scope?: string; subs: Listener[] }>();
    waiting.forEach((s) => {
      if (s.done || !s.waiting) return;
      const g = groups.get(s.waiting.ex) ?? { scope: s.waiting.scope, subs: [] };
      g.subs.push(s);
      groups.set(s.waiting.ex, g);
    });
    waiting.clear();
    groups.forEach((g, ex) => enqueue(ex, g.subs, g.scope));
  }

  let listening = false;
  /** App back in front: paused explanations try again (critique M13). A cleared session drops the cache. */
  function installListeners() {
    if (listening) return;
    listening = true;
    try { deps.onAppActive(() => { service.resumePaused(); askAgain(false); }); } catch {}
    try { deps.onSessionCleared(() => cache.clear()); } catch {}
    if (aiAvailable()) {
      try {
        glint.addListener('onAiDownload', (e: AiDownloadEvent) => {
          if (e.state !== 'downloading' && e.state !== 'verifying') retryWaiting();
        });
      } catch {}
    }
  }

  const service: ExplainService = {
    request(ex, onUpdate, scope) {
      installListeners();
      const sub: Listener = { onUpdate, job: null, done: false, waiting: null, held: null };
      enqueue(ex, [sub], scope);
      return () => {
        if (sub.done) return;
        sub.done = true;
        waiting.delete(sub);
        held.delete(sub);
        const job = sub.job;
        if (!job) return;
        job.subs.delete(sub);
        if (job.subs.size === 0) abandon(job);
      };
    },
    peek(ex) {
      const g = gate(ex, false);
      return 'state' in g ? g.state : base(ex, 'queued', { modelName: g.model.name, modelId: g.model.id });
    },
    resumePaused() {
      const jobs = [...paused.values()];
      paused.clear();
      jobs.forEach((j) => enqueue(j.ex, [...j.subs], j.scope));
    },
    retry() {
      service.resumePaused();
      askAgain(true);
    },
    cancelAll() {
      const jobs = [running, pending, ...paused.values()].filter((j): j is Job => !!j);
      paused.clear();
      jobs.forEach((j) => {
        if (!j.finished) { j.finished = true; emit(j, base(j.ex, 'skipped', { modelName: j.model.name, modelId: j.model.id })); }
        abandon(j);
      });
    },
    clearCache() {
      cache.clear();
    },
  };
  return service;
}
