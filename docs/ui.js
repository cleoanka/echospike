// Live view: draws EchoSim, lets people edit its world, and shows what the brain does.
(() => {
  "use strict";
  const { EchoSim, EchoTrainer, ECHO_DATA } = window;
  const cfg = EchoSim.cfg;
  const DT_PING = cfg.T * cfg.dt;
  const N_MOTOR = 4, N_HIDDEN = cfg.n_hidden;
  const TAU = 2 * Math.PI;

  const FOOD = "#38c6ff", DANGER = "#ff7a33", HIDDEN = "#b79cff", MOTOR = "#ffd45c";
  const WELL = "#090c12", MUTED = "#9aa7b6";
  const FONT = '"Avenir Next", "Segoe UI", system-ui, sans-serif';

  // Durations in pings
  const GLOW = 20, TRAIL = 62, RING_EVERY = 8, RING_LIFE = 16, RASTER = 30, AVERAGE = 12;
  // Durations in seconds of wall time
  const BURST = 0.6, GROW = 0.3, FLASH = 0.35, RESTART_AFTER = 6, RESTART_WHILE_TRAINING = 3;
  const MAX_ITEMS = 24, BEAM_STEPS = 240;

  const BRAINS = {
    gen1: ["Generation 1", "Best of the first, random generation."],
    final: ["Generation 70", "Best after 70 generations of paying."],
    notax: ["Evolved with free spikes", "Here it pays the price set below."],
    yours: ["Your brain", "Each new life brings its latest version."],
  };
  const EARS = {
    intact: "Near echoes arrive early, far ones late.",
    scrambled: "The same echoes arrive at random moments.",
    deaf: "No echo reaches the brain.",
  };
  const TOOLS = {
    food: { r: cfg.food_r, list: "food", colour: FOOD, hint: "Click the arena to place food. Drag anything to move it." },
    obstacle: { r: 0.7, list: "obstacles", colour: "#8494a8", hint: "Click to place something solid. Drag anything to move it." },
    hazard: { r: 0.5, list: "hazards", colour: DANGER, hint: "Click to place a hazard. It burns energy on contact." },
    erase: { r: 0.3, colour: MUTED, hint: "Click food, an obstacle or a hazard to remove it." },
  };
  const LISTS = ["obstacles", "hazards", "food"];

  const $ = id => document.getElementById(id);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const lerp = (a, b, u) => a + (b - a) * u;
  const count = n => n.toLocaleString("en-US");
  const sum = values => values.reduce((a, b) => a + b, 0);

  const state = {
    brain: "final", compare: false, sense: "intact", price: cfg.spike_cost,
    tool: "food", speed: 1, paused: false, tab: "watch",
  };
  const PRICE_MAX = Number($("price").max);
  let lanes = [];
  let world;            // the arena as edited; every restart begins from it
  let countdown = 0;    // seconds until the automatic restart

  /* ---------------------------------------------------------------- world */

  function loadWorld(arena) {
    const items = (rows, r) => rows.map(([x, y, own]) => ({ x, y, r: own ?? r }));
    world = {
      obstacles: items(arena.obstacles),
      hazards: items(arena.hazards),
      food: items(arena.spots.slice(0, cfg.n_food), cfg.food_r),
      spots: arena.spots,
      start: arena.start,
    };
  }

  // Each simulated item remembers the world item it came from, so edits reach every lane.
  function fillSim(sim) {
    sim.reset({ obstacles: [], hazards: [], spots: world.spots, start: world.start });
    for (const list of LISTS) {
      sim[list].length = 0;
      sim[list].push(...world[list].map(ref => ({ x: ref.x, y: ref.y, r: ref.r, ref })));
    }
  }

  function addItem(tool, x, y) {
    const { list, r } = TOOLS[tool];
    if (world[list].length >= MAX_ITEMS) return;
    const ref = { ...inside(x, y, r), r };
    world[list].push(ref);
    for (const lane of lanes) {
      lane.sim[list].push({ ...ref, ref });
      lane.dirty = true;
    }
  }

  function removeItem(ref) {
    for (const list of LISTS) {
      world[list] = world[list].filter(item => item !== ref);
      for (const lane of lanes) {
        const i = lane.sim[list].findIndex(item => item.ref === ref);
        if (i < 0) continue;
        lane.forget(lane.sim[list][i]);
        lane.sim[list].splice(i, 1);
        lane.dirty = true;
      }
    }
  }

  const inside = (x, y, r) => ({ x: clamp(x, r, cfg.W - r), y: clamp(y, r, cfg.H - r) });

  /* ---------------------------------------------------------------- drawing helpers */

  function makeCanvas(w, h) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w));
    canvas.height = Math.max(1, Math.round(h));
    return canvas;
  }

  // Match the backing store to device pixels. Returns true if the size changed.
  function fitCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width === w && canvas.height === h) return false;
    canvas.width = w;
    canvas.height = h;
    return true;
  }

  function softDot(rgb) {
    const canvas = makeCanvas(128, 128), g = canvas.getContext("2d");
    const fade = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, alpha] of [[0, 1], [0.25, 0.72], [0.5, 0.3], [0.75, 0.07], [1, 0]]) {
      fade.addColorStop(at, `rgb(${rgb} / ${alpha})`);
    }
    g.fillStyle = fade;
    g.fillRect(0, 0, 128, 128);
    return canvas;
  }
  const DOT = { white: softDot("255 255 255"), food: softDot("56 198 255"), danger: softDot("255 122 51") };

  // Fine specks, only ever seen inside the light cone
  function makeDust(w, h) {
    const canvas = makeCanvas(w, h), g = canvas.getContext("2d");
    const size = canvas.width / 462;
    for (let i = 0; i < 1500; i++) {
      g.fillStyle = `rgb(205 228 255 / ${0.25 + 0.75 * Math.random() ** 2})`;
      const s = size * (0.8 + 0.8 * Math.random() ** 3);
      g.fillRect(Math.random() * canvas.width, Math.random() * canvas.height, s, s);
    }
    return canvas;
  }

  function glowAt(g, dot, x, y, radius, alpha) {
    if (alpha <= 0) return;
    g.globalAlpha = Math.min(alpha, 1);
    g.drawImage(dot, x - radius, y - radius, 2 * radius, 2 * radius);
    g.globalAlpha = 1;
  }

  function disc(g, x, y, r, fill, stroke, width) {
    g.beginPath();
    g.arc(x, y, Math.max(r, 0), 0, TAU);
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke(); }
  }

  function line(g, x0, y0, x1, y1) {
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  }

  function cross(g, x, y, r) {
    line(g, x - r, y - r, x + r, y + r);
    line(g, x - r, y + r, x + r, y - r);
  }

  // Family colours use only greens and violet to pink: orange means danger, blue food, yellow motor spikes.
  function familyColour(hue) {
    const degrees = hue * 160;
    return `hsl(${Math.round(degrees < 80 ? 85 + degrees : 175 + degrees)} 62% 66%)`;
  }

  // Glow and trail colours of one creature; without a family it is violet.
  const tints = new Map();
  function tintOf(hue) {
    if (tints.has(hue)) return tints.get(hue);
    let deep = [90, 61, 240], glow = [140, 110, 255];
    if (hue !== null) {
      const g = makeCanvas(1, 1).getContext("2d");
      g.fillStyle = familyColour(hue);
      g.fillRect(0, 0, 1, 1);
      glow = [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      deep = glow.map(v => v * 0.75);
    }
    const well = [9, 12, 18], pale = [244, 241, 255];
    const tint = {
      dot: softDot(glow.join(" ")),
      rgb: glow.join(" "),
      // from the oldest part of the trail (nearly the background) to the newest (nearly white)
      ink: Array.from({ length: 16 }, (_, i) => {
        const f = i / 15;
        return `rgb(${well.map((v, k) => Math.round(lerp(v, lerp(deep[k], pale[k], f ** 1.6), 0.12 + 0.8 * f))).join(" ")})`;
      }),
    };
    tints.set(hue, tint);
    return tint;
  }

  /* ---------------------------------------------------------------- one creature */

  class Lane {
    constructor(brain) {
      this.root = $("lane").content.firstElementChild.cloneNode(true);
      this.canvas = this.root.querySelector(".arena canvas");
      this.rasterCanvas = this.root.querySelector(".raster canvas");
      this.tint = tintOf(null);
      this.g = this.canvas.getContext("2d");
      this.rg = this.rasterCanvas.getContext("2d");
      this.ended = this.root.querySelector(".ended");
      this.out = {};
      for (const el of this.root.querySelectorAll("[data-out]")) this.out[el.dataset.out] = el;
      this.monitor = this.root.querySelector(".monitor");
      this.bars = {};
      for (const el of this.root.querySelectorAll("[data-bar]")) this.bars[el.dataset.bar] = el.style;
      this.energyBox = this.root.querySelector(".energy");
      this.root.querySelector(".ended button").addEventListener("click", restart);
      this.canvas.setAttribute("aria-label",
        "Arena. Arrow keys move a marker, Enter uses the chosen tool at the marker.");
      this.pointer = null;
      this.drag = null;
      this.brain = brain;
      this.sim = new EchoSim("gen1", undefined, { sense: state.sense, spikeCost: state.price });
      listenToPointer(this);
      this.restart();
    }

    // Your own brain is still changing, so every life picks it up again.
    loadBrain() {
      this.name = BRAINS[this.brain][0];
      this.tint = tintOf(null);
      if (this.brain === "yours") {
        const { generation, brain } = shownBrain();
        this.sim.setBrain(brain);
        this.generation = generation;
        this.tint = tintOf(brain.family?.hue ?? null);
        this.name = `${train.look === "best" ? "Your best brain" : this.name}, generation ${count(generation)}`;
      } else this.sim.setBrain(this.brain);
      const named = state.compare || this.brain === "yours";
      this.root.querySelector(".lane-name").textContent = named ? this.name : "";
      if (state.compare) this.monitor.dataset.name = this.name;
      else delete this.monitor.dataset.name;
    }

    restart() {
      this.loadBrain();
      fillSim(this.sim);
      this.drag = null;
      this.dirty = true;
      this.over = false;
      this.ended.hidden = true;
      this.clock = 0;          // pings shown so far
      this.trail = [];
      this.echoes = [];
      this.rings = [];
      this.bursts = [];
      this.recent = [];
      this.meta = new WeakMap();
      this.hitAt = -1;
      this.clearRaster();
      this.current = this.compute();
      this.next = this.compute();
      this.show(this.current);
    }

    // Run one ping. The picture lags one ping behind, so it can blend between two exact states.
    compute() {
      const { sim } = this, a = sim.agent;
      const pose = { x: a.x, y: a.y, heading: a.heading };
      if (!a.alive) return { ...this.next, pose, moves: [], last: true };
      const before = sim.food.map(item => ({ item, x: item.x, y: item.y, r: item.r }));
      const result = sim.step();
      return {
        pose, rays: result.rays, deaf: sim.sense === "deaf",
        moves: before.filter(b => b.item.x !== b.x || b.item.y !== b.y || !sim.food.includes(b.item)),
        hit: result.hit, rate: result.rate, cost: result.cost,
        hidSpk: result.hidSpk, motSpk: result.motSpk,
        energy: a.energy, eaten: a.eaten, time: a.time,
      };
    }

    advance(now) {
      const done = this.current;
      const at = this.next.pose;
      for (const { item, x, y } of done.moves) {
        this.bursts.push({ x, y, at: now });
        this.metaOf(item).born = now;
      }
      if (done.hit) this.hitAt = now;
      this.clock++;
      this.current = this.next;
      this.trail.push({ x: at.x, y: at.y });
      if (this.trail.length > TRAIL) this.trail.shift();
      if (this.current.last) { this.over = true; return; }
      this.next = this.compute();
      this.show(this.current);
    }

    // Everything that happens at the moment a ping starts on screen
    show(frame) {
      if (!this.trail.length) this.trail.push({ x: frame.pose.x, y: frame.pose.y });
      this.recent.push(frame);
      if (this.recent.length > AVERAGE) this.recent.shift();
      if (this.clock % RING_EVERY === 0) this.rings.push({ x: frame.pose.x, y: frame.pose.y, at: this.clock });
      this.rings = this.rings.filter(ring => this.clock - ring.at < RING_LIFE);
      this.echoes = this.echoes.filter(echo => this.clock - echo.at < GLOW);
      if (!frame.deaf) {
        for (const ray of frame.rays) {
          if (ray.kind < 0) continue;
          const end = rayEnd(frame, ray);
          if (ray.kind === 0) this.echoes.push({ ...end, at: this.clock });
          else for (const item of this.sim.food) {
            if (Math.hypot(item.x - end.x, item.y - end.y) < item.r + 0.1) this.metaOf(item).heard = this.clock;
          }
        }
      }
      this.drawTile(frame, this.clock);
      this.readouts();
    }

    metaOf(item) {
      if (!this.meta.has(item)) this.meta.set(item, { heard: -GLOW, born: -1 });
      return this.meta.get(item);
    }

    // An item the user touches no longer waits for its "eaten" animation.
    forget(item) {
      for (const frame of [this.current, this.next]) frame.moves = frame.moves.filter(m => m.item !== item);
    }

    readouts() {
      const { energy, eaten, time } = this.current;
      const seconds = this.recent.length * DT_PING;
      const perSecond = key => sum(this.recent.map(f => f.cost[key])) / seconds;
      const cost = { base: perSecond("base"), spikes: perSecond("spikes"), damage: perSecond("damage") };
      const set = (key, text) => { if (this.out[key].textContent !== text) this.out[key].textContent = text; };
      const unit = (key, value, name) => {
        if (this.out[key].dataset.value === value) return;
        this.out[key].dataset.value = value;
        this.out[key].innerHTML = `${value} <small>${name}</small>`;
      };
      set("energy", String(Math.max(0, Math.ceil(energy))));
      this.bars.energy.width = `${clamp(energy / cfg.energy_max, 0, 1) * 100}%`;
      this.energyBox.classList.toggle("low", energy < 20);
      set("eaten", String(eaten));
      unit("time", time.toFixed(1), "s");
      unit("rate", (sum(this.recent.map(f => f.rate)) / this.recent.length).toFixed(0), "Hz");
      const total = cost.base + cost.spikes + cost.damage;
      set("total", total.toFixed(1));
      const scale = 100 / Math.max(total, 20);
      for (const key of ["base", "spikes", "damage"]) {
        set(key, cost[key].toFixed(1));
        this.bars[key].width = `${cost[key] * scale}%`;
      }
    }

    /* ---------- arena ---------- */

    resize() {
      if (fitCanvas(this.canvas)) this.dirty = true;
      if (fitCanvas(this.rasterCanvas)) this.clearRaster();
    }

    // Static layers: the arena in the dark, and the same arena fully lit
    bake() {
      const { width: w, height: h } = this.canvas;
      this.px = w / cfg.W;                       // device pixels per metre
      this.unit = Math.max(this.px / 66, 0.72 * Math.min(window.devicePixelRatio || 1, 2)); // stroke scale
      if (this.dark?.width !== w || this.dark?.height !== h) {
        this.dark = makeCanvas(w, h);
        this.lit = makeCanvas(w, h);
        this.heard = makeCanvas(w, h);
        this.beam = makeCanvas(w / 2, h / 2);
        this.dust = makeDust(w / 2, h / 2);
      }
      const { sim, px, unit } = this;
      const layer = (canvas, lit) => {
        const g = canvas.getContext("2d");
        g.clearRect(0, 0, w, h);
        if (!lit) {
          const floor = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w * 0.62);
          floor.addColorStop(0, "#0d131c");
          floor.addColorStop(1, "#070a0f");
          g.fillStyle = floor;
          g.fillRect(0, 0, w, h);
        }
        const outline = (x, y, r, hazard) => {
          const colour = lit ? DANGER : hazard ? "#6e3b22" : "#344153";
          if (lit) { g.shadowColor = DANGER; g.shadowBlur = 16 * unit; }
          let body = "rgb(255 122 51 / .16)";
          if (!lit) {                            // a dark centre and a paler rim make it look round
            body = g.createRadialGradient(x, y, r * 0.3, x, y, r);
            body.addColorStop(0, hazard ? "#110d0d" : "#0d131b");
            body.addColorStop(1, hazard ? "#21140f" : "#18212d");
          }
          disc(g, x, y, r, body, colour, (lit ? 3.4 : 2) * unit);
          g.shadowBlur = 0;
          if (lit) disc(g, x, y, r, null, "#ffe0b0", 1.4 * unit);
          if (!hazard) return;
          g.strokeStyle = lit ? "#ffb27f" : "#6e3b22";
          g.lineWidth = 2 * unit;
          cross(g, x, y, r * 0.36);
        };
        for (const o of sim.obstacles) outline(this.sx(o.x), this.sy(o.y), o.r * px, false);
        for (const o of sim.hazards) outline(this.sx(o.x), this.sy(o.y), o.r * px, true);
        if (lit) { g.shadowColor = DANGER; g.shadowBlur = 22 * unit; }
        g.strokeStyle = lit ? DANGER : "#344153";
        g.lineWidth = (lit ? 7 : 2) * unit;
        for (let i = 0; i < (lit ? 2 : 1); i++) g.strokeRect(0, 0, w, h);
        g.shadowBlur = 0;
        if (lit) { g.strokeStyle = "#ffe0b0"; g.lineWidth = 3 * unit; g.strokeRect(0, 0, w, h); }
      };
      layer(this.dark, false);
      layer(this.lit, true);
      this.dirty = false;
    }

    sx(x) { return x * this.px; }
    sy(y) { return (cfg.H - y) * this.px; }

    draw(u, now) {
      this.resize();
      if (!this.canvas.width) return;
      if (this.dirty) this.bake();
      const { g, current, next, px } = this;
      const t = this.clock + u;
      const turn = Math.atan2(Math.sin(next.pose.heading - current.pose.heading), Math.cos(next.pose.heading - current.pose.heading));
      const pose = {
        x: lerp(current.pose.x, next.pose.x, u), y: lerp(current.pose.y, next.pose.y, u),
        heading: current.pose.heading + turn * u,
      };
      const x = this.sx(pose.x), y = this.sy(pose.y);
      const dim = this.over ? 0.25 : 1;

      g.globalCompositeOperation = "source-over";
      g.drawImage(this.dark, 0, 0);
      g.globalCompositeOperation = "lighter";
      if (!current.deaf) this.drawBeam(pose, dim);
      this.drawHeard(t);
      if (!reduced.matches) this.drawRings(t, dim);
      g.globalCompositeOperation = "source-over";
      this.drawTrail(x, y);
      this.drawFood(t, now);
      if (!current.deaf && !this.over) this.drawRays(pose, u);
      this.drawBody(x, y, pose.heading, now);
      if (!reduced.matches) this.drawBursts(now);
      this.drawPointer();
      if (this.drag) {
        const { item } = this.drag;
        disc(g, this.sx(item.x), this.sy(item.y), item.r * px + 5 * this.unit, null, "#e6edf3", 1.5 * this.unit);
      }
      this.drawRaster(t);
    }

    // How far sound travels from a point before a surface stops it, up to the sonar range
    freeDistance({ x, y }, angle) {
      const c = Math.cos(angle), s = Math.sin(angle);
      let dist = cfg.sonar_range;
      if (c) dist = Math.min(dist, (c > 0 ? cfg.W - x : -x) / c);
      if (s) dist = Math.min(dist, (s > 0 ? cfg.H - y : -y) / s);
      for (const list of LISTS) {
        for (const o of this.sim[list]) {
          const dx = o.x - x, dy = o.y - y, along = dx * c + dy * s;
          const half2 = o.r * o.r - (dx * dx + dy * dy - along * along);
          if (along > 0 && half2 > 0) dist = Math.min(dist, along - Math.sqrt(half2));
        }
      }
      return Math.max(dist, 0);
    }

    // Soft light over the area within earshot; drawn small and scaled up, which softens its edge
    drawBeam(pose, dim) {
      const { g, beam } = this;
      const b = beam.getContext("2d");
      const scale = beam.width / cfg.W;
      const x = pose.x * scale, y = (cfg.H - pose.y) * scale;
      b.globalCompositeOperation = "source-over";
      b.clearRect(0, 0, beam.width, beam.height);
      const light = b.createRadialGradient(x, y, 0, x, y, cfg.sonar_range * scale);
      for (const [at, alpha] of [[0, 0.62], [0.12, 0.42], [0.35, 0.24], [0.65, 0.1], [1, 0]]) {
        light.addColorStop(at, `rgb(127 180 230 / ${alpha})`);
      }
      b.fillStyle = light;
      b.beginPath();
      b.moveTo(x, y);
      for (let i = 0; i <= BEAM_STEPS; i++) {
        const angle = pose.heading + cfg.fov * (i / BEAM_STEPS - 0.5);
        const dist = this.freeDistance(pose, angle) * scale;
        b.lineTo(x + dist * Math.cos(angle), y - dist * Math.sin(angle));
      }
      b.closePath();
      b.fill();
      const width = cfg.fov / TAU;                          // feather both sides of the cone
      const sides = b.createConicGradient(-pose.heading - cfg.fov / 2, x, y);
      for (const [at, alpha] of [[0, 0], [0.04, 0.3], [0.14, 1], [0.86, 1], [0.96, 0.3], [1, 0]]) {
        sides.addColorStop(at * width, `rgb(0 0 0 / ${alpha})`);
      }
      b.globalCompositeOperation = "destination-in";
      b.fillStyle = sides;
      b.fillRect(0, 0, beam.width, beam.height);
      b.globalCompositeOperation = "source-atop";           // dust on the floor catches the light
      b.drawImage(this.dust, 0, 0);
      g.globalAlpha = dim;
      g.drawImage(beam, 0, 0, this.canvas.width, this.canvas.height);
      g.globalAlpha = 1;
    }

    // Surfaces near recent echoes show through a soft mask that fades with the age of the echo
    drawHeard(t) {
      const m = this.heard.getContext("2d");
      const { width: w, height: h } = this.heard;
      m.globalCompositeOperation = "source-over";
      m.clearRect(0, 0, w, h);
      for (const echo of this.echoes) {
        const level = 1 - (t - echo.at) / GLOW;
        glowAt(m, DOT.white, this.sx(echo.x), this.sy(echo.y), 0.62 * this.px, level ** 1.4);
      }
      m.globalCompositeOperation = "source-in";
      m.drawImage(this.lit, 0, 0);
      this.g.drawImage(this.heard, 0, 0);
    }

    drawRings(t, dim) {
      for (const ring of this.rings) {
        const age = (t - ring.at) / RING_LIFE;
        if (age >= 1) continue;
        const r = (cfg.agent_r + age * cfg.sonar_range) * this.px;
        disc(this.g, this.sx(ring.x), this.sy(ring.y), r, null,
          `rgb(159 216 232 / ${0.5 * dim * (1 - age) ** 1.3})`, 1.5 * this.unit);
      }
    }

    drawTrail(x, y) {
      const { g, trail, unit } = this;
      const points = trail.map(p => [this.sx(p.x), this.sy(p.y)]);
      points.push([x, y]);
      const middle = i => [(points[i - 1][0] + points[i][0]) / 2, (points[i - 1][1] + points[i][1]) / 2];
      g.lineCap = "round";
      g.lineJoin = "round";
      const recent = points.slice(-TRAIL / 2);              // a faint halo behind the newest part
      const halo = g.createRadialGradient(x, y, 0, x, y, 4 * this.px);
      halo.addColorStop(0, `rgb(${this.tint.rgb} / .07)`);
      halo.addColorStop(1, `rgb(${this.tint.rgb} / 0)`);
      g.strokeStyle = halo;
      for (const width of [24, 19, 15, 11, 8, 6]) {
        g.lineWidth = width * unit;
        g.beginPath();
        for (const point of recent) g.lineTo(...point);
        g.stroke();
      }
      for (let i = 1; i < points.length; i++) {
        const f = 1 - (points.length - 1 - i) / TRAIL;
        g.strokeStyle = this.tint.ink[Math.round(clamp(f, 0, 1) * 15)];
        g.lineWidth = (1 + 3 * f) * unit;
        g.beginPath();
        g.moveTo(...(i === 1 ? points[0] : middle(i - 1)));
        g.quadraticCurveTo(...points[i - 1], ...(i === points.length - 1 ? points[i] : middle(i)));
        g.stroke();
      }
      g.lineCap = "butt";
    }

    drawFood(t, now) {
      const { g, unit, px } = this;
      const waiting = new Map();                 // eaten in the simulation, not yet on screen
      for (const move of [...this.next.moves, ...this.current.moves]) waiting.set(move.item, move);
      const items = [...this.sim.food.filter(item => !waiting.has(item)).map(item => [item, item]), ...waiting];
      for (const [item, at] of items) {
        const { heard, born } = this.metaOf(item);
        const level = clamp(1 - (t - heard) / GLOW, 0, 1);
        const grow = born < 0 || reduced.matches ? 1 : clamp((now - born) / GROW, 0, 1);
        const x = this.sx(at.x), y = this.sy(at.y), r = item.r * px * grow;
        g.globalCompositeOperation = "lighter";
        glowAt(g, DOT.food, x, y, r * 2.6, 0.75 * level);
        g.globalCompositeOperation = "source-over";
        const body = g.createRadialGradient(x, y, 0, x, y, Math.max(r, 1));
        body.addColorStop(0, `rgb(150 228 255 / ${0.12 + 0.85 * level})`);
        body.addColorStop(1, `rgb(38 170 240 / ${0.16 + 0.7 * level})`);
        disc(g, x, y, r, body, `rgb(110 220 255 / ${0.45 + 0.55 * level})`, 2 * unit);
      }
    }

    // A ray that keeps hitting the same kind of thing slides; otherwise the old one fades into the new one.
    drawRays(pose, u) {
      const { current, next } = this;
      const fade = reduced.matches ? 0 : u;
      current.rays.forEach((ray, i) => {
        const to = next.rays[i];
        if (next.last) this.drawRay(pose, ray, rayEnd(current, ray), 1 - fade);
        else if (ray.kind === to.kind && Math.abs(ray.dist - to.dist) < 0.8) {
          const dist = this.freeDistance(pose, pose.heading + ray.angle);
          this.drawRay(pose, ray, rayEnd({ pose }, { angle: ray.angle, dist }), 1);
        } else {
          this.drawRay(pose, ray, rayEnd(current, ray), 1 - fade);
          this.drawRay(pose, to, rayEnd(next, to), fade);
        }
      });
    }

    drawRay(pose, ray, end, alpha) {
      if (ray.kind < 0 || alpha <= 0) return;
      const { g, unit } = this, food = ray.kind === 1;
      const near = 1 - ray.dist / cfg.sonar_range;
      const x = this.sx(end.x), y = this.sy(end.y);
      g.globalAlpha = alpha * ((food ? 0.55 : 0.32) + 0.4 * near);
      g.strokeStyle = food ? FOOD : DANGER;
      g.lineWidth = (food ? 2.2 : 1.4) * unit;
      line(g, this.sx(pose.x), this.sy(pose.y), x, y);
      g.globalAlpha = alpha;
      disc(g, x, y, 3.2 * unit, food ? "#a5e6ff" : "#ffab73");
      g.globalAlpha = 1;
    }

    drawBody(x, y, heading, now) {
      const { g } = this, r = cfg.agent_r * this.px;
      g.globalCompositeOperation = "lighter";
      glowAt(g, this.tint.dot, x, y, r * 4, this.over ? 0.15 : 0.5);
      const flash = this.hitAt < 0 ? 0 : 1 - (now - this.hitAt) / FLASH;
      glowAt(g, DOT.danger, x, y, r * 4.5, flash);
      g.globalCompositeOperation = "source-over";
      g.save();
      g.translate(x, y);
      g.rotate(-heading);
      g.scale(r, r);
      g.beginPath();                             // a dart with swept wings, nose forward
      g.moveTo(1.25, 0);
      g.quadraticCurveTo(0.1, 0.22, -0.85, 0.95);
      g.quadraticCurveTo(-0.5, 0.3, -0.45, 0);
      g.quadraticCurveTo(-0.5, -0.3, -0.85, -0.95);
      g.quadraticCurveTo(0.1, -0.22, 1.25, 0);
      g.fillStyle = this.over ? "#6d7686" : "#fbfaff";
      g.fill();
      g.restore();
      if (flash > 0) disc(g, x, y, r * 1.5, null, `rgb(255 122 51 / ${flash})`, 2 * this.unit);
    }

    drawBursts(now) {
      const { g, unit } = this;
      this.bursts = this.bursts.filter(b => now - b.at < BURST);
      for (const burst of this.bursts) {
        const age = (now - burst.at) / BURST, x = this.sx(burst.x), y = this.sy(burst.y);
        const reach = 1.15 * this.px * (1 - (1 - age) ** 2.5);
        g.globalCompositeOperation = "lighter";
        glowAt(g, DOT.food, x, y, 1.5 * this.px, (1 - age) ** 1.5);
        g.strokeStyle = `rgb(${Math.round(lerp(255, 56, age))} ${Math.round(lerp(255, 198, age))} 255 / ${1 - age * age})`;
        g.lineWidth = (3.4 - 2.2 * age) * unit;
        g.lineCap = "round";
        for (let k = 0; k < 12; k++) {
          const angle = TAU * (k + 0.5) / 12, far = reach * (k % 2 ? 1 : 0.72);
          const near = Math.max(far - 0.26 * this.px * (1 - age), 0);
          line(g, x + near * Math.cos(angle), y + near * Math.sin(angle), x + far * Math.cos(angle), y + far * Math.sin(angle));
        }
        g.lineCap = "butt";
        g.globalCompositeOperation = "source-over";
      }
    }

    // Outline of what a click would place
    drawPointer() {
      if (!this.pointer || this.drag) return;
      const { g, unit } = this, tool = TOOLS[state.tool];
      const over = this.itemAt(this.pointer, 0);
      const at = over || inside(this.pointer.x, this.pointer.y, tool.r);
      if (state.tool === "erase" && !over && !this.pointer.keys) return;
      g.setLineDash([5 * unit, 4 * unit]);
      disc(g, this.sx(at.x), this.sy(at.y), (over ? over.r : tool.r) * this.px + (over ? 5 * unit : 0),
        null, over ? "#e6edf3" : tool.colour, 1.5 * unit);
      g.setLineDash([]);
    }

    itemAt({ x, y }, slack) {
      let best = null, closest = slack;
      for (const list of LISTS) {
        for (const item of this.sim[list]) {
          const gap = Math.hypot(item.x - x, item.y - y) - item.r;
          if (gap <= closest) { closest = gap; best = item; }
        }
      }
      return best;
    }

    /* ---------- raster ---------- */

    clearRaster() {
      this.tiles = null;
    }

    // Each ping is drawn once into a slot of an off-screen strip; scrolling only copies slots.
    drawTile(frame, index) {
      this.history = (index === 0 ? [] : this.history).filter(entry => index - entry.index <= RASTER);
      this.history.push({ index, frame });
      if (this.tiles) this.paintTile(frame, index);
    }

    layoutRaster() {
      const { width: w, height: h } = this.rasterCanvas;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const gutter = Math.round(58 * dpr), gap = Math.round(8 * dpr);
      const motorRow = Math.max(Math.floor(h * 0.055), Math.floor(7 * dpr));
      const hiddenRow = (h - gap - N_MOTOR * motorRow) / N_HIDDEN;
      this.tiles = { w, h, dpr, gutter, gap, motorRow, hiddenRow, slot: (w - gutter) / RASTER };
      this.strip = makeCanvas(Math.ceil(this.tiles.slot) * (RASTER + 2), h);
      for (const { index, frame } of this.history) this.paintTile(frame, index);
    }

    paintTile({ hidSpk, motSpk }, index) {
      const { h, dpr, gap, motorRow, hiddenRow, slot } = this.tiles;
      const s = this.strip.getContext("2d");
      const width = Math.ceil(slot), x0 = (index % (RASTER + 2)) * width, step = width / cfg.T;
      const mark = Math.max(step * 0.8, 1.4 * dpr);
      s.clearRect(x0, 0, width, h);
      const paint = (spikes, n, top, row, colour) => {
        const pad = Math.min(row * 0.14, dpr);
        s.fillStyle = colour;
        for (let i = 0; i < spikes.length; i++) {
          if (spikes[i]) s.fillRect(Math.min(x0 + Math.floor(i / n) * step, x0 + width - mark), top + (i % n) * row + pad, mark, row - 2 * pad);
        }
      };
      paint(motSpk, N_MOTOR, 0, motorRow, MOTOR);
      paint(hidSpk, N_HIDDEN, N_MOTOR * motorRow + gap, hiddenRow, HIDDEN);
    }

    drawRaster(t) {
      if (!this.rasterCanvas.width || !this.rasterCanvas.height) return;
      if (!this.tiles) this.layoutRaster();
      const g = this.rg, { w, h, dpr, gutter, gap, motorRow, slot } = this.tiles;
      const width = Math.ceil(slot);
      const shown = reduced.matches ? Math.floor(t) + 1 : t;
      g.clearRect(0, 0, w, h);
      const hiddenTop = N_MOTOR * motorRow + gap;
      g.fillStyle = "#11161f";
      g.fillRect(gutter, 0, w - gutter, hiddenTop - gap);
      g.fillRect(gutter, hiddenTop, w - gutter, h - hiddenTop);
      g.save();
      g.beginPath();
      g.rect(gutter, 0, w - gutter, h);
      g.clip();
      for (const { index } of this.history) {
        const x = Math.round(w - (shown - index) * slot);
        g.globalAlpha = clamp(1.15 - 0.75 * (shown - index) / RASTER, 0.3, 1);
        g.drawImage(this.strip, (index % (RASTER + 2)) * width, 0, width, h, x, 0, Math.ceil(slot), h);
      }
      g.restore();
      g.globalAlpha = 1;
      g.font = `500 ${Math.min(12 * dpr, motorRow * 0.95)}px ${FONT}`;
      g.textBaseline = "middle";
      g.fillStyle = MOTOR;
      ["forward", "brake", "left", "right"].forEach((name, i) => g.fillText(name, 0, (i + 0.5) * motorRow));
      g.font = `500 ${12 * dpr}px ${FONT}`;
      g.fillStyle = HIDDEN;
      g.fillText("32", 0, hiddenTop + 8 * dpr);
      g.fillText("hidden", 0, hiddenTop + 22 * dpr);
      g.fillText("neurons", 0, hiddenTop + 36 * dpr);
    }
  }

  function rayEnd({ pose }, ray) {
    const angle = pose.heading + ray.angle;
    return { x: pose.x + ray.dist * Math.cos(angle), y: pose.y + ray.dist * Math.sin(angle) };
  }

  /* ---------------------------------------------------------------- pointer and keyboard in the arena */

  function listenToPointer(lane) {
    const { canvas } = lane;
    const place = event => {
      const box = canvas.getBoundingClientRect();
      return { x: (event.clientX - box.left) / box.width * cfg.W, y: (1 - (event.clientY - box.top) / box.height) * cfg.H };
    };
    const slack = event => (event.pointerType === "touch" ? 0.45 : 0.08);

    const grab = (item, at) => {
      // Solid things always match in both lanes; food only while it is still in the same place.
      const linked = [];
      for (const other of lanes) {
        for (const list of LISTS) {
          const twin = other.sim[list].find(o => o.ref === item.ref);
          if (twin && Math.hypot(twin.x - item.x, twin.y - item.y) < 0.01) linked.push([other, twin]);
        }
      }
      lane.drag = { item, linked, dx: item.x - at.x, dy: item.y - at.y };
    };

    const use = (at, reach) => {
      const item = lane.itemAt(at, reach);
      if (state.tool === "erase") { if (item) removeItem(item.ref); return; }
      if (item) return;
      addItem(state.tool, at.x, at.y);
    };

    // Touching an item drags it; touching empty ground still lets the page scroll.
    canvas.addEventListener("touchstart", event => {
      const at = place(event.touches[0]);
      if (state.tool !== "erase" && lane.itemAt(at, 0.45)) event.preventDefault();
    }, { passive: false });

    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const at = place(event);
      const touch = event.pointerType === "touch";
      lane.pointer = touch ? null : at;
      if (state.tool !== "erase") {
        if (!touch) use(at, slack(event));
        const item = lane.itemAt(at, slack(event));
        if (item) { grab(item, at); canvas.setPointerCapture(event.pointerId); return; }
      } else if (!touch) use(at, slack(event));
      lane.tap = touch;
    });

    canvas.addEventListener("pointermove", event => {
      const at = place(event);
      if (event.pointerType !== "touch") lane.pointer = at;
      const { drag } = lane;
      if (!drag) return;
      const to = inside(at.x + drag.dx, at.y + drag.dy, drag.item.r);
      Object.assign(drag.item.ref, to);
      for (const [other, twin] of drag.linked) {
        other.forget(twin);
        Object.assign(twin, to);
        other.dirty = true;
      }
    });

    canvas.addEventListener("pointerup", event => {
      if (lane.tap) use(place(event), slack(event));
      lane.tap = false;
      lane.drag = null;
    });
    canvas.addEventListener("pointercancel", () => { lane.tap = false; lane.drag = null; });
    canvas.addEventListener("pointerleave", () => { if (!lane.drag) lane.pointer = null; });
    canvas.addEventListener("blur", () => { lane.pointer = null; });

    canvas.addEventListener("keydown", event => {
      const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
      if (!move && event.key !== "Enter") return;
      event.preventDefault();
      const from = lane.pointer || { x: cfg.W / 2, y: cfg.H / 2 };
      if (event.key === "Enter") use(from, 0);
      const [dx, dy] = move || [0, 0];
      lane.pointer = { ...inside(from.x + dx * 0.4, from.y + dy * 0.4, 0.3), keys: true };
    });
  }

  /* ---------------------------------------------------------------- controls */

  const controls = document.querySelector("#app .controls");

  // Comparing always puts the chosen brain next to generation 70.
  function shownBrains() {
    if (!state.compare) return [state.brain];
    return [state.brain === "final" ? "gen1" : state.brain, "final"];
  }

  function restart() {
    lanes.forEach(lane => lane.restart());
    countdown = 0;
    $("status").textContent = "";
    refreshLook();
  }

  function buildLanes() {
    $("app").classList.toggle("comparing", state.compare);
    lanes = shownBrains().map(brain => new Lane(brain));
    $("lanes").replaceChildren(...lanes.map(lane => lane.root));
    // One creature: readouts beside the arena, controls below. Two: readouts below, controls beside.
    if (state.compare) $("watch").replaceChildren(controls);
    else {
      $("watch").replaceChildren(lanes[0].monitor);
      $("app").append(controls);
    }
    restart();
  }

  function press(group, isOn) {
    for (const button of $(group).children) button.setAttribute("aria-pressed", isOn(button.dataset.value));
  }

  function choose(group, apply) {
    $(group).addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      apply(button.dataset.value);
      refresh();
    });
  }

  function refresh() {
    press("brains", value => value === shownBrains()[0]);
    press("ears", value => value === state.sense);
    press("tools", value => value === state.tool);
    press("speeds", value => Number(value) === state.speed);
    $("compare").setAttribute("aria-pressed", state.compare);
    $("pause").textContent = state.paused ? "Resume" : "Pause";
    $("brain-hint").textContent = state.compare ? "Same arena, and your edits apply to both." : BRAINS[state.brain][1];
    $("ear-hint").textContent = EARS[state.sense];
    const hint = TOOLS[state.tool].hint;
    $("tool-hint").textContent = matchMedia("(pointer: coarse)").matches ? hint.replace("Click", "Tap") : hint;
    $("price").style.setProperty("--fill", `${state.price / PRICE_MAX * 100}%`);
    $("price-value").textContent = state.price === 0 ? "free" : state.price.toFixed(3);
    $("price-hint").textContent = `The mark shows the default, ${cfg.spike_cost}.`;
    for (const { sim } of lanes) { sim.sense = state.sense; sim.spikeCost = state.price; }
    refreshTraining();
  }

  choose("brains", brain => {
    if (brain === "yours") {
      state.tab = "train";
      if (!shownBrain()) {
        say("train-note", "You have no brain yet. Start training to make one.");
        $("side").scrollIntoView({ block: "nearest" });
        return;
      }
    }
    showBrain(brain);
  });

  function showBrain(brain) {
    state.brain = brain;
    if (brain === "final") state.compare = false;
    buildLanes();
  }
  choose("ears", sense => { state.sense = sense; });
  choose("tools", tool => { state.tool = tool; });
  choose("speeds", speed => { state.speed = Number(speed); });
  $("compare").addEventListener("click", () => { state.compare = !state.compare; buildLanes(); refresh(); });
  const togglePause = () => { state.paused = !state.paused; refresh(); };
  $("pause").addEventListener("click", togglePause);
  $("restart").addEventListener("click", restart);
  $("new-arena").addEventListener("click", () => {
    loadWorld(EchoSim.randomArena(Math.floor(Math.random() * 2 ** 32)));
    restart();
  });
  $("price").value = state.price;
  $("price-mark").style.left = `calc(10px + (100% - 20px) * ${cfg.spike_cost / PRICE_MAX})`;
  $("price").addEventListener("input", event => { state.price = Number(event.target.value); refresh(); });

  // A mouse click should not leave focus on a button, or Space would press it again instead of pausing.
  document.addEventListener("click", event => {
    if (event.detail > 0) event.target.closest?.("button, .modes a")?.blur();
  });
  document.addEventListener("keydown", event => {
    if (event.code !== "Space" || event.repeat || event.target.closest?.("button, a, input[type=text]")) return;
    event.preventDefault();
    modes[mode].togglePause();
  });

  /* ---------------------------------------------------------------- the end of a life */

  function announceEnd(lane) {
    const { time, eaten } = lane.current;
    lane.ended.querySelector(".ended-title").textContent = `Starved after ${time.toFixed(1)} s`;
    lane.ended.hidden = false;
    lane.ate = eaten === 0 ? "It found no food." : `It ate ${eaten} time${eaten === 1 ? "" : "s"}.`;
    $("status").textContent = `${lane.name} starved after ${time.toFixed(1)} seconds. ${lane.ate}`;
    const learning = train.trainer?.running && lanes.some(l => l.brain === "yours");
    if (lanes.every(l => l.over)) countdown = learning ? RESTART_WHILE_TRAINING : RESTART_AFTER;
  }

  function updateEnds(dt) {
    const allOver = lanes.every(lane => lane.over);
    if (allOver && !state.paused) countdown -= dt;
    if (allOver && countdown <= 0) return restart();
    for (const lane of lanes) {
      if (!lane.over) continue;
      const note = allOver ? `${lane.ate} Restarts in ${Math.ceil(countdown)} s.` : `${lane.ate} The other one is still alive.`;
      const noteEl = lane.ended.querySelector(".ended-note"), button = lane.ended.querySelector("button");
      if (noteEl.textContent !== note) noteEl.textContent = note;
      button.textContent = lanes.length > 1 ? "Restart both" : "Restart now";
    }
  }

  /* ---------------------------------------------------------------- training */

  const STORE = "echospike.training";
  const SAVE_EVERY = 20;    // seconds
  const MAX_POINTS = 2000;  // food results kept for the chart
  const FIELDS = {          // weights per brain, to check a file before using it
    w_in: 2 * cfg.n_rays * N_HIDDEN, w_rec: N_HIDDEN * N_HIDDEN, w_out: N_HIDDEN * N_MOTOR,
    bias_h: N_HIDDEN, bias_m: N_MOTOR, th_h: N_HIDDEN, th_m: N_MOTOR,
  };

  const TRAINING = "Training. Your progress is saved in this browser as you go.";

  const train = {
    trainer: null,
    origin: "random",      // chosen for the next start
    startedFrom: null,     // origin of the current run
    newest: null,          // { generation, brain }
    look: "newest",        // or "best", or one milestone to keep showing
    families: null,        // { list, count } of the latest generation
    food: [], rate: [],    // chart points { x, y, spread }
    pace: [],              // milliseconds of recent generations
    showNext: false,       // switch the arena to this brain once it exists
    savedAt: 0, changed: false, redraw: true,
  };

  function shownBrain() {
    if (typeof train.look === "object") return train.look;
    return (train.look === "best" && train.trainer?.best) || train.newest;
  }

  function say(id, text, isError = false) {
    $(id).textContent = text;
    $(id).classList.toggle("error", isError);
  }

  // Test results are kept here, because the trainer's history only holds the generations.
  function plotTest({ generation, food, foodSe }) {
    train.food.push({ x: generation, y: food, spread: foodSe });
    if (train.food.length > MAX_POINTS) train.food = train.food.filter((_, i) => i % 2 === 0 || i > MAX_POINTS / 2);
    train.redraw = true;
  }

  const ratePoint = ({ generation, rateMean }) => ({ x: generation, y: rateMean, spread: 0 });

  function useTrainer(trainer, startedFrom, newest, food = [], families = null) {
    train.trainer?.dispose();
    Object.assign(train, { trainer, startedFrom, newest, look: "newest", families, food, rate: trainer.history.map(ratePoint), pace: [], changed: false, redraw: true });
    trainer.onGeneration = info => {
      if (trainer !== train.trainer) return;
      train.newest = { generation: info.generation, brain: info.champion };
      if (info.families) train.families = { list: info.families, count: info.familyCount };
      train.changed = true;
      train.pace = [...train.pace, info.ms].slice(-10);
      train.rate.push(ratePoint(info));
      train.redraw = true;
      if (train.showNext) {
        train.showNext = false;
        say("train-note", TRAINING);
        showBrain("yours");
        refresh();
      } else refreshTraining();
      if (performance.now() - train.savedAt > SAVE_EVERY * 1000) autosave();
    };
    trainer.onTest = info => {
      if (trainer !== train.trainer) return;
      plotTest(info);
      train.changed = true;
      refreshTraining();
    };
    trainer.onError = message => say("train-note", message, true);
  }

  function newTrainer() {
    const seed = Math.floor(Math.random() * 2 ** 31);
    useTrainer(new EchoTrainer({ from: train.origin, seed, spikeCost: state.price }), train.origin, null);
  }

  function startTraining() {
    if (!train.trainer) newTrainer();
    if (state.brain !== "yours" || !train.newest) train.showNext = true;
    train.savedAt = performance.now();
    say("train-note", train.newest ? TRAINING
      : "Training. Your first brain enters the arena in a moment.");
    train.trainer.start();
  }

  function pauseTraining() {
    train.trainer.pause();
    train.showNext = false;
    say("train-note", "Paused.");
    autosave();
  }

  /* ---------- keeping the work ---------- */

  function plainBrain(brain) {
    const weights = Object.keys(FIELDS).map(key => [key, typeof brain[key] === "string" ? brain[key] : Array.from(brain[key])]);
    return { ...Object.fromEntries(weights), family: brain.family };
  }

  function snapshot() {
    const { trainer, startedFrom, newest, food, families } = train;
    const training = trainer.save();
    const short = value => Number(value.toPrecision(5));   // the charts need no more, and storage is small
    training.history = training.history.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, short(v)])));
    return JSON.stringify({
      app: "echospike", version: 1, startedFrom, families, price: state.price,
      newest: { generation: newest.generation, brain: plainBrain(newest.brain) }, training,
      food: food.map(p => [p.x, short(p.y), short(p.spread)]),
    });
  }

  function autosave() {
    if (!train.newest || !train.changed) return;
    train.savedAt = performance.now();
    try {
      localStorage.setItem(STORE, snapshot());
      train.changed = false;
      say("file-note", "Saved in this browser.");
    } catch {
      say("file-note", "This browser cannot keep it. Use Save to file.", true);
    }
  }

  function isBrain(brain) {
    return Boolean(brain) && Object.entries(FIELDS).every(([key, size]) => {
      const w = brain[key];
      const values = typeof w === "string" ? new Float32Array(Uint8Array.from(atob(w), c => c.charCodeAt(0)).buffer) : w;
      return values?.length === size && Array.from(values).every(Number.isFinite);
    });
  }

  // Throws if the text is not a complete training state; nothing changes in that case.
  function openSnapshot(text) {
    const saved = JSON.parse(text);
    const { newest, training, food, families } = saved;
    const numbers = row => row.every(Number.isFinite);
    const valid = saved.app === "echospike" && [newest, ...training.milestones, ...(training.best ? [training.best] : [])].every(m => m.generation > 0 && isBrain(m.brain))
      && training.history.every(row => numbers([row.generation, row.rateMean])) && food.every(row => row.length === 3 && numbers(row))
      && (!families || families.list.every(f => numbers([f.hue, f.share])));
    if (!valid) throw new Error("not a saved brain");
    const trainer = new EchoTrainer({ from: training });
    const origin = saved.startedFrom in ORIGINS ? saved.startedFrom : "random";
    useTrainer(trainer, origin, newest, food.map(([x, y, spread]) => ({ x, y, spread })), families || null);
    train.origin = origin;
    if (saved.price >= 0 && saved.price <= PRICE_MAX) state.price = saved.price;
    $("price").value = state.price;
    Object.assign(state, { brain: "yours", tab: "train" });
  }

  function restoreTraining() {
    let text = null;
    try { text = localStorage.getItem(STORE); } catch { /* storage is switched off */ }
    if (!text) return;
    try {
      openSnapshot(text);
      say("train-note", `Restored generation ${count(train.newest.generation)} from your last visit. Training is paused.`);
    } catch {
      say("train-note", "Your last training could not be read, so this is a fresh start.", true);
    }
  }

  function saveFile() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([snapshot()], { type: "application/json" }));
    link.download = `echospike-generation-${train.newest.generation}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    say("file-note", `Saved generation ${count(train.newest.generation)} to a file.`);
  }

  async function loadFile(file) {
    try {
      openSnapshot(await file.text());
    } catch {
      say("file-note", `${file.name} is not a saved Sonar brain. Nothing was changed.`, true);
      return;
    }
    say("train-note", `Loaded generation ${count(train.newest.generation)}. Training is paused.`);
    say("file-note", "");
    train.changed = true;
    autosave();
    buildLanes();
    refresh();
  }

  /* ---------- training controls ---------- */

  const ORIGINS = { random: "random brains", final: "Generation 70", notax: "the free-spike brain" };

  // Runs the action at once, or after a second click if it would throw work away.
  function onSecondClick(button, generations, action) {
    const label = button.textContent;
    let timer = 0;
    const disarm = () => {
      clearTimeout(timer);
      timer = 0;
      button.textContent = label;
      button.classList.remove("armed");
    };
    button.addEventListener("click", () => {
      if (!generations() || timer) { disarm(); action(); return; }
      button.textContent = `Discard ${count(generations())} generations?`;
      button.classList.add("armed");
      timer = setTimeout(disarm, 5000);
    });
  }

  $("train-toggle").addEventListener("click", () => {
    if (train.trainer?.running) pauseTraining();
    else startTraining();
    refresh();
  });
  choose("origins", origin => {
    train.origin = origin;
    if (train.trainer && !train.newest && !train.trainer.running) { train.trainer.dispose(); train.trainer = null; }
  });
  const madeSoFar = () => train.newest?.generation || 0;
  onSecondClick($("start-over"), madeSoFar, () => {
    newTrainer();
    try { localStorage.removeItem(STORE); } catch { /* nothing was stored */ }
    say("file-note", "");
    // The old brain is gone; show a ready-made one until the first new generation is done.
    if (state.brain === "yours") showBrain("gen1");
    startTraining();
    refresh();
  });
  $("save-file").addEventListener("click", saveFile);
  onSecondClick($("load-file"), madeSoFar, () => $("file").click());
  $("file").addEventListener("change", event => {
    const [file] = event.target.files;
    event.target.value = "";
    if (file) loadFile(file);
  });
  for (const tab of document.querySelectorAll("#app [role=tab]")) {
    tab.addEventListener("click", () => { state.tab = tab.dataset.value; refresh(); });
    tab.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      state.tab = state.tab === "watch" ? "train" : "watch";
      refresh();
      $(`tab-${state.tab}`).focus();
    });
  }
  $("look").addEventListener("input", event => {
    const step = Number(event.target.value);
    const milestones = train.trainer.milestones;
    lookAt(step < milestones.length ? milestones[step] : "newest");
    refresh();
  });
  choose("looks", lookAt);

  function lookAt(look) {
    if (!train.newest) return;
    train.look = look;
    train.redraw = true;
    if (state.brain !== "yours") showBrain("yours");
    else restart();
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) autosave(); });
  addEventListener("pagehide", autosave);

  function refreshTraining() {
    const { trainer, newest, food, rate, pace } = train;
    const running = Boolean(trainer?.running), generation = newest?.generation || 0;
    for (const name of ["watch", "train"]) {
      const on = state.tab === name;
      $(name).hidden = !on;
      $(`tab-${name}`).setAttribute("aria-selected", on);
      $(`tab-${name}`).tabIndex = on ? 0 : -1;
    }
    $("tab-watch").textContent = state.compare ? "World" : "Watch";
    $("tab-train").firstElementChild.textContent = state.compare ? "Train" : "Train your own";
    $("train-badge").textContent = running ? (state.compare ? count(generation) : `generation ${count(generation)}`) : "";
    $("train-toggle").classList.toggle("solid", !running);
    $("train-toggle").textContent = running ? "Pause training" : generation ? "Continue training" : "Start training";
    $("train-generation").textContent = count(generation);
    const ms = pace.length ? sum(pace) / pace.length : 0;
    $("train-speed").innerHTML = ms ? `${(ms / 1000).toFixed(ms < 950 ? 2 : 1)} <small>s</small>` : "–";
    $("train-price").textContent = state.price === 0 ? "free" : state.price.toFixed(3);
    if (trainer) trainer.spikeCost = state.price;
    press("origins", value => value === train.origin);
    $("start-over").disabled = !generation;
    $("save-file").disabled = !generation;
    $("food-now").textContent = food.length ? food.at(-1).y.toFixed(1) : "";
    $("food-best").textContent = trainer?.best ? `best ${trainer.best.food.toFixed(1)}` : "";
    $("rate-now").textContent = rate.length ? `${rate.at(-1).y.toFixed(0)} Hz` : "";
    if (!trainer && !$("train-note").textContent) say("train-note", "Evolve your own brain in this page, for as long as you like.");
    if (generation && !running && train.origin !== train.startedFrom) {
      say("train-note", `Press Start over to begin again from ${ORIGINS[train.origin]}.`);
    }
    refreshFamilies();
    refreshLook();
  }

  function refreshFamilies() {
    const { families } = train, bar = $("family-bar");
    const list = families?.list || [];
    while (bar.children.length > list.length) bar.lastChild.remove();
    while (bar.children.length < list.length) bar.append(document.createElement("i"));
    list.forEach((family, i) => {
      bar.children[i].style.background = familyColour(family.hue);
      bar.children[i].style.width = `${family.share * 100}%`;
    });
    $("family-count").textContent = families ? (families.count === 1 ? "one has taken over" : `${families.count} left`) : "";
  }

  function refreshLook() {
    const slider = $("look"), milestones = train.trainer?.milestones || [], { look, newest } = train;
    const last = milestones.length;
    slider.disabled = !newest;
    press("looks", value => value === look);
    for (const button of $("looks").children) button.disabled = !newest;
    slider.max = Math.max(last, 1);
    let step = last;
    const shown = shownBrain();
    if (look !== "newest" && newest) {
      step = milestones.findIndex(m => m.generation >= shown.generation);
      if (step < 0) step = last;
    }
    slider.value = newest ? step : 1;
    slider.style.setProperty("--fill", newest && last ? `${step / last * 100}%` : "0%");
    let text = "after generation 1";
    if (newest) {
      const lane = lanes.find(l => l.brain === "yours");
      text = `${state.compare ? "" : "now showing "}generation ${count(lane ? lane.generation : shown.generation)}`;
      if (look !== "newest" && Number.isFinite(shown.food) && (!lane || lane.generation === shown.generation)) text += `, ate ${shown.food.toFixed(1)}`;
    }
    $("look-value").textContent = text;
    slider.setAttribute("aria-valuetext", text);
  }

  /* ---------- charts ---------- */

  function niceStep(range, parts) {
    const rough = range / parts, unit = 10 ** Math.floor(Math.log10(rough));
    return unit * (parts === 1 ? [1, 1.5, 2, 3, 4, 5, 6, 8, 10] : [1, 2, 5, 10]).find(m => m * unit >= rough);
  }

  // Average neighbouring points until each covers at least two pixels, so long runs stay legible.
  function thin(points, perPoint) {
    const bins = new Map();
    for (const p of points) {
      const key = Math.floor(p.x / perPoint);
      if (!bins.has(key)) bins.set(key, []);
      bins.get(key).push(p);
    }
    return [...bins.values()].map(bin => {
      const mean = key => sum(bin.map(p => p[key])) / bin.length;
      return { x: mean("x"), y: mean("y"), spread: mean("spread") };
    });
  }

  function drawChart(canvas, points, { colour, floor, labels, parts, empty, best, last, marker, bands = [] }) {
    const g = canvas.getContext("2d"), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.width / dpr, h = canvas.height / dpr;
    const left = 30, right = w - 6, top = 8, bottom = h - (labels ? 20 : 8);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const lastX = Math.max(10, last);
    const highest = points.reduce((m, p) => Math.max(m, p.y + p.spread), floor);
    const stepY = niceStep(highest, bottom - top < 45 ? 1 : parts), maxY = Math.ceil(highest / stepY) * stepY;
    const X = x => lerp(left, right, x / lastX), Y = y => lerp(bottom, top, y / maxY);

    g.font = `500 12px ${FONT}`;
    bands.forEach(({ name, from, to }, i) => {     // the worlds it trained in, one after the other
      const x0 = X(Math.max(from - 1, 0)), x1 = X(Math.min(to, lastX));
      g.fillStyle = i % 2 ? "#161e2a" : "#111823";
      g.fillRect(x0, top - 6, x1 - x0, bottom - top + 6);
      if (g.measureText(name).width + 10 > x1 - x0) return;
      g.fillStyle = MUTED;
      g.textAlign = "left";
      g.textBaseline = "top";
      g.fillText(name, x0 + 5, top - 3);
    });
    g.lineWidth = 1;
    g.strokeStyle = "#1f2836";
    g.fillStyle = MUTED;
    g.textAlign = "right";
    g.textBaseline = "middle";
    for (let y = 0; y <= maxY + 1e-9; y += stepY) {
      line(g, left, Y(y), right, Y(y));
      g.fillText(String(Math.round(y * 10) / 10), left - 8, Y(y));
    }
    if (labels) {
      const stepX = Math.max(1, niceStep(lastX, w < 340 ? 3 : 5));
      g.textBaseline = "alphabetic";
      for (let x = 0; x <= lastX; x += stepX) {
        const text = count(x), half = g.measureText(text).width / 2;
        if (x === 0) { g.textAlign = "left"; g.fillText("generation 0", left, h - 3); continue; }
        const middle = Math.min(X(x), right - half);
        if (middle - half < left + g.measureText("generation 0").width + 10) continue;
        g.textAlign = "center";
        g.fillText(text, middle, h - 3);
      }
    }
    if (!points.length) {
      g.textAlign = "center";
      g.textBaseline = "middle";
      if (empty) g.fillText(empty, (left + right) / 2, Y(maxY - stepY * 1.5));
      return;
    }
    const shown = thin(points, Math.max(2 * lastX / (right - left), 1e-9));
    const trace = () => shown.forEach(p => g.lineTo(X(p.x), Y(p.y)));
    g.fillStyle = colour;
    g.globalAlpha = 0.16;
    g.beginPath();
    if (points[0].spread) {                      // the standard error of the test
      shown.forEach(p => g.lineTo(X(p.x), Y(p.y + p.spread)));
      [...shown].reverse().forEach(p => g.lineTo(X(p.x), Y(Math.max(p.y - p.spread, 0))));
    }
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = colour;
    g.lineWidth = 2;
    g.lineJoin = "round";
    g.beginPath();
    trace();
    g.stroke();
    if (marker) {
      g.strokeStyle = "#e6edf3";
      g.lineWidth = 1;
      line(g, X(marker), top, X(marker), bottom);
    }
    if (best) disc(g, X(best.x), Y(best.y), 4.5, "#0d1117", "#e6edf3", 1.5);
    const end = shown.at(-1);
    disc(g, X(end.x), Y(end.y), 3.5, colour, "#0d1117", 2);
  }

  function drawCharts() {
    if (state.tab !== "train") return;
    const resized = [fitCanvas($("food-chart")), fitCanvas($("rate-chart"))].some(Boolean);
    if (!resized && !train.redraw) return;
    train.redraw = false;
    const best = train.trainer?.best, last = train.newest?.generation || 0;
    const marker = typeof train.look === "object" ? train.look.generation : 0;
    drawChart($("food-chart"), train.food, { colour: FOOD, floor: 4, parts: 4, last, marker, best: best && { x: best.generation, y: best.food }, empty: "The first point appears after generation 1." });
    drawChart($("rate-chart"), train.rate, { colour: HIDDEN, floor: 20, parts: 2, last, marker, labels: true });
    const { food, rate } = train;
    $("food-chart").setAttribute("aria-label", food.length ? `Food eaten per life over generations, from ${food[0].y.toFixed(1)} to ${food.at(-1).y.toFixed(1)}` : "No data yet");
    $("rate-chart").setAttribute("aria-label", rate.length ? `Population firing rate over generations, from ${rate[0].y.toFixed(0)} to ${rate.at(-1).y.toFixed(0)} hertz` : "No data yet");
  }

  /* ---------------------------------------------------------------- main loop */

  let phase = 0;
  function frame(now, dt) {
    if (!state.paused) phase += dt * state.speed / DT_PING;
    while (phase >= 1) {
      phase -= 1;
      for (const lane of lanes) {
        if (lane.over) continue;
        lane.advance(now);
        if (lane.over) announceEnd(lane);
      }
    }
    updateEnds(dt);
    for (const lane of lanes) lane.draw(lane.over ? 0 : phase, now);
    drawCharts();
  }

  // Only the visible mode runs. Training in the other one waits and goes on when its mode comes back.
  let waiting = false;
  const modes = {
    sonar: {
      frame, togglePause,
      enter() { if (waiting) train.trainer?.start(); waiting = false; },
      leave() {
        waiting = Boolean(train.trainer?.running);
        if (waiting) { train.trainer.pause(); autosave(); }
        return waiting;
      },
    },
  };
  let mode = "sonar";

  function setMode() {
    const asked = location.hash === "#balance" ? "walk" : location.hash.slice(1); // #balance is an old name
    const next = Object.hasOwn(modes, asked) ? asked : "sonar";
    if (next !== mode) {
      const paused = modes[mode].leave();
      for (const link of document.querySelectorAll(".modes a")) {
        link.querySelector("small").textContent = paused && link.dataset.mode === mode ? "training paused" : "";
      }
      mode = next;
      modes[mode].enter();
      scrollTo(0, 0);
    }
    $("app").hidden = mode !== "sonar";
    $("walk-mode").hidden = mode !== "walk";
    $("play-mode").hidden = mode !== "play";
    for (const text of document.querySelectorAll("[data-for]")) text.hidden = text.dataset.for !== mode;
    for (const link of document.querySelectorAll(".modes a")) {
      if (link.dataset.mode === mode) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
  addEventListener("hashchange", setMode);

  let last = 0;
  function tick(ms) {
    const now = ms / 1000, dt = Math.min(now - last, 0.1);
    last = now;
    modes[mode].frame(now, dt);
    requestAnimationFrame(tick);
  }

  // What ui-body.js and ui-play.js share with this file
  window.EchoUI = {
    $, clamp, sum, count, reduced, makeCanvas, fitCanvas, familyColour, drawChart, onSecondClick,
    colours: { hidden: HIDDEN, motor: MOTOR, food: FOOD, font: FONT },
    addMode(name, handlers) { modes[name] = handlers; setMode(); },
  };


  loadWorld(ECHO_DATA.showcase);
  restoreTraining();
  buildLanes();
  refresh();
  setMode();
  requestAnimationFrame(tick);
})();
