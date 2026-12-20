/**
 * Adaptive Lighting — Curve Editor (Brightness & Dim-to-Warm Colour Temperature).
 *
 * Room brightness = playhead on the X axis + scrub strip (live, throttled).
 * Curves-UI groups share one series line (separate from Home Assistant light groups).
 */
(() => {
  const COLORS = [
    "#059669",
    "#2563eb",
    "#d97706",
    "#e11d48",
    "#7c3aed",
    "#0d9488",
    "#ca8a04",
    "#475569",
  ];

  const PAD = { l: 52, r: 16, t: 22, b: 42 };
  const VB = { w: 720, h: 420 };
  const DEFAULT_BINARY_THRESHOLD = 50;
  const DEFAULT_MIN_KELVIN = 2000;
  const DEFAULT_MAX_KELVIN = 5500;
  const LIVE_THROTTLE_MS = 160;

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function scaleRanged(src, dst, value) {
    const [a, b] = src;
    const [c, d] = dst;
    if (a === b) return c;
    return c + ((value - a) * (d - c)) / (b - a);
  }

  /**
   * Approximate blackbody colour temperature (Kelvin) to RGB string.
   * Based on Tanner Helland's algorithm, tuned so 1800–2700K renders warm amber/orange.
   */
  function kelvinToRgbParts(kelvin) {
    const temp = clamp(Number(kelvin) || 3500, 1000, 12000) / 100;
    let r, g, b;
    if (temp <= 66) {
      r = 255;
      g = 99.4708025861 * Math.log(temp) - 161.1195681661;
      b =
        temp <= 19
          ? 0
          : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
    } else {
      r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
      g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
      b = 255;
    }
    return [
      clamp(Math.round(r), 0, 255),
      clamp(Math.round(g), 0, 255),
      clamp(Math.round(b), 0, 255),
    ];
  }

  function kelvinToRgb(kelvin) {
    const [r, g, b] = kelvinToRgbParts(kelvin);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function kelvinToRgba(kelvin, alpha) {
    const [r, g, b] = kelvinToRgbParts(kelvin);
    return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(2)})`;
  }

  function preparePoints(points) {
    const map = new Map([[0, 0]]);
    for (const p of points || []) {
      const v = clamp(Math.round(Number(p.virtual)), 0, 100);
      const r = clamp(Math.round(Number(p.real)), 0, 100);
      if (!Number.isFinite(v) || !Number.isFinite(r) || v === 0) continue;
      map.set(v, r);
    }
    if (!map.has(100)) {
      let last = 100;
      for (const [v, r] of map) {
        if (v > 0) last = r;
      }
      map.set(100, last);
    }
    return [...map.entries()]
      .map(([virtual, real]) => ({ virtual, real }))
      .sort((a, b) => a.virtual - b.virtual);
  }

  function prepareTempPoints(points, minK, maxK) {
    const lo = Math.round(minK);
    const hi = Math.round(maxK);
    const map = new Map();
    for (const p of points || []) {
      const v = clamp(Math.round(Number(p.virtual)), 0, 100);
      const k = clamp(Math.round(Number(p.kelvin)), lo, hi);
      if (!Number.isFinite(v) || !Number.isFinite(k)) continue;
      map.set(v, k);
    }
    if (!map.size) {
      return [
        { virtual: 0, kelvin: lo },
        { virtual: 100, kelvin: hi },
      ];
    }
    const sorted = [...map.entries()]
      .map(([virtual, kelvin]) => ({ virtual, kelvin }))
      .sort((a, b) => a.virtual - b.virtual);
    if (!map.has(0)) {
      sorted.unshift({ virtual: 0, kelvin: sorted[0].kelvin });
    }
    if (!map.has(100)) {
      sorted.push({ virtual: 100, kelvin: sorted[sorted.length - 1].kelvin });
    }
    return sorted;
  }

  function sampleCurve(curve, x) {
    if (!curve) return 0;
    if (curve.binary) {
      return x >= curve.threshold ? 100 : 0;
    }
    const prepared = preparePoints(curve.points);
    const clamped = clamp(x, 0, 100);
    for (let i = 1; i < prepared.length; i++) {
      const a = prepared[i - 1];
      const b = prepared[i];
      if (clamped <= b.virtual) {
        return scaleRanged([a.virtual, b.virtual], [a.real, b.real], clamped);
      }
    }
    return prepared[prepared.length - 1].real;
  }

  function sampleTempCurve(tempCurve, x, minK, maxK, fallbackKelvin) {
    const lo = minK ?? DEFAULT_MIN_KELVIN;
    const hi = maxK ?? DEFAULT_MAX_KELVIN;
    if (!tempCurve || !tempCurve.custom || !tempCurve.points?.length) {
      return clamp(
        Math.round(fallbackKelvin ?? lo + (hi - lo) * 0.55),
        lo,
        hi
      );
    }
    const prepared = prepareTempPoints(tempCurve.points, lo, hi);
    const clamped = clamp(x, 0, 100);
    for (let i = 1; i < prepared.length; i++) {
      const a = prepared[i - 1];
      const b = prepared[i];
      if (clamped <= b.virtual) {
        return Math.round(
          scaleRanged([a.virtual, b.virtual], [a.kelvin, b.kelvin], clamped)
        );
      }
    }
    return prepared[prepared.length - 1].kelvin;
  }

  const TEMP_PRESETS = [
    {
      id: "sun",
      label: "Follow AL sun",
      custom: false,
      build: () => [],
    },
    {
      id: "warm_dim",
      label: "Warm dim",
      custom: true,
      build: (lo, hi) => [
        { virtual: 0, kelvin: lo },
        { virtual: 30, kelvin: Math.round(lo + (hi - lo) * 0.14) },
        { virtual: 65, kelvin: Math.round(lo + (hi - lo) * 0.52) },
        { virtual: 100, kelvin: hi },
      ],
    },
    {
      id: "incandescent",
      label: "Incandescent",
      custom: true,
      build: (lo, hi) => [
        { virtual: 0, kelvin: lo },
        { virtual: 25, kelvin: Math.round(lo + (hi - lo) * 0.06) },
        { virtual: 50, kelvin: Math.round(lo + (hi - lo) * 0.18) },
        { virtual: 80, kelvin: Math.round(lo + (hi - lo) * 0.65) },
        { virtual: 100, kelvin: hi },
      ],
    },
    {
      id: "candlelight",
      label: "Candlelight",
      custom: true,
      build: (lo, hi) => [
        { virtual: 0, kelvin: lo },
        { virtual: 50, kelvin: Math.round(lo + (hi - lo) * 0.08) },
        { virtual: 80, kelvin: Math.round(lo + (hi - lo) * 0.25) },
        { virtual: 100, kelvin: Math.round(lo + (hi - lo) * 0.5) },
      ],
    },
    {
      id: "linear",
      label: "Linear",
      custom: true,
      build: (lo, hi) => [
        { virtual: 0, kelvin: lo },
        { virtual: 100, kelvin: hi },
      ],
    },
  ];

  function detectTempPreset(tempCurve, minK, maxK) {
    if (!tempCurve || !tempCurve.custom) return "sun";
    const pts = prepareTempPoints(tempCurve.points, minK, maxK);
    for (const preset of TEMP_PRESETS) {
      if (!preset.custom) continue;
      const target = prepareTempPoints(preset.build(minK, maxK), minK, maxK);
      if (target.length !== pts.length) continue;
      const same = target.every(
        (tp, i) =>
          tp.virtual === pts[i].virtual && Math.abs(tp.kelvin - pts[i].kelvin) <= 25
      );
      if (same) return preset.id;
    }
    return null;
  }

  function toSvgX(pct) {
    return PAD.l + (pct / 100) * (VB.w - PAD.l - PAD.r);
  }

  function toSvgY(pct) {
    return PAD.t + ((100 - pct) / 100) * (VB.h - PAD.t - PAD.b);
  }

  function toSvgTempY(kelvin, minK, maxK) {
    const span = Math.max(1, maxK - minK);
    const norm = clamp((kelvin - minK) / span, 0, 1);
    return PAD.t + (1 - norm) * (VB.h - PAD.t - PAD.b);
  }

  function fromSvgX(x) {
    return clamp(((x - PAD.l) / (VB.w - PAD.l - PAD.r)) * 100, 0, 100);
  }

  function fromSvgY(y) {
    return clamp((1 - (y - PAD.t) / (VB.h - PAD.t - PAD.b)) * 100, 0, 100);
  }

  function fromSvgTempY(y, minK, maxK) {
    const norm = clamp(1 - (y - PAD.t) / (VB.h - PAD.t - PAD.b), 0, 1);
    return clamp(Math.round((minK + norm * (maxK - minK)) / 10) * 10, minK, maxK);
  }

  function polyline(points) {
    return preparePoints(points)
      .map(
        (p, i) =>
          `${i ? "L" : "M"}${toSvgX(p.virtual).toFixed(1)},${toSvgY(p.real).toFixed(1)}`
      )
      .join(" ");
  }

  function tempPolyline(points, minK, maxK) {
    return prepareTempPoints(points, minK, maxK)
      .map(
        (p, i) =>
          `${i ? "L" : "M"}${toSvgX(p.virtual).toFixed(1)},${toSvgTempY(p.kelvin, minK, maxK).toFixed(1)}`
      )
      .join(" ");
  }

  function thresholdFromPoints(points) {
    const prepared = preparePoints(points);
    const on = prepared.find((p) => p.real > 0 && p.virtual > 0);
    if (on) return clamp(on.virtual, 1, 100);
    return DEFAULT_BINARY_THRESHOLD;
  }

  function newGroupId() {
    return `cg_${Math.random().toString(36).slice(2, 12)}`;
  }

  function formatKelvin(k) {
    return `${Math.round(k)} K`;
  }

  function niceKelvinTicks(minK, maxK) {
    const span = maxK - minK;
    const step = span <= 1500 ? 250 : span <= 3000 ? 500 : 1000;
    const ticks = [minK];
    const first = Math.ceil((minK + step * 0.4) / step) * step;
    for (let k = first; k <= maxK - step * 0.4; k += step) {
      ticks.push(k);
    }
    ticks.push(maxK);
    return ticks;
  }

  const DEMO = {
    entry_id: "demo",
    title: "Living Room",
    min_color_temp: 2000,
    max_color_temp: 5500,
    lights: [
      "light.ceiling",
      "light.sofa_lamp",
      "light.closet_switch",
      "light.floor_lamp",
    ],
    names: {
      "light.ceiling": "Ceiling",
      "light.sofa_lamp": "Sofa lamp",
      "light.closet_switch": "Closet (on/off)",
      "light.floor_lamp": "Floor lamp",
    },
    binary_lights: ["light.closet_switch"],
    curves: {
      "light.ceiling": {
        points: [
          { virtual: 60, real: 0 },
          { virtual: 100, real: 100 },
        ],
      },
      "light.sofa_lamp": {
        points: [
          { virtual: 20, real: 0 },
          { virtual: 60, real: 100 },
          { virtual: 100, real: 40 },
        ],
      },
      "light.closet_switch": {
        binary: true,
        threshold: 45,
        points: [{ virtual: 45, real: 100 }],
      },
      "light.floor_lamp": {
        points: [
          { virtual: 20, real: 0 },
          { virtual: 60, real: 100 },
          { virtual: 100, real: 40 },
        ],
      },
    },
    color_temp_curves: {
      "light.ceiling": {
        custom: false,
        points: [],
        min_kelvin: 2000,
        max_kelvin: 5500,
      },
      "light.sofa_lamp": {
        custom: true,
        points: [
          { virtual: 0, kelvin: 2000 },
          { virtual: 25, kelvin: 2210 },
          { virtual: 50, kelvin: 2630 },
          { virtual: 80, kelvin: 4275 },
          { virtual: 100, kelvin: 5500 },
        ],
        min_kelvin: 2000,
        max_kelvin: 5500,
      },
      "light.floor_lamp": {
        custom: true,
        points: [
          { virtual: 0, kelvin: 2000 },
          { virtual: 25, kelvin: 2210 },
          { virtual: 50, kelvin: 2630 },
          { virtual: 80, kelvin: 4275 },
          { virtual: 100, kelvin: 5500 },
        ],
        min_kelvin: 2000,
        max_kelvin: 5500,
      },
      "light.closet_switch": {
        custom: false,
        points: [],
        min_kelvin: 2000,
        max_kelvin: 5500,
      },
    },
    curve_groups: {
      cg_demo1: {
        name: "Lounge pair",
        members: ["light.sofa_lamp", "light.floor_lamp"],
      },
    },
    room: {
      entity_id: "light.living_room_room",
      state: "on",
      brightness: 140,
      brightness_pct: 55,
    },
    light_states: {
      "light.ceiling": {
        state: "off",
        brightness: 0,
        brightness_pct: 0,
        binary: false,
        is_ha_light_group: false,
        supports_color_temp: true,
        color_temp_kelvin: 3850,
        min_color_temp_kelvin: 2000,
        max_color_temp_kelvin: 5500,
      },
      "light.sofa_lamp": {
        state: "on",
        brightness: 180,
        brightness_pct: 71,
        binary: false,
        is_ha_light_group: false,
        supports_color_temp: true,
        color_temp_kelvin: 2700,
        min_color_temp_kelvin: 2000,
        max_color_temp_kelvin: 5500,
      },
      "light.closet_switch": {
        state: "on",
        brightness: null,
        brightness_pct: 100,
        binary: true,
        is_ha_light_group: false,
        supports_color_temp: false,
      },
      "light.floor_lamp": {
        state: "on",
        brightness: 180,
        brightness_pct: 71,
        binary: false,
        is_ha_light_group: false,
        supports_color_temp: true,
        color_temp_kelvin: 2700,
        min_color_temp_kelvin: 2000,
        max_color_temp_kelvin: 5500,
      },
    },
    available_lights: [{ entity_id: "light.hallway", name: "Hallway", is_ha_light_group: false }],
  };

  class CurveEditor {
    constructor(root) {
      this.root = root;
      this.demo = root.dataset.mode === "demo" || !window.hassConnection;
      this.state = {
        instances: [],
        entryId: null,
        title: "",
        mode: "brightness", // "brightness" | "temp"
        minKelvin: DEFAULT_MIN_KELVIN,
        maxKelvin: DEFAULT_MAX_KELVIN,
        lights: [],
        names: {},
        curves: {},
        colorTempCurves: {},
        curveGroups: {},
        selectedSeries: null, // light entity_id OR group id
        selectedPointVirtual: null,
        dirty: false,
        roomPct: 55,
        intensity: 100,
        intensityFloor: "sleep",
        intensityNumberEnabled: false,
        lightStates: {},
        availableLights: [],
        /** Entity ids checked for a new Curves-UI group (survives list re-renders). */
        groupCheckedIds: new Set(),
        addOpen: false,
        hoverInfo: null, // { x, y, label }
        status: "",
        undo: null,
      };
      this.drag = null;
      this._liveTimer = null;
      this._livePending = null;
      this._pollTimer = null;
      this._toastTimer = null;
      this._build();
      this._bind();
      this.init();
    }

    _build() {
      this.root.innerHTML = `
        <div class="al-shell">
          <header class="al-header">
            <div class="al-header-title">
              <h1>Adaptive Lighting</h1>
              <div class="al-instance-wrap">
                <select class="al-select compact" data-el="instance" aria-label="Adaptive Lighting instance"></select>
              </div>
            </div>
            <div class="al-header-actions">
              <button type="button" class="al-btn ghost" data-el="reset" title="Reset the selected light or group">Reset</button>
              <span class="al-dirty-dot" data-el="dirty-dot" title="Unsaved changes" aria-hidden="true"></span>
              <button type="button" class="al-btn primary" data-el="save" disabled>Save</button>
            </div>
          </header>

          <div class="al-workspace">
            <section class="al-card al-plot-card" aria-label="Curve editor">
              <div class="al-plot-head">
                <div class="al-segmented" role="tablist" aria-label="Curve mode">
                  <button type="button" class="al-seg-btn active" role="tab" aria-selected="true" data-mode="brightness">
                    <span class="al-seg-dot" style="background:var(--al-accent)"></span>
                    Brightness
                  </button>
                  <button type="button" class="al-seg-btn" role="tab" aria-selected="false" data-mode="temp">
                    <span class="al-seg-dot" style="background:linear-gradient(135deg,#ff8c2b,#ffe6bf)"></span>
                    Colour temp
                  </button>
                </div>
                <div class="al-room-badge">
                  <span class="al-room-swatch" data-el="room-swatch"></span>
                  <span>Room <strong data-el="room-pct">55%</strong></span>
                  <span data-el="room-extra"></span>
                </div>
              </div>

              <div class="al-presets-wrap" data-el="presets-wrap">
                <div class="al-presets-inner">
                  <div class="al-presets" data-el="presets"></div>
                </div>
              </div>

              <div class="al-plot-stage">
                <svg id="al-plot" viewBox="0 0 ${VB.w} ${VB.h}" role="img" aria-label="Response curve plot"></svg>
                <div class="al-scrub-strip" data-el="scrub" role="slider" aria-valuemin="0" aria-valuemax="100" aria-label="Room brightness">
                  <div class="al-scrub-track" data-el="scrub-track"></div>
                  <div class="al-scrub-fill" data-el="scrub-fill"></div>
                  <div class="al-scrub-grab" data-el="scrub-grab"></div>
                  <span class="al-scrub-label" data-el="scrub-label">55%</span>
                </div>
              </div>

              <div class="al-intensity-bar" title="Blends the whole room from Adaptive Lighting's sun target toward the floor (sleep or min)">
                <span class="al-intensity-label">Intensity</span>
                <input type="range" min="0" max="100" step="1" value="100" class="al-intensity-slider" data-el="intensity-slider" aria-label="Room intensity" />
                <span class="al-intensity-val" data-el="intensity-val">100%</span>
                <span class="al-intensity-floor" data-el="intensity-floor">→ sleep</span>
              </div>

              <div class="al-plot-footer">
                <span data-el="footer-hint">Click curve to add point · right-click or Delete to remove · drag strip to test live</span>
                <div class="al-status" data-el="status"></div>
              </div>
            </section>

            <aside class="al-card al-sidebar" aria-label="Lights and curve groups">
              <div class="al-sidebar-head">
                <span class="al-sidebar-title">Lights &amp; groups</span>
                <span class="al-sidebar-count" data-el="series-count">0</span>
              </div>

              <div class="al-group-drawer" data-el="group-drawer">
                <div class="al-group-drawer-inner">
                  <div class="al-group-bar">
                    <div class="al-group-bar-meta">
                      <span data-el="group-meta">0 selected</span>
                      <button type="button" class="al-btn ghost sm" data-el="group-cancel">Cancel</button>
                    </div>
                    <div class="al-group-bar-controls">
                      <input class="al-input" data-el="group-name" placeholder="Group name" aria-label="New curve group name" />
                      <button type="button" class="al-btn primary sm" data-el="group-btn">Group</button>
                    </div>
                  </div>
                </div>
              </div>

              <div class="al-list" data-el="list"></div>

              <div class="al-add-section">
                <button type="button" class="al-add-toggle" data-el="add-toggle" aria-expanded="false">
                  <span>+ Add light</span>
                  <span data-el="add-chevron" style="font-size:0.7rem">▾</span>
                </button>
                <div class="al-add-body" data-el="add-body">
                  <div class="al-add-body-inner">
                    <div class="al-add-row">
                      <select class="al-select" data-el="add-select" aria-label="Add light"></select>
                      <button type="button" class="al-btn sm" data-el="add-btn">Add</button>
                    </div>
                  </div>
                </div>
              </div>
            </aside>
          </div>

          <div data-el="toast-host"></div>
          <div data-el="menu-host"></div>
        </div>
      `;

      this.els = {
        instance: this.root.querySelector('[data-el="instance"]'),
        reset: this.root.querySelector('[data-el="reset"]'),
        save: this.root.querySelector('[data-el="save"]'),
        dirtyDot: this.root.querySelector('[data-el="dirty-dot"]'),
        modeBtns: this.root.querySelectorAll('[data-mode]'),
        presetsWrap: this.root.querySelector('[data-el="presets-wrap"]'),
        presets: this.root.querySelector('[data-el="presets"]'),
        list: this.root.querySelector('[data-el="list"]'),
        seriesCount: this.root.querySelector('[data-el="series-count"]'),
        status: this.root.querySelector('[data-el="status"]'),
        footerHint: this.root.querySelector('[data-el="footer-hint"]'),
        roomPct: this.root.querySelector('[data-el="room-pct"]'),
        roomExtra: this.root.querySelector('[data-el="room-extra"]'),
        roomSwatch: this.root.querySelector('[data-el="room-swatch"]'),
        scrub: this.root.querySelector('[data-el="scrub"]'),
        scrubTrack: this.root.querySelector('[data-el="scrub-track"]'),
        scrubFill: this.root.querySelector('[data-el="scrub-fill"]'),
        scrubGrab: this.root.querySelector('[data-el="scrub-grab"]'),
        scrubLabel: this.root.querySelector('[data-el="scrub-label"]'),
        intensitySlider: this.root.querySelector('[data-el="intensity-slider"]'),
        intensityVal: this.root.querySelector('[data-el="intensity-val"]'),
        intensityFloor: this.root.querySelector('[data-el="intensity-floor"]'),
        groupDrawer: this.root.querySelector('[data-el="group-drawer"]'),
        groupMeta: this.root.querySelector('[data-el="group-meta"]'),
        groupCancel: this.root.querySelector('[data-el="group-cancel"]'),
        groupName: this.root.querySelector('[data-el="group-name"]'),
        groupBtn: this.root.querySelector('[data-el="group-btn"]'),
        addToggle: this.root.querySelector('[data-el="add-toggle"]'),
        addBody: this.root.querySelector('[data-el="add-body"]'),
        addChevron: this.root.querySelector('[data-el="add-chevron"]'),
        addSelect: this.root.querySelector('[data-el="add-select"]'),
        addBtn: this.root.querySelector('[data-el="add-btn"]'),
        toastHost: this.root.querySelector('[data-el="toast-host"]'),
        menuHost: this.root.querySelector('[data-el="menu-host"]'),
        svg: this.root.querySelector("#al-plot"),
      };
    }

    _bind() {
      this.els.instance.addEventListener("change", () => {
        this.loadEntry(this.els.instance.value);
      });
      this.els.save.addEventListener("click", () => this.save());
      this.els.reset.addEventListener("click", () => this.resetSelected());
      this.els.addBtn.addEventListener("click", () => this.addSelectedLight());
      this.els.addToggle.addEventListener("click", () => this.toggleAddDrawer());
      this.els.groupBtn.addEventListener("click", () => this.groupChecked());
      this.els.groupCancel.addEventListener("click", () => this.cancelGroupCheck());
      this.els.groupName.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this.groupChecked();
        }
      });

      this.els.modeBtns.forEach((btn) => {
        btn.addEventListener("click", () => this.setMode(btn.dataset.mode));
      });

      this.els.intensitySlider.addEventListener("input", () => {
        this.setIntensity(Number(this.els.intensitySlider.value), { live: true });
      });
      this.els.intensitySlider.addEventListener("change", () => {
        this.applyIntensity(Number(this.els.intensitySlider.value));
      });

      this.els.scrub.addEventListener("pointerdown", (e) => this.onScrubDown(e));
      this.els.svg.addEventListener("pointerdown", (e) => this.onPlotDown(e));
      this.els.svg.addEventListener("pointermove", (e) => this.onPlotHover(e));
      this.els.svg.addEventListener("pointerleave", () => {
        if (!this.drag && this.state.hoverInfo) {
          this.state.hoverInfo = null;
          this.renderPlot();
        }
      });
      this.els.svg.addEventListener("contextmenu", (e) => this.onContextMenu(e));
      window.addEventListener("pointermove", (e) => this.onPointerMove(e));
      window.addEventListener("pointerup", () => this.onPointerUp());
      window.addEventListener("keydown", (e) => this.onKeyDown(e));
      window.addEventListener("click", () => this.hideMenu());
    }

    async init() {
      if (this.demo) {
        this.state.instances = [{ entry_id: "demo", title: DEMO.title }];
        this.fillInstances();
        this.applyPayload(DEMO);
        this.setStatus("Demo mode", "");
        return;
      }
      try {
        const result = await this.ws("adaptive_lighting/list_instances");
        this.state.instances = result.instances || [];
        this.fillInstances();
        if (this.state.instances.length) {
          await this.loadEntry(this.state.instances[0].entry_id);
        } else {
          this.setStatus("No Adaptive Lighting instances found.", "error");
        }
        this._pollTimer = setInterval(() => this.refreshLiveState(), 2500);
      } catch (err) {
        this.setStatus(`Could not load instances: ${err}`, "error");
      }
    }

    fillInstances() {
      this.els.instance.innerHTML = this.state.instances
        .map(
          (i) =>
            `<option value="${escapeAttr(i.entry_id)}">${escapeHtml(i.title || i.entry_id)}</option>`
        )
        .join("");
    }

    async loadEntry(entryId) {
      if (this.demo) {
        this.applyPayload(DEMO);
        return;
      }
      const result = await this.ws("adaptive_lighting/get_curves", {
        entry_id: entryId,
      });
      this.applyPayload(result);
    }

    async refreshLiveState() {
      if (this.demo || !this.state.entryId || this.drag) return;
      try {
        const result = await this.ws("adaptive_lighting/get_curves", {
          entry_id: this.state.entryId,
        });
        this.state.lightStates = result.light_states || {};
        this.state.availableLights = result.available_lights || [];
        if (result.room && document.activeElement !== this.els.scrub) {
          const pct = Number(result.room.brightness_pct) || 0;
          if (pct !== this.state.roomPct) {
            this.state.roomPct = pct;
          }
        }
        if (result.intensity && document.activeElement !== this.els.intensitySlider) {
          const iv = Number(result.intensity.value);
          if (Number.isFinite(iv)) this.state.intensity = clamp(Math.round(iv), 0, 100);
          if (result.intensity.floor) this.state.intensityFloor = result.intensity.floor;
          this.state.intensityNumberEnabled = Boolean(result.intensity.number_enabled);
        }
        this.fillAddSelect();
        this.render();
      } catch (_) {
        /* ignore */
      }
    }

    applyPayload(payload) {
      this.state.entryId = payload.entry_id;
      this.state.title = payload.title;
      this.state.minKelvin = Number(payload.min_color_temp) || DEFAULT_MIN_KELVIN;
      this.state.maxKelvin = Number(payload.max_color_temp) || DEFAULT_MAX_KELVIN;
      if (this.state.maxKelvin <= this.state.minKelvin) {
        this.state.minKelvin = DEFAULT_MIN_KELVIN;
        this.state.maxKelvin = DEFAULT_MAX_KELVIN;
      }
      this.state.lights = payload.lights || [];
      this.state.names = payload.names || {};
      this.state.lightStates = payload.light_states || {};
      this.state.availableLights = payload.available_lights || [];
      this.state.curveGroups = payload.curve_groups || {};
      this.state.groupCheckedIds = new Set();
      const roomPct = Number(payload.room?.brightness_pct);
      this.state.roomPct = Number.isFinite(roomPct) ? roomPct : 55;
      const iv = Number(payload.intensity?.value);
      this.state.intensity = Number.isFinite(iv) ? clamp(Math.round(iv), 0, 100) : 100;
      this.state.intensityFloor = payload.intensity?.floor || "sleep";
      this.state.intensityNumberEnabled = Boolean(payload.intensity?.number_enabled);
      const binarySet = new Set(payload.binary_lights || []);

      this.state.curves = {};
      this.state.colorTempCurves = {};
      for (const id of this.state.lights) {
        const raw = (payload.curves && payload.curves[id]) || {};
        const binary = Boolean(raw.binary) || binarySet.has(id);
        if (binary) {
          const threshold = clamp(
            Number(raw.threshold ?? thresholdFromPoints(raw.points || [])),
            1,
            100
          );
          this.state.curves[id] = {
            binary: true,
            threshold,
            points: [{ virtual: threshold, real: 100 }],
          };
        } else {
          this.state.curves[id] = {
            binary: false,
            threshold: DEFAULT_BINARY_THRESHOLD,
            points: preparePoints(
              raw.points || raw || [{ virtual: 100, real: 100 }]
            ),
          };
        }

        const rawCt = (payload.color_temp_curves && payload.color_temp_curves[id]) || {};
        const lo = Number(rawCt.min_kelvin) || this.state.minKelvin;
        const hi = Number(rawCt.max_kelvin) || this.state.maxKelvin;
        const custom = Boolean(rawCt.custom) && Array.isArray(rawCt.points) && rawCt.points.length > 0;
        this.state.colorTempCurves[id] = {
          custom,
          min_kelvin: lo,
          max_kelvin: hi > lo ? hi : this.state.maxKelvin,
          points: custom
            ? prepareTempPoints(rawCt.points, lo, hi > lo ? hi : this.state.maxKelvin)
            : [],
        };
      }

      const series = this.seriesList();
      this.state.selectedSeries = series[0]?.id || null;
      this.state.selectedPointVirtual = null;
      this.state.hoverInfo = null;
      this.setDirty(false);
      this.fillAddSelect();
      this.render();
    }

    setMode(mode) {
      if (mode !== "brightness" && mode !== "temp") return;
      if (this.state.mode === mode) return;
      this.state.mode = mode;
      this.state.selectedPointVirtual = null;
      this.state.hoverInfo = null;
      this.els.modeBtns.forEach((btn) => {
        const active = btn.dataset.mode === mode;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
      });
      this.els.footerHint.textContent =
        mode === "temp"
          ? "Drag curve or pick a preset · 0% & 100% endpoints editable · right-click or Delete to remove"
          : "Click curve to add point · right-click or Delete to remove · drag strip to test live";
      this.render();
    }

    toggleAddDrawer(force) {
      this.state.addOpen = typeof force === "boolean" ? force : !this.state.addOpen;
      this.els.addBody.classList.toggle("open", this.state.addOpen);
      this.els.addToggle.setAttribute("aria-expanded", this.state.addOpen ? "true" : "false");
      this.els.addChevron.textContent = this.state.addOpen ? "▴" : "▾";
    }

    /** Series shown on the plot: one per ungrouped light + one per curve group. */
    seriesList() {
      const grouped = new Set();
      const series = [];
      for (const [gid, g] of Object.entries(this.state.curveGroups || {})) {
        const members = (g.members || []).filter((m) =>
          this.state.lights.includes(m)
        );
        if (members.length < 2) continue;
        members.forEach((m) => grouped.add(m));
        series.push({
          id: gid,
          kind: "group",
          name: g.name || "Group",
          members,
          primary: members[0],
        });
      }
      for (const id of this.state.lights) {
        if (grouped.has(id)) continue;
        series.push({
          id,
          kind: "light",
          name: this.state.names[id] || id,
          members: [id],
          primary: id,
        });
      }
      return series;
    }

    selectedSeriesObj() {
      return this.seriesList().find((s) => s.id === this.state.selectedSeries) || null;
    }

    selectedCurve() {
      const s = this.selectedSeriesObj();
      return s ? this.state.curves[s.primary] : null;
    }

    selectedTempCurve() {
      const s = this.selectedSeriesObj();
      return s ? this.state.colorTempCurves[s.primary] : null;
    }

    kelvinBounds(entityId) {
      const tc = this.state.colorTempCurves[entityId];
      const st = this.state.lightStates[entityId];
      const lo =
        Number(tc?.min_kelvin) ||
        Number(st?.min_color_temp_kelvin) ||
        this.state.minKelvin;
      const hi =
        Number(tc?.max_kelvin) ||
        Number(st?.max_color_temp_kelvin) ||
        this.state.maxKelvin;
      return hi > lo
        ? { minK: lo, maxK: hi }
        : { minK: this.state.minKelvin, maxK: this.state.maxKelvin };
    }

    plotKelvinBounds() {
      return { minK: this.state.minKelvin, maxK: this.state.maxKelvin };
    }

    sunFallbackKelvin(entityId) {
      const st = this.state.lightStates[entityId];
      const { minK, maxK } = this.plotKelvinBounds();
      if (st?.color_temp_kelvin && Number.isFinite(Number(st.color_temp_kelvin))) {
        return clamp(Math.round(Number(st.color_temp_kelvin)), minK, maxK);
      }
      return Math.round(minK + (maxK - minK) * 0.55);
    }

    /** Ensure a light's temp curve is custom before editing it. */
    promoteTempCurve(entityId) {
      const { minK, maxK } = this.plotKelvinBounds();
      let tc = this.state.colorTempCurves[entityId];
      if (!tc) {
        tc = { custom: false, points: [], min_kelvin: minK, max_kelvin: maxK };
        this.state.colorTempCurves[entityId] = tc;
      }
      if (!tc.custom || !tc.points?.length) {
        const sunK = this.sunFallbackKelvin(entityId);
        tc.custom = true;
        tc.points = [
          { virtual: 0, kelvin: clamp(minK, minK, maxK) },
          { virtual: 50, kelvin: sunK },
          { virtual: 100, kelvin: maxK },
        ];
      }
      return tc;
    }

    /** When editing a group curve, keep all members' curve objects in sync. */
    syncSelectedGroupCurves() {
      const s = this.selectedSeriesObj();
      if (!s || s.kind !== "group") return;
      const primaryCurve = this.state.curves[s.primary];
      if (primaryCurve) {
        for (const m of s.members) {
          if (m === s.primary) continue;
          this.state.curves[m] = primaryCurve.binary
            ? {
                binary: true,
                threshold: primaryCurve.threshold,
                points: [{ virtual: primaryCurve.threshold, real: 100 }],
              }
            : {
                binary: false,
                threshold: DEFAULT_BINARY_THRESHOLD,
                points: preparePoints(primaryCurve.points),
              };
        }
      }
      const primaryCt = this.state.colorTempCurves[s.primary];
      if (primaryCt) {
        const { minK, maxK } = this.plotKelvinBounds();
        for (const m of s.members) {
          if (m === s.primary) continue;
          this.state.colorTempCurves[m] = {
            custom: Boolean(primaryCt.custom),
            min_kelvin: primaryCt.min_kelvin || minK,
            max_kelvin: primaryCt.max_kelvin || maxK,
            points: primaryCt.custom
              ? prepareTempPoints(primaryCt.points, minK, maxK)
              : [],
          };
        }
      }
    }

    fillAddSelect() {
      const options = this.state.availableLights || [];
      if (!options.length) {
        this.els.addSelect.innerHTML =
          '<option value="">No other lights available</option>';
        this.els.addBtn.disabled = true;
        return;
      }
      this.els.addSelect.innerHTML = options
        .map((l) => {
          const tag = l.is_ha_light_group ? " · HA group" : "";
          return `<option value="${escapeAttr(l.entity_id)}">${escapeHtml(l.name)}${tag}</option>`;
        })
        .join("");
      this.els.addBtn.disabled = false;
    }

    setStatus(text, kind) {
      this.state.status = text;
      this.els.status.textContent = text;
      this.els.status.className = `al-status ${kind || ""}`;
    }

    setDirty(dirty) {
      this.state.dirty = dirty;
      this.els.save.disabled = !dirty;
      this.els.dirtyDot.classList.toggle("visible", dirty);
    }

    markDirty() {
      this.setDirty(true);
      this.syncSelectedGroupCurves();
      this.setStatus("Unsaved changes", "");
    }

    setRoomPct(pct, { live = true } = {}) {
      this.state.roomPct = clamp(Math.round(pct), 0, 100);
      this.updateScrubChrome();
      this.renderPlot();
      this.renderList();
      if (live) this.queueLiveRoom(this.state.roomPct);
    }

    updateScrubChrome() {
      const pct = this.state.roomPct;
      this.els.roomPct.textContent = `${pct}%`;
      this.els.scrubLabel.textContent = `${pct}%`;
      this.els.scrubFill.style.width = `${pct}%`;
      this.els.scrubGrab.style.left = `${pct}%`;
      this.els.scrub.setAttribute("aria-valuenow", String(pct));

      const sel = this.selectedSeriesObj();
      const { minK, maxK } = this.plotKelvinBounds();
      if (this.state.mode === "temp") {
        // Compute live Kelvin gradient along the selected light/group (or default min→max)
        const stops = [];
        const tc = sel && !this.isBinaryLight(sel.primary) ? this.state.colorTempCurves[sel.primary] : null;
        const fallback = sel ? this.sunFallbackKelvin(sel.primary) : Math.round(minK + (maxK - minK) * 0.55);
        for (let i = 0; i <= 10; i++) {
          const x = i * 10;
          const k = tc?.custom
            ? sampleTempCurve(tc, x, minK, maxK, fallback)
            : Math.round(minK + ((maxK - minK) * x) / 100);
          stops.push(`${kelvinToRgb(k)} ${x}%`);
        }
        const grad = `linear-gradient(to right, ${stops.join(", ")})`;
        this.els.scrubTrack.style.background = grad;
        this.els.scrubTrack.style.opacity = "0.24";
        this.els.scrubFill.style.background = grad;
        this.els.scrubFill.style.backgroundSize = pct > 0 ? `${(10000 / Math.max(pct, 1)).toFixed(1)}% 100%` : "100% 100%";

        if (sel && !this.isBinaryLight(sel.primary)) {
          const bulbPct = this.curvePctAtPlayhead(sel.primary);
          const curK = sampleTempCurve(tc, bulbPct, minK, maxK, fallback);
          this.els.roomExtra.textContent = `· ${bulbPct}% · ${formatKelvin(curK)}`;
          this.els.roomSwatch.style.background = kelvinToRgb(curK);
          this.els.roomSwatch.style.opacity = bulbPct > 0 ? String(0.35 + (bulbPct / 100) * 0.65) : "0.45";
        } else {
          this.els.roomExtra.textContent = "";
          this.els.roomSwatch.style.background = "var(--al-muted)";
          this.els.roomSwatch.style.opacity = "0.5";
        }
      } else {
        this.els.scrubTrack.style.background = "none";
        this.els.scrubFill.style.background = "var(--al-room-fill)";
        this.els.scrubFill.style.backgroundSize = "auto";
        if (sel) {
          const curPct = this.curvePctAtPlayhead(sel.primary);
          const tc = this.state.colorTempCurves[sel.primary];
          const curK = this.isBinaryLight(sel.primary)
            ? 3000
            : sampleTempCurve(tc, curPct, minK, maxK, this.sunFallbackKelvin(sel.primary));
          this.els.roomExtra.textContent = this.isBinaryLight(sel.primary)
            ? `· ${curPct >= 100 ? "On" : "Off"}`
            : `· ${curPct}%`;
          this.els.roomSwatch.style.background =
            curPct > 0 ? kelvinToRgb(curK) : "var(--al-surface-3)";
          this.els.roomSwatch.style.opacity = curPct > 0 ? String(0.45 + (curPct / 100) * 0.55) : "0.6";
        } else {
          this.els.roomExtra.textContent = "";
          this.els.roomSwatch.style.background = "var(--al-accent)";
          this.els.roomSwatch.style.opacity = "1";
        }
      }
      this.updateIntensityChrome();
    }

    updateIntensityChrome() {
      if (!this.els.intensitySlider) return;
      const val = clamp(Math.round(Number(this.state.intensity) || 0), 0, 100);
      this.els.intensitySlider.value = String(val);
      this.els.intensityVal.textContent = `${val}%`;
      this.els.intensityFloor.textContent = `→ ${this.state.intensityFloor || "sleep"}`;
    }

    setIntensity(val, { live = false } = {}) {
      this.state.intensity = clamp(Math.round(val), 0, 100);
      this.updateIntensityChrome();
      if (live) {
        if (this._intensityTimer) clearTimeout(this._intensityTimer);
        this._intensityTimer = setTimeout(() => {
          this._intensityTimer = null;
          this.applyIntensity(this.state.intensity);
        }, LIVE_THROTTLE_MS);
      }
    }

    async applyIntensity(val) {
      const clamped = clamp(Math.round(val), 0, 100);
      if (this.demo) {
        this.setStatus(`Demo room intensity set to ${clamped}% (→ ${this.state.intensityFloor}).`, "ok");
        return;
      }
      try {
        await this.ws("adaptive_lighting/set_intensity", {
          entry_id: this.state.entryId,
          intensity: clamped,
        });
        this.setStatus(`Room intensity set to ${clamped}%.`, "ok");
      } catch (err) {
        this.setStatus(`Could not set intensity: ${err}`, "error");
      }
    }

    queueLiveRoom(pct) {
      this._livePending = pct;
      if (this._liveTimer) return;
      this._liveTimer = setTimeout(() => {
        this._liveTimer = null;
        const next = this._livePending;
        this._livePending = null;
        if (next != null) this.applyRoomBrightness(next, { silent: true });
      }, LIVE_THROTTLE_MS);
    }

    async applyRoomBrightness(pct, { silent = false } = {}) {
      if (this.demo) {
        if (!silent) this.setStatus(`Demo room set to ${pct}%.`, "ok");
        return;
      }
      try {
        await this.ws("adaptive_lighting/set_room_brightness", {
          entry_id: this.state.entryId,
          brightness_pct: Math.round(pct),
        });
        if (!silent) this.setStatus(`Room set to ${pct}%.`, "ok");
        setTimeout(() => this.refreshLiveState(), 500);
      } catch (err) {
        this.setStatus(`Could not set room brightness: ${err}`, "error");
      }
    }

    applyTempPreset(presetId) {
      const sel = this.selectedSeriesObj();
      if (!sel || this.isBinaryLight(sel.primary)) return;
      const preset = TEMP_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      const { minK, maxK } = this.plotKelvinBounds();
      this.state.colorTempCurves[sel.primary] = {
        custom: preset.custom,
        min_kelvin: minK,
        max_kelvin: maxK,
        points: preset.custom ? prepareTempPoints(preset.build(minK, maxK), minK, maxK) : [],
      };
      this.state.selectedPointVirtual = null;
      this.markDirty();
      this.render();
      this.setStatus(
        preset.custom
          ? `Applied “${preset.label}” temperature curve`
          : "Reverted to Adaptive Lighting sun schedule",
        "ok"
      );
    }

    resetSelected() {
      const sel = this.selectedSeriesObj();
      if (!sel) return;
      if (this.state.mode === "temp") {
        if (this.isBinaryLight(sel.primary)) return;
        this.applyTempPreset("sun");
        return;
      }
      const curve = this.selectedCurve();
      if (!curve) return;
      if (curve.binary) {
        curve.threshold = DEFAULT_BINARY_THRESHOLD;
        curve.points = [{ virtual: DEFAULT_BINARY_THRESHOLD, real: 100 }];
      } else {
        curve.points = preparePoints([{ virtual: 100, real: 100 }]);
      }
      this.state.selectedPointVirtual = null;
      this.markDirty();
      this.render();
    }

    async addSelectedLight() {
      const entityId = this.els.addSelect.value;
      if (!entityId) return;
      if (this.demo) {
        const avail = this.state.availableLights.find((l) => l.entity_id === entityId);
        this.state.lights.push(entityId);
        this.state.names[entityId] = avail?.name || entityId;
        this.state.curves[entityId] = {
          binary: false,
          threshold: DEFAULT_BINARY_THRESHOLD,
          points: preparePoints([{ virtual: 100, real: 100 }]),
        };
        this.state.colorTempCurves[entityId] = {
          custom: false,
          min_kelvin: this.state.minKelvin,
          max_kelvin: this.state.maxKelvin,
          points: [],
        };
        this.state.availableLights = this.state.availableLights.filter(
          (l) => l.entity_id !== entityId
        );
        this.state.selectedSeries = entityId;
        this.fillAddSelect();
        this.toggleAddDrawer(false);
        this.markDirty();
        this.render();
        return;
      }
      try {
        const result = await this.ws("adaptive_lighting/update_lights", {
          entry_id: this.state.entryId,
          lights: [...this.state.lights, entityId],
        });
        this.applyPayload(result);
        this.toggleAddDrawer(false);
        this.setStatus(`Added ${entityId}.`, "ok");
      } catch (err) {
        this.setStatus(`Could not add light: ${err}`, "error");
      }
    }

    isBinaryLight(entityId) {
      return Boolean(this.state.curves[entityId]?.binary);
    }

    /** "binary" | "dimmable" | null based on current groupCheckedIds. */
    groupSelectionKind() {
      const ids = [...this.state.groupCheckedIds];
      if (!ids.length) return null;
      return this.isBinaryLight(ids[0]) ? "binary" : "dimmable";
    }

    cancelGroupCheck() {
      this.state.groupCheckedIds = new Set();
      this.els.groupName.value = "";
      this.renderList();
    }

    toggleGroupCheck(entityId, checked) {
      if (!checked) {
        this.state.groupCheckedIds.delete(entityId);
        this.renderList();
        return;
      }
      const kind = this.isBinaryLight(entityId) ? "binary" : "dimmable";
      const current = this.groupSelectionKind();
      if (current && current !== kind) {
        this.setStatus(
          "Cannot mix on/off and dimmable lights in one group.",
          "error"
        );
        this.renderList();
        return;
      }
      this.state.groupCheckedIds.add(entityId);
      this.renderList();
    }

    groupChecked() {
      const members = [...this.state.groupCheckedIds].filter((id) =>
        this.state.lights.includes(id)
      );
      if (members.length < 2) {
        this.setStatus("Check at least 2 lights to group.", "error");
        return;
      }
      const bins = members.map((m) => this.isBinaryLight(m));
      if (bins.some((b) => b) && bins.some((b) => !b)) {
        this.setStatus("Cannot mix on/off and dimmable lights.", "error");
        return;
      }
      for (const [gid, g] of Object.entries(this.state.curveGroups)) {
        g.members = (g.members || []).filter((m) => !members.includes(m));
        if (g.members.length < 2) delete this.state.curveGroups[gid];
      }
      const id = newGroupId();
      const name =
        (this.els.groupName.value || "").trim() || `Group (${members.length})`;
      this.state.curveGroups[id] = { name, members };
      const primary = members[0];
      const { minK, maxK } = this.plotKelvinBounds();
      for (const m of members.slice(1)) {
        const src = this.state.curves[primary];
        this.state.curves[m] = src.binary
          ? {
              binary: true,
              threshold: src.threshold,
              points: [{ virtual: src.threshold, real: 100 }],
            }
          : {
              binary: false,
              threshold: DEFAULT_BINARY_THRESHOLD,
              points: preparePoints(src.points),
            };
        const srcCt = this.state.colorTempCurves[primary];
        if (srcCt) {
          this.state.colorTempCurves[m] = {
            custom: Boolean(srcCt.custom),
            min_kelvin: srcCt.min_kelvin || minK,
            max_kelvin: srcCt.max_kelvin || maxK,
            points: srcCt.custom
              ? prepareTempPoints(srcCt.points, minK, maxK)
              : [],
          };
        }
      }
      this.state.selectedSeries = id;
      this.state.groupCheckedIds = new Set();
      this.els.groupName.value = "";
      this.markDirty();
      this.render();
      this.setStatus(`Created group “${name}”. Save to persist.`, "ok");
    }

    ungroup(groupId) {
      if (!this.state.curveGroups[groupId]) return;
      const name = this.state.curveGroups[groupId].name;
      delete this.state.curveGroups[groupId];
      const series = this.seriesList();
      this.state.selectedSeries = series[0]?.id || null;
      this.markDirty();
      this.render();
      this.setStatus(`Ungrouped “${name}”.`, "ok");
    }

    async save() {
      this.syncSelectedGroupCurves();
      if (this.demo) {
        this.setDirty(false);
        this.setStatus("Saved in demo memory.", "ok");
        return;
      }
      const curves = {};
      const color_temp_curves = {};
      const { minK, maxK } = this.plotKelvinBounds();
      for (const id of this.state.lights) {
        const curve = this.state.curves[id];
        if (curve) {
          if (curve.binary) {
            curves[id] = {
              binary: true,
              threshold: curve.threshold,
              points: [{ virtual: curve.threshold, real: 100 }],
            };
          } else {
            curves[id] = {
              binary: false,
              points: curve.points.filter((p) => p.virtual > 0),
            };
          }
        }
        const tc = this.state.colorTempCurves[id];
        if (tc && tc.custom && tc.points?.length) {
          color_temp_curves[id] = {
            custom: true,
            points: prepareTempPoints(tc.points, minK, maxK),
          };
        } else {
          color_temp_curves[id] = {
            custom: false,
            points: [],
          };
        }
      }
      try {
        await this.ws("adaptive_lighting/save_curves", {
          entry_id: this.state.entryId,
          curves,
          color_temp_curves,
          curve_groups: this.state.curveGroups,
        });
        this.setDirty(false);
        this.setStatus("Saved.", "ok");
      } catch (err) {
        this.setStatus(`Save failed: ${err}`, "error");
      }
    }

    ws(type, payload = {}) {
      return new Promise((resolve, reject) => {
        if (!window.hassConnection || !window.hassConnection.conn) {
          reject(new Error("No Home Assistant connection"));
          return;
        }
        window.hassConnection.conn
          .sendMessagePromise({ type, ...payload })
          .then(resolve)
          .catch(reject);
      });
    }

    render() {
      this.renderPresets();
      this.updateScrubChrome();
      this.renderPlot();
      this.renderList();
    }

    renderPresets() {
      const isTemp = this.state.mode === "temp";
      this.els.presetsWrap.classList.toggle("open", isTemp);
      if (!isTemp) return;
      const sel = this.selectedSeriesObj();
      const isBinary = sel ? this.isBinaryLight(sel.primary) : false;
      const tc = sel ? this.state.colorTempCurves[sel.primary] : null;
      const { minK, maxK } = this.plotKelvinBounds();
      const activePreset = !isBinary && sel ? detectTempPreset(tc, minK, maxK) : null;

      this.els.presets.innerHTML =
        `<span class="al-presets-label">Preset</span>` +
        TEMP_PRESETS.map((p) => {
          const active = activePreset === p.id ? "active" : "";
          const disabled = !sel || isBinary ? "disabled" : "";
          return `<button type="button" class="al-chip ${active}" data-preset="${escapeAttr(p.id)}" ${disabled}>${escapeHtml(p.label)}</button>`;
        }).join("");

      this.els.presets.querySelectorAll("[data-preset]").forEach((btn) => {
        btn.addEventListener("click", () => this.applyTempPreset(btn.dataset.preset));
      });
    }

    curvePctAtPlayhead(primaryId) {
      return Math.round(sampleCurve(this.state.curves[primaryId], this.state.roomPct));
    }

    renderGroupDrawer() {
      const count = this.state.groupCheckedIds.size;
      this.els.groupDrawer.classList.toggle("open", count > 0);
      if (count > 0) {
        const kind = this.groupSelectionKind();
        const typeLabel = kind === "binary" ? "on/off" : "dimmable";
        this.els.groupMeta.textContent =
          count === 1
            ? `1 ${typeLabel} light checked — pick 1+ more`
            : `${count} ${typeLabel} lights checked`;
        this.els.groupBtn.disabled = count < 2;
      }
    }

    renderList() {
      const series = this.seriesList();
      this.els.seriesCount.textContent = String(this.state.lights.length);
      this.renderGroupDrawer();

      if (!series.length) {
        this.els.list.innerHTML =
          '<div class="al-empty">Add lights below to start shaping curves.</div>';
        return;
      }

      const groupedMembers = new Set();
      Object.values(this.state.curveGroups || {}).forEach((g) =>
        (g.members || []).forEach((m) => groupedMembers.add(m))
      );

      const isTemp = this.state.mode === "temp";
      const { minK, maxK } = this.plotKelvinBounds();
      let html = "";

      series.forEach((s, idx) => {
        const color = COLORS[idx % COLORS.length];
        const selected = s.id === this.state.selectedSeries ? "selected" : "";
        const curve = this.state.curves[s.primary];
        const tc = this.state.colorTempCurves[s.primary];
        const isBinary = Boolean(curve?.binary);
        const pct = this.curvePctAtPlayhead(s.primary);
        const curK = isBinary
          ? null
          : sampleTempCurve(tc, pct, minK, maxK, this.sunFallbackKelvin(s.primary));

        const badges = [];
        if (isBinary) {
          badges.push(`<span class="al-badge">On/off · ${curve.threshold}%</span>`);
        } else if (isTemp) {
          badges.push(
            tc?.custom
              ? `<span class="al-badge custom-ct">Custom CT</span>`
              : `<span class="al-badge sun-ct">AL sun</span>`
          );
        }
        if (s.kind === "group") {
          badges.push(`<span class="al-badge">${s.members.length} lights</span>`);
        }

        const liveDotStyle = isBinary
          ? `background:${pct >= 100 ? "#f59e0b" : "transparent"};opacity:${pct >= 100 ? "1" : "0.45"}`
          : `background:${pct > 0 || isTemp ? kelvinToRgb(curK) : "transparent"};opacity:${isTemp ? "1" : pct > 0 ? (0.35 + (pct / 100) * 0.65).toFixed(2) : "0.4"}`;

        const readoutText = isBinary
          ? pct >= 100
            ? "On"
            : "Off"
          : isTemp
            ? formatKelvin(curK)
            : `${pct}%`;

        const dimmedClass = isTemp && isBinary ? "dimmed" : "";

        if (s.kind === "group") {
          html += `
            <div class="al-series" data-series="${escapeAttr(s.id)}">
              <div class="al-group-header ${selected} ${dimmedClass}" data-series="${escapeAttr(s.id)}" role="button" tabindex="0">
                <span class="al-swatch" style="background:${color}"></span>
                <span class="al-row-main">
                  <span class="al-light-name-line">
                    <span class="al-light-name">${escapeHtml(s.name)}</span>
                  </span>
                  <span class="al-light-meta-line">${badges.join("")}</span>
                </span>
                <span class="al-row-right">
                  <span class="al-live-pill">
                    <span class="al-live-dot" style="${liveDotStyle}"></span>
                    ${escapeHtml(readoutText)}
                  </span>
                  <button type="button" class="al-btn ghost sm" data-ungroup="${escapeAttr(s.id)}" title="Ungroup">Ungroup</button>
                </span>
              </div>
              ${s.members
                .map((m) => {
                  const st = this.state.lightStates[m];
                  const liveText = st?.binary
                    ? st.state === "on"
                      ? "On"
                      : "Off"
                    : isTemp
                      ? st?.color_temp_kelvin
                        ? formatKelvin(st.color_temp_kelvin)
                        : "—"
                      : st?.state === "on" && st.brightness_pct != null
                        ? `${st.brightness_pct}%`
                        : "Off";
                  return `
                  <div class="al-light-row member ${dimmedClass}" data-id="${escapeAttr(m)}">
                    <span class="al-swatch" style="background:${color};opacity:.45"></span>
                    <span class="al-row-main">
                      <span class="al-light-name">${escapeHtml(this.state.names[m] || m)}</span>
                    </span>
                    <span class="al-light-value">${escapeHtml(liveText)}</span>
                  </div>`;
                })
                .join("")}
            </div>`;
        } else {
          const id = s.primary;
          const st = this.state.lightStates[id];
          if (st?.is_ha_light_group) {
            badges.push(`<span class="al-badge">HA group</span>`);
          }
          const selectionKind = this.groupSelectionKind();
          const thisKind = isBinary ? "binary" : "dimmable";
          const incompatible = selectionKind != null && selectionKind !== thisKind;
          const checked = this.state.groupCheckedIds.has(id);
          let checkable = "";
          if (!groupedMembers.has(id)) {
            const title = incompatible
              ? "Cannot mix on/off and dimmable lights"
              : "Check to group with another light";
            checkable = `<input type="checkbox" data-group-check value="${escapeAttr(id)}" aria-label="${escapeAttr(title)}" title="${escapeAttr(title)}" ${checked ? "checked" : ""} ${incompatible ? "disabled" : ""} />`;
          }
          html += `
            <div class="al-series">
              <div class="al-light-row ${selected} ${dimmedClass}" data-series="${escapeAttr(id)}" role="button" tabindex="0">
                <span class="al-check-slot">${checkable}</span>
                <span class="al-swatch" style="background:${color}"></span>
                <span class="al-row-main">
                  <span class="al-light-name-line">
                    <span class="al-light-name">${escapeHtml(s.name)}</span>
                  </span>
                  <span class="al-light-meta-line">
                    ${badges.join("")}
                  </span>
                </span>
                <span class="al-row-right">
                  <span class="al-live-pill">
                    <span class="al-live-dot" style="${liveDotStyle}"></span>
                    ${escapeHtml(readoutText)}
                  </span>
                </span>
              </div>
            </div>`;
        }
      });

      this.els.list.innerHTML = html;

      this.els.list.querySelectorAll("input[data-group-check]").forEach((box) => {
        box.addEventListener("change", (e) => {
          e.stopPropagation();
          this.toggleGroupCheck(box.value, box.checked);
        });
        box.addEventListener("click", (e) => e.stopPropagation());
      });

      this.els.list.querySelectorAll("[data-series]").forEach((el) => {
        const activate = () => {
          this.state.selectedSeries = el.dataset.series;
          this.state.selectedPointVirtual = null;
          this.state.hoverInfo = null;
          this.hideMenu();
          this.render();
        };
        el.addEventListener("click", (e) => {
          if (e.target.closest("[data-ungroup], input")) return;
          activate();
        });
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        });
      });

      this.els.list.querySelectorAll("[data-ungroup]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.ungroup(btn.dataset.ungroup);
        });
      });
    }

    renderPlot() {
      const svg = this.els.svg;
      const isTemp = this.state.mode === "temp";
      const { minK, maxK } = this.plotKelvinBounds();
      const plotW = VB.w - PAD.l - PAD.r;
      const plotH = VB.h - PAD.t - PAD.b;

      const defs = [];
      const grid = [];

      // X grid + labels (shared in both modes)
      for (let i = 0; i <= 100; i += 25) {
        grid.push(
          `<line class="al-grid-line" x1="${toSvgX(i)}" y1="${PAD.t}" x2="${toSvgX(i)}" y2="${VB.h - PAD.b}" />`
        );
        grid.push(
          `<text class="al-axis-label" x="${toSvgX(i)}" y="${VB.h - 17}" text-anchor="middle">${i}%</text>`
        );
      }
      grid.push(
        `<text class="al-axis-title" x="${PAD.l + plotW / 2}" y="${VB.h - 8}" text-anchor="middle">${isTemp ? "Light brightness" : "Room brightness"}</text>`
      );

      if (isTemp) {
        // Kelvin gradient bar along the Y-axis edge
        const stops = [];
        for (let i = 0; i <= 8; i++) {
          const frac = i / 8;
          const k = maxK - frac * (maxK - minK);
          stops.push(`<stop offset="${(frac * 100).toFixed(1)}%" stop-color="${kelvinToRgb(k)}" />`);
        }
        defs.push(
          `<linearGradient id="al-kelvin-y" x1="0" y1="0" x2="0" y2="1">${stops.join("")}</linearGradient>`
        );
        // Subtle vertical gradient bar right beside the Y axis
        grid.push(
          `<rect x="${PAD.l - 6}" y="${PAD.t}" width="6" height="${plotH}" rx="2" fill="url(#al-kelvin-y)" opacity="0.92" />`
        );
        // Very faint warm-to-cool backdrop wash inside plot
        grid.push(
          `<rect x="${PAD.l}" y="${PAD.t}" width="${plotW}" height="${plotH}" fill="url(#al-kelvin-y)" opacity="0.065" />`
        );

        const ticks = niceKelvinTicks(minK, maxK);
        ticks.forEach((k) => {
          const y = toSvgTempY(k, minK, maxK);
          grid.push(
            `<line class="al-grid-line" x1="${PAD.l}" y1="${y}" x2="${VB.w - PAD.r}" y2="${y}" />`
          );
          grid.push(
            `<text class="al-axis-label" x="${PAD.l - 10}" y="${y + 3.5}" text-anchor="end">${k}</text>`
          );
        });
        grid.push(
          `<text class="al-axis-title" x="13" y="${PAD.t + plotH / 2}" text-anchor="middle" transform="rotate(-90 13 ${PAD.t + plotH / 2})">Kelvin (K)</text>`
        );
      } else {
        // Brightness Y grid + labels
        for (let i = 0; i <= 100; i += 25) {
          grid.push(
            `<line class="al-grid-line" x1="${PAD.l}" y1="${toSvgY(i)}" x2="${VB.w - PAD.r}" y2="${toSvgY(i)}" />`
          );
          grid.push(
            `<text class="al-axis-label" x="${PAD.l - 9}" y="${toSvgY(i) + 3.5}" text-anchor="end">${i}%</text>`
          );
        }
        // Subtle dashed diagonal 1:1 identity reference line
        grid.push(
          `<line class="al-ref-line" x1="${toSvgX(0)}" y1="${toSvgY(0)}" x2="${toSvgX(100)}" y2="${toSvgY(100)}" />`
        );
        grid.push(
          `<text class="al-axis-title" x="13" y="${PAD.t + plotH / 2}" text-anchor="middle" transform="rotate(-90 13 ${PAD.t + plotH / 2})">Light brightness</text>`
        );
      }

      const series = this.seriesList();
      const curvesHtml = [];
      const readoutItems = [];
      const roomPct = this.state.roomPct;
      const playX = toSvgX(roomPct);

      // Draw inactive curves first, then active curve on top
      const ordered = [...series].sort((a, b) => {
        const aSel = a.id === this.state.selectedSeries ? 1 : 0;
        const bSel = b.id === this.state.selectedSeries ? 1 : 0;
        return aSel - bSel;
      });

      ordered.forEach((s) => {
        const idx = series.findIndex((x) => x.id === s.id);
        const active = s.id === this.state.selectedSeries ? "active" : "";
        const color = COLORS[idx % COLORS.length];
        const curve = this.state.curves[s.primary];
        if (!curve) return;

        if (isTemp) {
          if (curve.binary) return; // Skip binary lights in temperature mode
          const tc = this.state.colorTempCurves[s.primary];
          const sunK = this.sunFallbackKelvin(s.primary);
          if (tc?.custom && tc.points?.length) {
            curvesHtml.push(
              `<path class="al-curve ${active}" data-series="${escapeAttr(s.id)}" stroke="${color}" d="${tempPolyline(tc.points, minK, maxK)}" />`
            );
          } else {
            const sunY = toSvgTempY(sunK, minK, maxK);
            curvesHtml.push(
              `<line class="al-curve al-sun-preview ${active}" data-series="${escapeAttr(s.id)}" stroke="${color}" x1="${toSvgX(0)}" y1="${sunY}" x2="${toSvgX(100)}" y2="${sunY}" />`
            );
            if (active) {
              curvesHtml.push(
                `<g pointer-events="none">
                  <rect class="al-sun-tag-bg" x="${toSvgX(4)}" y="${sunY - 19}" width="44" height="15" rx="4" />
                  <text class="al-sun-tag-text" x="${toSvgX(4) + 22}" y="${sunY - 8.5}" text-anchor="middle">AL sun</text>
                </g>`
              );
            }
          }
          const bulbPct = Math.round(sampleCurve(curve, roomPct));
          const kAtPlay = sampleTempCurve(tc, bulbPct, minK, maxK, sunK);
          readoutItems.push({
            xPct: bulbPct,
            y: toSvgTempY(kAtPlay, minK, maxK),
            dotY: toSvgTempY(kAtPlay, minK, maxK),
            color,
            short: String(s.name).slice(0, 18),
            val: formatKelvin(kAtPlay),
            active: Boolean(active),
          });
        } else {
          if (curve.binary) {
            const x = toSvgX(curve.threshold);
            curvesHtml.push(
              `<line class="al-binary-line ${active}" data-series="${escapeAttr(s.id)}" data-binary="1" stroke="${color}" x1="${x}" y1="${PAD.t}" x2="${x}" y2="${VB.h - PAD.b}" />`
            );
          } else {
            curvesHtml.push(
              `<path class="al-curve ${active}" data-series="${escapeAttr(s.id)}" stroke="${color}" d="${polyline(curve.points)}" />`
            );
          }
          const yVal = sampleCurve(curve, roomPct);
          readoutItems.push({
            xPct: roomPct,
            y: toSvgY(yVal),
            dotY: toSvgY(yVal),
            color,
            short: String(s.name).slice(0, 18),
            val: curve.binary ? (yVal >= 100 ? "On" : "Off") : `${Math.round(yVal)}%`,
            active: Boolean(active),
          });
        }
      });

      // Playhead vertical line (tracks selected light's output % in CT mode)
      const activeSel = this.selectedSeriesObj();
      const headPct =
        isTemp && activeSel && !this.isBinaryLight(activeSel.primary)
          ? Math.round(sampleCurve(this.state.curves[activeSel.primary], roomPct))
          : roomPct;
      const headX = toSvgX(headPct);
      const playhead = `<line class="al-playhead" x1="${headX}" y1="${PAD.t}" x2="${headX}" y2="${VB.h - PAD.b}" />`;

      // De-overlap playhead readout labels vertically
      readoutItems.sort((a, b) => a.y - b.y);
      const minGap = 16;
      for (let i = 1; i < readoutItems.length; i++) {
        if (readoutItems[i].y - readoutItems[i - 1].y < minGap) {
          readoutItems[i].y = readoutItems[i - 1].y + minGap;
        }
      }
      const maxLabelY = VB.h - PAD.b - 6;
      if (readoutItems.length && readoutItems[readoutItems.length - 1].y > maxLabelY) {
        readoutItems[readoutItems.length - 1].y = maxLabelY;
        for (let i = readoutItems.length - 2; i >= 0; i--) {
          if (readoutItems[i + 1].y - readoutItems[i].y < minGap) {
            readoutItems[i].y = Math.max(PAD.t + 10, readoutItems[i + 1].y - minGap);
          }
        }
      }
      const readouts = readoutItems
        .map((item) => {
          const itemX = toSvgX(item.xPct);
          const flipLeft = item.xPct > 75;
          const text = `${item.short} ${item.val}`;
          const approxW = Math.max(46, text.length * 5.6 + 10);
          const lx = flipLeft ? itemX - 9 : itemX + 9;
          const rx = flipLeft ? lx - approxW - 4 : lx - 4;
          const anchor = flipLeft ? "end" : "start";
          return `
            <circle cx="${itemX.toFixed(1)}" cy="${item.dotY.toFixed(1)}" r="${item.active ? 4.2 : 3.2}" fill="${item.color}" stroke="var(--al-surface)" stroke-width="1.5" />
            <rect class="al-readout-pill" x="${rx.toFixed(1)}" y="${(item.y - 8.5).toFixed(1)}" width="${approxW.toFixed(1)}" height="15" rx="4" />
            <text class="al-playhead-readout" x="${lx.toFixed(1)}" y="${(item.y + 2.5).toFixed(1)}" text-anchor="${anchor}" fill="${item.color}">${escapeHtml(text)}</text>
          `;
        })
        .join("");

      // Control point handles for selected series
      let points = "";
      let notice = "";
      const selSeries = this.selectedSeriesObj();
      const selCurve = this.selectedCurve();
      if (selSeries && selCurve) {
        const color =
          COLORS[series.findIndex((s) => s.id === selSeries.id) % COLORS.length];
        if (isTemp) {
          if (selCurve.binary) {
            const cx = PAD.l + plotW / 2;
            const cy = PAD.t + plotH / 2;
            notice = `
              <g pointer-events="none">
                <rect class="al-binary-notice-bg" x="${cx - 125}" y="${cy - 18}" width="250" height="36" rx="8" />
                <text class="al-binary-notice-text" x="${cx}" y="${cy + 4}" text-anchor="middle">On/off lights have no colour temperature</text>
              </g>`;
          } else {
            const tc = this.state.colorTempCurves[selSeries.primary];
            if (tc?.custom && tc.points?.length) {
              const pts = prepareTempPoints(tc.points, minK, maxK);
              points = pts
                .map((p, i) => {
                  const sel = this.state.selectedPointVirtual === p.virtual ? "1" : "0";
                  const r = sel === "1" ? 6.5 : 5;
                  const fill = kelvinToRgb(p.kelvin);
                  return `<circle class="al-point" data-index="${i}" data-virtual="${p.virtual}" data-mode="temp" data-selected="${sel}" cx="${toSvgX(p.virtual)}" cy="${toSvgTempY(p.kelvin, minK, maxK)}" r="${r}" fill="${fill}" style="stroke:${color}" />`;
                })
                .join("");
            } else {
              // Subtle midpoint drag hint handle on AL sun line
              const sunK = this.sunFallbackKelvin(selSeries.primary);
              const sunY = toSvgTempY(sunK, minK, maxK);
              points = `<circle class="al-point" data-index="promote" data-virtual="50" data-mode="temp" cx="${toSvgX(50)}" cy="${sunY}" r="5.5" fill="${kelvinToRgb(sunK)}" style="stroke:${color};stroke-dasharray:2 2" />`;
            }
          }
        } else {
          if (selCurve.binary) {
            const x = toSvgX(selCurve.threshold);
            const yMid = PAD.t + plotH / 2;
            points = `<circle class="al-point al-binary-handle" data-index="threshold" cx="${x}" cy="${yMid}" r="7" fill="${color}" />`;
          } else {
            const editable = selCurve.points.filter(
              (p) => p.virtual > 0 && p.virtual < 100
            );
            points = editable
              .map((p, i) => {
                const sel = this.state.selectedPointVirtual === p.virtual ? "1" : "0";
                return `<circle class="al-point" data-index="${i}" data-virtual="${p.virtual}" data-selected="${sel}" cx="${toSvgX(p.virtual)}" cy="${toSvgY(p.real)}" r="${sel === "1" ? 6.5 : 5}" fill="${color}" />`;
              })
              .join("");
            points += selCurve.points
              .filter((p) => p.virtual === 100)
              .map(
                (p) =>
                  `<circle class="al-point" data-index="end100" cx="${toSvgX(100)}" cy="${toSvgY(p.real)}" r="5" fill="${color}" />`
              )
              .join("");
          }
        }
      }

      // Hover coordinate pill
      let hover = "";
      if (this.state.hoverInfo) {
        const { x, y, label } = this.state.hoverInfo;
        const w = Math.max(58, label.length * 6.2 + 12);
        const hx = clamp(x - w / 2, PAD.l + 2, VB.w - PAD.r - w - 2);
        const hy = y < PAD.t + 26 ? y + 12 : y - 26;
        hover = `
          <g pointer-events="none">
            <rect class="al-hover-pill" x="${hx.toFixed(1)}" y="${hy.toFixed(1)}" width="${w.toFixed(1)}" height="18" rx="4" />
            <text class="al-hover-text" x="${(hx + w / 2).toFixed(1)}" y="${(hy + 12.2).toFixed(1)}" text-anchor="middle">${escapeHtml(label)}</text>
          </g>`;
      }

      svg.innerHTML = `<defs>${defs.join("")}</defs>${grid.join("")}${curvesHtml.join("")}${playhead}${points}${readouts}${notice}${hover}`;

      svg.querySelectorAll(".al-curve, .al-binary-line").forEach((el) => {
        el.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          this.state.selectedSeries = el.dataset.series;
          this.state.selectedPointVirtual = null;
          if (el.dataset.binary && !isTemp) {
            this.drag = { kind: "threshold", moved: false };
            e.preventDefault();
          } else if (isTemp) {
            this.maybeAddTempPoint(e);
          } else {
            this.maybeAddPoint(e);
          }
          this.render();
        });
      });
    }

    svgPoint(evt) {
      const svg = this.els.svg;
      const pt = svg.createSVGPoint();
      pt.x = evt.clientX;
      pt.y = evt.clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return { x: 0, y: 0 };
      return pt.matrixTransform(ctm.inverse());
    }

    scrubPctFromEvent(evt) {
      const rect = this.els.scrub.getBoundingClientRect();
      if (!rect.width) return this.state.roomPct;
      return clamp(((evt.clientX - rect.left) / rect.width) * 100, 0, 100);
    }

    onScrubDown(evt) {
      this.hideMenu();
      this.drag = { kind: "scrub" };
      this.els.scrub.setPointerCapture?.(evt.pointerId);
      this.setRoomPct(this.scrubPctFromEvent(evt), { live: true });
      evt.preventDefault();
    }

    onPlotHover(evt) {
      if (this.drag) return;
      const { x, y } = this.svgPoint(evt);
      if (x < PAD.l || x > VB.w - PAD.r || y < PAD.t || y > VB.h - PAD.b) {
        if (this.state.hoverInfo) {
          this.state.hoverInfo = null;
          this.renderPlot();
        }
        return;
      }
      const v = Math.round(fromSvgX(x));
      if (this.state.mode === "temp") {
        const { minK, maxK } = this.plotKelvinBounds();
        const k = fromSvgTempY(y, minK, maxK);
        this.state.hoverInfo = { x, y, label: `${v}% → ${k} K` };
      } else {
        const r = Math.round(fromSvgY(y));
        this.state.hoverInfo = { x, y, label: `${v}% → ${r}%` };
      }
      this.renderPlot();
    }

    onPlotDown(evt) {
      this.hideMenu();
      const target = evt.target;
      if (target.classList.contains("al-point")) {
        const idx = target.dataset.index;
        const isTempPt = target.dataset.mode === "temp";
        if (isTempPt && idx === "promote") {
          const sel = this.selectedSeriesObj();
          if (sel) {
            this.promoteTempCurve(sel.primary);
            this.markDirty();
          }
          this.drag = { kind: "temp-point", index: "1", moved: false };
          this.state.selectedPointVirtual = 50;
          evt.preventDefault();
          this.render();
          return;
        }
        this.drag = {
          kind: target.classList.contains("al-binary-handle")
            ? "threshold"
            : isTempPt
              ? "temp-point"
              : "point",
          index: idx,
          moved: false,
        };
        if (target.dataset.virtual != null) {
          this.state.selectedPointVirtual = Number(target.dataset.virtual);
        } else {
          this.state.selectedPointVirtual = null;
        }
        target.classList.add("dragging");
        evt.preventDefault();
        this.renderPlot();
        return;
      }
      // Click empty plot: move playhead (live) or add point if close to active curve.
      const { x } = this.svgPoint(evt);
      this.drag = { kind: "scrub-plot" };
      this.setRoomPct(fromSvgX(x), { live: true });
      const selected = this.selectedCurve();
      if (this.state.mode === "temp") {
        if (selected && !selected.binary) this.maybeAddTempPoint(evt);
      } else {
        if (selected && !selected.binary) this.maybeAddPoint(evt);
      }
      evt.preventDefault();
    }

    maybeAddPoint(evt) {
      const selected = this.selectedCurve();
      if (!selected || selected.binary) return;
      const { x, y } = this.svgPoint(evt);
      const virtual = Math.round(fromSvgX(x));
      const real = Math.round(fromSvgY(y));
      if (virtual <= 0 || virtual >= 100) return;
      const points = selected.points.filter((p) => p.virtual !== 0);
      const near = points.find((p) => Math.abs(p.virtual - virtual) <= 2);
      if (near) {
        this.state.selectedPointVirtual = near.virtual;
        return;
      }
      const onCurve = sampleCurve(selected, virtual);
      if (Math.abs(toSvgY(onCurve) - y) > 14 && Math.abs(onCurve - real) > 8) {
        return;
      }
      points.push({ virtual, real });
      selected.points = preparePoints(points);
      this.state.selectedPointVirtual = virtual;
      this.markDirty();
    }

    maybeAddTempPoint(evt) {
      const sel = this.selectedSeriesObj();
      if (!sel || this.isBinaryLight(sel.primary)) return;
      const { minK, maxK } = this.plotKelvinBounds();
      const { x, y } = this.svgPoint(evt);
      const virtual = Math.round(fromSvgX(x));
      const kelvin = fromSvgTempY(y, minK, maxK);
      if (virtual <= 0 || virtual >= 100) return;
      const tc = this.state.colorTempCurves[sel.primary];
      const onCurve = sampleTempCurve(tc, virtual, minK, maxK, this.sunFallbackKelvin(sel.primary));
      if (Math.abs(toSvgTempY(onCurve, minK, maxK) - y) > 18) return;
      const promoted = this.promoteTempCurve(sel.primary);
      const pts = prepareTempPoints(promoted.points, minK, maxK);
      const near = pts.find((p) => Math.abs(p.virtual - virtual) <= 2);
      if (near) {
        this.state.selectedPointVirtual = near.virtual;
        return;
      }
      pts.push({ virtual, kelvin });
      promoted.points = prepareTempPoints(pts, minK, maxK);
      this.state.selectedPointVirtual = virtual;
      this.markDirty();
    }

    onPointerMove(evt) {
      if (!this.drag) return;
      if (this.drag.kind === "scrub" || this.drag.kind === "scrub-plot") {
        const pct =
          this.drag.kind === "scrub"
            ? this.scrubPctFromEvent(evt)
            : fromSvgX(this.svgPoint(evt).x);
        this.setRoomPct(pct, { live: true });
        return;
      }

      const sel = this.selectedSeriesObj();
      if (!sel) return;
      const { x, y } = this.svgPoint(evt);

      if (this.drag.kind === "temp-point") {
        const { minK, maxK } = this.plotKelvinBounds();
        const tc = this.promoteTempCurve(sel.primary);
        const pts = prepareTempPoints(tc.points, minK, maxK);
        const idx = Number(this.drag.index);
        const pt = pts[idx];
        if (!pt) return;
        const kelvin = fromSvgTempY(y, minK, maxK);
        let virtual = pt.virtual;
        if (idx === 0) {
          virtual = 0;
        } else if (idx === pts.length - 1) {
          virtual = 100;
        } else {
          virtual = clamp(Math.round(fromSvgX(x)), 1, 99);
          while (pts.some((p, i) => i !== idx && p.virtual === virtual)) {
            virtual = clamp(virtual + 1, 1, 99);
          }
        }
        pt.virtual = virtual;
        pt.kelvin = kelvin;
        tc.points = prepareTempPoints(pts, minK, maxK);
        this.state.selectedPointVirtual = virtual;
        this.state.hoverInfo = {
          x: toSvgX(virtual),
          y: toSvgTempY(kelvin, minK, maxK),
          label: `${virtual}% → ${kelvin} K`,
        };
        this.drag.moved = true;
        this.markDirty();
        this.render();
        return;
      }

      const curve = this.selectedCurve();
      if (!curve) return;
      if (this.drag.kind === "threshold" || curve.binary) {
        curve.threshold = clamp(Math.round(fromSvgX(x)), 1, 100);
        curve.points = [{ virtual: curve.threshold, real: 100 }];
        this.state.hoverInfo = {
          x: toSvgX(curve.threshold),
          y: PAD.t + (VB.h - PAD.t - PAD.b) / 2,
          label: `Threshold ${curve.threshold}%`,
        };
        this.drag.moved = true;
        this.markDirty();
        this.render();
        return;
      }

      let virtual = Math.round(fromSvgX(x));
      const real = Math.round(fromSvgY(y));
      const points = [...curve.points];
      if (this.drag.index === "end100") {
        const end = points.find((p) => p.virtual === 100);
        if (end) end.real = real;
        else points.push({ virtual: 100, real });
        this.state.selectedPointVirtual = null;
        virtual = 100;
      } else {
        const editable = points.filter((p) => p.virtual > 0 && p.virtual < 100);
        const point = editable[Number(this.drag.index)];
        if (!point) return;
        virtual = clamp(virtual, 1, 99);
        while (
          editable.some(
            (p, i) => i !== Number(this.drag.index) && p.virtual === virtual
          )
        ) {
          virtual = clamp(virtual + 1, 1, 99);
        }
        point.virtual = virtual;
        point.real = real;
        this.state.selectedPointVirtual = virtual;
      }
      curve.points = preparePoints(points);
      this.state.hoverInfo = {
        x: toSvgX(virtual),
        y: toSvgY(real),
        label: `${virtual}% → ${real}%`,
      };
      this.drag.moved = true;
      this.markDirty();
      this.render();
    }

    onPointerUp() {
      if (this.drag?.kind === "scrub" || this.drag?.kind === "scrub-plot") {
        if (this._liveTimer) {
          clearTimeout(this._liveTimer);
          this._liveTimer = null;
        }
        if (this._livePending != null) {
          const pct = this._livePending;
          this._livePending = null;
          this.applyRoomBrightness(pct, { silent: true });
        }
      }
      const hadHover = Boolean(this.state.hoverInfo);
      this.drag = null;
      this.els.svg
        .querySelectorAll(".al-point.dragging")
        .forEach((n) => n.classList.remove("dragging"));
      if (hadHover) {
        this.state.hoverInfo = null;
        this.renderPlot();
      }
    }

    onKeyDown(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (this.state.dirty) this.save();
        return;
      }
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        this.deleteSelectedPoint();
      }
      const curve = this.selectedCurve();
      if (
        this.state.mode === "brightness" &&
        curve?.binary &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight")
      ) {
        e.preventDefault();
        const delta = e.key === "ArrowLeft" ? -1 : 1;
        curve.threshold = clamp(curve.threshold + delta, 1, 100);
        curve.points = [{ virtual: curve.threshold, real: 100 }];
        this.markDirty();
        this.render();
      }
    }

    onContextMenu(evt) {
      const target = evt.target;
      if (!target.classList?.contains("al-point") || target.dataset.virtual == null) {
        return;
      }
      const v = Number(target.dataset.virtual);
      if (v <= 0 || v >= 100) return;
      evt.preventDefault();
      this.state.selectedPointVirtual = v;
      this.renderPlot();
      this.showMenu(evt.clientX, evt.clientY, [
        {
          label: `Delete point (${v}%)`,
          danger: true,
          action: () => this.deleteSelectedPoint(),
        },
      ]);
    }

    showMenu(x, y, items) {
      this.hideMenu();
      const menu = document.createElement("div");
      menu.className = "al-menu";
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
      items.forEach((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = item.label;
        if (item.danger) btn.classList.add("danger");
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.hideMenu();
          item.action();
        });
        menu.appendChild(btn);
      });
      this.els.menuHost.appendChild(menu);
    }

    hideMenu() {
      this.els.menuHost.innerHTML = "";
    }

    deleteSelectedPoint() {
      const sel = this.selectedSeriesObj();
      if (!sel) return;
      const v = this.state.selectedPointVirtual;
      if (v == null || v <= 0 || v >= 100) {
        this.setStatus("Select an interior point to delete.", "");
        return;
      }
      if (this.state.mode === "temp") {
        if (this.isBinaryLight(sel.primary)) return;
        const tc = this.state.colorTempCurves[sel.primary];
        if (!tc?.custom) return;
        const { minK, maxK } = this.plotKelvinBounds();
        const before = prepareTempPoints(tc.points, minK, maxK);
        if (!before.some((p) => p.virtual === v)) return;
        tc.points = prepareTempPoints(
          before.filter((p) => p.virtual !== v),
          minK,
          maxK
        );
        this.state.selectedPointVirtual = null;
        this.state.undo = {
          mode: "temp",
          seriesId: this.state.selectedSeries,
          points: before,
          message: `Deleted point at ${v}%`,
        };
        this.markDirty();
        this.render();
        this.showUndoToast(this.state.undo.message);
        return;
      }

      const curve = this.selectedCurve();
      if (!curve || curve.binary) return;
      const before = preparePoints(curve.points);
      if (!before.some((p) => p.virtual === v)) return;
      curve.points = preparePoints(before.filter((p) => p.virtual !== v));
      this.state.selectedPointVirtual = null;
      this.state.undo = {
        mode: "brightness",
        seriesId: this.state.selectedSeries,
        points: before,
        message: `Deleted point at ${v}%`,
      };
      this.markDirty();
      this.render();
      this.showUndoToast(this.state.undo.message);
    }

    showUndoToast(message) {
      if (this._toastTimer) clearTimeout(this._toastTimer);
      this.els.toastHost.innerHTML = `
        <div class="al-toast" role="status">
          <span>${escapeHtml(message)}</span>
          <button type="button" data-el="undo">Undo</button>
        </div>`;
      this.els.toastHost.querySelector("[data-el='undo']").addEventListener("click", () => {
        this.undoDelete();
      });
      this._toastTimer = setTimeout(() => {
        this.els.toastHost.innerHTML = "";
        this.state.undo = null;
      }, 6000);
    }

    undoDelete() {
      if (!this.state.undo) return;
      const { mode, seriesId, points } = this.state.undo;
      this.state.selectedSeries = seriesId;
      if (mode === "temp") {
        const sel = this.selectedSeriesObj();
        if (sel && !this.isBinaryLight(sel.primary)) {
          const { minK, maxK } = this.plotKelvinBounds();
          this.state.colorTempCurves[sel.primary] = {
            custom: true,
            min_kelvin: minK,
            max_kelvin: maxK,
            points: prepareTempPoints(points, minK, maxK),
          };
          this.markDirty();
          this.render();
          this.setStatus("Restored point.", "ok");
        }
      } else {
        const curve = this.selectedCurve();
        if (curve && !curve.binary) {
          curve.points = preparePoints(points);
          this.markDirty();
          this.render();
          this.setStatus("Restored point.", "ok");
        }
      }
      this.state.undo = null;
      this.els.toastHost.innerHTML = "";
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function escapeAttr(s) {
    return escapeHtml(s).replaceAll("'", "&#39;");
  }

  function boot() {
    const mount = document.querySelector("#al-curve-editor");
    if (mount) new CurveEditor(mount);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
