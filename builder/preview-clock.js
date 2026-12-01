/*
 * POLARIS preview clock: loaded first, and only, into pages shown in Preview
 * (builder/preview.html). Never published.
 *
 * It puts the page on a clock the preview controls, so the opening can be
 * played, paused, and moved to any moment, forwards or back, at any speed,
 * smoothly:
 *   - timers, animation frames, performance.now() and Date.now() run on page time
 *   - every animation (CSS animations and transitions, and element.animate())
 *     is held paused and set to page time each frame, so it shows as it is at
 *     any moment, earlier ones included
 *   - lcars/flow.js hands over its opening (LcarsPreviewClock.opening): a way
 *     to draw it as it is at any moment, and its sound, which starts from any
 *     moment; the clock draws it each frame and plays its sound at 1x
 *   - any other sound only starts while the page plays at 1x
 *   - Math.random() is seeded, so every run of the page matches (Shuffle
 *     loads the page again with another seed)
 *
 * Page time is ms since the page loaded; the preview's times are ms from the
 * opening's start ("lcars-flow:start" from lcars/flow.js), or from load on a
 * page without an opening. The preview window talks to it through
 * parent.PolarisPreview (seed, takeRequest(), attach(clock), key()).
 *
 * Timing dragged on the preview's tracks comes back as retime(): the page's
 * data-flow-steps and data-flow-layers change and the opening is built again
 * at once, at the same moment, playing or not: no reload.
 */
(() => {
  "use strict";
  let host = null;
  try { host = window.parent !== window ? window.parent.PolarisPreview : null; } catch { /* another origin */ }
  if (!host) return;

  const realSetTimeout = window.setTimeout.bind(window);
  const realRAF = window.requestAnimationFrame.bind(window);
  const realNow = performance.now.bind(performance);
  const PERF0 = realNow(), DATE0 = Date.now();

  /* ---- page time ---- */

  let vt = 0;              // page time when last set
  let live = true;         // moving with real time (at rate)
  let rate = 1;
  let since = PERF0;       // real time when vt was last set while live
  const now = () => (live ? vt + (realNow() - since) * rate : vt);
  /** Fix page time where it is now, and go on (or not) from here. */
  const hold = (moving, r = rate) => {
    vt = now();
    since = realNow();
    live = moving;
    rate = r;
  };

  let zero = null;         // page time the opening started
  let again = null;        // after retime(): where to be once the opening starts again ({ t, play, rate })
  let moving = null;       // where the opening is being moved to, once it's built ({ t, play })
  let opening = null;      // from lcars/flow.js: { render(t), sound: { play(from), stop() }, timeline }
  const t = () => (zero == null ? null : Math.max(0, now() - zero));
  const audible = () => live && rate === 1 && !moving; // silent while an opening is built to be moved

  /* ---- seeded randomness ---- */

  let seed = 0;
  const reseed = () => { seed = (Number(host.seed) >>> 0) || 1; };
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  reseed();

  /* ---- timers and frames ---- */

  let nextId = 1;
  const timers = new Map(); // id -> { due, fn, args, every }
  const addTimer = (fn, ms, args, repeat) => {
    const id = nextId++;
    const d = Math.max(0, Number(ms) || 0);
    timers.set(id, { due: now() + d, fn, args, every: repeat ? Math.max(4, d) : 0 });
    return id;
  };
  window.setTimeout = (fn, ms, ...args) => (typeof fn === "function" ? addTimer(fn, ms, args, false) : 0);
  window.setInterval = (fn, ms, ...args) => (typeof fn === "function" ? addTimer(fn, ms, args, true) : 0);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };

  const frames = new Map();
  window.requestAnimationFrame = (fn) => { const id = nextId++; frames.set(id, fn); return id; };
  window.cancelAnimationFrame = (id) => { frames.delete(id); };
  performance.now = () => PERF0 + now();
  Date.now = () => DATE0 + Math.round(now());

  const report = (err) => { try { window.reportError(err); } catch { console.error(err); } };

  /** Run the timers due by page time `limit`, in order (and any they set that fall due by then). */
  function runDue(limit) {
    for (let guard = 0; guard < 5000; guard++) {
      let id = 0, next = null;
      for (const [k, v] of timers) if (v.due <= limit && (!next || v.due < next.due)) { id = k; next = v; }
      if (!next) return;
      if (!live) vt = Math.max(vt, next.due);
      if (next.every) next.due += next.every;
      else timers.delete(id);
      try { next.fn(...next.args); } catch (err) { report(err); }
      noteAnimations();
    }
  }
  function runFrames() {
    if (!frames.size) return;
    const list = [...frames.values()];
    frames.clear();
    const stamp = PERF0 + now();
    for (const fn of list) try { fn(stamp); } catch (err) { report(err); }
    noteAnimations();
  }

  /* ---- animations ---- */

  const born = new WeakMap(); // animation -> page time it began
  const known = new Set();    // every animation in play, finished ones too (so going back shows them again)
  const ended = new WeakSet(); // finished once (its finished promise kept)
  const realAnimate = Element.prototype.animate;
  const adopt = (a) => {
    if (born.has(a)) return;
    born.set(a, now());
    known.add(a);
    a.pause();
  };
  Element.prototype.animate = function (...args) {
    const a = realAnimate.apply(this, args);
    adopt(a);
    a.currentTime = 0;
    return a;
  };
  /** Animations that just began (a class changed, say) begin now. */
  function noteAnimations() {
    for (const a of document.getAnimations()) adopt(a);
  }
  /** Every animation to page time: held paused at its place (finished once, the first time it gets to its end). */
  function setAnimations() {
    noteAnimations();
    const at = now();
    for (const a of known) {
      if (a.playState === "idle") { known.delete(a); continue; } // cancelled, or its CSS gone
      const local = Math.max(0, (at - born.get(a)) * (a.playbackRate || 1));
      const endTime = a.effect?.getComputedTiming?.().endTime;
      if (Number.isFinite(endTime) && local >= endTime && !ended.has(a)) {
        ended.add(a);
        try { a.finish(); } catch { /* cancelled meanwhile */ }
      }
      if (a.playState !== "paused") a.pause();
      a.currentTime = local;
    }
  }

  /* ---- sound ---- */

  // Other sounds (a button's beep, say) only start while the page plays at 1x.
  const contexts = new Set();
  for (const name of ["AudioContext", "webkitAudioContext"]) {
    const C = window[name];
    if (C) window[name] = new Proxy(C, { construct(T, args, nt) { const c = Reflect.construct(T, args, nt); contexts.add(c); return c; } });
  }
  const realResume = window.AudioContext?.prototype.resume;
  const realSuspend = window.AudioContext?.prototype.suspend;
  if (realResume) window.AudioContext.prototype.resume = function () {
    // While held, the page can't start its sound (a click would otherwise set it going out of step).
    return audible() ? realResume.call(this) : Promise.resolve();
  };
  for (const C of [window.AudioScheduledSourceNode, window.AudioBufferSourceNode]) {
    const d = C && Object.getOwnPropertyDescriptor(C.prototype, "start");
    if (d) C.prototype.start = function (...args) { if (audible()) return d.value.apply(this, args); };
  }
  const suspendAll = () => { for (const c of contexts) if (c.state === "running") realSuspend.call(c).catch(() => {}); };
  const resumeAll = () => Promise.race([
    Promise.all([...contexts].map((c) => (c.state === "suspended" ? realResume.call(c).catch(() => {}) : null))),
    new Promise((r) => realSetTimeout(r, 300)),
  ]);

  /* ---- the controls ---- */

  /** Go to t ms from the opening's start (playing on, or not, as before). */
  function seek(ms) {
    if (zero == null) return;
    const target = zero + Math.max(0, ms);
    const sounding = audible();
    if (sounding) opening?.sound.stop();
    const wasLive = live;
    hold(false);
    if (target > vt) runDue(target); // timers that fall due on the way
    vt = target;
    live = wasLive;
    since = realNow();
    runFrames();
    opening?.render(ms);
    setAnimations();
    if (sounding) opening?.sound.play(ms);
  }
  function pause() {
    if (!live) return;
    if (audible()) opening?.sound.stop();
    hold(false);
    setAnimations();
    suspendAll();
  }
  async function play() {
    if (live) return;
    if (rate === 1) await resumeAll();
    if (live) return;
    hold(true);
    if (audible()) opening?.sound.play(t());
  }
  async function setRate(r) {
    if (r === rate || !(r > 0)) return;
    const wasLive = live;
    if (audible()) opening?.sound.stop();
    hold(wasLive, r);
    if (audible()) {
      await resumeAll();
      if (audible()) opening?.sound.play(t());
    }
  }
  function step(ms) {
    pause();
    seek((t() ?? 0) + ms);
  }

  // Real time drives page time: timers often, the opening, animations and frames every frame.
  const pump = () => { if (live) runDue(now()); realSetTimeout(pump, 4); };
  const frame = () => {
    if (live) {
      runDue(now());
      runFrames();
      if (opening && zero != null) opening.render(t());
    }
    setAnimations();
    realRAF(frame);
  };
  pump();
  realRAF(frame);

  /** The opening starts: play it from the start, or do what the preview asked of this load (after a Shuffle). */
  function started() {
    zero = now();
    reseed();
    const ask = again ?? host.takeRequest?.();
    again = null;
    if (!ask) return;
    rate = ask.rate > 0 ? ask.rate : 1;
    // The opening is built as it is when a page loads, with the clock running (silently), and moved
    // there two frames on. Built with the clock held, some pieces kept their first look (hidden, or
    // mid-flare) wherever they were moved to.
    const to = (moving = { t: ask.t || 0, play: !!ask.play });
    hold(true);
    realRAF(() => realRAF(() => {
      if (moving !== to) return; // built again meanwhile (two changes at once): that build moves it
      moving = null;
      hold(false);
      seek(to.t);
      if (to.play) play();
    }));
  }
  document.addEventListener("lcars-flow:start", started, true);
  // A page without an opening keeps time from when it loads.
  addEventListener("DOMContentLoaded", () => { if (!document.querySelector("[data-flow]")) started(); });

  window.LcarsPreviewClock = {
    /** lcars/flow.js hands over its opening as it starts. */
    opening(o) {
      opening = o;
      o.render(t() ?? 0);
      if (audible()) o.sound.play(t() ?? 0);
    },
  };

  // The host's keys reach it when nothing on the page has focus: Space, Home, L, the arrows, Delete
  // and Esc; and Ctrl+Z, Ctrl+Y (undo, redo), Ctrl+1 and Ctrl+2 (the builder's views) in the Timeline.
  addEventListener("keydown", (e) => {
    if (e.target !== document.body && e.target !== document.documentElement) return;
    const mod = e.ctrlKey || e.metaKey;
    const plain = !mod && !e.altKey && /^( |Home|ArrowLeft|ArrowRight|l|L|Delete|Backspace|Escape)$/.test(e.key);
    const command = mod && !e.altKey && /^[zZyY12]$/.test(e.key);
    if (!plain && !command) return;
    e.preventDefault();
    host.key?.(e.key, e.shiftKey, mod);
  });

  const root = () => document.querySelector("[data-flow]");
  const json = (text, fallback) => { try { return JSON.parse(text || "") ?? fallback; } catch { return fallback; } };

  /** The opening's timing as the page has it: data-flow-steps and data-flow-layers. */
  function config() {
    const r = root();
    if (!r) return null;
    const steps = json(r.dataset.flowSteps, {}), layers = json(r.dataset.flowLayers, []);
    return { steps: steps && typeof steps === "object" && !Array.isArray(steps) ? steps : {}, layers: Array.isArray(layers) ? layers : [] };
  }

  /**
   * New timing: the opening is built again with it, from where it is now (playing on if it was).
   * Page time goes back to the opening's start to build it, as it was built when the page loaded,
   * so it starts at the same page time and the page's own effects (blinks, cascades) stay in step.
   * Its sound is let start first, held silent, so the opening plans it as it did then.
   */
  async function retime({ steps, layers }) {
    const r = root();
    if (!r || !window.LcarsFlow || zero == null) return;
    // Built again before the last build has settled (two changes at once): it goes where that one was going.
    const p = moving ?? again;
    again = { t: p?.t ?? t() ?? 0, play: p?.play ?? live, rate };
    moving = null;
    if (audible()) opening?.sound.stop();
    hold(false);
    vt = zero;
    r.dataset.flowSteps = JSON.stringify(steps || {});
    r.dataset.flowLayers = JSON.stringify(layers || []);
    await resumeAll();
    window.LcarsFlow.play(r); // the old opening stays shown on the tracks until the new one hands itself over
  }

  /** Which page of the site this is (from the builder), for saving timing to it. */
  const page = () => document.querySelector('meta[name="polaris-page"]')?.content ?? "";

  host.attach({
    /**
     * Where the opening is: t in ms from its start (null before it starts), and its timeline from
     * lcars/flow.js; settling while it's being built to be moved somewhere (seek after it has).
     */
    state: () => ({ t: (moving ?? again)?.t ?? t(), playing: (moving ?? again)?.play ?? live, settling: !!(moving ?? again), rate, end: opening?.timeline.end ?? 0, timeline: opening?.timeline ?? null, page: page() }),
    // While it's being built (to be moved), the controls change where it goes, not where it is.
    play: () => { const p = moving ?? again; if (p) p.play = true; else play(); },
    pause: () => { const p = moving ?? again; if (p) p.play = false; else pause(); },
    seek: (ms) => { const p = moving ?? again; if (p) p.t = Math.max(0, ms); else seek(ms); },
    step: (ms) => { const p = moving ?? again; if (p) Object.assign(p, { play: false, t: Math.max(0, p.t + ms) }); else step(ms); },
    setRate, config, retime,
  });
})();
