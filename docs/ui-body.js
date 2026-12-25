// Walk mode: jointed 3D creatures whose spiking brains evolved to walk.
(() => {
  "use strict";
  const { EchoUI, BodySim, BodyTrainer, BodyView, BODY_DATA } = window;
  if (!BodySim || !BodyTrainer || !BodyView || !BODY_DATA) return;
  const { clamp, sum, count, reduced, makeCanvas, fitCanvas, familyColour, drawChart, onSecondClick, colours } = EchoUI;
  const $ = id => document.getElementById(`b-${id}`);

  const TURN_KEYS = { ArrowLeft: 1, ArrowRight: -1 };
  const RESTART_AFTER = 2;                          // seconds
  const MIN_LIFE = 3;                               // seconds a new brain is shown at least
  const RASTER = 120, AVERAGE = 25;                 // ticks
  const FULL_DRAG = 180;                            // pixels for the strongest kick
  const KICK_SPEED = 1.2;                           // m/s that the strongest kick gives the whole body
  const WALK_FROM = 0.2, RUN_FROM = 2.2;            // m/s
  const SCALE = 12;                                 // power that fills the bar

  // One entry per creature: its brains, its training and its settings. Labels and numbers come from the data.
  const creatures = BodySim.bodies.map(({ key, label, blurb, brainKeys }) => {
    const brains = { ...BODY_DATA.bodies[key].brains }, ready = brainKeys.filter(name => brains[name] && (name === "gen1" || brains[name].generation > 1)); // no "evolved" brain before it evolved
    // Brains trained offline with gradients come in files of their own, such as human-brain.js.
    const trained = window[`${key.toUpperCase()}_BRAIN`];
    if (trained) {
      brains.gradient = trained;
      ready.push("gradient");
    }
    const cfg = new BodySim(brains[ready[0]] ?? null, { body: key }).cfg;
    const best = ["gradient", "final"].find(name => ready.includes(name)) || ready.at(-1);
    const trainable = ready.filter(name => {
      if (name === "gen1") return false;
      try { return Boolean(new BodyTrainer({ body: key, from: brains[name] })); } catch { return false; }  // not every kind can evolve further
    });
    return {
      key, label, blurb, brains, ready, cfg, best,
      first: ready.find(name => name !== best) || best,
      brain: best, price: cfg.spikeCost, records: {}, trainable, train: newTrain(trainable.includes("gradient") ? "gradient" : "random"), restored: false,
    };
  }).filter(({ brains, best }) => brains[best].method === "gradient" || brains[best].generation > 1);  // the rest cannot walk yet
  let creature = creatures.find(c => c.key === "human") || creatures[0];                      // the engine lists the best walker first
  let train = creature.train;

  const NAMES = { gen1: "Untrained", final: "Evolved", notax: "Evolved, free spikes", gradient: "Trained", yours: "Your brain" };
  const nameOf = key => NAMES[key] || creature.brains[key].label;
  const TABS = ["watch", "world", "train", "herd"];
  const SENSES = { normal: "It feels its tilt, joints and feet.", numb: "It feels nothing, only its rhythm." };

  const state = {
    compare: false, pushes: false, senses: "normal", support: true, strength: 0.4, world: {}, autoGetUp: true, camera: "behind",
    speed: 1, paused: false, tab: "watch", command: null, herd: false,
  };

  // Every slider of the world: its key is also the name of the setting in the body, except for the tilt.
  const digits = step => (String(step).split(".")[1] || "").length;
  const plain = ({ step, unit }) => value => `${Number(value.toFixed(digits(step)))}${unit ? ` ${unit}` : ""}`;
  const share = value => `${Math.round(value * 100)}%`;
  const HINTS = {
    terrain: "Bumps under the feet.", friction: "Low is slippery, like ice.", load: "Carried on the back.",
    wind: v => (v === 0 ? "No wind." : `Blows to the ${v > 0 ? "right" : "left"} of the track.`), strength: "Power of the muscles.", sag: "How late it feels its body.",
  };
  const WORLD = [
    { key: "tilt", label: "Floor tilt", min: -10, max: 10, step: 0.5, value: 0, show: v => `${v}°`,
      hint: v => (v === 0 ? "The floor is level." : v > 0 ? "The track goes uphill." : "The track goes downhill.") },
    { key: "gravity", label: "Gravity", min: 1, max: 20, step: 0.01, value: creature.cfg.gravity, show: v => `${v.toFixed(1)} m/s²`,
      hint: () => `Earth has ${creature.cfg.gravity.toFixed(1)}.` },
    ...(BodySim.settings || []).map(s => ({ ...s, show: s.key === "terrain" || s.key === "strength" ? share : plain(s), hint: HINTS[s.key] || "" })),
  ];
  for (const { key, value } of WORLD) state.world[key] = value;
  // Everything a preset does not name is normal.
  const PRESETS = [
    ["normal", "Normal", {}, "Flat ground, Earth gravity."],
    ["ice", "Ice", { friction: 0.2 }, "Hardly any grip."],
    ["moon", "Moon", { gravity: 1.62 }, "A sixth of the weight."],
    ["storm", "Storm", { wind: 0.6 * (WORLD.find(s => s.key === "wind")?.max || 0), friction: 0.7 }, "Side wind on wet ground."],
    ["rough", "Rough ground", { terrain: 0.7 }, "Bumps under every step."],
  ].filter(([, , changes]) => Object.keys(changes).every(key => key in state.world));
  const presetWorld = changes => Object.fromEntries(WORLD.map(({ key, value }) => [key, changes[key] ?? value]));
  const inWorld = changes => Object.entries(presetWorld(changes)).every(([key, value]) => Math.abs(value - state.world[key]) < 1e-6);

  // The settings of the training, which the trainer takes at any time
  const TRAINING_SETTINGS = [
    { key: "pop", label: "Brains", min: 40, max: 400, step: 10, show: String, hint: "in every generation" },
    { key: "mutation", label: "Mutation", min: 0.25, max: 4, step: 0.05, show: v => `${Number(v.toFixed(2))}x`, hint: "how much children change" },
    { key: "pushes", label: "Kicks", min: 0, max: 1, step: 0.05, show: share, hint: "teach it to catch itself" },
    { key: "terrain", label: "Bumps", min: 0, max: 1, step: 0.05, show: share, hint: "rough ground to learn on" },
    { key: "lifeTime", label: "Time limit", min: 8, max: 30, step: 1, show: v => `${v} s`, hint: "for one try" },
  ];
  const GET_UP = "echospike.walk.getup";            // remembers the switch
  try { state.autoGetUp = localStorage.getItem(GET_UP) !== "off"; } catch { /* storage is switched off */ }

  const CAMERA = "echospike.walk.camera";           // remembers the choice
  try { if (localStorage.getItem(CAMERA) === "side") state.camera = "side"; } catch { /* storage is switched off */ }

  const HERD = 6;                                   // bodies on stage, with the shown one
  const LANE_WIDTH = 1.1;                           // metres between two of them
  const drawable = BodyView.features || {};

  let lanes = [];          // the bodies on screen
  const made = [];         // one or two lanes, made once and reused, because each owns a WebGL context
  let countdown = 0;

  function newTrain(origin) {
    return {
      trainer: null,
      origin,                // chosen for the next start
      startedFrom: null,     // origin of the current run
      newest: null,          // { generation, brain }
      tested: 0,             // metres of the latest test
      look: "newest",        // or "best", or one milestone to keep showing
      families: null,        // { list, count } of the latest generation
      top: [], events: [],   // its best brains, and what happened so far
      settings: {},          // training settings chosen before or during the training
      dist: [], rate: [],    // chart points { x, y, spread }
      pace: [],              // milliseconds of recent generations
      showNext: false,       // switch the stage to this brain once it exists
      waiting: false,        // paused only because another creature or mode is on screen
      note: ["", false], fileNote: ["", false],
      savedAt: 0, changed: false, redraw: true,
    };
  }

  /* ---------------------------------------------------------------- one body */

  class Lane {
    constructor() {
      this.root = document.getElementById("body-lane").content.firstElementChild.cloneNode(true);
      const find = selector => this.root.querySelector(selector);
      this.canvas = find(".stage canvas");
      this.rasterCanvas = find(".raster canvas");
      this.rg = this.rasterCanvas.getContext("2d");
      this.monitor = find(".monitor");
      this.ended = find(".ended");
      this.problem = find(".problem");
      this.aim = find(".aim");
      this.doing = find(".doing");
      this.lying = find(".lying");
      this.falls = this.root.querySelectorAll("[data-falls]");
      this.out = {};
      for (const el of this.root.querySelectorAll("[data-out]")) this.out[el.dataset.out] = el;
      this.bars = {};
      for (const el of this.root.querySelectorAll("[data-bar]")) this.bars[el.dataset.bar] = el.style;
      find(".ended button").addEventListener("click", () => restart());
      this.replay = find("[data-replay]");
      this.replay.addEventListener("click", () => { restart(creature.records[this.brain]); refresh(); });
      this.herd = [];
      this.view = new BodyView(this.canvas, { reducedMotion: reduced.matches });
      reduced.addEventListener("change", () => { this.view.reducedMotion = reduced.matches; });
      listenToPointer(this);
    }

    // Your own brain is still changing, so every try picks it up again. A replay takes the brain of the record.
    loadBrain(record) {
      if (this.body !== creature.key) {
        this.body = creature.key;
        this.sim = new BodySim(creature.brains[creature.first] ?? null, { body: creature.key });
      }
      this.name = nameOf(this.brain);
      let weights = creature.brains[this.brain];
      this.accent = null;
      this.generation = 0;
      if (this.brain === "yours") {
        const { generation, brain } = record ? record.life : shownBrain();
        weights = brain;
        this.generation = generation;
        this.promise = train.tested;
        if (brain.family) this.accent = hueOf(brain.family);
        this.name = `${train.look === "best" ? "Your best brain" : this.name}, generation ${count(generation)}`;
      }
      this.sim.setBrain(weights);
      this.weights = weights;
      this.assist = weights.assist || 0;
      this.cfg = this.sim.cfg;         // the number of neurons depends on the brain
    }

    showName() {
      const label = this.replaying ? `Replay of the record, ${this.replaying.distance.toFixed(1)} m`
        : `${this.name}${this.herd.length ? `, with ${this.herd.length} others` : ""}`;
      this.root.querySelector(".lane-name").textContent = state.compare || this.brain === "yours" || this.replaying ? label : "";
      if (state.compare) this.monitor.dataset.name = this.name;
      else delete this.monitor.dataset.name;
    }

    restart(seed, record = null) {
      this.loadBrain(record);
      this.replaying = record;
      // A life is its brain, its seed and everything done to it, so it can be repeated exactly.
      this.life = record ? record.life : { brain: this.weights, generation: this.generation, seed, log: [] };
      this.cursor = 0;
      this.ticks = 0;
      this.over = false;
      this.herd = [];
      this.wanted = JSON.stringify(this.world());
      const best = creature.records[this.brain];     // the flag stands still while a life passes it
      this.flag = best?.distance >= 1 ? best.x : null;
      if (record) this.repeat();
      else this.act("world", this.world());
      this.sim.reset(this.life.seed);
      if (state.herd && !record && !state.compare && this.brain === "yours") this.gatherHerd();
      this.showName();
      this.view.forget();
      this.previous = BodyView.snapshot(this.sim);
      this.ended.hidden = true;
      this.recent = [];
      this.strip = null;
      this.history = [];
      this.path = [];
      this.readouts();
    }

    // The next best brains of the generation run beside the shown one.
    gatherHerd() {
      const crowd = train.trainer.crowd(HERD).filter(({ brain }) => brain.w_in !== this.weights.w_in).slice(0, HERD - 1);
      this.herd = crowd.map(({ brain, family }, i) => {
        const sim = new BodySim(brain, { body: creature.key });
        this.perform(sim, "world", this.world());
        sim.reset(this.life.seed);
        return { sim, prev: BodyView.snapshot(sim), accent: hueOf(family || brain.family), dim: 0, side: -(i + 1) * LANE_WIDTH };   // behind the shown one, as the camera sees it
      });
    }

    // What the controls ask for
    world() {
      const { tilt, ...rest } = state.world;
      return {
        ...rest, pushes: state.pushes, throttle: state.senses, floorTilt: tilt * Math.PI / 180, spikeCost: creature.price, autoGetUp: state.autoGetUp,
        assist: state.support ? this.assist : 0, command: this.sim.commandRange.speed[1] > 0 ? { ...state.command } : null,
      };
    }

    applyWorld() {
      const world = this.world(), wanted = JSON.stringify(world);
      if (wanted === this.wanted) return;
      this.wanted = wanted;
      this.act("world", world);
    }

    perform(sim, what, value) {
      if (what === "world") {
        const { command, ...rest } = value;
        Object.assign(sim, rest);
        if (command) Object.assign(sim.command, command);
      } else if (what === "kick") sim.kick(value.side, value.strength);
      else if (what === "push") sim.push(value.part, sim.parts[value.part].pos.map((v, i) => v + value.offset[i]), value.impulse);
      else if (what === "flip") sim.flip();
      else if (what === "getUp") sim.getUp();
    }

    // Everything the visitor does goes through here. During a replay it takes over from the recording.
    act(what, value) {
      if (this.replaying) this.takeOver();
      if (!this.over) this.life.log.push({ tick: this.ticks, what, value });
      this.perform(this.sim, what, value);
      for (const { sim } of this.herd) if (what === "world" || sim.state.alive) this.perform(sim, what, value);
    }

    takeOver() {
      this.replaying = null;
      this.life = { ...this.life, log: this.life.log.slice(0, this.cursor) };
      this.showName();
    }

    // The recorded actions of this tick
    repeat() {
      const { log } = this.life;
      for (; this.cursor < log.length && log[this.cursor].tick <= this.ticks; this.cursor++) {
        const { what, value } = log[this.cursor];
        this.perform(this.sim, what, value);
        if (this.ticks && what !== "world") this.showAction(what, value);
      }
      if (this.ticks >= this.replaying.ticks) this.takeOver();   // from here on it is a life like any other
    }

    canGetUp() { return this.sim.skills.includes("getup"); }

    isDown() { return Boolean(this.sim.state.down) && !this.over; }

    showAction(what, { side, strength, part, offset, impulse }) {
      if (what === "kick") this.view.showPush(this.sim.parts[0].pos, side.map(v => v * impulseSize(strength)));
      if (what === "push") this.view.showPush(this.sim.parts[part].pos.map((v, i) => v + offset[i]), impulse);
    }

    // After a fall the physics goes on, so the body comes to rest on the floor.
    advance() {
      if (this.replaying && !this.over) this.repeat();
      this.previous = BodyView.snapshot(this.sim);
      const frame = this.sim.step();
      for (const other of this.herd) {
        other.prev = BodyView.snapshot(other.sim);
        other.sim.step();
        other.dim = other.sim.state.alive || other.sim.state.recovering ? 0 : 0.35;
      }
      if (this.over) return;
      if (frame.push) this.view.showPush(frame.push.point, frame.push.impulse);
      this.recent.push(frame);
      if (this.recent.length > AVERAGE) this.recent.shift();
      this.history.push(frame);
      if (this.history.length > RASTER) this.history.shift();
      this.paintTick(frame, this.ticks++);
      const { records } = creature, { distance } = this.sim.state;
      if (!this.replaying && distance > (records[this.brain]?.distance || 0)) {
        records[this.brain] = { distance, x: this.sim.com[0], ticks: this.ticks, life: this.life };
      }
      this.path.push(distance);
      if (this.path.length > 2 * AVERAGE) this.path.shift();
      // A creature that can get up again is still alive on the floor, and its try goes on.
      if (!this.sim.state.alive && !this.sim.state.recovering) { this.over = true; this.readouts(); announceEnd(this); }
    }

    kick(side, strength) {
      if (this.over) return;
      this.act("kick", { side, strength });
      this.showAction("kick", { side, strength });
    }

    push(part, offset, impulse) {
      if (this.over) return;
      this.showAction("push", { part, offset, impulse });
      this.act("push", { part, offset, impulse });
    }

    readouts() {
      const { time, distance } = this.sim.state;
      const seconds = Math.max(this.recent.length, 1) * this.cfg.dtTick;
      const set = (key, text) => { if (this.out[key].textContent !== text) this.out[key].textContent = text; };
      const unit = (key, value, name) => {
        if (this.out[key].dataset.value === value) return;
        this.out[key].dataset.value = value;
        this.out[key].innerHTML = `${value} <small>${name}</small>`;
      };
      unit("time", time.toFixed(1), "s");
      const metres = value => value.toFixed(1).replace("-0.0", "0.0"), record = creature.records[this.brain]?.distance || 0;
      unit("distance", metres(distance), "m");
      set("record", record >= 0.1 ? `longest ${metres(record)} m` : "");
      this.replay.hidden = state.compare || record < 1 || Boolean(this.replaying);
      this.bars.distance.width = `${clamp(distance / Math.max(record, 1), 0, 1) * 100}%`;
      const steps = this.path.length - 1;
      unit("speed", metres(steps > 0 ? (this.path[steps] - this.path[0]) / (steps * this.cfg.dtTick) : 0), "m/s");
      set("kicks", String(this.sim.state.kicksSurvived));
      for (const cell of this.falls) cell.hidden = !this.canGetUp();
      set("falls", String(this.sim.state.falls || 0));
      set("getUps", String(this.sim.state.getUps || 0));
      unit("rate", (sum(this.recent.map(f => f.rate)) / Math.max(this.recent.length, 1)).toFixed(0), "/s");
      const cost = {};
      for (const key of ["base", "spikes", "effort"]) cost[key] = sum(this.recent.map(f => f.cost[key])) / seconds;
      const total = cost.base + cost.spikes + cost.effort;
      set("total", total.toFixed(1));
      for (const key of ["base", "spikes", "effort"]) {
        set(key, cost[key].toFixed(1));
        this.bars[key].width = `${cost[key] / Math.max(total, SCALE) * 100}%`;
      }
    }

    draw(alpha, dt) {
      const { view, problem } = this;
      problem.hidden = view.ok;
      if (view.ok) view.draw(this.sim, { alpha, prev: this.previous, dt, accent: this.accent, dim: this.over ? 0.25 : 0, herd: this.herd, flag: this.flag });
      else if (problem.textContent !== view.error) problem.textContent = view.error;
      const { skill, recovering } = this.sim.state, doing = this.over ? "" : skill === "flip" ? "flip" : skill === "getup" ? "getting up" : recovering ? "catching itself" : "";
      this.doing.hidden = !doing;
      if (this.doing.textContent !== doing) this.doing.textContent = doing;
      this.lying.hidden = !this.isDown() || state.autoGetUp || skill === "getup";
      this.drawRaster(alpha);
    }

    /* ---------- raster: every tick is painted once into a ring of columns ---------- */

    layoutRaster() {
      const { cfg } = this, { width: w, height: h } = this.rasterCanvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
      const gap = Math.round(3 * dpr), rows = cfg.nMotor + cfg.nHidden;
      // Motor rows are a little taller, and never thinner than 2.5 px when there are many hidden neurons.
      const layout = groups => {
        const free = h - gap * (groups.length + 2);
        const motor = Math.max(free / (rows + cfg.nMotor * 0.35) * 1.35, Math.min(2.5 * dpr, free * 0.5 / cfg.nMotor));
        return { groups, motor, row: (free - motor * cfg.nMotor) / cfg.nHidden };
      };
      // Name every joint if its rows are tall enough for text, otherwise every limb.
      const options = [false, true].map(limbs => layout(motorGroups(cfg.motorNames, limbs)));
      const fits = ({ groups, motor }) => groups.every(({ rows: own }) => own.length * motor + gap >= 11 * dpr);
      const { groups, motor, row } = options.find(fits) || options[1];
      this.rg.font = `500 ${12 * dpr}px ${colours.font}`;
      const widest = Math.max(...groups.map(({ name }) => this.rg.measureText(name).width), this.rg.measureText("neurons").width);
      const gutter = Math.round(Math.min(widest + 10 * dpr, w * 0.35));
      const tops = [], labels = [];
      let y = 0;
      for (const { name, rows: own } of groups) {
        labels.push({ name, y: y + own.length * motor / 2, room: own.length * motor + gap });
        for (const neuron of own) { tops[neuron] = y; y += motor; }
        y += gap;
      }
      const motorEnd = y - gap, hiddenTop = y + 2 * gap;
      const column = Math.max(cfg.T, Math.round((w - gutter) / RASTER));
      this.layout = { w, h, dpr, gutter, row, motor, motorEnd, tops, labels, hiddenTop, column, slots: Math.ceil((w - gutter) / column) + 2 };
      this.strip = makeCanvas(this.layout.slots * column, h);
      const first = this.ticks - this.history.length;
      this.history.forEach((frame, i) => this.paintTick(frame, first + i));
    }

    paintTick({ hidSpk, motSpk }, index) {
      if (!this.strip) return;
      const { cfg } = this, { h, dpr, row, motor, tops, hiddenTop, column, slots } = this.layout;
      const g = this.strip.getContext("2d"), x0 = (index % slots) * column, mark = Math.max(column / cfg.T * 0.8, 1.3 * dpr);
      const pad = row < 2 * dpr ? 0 : Math.min(row * 0.14, dpr);
      g.clearRect(x0, 0, column, h);
      const paint = (spikes, n, top, height, colour) => {
        g.fillStyle = colour;
        for (let i = 0; i < spikes.length; i++) {
          if (!spikes[i]) continue;
          const x = Math.min(x0 + Math.floor(i / n) * column / cfg.T, x0 + column - mark);
          g.fillRect(x, top(i % n) + pad, mark, Math.max(height - 2 * pad, 1));
        }
      };
      paint(motSpk, cfg.nMotor, i => tops[i], motor, colours.motor);
      paint(hidSpk, cfg.nHidden, i => hiddenTop + i * row, row, colours.hidden);
    }

    drawRaster(alpha) {
      if (fitCanvas(this.rasterCanvas)) this.strip = null;
      if (!this.rasterCanvas.width || !this.rasterCanvas.height) return;
      if (!this.strip) this.layoutRaster();
      const g = this.rg, { w, h, dpr, gutter, motorEnd, labels, hiddenTop, column, slots } = this.layout;
      g.clearRect(0, 0, w, h);
      g.fillStyle = "#11161f";
      g.fillRect(gutter, 0, w - gutter, motorEnd);
      g.fillRect(gutter, hiddenTop, w - gutter, h - hiddenTop);
      g.save();
      g.beginPath();
      g.rect(gutter, 0, w - gutter, h);
      g.clip();
      const shown = this.over || reduced.matches ? this.ticks : this.ticks - 1 + alpha;
      for (let index = Math.max(0, this.ticks - slots + 1); index < this.ticks; index++) {
        const x = Math.round(w - (shown - index) * column);
        g.globalAlpha = clamp(1.15 - 0.75 * (w - x) / (w - gutter), 0.3, 1);
        g.drawImage(this.strip, (index % slots) * column, 0, column, h, x, 0, column, h);
      }
      g.restore();
      g.textBaseline = "middle";
      g.fillStyle = colours.motor;
      for (const { name, y, room } of labels) {
        g.font = `500 ${Math.min(12 * dpr, room * 0.95)}px ${colours.font}`;
        g.fillText(name, 0, y, gutter - 6 * dpr);
      }
      g.font = `500 ${12 * dpr}px ${colours.font}`;
      g.fillStyle = colours.hidden;
      [String(this.cfg.nHidden), "inner", "neurons"].forEach((text, i) => g.fillText(text, 0, hiddenTop + (8 + 14 * i) * dpr));
    }
  }

  // Groups the motor neurons by joint ("left hip forward" and "left hip out in" both move the left hip) or by limb.
  // Joints in the middle of the body come first, then the left side, then the right.
  const LIMBS = { hip: "leg", knee: "leg", ankle: "leg", toe: "leg", shoulder: "arm", elbow: "arm", wrist: "arm" };
  function motorGroups(names, limbs) {
    const groups = new Map([["", []], ["left", []], ["right", []]].map(([side]) => [side, new Map()]));
    names.forEach((full, neuron) => {
      const [, side = "", joint] = full.match(/^(?:(left|right) )?(\S+)/), limb = LIMBS[joint];
      const own = groups.get(limb ? side : ""), key = limbs && limb ? limb : joint;
      const name = limb && side ? `${side} ${key}` : key;
      if (!own.has(name)) own.set(name, []);
      own.get(name).push(neuron);
    });
    return [...groups.values()].flatMap(own => [...own].map(([name, rows]) => ({ name, rows })));
  }

  const hueOf = family => (family ? Number(familyColour(family.hue).match(/\d+/)[0]) : null);

  /* ---------------------------------------------------------------- pushing and turning the view */

  function pushAll(part, offset, impulse) {
    for (const lane of lanes) lane.push(part, offset, impulse);
  }

  // A kick of strength 1 changes the speed of the whole body by KICK_SPEED.
  function impulseSize(strength) {
    const { links } = creature.cfg, mass = links ? sum(links.map(link => link.mass || 0)) : 50;
    return KICK_SPEED * mass * strength;
  }

  // A kick from a random side, for the button and the K key
  function kick() {
    const angle = Math.random() * 2 * Math.PI, side = [Math.cos(angle), 0, Math.sin(angle)];
    for (const lane of lanes) lane.kick(side, state.strength);
  }

  // Turns a drag on the screen into a direction in the world, as seen by the camera.
  function impulseOf(lane, hit, dx, dy) {
    const pixels = Math.hypot(dx, dy), { cam } = lane.view, click = impulseSize(state.strength);
    if (pixels < 6 || !cam) {
      const flat = Math.hypot(hit.dir[0], hit.dir[2]) || 1;
      return [click * hit.dir[0] / flat, 0, click * hit.dir[2] / flat];
    }
    const size = impulseSize(Math.max(Math.min(pixels / FULL_DRAG, 1), 0.1));
    const direction = [0, 1, 2].map(i => cam.r[i] * dx - cam.u[i] * dy), length = Math.hypot(...direction) || 1;
    return direction.map(v => v / length * size);
  }

  function listenToPointer(lane) {
    const { canvas, view, aim } = lane;
    const fingers = new Map();
    let drag = null, spread = 0;
    const gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    const turnAll = (dx, dy) => lanes.forEach(l => l.view.orbit(dx, dy));
    const zoomAll = f => lanes.forEach(l => l.view.zoom(f));

    const drawAim = event => {
      const box = canvas.getBoundingClientRect(), line = aim.querySelector("line"), ring = aim.querySelector("circle");
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y, k = Math.min(1, FULL_DRAG / (Math.hypot(dx, dy) || 1));
      const x = drag.x - box.left, y = drag.y - box.top;
      const ends = { x1: x, y1: y, x2: x + dx * k, y2: y + dy * k };
      for (const [name, value] of Object.entries(ends)) line.setAttribute(name, value);
      ring.setAttribute("cx", x);
      ring.setAttribute("cy", y);
      aim.toggleAttribute("hidden", false);
    };
    const finish = () => { drag = null; aim.toggleAttribute("hidden", true); canvas.classList.remove("turning"); };

    // One finger up or down on the background scrolls the page; on the body, or with two fingers, it does not.
    canvas.addEventListener("touchstart", event => {
      const [touch] = event.touches;
      if (event.touches.length > 1 || view.pick(touch.clientX, touch.clientY)) event.preventDefault();
    }, { passive: false });

    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.setPointerCapture(event.pointerId);
      if (fingers.size === 2) { finish(); spread = gap(); return; }
      const hit = lane.over ? null : view.pick(event.clientX, event.clientY);
      if (hit) {
        const centre = view.parts[hit.part].pos;
        drag = { hit, offset: hit.point.map((v, i) => v - centre[i]), x: event.clientX, y: event.clientY };
        drawAim(event);
      } else {
        drag = { x: event.clientX, y: event.clientY };
        canvas.classList.add("turning");
      }
    });
    canvas.addEventListener("pointermove", event => {
      if (fingers.has(event.pointerId)) fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.size === 2) {
        const now = gap();
        if (spread > 0) zoomAll(now / spread);
        spread = now;
      } else if (!drag) {
        canvas.classList.toggle("aiming", !lane.over && Boolean(view.pick(event.clientX, event.clientY)));
      } else if (drag.hit) drawAim(event);
      else {
        turnAll(event.clientX - drag.x, event.clientY - drag.y);
        drag.x = event.clientX;
        drag.y = event.clientY;
      }
    });
    canvas.addEventListener("pointerup", event => {
      fingers.delete(event.pointerId);
      if (drag?.hit) pushAll(drag.hit.part, drag.offset, impulseOf(lane, drag.hit, event.clientX - drag.x, event.clientY - drag.y));
      finish();
    });
    canvas.addEventListener("pointercancel", event => { fingers.delete(event.pointerId); finish(); });
    canvas.addEventListener("wheel", event => {
      event.preventDefault();
      zoomAll(Math.exp(-clamp(event.deltaY, -60, 60) * 0.004));
    }, { passive: false });
    canvas.addEventListener("keydown", event => {
      if (commandable() && !event.shiftKey && event.key in TURN_KEYS) return;   // these steer the creature
      const turn = { ArrowLeft: [-30, 0], ArrowRight: [30, 0], ArrowUp: [0, -30], ArrowDown: [0, 30] }[event.key];
      if (turn) turnAll(...turn);
      else if (event.key === "+" || event.key === "=") zoomAll(1.15);
      else if (event.key === "-") zoomAll(1 / 1.15);
      else if (event.key === "Enter") kick();
      else return;
      event.preventDefault();
    });
  }

  /* ---------------------------------------------------------------- tries */

  // Comparing always puts the chosen brain next to the evolved one.
  function shownBrains() {
    const { brain, best, first } = creature;
    if (!state.compare) return [brain];
    return [brain === best ? first : brain, best];
  }

  // Every try gets new random pushes; two bodies side by side get the same ones.
  function restart(record = null) {
    const seed = Math.floor(Math.random() * 2 ** 31);
    lanes.forEach(lane => lane.restart(seed, record));
    countdown = 0;
    document.getElementById("status").textContent = "";
    refreshLook();
    refreshBlurb();
  }

  const controls = $("controls"), commands = $("commands"); // buildLanes moves them, so ids may miss them

  function buildLanes() {
    const brains = shownBrains();
    document.getElementById("walk-mode").classList.toggle("comparing", state.compare);
    while (made.length < brains.length) made.push(new Lane());
    lanes = made.slice(0, brains.length);
    lanes.forEach((lane, i) => { lane.brain = brains[i]; });
    $("lanes").replaceChildren(...lanes.map(lane => lane.root));
    if (state.compare) {
      $("watch").replaceChildren(commands, controls);
      lanes.forEach(lane => lane.root.append(lane.monitor));
    } else {
      $("watch").replaceChildren(lanes[0].monitor);
      document.getElementById("walk-mode").append(commands, controls);
    }
    restart();
  }

  function announceEnd(lane) {
    const { time, cause, distance } = lane.sim.state;
    const title = `Walked ${Math.max(distance, 0).toFixed(1)} m`;
    lane.why = `${cause === "fell" ? "Fell" : "Stopped"} after ${time.toFixed(1)} s.`;
    lane.ended.querySelector(".ended-title").textContent = title;
    lane.ended.hidden = false;
    document.getElementById("status").textContent = `${lane.name}: ${title}. ${lane.why}`;
    if (lanes.every(l => l.over)) countdown = RESTART_AFTER;
  }

  function updateEnds(dt) {
    const allOver = lanes.every(lane => lane.over);
    if (allOver && !state.paused) countdown -= dt;
    if (allOver && countdown <= 0) return restart();
    for (const lane of lanes) {
      if (!lane.over) continue;
      const note = `${lane.why} ${allOver ? `Next try in ${Math.ceil(countdown)} s.` : "The other one goes on."}`;
      const noteEl = lane.ended.querySelector(".ended-note");
      if (noteEl.textContent !== note) noteEl.textContent = note;
      lane.ended.querySelector("button").textContent = lanes.length > 1 ? "Restart both" : "Try again now";
    }
  }

  // While training, a clearly better brain does not wait for the end of a long life.
  function outdated() {
    const lane = lanes.find(l => l.brain === "yours");
    if (!train.trainer?.running || !lane || lane.over || lane.replaying || typeof train.look === "object") return false;
    const { time } = lane.sim.state;
    if (time < MIN_LIFE || shownBrain().generation <= lane.generation) return false;
    return train.tested > lane.promise * 1.2 + 0.3 || time > lane.cfg.maxTime;
  }

  /* ---------------------------------------------------------------- controls */

  function fillButtons(group, entries) {
    $(group).replaceChildren(...entries.map(([value, text]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.value = value;
      button.textContent = text;
      return button;
    }));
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

  // read and write a setting through a slider with a marked default
  function slider(id, get, set, standard) {
    const input = $(id), share = value => (value - input.min) / (input.max - input.min);
    input.addEventListener("input", () => {
      const value = Number(input.value);
      // Close to the default, the slider lands on it.
      set(Math.abs(share(value) - share(standard())) < 0.015 ? standard() : value);
      refresh();
    });
    return () => {
      const mark = input.parentElement.querySelector(".mark");
      if (mark) mark.style.left = `calc(10px + (100% - 20px) * ${share(standard())})`;
      if (document.activeElement !== input) input.value = get();
      input.style.setProperty("--fill", `${share(get()) * 100}%`);
    };
  }

  // Builds a labelled slider and returns the function that shows its value.
  function addSlider(box, { key, label, min, max, step, show, hint }, get, set, standard) {
    const id = `${box}-${key}`, control = document.createElement("div");
    control.className = "control";
    control.innerHTML = `<h2><label for="b-${id}"></label> <output for="b-${id}"></output></h2>
      <div class="slider"><input type="range" id="b-${id}"><span class="mark" aria-hidden="true"></span></div><p class="hint"></p>`;
    control.querySelector("label").textContent = label;
    Object.assign(control.querySelector("input"), { min, max, step });
    $(box).append(control);
    const move = slider(id, get, set, standard), [output, note] = control.querySelectorAll("output, .hint");
    return () => {
      output.textContent = show(get());
      note.textContent = typeof hint === "function" ? hint(get()) : hint;
      move();
    };
  }

  function showBrain(brain) {
    creature.brain = brain;
    if (brain === creature.best) state.compare = false;
    buildLanes();
  }

  const priceText = price => (price === 0 ? "free" : price.toFixed(4).replace(/0$/, ""));

  function refresh() {
    press("brains", value => value === shownBrains()[0]);
    press("senses", value => value === state.senses);
    press("speeds", value => Number(value) === state.speed);
    $("compare").setAttribute("aria-pressed", state.compare);
    $("pause").textContent = state.paused ? "Resume" : "Pause";
    press("pushes", value => (value === "on") === state.pushes);
    $("strength-value").textContent = `${Math.round(state.strength * 100)}%`;
    $("brain-hint").textContent = state.compare ? "Kicks and commands reach both." : creature.brain === "yours" ? "Each new try brings its latest version." : "";
    refreshBlurb();
    press("creatures", value => value === creature.key);
    for (const { key, train: other } of creatures) {
      const badge = $("creatures").querySelector(`[data-value="${key}"] small`);
      badge.textContent = key !== creature.key && other.waiting ? "training paused" : "";
    }
    $("support-box").hidden = !lanes.some(lane => lane.assist > 0);
    press("support", value => (value === "on") === state.support);
    refreshCommands();
    $("getup-box").hidden = !lanes.some(lane => lane.canGetUp());
    press("auto-getup", value => (value === "on") === state.autoGetUp);
    $("getup-hint").textContent = lanes.some(lane => lane.weights.getup) ? "A second spiking brain does this. Key G." : "Or press G while it lies.";
    $("sense-hint").textContent = SENSES[state.senses];
    press("presets", value => inWorld(PRESETS.find(([key]) => key === value)[2]));
    const preset = PRESETS.find(([, , changes]) => inWorld(changes));
    $("preset-hint").textContent = preset ? preset[3] : "Your own mix, set in the World tab.";
    showSliders.forEach(show => show());
    lanes.forEach(lane => lane.applyWorld());
    refreshTraining();
  }

  // One sentence about the creature and where its brain comes from
  function refreshBlurb() {
    const story = lanes.length > 1 ? `Left brain: ${origin(lanes[0])}. Right brain: ${origin(lanes[1])}.`
      : `Its brain has ${count(lanes[0].cfg.nHidden + lanes[0].cfg.nMotor)} spiking neurons, ${origin(lanes[0])}.`;
    $("blurb").textContent = `${creature.blurb} ${story}`;
  }

  // How the brain on stage came to be
  function origin({ brain, generation }) {
    if (brain === "yours") {
      const start = train.startedFrom === "random" ? "" : `started from the ${nameOf(train.startedFrom).toLowerCase()} brain and `;
      return `${start}evolved by you for ${count(generation)} generation${generation === 1 ? "" : "s"}`;
    }
    const { method, generation: age } = creature.brains[brain];
    if (method === "gradient") return "trained beforehand with gradients, not evolved";
    return age > 1 ? `evolved for ${count(age)} generations` : "from the first, random generation";
  }

  const steered = () => lanes.find(({ sim }) => sim.commandRange.speed[1] > 0);
  const commandable = () => Boolean(steered());

  // Only creatures whose brains take commands show these controls.
  function refreshCommands() {
    // Left and right are easiest to see from behind. Creatures that take no orders keep the side view.
    $("camera").hidden = !commandable() || !drawable.follow;
    for (const lane of lanes) lane.view.follow = commandable() && state.camera === "behind" ? "heading" : "fixed";
    press("cameras", value => value === state.camera);
    $("commands").hidden = !commandable();
    document.getElementById("walk-mode").classList.toggle("commandable", commandable());
    if (!commandable()) return;
    const { sim } = steered(), [low, high] = sim.commandRange.speed;
    state.command ||= { speed: clamp(sim.command.speed || 1, low, high), turn: 0 };
    lanes.forEach(lane => lane.applyWorld());
    $("speed").min = low;
    $("speed").max = high;
    const { speed } = state.command;
    $("speed-value").textContent = speed < WALK_FROM ? "stand" : `${speed.toFixed(1)} m/s`;
    $("run-word").hidden = high < RUN_FROM;
    $("flip").hidden = !sim.skills.includes("flip");
    showSpeed();
  }

  function steer(direction) {
    if (!commandable() || !state.command) return;
    const [left, right] = steered().sim.commandRange.turn;   // the engine counts turns to the right as positive
    state.command.turn = direction > 0 ? left : direction < 0 ? right : 0;
    for (const button of $("turns").children) button.setAttribute("aria-pressed", Number(button.dataset.turn) === direction);
    lanes.forEach(lane => lane.applyWorld());
  }

  /* ---------------------------------------------------------------- creatures */

  // Only the creature on screen trains; the others wait and go on when they come back.
  function holdTraining() {
    train.waiting = Boolean(train.trainer?.running);
    if (!train.trainer) return false;
    train.trainer.pause();
    if (train.waiting) autosave();
    // A copy without worker threads takes its place, so waiting creatures cost nothing.
    const parked = new BodyTrainer({ body: creature.key, from: train.trainer.save() });
    train.trainer.dispose();
    train.trainer = parked;
    listen(parked);
    return train.waiting;
  }

  function resumeTraining() {
    if (train.waiting) train.trainer.start();
    train.waiting = false;
  }

  function showCreature(key) {
    if (key === creature.key) return;
    holdTraining();
    creature = creatures.find(c => c.key === key);
    train = creature.train;
    train.redraw = true;
    state.command = null;
    restoreTraining();
    state.herd = false;
    if (state.compare && creature.ready.length < 2 && creature.brain !== "yours") state.compare = false;
    fillCreature();
    buildLanes();
    resumeTraining();
  }

  // Everything on the page that depends on the creature
  function fillCreature() {
    const { ready, trainable, cfg, best } = creature;
    fillButtons("brains", [...ready.map(key => [key, nameOf(key)]), ["yours", "Your brain"]]);
    fillButtons("origins", [["random", "Random brains"], ...trainable.map(key => [key, key === "notax" ? "Free spikes" : nameOf(key)])]);
    $("compare").textContent = `Compare with ${nameOf(best)}`;
    $("compare").disabled = ready.length < 1;
    const price = $("train-sliders-price");
    price.max = Number((cfg.spikeCost * 4).toPrecision(2));
    price.step = price.max / 80;
    say("train-note", ...train.note);
    say("file-note", ...train.fileNote);
  }

  /* ---------------------------------------------------------------- training */

  const STORE = key => `echospike.walk.${key}`;
  const APP = "echospike-walk";
  const SAVE_EVERY = 20;    // seconds
  const MAX_EVENTS = 40;    // lines of the chronicle
  const MAX_POINTS = 2000;  // test results kept for the chart
  const TRAINING = "Training. Your progress is saved in this browser as you go.";

  const ratePoint = ({ generation, rateMean }) => ({ x: generation, y: rateMean, spread: 0 });
  const longest = () => train.dist.reduce((a, b) => (b.y > a.y ? b : a));
  const madeSoFar = () => train.newest?.generation || 0;

  function shownBrain() {
    if (typeof train.look === "object") return train.look;
    return (train.look === "best" && train.trainer?.best) || train.newest;
  }

  function say(id, text, isError = false) {
    $(id).textContent = text;
    $(id).classList.toggle("error", isError);
    train[id === "train-note" ? "note" : "fileNote"] = [text, isError];
  }

  function useTrainer(trainer, startedFrom, newest, dist = [], families = null) {
    train.trainer?.dispose();
    Object.assign(train, {
      trainer, startedFrom, newest, dist, families, top: [], events: [], look: "newest", tested: dist.at(-1)?.y || 0, waiting: false,
      rate: trainer.history.map(ratePoint), pace: [], changed: false, redraw: true,
    });
    listen(trainer);
  }

  function listen(trainer) {
    trainer.onGeneration = info => {
      if (trainer !== train.trainer) return;
      train.newest = { generation: info.generation, brain: info.champion };
      if (info.families) train.families = { list: info.families, count: info.familyCount };
      train.top = info.top || [];
      train.events = (info.events || []).slice(-MAX_EVENTS);
      train.pace = [...train.pace, info.ms].slice(-10);
      train.rate.push(ratePoint(info));
      train.changed = train.redraw = true;
      if (train.showNext) {
        train.showNext = false;
        say("train-note", TRAINING);
        showBrain("yours");
        refresh();
      } else refreshTraining();
      if (performance.now() - train.savedAt > SAVE_EVERY * 1000) autosave();
    };
    trainer.onTest = ({ generation, dist: y, distSe }) => {
      if (trainer !== train.trainer) return;
      train.dist.push({ x: generation, y, spread: distSe });
      train.tested = y;
      if (train.dist.length > MAX_POINTS) train.dist = train.dist.filter((_, i) => i % 2 === 0 || i > MAX_POINTS / 2);
      train.changed = train.redraw = true;
      refreshTraining();
    };
    trainer.onError = message => say("train-note", message, true);
  }

  function newTrainer() {
    const seed = Math.floor(Math.random() * 2 ** 31);
    useTrainer(new BodyTrainer({ body: creature.key, from: creature.brains[train.origin] || "random", seed, spikeCost: creature.price, ...train.settings }), train.origin, null);
  }

  function startTraining() {
    if (!train.trainer) newTrainer();
    if (creature.brain !== "yours" || !train.newest) train.showNext = true;
    train.savedAt = performance.now();
    say("train-note", train.newest ? TRAINING : "Training. Your first brain appears in a moment.");
    train.trainer.start();
  }

  function pauseTraining() {
    train.trainer.pause();
    train.showNext = false;
    say("train-note", "Paused.");
    autosave();
  }

  /* ---------- keeping the work ---------- */

  // Without limits this is everything; a short form keeps only the best parents and a few milestones.
  function snapshot({ parents = Infinity, milestones = Infinity, rows = Infinity } = {}) {
    const { trainer, startedFrom, newest, dist, families, top, events } = train;
    const training = trainer.save();
    const short = value => (typeof value === "number" ? Number(value.toPrecision(5)) : value);
    const thin = (list, most) => list.filter((_, i) => i % Math.ceil(list.length / most) === 0 || i === list.length - 1);
    training.history = thin(training.history, rows).map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, short(v)])));
    if (milestones < Infinity) {
      training.milestones = milestones ? thin(training.milestones, milestones) : [];
      training.pending = [];
    }
    if (training.fitness && training.fitness.length > parents) keepBest(training, parents);
    return JSON.stringify({
      app: APP, version: 1, body: creature.key, startedFrom, families, top, events, price: creature.price, newest, training,
      dist: thin(dist, rows).map(p => [p.x, short(p.y), short(p.spread)]),
    });
  }

  // Shrinks the saved parents to the fittest few; the next generation grows from them to full size.
  function keepBest(training, few) {
    const { fitness } = training, order = fitness.map((_, i) => i).sort((a, b) => fitness[b] - fitness[a]).slice(0, few);
    const bytes = atob(training.genomes), size = bytes.length / fitness.length;
    training.genomes = btoa(order.map(i => bytes.slice(i * size, (i + 1) * size)).join(""));
    for (const key of ["fitness", "sigma", "families"]) if (training[key]) training[key] = order.map(i => training[key][i]);
  }

  // Browsers allow about five million characters for all creatures and Sonar together.
  const SAVE_LIMIT = 900_000;
  const FORMS = [{}, { milestones: 12, rows: 500 }, { parents: 60, milestones: 12, rows: 500 }, { parents: 30, milestones: 8, rows: 300 },
    { parents: 12, milestones: 4, rows: 200 }, { parents: 6, milestones: 0, rows: 100 },
    { parents: 3, milestones: 0, rows: 100 }];

  function autosave() {
    if (!train.newest || !train.changed) return;
    train.savedAt = performance.now();
    for (const form of FORMS) {
      const text = snapshot(form);
      if (text.length > SAVE_LIMIT && form !== FORMS.at(-1)) continue;
      try {
        localStorage.setItem(STORE(creature.key), text);
        train.changed = false;
        say("file-note", form.parents ? `Saved in this browser, shortened to the best ${form.parents} brains.` : "Saved in this browser.");
        return;
      } catch { /* full: try a shorter form */ }
    }
    say("file-note", "It does not fit in this browser. Use Save to file.", true);
  }

  // Throws if the text is not a complete training state of this creature; nothing changes in that case.
  function openSnapshot(text) {
    let saved = null;
    try { saved = JSON.parse(text); } catch { /* reported below */ }
    if (saved?.app !== APP) throw new Error("is not a saved Walk brain");
    if (saved.body !== creature.key) {
      const other = creatures.find(c => c.key === saved.body);
      throw new Error(other ? `belongs to ${other.label}. Choose ${other.label} first` : "belongs to an unknown creature");
    }
    try {
      const { newest, training, dist, families } = saved;
      const numbers = row => row.every(Number.isFinite);
      const probe = new BodySim(null, { body: creature.key });
      const check = ok => { if (!ok) throw new Error(); };
      for (const m of [newest, ...training.milestones, ...(training.best ? [training.best] : [])]) {
        probe.setBrain(m.brain);                  // throws if a weight list has the wrong length
        check(m.brain && m.generation > 0 && Object.values(m.brain).every(w => typeof w !== "string" || w.length < 40
          || new Float32Array(Uint8Array.from(atob(w), c => c.charCodeAt(0)).buffer).every(Number.isFinite)));
      }
      check(typeof training.genomes === "string" && training.history.every(row => numbers([row.generation, row.rateMean])));
      check(dist.every(row => row.length === 3 && numbers(row)));
      check(!families || families.list.every(f => numbers([f.hue, f.share])));
      const trainer = new BodyTrainer({ body: creature.key, from: training });
      const origin = creature.ready.includes(saved.startedFrom) ? saved.startedFrom : "random";
      useTrainer(trainer, origin, newest, dist.map(([x, y, spread]) => ({ x, y, spread })), families || null);
      const text = value => typeof value === "string";
      Object.assign(train, {
        origin, settings: {},
        top: (saved.top || []).filter(t => text(t.name) && numbers([t.dist, t.family?.hue])),
        events: (saved.events || []).filter(e => text(e.text) && Number.isFinite(e.generation)),
      });
      if (saved.price >= 0 && saved.price <= creature.cfg.spikeCost * 4) creature.price = saved.price;
    } catch { throw new Error("is damaged or from an older version"); }
  }

  // Read a creature's saved training the first time it comes on screen. The ready-made walker stays on stage.
  function restoreTraining() {
    if (creature.restored) return;
    creature.restored = true;
    let text = null;
    try { text = localStorage.getItem(STORE(creature.key)); } catch { /* storage is switched off */ }
    if (!text) return;
    try {
      openSnapshot(text);
      say("train-note", `Restored generation ${count(madeSoFar())} from your last visit. Training is paused.`);
    } catch {
      try { localStorage.setItem(`${STORE(creature.key)}.older`, text); } catch { /* full: the original stays until the next save */ }
      say("train-note", "Your last training does not fit this version, so this is a fresh start. A copy of it is kept.", true);
    }
  }

  function saveFile() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([snapshot()], { type: "application/json" }));
    link.download = `echospike-${creature.key}-generation-${madeSoFar()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    say("file-note", `Saved generation ${count(madeSoFar())} to a file.`);
  }

  async function loadFile(file) {
    try {
      openSnapshot(await file.text());
    } catch (error) {
      say("file-note", `${file.name} ${error.message}. Nothing was changed.`, true);
      return;
    }
    say("train-note", `Loaded generation ${count(madeSoFar())}. Training is paused.`);
    say("file-note", "");
    train.changed = true;
    autosave();
    creature.brain = "yours";
    buildLanes();
    refresh();
  }

  function lookAt(look) {
    if (!train.newest) return;
    train.look = look;
    train.redraw = true;
    if (creature.brain !== "yours") showBrain("yours");
    else restart();
  }

  /* ---------- showing the training ---------- */

  function refreshTraining() {
    const { trainer, dist, rate, pace, families } = train;
    const running = Boolean(trainer?.running), generation = madeSoFar();
    for (const name of TABS) {
      const on = state.tab === name;
      $(name).hidden = !on;
      $(`tab-${name}`).setAttribute("aria-selected", on);
      $(`tab-${name}`).tabIndex = on ? 0 : -1;
    }
    $("tab-watch").textContent = state.compare ? "Controls" : "Watch";
    $("train-badge").textContent = generation ? `generation ${count(generation)}` : "";
    $("train-toggle").classList.toggle("solid", !running);
    $("train-toggle").textContent = running ? "Pause training" : generation ? "Continue training" : "Start training";
    $("train-generation").textContent = count(generation);
    const ms = pace.length ? sum(pace) / pace.length : 0;
    $("train-speed").innerHTML = ms ? `${(ms / 1000).toFixed(ms < 950 ? 2 : 1)} <small>s</small>` : "–";
    if (trainer) trainer.spikeCost = creature.price;
    press("origins", value => value === train.origin);
    $("origin-hint").textContent = creature.key === "human" && train.origin === "random" ? "From zero, a human rarely learns to walk here. The dog and the raptor do." : "";
    $("start-over").disabled = $("save-file").disabled = !generation;
    $("dist-now").textContent = dist.length ? `${dist.at(-1).y.toFixed(1)} m` : "";
    $("dist-best").textContent = dist.length ? `longest ${longest().y.toFixed(1)} m` : "";
    const hertz = rate.length ? rate.at(-1).y.toFixed(0) : "";
    $("rate-now").innerHTML = hertz ? `${hertz} <small>/s</small>` : "–";
    $("rate-last").textContent = hertz ? `${hertz} per second` : "";
    showTraining.forEach(show => show());
    if (!trainer && !$("train-note").textContent) say("train-note", "Evolve your own walker in this page, for as long as you like.");
    if (generation && !running && train.origin !== train.startedFrom) {
      say("train-note", `Press Start over to begin again from “${train.origin === "random" ? "Random brains" : nameOf(train.origin)}”.`);
    }
    const bar = $("family-bar"), list = families?.list || [];
    while (bar.children.length > list.length) bar.lastChild.remove();
    while (bar.children.length < list.length) bar.append(document.createElement("i"));
    list.forEach((family, i) => {
      bar.children[i].style.background = familyColour(family.hue);
      bar.children[i].style.width = `${family.share * 100}%`;
    });
    $("family-count").textContent = families ? (families.count === 1 ? "one has taken over" : `${families.count} left`) : "";
    refreshHerd();
    refreshLook();
  }

  function refreshHerd() {
    const { top, events, newest } = train, ready = Boolean(newest && train.trainer?.crowd && drawable.herd);
    const button = $("run-herd"), running = state.herd && creature.brain === "yours" && !state.compare;
    button.disabled = !ready;
    button.setAttribute("aria-pressed", running);
    $("herd-note").textContent = !newest ? "Train a generation first, then its best brains can run together."
      : running ? "Each new try brings the best brains of the latest generation." : `The best ${HERD} brains run together, in their family colours.`;
    const line = (tag, text, className = "") => Object.assign(document.createElement(tag), { textContent: text, className });
    const farthest = Math.max(1, ...top.map(t => t.dist));
    $("leaders").replaceChildren(...top.map(({ name, family, dist }, i) => {
      const row = document.createElement("li"), bar = line("div", "", "track"), fill = document.createElement("i");
      row.style.setProperty("--c", familyColour(family.hue));
      fill.style.width = `${clamp(dist / farthest, 0, 1) * 100}%`;
      bar.append(fill);
      row.append(line("span", i + 1), document.createElement("i"), line("b", name), bar, line("b", `${dist.toFixed(1)} m`));
      return row;
    }));
    if (!top.length) $("leaders").append(line("li", "The first five appear after generation 1.", "hint none"));
    $("events").replaceChildren(...events.slice(-8).reverse().map(({ generation, text }) => {
      const row = document.createElement("li");
      row.append(line("span", count(generation)), text);
      return row;
    }));
    if (!events.length) $("events").append(line("li", "First steps and records will be noted here.", "hint none"));
  }

  function refreshLook() {
    const input = $("look"), milestones = train.trainer?.milestones || [], { look, newest } = train;
    const last = milestones.length, shown = shownBrain();
    input.disabled = !newest;
    press("looks", value => value === look);
    for (const button of $("looks").children) button.disabled = !newest;
    input.max = Math.max(last, 1);
    let step = last;
    if (look !== "newest" && newest) {
      step = milestones.findIndex(m => m.generation >= shown.generation);
      if (step < 0) step = last;
    }
    input.value = newest ? step : 1;
    input.style.setProperty("--fill", newest && last ? `${step / last * 100}%` : "0%");
    let text = "after generation 1";
    if (newest) {
      const lane = lanes.find(l => l.brain === "yours");
      text = `${state.compare ? "" : "now showing "}generation ${count(lane ? lane.generation : shown.generation)}`;
      if (look !== "newest" && Number.isFinite(shown.dist) && (!lane || lane.generation === shown.generation)) text += `, ${shown.dist.toFixed(1)} m`;
    }
    $("look-value").textContent = text;
    input.setAttribute("aria-valuetext", text);
  }

  function drawCharts() {
    const chart = { train: "dist-chart", herd: "rate-chart" }[state.tab];
    if (!chart || (!fitCanvas($(chart)) && !train.redraw)) return;
    train.redraw = false;
    const { dist, rate, look } = train, best = dist.length ? longest() : null;
    const shared = { last: madeSoFar(), marker: typeof look === "object" ? look.generation : 0, labels: true };
    if (state.tab === "train") {
      drawChart($(chart), dist, { ...shared, colour: colours.food, floor: 2, parts: 4,
        best: best && { x: best.x, y: Math.max(best.y, 0) }, empty: "The first point appears after generation 1." });
    } else drawChart($(chart), rate, { ...shared, colour: colours.hidden, floor: 20, parts: 2 });
    const describe = (name, points, unit) => (points.length
      ? `${name} over generations, from ${points[0].y.toFixed(1)} to ${points.at(-1).y.toFixed(1)} ${unit}` : "No data yet");
    $("dist-chart").setAttribute("aria-label", describe("Metres walked", dist, "metres"));
    $("rate-chart").setAttribute("aria-label", describe("Population firing rate", rate, "hertz"));
  }

  /* ---------------------------------------------------------------- wiring */

  fillButtons("creatures", creatures.map(({ key, label }) => [key, label]));
  for (const button of $("creatures").children) button.append(document.createElement("small"));
  if (matchMedia("(pointer: coarse)").matches) {
    $("turn-hint").textContent = "Hold to turn";
    $("kick-hint").textContent = "Or tap the body where you want.";
    document.getElementById("body-lane").content.querySelector(".lying").textContent = "Down. Tap Get up.";
  }
  fillButtons("presets", PRESETS);
  const showSliders = [
    slider("strength", () => state.strength, value => { state.strength = value; }, () => 0.4),
    ...WORLD.map(setting => addSlider("world-sliders", setting, () => state.world[setting.key],
      value => { state.world[setting.key] = value; }, () => setting.value)),
  ];
  // Until a run exists, the settings of a fresh one from the chosen start are shown.
  const fresh = new Map();
  const usual = () => {
    const { key, brains } = creature, name = `${key}/${train.origin}`;
    if (!fresh.has(name)) fresh.set(name, new BodyTrainer({ body: key, from: brains[train.origin] || "random" }));
    return fresh.get(name);
  };
  const setting = key => train.trainer?.[key] ?? train.settings[key] ?? usual()[key];
  const showTraining = TRAINING_SETTINGS
    .map(entry => addSlider("train-sliders", entry, () => setting(entry.key), value => {
      train.settings[entry.key] = value;
      if (train.trainer) { train.trainer[entry.key] = value; train.changed = true; }
    }, () => usual()[entry.key]));
  const showSpeed = slider("speed", () => state.command.speed, value => { state.command.speed = value; }, () => state.command.speed);

  showTraining.push(addSlider("train-sliders", { key: "price", label: "Spike price", min: 0, max: 1, step: 0.01, show: priceText, hint: "each spike costs points" },
    () => creature.price, value => { creature.price = value; train.changed = true; }, () => creature.cfg.spikeCost));
  choose("creatures", showCreature);
  const getUp = () => lanes.forEach(lane => { if (lane.isDown()) lane.act("getUp"); });
  $("getup").addEventListener("click", getUp);
  choose("cameras", value => {
    state.camera = value;
    for (const { view } of lanes) Object.assign(view, { yawTo: 0.52, pitchTo: 0.21 });   // undo what the visitor turned
    try { localStorage.setItem(CAMERA, value); } catch { /* it works, but is not remembered */ }
  });
  choose("auto-getup", value => {
    state.autoGetUp = value === "on";
    try { localStorage.setItem(GET_UP, value); } catch { /* it works, but is not remembered */ }
  });
  choose("presets", value => { state.world = presetWorld(PRESETS.find(([key]) => key === value)[2]); });
  $("reset").addEventListener("click", () => { state.world = presetWorld({}); refresh(); });
  $("run-herd").addEventListener("click", () => {
    state.herd = !(state.herd && creature.brain === "yours" && !state.compare);
    if (state.herd) { state.compare = false; train.look = "newest"; }
    showBrain("yours");
    refresh();
  });
  choose("support", value => { state.support = value === "on"; });
  // Turning lasts as long as a button or an arrow key is held.
  $("turns").addEventListener("pointerdown", event => steer(Number(event.target.closest("button")?.dataset.turn || 0)));
  $("turns").addEventListener("contextmenu", event => event.preventDefault());   // a long press on a phone
  for (const name of ["pointerup", "pointercancel", "blur"]) addEventListener(name, () => steer(0));
  const busy = event => document.getElementById("walk-mode").hidden || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("input, [role=tab]");
  document.addEventListener("keydown", event => {
    if (busy(event) || event.shiftKey) return;
    const button = event.target.closest?.("[data-turn]");
    if (event.key.toLowerCase() === "k" && !event.repeat) kick();
    else if (event.key.toLowerCase() === "g" && !event.repeat) getUp();
    else if (event.key in TURN_KEYS && commandable()) { event.preventDefault(); steer(TURN_KEYS[event.key]); }
    else if (button && (event.key === "Enter" || event.code === "Space")) steer(Number(button.dataset.turn));
  });
  document.addEventListener("keyup", () => { if (state.command?.turn) steer(0); });
  $("flip").addEventListener("click", () => lanes.forEach(lane => { if (!lane.over) lane.act("flip"); }));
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
  choose("senses", senses => { state.senses = senses; });
  choose("speeds", speed => { state.speed = Number(speed); });
  choose("looks", lookAt);
  choose("origins", origin => {
    train.origin = origin;
    if (train.trainer && !train.newest && !train.trainer.running) { train.trainer.dispose(); train.trainer = null; }
  });
  const togglePause = () => { state.paused = !state.paused; refresh(); };
  $("pause").addEventListener("click", togglePause);
  $("restart").addEventListener("click", () => restart());
  $("kick").addEventListener("click", kick);
  choose("pushes", value => { state.pushes = value === "on"; });
  $("compare").addEventListener("click", () => { state.compare = !state.compare; buildLanes(); refresh(); });
  $("train-toggle").addEventListener("click", () => {
    if (train.trainer?.running) pauseTraining();
    else startTraining();
    refresh();
  });
  onSecondClick($("start-over"), madeSoFar, () => {
    newTrainer();
    try { localStorage.removeItem(STORE(creature.key)); } catch { /* nothing was stored */ }
    say("file-note", "");
    delete creature.records.yours;
    if (creature.brain === "yours") showBrain(creature.first);   // the old brain is gone until the first new generation is done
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
  $("look").addEventListener("input", event => {
    const step = Number(event.target.value), { milestones } = train.trainer;
    lookAt(step < milestones.length ? milestones[step] : "newest");
    refresh();
  });
  for (const name of TABS) {
    const tab = $(`tab-${name}`), show = next => { state.tab = next; train.redraw = true; refresh(); };
    tab.addEventListener("click", () => show(name));
    tab.addEventListener("keydown", event => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      show(TABS[(TABS.indexOf(name) + step + TABS.length) % TABS.length]);
      $(`tab-${state.tab}`).focus();
    });
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) autosave(); });
  addEventListener("pagehide", autosave);

  /* ---------------------------------------------------------------- the mode */

  let phase = 0, started = false;
  EchoUI.addMode("walk", {
    togglePause,
    frame(now, dt) {
      if (!state.paused) phase += dt * state.speed / lanes[0].cfg.dtTick;
      const moved = phase >= 1;
      for (; phase >= 1; phase -= 1) for (const lane of lanes) lane.advance();
      if (moved) for (const lane of lanes) if (!lane.over) lane.readouts();
      $("getup").disabled = !lanes.some(lane => lane.isDown() && lane.sim.state.skill !== "getup");
      updateEnds(dt);
      if (outdated()) restart();
      for (const lane of lanes) lane.draw(phase, dt);
      drawCharts();
    },
    enter() {
      if (!started) {                               // nothing is built before the mode is first opened
        started = true;
        restoreTraining();
        fillCreature();
        buildLanes();
      }
      resumeTraining();
      refresh();
    },
    leave: holdTraining,
  });
})();
