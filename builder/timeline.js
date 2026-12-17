/*
 * POLARIS Timeline view (View, Timeline: Ctrl+2). Where a page's opening is
 * made: the Build view puts the pieces together, this one says how they come
 * in. Preview stays just a preview.
 *
 *   - the page itself, at the playhead, on the preview clock
 *     (builder/preview-clock.js), with play, pause, stop, frames and speeds
 *   - its tracks, as in a video editor: video tracks hold the opening's asset
 *     sets (the frame, the content, and sets of pieces you make), audio tracks
 *     its sounds (the power-up or the page's own sound, sounds of their own,
 *     a set's sound, and loops: ambience, on this page or every page). Drag a
 *     clip to move it (up and down to another track), its end to change its
 *     length; double-click it for auto timing.
 *   - the project's sounds (Sounds; Add picks a sound file): a sound dragged
 *     onto an audio track plays there, + puts it at the playhead, and a loop
 *     (ambience) goes on under the page; on every page, it carries on from
 *     page to page (site.ambience; a page can go without it, page.quiet)
 *   - pieces picked on the page (click, Shift-click) become a set, or move
 *     to another one, or back out of theirs; a set's line in Asset Sets
 *     opens to what's in it and how it comes in (its effect; lcars/flow.js
 *     comeIn), or each piece its own way
 *   - a new track: drag a clip below the last track of its kind, onto the
 *     row waiting there (or + Video, + Audio)
 *
 * Every change goes to the project (builder.js commit), so Ctrl+Z undoes it,
 * here too. Timing and sounds re-time the page in place; pieces moving
 * between clips build it again, at the same moment. builder.js hands over
 * what this needs (init); it calls show(), changed(), inspector() and key().
 *
 * In the project (page.steps, see cleanTiming in builder.js): "frame",
 * "content", the clips (their numbers: the pieces' Opening step) and "lead"
 * (the lead sound), each with a start and a length in ms (none: auto), and
 * the track it sits on; page.layers are the sounds of their own.
 */
(() => {
  "use strict";
  const $ = (sel) => document.querySelector(sel);
  const FRAME_MS = 1000 / 30; // one frame of 30 a second
  const TAIL = 500;           // the tracks run a little past the opening's end, to see it settle
  const SNAP_PX = 6;          // edges snap to others this close
  const SOUND_IN = 50;        // the opening's sounds start 50 ms in (lcars/flow.js)
  /** Pieces drawn with the frame; the rest come in with the content (lcars/flow.js, BOARD). */
  const FRAME_TYPES = new Set(["elbow", "block", "button", "textbar", "gauge", "frame", "quote"]);
  const MAX_TRACKS = 20;
  /** How a clip can come in (lcars/flow.js EFFECTS); none: each piece its own way. */
  const EFFECTS = [
    ["", "Each piece its own way (auto)"], ["grow", "Grow along"], ["wipe", "Wipe"], ["open", "Open from the middle"],
    ["type", "Type"], ["scan", "Scan down"], ["fade", "Fade"], ["key", "Key on (flicker)"], ["flash", "Flash"],
  ];
  const EFFECT_SHORT = { grow: "Grow", wipe: "Wipe", open: "Open", type: "Type", scan: "Scan", fade: "Fade", key: "Key on", flash: "Flash" };
  const SIDES = [["left", "From the left"], ["right", "From the right"], ["top", "From the top"], ["bottom", "From the bottom"]];
  /** The set as a whole, from one side (lcars/flow.js waves): pieces level with each other come in together. */
  const DIRECTIONS = [["down", "Top down"], ["up", "Bottom up"], ["right", "Left to right"], ["left", "Right to left"]];
  /** How far out of order (lcars/flow.js startShares). */
  const SCATTER = [["", "Exactly"], ["some", "A little"], ["lots", "Scattered"]];
  const YOURS_OPEN_KEY = "polaris:tl-yours-open";

  let api = null;  // from builder.js
  let on = false;  // the view is showing
  const state = {
    seed: (Math.random() * 2 ** 32) >>> 0,
    request: null,      // what the next load of the page should do: { t, play, rate }
    clock: null,        // the page's clock (preview-clock.js)
    rate: 1,
    loop: false,
    url: "",            // the page, as a blob: URL
    built: "",          // what it was built from (its pieces and opening)
    applied: "",        // the timing it has
    toEnd: false,       // go to the opening's end once it's going (opening the view: every piece showing, to pick)
    pick: null,         // the chosen clip ("frame", "content", "step-2", "lead", "layer-1", "step-2-sound")
    picked: new Set(),  // pieces picked on the page
    model: null,        // the clips, as last drawn
    shown: null,        // the timeline drawn
    span: 0,            // ms across the tracks
    dirty: true,        // draw the tracks again
    width: 0,
    scrubbing: null,    // the ruler or lane being scrubbed
    wasPlaying: false,
    fresh: "",          // the sound just added to the project (marked in Sounds)
    showSounds: false,  // open Sounds (a sound was just added)
    yoursOpen: (() => { try { return localStorage.getItem(YOURS_OPEN_KEY) !== "0"; } catch { return true; } })(),
    yoursGroups: new Set(), // the folders of your Sounds opened there
  };

  // The page's clock finds its host here (builder/preview-clock.js).
  window.PolarisPreview = {
    get seed() { return state.seed; },
    takeRequest() { const r = state.request; state.request = null; return r; },
    attach(clock) { state.clock = clock; },
    key(key, shift, mod) {
      if (!on) return;
      if (!mod) return void onKey(key, shift);
      const k = key.toLowerCase();
      if (k === "z") shift ? api.redo() : api.undo();
      else if (k === "y") api.redo();
      else if (key === "1") api.view("build");
    },
  };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const pct = (ms, span) => `${(ms / span) * 100}%`;
  const fileOf = (src) => String(src || "").replace(/^sounds\//, "");

  /* ---- the page ---- */

  let frame, scrub, time, playBtn, loopBtn, tracksEl, rowsEl, ruler;

  const now = () => state.clock?.state() ?? null;
  const ready = () => { const s = now(); return s && s.t != null ? s : null; };

  /** What the page is built from: its pieces and how it opens (timing and sounds apart, which re-time it). */
  const structure = () => {
    const d = api.doc;
    return JSON.stringify([d.file, d.pieces, d.flow, d.sound, d.soundFile, d.cols, d.rows, d.cell]);
  };

  /** Build the page again (in a fresh frame), at the same moment, playing or not. */
  function rebuild() {
    const s = ready();
    state.request = s ? { t: s.t, play: s.playing, rate: state.rate } : { t: 0, play: false, rate: state.rate };
    state.built = structure();
    state.applied = JSON.stringify(api.config());
    const old = state.url;
    state.url = URL.createObjectURL(new Blob([api.html()], { type: "text/html" }));
    state.clock = null;
    frame.src = state.url;
    if (old) setTimeout(() => URL.revokeObjectURL(old), 10000);
  }

  /** Bring the page in line with the project: re-timed in place, or built again if its pieces changed. */
  function sync() {
    if (!on) return;
    if (structure() !== state.built || !state.clock) return rebuild();
    const config = api.config(), applied = JSON.stringify(config);
    if (applied === state.applied) return;
    state.applied = applied;
    state.clock.retime?.(config);
  }

  /* ---- picking pieces on the page ---- */

  // Marks drawn over the page (not outlines on the pieces, which a piece's own reveal would clip away).
  const PICK_CSS = `
    .piece { cursor: pointer; }
    .tl-marks { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }
    .tl-marks > i { position: absolute; box-sizing: border-box; border-radius: 3px; }
    .tl-marks > .clip { border: 2px dashed #FF9900; }
    .tl-marks > .picked { border: 2px solid #FFFFFF; box-shadow: 0 0 6px rgb(255 255 255 / 0.7); }
    .tl-marks > .hover { border: 1px solid rgb(255 255 255 / 0.55); }`;

  /** The pieces of a clip: a clip's own, or (the frame, the content) those in none. */
  function piecesOf(key) {
    const d = api.doc;
    if (key === "frame" || key === "content") {
      return d.pieces.filter((p) => !p.openStep && !p.group && FRAME_TYPES.has(p.type) === (key === "frame"));
    }
    return d.pieces.filter((p) => !p.group && String(p.openStep) === String(key));
  }
  const chosenClip = () => state.model && [...state.model.video, ...state.model.audio].find((c) => c.id === state.pick);

  let hovered = null; // the piece under the pointer, on the page
  function paintPicks() {
    const d = frame.contentDocument;
    if (!d?.body) return;
    let marks = d.querySelector(".tl-marks");
    if (!marks) {
      marks = d.createElement("div");
      marks.className = "tl-marks";
      d.body.append(marks);
    }
    const c = chosenClip();
    const inClip = new Set(c?.kind === "video" ? piecesOf(c.key).map((p) => p.id) : []);
    const boxes = [];
    for (const p of d.querySelectorAll(".piece[id]")) {
      const kind = state.picked.has(p.id) ? "picked" : inClip.has(p.id) ? "clip" : p === hovered ? "hover" : "";
      if (!kind) continue;
      const r = p.getBoundingClientRect();
      const box = d.createElement("i");
      box.className = kind;
      Object.assign(box.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
      boxes.push(box);
    }
    marks.replaceChildren(...boxes);
  }

  function wirePage() {
    const w = frame.contentWindow, d = frame.contentDocument;
    if (!w || !d?.head) return;
    const style = d.createElement("style");
    style.textContent = PICK_CSS;
    d.head.append(style);
    // A click picks a piece (Shift or Ctrl: add or take one out) instead of doing what it does on the page.
    const stop = (e) => {
      if (!e.target.closest?.(".piece")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "auxclick", "contextmenu"]) w.addEventListener(type, stop, true);
    w.addEventListener("pointermove", (e) => {
      const p = e.target.closest?.(".piece[id]") ?? null;
      if (p !== hovered) { hovered = p; paintPicks(); }
    });
    w.addEventListener("resize", () => paintPicks());
    w.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const p = e.target.closest?.(".piece[id]");
      if (!p) state.picked.clear();
      else if (e.shiftKey || e.ctrlKey || e.metaKey) state.picked.has(p.id) ? state.picked.delete(p.id) : state.picked.add(p.id);
      else state.picked = new Set([p.id]);
      if (state.picked.size) state.pick = null;
      paintPicks();
      api.renderInspector();
    }, true);
    paintPicks();
  }

  /* ---- playback ---- */

  function seek(t, play) {
    if (!ready()) return;
    state.clock.seek(Math.max(0, t));
    play ? state.clock.play() : state.clock.pause();
  }
  function togglePlay() {
    const s = ready();
    if (s) s.playing ? state.clock.pause() : state.clock.play();
  }
  const stepBy = (ms) => { if (ready()) state.clock.step(ms); };
  function setRate(r) {
    state.rate = r;
    state.clock?.setRate(r);
    paintSpeed();
  }
  function setLoop(yes) {
    state.loop = yes;
    loopBtn.setAttribute("aria-pressed", String(yes));
  }
  function paintSpeed() {
    for (const b of document.querySelectorAll(".tl-speed [data-rate]")) b.setAttribute("aria-pressed", String(Number(b.dataset.rate) === state.rate));
  }

  /** The view's keys (from builder.js, or from the page): true when one was used. */
  function onKey(key, shift) {
    const by = shift ? 250 : FRAME_MS;
    if (key === " ") togglePlay();
    else if (key === "Home") seek(0, true);
    else if (key === "ArrowLeft") stepBy(-by);
    else if (key === "ArrowRight") stepBy(by);
    else if (key === "l" || key === "L") setLoop(!state.loop);
    else if (key === "Delete" || key === "Backspace") removeChosen();
    else if (key === "Escape") { state.pick = null; state.picked.clear(); paintPicks(); state.dirty = true; api.renderInspector(); }
    else return false;
    return true;
  }

  /* ---- the clips ---- */

  /** The opening's clips, from its timeline (lcars/flow.js) and the project: { video, audio }. */
  function modelOf(tl) {
    const d = api.doc, steps = d.steps || {};
    const video = tl.parts.map((p) => {
      const key = p.id === "frame" || p.id === "content" ? p.id : p.id.replace(/^step-/, "");
      const c = steps[key] || {};
      const step = /^\d+$/.test(key);
      return {
        id: p.id, kind: "video", key, step, start: p.start, length: p.length, track: c.track || 1, effect: c.effect || "",
        label: key === "frame" ? "Frame" : key === "content" ? "Content" : c.title || `Set ${key}`,
        own: c.start != null || c.length != null || c.delay != null || c.at != null,
      };
    });
    const audio = [];
    for (const s of tl.sounds) {
      let c;
      if (s.id === "lead" || s.id === "power-up") {
        c = { key: "lead", lead: true, track: steps.lead?.track, own: steps.lead?.start != null, label: s.id === "power-up" ? "Power-up" : s.label };
      } else if (/^layer-\d+$/.test(s.id)) {
        const i = Number(s.id.slice(6)) - 1;
        c = { layer: i, track: d.layers?.[i]?.track, own: true, label: s.loop ? `⟳ ${s.label}` : s.label };
      } else if (/^site-\d+$/.test(s.id)) {
        const k = Number(s.id.slice(5));
        c = { site: k, track: api.site?.ambience?.[k]?.track, own: true, label: `⟳ ${s.label} · every page` };
      } else {
        const m = s.id.match(/^step-(\d+)-sound$/);
        if (!m) continue;
        const n = m[1];
        c = { stepSound: n, track: steps[n]?.soundTrack, own: false, label: `${steps[n]?.title || `Set ${n}`}: ${fileOf(steps[n]?.sound)}` };
      }
      // A loop (ambience) goes on under the page: length is one time round.
      audio.push({ id: s.id, kind: "audio", start: s.start, length: s.length, peaks: s.peaks, loop: !!s.loop, ...c });
    }
    // A sound without a track of its own goes on the first audio track where it overlaps nothing (a loop, from its start on).
    const end = (a) => (a.loop ? Infinity : a.start + a.length);
    const placed = audio.filter((a) => a.track);
    for (const a of audio.filter((x) => !x.track)) {
      let n = 1;
      while (placed.some((b) => b.track === n && b.start < end(a) && a.start < end(b))) n++;
      a.track = n;
      placed.push(a);
    }
    const tracks = d.tracks || {};
    return {
      video, audio,
      videoTracks: Math.max(tracks.video || 1, ...video.map((c) => c.track)),
      audioTracks: Math.max(tracks.audio || 1, ...audio.map((c) => c.track)),
    };
  }

  /**
   * Every sound stays on the track it shows on: a sound without a track of its own goes on the first
   * one free (modelOf), so placing or moving another would otherwise shuffle it to another track.
   */
  function pinSounds() {
    const d = api.doc;
    for (const a of state.model?.audio ?? []) {
      if (a.lead && !d.steps?.lead?.track) api.setTiming(d, "lead", "track", a.track);
      else if (a.layer != null && d.layers?.[a.layer] && !d.layers[a.layer].track) d.layers[a.layer].track = a.track;
      else if (a.stepSound != null && d.steps?.[a.stepSound] && !d.steps[a.stepSound].soundTrack) api.setTiming(d, a.stepSound, "soundTrack", a.track);
      else if (a.site != null && api.site?.ambience?.[a.site] && !api.site.ambience[a.site].track) api.site.ambience[a.site].track = a.track;
    }
  }

  /** Change a clip: its start (ms on the tracks), its length, its track. Then into the project, for undo. */
  function setClip(c, { start, length, track }) {
    const d = api.doc;
    d.steps ||= {};
    d.layers ||= [];
    if (c.kind === "audio") pinSounds();
    // Onto a new track: the view keeps it, even once the clip moves off it again.
    if (track !== undefined) d.tracks = { video: 1, audio: 1, ...(d.tracks || {}), [c.kind]: Math.min(MAX_TRACKS, Math.max(d.tracks?.[c.kind] || 1, track)) };
    if (c.kind === "video") {
      if (start !== undefined) api.setTiming(d, c.key, "start", Math.max(0, Math.round(start)));
      if (length !== undefined) api.setTiming(d, c.key, "length", Math.max(1, Math.round(length)));
      if (track !== undefined) api.setTiming(d, c.key, "track", track > 1 ? track : null);
    } else if (c.lead) {
      if (start !== undefined) api.setTiming(d, "lead", "start", Math.max(0, Math.round(start - SOUND_IN)));
      if (track !== undefined) api.setTiming(d, "lead", "track", track);
    } else if (c.layer != null) {
      const l = d.layers[c.layer];
      if (!l) return;
      if (start !== undefined) l.at = Math.max(0, Math.round(start - SOUND_IN)) / 1000;
      if (track !== undefined) l.track = track;
    } else if (c.site != null) {
      const a = api.site?.ambience?.[c.site];
      if (!a) return;
      if (start !== undefined) a.at = Math.max(0, Math.round(start - SOUND_IN)) / 1000;
      if (track !== undefined) a.track = track;
    } else if (c.stepSound != null) {
      const s = d.steps[c.stepSound];
      if (!s?.sound) return;
      if (start !== undefined) {
        // Moved, a clip's sound becomes a sound of its own, at that time.
        d.layers.push({ sound: s.sound, at: Math.max(0, Math.round(start - SOUND_IN)) / 1000, track: track ?? c.track });
        api.setTiming(d, c.stepSound, "sound", null);
        api.setTiming(d, c.stepSound, "soundTrack", null);
        state.pick = `layer-${d.layers.length}`;
      } else if (track !== undefined) api.setTiming(d, c.stepSound, "soundTrack", track);
    }
    api.commit();
  }

  /** Back to auto timing (double-click). */
  function autoClip(c) {
    const d = api.doc;
    if (c.kind === "video") {
      if (!c.own) return api.toast(`${c.label} is timed automatically already`);
      for (const name of ["start", "length", "delay", "at"]) api.setTiming(d, c.key, name, null);
      api.commit();
      api.toast(`${c.label}: auto timing`);
    } else if (c.lead) {
      if (!c.own) return api.toast(`${c.label} starts at the beginning already`);
      api.setTiming(d, "lead", "start", null);
      api.commit();
      api.toast(`${c.label} starts at the beginning`);
    } else {
      api.toast(c.stepSound != null ? "A set's sound starts with its set" : "A sound of its own has no auto time: drag it, or set its start");
    }
  }

  /** Take the chosen clip away: a set's pieces go back to the frame or the content; a sound comes off (the project's ambience: off this page). */
  function removeClip(c) {
    const d = api.doc;
    if (!c) return;
    if (c.kind === "video") {
      if (!c.step) return api.toast(`The ${c.label.toLowerCase()} is part of every opening: its pieces are the ones in no set`);
      for (const p of piecesOf(c.key)) delete p.openStep;
      delete d.steps[c.key];
    } else if (c.lead) {
      d.sound = false;
      d.soundFile = "";
      delete d.steps?.lead;
    } else if (c.layer != null) {
      d.layers.splice(c.layer, 1);
    } else if (c.site != null) {
      const a = api.site?.ambience?.[c.site];
      if (a) d.quiet = [...new Set([...(d.quiet || []), a.sound])];
    } else if (c.stepSound != null) {
      api.setTiming(d, c.stepSound, "sound", null);
      api.setTiming(d, c.stepSound, "soundTrack", null);
    }
    state.pick = null;
    api.commit();
  }
  const removeChosen = () => removeClip(chosenClip());

  /** The picked pieces make a new set, coming in after the others. */
  function makeClip(ids) {
    const d = api.doc;
    const pieces = d.pieces.filter((p) => ids.has(p.id) && !p.group);
    if (!pieces.length) return;
    const used = [...d.pieces.map((p) => Number(p.openStep) || 0), ...Object.keys(d.steps || {}).filter((k) => /^\d+$/.test(k)).map(Number)];
    const n = Math.max(0, ...used) + 1;
    for (const p of pieces) p.openStep = n;
    state.picked.clear();
    state.pick = `step-${n}`;
    api.commit();
    api.toast(`Set ${n}: ${pieces.length} piece${pieces.length > 1 ? "s" : ""}. It comes in after the others; drag it where you want it.`);
  }
  function moveToClip(ids, key) {
    const pieces = api.doc.pieces.filter((p) => ids.has(p.id) && !p.group);
    for (const p of pieces) {
      if (key) p.openStep = Number(key);
      else delete p.openStep;
    }
    state.picked.clear();
    state.pick = key ? `step-${key}` : null;
    api.commit();
  }

  /** A sound of the project onto the tracks, as a sound of its own: starting at start ms, on track (none: the first free one); loop: ambience. */
  function placeSound(src, start, track, { loop = false } = {}) {
    const d = api.doc;
    d.layers ||= [];
    pinSounds();
    d.layers.push({ sound: src, at: Math.max(0, Math.round(start)) / 1000, ...(track ? { track } : {}), ...(loop ? { loop: true } : {}) });
    if (track) d.tracks = { video: 1, audio: 1, ...(d.tracks || {}), audio: Math.min(MAX_TRACKS, Math.max(d.tracks?.audio || 1, track)) };
    state.pick = `layer-${d.layers.length}`;
    api.commit();
  }

  /** A sound file into the project (Sounds, Add), shown there to drag onto a track. */
  function keepSound(src) {
    if (!src || !/^sounds\//.test(src)) return;
    api.keepSound(src);
    state.fresh = src;
    state.showSounds = true;
    api.commit();
    api.renderInspector();
    api.toast(`${api.soundTitle(src)} is in the project: drag it onto an audio track, + puts it at the playhead, ⟳ loops it under the page`);
  }

  /** Dragging a sound from the panel onto an audio track (or the row past the last: a new one); take: its src, or a way to get it (yours: copied in). */
  function dragSound(e, take, name) {
    if (e.button !== 0 || e.target.closest("button")) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null, lane = null, at = 0;
    const laneUnder = (ev) => {
      const lanes = lanesEl()?.getBoundingClientRect(), box = tracksEl.getBoundingClientRect();
      if (!lanes || ev.clientX < lanes.left || ev.clientX > lanes.right || ev.clientY > box.bottom + 24) return null;
      return laneAt(ev.clientY, "audio");
    };
    const move = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      if (!ghost) document.body.append(ghost = el("div", "tl-ghost"));
      ghost.style.left = `${ev.clientX + 14}px`;
      ghost.style.top = `${ev.clientY + 10}px`;
      const now = laneUnder(ev);
      if (now !== lane) { lane?.classList.remove("drop"); now?.classList.add("drop"); lane = now; }
      if (lane) at = Math.max(0, Math.round((timeAt(ev, lane) - SOUND_IN) / 10) * 10);
      ghost.textContent = lane ? `${name} · A${lane.dataset.track}${lane.classList.contains("new") ? " (new)" : ""} · ${at} ms` : name;
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      ghost?.remove();
      lane?.classList.remove("drop");
      if (!ghost || !lane) return;
      const track = Number(lane.dataset.track);
      Promise.resolve(typeof take === "function" ? take() : take).then((src) => src && placeSound(src, at, track));
    };
    const cancel = () => { lane = null; up(); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
  }

  /* ---- drawing the tracks ---- */

  /** The ruler's marks: a labelled one at least every 90 px or so, four small ones between. */
  function paintRuler(span) {
    ruler.replaceChildren();
    const width = ruler.clientWidth || 600;
    const every = [50, 100, 250, 500, 1000, 2000, 5000].find((s) => (s / span) * width >= 90) || 10000;
    const minor = every / 5;
    for (let i = 0; i * minor <= span; i++) {
      const ms = i * minor, major = i % 5 === 0;
      const tick = el("div", `tl-tick${major ? " major" : ""}`);
      tick.style.left = pct(ms, span);
      if (major && (ms / span) * width < width - 40) tick.append(el("span", "", ms === 0 ? "0 ms" : String(Math.round(ms))));
      ruler.append(tick);
    }
  }

  /** A sound's outline, a filled shape mirrored about the middle (square-rooted, nearer how loud it sounds). */
  function wave(peaks) {
    const NS = "http://www.w3.org/2000/svg", n = peaks.length;
    peaks = peaks.map(Math.sqrt);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${n} 100`);
    svg.setAttribute("preserveAspectRatio", "none");
    const top = peaks.map((v, i) => `${i + 0.5},${50 - Math.max(1, v * 46)}`);
    const bottom = peaks.map((v, i) => `${i + 0.5},${50 + Math.max(1, v * 46)}`).reverse();
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", `M0,50 L${top.join(" L")} L${n},50 L${bottom.join(" L")} Z`);
    svg.append(path);
    return svg;
  }

  function clipEl(c, span) {
    const kind = c.kind === "audio" ? "audio" : c.key === "frame" ? "frame" : c.key === "content" ? "content" : "step";
    const b = el("div", `tl-clip ${kind}${c.own ? " own" : ""}${c.id === state.pick ? " chosen" : ""}`);
    b.dataset.id = c.id;
    b.style.left = pct(c.start, span);
    const shown = c.kind === "audio" ? c.start - SOUND_IN : c.start;
    if (c.loop) {
      const w = Math.max(1, span - c.start);
      b.classList.add("loop");
      b.style.width = pct(w, span);
      b.title = `${c.label.toUpperCase()}: FROM ${Math.round(shown)} MS, ROUND AND ROUND (${Math.round(c.length)} MS A TIME)`;
      if (c.peaks?.length) {
        for (let k = 0; k * c.length < w && k < 200; k++) {
          const svg = wave(c.peaks);
          svg.style.left = pct(k * c.length, w);
          svg.style.width = pct(c.length, w);
          b.append(svg);
        }
      }
    } else {
      b.style.width = pct(Math.max(c.length, 1), span);
      b.title = `${c.label.toUpperCase()}: ${Math.round(shown)} → ${Math.round(shown + c.length)} MS (${Math.round(c.length)} MS)` +
        (c.kind === "video" ? ` · ${c.own ? "TIMED" : "AUTO"}${c.effect ? ` · ${EFFECT_SHORT[c.effect].toUpperCase()}` : ""}` : "");
      if (c.kind === "audio" && c.peaks?.length) b.append(wave(c.peaks));
    }
    b.append(el("span", "tl-label", c.kind === "audio" ? c.label
      : `${c.label}${c.effect ? ` · ${EFFECT_SHORT[c.effect]}` : ""} · ${Math.round(c.length)} ms`));
    if (c.kind === "video") b.append(el("i", "tl-grip"));
    return b;
  }

  function paintTracks(tl) {
    rowsEl.replaceChildren();
    state.shown = tl;
    state.dirty = false;
    state.width = tracksEl.clientWidth;
    state.span = tl ? Math.max(1000, Math.round(tl.end), ...tl.sounds.filter((s) => s.loop).map((s) => s.start + 1000)) + TAIL : 1000;
    paintRuler(state.span);
    if (!tl) {
      state.model = null;
      rowsEl.append(el("div", "tl-empty", api.doc.flow && api.doc.flow !== "none"
        ? "Loading the page ..." : "This page has no opening: choose one in the panel (Opening), then time it here."));
      return;
    }
    const m = (state.model = modelOf(tl));
    const names = el("div", "tl-names"), lanes = el("div", "tl-lanes");
    const row = (kind, n, clips) => {
      const name = el("div", `tl-name ${kind}`);
      name.append(el("span", "", `${kind === "video" ? "V" : "A"}${n}`));
      const count = kind === "video" ? m.videoTracks : m.audioTracks;
      if (n === count && n > 1 && !clips.length) {
        const x = el("button", "pill rose tl-remove", "−");
        x.type = "button";
        x.title = "TAKE AWAY THIS EMPTY TRACK";
        x.addEventListener("click", () => {
          const d = api.doc;
          d.tracks = { ...(d.tracks || {}), [kind]: n - 1 };
          api.commit();
        });
        name.append(x);
      }
      const lane = el("div", `tl-lane ${kind}`);
      lane.dataset.kind = kind;
      lane.dataset.track = n;
      for (const c of clips) lane.append(clipEl(c, state.span));
      names.append(name);
      lanes.append(lane);
    };
    // After the last track of each kind, a row for a new one: drop a clip there (or click its name).
    const spare = (kind, n) => {
      if (n > MAX_TRACKS) return;
      const name = el("button", `tl-name new ${kind}`, `+ ${kind === "video" ? "V" : "A"}${n}`);
      name.type = "button";
      name.title = `A NEW ${kind.toUpperCase()} TRACK: DRAG A CLIP HERE, OR CLICK`;
      name.addEventListener("click", () => addTrack(kind));
      const lane = el("div", `tl-lane new ${kind}`);
      lane.dataset.kind = kind;
      lane.dataset.track = n;
      names.append(name);
      lanes.append(lane);
    };
    names.append(el("div", "tl-group", "Video"));
    lanes.append(el("div", "tl-group"));
    // Both kinds read top down: V1, V2 ... then A1, A2 ..., each with its new track last.
    for (let n = 1; n <= m.videoTracks; n++) row("video", n, m.video.filter((c) => c.track === n));
    spare("video", m.videoTracks + 1);
    names.append(el("div", "tl-group", "Audio"));
    lanes.append(el("div", "tl-group"));
    for (let n = 1; n <= m.audioTracks; n++) row("audio", n, m.audio.filter((c) => c.track === n));
    spare("audio", m.audioTracks + 1);
    lanes.append(el("div", "tl-playhead"));
    rowsEl.append(names, lanes);
    paintPicks();
  }

  /* ---- dragging on the tracks ---- */

  let edit = null;
  const lanesEl = () => rowsEl.querySelector(".tl-lanes");
  const timeAt = (e, target) => {
    const r = target.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * state.span;
  };
  const clipById = (id) => state.model && [...state.model.video, ...state.model.audio].find((c) => c.id === id);
  /** The lane of a kind under y; above the first, the first; below the last (the row for a new track), that one. */
  function laneAt(y, kind) {
    const all = [...rowsEl.querySelectorAll(`.tl-lane[data-kind="${kind}"]`)];
    for (const lane of all) {
      const r = lane.getBoundingClientRect();
      if (y >= r.top && y < r.bottom) return lane;
    }
    if (all.length && y < all[0].getBoundingClientRect().top) return all[0];
    if (all.length && y >= all.at(-1).getBoundingClientRect().bottom) return all.at(-1);
    return null;
  }

  function beginEdit(e, block) {
    const c = clipById(block.dataset.id);
    if (!c) return false;
    const mode = e.target.closest(".tl-grip") ? "length" : "move";
    const lanes = lanesEl();
    const others = [...state.model.video, ...state.model.audio].filter((x) => x !== c);
    edit = {
      c, block, mode, lanes, x0: e.clientX, y0: e.clientY, width: lanes.getBoundingClientRect().width, span: state.span,
      value: mode === "move" ? c.start : c.length, track: c.track, moved: false, readout: null,
      edges: others.flatMap((x) => [x.start, x.start + x.length]),
    };
    lanes.setPointerCapture(e.pointerId);
    return true;
  }
  function moveEdit(e) {
    const d = edit, dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    if (!d.moved) {
      d.moved = true;
      d.block.classList.add("dragging");
      d.readout = el("div", "tl-readout");
      d.lanes.append(d.readout);
    }
    const perPx = d.span / d.width;
    const grid = e.shiftKey ? 1 : 10;
    const base = (d.mode === "move" ? d.c.start : d.c.length) + dx * perPx;
    let v = Math.round(base / grid) * grid;
    if (!e.altKey) {
      const t = ready()?.t;
      const marks = t != null ? [...d.edges, t] : d.edges;
      const ends = d.mode === "move" ? [[base, 0], [base + d.c.length, d.c.length]] : [[d.c.start + base, d.c.start]];
      let best = SNAP_PX * perPx;
      for (const [edge, off] of ends) for (const mk of marks) {
        if (Math.abs(mk - edge) < best) { best = Math.abs(mk - edge); v = Math.round(mk - off); }
      }
    }
    v = d.mode === "move" ? Math.max(d.c.kind === "audio" ? SOUND_IN : 0, v) : Math.max(10, v);
    d.value = v;
    // Up or down: onto another track of its kind (a clip's sound moves with its clip in time, so only that way).
    if (d.mode === "move") {
      const lane = laneAt(e.clientY, d.c.kind);
      if (lane && Number(lane.dataset.track) !== d.track) {
        d.track = Number(lane.dataset.track);
        lane.append(d.block);
        for (const x of rowsEl.querySelectorAll(".tl-lane.new")) x.classList.toggle("over", x === lane);
      }
    }
    if (d.c.stepSound != null && d.mode === "move" && Math.abs(dx) < 3) d.value = d.c.start;
    const start = d.mode === "move" ? d.value : d.c.start, length = d.mode === "move" ? d.c.length : d.value;
    d.block.style.left = pct(start, d.span);
    d.block.style.width = pct(Math.max(length, 1), d.span);
    const lane = d.block.parentElement;
    d.readout.style.left = pct(start, d.span);
    d.readout.style.top = `${lane.offsetTop}px`;
    const track = `${d.c.kind === "video" ? "V" : "A"}${d.track}${lane.classList.contains("new") ? " (new)" : ""}`;
    d.readout.textContent = d.mode === "length" ? `Length ${v} ms`
      : `${track} · starts at ${d.c.kind === "audio" ? v - SOUND_IN : v} ms` + (d.c.stepSound != null && d.value !== d.c.start ? " · its own sound now" : "");
  }
  function endEdit(e, cancel = false) {
    const d = edit;
    edit = null;
    d.readout?.remove();
    d.block.classList.remove("dragging");
    if (!d.moved || cancel) {
      state.dirty = true;
      return;
    }
    const change = {};
    if (d.mode === "length") {
      if (d.value !== d.c.length) change.length = d.value;
    } else {
      if (d.value !== d.c.start) change.start = d.value;
      if (d.track !== d.c.track) change.track = d.track;
    }
    if (Object.keys(change).length) setClip(d.c, change);
    else state.dirty = true;
  }

  /* ---- the panel ---- */

  /** A number box in ms; blank for auto (when it may be). */
  function msBox(label, value, auto, onSet) {
    const wrap = el("label", "field");
    wrap.append(el("span", "", label));
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = "10";
    input.value = value ?? "";
    input.placeholder = auto != null ? `auto · ${Math.round(auto)}` : "";
    input.addEventListener("change", () => {
      const v = Number(input.value);
      onSet(input.value === "" || !(v >= 0) ? null : Math.round(v));
    });
    wrap.append(input);
    return wrap;
  }
  function trackBox(c) {
    const wrap = el("label", "field");
    wrap.append(el("span", "", "Track"));
    const pick = document.createElement("select");
    const count = c.kind === "video" ? state.model.videoTracks : state.model.audioTracks;
    for (let n = 1; n <= count + 1; n++) pick.add(new Option(`${c.kind === "video" ? "V" : "A"}${n}${n > count ? " (new)" : ""}`, String(n)));
    pick.value = String(c.track);
    pick.addEventListener("change", () => setClip(c, { track: Number(pick.value) }));
    wrap.append(pick);
    return wrap;
  }
  /** A choice from a list ([value, text] pairs). */
  function pickBox(label, choices, value, onSet) {
    const wrap = el("label", "field");
    wrap.append(el("span", "", label));
    const pick = document.createElement("select");
    for (const [v, text] of choices) pick.add(new Option(text, v));
    pick.value = value;
    pick.addEventListener("change", () => onSet(pick.value));
    wrap.append(pick);
    return wrap;
  }
  /** How the content or a clip comes in: its effect, a wipe's side, and one after another or together. */
  function effectFields(c) {
    const d = api.doc, own = d.steps?.[c.key] || {};
    const set = (name, v) => { api.setTiming(d, c.key, name, v); api.commit(); };
    const out = [pickBox("Comes in", EFFECTS, own.effect || "", (v) => {
      api.setTiming(d, c.key, "effect", v || null);
      if (v !== "wipe") api.setTiming(d, c.key, "from", null);
      // Each its own way keeps a direction (a set's), not "all together" (that's how it comes in anyway).
      if (!v && (own.order === "together" || !c.step)) api.setTiming(d, c.key, "order", null);
      if (!v && !c.step) api.setTiming(d, c.key, "scatter", null);
      api.commit();
    })];
    const scatter = () => pickBox("Out of order", SCATTER, own.scatter || "", (v) => set("scatter", v || null));
    if (own.effect) {
      if (own.effect === "wipe") out.push(pickBox("Side", SIDES, own.from || "left", (v) => set("from", v === "left" ? null : v)));
      const row = el("div", "timing-row");
      row.append(pickBox("Its pieces", [["", "One after another"], ...DIRECTIONS, ["together", "All together"]], own.order || "", (v) => set("order", v || null)), scatter());
      out.push(row);
    } else {
      out.push(note(c.key === "content" ? "Words type, pictures scan in, words on the frame key on."
        : "Bars, buttons and gauges grow along, then their words key on; words type, pictures scan in."));
      if (c.step) {
        const row = el("div", "timing-row");
        row.append(pickBox("Its pieces", [["", "All at once"], ...DIRECTIONS], own.order || "", (v) => set("order", v || null)), scatter());
        out.push(row);
      }
    }
    if (DIRECTIONS.some(([v]) => v === own.order) || own.scatter) {
      out.push(note("The set as a whole: pieces level with each other come in together, each taking half the set's length; out of order, " +
        "each a little earlier or later than its place (the same every time). Give the set more length to slow it down."));
    }
    return out;
  }
  const actions = (...buttons) => {
    const box = el("div", "actions tight");
    box.append(...buttons);
    return box;
  };
  const note = (text) => el("p", "note", text);

  /** The panel's heading; with close, a Close button beside it (Esc too) back to the page's panel. */
  function head(box, title, close) {
    const row = el("div", "tl-panel-head");
    row.append(el("h2", "", title));
    if (close) {
      const b = api.actionButton("Close", "blue", close);
      b.title = "CLOSE (ESC)";
      row.append(b);
    }
    box.replaceChildren(row);
  }
  const closePicks = () => { state.picked.clear(); paintPicks(); api.renderInspector(); };

  function inspector(box) {
    if (state.picked.size) return pickedPanel(box);
    const c = chosenClip();
    if (c?.kind === "audio") return soundPanel(box, c);
    head(box, "Timeline");
    pagePanel(box);
    // A set chosen on the tracks opens in its list: in sight.
    box.querySelector(".tl-set[open]")?.scrollIntoView({ block: "nearest" });
  }

  function pagePanel(box) {
    const d = api.doc;
    if (!d.flow || d.flow === "none") {
      box.append(api.section("Opening", [api.openingPicker(d), note("Choose an opening to time the page here.")]));
      return;
    }
    box.append(api.section("Opening", [api.openingPicker(d)]));
    box.append(soundsSection());
    box.append(setsSection());
    box.append(api.section("Tracks", [
      note("Tracks only organise: anything can overlap anything. Drag a clip past the last track for a new one."),
      actions(api.actionButton("+ Video track", "blue", () => addTrack("video")), api.actionButton("+ Audio track", "blue", () => addTrack("audio"))),
    ]));
    box.append(timingSection());
  }

  /** The project's ambience (loops on every page), as { a, k }. */
  const ambience = () => (api.site?.ambience || []).map((a, k) => ({ a, k }));
  /** The loop playing this sound under the page, as on the tracks. */
  function loopOf(src) {
    const d = api.doc;
    return state.model?.audio.find((x) => x.loop && (x.layer != null ? d.layers?.[x.layer]?.sound : api.site?.ambience?.[x.site]?.sound) === src);
  }

  /** Sounds: the project's, to drag onto a track; Add (a sound file) beside the heading, always there. */
  function soundsSection() {
    const d = api.doc;
    const list = api.projectSounds();
    const body = [];
    if (!list.length) body.push(note("No sounds in the project yet: Add brings one in."));
    for (const src of list) body.push(soundRow(src));
    // The project's ambience this page goes without.
    for (const { a } of ambience().filter(({ a }) => (d.quiet || []).includes(a.sound))) {
      const row = el("div", "tl-sound off");
      row.append(el("span", "nm", `⟳ ${api.soundTitle(a.sound)} · off on this page`));
      const back = el("button", "tl-mini wide", "Bring back");
      back.type = "button";
      back.addEventListener("click", () => { d.quiet = d.quiet.filter((s) => s !== a.sound); api.commit(); });
      row.append(back);
      body.push(row);
    }
    if (list.length) body.push(note("Drag a sound onto an audio track. + puts it at the playhead; ⟳ loops it under the page (ambience)."));
    const yours = yoursTree();
    if (yours) body.push(yours);
    if (api.isStartScreen() && !d.sound) body.push(actions(api.actionButton("Add power-up", "blue", () => { d.sound = true; d.soundFile = ""; api.commit(); })));
    const sec = api.section("Sounds", body);
    const sum = sec.querySelector("summary");
    sum.append(el("small", "tl-count", String(list.length)));
    // Add, beside the heading: straight to choosing a sound file.
    const add = api.actionButton("Add", "orange", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      keepSound(await api.pickSoundFile());
    });
    add.classList.add("tl-sum-btn");
    add.title = "ADD A SOUND FILE TO THE PROJECT";
    sum.append(add);
    if (state.showSounds) { sec.open = true; state.showSounds = false; }
    return sec;
  }

  /** A sound of the project: its name (drag it onto a track), play, + at the playhead, ⟳ ambience, and out (if no page uses it). */
  function soundRow(src) {
    const name = api.soundTitle(src);
    const row = el("div", `tl-sound${src === state.fresh ? " fresh" : ""}`);
    row.title = "DRAG ONTO AN AUDIO TRACK";
    row.append(el("span", "nm", name));
    const mini = (text, title, fn) => {
      const b = el("button", "tl-mini", text);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", fn);
      return b;
    };
    const loop = loopOf(src);
    const loopBtn = mini("⟳", loop ? "ITS AMBIENCE LOOP: SHOW IT" : "LOOP IT UNDER THE PAGE (AMBIENCE)",
      () => (loop ? choose(loop.id) : placeSound(src, 0, null, { loop: true })));
    loopBtn.setAttribute("aria-pressed", String(!!loop));
    row.append(
      mini("▶", "PLAY IT", () => api.playSound(src)),
      mini("+", "PUT IT AT THE PLAYHEAD", () => placeSound(src, ready()?.t ?? 0)),
      loopBtn,
    );
    if (!api.soundInUse(src)) row.append(mini("×", "TAKE IT OUT OF THE PROJECT", () => { api.dropSound(src); api.commit(); api.renderInspector(); }));
    row.addEventListener("pointerdown", (e) => dragSound(e, src, name));
    return row;
  }

  /**
   * Your Sounds (Preferences) not in the project yet, under the project's: a
   * folder, with your folders inside. Used (dragged onto a track, +, ⟳), one
   * is copied into the project and moves up to its sounds.
   */
  function yoursTree() {
    const list = api.yourSounds();
    if (!list.length) return null;
    const folder = (label, open, onToggle, rows, cls = "") => {
      const tree = document.createElement("details");
      tree.className = `tl-tree${cls}`;
      tree.open = open;
      tree.addEventListener("toggle", () => onToggle(tree.open));
      const sum = el("summary");
      sum.append(el("span", "nm", label));
      tree.append(sum);
      const body = el("div", "tl-tree-body");
      body.append(...rows);
      tree.append(body);
      return tree;
    };
    const byName = (a, b) => a.name.localeCompare(b.name);
    const rows = list.filter((s) => !s.group).sort(byName).map(yourRow);
    for (const g of [...new Set(list.map((s) => s.group).filter(Boolean))].sort()) {
      rows.push(folder(api.groupLabel(g), state.yoursGroups.has(g), (open) => (open ? state.yoursGroups.add(g) : state.yoursGroups.delete(g)),
        list.filter((s) => s.group === g).sort(byName).map(yourRow)));
    }
    const tree = folder(`Your Sounds · ${list.length}`, state.yoursOpen, (open) => {
      state.yoursOpen = open;
      try { localStorage.setItem(YOURS_OPEN_KEY, open ? "1" : "0"); } catch { /* storage unavailable */ }
    }, rows, " yours");
    tree.title = "YOUR SOUNDS (EDIT, PREFERENCES, SOUNDS): USE ONE AND IT COMES INTO THE PROJECT";
    return tree;
  }
  function yourRow(s) {
    const row = el("div", "tl-sound mine");
    row.title = "DRAG ONTO AN AUDIO TRACK (IT COMES INTO THE PROJECT)";
    row.append(el("span", "nm", s.name));
    const take = () => api.takeSound(s.value).then((src) => (src && /^sounds\//.test(src) ? src : null));
    const mini = (text, title, fn) => {
      const b = el("button", "tl-mini", text);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", fn);
      return b;
    };
    row.append(
      mini("▶", "PLAY IT", () => s.url().then((u) => u && window.TrekPadd?.audition?.(u)).catch(() => {})),
      mini("+", "PUT IT AT THE PLAYHEAD", async () => { const src = await take(); if (src) placeSound(src, ready()?.t ?? 0); }),
      mini("⟳", "LOOP IT UNDER THE PAGE (AMBIENCE)", async () => { const src = await take(); if (src) placeSound(src, 0, null, { loop: true }); }),
    );
    row.addEventListener("pointerdown", (e) => dragSound(e, take, s.name));
    return row;
  }

  /** Asset sets: a line each (like a sound), opening to show what's in it and how it comes in. */
  function setsSection() {
    const sets = state.model?.video ?? [];
    const list = el("div", "tl-sets");
    for (const c of sets) list.append(setRow(c));
    return api.section("Asset Sets", [
      note("Pieces that come in together. Pick pieces on the page (Shift-click for more) to make a set."),
      sets.length ? list : note("Loading ..."),
    ]);
  }
  function setRow(c) {
    const kind = c.key === "frame" || c.key === "content" ? c.key : "step";
    const n = piecesOf(c.key).length;
    const row = document.createElement("details");
    row.className = `tl-set ${kind}`;
    row.dataset.id = c.id;
    row.open = state.pick === c.id;
    const sum = el("summary");
    sum.append(el("i", `sw ${kind}`), el("span", "nm", c.label), el("small", "", `${n} piece${n === 1 ? "" : "s"}`));
    row.append(sum);
    if (row.open) {
      const body = el("div", "tl-set-body");
      body.append(...setFields(c));
      row.append(body);
    }
    // One open at a time: it's the chosen set (its pieces marked on the page).
    row.addEventListener("toggle", () => {
      if (row.open && state.pick !== c.id) choose(c.id);
      else if (!row.open && state.pick === c.id) choose(null);
    });
    return row;
  }

  /** Timing: what auto is, and putting every set back to it. */
  function timingSection() {
    const d = api.doc;
    const timed = Object.values(d.steps || {}).some((c) => c.start != null || c.length != null || c.delay != null || c.at != null);
    const reset = api.actionButton("Reset all timing", "rose", () => {
      for (const key of Object.keys(d.steps || {})) for (const name of ["start", "length", "delay", "at"]) api.setTiming(d, key, name, null);
      api.commit();
      api.toast("Every set is on auto timing again");
    });
    reset.disabled = !timed;
    return api.section("Timing", [
      note("Auto timing: the frame draws first, then the content, then each set in turn, sharing the time to the end of the sound. " +
        "A set you drag, or give a start or length, keeps its own time (outlined in white); double-click it for auto again."),
      note(timed ? "Reset all timing puts every set back to auto (their effects and sounds stay)." : "Everything is on auto timing now."),
      actions(reset),
    ]);
  }

  /** What's in a set and how it comes in: its name, times, track, effect and sound. */
  function setFields(c) {
    const d = api.doc;
    const own = d.steps?.[c.key] || {};
    const fields = [];
    const pieces = piecesOf(c.key);
    if (c.key === "frame") fields.push(note("Bars, elbows, buttons and gauges in no set of yours. They draw first, in the page's Opening style (above)."));
    if (c.key === "content") fields.push(note("Words, pictures and the rest in no set of yours. They come in once the frame stands."));
    if (c.step) {
      const name = el("label", "field");
      name.append(el("span", "", "Name"));
      const input = document.createElement("input");
      input.type = "text";
      input.value = own.title || "";
      input.placeholder = `Set ${c.key}`;
      input.addEventListener("change", () => { api.setTiming(d, c.key, "title", input.value.trim() || null); api.commit(); });
      name.append(input);
      fields.push(name);
    }
    const row = el("div", "timing-row");
    row.append(
      msBox("Starts at (ms)", own.start, own.start == null ? c.start : null, (v) => { api.setTiming(d, c.key, "start", v); api.commit(); }),
      msBox("Length (ms)", own.length, own.length == null ? c.length : null, (v) => { api.setTiming(d, c.key, "length", v); api.commit(); }),
    );
    fields.push(row, trackBox(c));
    if (c.key !== "frame") fields.push(...effectFields(c));
    if (c.step) {
      const sound = document.createElement("select");
      api.soundChoices(sound, own.sound || "none");
      sound.value = own.sound || "none";
      sound.addEventListener("change", async () => {
        const v = sound.value === "none" ? null : await api.takeSound(sound.value);
        if (v !== null && !/^sounds\//.test(v || "")) return;
        api.setTiming(d, c.key, "sound", v);
        api.commit();
      });
      const wrap = el("label", "field");
      wrap.append(el("span", "", "Sound as it comes in"), sound);
      fields.push(wrap);
    }
    const buttons = actions(
      api.actionButton("Play it", "blue", () => seek(Math.max(0, c.start - 300), true)),
      api.actionButton("Pick its pieces", "orange", () => { state.picked = new Set(pieces.map((p) => p.id)); state.pick = null; paintPicks(); api.renderInspector(); }),
      api.actionButton("Reset to auto", "blue", () => autoClip(c)),
    );
    if (c.step) buttons.append(api.actionButton("Break up the set", "rose", () => removeClip(c)));
    fields.push(buttons);
    return fields;
  }

  /** A volume, 0 to 100 %, kept as 0 to 1 (1 left out). */
  function volumeBox(l) {
    const wrap = el("label", "field");
    const cap = el("span", "", "");
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = "100";
    input.step = "5";
    input.value = String(Math.round((l.volume ?? 1) * 100));
    const show = () => { cap.textContent = `Volume ${input.value} %`; };
    show();
    input.addEventListener("input", show);
    input.addEventListener("change", () => {
      const v = Number(input.value) / 100;
      if (v >= 1) delete l.volume;
      else l.volume = v;
      api.commit();
    });
    wrap.append(cap, input);
    return wrap;
  }
  function checkBox(text, on, onSet) {
    const wrap = el("label", "check");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = on;
    input.addEventListener("change", () => onSet(input.checked));
    wrap.append(input, document.createTextNode(text));
    return wrap;
  }

  /** A sound on the tracks: when it starts, its track, and (a sound of its own) its volume, whether it loops, on which pages. */
  function soundPanel(box, c) {
    const d = api.doc;
    head(box, c.label, () => choose(null));
    const fields = [];
    if (c.lead) {
      fields.push(msBox("Starts at (ms)", d.steps?.lead?.start ?? null, d.steps?.lead?.start == null ? 0 : null, (v) => { api.setTiming(d, "lead", "start", v); api.commit(); }));
      fields.push(note("The opening is timed to this sound: the frame stands as it peaks, and its key presses light up pieces."));
    } else if (c.layer != null || c.site != null) {
      const l = c.layer != null ? d.layers[c.layer] : api.site.ambience[c.site];
      fields.push(msBox("Starts at (ms)", Math.round((l?.at ?? 0) * 1000), null, (v) => { l.at = Math.max(0, v ?? 0) / 1000; api.commit(); }));
      fields.push(volumeBox(l));
      if (c.layer != null) {
        fields.push(checkBox("Loops under the page (ambience)", !!l.loop, (on) => {
          if (on) l.loop = true;
          else delete l.loop;
          api.commit();
        }));
      }
      if (c.loop) {
        fields.push(checkBox("On every page", c.site != null, (on) => everyPage(c, on)));
        fields.push(note(c.site != null
          ? "It plays under every page of the project, carrying on from page to page."
          : "It keeps going once the opening is done, until the page is left. On every page, it carries on from page to page."));
      }
    } else {
      fields.push(note("It plays as its set comes in. Drag it along to give it a time of its own."));
    }
    fields.push(trackBox(c));
    const buttons = actions();
    if (c.lead) buttons.append(api.actionButton("From the start", "blue", () => autoClip(c)));
    if (c.site != null) {
      buttons.append(
        api.actionButton("Not on this page", "rose", () => removeClip(c)),
        api.actionButton("Off every page", "rose", () => {
          api.site.ambience.splice(c.site, 1);
          for (const p of api.site.pages) if (p.quiet) p.quiet = p.quiet.filter((s) => api.site.ambience.some((a) => a.sound === s));
          state.pick = null;
          api.commit();
        }),
      );
    } else buttons.append(api.actionButton("Remove", "rose", () => removeClip(c)));
    box.append(api.section("Sound", [...fields, buttons]));
  }

  /** A loop onto every page of the project (the project's ambience), or back to this page only. */
  function everyPage(c, on) {
    const d = api.doc, site = api.site;
    site.ambience ||= [];
    if (on && c.layer != null) {
      const [l] = d.layers.splice(c.layer, 1);
      site.ambience.push({ sound: l.sound, at: l.at, loop: true, ...(l.track ? { track: l.track } : {}), ...(l.volume != null ? { volume: l.volume } : {}) });
      d.quiet = (d.quiet || []).filter((s) => s !== l.sound);
      state.pick = `site-${site.ambience.length - 1}`;
      api.toast(`${api.soundTitle(l.sound)} plays under every page now`);
    } else if (!on && c.site != null) {
      const [a] = site.ambience.splice(c.site, 1);
      d.layers.push({ ...a, loop: true });
      state.pick = `layer-${d.layers.length}`;
      api.toast(`${api.soundTitle(a.sound)} plays under this page only now`);
    }
    api.commit();
  }

  function pickedPanel(box) {
    const d = api.doc;
    const pieces = d.pieces.filter((p) => state.picked.has(p.id));
    head(box, `${pieces.length} piece${pieces.length === 1 ? "" : "s"} picked`, closePicks);
    const names = note(pieces.slice(0, 8).map((p) => api.pieceName(p)).join(" · ") + (pieces.length > 8 ? ` · and ${pieces.length - 8} more` : ""));
    const sets = (state.model?.video ?? []).filter((c) => c.step);
    const nodes = [names, actions(api.actionButton("Make a set", "orange", () => makeClip(state.picked)))];
    if (sets.length) {
      const move = document.createElement("select");
      move.add(new Option("Move to a set ...", ""));
      for (const c of sets) move.add(new Option(c.label, c.key));
      move.addEventListener("change", () => { if (move.value) moveToClip(state.picked, move.value); });
      const wrap = el("label", "field");
      wrap.append(el("span", "", "Or"), move);
      nodes.push(wrap);
    }
    const out = actions();
    if (pieces.some((p) => p.openStep)) out.append(api.actionButton("Out of their set", "rose", () => moveToClip(state.picked, null)));
    out.append(
      api.actionButton("Edit in Build", "blue", () => api.selectInBuild([...state.picked])),
    );
    nodes.push(out);
    box.append(api.section("Pieces", nodes));
  }

  /** The Timeline's keys, for Help (the Help menu). */
  function keyList() {
    const list = el("dl", "keys");
    for (const [k, what] of [
      ["Space · Home", "Play or pause · from the start"],
      ["← → (Shift: 250 ms)", "A frame back · on"],
      ["L", "Loop"],
      ["Click · Shift-click on the page", "Pick a piece · add or take one out"],
      ["Drag a clip", "Move it (up, down: another track; past the last: a new one)"],
      ["Drag its end", "Its length"],
      ["Double-click a clip", "Back to auto timing"],
      ["Alt · Shift while dragging", "Don't snap · 1 ms steps"],
      ["Del", "Break up the chosen set, or remove the chosen sound"],
      ["Esc", "Close (back to the page's panel)"],
      ["Ctrl+Z · Ctrl+Y", "Undo · redo"],
      ["Ctrl+1 · Ctrl+2", "Build · Timeline"],
      ["F1", "Help"],
    ]) list.append(el("dt", "", k), el("dd", "", what));
    return list;
  }

  function choose(id) {
    state.pick = id;
    if (id) state.picked.clear();
    state.dirty = true;
    paintPicks();
    api.renderInspector();
  }
  function addTrack(kind) {
    const d = api.doc;
    const m = state.model;
    const count = kind === "video" ? m?.videoTracks ?? 1 : m?.audioTracks ?? 1;
    d.tracks = { video: 1, audio: 1, ...(d.tracks || {}), [kind]: Math.min(MAX_TRACKS, count + 1) };
    api.commit();
  }

  /* ---- keeping up ---- */

  function paintTime(t, s) {
    const end = s?.timeline ? `${Math.max(1000, Math.round(s.end))} ms` : "no opening";
    time.replaceChildren(`${Math.round(t)} ms `, el("small", "", `/ ${end}`));
  }

  function tick() {
    if (!on) return;
    const s = ready();
    document.getElementById("timeline").classList.toggle("busy", !s);
    if (s) {
      if (state.toEnd && s.timeline && !s.settling) {
        state.toEnd = false;
        state.clock.seek(Math.round(s.timeline.end));
      }
      const max = s.timeline ? Math.max(1000, Math.round(s.end)) + TAIL : Math.max(10000, Math.round(s.t));
      if (Number(scrub.max) !== max) scrub.max = String(max);
      if (!state.scrubbing && document.activeElement !== scrub) scrub.value = String(Math.min(max, Math.round(s.t)));
      paintTime(s.t, s);
      playBtn.textContent = s.playing ? "❚❚ Pause" : "▶ Play";
      if (s.rate !== state.rate) { state.rate = s.rate; paintSpeed(); }
      if (state.loop && s.playing && s.t > Math.max(1000, s.end) + TAIL) state.clock.seek(0);
    }
    const tl = s?.timeline ?? null;
    if (!edit && (tl !== state.shown || state.dirty || tracksEl.clientWidth !== state.width)) {
      const had = state.model;
      paintTracks(tl);
      // The panel lists the clips: once they're known (or change), it shows them.
      if (!had !== !state.model || tl !== state.shownInPanel) { state.shownInPanel = tl; api.renderInspector(); }
    }
    const ph = rowsEl.querySelector(".tl-playhead");
    if (ph && s?.t != null) ph.style.left = pct(Math.min(s.t, state.span), state.span);
    // Pieces move as the opening plays (rails sliding apart): the marks over them follow.
    if (state.picked.size || state.pick || hovered) paintPicks();
    requestAnimationFrame(tick);
  }

  /* ---- what builder.js calls ---- */

  window.PolarisTimeline = {
    init(a) {
      api = a;
      frame = $("#tl-page");
      scrub = $("#tl-scrub");
      time = $("#tl-time");
      playBtn = $("#tl-play");
      loopBtn = $("#tl-loop");
      tracksEl = $("#tl-tracks");
      rowsEl = $("#tl-rows");
      ruler = $("#tl-ruler");
      frame.addEventListener("load", wirePage);

      $("#tl-restart").addEventListener("click", () => seek(0, true));
      playBtn.addEventListener("click", togglePlay);
      $("#tl-stop").addEventListener("click", () => seek(0, false));
      $("#tl-back").addEventListener("click", (e) => stepBy(e.shiftKey ? -250 : -FRAME_MS));
      $("#tl-fwd").addEventListener("click", (e) => stepBy(e.shiftKey ? 250 : FRAME_MS));
      loopBtn.addEventListener("click", () => setLoop(!state.loop));
      for (const b of document.querySelectorAll(".tl-speed [data-rate]")) b.addEventListener("click", () => setRate(Number(b.dataset.rate)));
      $("#tl-add-video").addEventListener("click", () => addTrack("video"));
      $("#tl-add-audio").addEventListener("click", () => addTrack("audio"));

      // The scrubber: the page follows, paused; it plays on from where you let go if it was playing.
      scrub.addEventListener("pointerdown", () => {
        const s = ready();
        state.scrubbing = scrub;
        state.wasPlaying = !!s?.playing;
        if (s?.playing) state.clock.pause();
      });
      scrub.addEventListener("input", () => { if (ready()) state.clock.seek(Number(scrub.value)); });
      const letGo = () => {
        if (state.scrubbing !== scrub) return;
        state.scrubbing = null;
        if (state.wasPlaying) state.clock?.play();
      };
      scrub.addEventListener("change", letGo);
      addEventListener("pointerup", letGo);

      // On the tracks: a clip is chosen (and dragged); the ruler or an empty lane moves the playhead.
      tracksEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest("button")) return;
        const block = e.target.closest(".tl-clip");
        if (block) {
          e.preventDefault();
          if (state.pick !== block.dataset.id) choose(block.dataset.id);
          beginEdit(e, rowsEl.querySelector(`.tl-clip[data-id="${CSS.escape(block.dataset.id)}"]`) || block);
          return;
        }
        const target = e.target.closest(".tl-ruler, .tl-lane");
        const s = ready();
        if (!target || !s) return;
        e.preventDefault();
        if (target.classList.contains("tl-lane") && (state.pick || state.picked.size)) choose(null);
        state.scrubbing = target;
        target.setPointerCapture(e.pointerId);
        state.wasPlaying = s.playing;
        if (s.playing) state.clock.pause();
        state.clock.seek(timeAt(e, target));
      });
      tracksEl.addEventListener("pointermove", (e) => {
        if (edit) return moveEdit(e);
        if (state.scrubbing && state.scrubbing !== scrub && ready()) state.clock.seek(timeAt(e, state.scrubbing));
      });
      const endDrag = (e) => {
        if (edit) return endEdit(e, e.type === "pointercancel");
        if (!state.scrubbing || state.scrubbing === scrub) return;
        state.scrubbing = null;
        if (state.wasPlaying) state.clock?.play();
      };
      tracksEl.addEventListener("pointerup", endDrag);
      tracksEl.addEventListener("pointercancel", endDrag);
      addEventListener("keydown", (e) => {
        if (e.key === "Escape" && edit) { e.preventDefault(); e.stopImmediatePropagation(); endEdit(e, true); }
      }, true);
      // The lanes hold the pointer while a clip is pressed, so a double-click lands on them: find the clip under it.
      tracksEl.addEventListener("dblclick", (e) => {
        const block = document.elementFromPoint(e.clientX, e.clientY)?.closest(".tl-clip");
        const c = block && clipById(block.dataset.id);
        if (c) autoClip(c);
      });
      paintSpeed();
    },

    /** The view shows (or not): the page is built for it, opening at the end with every piece showing. */
    show(yes) {
      on = yes;
      document.getElementById("timeline").hidden = !yes;
      if (!yes) {
        state.clock?.pause();
        return;
      }
      state.dirty = true;
      if (structure() !== state.built || !state.clock) {
        state.toEnd = true;
        state.clock = null;
        rebuild();
      } else sync();
      requestAnimationFrame(tick);
    },

    /** The project changed (an edit here, undo, another page): the page and the tracks follow. */
    changed() {
      if (!on) return;
      if (state.pick && !clipById(state.pick) && !/^(step-\d+|layer-\d+|site-\d+|lead)$/.test(state.pick)) state.pick = null;
      for (const id of [...state.picked]) if (!api.doc.pieces.some((p) => p.id === id)) state.picked.delete(id);
      // The panel shows the clips as they now are (tracks, effects), before the page catches up with their times.
      if (state.shown) state.model = modelOf(state.shown);
      state.dirty = true;
      sync();
      api.renderInspector();
    },

    inspector,
    keys: () => keyList(),
    key: (key, shift) => on && onKey(key, shift),
  };
})();
