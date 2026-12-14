(() => {
  "use strict";
  const CFG = window.RGB_DANCE_CONFIG || {},
    API = CFG.api || {};
  let DEVICE_LED_COUNT = Number(CFG.ledCount) || 8;
  const MAX_LEDS = Number(CFG.maxLedCount) || 128,
    MAX_TRACK_STEPS = Number(CFG.limits?.maxTrackSteps) || 32,
    MAX_TOTAL_STEPS = Number(CFG.limits?.maxTotalSteps) || 2048,
    MIN_MS = Number(CFG.limits?.minStepMs) || 50,
    MAX_MS = Number(CFG.limits?.maxStepMs) || 60000,
    MAX_NAME = 24,
    MAX_PALETTE = 40;
  const PROGRAM_KEY = "rgb-dance-studio-v4",
    PALETTE_KEY = "rgb-dance-custom-color-palette-v1";
  const $ = (id) => document.getElementById(id);
  const state = {
    program: null,
    library: [],
    palette: [],
    selectedLed: 0,
    selectedStep: 0,
    localPlaying: false,
    previewStart: 0,
    raf: 0,
    boardState: "idle",
    page: "studio",
    hsv: { h: 180, s: 0.72, v: 0.78 },
  };
  const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || min));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const uid = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const black = () => ({ r: 0, g: 0, b: 0 });
  const normColor = (c) => ({
    r: clamp(c?.r, 0, 255),
    g: clamp(c?.g, 0, 255),
    b: clamp(c?.b, 0, 255),
  });
  const hex = (c) =>
    "#" +
    [c.r, c.g, c.b]
      .map((v) => Math.round(v).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  const fromHex = (h) => ({
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  });
  const esc = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  function loadJSON(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch (_) {
      return fallback;
    }
  }
  function persistLibrary() {
    localStorage.setItem(PROGRAM_KEY, JSON.stringify(state.library));
  }
  function persistPalette() {
    localStorage.setItem(PALETTE_KEY, JSON.stringify(state.palette));
  }
  function toast(message, bad = false) {
    const el = $("toast");
    el.textContent = message;
    el.className = "toast show" + (bad ? " error" : "");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (el.className = "toast"), 2800);
  }
  function fmt(ms) {
    return ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : ms + " ms";
  }
  function newStep() {
    return { r: 0, g: 0, b: 0, ms: 700 };
  }
  function newTrack() {
    return { steps: [newStep()] };
  }
  function maxSharedFrames(count = state.program.ledCount) {
    return Math.max(
      1,
      Math.min(MAX_TRACK_STEPS, Math.floor(MAX_TOTAL_STEPS / count)),
    );
  }
  function newProgram(count = DEVICE_LED_COUNT) {
    return {
      id: uid(),
      name: "RGB Dance",
      mode: "independent",
      fade: true,
      ledCount: count,
      leds: Array.from({ length: count }, newTrack),
      frames: [{ ms: 700, leds: Array.from({ length: count }, black) }],
    };
  }
  function normalizeProgram(p) {
    if (!p) return null;
    const count = clamp(
      p.ledCount ||
        p.leds?.length ||
        p.frames?.[0]?.leds?.length ||
        DEVICE_LED_COUNT,
      1,
      MAX_LEDS,
    );
    let tracks = Array.isArray(p.leds)
      ? p.leds.slice(0, count).map((t) => ({
          steps: (Array.isArray(t?.steps) ? t.steps : [])
            .slice(0, MAX_TRACK_STEPS)
            .map((s) => ({
              ...normColor(s),
              ms: clamp(s.ms, MIN_MS, MAX_MS),
            })),
        }))
      : [];
    while (tracks.length < count) tracks.push(newTrack());
    tracks = tracks.map((t) => ({
      steps: t.steps.length ? t.steps : [newStep()],
    }));
    let budget = tracks.reduce((sum, t) => sum + t.steps.length, 0);
    for (let i = tracks.length - 1; i >= 0 && budget > MAX_TOTAL_STEPS; i--) {
      const removable = Math.min(
        tracks[i].steps.length - 1,
        budget - MAX_TOTAL_STEPS,
      );
      if (removable > 0) {
        tracks[i].steps.splice(tracks[i].steps.length - removable, removable);
        budget -= removable;
      }
    }
    let frames = Array.isArray(p.frames)
      ? p.frames.slice(0, maxSharedFrames(count)).map((f) => ({
          ms: clamp(f.ms, MIN_MS, MAX_MS),
          leds: Array.from({ length: count }, (_, i) =>
            normColor(f.leds?.[i] || black()),
          ),
        }))
      : [];
    if (!frames.length && Array.isArray(p.steps) && p.steps.length) {
      frames = p.steps.slice(0, maxSharedFrames(count)).map((f) => ({
        ms: clamp(f.ms, MIN_MS, MAX_MS),
        leds: Array.from({ length: count }, (_, i) =>
          normColor(f.leds?.[i] || black()),
        ),
      }));
    }
    if (!frames.length && p.mode === "shared" && Array.isArray(p.leds)) {
      const max = Math.max(1, ...p.leds.map((t) => t.steps?.length || 1));
      frames = Array.from(
        { length: Math.min(max, maxSharedFrames(count)) },
        (_, i) => ({
          ms: clamp(
            p.leds[0]?.steps?.[Math.min(i, (p.leds[0]?.steps?.length || 1) - 1)]
              ?.ms || 700,
            MIN_MS,
            MAX_MS,
          ),
          leds: Array.from({ length: count }, (_, led) =>
            normColor(
              p.leds[led]?.steps?.[
                Math.min(i, (p.leds[led]?.steps?.length || 1) - 1)
              ] || black(),
            ),
          ),
        }),
      );
    }
    if (!frames.length)
      frames = [{ ms: 700, leds: Array.from({ length: count }, black) }];
    return {
      id: String(p.id || uid()),
      name: String(p.name || "Untitled").slice(0, MAX_NAME),
      mode: p.mode === "shared" ? "shared" : "independent",
      fade: p.fade !== false,
      ledCount: count,
      leds: tracks,
      frames,
    };
  }
  function totalIndependentSteps(p = state.program) {
    return p.leds.reduce((n, t) => n + t.steps.length, 0);
  }
  function selectedTrack() {
    return state.program.leds[state.selectedLed];
  }
  function activeSteps() {
    return state.program.mode === "shared"
      ? state.program.frames
      : selectedTrack().steps;
  }
  function selectedColor() {
    return state.program.mode === "shared"
      ? state.program.frames[state.selectedStep].leds[state.selectedLed]
      : selectedTrack().steps[state.selectedStep];
  }
  function canAddStep() {
    return state.program.mode === "shared"
      ? state.program.frames.length < maxSharedFrames()
      : selectedTrack().steps.length < MAX_TRACK_STEPS &&
          totalIndependentSteps() < MAX_TOTAL_STEPS;
  }
  async function api(path, options = {}) {
    const response = await fetch(path, { cache: "no-store", ...options });
    let data = {};
    try {
      data = await response.json();
    } catch (_) {}
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }
  function renderPixels() {
    const host = $("preview-pixels");
    host.innerHTML = Array.from(
      { length: state.program.ledCount },
      (_, i) =>
        `<div class="pixel-wrap"><div class="pixel" id="pixel-${i}"></div><div class="pixel-label">${String(i + 1).padStart(2, "0")}</div></div>`,
    ).join("");
    $("preview-title").textContent = `${state.program.ledCount}-pixel strip`;
    $("sidebar-led-count").textContent =
      `${state.program.ledCount} LEDs configured`;
    $("led-count-input").value = state.program.ledCount;
  }
  function paintPixels(colors) {
    colors.forEach((c, i) => {
      const el = $("pixel-" + i);
      if (el) el.style.background = `rgb(${c.r},${c.g},${c.b})`;
    });
  }
  function mix(a, b, f) {
    return {
      r: Math.round(a.r + (b.r - a.r) * f),
      g: Math.round(a.g + (b.g - a.g) * f),
      b: Math.round(a.b + (b.b - a.b) * f),
    };
  }
  function fadeFactor(pos, duration) {
    const p = pos / duration;
    if (!state.program.fade || p <= 0.55) return 0;
    const x = clamp((p - 0.55) / 0.45, 0, 1);
    return x * x * (3 - 2 * x);
  }
  function sampleTrack(track, elapsed) {
    const total = track.steps.reduce((n, s) => n + s.ms, 0);
    if (!total) return black();
    let pos = elapsed % total,
      index = 0;
    while (index + 1 < track.steps.length && pos >= track.steps[index].ms) {
      pos -= track.steps[index].ms;
      index++;
    }
    const current = track.steps[index],
      next = track.steps[(index + 1) % track.steps.length];
    return mix(current, next, fadeFactor(pos, current.ms));
  }
  function sampleShared(elapsed) {
    const frames = state.program.frames,
      total = frames.reduce((n, f) => n + f.ms, 0);
    if (!total) return Array.from({ length: state.program.ledCount }, black);
    let pos = elapsed % total,
      index = 0;
    while (index + 1 < frames.length && pos >= frames[index].ms) {
      pos -= frames[index].ms;
      index++;
    }
    const a = frames[index],
      b = frames[(index + 1) % frames.length],
      factor = fadeFactor(pos, a.ms);
    return a.leds.map((color, i) => mix(color, b.leds[i], factor));
  }
  function currentPixels(elapsed) {
    return state.program.mode === "independent"
      ? state.program.leds.map((track) => sampleTrack(track, elapsed))
      : sampleShared(elapsed);
  }
  function drawStatic() {
    if (state.program.mode === "independent")
      paintPixels(state.program.leds.map((t) => t.steps[0]));
    else paintPixels(state.program.frames[0].leds);
  }
  function previewTick(now) {
    if (!state.localPlaying) return;
    const elapsed = now - state.previewStart;
    paintPixels(currentPixels(elapsed));
    $("preview-time").textContent = (elapsed / 1000).toFixed(2) + " s";
    state.raf = requestAnimationFrame(previewTick);
  }
  function stopPreview() {
    state.localPlaying = false;
    cancelAnimationFrame(state.raf);
    $("btn-preview").textContent = "▶ Preview locally";
    $("preview-state").textContent = "Ready";
    $("preview-time").textContent = "0.00 s";
    drawStatic();
  }
  function startPreview() {
    stopPreview();
    state.localPlaying = true;
    state.previewStart = performance.now();
    $("btn-preview").textContent = "■ Stop preview";
    $("preview-state").textContent =
      state.program.mode === "independent"
        ? "Playing independent timelines"
        : "Playing synchronized frames";
    state.raf = requestAnimationFrame(previewTick);
  }
  function renderMode() {
    const independent = state.program.mode === "independent";
    document
      .querySelectorAll("[data-mode]")
      .forEach((button) =>
        button.classList.toggle(
          "active",
          button.dataset.mode === state.program.mode,
        ),
      );
    $("mode-label").textContent = independent
      ? "Independent timelines"
      : "Synchronized frames";
    $("mode-explanation").textContent = independent
      ? "Independent mode: choose an LED below, then build only that LED's timeline. The other tracks remain unchanged."
      : "Synchronized mode: each frame contains all LED colors and one shared duration. Editing a frame changes its timing for the entire strip.";
    $("independent-editor").classList.toggle("hidden", !independent);
    $("shared-editor").classList.toggle("hidden", independent);
  }
  function renderTracks() {
    const host = $("track-list");
    host.innerHTML = state.program.leds
      .map((track, i) => {
        const total = track.steps.reduce((n, s) => n + s.ms, 0);
        const segments = track.steps
          .map(
            (step) =>
              `<span class="mini-segment" style="flex:${step.ms};background:${hex(step)}"></span>`,
          )
          .join("");
        return `<div class="track-card ${i === state.selectedLed ? "active" : ""}" data-track="${i}" role="button" tabindex="0"><div class="track-top"><div class="track-label"><span class="track-index">${String(i + 1).padStart(2, "0")}</span><div><strong>LED ${String(i + 1).padStart(2, "0")}</strong><small>${track.steps.length} steps · ${fmt(total)} cycle</small></div></div><span class="track-summary">${i === state.selectedLed ? "Editing" : "Select track"}</span></div><div class="mini-timeline">${segments}</div></div>`;
      })
      .join("");
    $("track-count-label").textContent =
      `${state.program.ledCount} independent tracks`;
    $("track-editor-title").textContent =
      `LED ${String(state.selectedLed + 1).padStart(2, "0")} · Independent timeline`;
  }
  function renderIndependentSteps() {
    const steps = selectedTrack().steps;
    $("step-list").innerHTML = steps
      .map(
        (step, i) =>
          `<div class="step-row ${i === state.selectedStep ? "active" : ""}"><button class="step-number" data-select-step="${i}">${String(i + 1).padStart(2, "0")}</button><span class="swatch" style="background:${hex(step)}"></span><div class="step-info"><strong>Step ${i + 1} · ${hex(step)}</strong><small>LED ${String(state.selectedLed + 1).padStart(2, "0")} only</small></div><input class="duration" data-step-duration="${i}" type="number" min="${MIN_MS}" max="${MAX_MS}" step="10" value="${step.ms}" aria-label="Step duration in milliseconds"><div class="step-actions"><button class="icon-btn" data-move-step="${i}:-1" title="Move earlier" ${i === 0 ? "disabled" : ""}>↑</button><button class="icon-btn" data-move-step="${i}:1" title="Move later" ${i === steps.length - 1 ? "disabled" : ""}>↓</button><button class="icon-btn" data-copy-step="${i}" title="Duplicate">＋</button><button class="icon-btn" data-delete-step="${i}" title="Delete" ${steps.length === 1 ? "disabled" : ""}>×</button></div></div>`,
      )
      .join("");
    $("btn-add-step").disabled = !canAddStep();
    $("btn-duplicate-step").disabled = !canAddStep();
    $("track-total").textContent =
      `LED ${state.selectedLed + 1} cycle: ${fmt(steps.reduce((n, s) => n + s.ms, 0))} · ${steps.length}/${MAX_TRACK_STEPS} steps · ${totalIndependentSteps()}/${MAX_TOTAL_STEPS} total steps`;
  }
  function renderSharedFrames() {
    const frames = state.program.frames;
    $("frame-count-label").textContent =
      `${frames.length}/${maxSharedFrames()} frames`;
    $("frame-list").innerHTML = frames
      .map(
        (frame, index) =>
          `<article class="frame-card ${index === state.selectedStep ? "active" : ""}"><div class="frame-head"><strong>FRAME ${String(index + 1).padStart(2, "0")}</strong><div class="btn-row"><label class="tiny" for="frame-duration-${index}">Duration</label><input class="duration" id="frame-duration-${index}" data-frame-duration="${index}" type="number" min="${MIN_MS}" max="${MAX_MS}" step="10" value="${frame.ms}"><button class="icon-btn" data-move-frame="${index}:-1" title="Move earlier" ${index === 0 ? "disabled" : ""}>↑</button><button class="icon-btn" data-move-frame="${index}:1" title="Move later" ${index === frames.length - 1 ? "disabled" : ""}>↓</button><button class="icon-btn" data-copy-frame="${index}" title="Duplicate">＋</button><button class="icon-btn" data-delete-frame="${index}" title="Delete" ${frames.length === 1 ? "disabled" : ""}>×</button></div></div><div class="frame-colors">${frame.leds.map((color, led) => `<button class="frame-led ${index === state.selectedStep && led === state.selectedLed ? "active" : ""}" data-frame-led="${index}:${led}"><div class="frame-led-color" style="background:${hex(color)}"></div><small>LED ${String(led + 1).padStart(2, "0")}</small></button>`).join("")}</div></article>`,
      )
      .join("");
    $("btn-add-frame").disabled = frames.length >= maxSharedFrames();
    $("btn-duplicate-frame").disabled = frames.length >= maxSharedFrames();
  }
  function renderPalette() {
    const host = $("color-palette");
    $("palette-count").textContent =
      `${state.palette.length}/${MAX_PALETTE} saved`;
    host.innerHTML = state.palette.length
      ? state.palette
          .map(
            (color, i) =>
              `<button class="palette-item" data-palette="${i}" title="Apply ${color}" style="background:${color}"><span data-remove-palette="${i}" title="Remove">×</span></button>`,
          )
          .join("")
      : `<div class="empty" style="width:100%">No custom colors saved yet.</div>`;
  }
  function renderLibrary() {
    $("library-count").textContent = `${state.library.length} saved`;
    $("library-list").innerHTML = state.library.length
      ? state.library
          .map(
            (p, i) =>
              `<div class="library-item"><div><strong>${esc(p.name)}</strong><small>${p.ledCount} LEDs · ${p.mode === "shared" ? p.frames.length + " synchronized frames" : "independent LED timelines"}</small></div><div class="library-actions"><button class="icon-btn" data-load-program="${i}" title="Load">↧</button><button class="icon-btn" data-upload-program="${i}" title="Upload">↑</button><button class="icon-btn" data-delete-program="${i}" title="Delete">×</button></div></div>`,
          )
          .join("")
      : `<div class="empty">No saved programs yet. Save your current design to keep it here.</div>`;
  }
  function renderAll() {
    renderMode();
    renderTracks();
    renderIndependentSteps();
    renderSharedFrames();
    renderPalette();
    renderLibrary();
    syncColorPicker();
    $("program-summary").textContent =
      `${state.program.ledCount} LEDs · ${state.program.mode === "shared" ? state.program.frames.length + " shared frames" : totalIndependentSteps() + " independent steps"}`;
  }
  function rgbToHsv({ r, g, b }) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b),
      d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = 60 * (((g - b) / d) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
    }
    if (h < 0) h += 360;
    return { h, s: max === 0 ? 0 : d / max, v: max };
  }
  function hsvToRgb(h, s, v) {
    h = ((h % 360) + 360) % 360;
    const c = v * s,
      x = c * (1 - Math.abs(((h / 60) % 2) - 1)),
      m = v - c;
    let a, b, d;
    if (h < 60) [a, b, d] = [c, x, 0];
    else if (h < 120) [a, b, d] = [x, c, 0];
    else if (h < 180) [a, b, d] = [0, c, x];
    else if (h < 240) [a, b, d] = [0, x, c];
    else if (h < 300) [a, b, d] = [x, 0, c];
    else [a, b, d] = [c, 0, x];
    return {
      r: Math.round((a + m) * 255),
      g: Math.round((b + m) * 255),
      b: Math.round((d + m) * 255),
    };
  }
  function setPickerColor(color) {
    state.hsv = rgbToHsv(color);
    syncColorPicker();
  }
  function syncColorPicker() {
    const c = selectedColor();
    state.hsv = rgbToHsv(c);
    $("hue-control").value = state.hsv.h;
    $("sv-plane").style.setProperty("--hue", state.hsv.h + "deg");
    $("sv-cursor").style.left = state.hsv.s * 100 + "%";
    $("sv-cursor").style.top = (1 - state.hsv.v) * 100 + "%";
    $("color-chip").style.background = hex(c);
    $("color-hex").value = hex(c);
    $("color-r").value = c.r;
    $("color-g").value = c.g;
    $("color-b").value = c.b;
    $("selected-target").textContent =
      `LED ${String(state.selectedLed + 1).padStart(2, "0")} · ${state.program.mode === "shared" ? "Frame" : "Step"} ${String(state.selectedStep + 1).padStart(2, "0")}`;
  }
  function commitColor(color) {
    const c = normColor(color);
    if (state.program.mode === "shared")
      state.program.frames[state.selectedStep].leds[state.selectedLed] = c;
    else Object.assign(selectedTrack().steps[state.selectedStep], c);
    renderTracks();
    renderIndependentSteps();
    renderSharedFrames();
    syncColorPicker();
    if (!state.localPlaying) drawStatic();
  }
  function updateSv(event) {
    const rect = $("sv-plane").getBoundingClientRect();
    state.hsv.s = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    state.hsv.v = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1);
    commitColor(hsvToRgb(state.hsv.h, state.hsv.s, state.hsv.v));
  }
  function addIndependentStep(copy) {
    if (!canAddStep()) {
      toast("Step limit reached for this track or program", true);
      return;
    }
    const steps = selectedTrack().steps,
      source = steps[state.selectedStep];
    steps.splice(
      state.selectedStep + 1,
      0,
      copy ? { ...source } : { ...newStep() },
    );
    state.selectedStep++;
    stopPreview();
    renderAll();
    drawStatic();
  }
  function deleteIndependentStep(index) {
    const steps = selectedTrack().steps;
    if (steps.length <= 1) return;
    steps.splice(index, 1);
    state.selectedStep = Math.min(state.selectedStep, steps.length - 1);
    stopPreview();
    renderAll();
    drawStatic();
  }
  function moveIndependentStep(index, delta) {
    const steps = selectedTrack().steps,
      target = index + delta;
    if (target < 0 || target >= steps.length) return;
    [steps[index], steps[target]] = [steps[target], steps[index]];
    state.selectedStep = target;
    stopPreview();
    renderAll();
    drawStatic();
  }
  function addSharedFrame(copy) {
    const frames = state.program.frames;
    if (frames.length >= maxSharedFrames()) {
      toast("Synchronized frame limit reached for this strip length", true);
      return;
    }
    const source = frames[state.selectedStep];
    frames.splice(
      state.selectedStep + 1,
      0,
      copy
        ? clone(source)
        : {
            ms: 700,
            leds: Array.from({ length: state.program.ledCount }, black),
          },
    );
    state.selectedStep++;
    stopPreview();
    renderAll();
    drawStatic();
  }
  function deleteSharedFrame(index) {
    const frames = state.program.frames;
    if (frames.length <= 1) return;
    frames.splice(index, 1);
    state.selectedStep = Math.min(state.selectedStep, frames.length - 1);
    stopPreview();
    renderAll();
    drawStatic();
  }
  function moveSharedFrame(index, delta) {
    const frames = state.program.frames,
      target = index + delta;
    if (target < 0 || target >= frames.length) return;
    [frames[index], frames[target]] = [frames[target], frames[index]];
    state.selectedStep = target;
    stopPreview();
    renderAll();
    drawStatic();
  }
  function selectTrack(index) {
    state.selectedLed = index;
    state.selectedStep = Math.min(
      state.selectedStep,
      state.program.mode === "shared"
        ? state.program.frames.length - 1
        : state.program.leds[index].steps.length - 1,
    );
    renderAll();
    if (!state.localPlaying) drawStatic();
  }
  function selectStep(index) {
    state.selectedStep = index;
    renderAll();
    if (!state.localPlaying) drawStatic();
  }
  function setMode(mode) {
    if (mode === state.program.mode) return;
    stopPreview();
    state.program.mode = mode;
    state.selectedLed = Math.min(state.selectedLed, state.program.ledCount - 1);
    state.selectedStep = Math.min(
      state.selectedStep,
      mode === "shared"
        ? state.program.frames.length - 1
        : state.program.leds[state.selectedLed].steps.length - 1,
    );
    renderAll();
    drawStatic();
    toast(
      mode === "independent"
        ? "Independent timelines selected. Each LED has its own saved track."
        : "Synchronized frames selected. Each frame controls every LED.",
    );
  }
  function resizeProgram(count) {
    const p = state.program;
    count = clamp(count, 1, MAX_LEDS);
    if (count < p.ledCount) {
      p.leds = p.leds.slice(0, count);
      p.frames.forEach((frame) => (frame.leds = frame.leds.slice(0, count)));
    } else if (count > p.ledCount) {
      while (p.leds.length < count) p.leds.push(newTrack());
      p.frames.forEach((frame) => {
        while (frame.leds.length < count) frame.leds.push(black());
      });
    }
    p.ledCount = count;
    let total = p.leds.reduce((sum, track) => sum + track.steps.length, 0);
    for (let i = p.leds.length - 1; i >= 0 && total > MAX_TOTAL_STEPS; i--) {
      const removable = Math.min(
        p.leds[i].steps.length - 1,
        total - MAX_TOTAL_STEPS,
      );
      if (removable > 0) {
        p.leds[i].steps.splice(p.leds[i].steps.length - removable, removable);
        total -= removable;
      }
    }
    p.frames = p.frames.slice(0, maxSharedFrames(count));
    p.leds.forEach((track) => {
      if (!track.steps.length) track.steps.push(newStep());
    });
    state.selectedLed = Math.min(state.selectedLed, count - 1);
    state.selectedStep = Math.min(
      state.selectedStep,
      p.mode === "shared"
        ? p.frames.length - 1
        : p.leds[state.selectedLed].steps.length - 1,
    );
    renderPixels();
    renderAll();
    drawStatic();
  }
  async function applyLedCount() {
    const raw = Number($("led-count-input").value);
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_LEDS) {
      toast(`Enter a whole number from 1 to ${MAX_LEDS}`, true);
      $("led-count-input").value = state.program.ledCount;
      return;
    }
    try {
      const d = await api(API.config || "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ledCount: raw }),
      });
      resizeProgram(d.ledCount || raw);
      DEVICE_LED_COUNT = state.program.ledCount;
      toast(`ESP32 configured for ${state.program.ledCount} LEDs`);
    } catch (e) {
      $("led-count-input").value = state.program.ledCount;
      toast("Could not configure strip: " + e.message, true);
    }
  }
  function buildPayload(p = state.program) {
    if (p.mode === "shared")
      return {
        name: p.name,
        fade: p.fade,
        mode: "shared",
        ledCount: p.ledCount,
        frames: p.frames.map((frame) => ({
          ms: frame.ms,
          leds: frame.leds.map(normColor),
        })),
      };
    return {
      name: p.name,
      fade: p.fade,
      mode: "independent",
      ledCount: p.ledCount,
      leds: p.leds.map((track) => ({
        steps: track.steps.map((step) => ({
          r: step.r,
          g: step.g,
          b: step.b,
          ms: step.ms,
        })),
      })),
    };
  }
  async function uploadProgram(p = state.program) {
    try {
      if (p.ledCount !== DEVICE_LED_COUNT) {
        await api(API.config || "/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ledCount: p.ledCount }),
        });
        DEVICE_LED_COUNT = p.ledCount;
        if (p === state.program) resizeProgram(p.ledCount);
      }
      const result = await api(API.sequence || "/api/sequence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload(p)),
      });
      state.boardState = result.state || "playing";
      setConnection(true);
      updateBoardButtons();
      toast(
        `Uploaded ${p.mode === "shared" ? "synchronized frames" : "independent LED timelines"}`,
      );
    } catch (e) {
      setConnection(false);
      toast("Upload failed: " + e.message, true);
    }
  }
  function saveCurrentProgram() {
    state.program.name = ($("program-name").value.trim() || "Untitled").slice(
      0,
      MAX_NAME,
    );
    const copy = clone(state.program),
      index = state.library.findIndex((p) => p.id === copy.id);
    if (index < 0) state.library.push(copy);
    else state.library[index] = copy;
    persistLibrary();
    renderLibrary();
    toast("Program saved in this browser");
  }
  function exportProgram() {
    state.program.name = ($("program-name").value.trim() || "Untitled").slice(
      0,
      MAX_NAME,
    );
    const blob = new Blob([JSON.stringify(buildPayload(), null, 2)], {
        type: "application/json",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = state.program.name.replace(/[^a-z0-9_-]+/gi, "_") + ".json";
    a.click();
    URL.revokeObjectURL(url);
  }
  async function loadProgram(index) {
    const p = clone(state.library[index]);
    if (p.ledCount !== DEVICE_LED_COUNT) {
      try {
        await api(API.config || "/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ledCount: p.ledCount }),
        });
        DEVICE_LED_COUNT = p.ledCount;
      } catch (e) {
        toast("Could not set strip length: " + e.message, true);
        return;
      }
    }
    state.program = p;
    DEVICE_LED_COUNT = p.ledCount;
    state.selectedLed = 0;
    state.selectedStep = 0;
    $("program-name").value = p.name;
    $("fade-toggle") && ($("fade-toggle").checked = p.fade);
    renderPixels();
    renderAll();
    drawStatic();
    toast("Program loaded");
  }
  function newCurrentProgram() {
    stopPreview();
    state.program = newProgram(state.program.ledCount);
    state.selectedLed = 0;
    state.selectedStep = 0;
    $("program-name").value = state.program.name;
    $("fade-toggle").checked = state.program.fade;
    renderAll();
    drawStatic();
  }
  function setConnection(online) {
    $("connection-dot").className = "dot " + (online ? "online" : "offline");
    $("connection-text").textContent = online
      ? "ESP32 online"
      : "ESP32 offline";
  }
  function updateBoardButtons() {
    $("btn-board-pause").disabled = state.boardState !== "playing";
    $("btn-board-stop").disabled = state.boardState === "idle";
    $("btn-board-pause").textContent =
      state.boardState === "paused" ? "▶ Resume board" : "Ⅱ Pause board";
  }
  async function syncBoardStatus() {
    try {
      const d = await api(API.status || "/api/status");
      state.boardState = d.state || "idle";
      setConnection(true);
      updateBoardButtons();
    } catch (_) {
      setConnection(false);
    }
  }
  async function boardPauseResume() {
    try {
      const path =
        state.boardState === "paused"
          ? API.resume || "/api/resume"
          : API.pause || "/api/pause";
      const d = await api(path, { method: "POST" });
      state.boardState = d.state;
      updateBoardButtons();
    } catch (e) {
      toast(e.message, true);
    }
  }
  async function boardStop() {
    try {
      await api(API.stop || "/api/stop", { method: "POST" });
      state.boardState = "idle";
      updateBoardButtons();
    } catch (e) {
      toast(e.message, true);
    }
  }
  function renderNetwork(data) {
    $("net-mode").textContent = data.mode || "Unknown";
    $("net-ap-state").textContent = data.apEnabled
      ? "Enabled · " + (data.apSsid || "")
      : "Disabled";
    $("net-ap-ip").textContent = data.apEnabled
      ? data.apIp || "192.168.4.1"
      : "—";
    $("net-sta-state").textContent = data.staConnected
      ? "Connected · " + (data.staSsid || "")
      : data.staConnecting
        ? "Connecting · " + (data.staSsid || "")
        : "Not connected";
    $("net-sta-ip").textContent = data.staConnected ? data.staIp || "—" : "—";
    $("net-message").textContent =
      data.error ||
      "The setup AP starts automatically after every reboot. Router credentials are not auto-connected on boot.";
    $("ap-state-badge").textContent = data.apEnabled ? "Enabled" : "Disabled";
    $("btn-disable-ap").disabled = !data.apEnabled || !data.staConnected;
    if (data.apSsid && document.activeElement !== $("ap-ssid"))
      $("ap-ssid").value = data.apSsid;
    if (data.staSsid && document.activeElement !== $("sta-ssid"))
      $("sta-ssid").value = data.staSsid;
  }
  async function syncNetwork() {
    try {
      renderNetwork(await api(API.network || "/api/network"));
    } catch (e) {
      $("net-message").textContent = "Network status unavailable: " + e.message;
    }
  }
  async function saveApSettings() {
    const ssid = $("ap-ssid").value.trim();
    if (!ssid) {
      toast("Enter an AP network name", true);
      return;
    }
    try {
      await api(API.apConfig || "/api/network/ap-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssid, password: $("ap-password").value }),
      });
      $("ap-password").value = "";
      toast("AP settings saved; the setup network is restarting");
      setTimeout(syncNetwork, 1300);
    } catch (e) {
      toast(e.message, true);
    }
  }
  async function connectRouter() {
    const ssid = $("sta-ssid").value.trim();
    if (!ssid) {
      toast("Enter your router SSID", true);
      return;
    }
    try {
      await api(API.connect || "/api/network/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssid, password: $("sta-password").value }),
      });
      $("sta-password").value = "";
      toast("Connection attempt started. Setup AP remains enabled.");
      setTimeout(syncNetwork, 700);
    } catch (e) {
      toast(e.message, true);
    }
  }
  async function disableSetupAp() {
    try {
      await api(API.disableAp || "/api/network/disable-ap", { method: "POST" });
      toast("Setup AP disabled. Open the controller using its router IP.");
      setTimeout(syncNetwork, 1000);
    } catch (e) {
      toast(e.message, true);
    }
  }
  async function returnToApOnly() {
    try {
      await api(API.apMode || "/api/network/ap-mode", { method: "POST" });
      toast("Returning to setup AP only");
      setTimeout(syncNetwork, 1000);
    } catch (e) {
      toast(e.message, true);
    }
  }
  function showPage(page) {
    state.page = page;
    const studio = page === "studio";
    $("studio-page").classList.toggle("active", studio);
    $("network-page").classList.toggle("active", !studio);
    document
      .querySelectorAll("[data-page]")
      .forEach((button) =>
        button.classList.toggle("active", button.dataset.page === page),
      );
    $("page-heading").textContent = studio ? "LED Studio" : "Network";
    $("page-subtitle").textContent = studio
      ? "Build synchronized frames or independent timelines for every LED."
      : "Configure the setup access point and connect the ESP32 to your router.";
    if (!studio) syncNetwork();
  }
  // Editor interactions.
  $("track-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-track]");
    if (item) selectTrack(Number(item.dataset.track));
  });
  $("track-list").addEventListener("keydown", (event) => {
    if (
      (event.key === "Enter" || event.key === " ") &&
      event.target.matches("[data-track]")
    ) {
      event.preventDefault();
      selectTrack(Number(event.target.dataset.track));
    }
  });
  $("step-list").addEventListener("click", (event) => {
    const select = event.target.closest("[data-select-step]"),
      move = event.target.closest("[data-move-step]"),
      copy = event.target.closest("[data-copy-step]"),
      del = event.target.closest("[data-delete-step]");
    if (select) selectStep(Number(select.dataset.selectStep));
    else if (move) {
      const [i, d] = move.dataset.moveStep.split(":").map(Number);
      moveIndependentStep(i, d);
    } else if (copy) {
      state.selectedStep = Number(copy.dataset.copyStep);
      addIndependentStep(true);
    } else if (del) deleteIndependentStep(Number(del.dataset.deleteStep));
  });
  $("step-list").addEventListener("change", (event) => {
    if (event.target.matches("[data-step-duration]")) {
      const i = Number(event.target.dataset.stepDuration);
      selectedTrack().steps[i].ms = clamp(event.target.value, MIN_MS, MAX_MS);
      renderTracks();
      renderIndependentSteps();
    }
  });
  $("frame-list").addEventListener("click", (event) => {
    const color = event.target.closest("[data-frame-led]"),
      move = event.target.closest("[data-move-frame]"),
      copy = event.target.closest("[data-copy-frame]"),
      del = event.target.closest("[data-delete-frame]");
    if (color) {
      const [frame, led] = color.dataset.frameLed.split(":").map(Number);
      state.selectedStep = frame;
      state.selectedLed = led;
      renderAll();
      if (!state.localPlaying) drawStatic();
    } else if (move) {
      const [i, d] = move.dataset.moveFrame.split(":").map(Number);
      moveSharedFrame(i, d);
    } else if (copy) {
      state.selectedStep = Number(copy.dataset.copyFrame);
      addSharedFrame(true);
    } else if (del) deleteSharedFrame(Number(del.dataset.deleteFrame));
  });
  $("frame-list").addEventListener("change", (event) => {
    if (event.target.matches("[data-frame-duration]")) {
      const i = Number(event.target.dataset.frameDuration);
      state.program.frames[i].ms = clamp(event.target.value, MIN_MS, MAX_MS);
      renderSharedFrames();
    }
  });
  document
    .querySelectorAll("[data-mode]")
    .forEach((button) =>
      button.addEventListener("click", () => setMode(button.dataset.mode)),
    );
  document
    .querySelectorAll("[data-page]")
    .forEach((button) =>
      button.addEventListener("click", () => showPage(button.dataset.page)),
    );
  $("btn-add-step").addEventListener("click", () => addIndependentStep(false));
  $("btn-duplicate-step").addEventListener("click", () =>
    addIndependentStep(true),
  );
  $("btn-add-frame").addEventListener("click", () => addSharedFrame(false));
  $("btn-duplicate-frame").addEventListener("click", () =>
    addSharedFrame(true),
  );
  $("hue-control").addEventListener("input", (event) => {
    state.hsv.h = Number(event.target.value);
    $("sv-plane").style.setProperty("--hue", state.hsv.h + "deg");
    commitColor(hsvToRgb(state.hsv.h, state.hsv.s, state.hsv.v));
  });
  $("sv-plane").addEventListener("pointerdown", (event) => {
    event.preventDefault();
    $("sv-plane").setPointerCapture(event.pointerId);
    updateSv(event);
  });
  $("sv-plane").addEventListener("pointermove", (event) => {
    if ($("sv-plane").hasPointerCapture(event.pointerId)) {
      event.preventDefault();
      updateSv(event);
    }
  });
  $("sv-plane").addEventListener("pointerup", (event) => {
    if ($("sv-plane").hasPointerCapture(event.pointerId))
      $("sv-plane").releasePointerCapture(event.pointerId);
  });
  $("sv-plane").addEventListener("pointercancel", (event) => {
    if ($("sv-plane").hasPointerCapture(event.pointerId))
      $("sv-plane").releasePointerCapture(event.pointerId);
  });
  ["r", "g", "b"].forEach((channel) =>
    $(`color-${channel}`).addEventListener("change", () =>
      commitColor({
        r: Number($("color-r").value),
        g: Number($("color-g").value),
        b: Number($("color-b").value),
      }),
    ),
  );
  $("color-hex").addEventListener("change", (event) => {
    if (/^#[0-9a-f]{6}$/i.test(event.target.value))
      commitColor(fromHex(event.target.value));
    else syncColorPicker();
  });
  $("btn-save-color").addEventListener("click", () => {
    const color = hex(selectedColor());
    if (state.palette.includes(color)) {
      toast("That color is already saved");
      return;
    }
    if (state.palette.length >= MAX_PALETTE) {
      toast("Palette is full", true);
      return;
    }
    state.palette.push(color);
    persistPalette();
    renderPalette();
    toast("Color saved to palette");
  });
  $("color-palette").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-remove-palette]"),
      apply = event.target.closest("[data-palette]");
    if (remove) {
      state.palette.splice(Number(remove.dataset.removePalette), 1);
      persistPalette();
      renderPalette();
    } else if (apply)
      commitColor(fromHex(state.palette[Number(apply.dataset.palette)]));
  });
  $("btn-apply-led-count").addEventListener("click", applyLedCount);
  $("led-count-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") applyLedCount();
  });
  $("btn-preview").addEventListener("click", () =>
    state.localPlaying ? stopPreview() : startPreview(),
  );
  $("btn-upload").addEventListener("click", () => {
    state.program.name = ($("program-name").value.trim() || "Untitled").slice(
      0,
      MAX_NAME,
    );
    state.program.fade = $("fade-toggle").checked;
    uploadProgram();
  });
  $("btn-board-pause").addEventListener("click", boardPauseResume);
  $("btn-board-stop").addEventListener("click", boardStop);
  $("btn-new").addEventListener("click", newCurrentProgram);
  $("btn-save").addEventListener("click", saveCurrentProgram);
  $("btn-export").addEventListener("click", exportProgram);
  $("fade-toggle").addEventListener(
    "change",
    (event) => (state.program.fade = event.target.checked),
  );
  $("program-name").addEventListener(
    "input",
    (event) => (state.program.name = event.target.value.slice(0, MAX_NAME)),
  );
  $("library-list").addEventListener("click", (event) => {
    const load = event.target.closest("[data-load-program]"),
      upload = event.target.closest("[data-upload-program]"),
      del = event.target.closest("[data-delete-program]");
    if (load) loadProgram(Number(load.dataset.loadProgram));
    else if (upload)
      uploadProgram(state.library[Number(upload.dataset.uploadProgram)]);
    else if (del) {
      state.library.splice(Number(del.dataset.deleteProgram), 1);
      persistLibrary();
      renderLibrary();
    }
  });
  // Network interactions.
  $("btn-refresh-network").addEventListener("click", syncNetwork);
  $("btn-save-ap").addEventListener("click", saveApSettings);
  $("btn-connect-router").addEventListener("click", connectRouter);
  $("btn-disable-ap").addEventListener("click", disableSetupAp);
  $("btn-ap-only").addEventListener("click", returnToApOnly);
  // Restore local programs and palette; both animation models remain stored in each program.
  state.program = newProgram(DEVICE_LED_COUNT);
  let saved = loadJSON(PROGRAM_KEY, null);
  if (!Array.isArray(saved))
    saved = loadJSON("rgb-dance-mixed-timeline-modes-v3", null);
  if (!Array.isArray(saved))
    saved = loadJSON("rgb-dance-independent-tracks-v2", null);
  if (!Array.isArray(saved)) saved = loadJSON("rgb-dance-shared-frames-v1", []);
  state.library = (Array.isArray(saved) ? saved : [])
    .map(normalizeProgram)
    .filter(Boolean);
  state.palette = loadJSON(PALETTE_KEY, [])
    .filter((color) => /^#[0-9a-f]{6}$/i.test(color))
    .slice(0, MAX_PALETTE);
  $("program-name").value = state.program.name;
  $("fade-toggle").checked = state.program.fade;
  renderPixels();
  renderAll();
  drawStatic();
  syncBoardStatus();
  async function initializeDevice() {
    try {
      const d = await api(API.config || "/api/config");
      if (d.ledCount && d.ledCount !== state.program.ledCount) {
        DEVICE_LED_COUNT = d.ledCount;
        resizeProgram(d.ledCount);
      } else DEVICE_LED_COUNT = d.ledCount || DEVICE_LED_COUNT;
    } catch (_) {
      /* The editor can still be used offline. */
    }
  }
  initializeDevice();
  syncNetwork();
  setInterval(syncBoardStatus, 4000);
  setInterval(() => {
    if (state.page === "network") syncNetwork();
  }, 4000);
})();
