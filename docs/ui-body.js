// Walk mode: jointed 3D creatures whose spiking brains evolved to walk.
(() => {
  "use strict";
  const { EchoUI, EchoLook, BodySim, BodyTrainer, BodyView, BODY_DATA } = window;
  if (!BodySim || !BodyTrainer || !BodyView || !BODY_DATA) return;
  const { clamp, sum, count, reduced, makeCanvas, fitCanvas, familyColour, drawChart, onSecondClick, colours } = EchoUI;
  const $ = id => document.getElementById(`b-${id}`);

  const TURN_KEYS = { ArrowLeft: 1, ArrowRight: -1 };
  const RESTART_AFTER = 2;                          // seconds
  const MIN_LIFE = 3;                               // seconds a new brain is shown at least
  const RASTER = 120, AVERAGE = 25;                 // ticks
  const FULL_DRAG = 180;                            // pixels for the strongest kick
  const KICK_SPEED = 1.2;                           // m/s that the strongest kick gives the whole body
  const PAN = 3;                                    // m/s the view moves along while a held body is pulled over its edge
  const HEADROOM = 75;                              // pixels kept free above a body that is lifted
  const FLIPPING = { slowing: "slowing down to flip", ready: "getting ready to flip", air: "in the air", landing: "landing", landed: "landed", failed: "missed the landing" };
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
      brain: best, price: cfg.spikeCost, records: {}, learnt: {}, trainable, train: newTrain(trainable.includes("gradient") ? "gradient" : "random"), restored: false,
    };
  }).filter(({ brains, best }) => brains[best].method === "gradient" || brains[best].generation > 1);  // the rest cannot walk yet
  let creature = creatures.find(c => c.key === "human") || creatures[0];                      // the engine lists the best walker first
  let train = creature.train;

  const NAMES = { gen1: "Untrained", final: "Evolved", notax: "Evolved, free spikes", gradient: "Trained", yours: "Your brain" };
  const nameOf = key => (key === "saved" ? creature.savedName : NAMES[key] || creature.brains[key].label);
  const TABS = ["watch", "look", "world", "train", "herd", "learn", "brains"];
  const panel = name => $(name === "brains" || name === "look" ? `${name}-panel` : name);
  const SENSES = { normal: "It feels its tilt, joints and feet.", numb: "It feels nothing, only its rhythm." };

  const touch = matchMedia("(pointer: coarse)").matches;

  const state = {
    compare: false, pushes: false, senses: "normal", support: true, strength: 0.4, world: {}, autoGetUp: true, camera: "behind", mouse: "kick", tool: null, placed: [],
    speed: 1, paused: false, tab: "watch", command: null, herd: false, learning: false, tour: null,
  };

  // Every slider of the world: its key is also the name of the setting in the body, except for the tilt.
  const digits = step => (String(step).split(".")[1] || "").length;
  const plain = ({ step, unit }) => value => `${Number(value.toFixed(digits(step)))}${unit ? ` ${unit}` : ""}`;
  const share = value => `${Math.round(value * 100)}%`;
  const HINTS = {
    terrain: "Bumps under the feet.", friction: "Low is slippery, like ice.", load: "Strapped on, up to 20 kg.", cargo: "Strapped on, up to 20 kg.", clutter: "Strewn along the way.",
    tall: "Of the obstacles and logs.", stairs: v => (v === 0 ? "None." : "Rows of steps on the way."),
    wind: v => (v === 0 ? "No wind." : `Blows to the ${v > 0 ? "right" : "left"} of the track.`), strength: "Power of the muscles.", sag: "How late it feels its body.",
  };
  const NAMED = { load: "Weight on its back", cargo: "Weight on its back", clutter: "Obstacles", sag: "Slow senses" };
  const WORLD = [
    { key: "tilt", label: "Floor tilt", min: -10, max: 10, step: 0.5, value: 0, show: v => `${v}°`,
      hint: v => (v === 0 ? "The floor is level." : v > 0 ? "The track goes uphill." : "The track goes downhill.") },
    { key: "gravity", label: "Gravity", min: 1, max: 20, step: 0.01, value: creature.cfg.gravity, show: v => `${v.toFixed(1)} m/s²`,
      hint: () => `Earth has ${creature.cfg.gravity.toFixed(1)}.` },
    ...(BodySim.settings || []).map(s => ({ ...s, label: NAMED[s.key] || s.label, show: ["terrain", "strength", "clutter", "tall"].includes(s.key) ? share : s.key === "stairs" ? v => `${Math.round(v * 100)} cm` : plain(s), hint: HINTS[s.key] || "" })),
  ];
  for (const { key, value } of WORLD) state.world[key] = value;
  // The generated maps. state.world.map is null on flat ground, else { map, seed, ...settings }.
  const MAPS = BodyView.features?.maps && BodySim.maps ? {
    mountain: { label: "Mountain", settings: [
      { key: "steepness", label: "Steepness", step: 1, show: v => `${v}°`, hint: v => (v > 0 ? "Uphill on the whole." : v < 0 ? "Downhill on the whole." : "As much up as down.") },
      { key: "size", label: "Ridge size", step: 1, show: v => `${v} m`, hint: "From one ridge to the next." },
      { key: "roughness", label: "Roughness", step: 0.05, show: share, hint: "Broken ground underfoot." },
      { key: "rocks", label: "Rocks", step: 0.05, show: share, hint: "How many stick out." },
      { key: "path", label: "Path", step: 0.05, show: share, hint: "How clear a way winds along." },
    ] },
    wild: { label: "Wild land", settings: [
      { key: "height", label: "Bump height", step: 0.01, show: v => `${Math.round(v * 100)} cm`, hint: "Mounds and hollows." },
      { key: "width", label: "Bump width", step: 0.1, show: v => `${v.toFixed(1)} m`, hint: "Narrow bumps stay lower." },
      { key: "ditches", label: "Ditches", step: 0.05, show: share, hint: "How deep they are." },
      { key: "rocks", label: "Rocks", step: 0.05, show: share, hint: "How many stick out." },
      { key: "slope", label: "Slope", step: 1, show: v => `${v}°`, hint: v => (v > 0 ? "Uphill on the whole." : v < 0 ? "Downhill on the whole." : "Level on the whole.") },
    ] },
  } : null;
  if (MAPS) state.world.map = null;
  const NO_USE = ["tilt", "terrain"];               // a map has its own slope and bumps, so these two sliders go away
  const mapped = (map, seed = Math.floor(Math.random() * 1e6)) => (map ? { ...BodySim.mapOf(map), seed } : null);
  const mapCode = map => (map ? BodySim.mapText(map) : "");
  const mapKind = map => mapCode(map).replace(/:\d*/, "");   // the same settings, whatever the seed
  // Everything a preset does not name is normal.
  const PRESETS = [
    ["normal", "Normal", {}, "Flat ground, Earth gravity."],
    ["ice", "Ice", { friction: 0.2 }, "Hardly any grip."],
    ["moon", "Moon", { gravity: 1.62 }, "A sixth of the weight."],
    ["storm", "Storm", { wind: 0.6 * (WORLD.find(s => s.key === "wind")?.max || 0), friction: 0.7 }, "Side wind on wet ground."],
    ["rough", "Rough", { terrain: 0.7 }, "Bumps under every step."],
    ["obstacles", "Obstacles", { clutter: 0.5 }, "Logs, steps, stones and crates."],
    ["mountain", "Mountain", { map: "mountain" }, "Ridges, valleys and rocks. Expect falls."],
    ["wild", "Wild land", { map: "wild" }, "Mounds, hollows, ditches and rocks."],
  ].filter(([, , changes]) => Object.keys(changes).every(key => key in state.world));
  const presetWorld = changes => ({ ...Object.fromEntries(WORLD.map(({ key, value }) => [key, changes[key] ?? value])), ...(MAPS && { map: changes.map || null }) });
  const sameWorld = (a, b) => WORLD.every(({ key }) => Math.abs(a[key] - b[key]) < 1e-6) && mapKind(a.map) === mapKind(b.map);
  const inWorld = changes => sameWorld(presetWorld(changes), state.world);

  // The settings of the training, which the trainer takes at any time
  const TRAINING_SETTINGS = [
    { key: "pop", label: "Brains", min: 40, max: 400, step: 10, show: String, hint: "in every generation" },
    { key: "mutation", label: "Mutation", min: 0.25, max: 4, step: 0.05, show: v => `${Number(v.toFixed(2))}x`, hint: "how much children change" },
    { key: "pushes", label: "Kicks", min: 0, max: 1, step: 0.05, show: share, hint: "teach it to catch itself" },
    { key: "lifeTime", label: "Time limit", min: 8, max: 30, step: 1, show: v => `${v} s`, hint: "for one try" },
  ];
  const OWN = "Own world";                          // the training world made with the sliders
  const worldName = key => (key === "own" ? OWN : PRESETS.find(([k]) => k === key)[1]);
  const canTrainIn = "world" in new BodyTrainer({ body: creature.key });

  const GET_UP = "echospike.walk.getup";            // remembers the switch
  try { state.autoGetUp = localStorage.getItem(GET_UP) !== "off"; } catch { /* storage is switched off */ }

  const CAMERA = "echospike.walk.camera";           // remembers the choice
  try { if (localStorage.getItem(CAMERA) === "side") state.camera = "side"; } catch { /* storage is switched off */ }
  const MOUSE = "echospike.walk.mouse";
  try { if (localStorage.getItem(MOUSE) === "grab") state.mouse = "grab"; } catch { /* storage is switched off */ }

  const TWIN_HUE = 197;                             // the blue of the twin, on the stage and in its curve
  const CURVE = 60, CURVE_STEP = 10;                // seconds of the two curves, and ticks between their points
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
      world: { key: "normal", own: null, mix: [] },   // where it trains; mix holds several keys, own the sliders at that time
      stages: [],            // { name, from, to }: the worlds it went through
      byWorld: {},           // name: { now, best }, metres in the tests
      keptAt: 0,             // generation that is also in My brains
      dist: [], rate: [],    // chart points { x, y, spread }
      pace: [],              // milliseconds of recent generations
      showNext: false,       // switch the stage to this brain once it exists
      saving: 0,             // milliseconds the last snapshot took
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
      this.flips = this.root.querySelector("[data-flips]");
      this.climb = this.root.querySelector("[data-climb]");
      this.out = {};
      for (const el of this.root.querySelectorAll("[data-out]")) this.out[el.dataset.out] = el;
      this.bars = {};
      for (const el of this.root.querySelectorAll("[data-bar]")) this.bars[el.dataset.bar] = el.style;
      find(".ended button").addEventListener("click", () => restart());
      this.replay = find("[data-replay]");
      this.replay.addEventListener("click", () => { restart(creature.records[this.brain]); refresh(); });
      this.herd = [];
      this.view = new BodyView(this.canvas, { reducedMotion: reduced.matches });
      if (EchoLook) this.view.look = EchoLook.look();
      reduced.addEventListener("change", () => { this.view.reducedMotion = reduced.matches; });
      listenToPointer(this);
    }

    // Your own brain is still changing, so every try picks it up again. A replay takes the brain of the record.
    loadBrain(record) {
      this.remember();
      if (this.body !== creature.key) {
        this.body = creature.key;
        this.sim = new BodySim(creature.brains[creature.first] ?? null, { body: creature.key });
      }
      this.name = nameOf(this.brain);
      let weights = creature.brains[this.brain];
      this.accent = null;
      this.generation = 0;
      if (this.brain === "saved") this.generation = weights.generation || 0;
      if (this.brain === "yours") {
        const { generation, brain } = record ? record.life : shownBrain();
        weights = brain;
        this.generation = generation;
        this.promise = train.tested;
        if (brain.family) this.accent = hueOf(brain.family);
        this.name = `${train.look === "best" ? "Your best brain" : this.name}, generation ${count(generation)}`;
      }
      // It goes on with what it learned in earlier tries. A replay starts as the record did, and a comparison as it was trained.
      const learnt = creature.learnt[this.brain], known = learnt?.weights === weights && !state.compare;
      const same = known && !record && !this.passing && this.owner === creature && this.key === this.brain;   // it is still in there
      this.start = record ? record.life.start : known ? learnt.brain : weights;
      this.meetings = !record && known ? learnt.meetings : {};
      if (!same) this.sim.setBrain(this.start);
      this.weights = weights;
      this.owner = creature;
      this.key = this.brain;
      this.passing = Boolean(record) || state.compare;
      this.assist = weights.assist || 0;
      this.cfg = this.sim.cfg;         // the number of neurons depends on the brain
    }

    // Keeps what the brain on stage has learned while it lived.
    remember() {
      if (!this.owner || this.passing || !this.sim.canLearn) return;
      this.owner.learnt[this.key] = { weights: this.weights, brain: this.sim.learnedBrain(), meetings: this.meetings };
    }

    // The page gives a new memory the name of the world on stage, and notes how well each one did after a change:
    // metres per second off the ordered speed, on average from 5 to 15 s after it.
    watchMemories() {
      const { sim } = this, { learned, state: now } = sim, { event, memories } = learned, order = sim.command.speed;
      const world = JSON.stringify(state.world);
      if (world !== this.lastWorld) {
        this.meeting = this.lastWorld && Math.abs(order) >= 0.3 ? { ticks: 0, order, falls: now.falls, sum: 0, at: 0, off: null, noticed: false } : null;
        this.lastWorld = world;
      }
      const m = this.meeting;
      if (event !== this.lastEvent) {
        this.lastEvent = event;
        if (event?.type === "new") {
          const label = worldLabel(), taken = memories.map(({ name }) => name);
          let name = label;
          for (let n = 2; taken.includes(name); n++) name = `${label} ${n}`;
          sim.nameMemory(event.id, name);
          delete this.meetings[event.id];
        }
        if (m && event) m.noticed = true;
      }
      if (!m) return;
      if (now.down || now.falls !== m.falls || sim.held || order !== m.order) { this.meeting = null; return; }
      const piece = 5 / this.cfg.dtTick;
      if (++m.ticks % piece === 0 && m.ticks <= 3 * piece) {
        if (m.ticks > piece) m.sum += Math.abs(Math.abs(order) - Math.abs(now.distance - m.at) / 5) / 2;
        m.at = now.distance;
        if (m.ticks === 3 * piece) m.off = m.sum;
      }
      if (m.off === null || !m.noticed) return;
      (this.meetings[learned.current] ||= []).push(m.off);   // it may try another memory first
      this.meeting = null;
    }

    canLearn() { return this.sim.canLearn && this.sim.commandRange.speed[1] > 0; }   // an untrained brain has no speed to keep

    learns() { return state.learning && this.canLearn(); }

    // The same body and life with the weights it was trained with. It never learns.
    addTwin() {
      this.herd = [];
      const sim = this.sim.twin();
      for (const thing of state.placed) this.perform(sim, "place", thing);
      this.herd = [{ sim, prev: BodyView.snapshot(sim), accent: TWIN_HUE, dim: 0, side: -LANE_WIDTH, twin: true }];
    }

    twin() { return this.herd[0]?.twin ? this.herd[0].sim : null; }

    showName() {
      const label = this.replaying ? `Replay of the record, ${this.replaying.distance.toFixed(1)} m`
        : `${this.name}${this.herd.length && !this.twin() ? `, with ${this.herd.length} others` : ""}`;
      this.root.querySelector(".lane-name").textContent = state.compare || this.brain === "yours" || this.replaying ? label : "";
      if (state.compare) this.monitor.dataset.name = this.name;
      else delete this.monitor.dataset.name;
    }

    restart(seed, record = null) {
      this.drop();
      this.grabbed = false;
      this.loadBrain(record);
      this.replaying = record;
      // A life is its brain, its seed and everything done to it, so it can be repeated exactly.
      this.life = record ? record.life : { brain: this.weights, start: this.start, generation: this.generation, seed, log: [] };
      this.cursor = 0;
      this.ticks = 0;
      this.over = false;
      this.herd = [];
      this.wanted = JSON.stringify(this.world());
      this.map = mapCode(state.world.map);
      const best = creature.records[this.brain];     // the flag stands still while a life passes it
      this.flag = best?.distance >= 1 ? best.x : null;
      if (record) this.perform(this.sim, "world", this.life.log[this.cursor++].value);
      else this.act("world", this.world());
      this.sim.reset(this.life.seed);
      if (!record) for (const thing of state.placed) this.act("place", thing);
      if (state.herd && !record && !state.compare && this.brain === "yours") this.gatherHerd();
      if (this.learns() && !record && !state.compare) this.addTwin();
      this.curve = [];
      this.lastWorld = JSON.stringify(state.world);
      this.lastEvent = this.sim.learned.event;
      this.meeting = null;
      if (this.sim.learned.memories.length) this.sim.nameMemory(0, "plain");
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
        for (const thing of state.placed) this.perform(sim, "place", thing);
        return { sim, prev: BodyView.snapshot(sim), accent: hueOf(family || brain.family), dim: 0, side: -(i + 1) * LANE_WIDTH };   // behind the shown one, as the camera sees it
      });
    }

    // What the controls ask for
    world() {
      const { tilt, ...rest } = state.world;
      return {
        ...rest, pushes: state.pushes, throttle: state.senses, floorTilt: tilt * Math.PI / 180, spikeCost: creature.price, autoGetUp: state.autoGetUp,
        learning: this.learns() && !state.compare, assist: state.support ? this.assist : 0, command: this.sim.commandRange.speed[1] > 0 ? { ...state.command } : null,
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
      else if (what === "place") sim.addObstacle(value.kind, value.x, value.z, { size: value.size });
      else if (what === "erase") sim.removeObstacle(value);
      else if (what === "move") sim.moveObstacle(value.index, value.x, value.z);
      else if (what === "clear") sim.clearObstacles();
      else if (what === "forget") { sim.forget(); sim.nameMemory(0, "plain"); }
    }

    // Everything the visitor does goes through here. During a replay it takes over from the recording.
    act(what, value) {
      if (this.replaying) this.takeOver();
      if (!this.over) this.life.log.push({ tick: this.ticks, what, value });
      this.perform(this.sim, what, value);
      for (const { sim } of this.herd) if (!["kick", "push"].includes(what) || sim.state.alive) this.perform(sim, what, value);
      if (this.twin()) this.twin().learning = false;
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

    canFlip() { return this.sim.skills.includes("flip"); }

    // Standing or moving, not in the middle of another flip, and not with a load: no flip lands with that
    freeToFlip() {
      return this.canFlip() && !this.over && !this.sim.state.down && !this.sim.held && !this.sim.flipping() && !(this.sim.load >= 10);
    }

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
      if (this.sim.learning) this.watchMemories();
      if (this.twin() && this.ticks % CURVE_STEP === 0) {
        this.curve.push([this.sim.state.time, this.sim.learned.error, this.twin().learned.error]);
        if (this.curve.length * CURVE_STEP * this.cfg.dtTick > CURVE) this.curve.shift();
      }
      if (frame.push) this.view.showPush(frame.push.point, frame.push.impulse);
      this.recent.push(frame);
      if (this.recent.length > AVERAGE) this.recent.shift();
      this.history.push(frame);
      if (this.history.length > RASTER) this.history.shift();
      this.paintTick(frame, this.ticks++);
      const { records } = creature, { distance } = this.sim.state;
      // While it learns, a life also depends on what the brain rehearses for itself, so it cannot be repeated exactly.
      if (!this.replaying && !this.grabbed && !this.sim.learning && distance > (records[this.brain]?.distance || 0)) {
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
      this.flips.hidden = !this.canFlip();
      this.climb.hidden = !this.sim.map;
      unit("climbed", metres(this.sim.state.climbed || 0), "m");
      set("flips", `${this.sim.state.flipsLanded || 0} of ${this.sim.state.flips || 0}`);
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

    /* ---------- holding the body or a crate with the pointer ---------- */

    // hit comes from the view: a part of the body or an obstacle, and the point that was picked.
    grab(hit, x, y) {
      if (this.replaying) this.takeOver();
      if (hit.part === undefined) this.sim.grabObstacle(hit.obstacle, hit.point);
      else this.sim.grab(hit.part, hit.point);
      if (!this.sim.held) return;
      this.grabbed = true;                         // no record with a helping hand
      const { view } = this, { camera, reach } = BodyView.prototype;
      // The camera waits, or it would follow the body and carry the hand along with it.
      const still = { com: [...view.com], reach: null };
      view.steer = () => {};
      view.reach = F => (still.reach ||= reach.call(view, F));
      view.camera = dt => {
        const { com } = view;
        view.com = still.com;
        camera.call(view, dt);
        view.com = com;
      };
      this.grip = { x, y, opened: 1, still, point: hit.point, normal: [...view.cam.f] };
      this.canvas.classList.add("holding");
    }

    // The hand is where the pointer is, in the plane through the picked point that faces the camera.
    pull(dt) {
      const { grip, view, sim, aim } = this;
      if (!grip) return;
      if (!sim.held) return this.drop();
      const box = this.canvas.getBoundingClientRect(), side = (grip.x - box.left) / box.width * 2 - 1, over = clamp((Math.abs(side) - 0.72) / 0.2, 0, 1);
      if (over > 0) {                              // near the edge the view moves along
        const step = Math.sign(side) * over * PAN * dt, { r } = view.cam;
        grip.still.com[0] += r[0] * step;
        grip.still.com[2] += r[2] * step;
      }
      const line = view.ray(grip.x, grip.y), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const far = line && dot(grip.point.map((v, i) => v - line.eye[i]), grip.normal) / dot(line.dir, grip.normal);
      if (far > 0) {
        const to = line.eye.map((v, i) => v + line.dir[i] * far);
        to[1] = Math.max(to[1], sim.heightAt(to[0], to[2]) + 0.03);
        sim.holdAt(to);
      }
      const { eye, r, u, f, aspect } = view.cam, away = sim.held.point.map((v, i) => v - eye[i]), deep = dot(away, f) * Math.tan(0.28);
      const x = (dot(away, r) / deep / aspect + 1) / 2 * box.width, y = (1 - dot(away, u) / deep) / 2 * box.height;
      if (dt > 0) this.makeRoom(dt, box.height, y);
      const ends = { x1: x, y1: y, x2: grip.x - box.left, y2: grip.y - box.top };
      for (const [name, value] of Object.entries(ends)) aim.querySelector("line").setAttribute(name, value);
      aim.querySelector("circle").setAttribute("cx", x);
      aim.querySelector("circle").setAttribute("cy", y);
      aim.toggleAttribute("hidden", false);
    }

    // Lifted high, the picture opens until the head is below the switches again. hand: height of the hand on the screen.
    makeRoom(dt, height, hand) {
      const { grip, view, sim } = this, { eye, u, f } = view.cam, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const top = Math.min(...sim.parts.map(({ pos }) => {
        const away = pos.map((v, i) => v - eye[i]);
        return (1 - dot(away, u) / dot(away, f) / Math.tan(0.28)) / 2 * height;
      }));
      const over = (hand - top) * view.zoomTo / view.zoomNow;   // once the zoom that is under way has ended
      if (hand - over >= HEADROOM || over <= 0) return;
      const wanted = clamp((hand - HEADROOM) / over, 0.5, 1), step = Math.max(1 - (1 - wanted) * Math.min(4 * dt, 1), 0.4 / grip.opened);
      if (step >= 1) return;
      grip.opened *= step;
      view.zoom(step);
    }

    drop() {
      if (!this.grip) return;
      this.view.zoom(1 / this.grip.opened);
      this.grip = null;
      this.sim.letGo();
      const { view } = this;
      delete view.steer; delete view.reach; delete view.camera;
      if (view.track) view.track.com = [...view.com];   // the camera catches up gently
      this.aim.toggleAttribute("hidden", true);
      this.canvas.classList.remove("holding");
    }

    draw(alpha, dt) {
      const { view, problem } = this;
      problem.hidden = view.ok;
      if (view.ok) view.draw(this.sim, { alpha, prev: this.previous, dt, accent: this.accent, dim: this.over ? 0.25 : 0, herd: this.herd, flag: this.flag, ghost: this.ghost, marked: this.marked ?? -1 });
      else if (problem.textContent !== view.error) problem.textContent = view.error;
      this.pull(dt);
      const { skill, recovering, flip } = this.sim.state, doing = this.over ? "" : FLIPPING[flip] ? FLIPPING[flip] : skill === "getup" ? "getting up" : recovering ? "catching itself" : "";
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
    // The view also finds obstacles; only a part of the body can be kicked.
    const bodyAt = ({ clientX, clientY }) => { const hit = view.pick(clientX, clientY); return hit?.part === undefined ? null : hit; };
    // Obstacles: a chosen tool places or erases with a click; without one they can be dragged.
    const thingAt = ({ clientX, clientY }) => (drawable.obstacles ? view.pickObstacle(clientX, clientY) : -1);
    const groundAt = ({ clientX, clientY }) => view.pickGround(clientX, clientY);
    const hover = event => {
      const index = thingAt(event), ground = state.tool && state.tool !== "erase" && index < 0 ? groundAt(event) : null;
      lane.marked = index;
      lane.ghost = ground && { kind: state.tool, ...ground };
      canvas.classList.toggle("placing", Boolean(lane.ghost) || index >= 0);
    };
    canvas.addEventListener("pointerleave", () => { if (!drag) { lane.ghost = null; lane.marked = -1; } });
    // With the mouse set to Grab: the body, or a crate if no tool is chosen.
    const grabAt = event => {
      if (state.mouse !== "grab" || lane.over) return null;
      const hit = view.pick(event.clientX, event.clientY);
      return hit && (hit.part !== undefined || (!state.tool && lane.sim.obstacles[hit.obstacle]?.mass > 0)) ? hit : null;
    };
    const finish = () => { lane.drop(); lane.ghost = null; lane.marked = -1; drag = null; aim.toggleAttribute("hidden", true); canvas.classList.remove("turning"); };

    // One finger up or down on the background scrolls the page; on the body, or with two fingers, it does not.
    canvas.addEventListener("touchstart", event => {
      const [touch] = event.touches;
      if (event.touches.length > 1 || state.tool || bodyAt(touch) || thingAt(touch) >= 0) event.preventDefault();
    }, { passive: false });

    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.setPointerCapture(event.pointerId);
      if (fingers.size === 2) { finish(); spread = gap(); return; }
      const held = grabAt(event);
      if (held) { finish(); lane.grab(held, event.clientX, event.clientY); return; }
      const hit = lane.over ? null : bodyAt(event);
      if (hit) {
        const centre = view.parts[hit.part].pos;
        drag = { hit, offset: hit.point.map((v, i) => v - centre[i]), x: event.clientX, y: event.clientY };
        drawAim(event);
      } else if (thingAt(event) >= 0) {
        const index = thingAt(event);
        drag = { index, kind: lane.sim.obstacles[index].kind, x: event.clientX, y: event.clientY };
      } else {
        drag = { from: [event.clientX, event.clientY], x: event.clientX, y: event.clientY };
        canvas.classList.add("turning");
      }
    });
    canvas.addEventListener("pointermove", event => {
      if (fingers.has(event.pointerId)) fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.size === 2) {
        const now = gap();
        if (spread > 0) zoomAll(now / spread);
        spread = now;
      } else if (lane.grip) {
        lane.grip.x = event.clientX;
        lane.grip.y = event.clientY;
      } else if (!drag) {
        const body = !lane.over && Boolean(bodyAt(event) || grabAt(event));
        canvas.classList.toggle("grabs", state.mouse === "grab");
        canvas.classList.toggle("aiming", body);
        if (drawable.obstacles && !body) hover(event);
        else { lane.ghost = null; lane.marked = -1; }
      } else if (drag.hit) drawAim(event);
      else if (drag.index >= 0) {
        const ground = state.tool === "erase" ? null : groundAt(event);
        lane.marked = drag.index;
        lane.ghost = ground && { kind: drag.kind, ...ground };
      }
      else {
        turnAll(event.clientX - drag.x, event.clientY - drag.y);
        drag.x = event.clientX;
        drag.y = event.clientY;
      }
    });
    canvas.addEventListener("pointerup", event => {
      fingers.delete(event.pointerId);
      if (drag?.hit) pushAll(drag.hit.part, drag.offset, impulseOf(lane, drag.hit, event.clientX - drag.x, event.clientY - drag.y));
      else if (drag?.index >= 0) {
        if (state.tool === "erase") eraseThing(lane, drag.index);
        else if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5 && groundAt(event)) moveThing(lane, drag.index, groundAt(event));
      } else if (drag?.from && state.tool && state.tool !== "erase" && Math.hypot(event.clientX - drag.from[0], event.clientY - drag.from[1]) < 6) {
        const ground = groundAt(event);
        if (ground) placeThing(state.tool, ground);
      }
      finish();
    });
    for (const name of ["pointercancel", "lostpointercapture"]) canvas.addEventListener(name, event => { fingers.delete(event.pointerId); if (name === "pointercancel" || lane.grip) finish(); });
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

  /* ---------------------------------------------------------------- obstacles */

  // The visitor's own obstacles come back with every try, in the same size. The body may change their order,
  // but no two have exactly the same size, so that is how they are found again.
  const mine = (lane, index) => {
    const { kind, size } = lane.sim.obstacles[index];
    return state.placed.findIndex(thing => thing.kind === kind && thing.size.every((v, i) => Math.abs(v - size[i]) < 1e-6));
  };

  function placeThing(kind, { x, z }) {
    const thing = { kind, x, z }, before = lanes[0].sim.obstacles.length;
    lanes[0].act("place", thing);
    if (lanes[0].sim.obstacles.length === before) { $("tool-hint").textContent = "The ground is full. Erase some first."; return; }
    thing.size = [...lanes[0].sim.obstacles.at(-1).size];
    lanes.slice(1).forEach(lane => lane.act("place", thing));
    state.placed.push(thing);
    refresh();
  }

  function eraseThing(lane, index) {
    const own = mine(lane, index);
    lanes.forEach(l => { if (index < l.sim.obstacles.length) l.act("erase", index); });
    if (own >= 0) state.placed.splice(own, 1);
    refresh();
  }

  function moveThing(lane, index, { x, z }) {
    const own = mine(lane, index);
    lanes.forEach(l => { if (index < l.sim.obstacles.length) l.act("move", { index, x, z }); });
    if (own >= 0) state.placed[own] = { ...state.placed[own], x, z };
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
    lanes.forEach(lane => lane.drop());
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
    refreshLearning();
    $("tab-look").hidden = !EchoLook || creature.key !== "human";
    if ($("tab-look").hidden && state.tab === "look") state.tab = "watch";
    $("getup-box").hidden = !lanes.some(lane => lane.canGetUp());
    press("auto-getup", value => (value === "on") === state.autoGetUp);
    const flips = lanes.some(lane => lane.canFlip());
    $("flip").hidden = !flips;
    $("getup-hint").textContent = flips ? "G gets up, F flips on normal ground." : lanes.some(lane => lane.weights.getup) ? "A second spiking brain does this. Key G." : "Or press G while it lies.";
    $("sense-hint").textContent = SENSES[state.senses];
    press("presets", value => inWorld(PRESETS.find(([key]) => key === value)[2]));
    $("obstacle-box").hidden = !drawable.obstacles || !lanes[0].sim.addObstacle;
    press("tools", value => value === state.tool);
    $("tool-hint").textContent = state.tool === "erase" ? "Click an obstacle to remove it." : state.tool ? "Click on the ground. Drag to move."
      : "It cannot see them, it only feels them.";
    const preset = PRESETS.find(([, , changes]) => inWorld(changes));
    $("preset-hint").textContent = preset ? preset[3] : "Your own mix, set in the World tab.";
    showSliders.forEach(show => show());
    showMap();
    if (lanes.some(lane => lane.map !== mapCode(state.world.map))) restart();   // another map is another start
    lanes.forEach(lane => lane.applyWorld());
    refreshTraining();
  }

  /* ---------- the maps ---------- */

  let draft = null;                                 // the map while one of its sliders is dragged; the stage gets it at the end

  function showMap() {
    if (!MAPS) return;
    const { map } = state.world, kind = map?.map || "flat";
    press("maps", value => value === kind);
    for (const name of Object.keys(MAPS)) $(`map-${name}`).hidden = name !== kind;
    for (const key of NO_USE) $(`world-sliders-${key}`).closest(".control").hidden = Boolean(map);
    $("new-map").hidden = $("map-code").hidden = !map;
    if (document.activeElement !== $("map-code")) $("map-code").value = mapCode(map);
    $("map-hint").textContent = map ? "Every change starts again. The code holds the whole map: copy it, or paste another." : "Endless flat ground.";
  }

  function setMap(map) {
    draft = null;
    state.world = { ...state.world, map };
    if (map) for (const { key, value } of WORLD) if (NO_USE.includes(key)) state.world[key] = value;
    keepOwn();
  }

  function pasteMap() {
    const text = $("map-code").value.trim();
    if (text === mapCode(state.world.map)) return;
    let map;
    try { map = BodySim.mapOf(text); } catch { /* another word */ }
    if (map) setMap(mapped(map, map.seed ?? undefined));
    $("map-code").value = mapCode(state.world.map);
    refresh();
    if (!map) $("map-hint").textContent = "That is not the code of a map.";
  }

  // The world made with the sliders is also the one that "Own world" trains in.
  function keepOwn() {
    if (train.world.key === "own" || train.world.mix.includes("own")) { train.world.own = { ...state.world }; applyTrainWorld(); }
  }

  /* ---------- learning while it lives ---------- */

  // What the page calls the world on stage. The brain has no names, it only feels a difference.
  function worldLabel(world = state.world) {
    const preset = PRESETS.find(([, , changes]) => sameWorld(presetWorld(changes), world));
    if (preset) return preset[0] === "normal" ? "plain" : preset[1].toLowerCase();
    const says = {
      tilt: v => (v > 0 ? "uphill" : "downhill"), gravity: v => (v > creature.cfg.gravity ? "heavy" : "light"), load: v => `${v} kg`, wind: () => "wind",
      strength: v => (v < 1 ? "weak muscles" : "strong muscles"), friction: v => (v < 1 ? "slippery" : "more grip"),
    };
    return [...(world.map ? [MAPS[world.map.map].label.toLowerCase()] : []), ...WORLD.filter(({ key, value }) => Math.abs(world[key] - value) > 1e-6)
      .map(({ key, label }) => (says[key] ? says[key](world[key]) : label.toLowerCase()))].join(" + ");
  }

  // The Try it button: plain ground and a hard world, twice, so that the second meeting can be seen. Brains keep changing,
  // so a quick hidden test picks the first world of this list in which the brain, as it was trained, clearly loses speed
  // without falling, and in which learning wins most of that back. If there is none, there is no button.
  const TRIES = [{ tilt: 9 }, { strength: 0.5 }, { tilt: 5, strength: 0.5 }, { load: 20, strength: 0.6 }, { tilt: 7, load: 20 }];
  const LOSS = 0.08, WON = 0.5;                     // m/s that must be lost, and the share of it that may be left after learning
  const TEST_TIME = 4;                              // milliseconds of each picture that the test may take
  const TOUR = [["plain", 30], ["", 45], ["plain again", 30], [" again", 45]];   // seconds, enough to notice the change and to learn
  const tests = new Map();                          // for each brain: { world } once it is known, null if there is none

  // The metres per second it stays behind in the last ten seconds, or null after a fall. It pauses often.
  function* loses(key, brain, world, learning, seconds) {
    let sum = 0;
    for (const seed of [71, 72]) {
      const sim = new BodySim(brain, { body: key, seed }), { tilt, ...rest } = world, ticks = Math.round(seconds / sim.cfg.dtTick), from = ticks - Math.round(10 / sim.cfg.dtTick);
      Object.assign(sim, rest, { floorTilt: tilt * Math.PI / 180, pushes: false, autoGetUp: false, learning });
      if (sim.engine?.habit) sim.engine.habit.normal = false;       // it needs no memories here
      Object.assign(sim.command, { speed: 1.2, turn: 0 });
      sim.reset(seed);
      let start = 0;
      for (let i = 0; i < ticks; i++) {
        if (i === from) start = sim.state.distance;
        sim.step();
        if (sim.state.down) return null;
        yield;
      }
      sum += 1.2 - (sim.state.distance - start) / 10;
    }
    return sum / 2;
  }

  function* findWorld(key, brain) {
    const { learned, ...born } = brain;
    for (const changes of TRIES) {
      const world = presetWorld(changes), before = yield* loses(key, born, world, false, 20);
      if (before === null || before < LOSS) continue;
      const after = yield* loses(key, born, world, true, 45);
      if (after !== null && Math.abs(after) < WON * before) return world;
    }
    return null;
  }

  // The brain you are training changes all the time; it is tried where the one it can start from is.
  const testedBrain = () => creature.brains[creature.brain === "yours" ? creature.best : creature.brain];

  function goOnTesting() {
    const brain = testedBrain();
    if (!brain || !canLearn()) return;
    const test = tests.get(brain) || { work: findWorld(creature.key, brain) };
    tests.set(brain, test);
    if (!test.work) return;
    for (const end = performance.now() + TEST_TIME; performance.now() < end;) {
      const { done, value } = test.work.next();
      if (!done) continue;
      test.work = null;
      test.world = value;
      refreshLearning();
      return;
    }
  }

  const tourWorld = step => (step % 2 ? { ...state.tour.world } : presetWorld({}));
  const tourName = step => (step % 2 ? worldLabel(state.tour.world) : "") + TOUR[step][0];
  const tourSees = () => JSON.stringify([state.world, state.command, creature.key, creature.brain, state.learning, state.compare]);

  function startTour() {
    const { world } = tests.get(testedBrain()) || {};
    if (!world) return;
    state.world = presetWorld({});
    state.command = { speed: 1.2, turn: 0 };
    state.paused = false;
    const key = creature.brain === "gen1" ? creature.best : creature.brain, brain = creature.brains[key] || lanes[0].weights, { learned, ...plain } = brain;
    creature.learnt[key] = { weights: brain, brain: learned ? plain : brain, meetings: {} };   // from the start, so that the learning can be seen
    lanes[0].passing = true;
    setLearning(true);
    state.tour = { world, step: -1, left: 0, life: lanes[0].life };
    refresh();
    state.tour.sees = tourSees();
  }

  // One tick of the tour. It waits until the brain knows plain ground, and ends when the visitor changes something.
  function followTour() {
    const { tour } = state, [lane] = lanes;
    if (!tour || tour.done) return;
    if (tour.sees !== tourSees() || tour.life !== lane.life) { state.tour = null; return; }
    if (tour.step < 0 && !lane.sim.learned.canRemember) return;
    if (tour.step >= 0 && (tour.left -= lane.cfg.dtTick) > 0) return;
    if (++tour.step === TOUR.length) { tour.done = true; return; }
    if (tour.step === 0 && state.speed < 2) state.speed = 2;
    tour.left = TOUR[tour.step][1];
    state.world = tourWorld(tour.step);
    refresh();
    tour.sees = tourSees();
  }

  const canLearn = () => Boolean(lanes[0]?.canLearn());

  function refreshLearning() {
    const able = canLearn();
    $("learning-box").hidden = $("tab-learn").hidden = !able;
    if (!able && state.tab === "learn") state.tab = "watch";
    const test = tests.get(testedBrain()), world = test?.world;
    $("try").hidden = Boolean(test) && !test.work && !world;
    $("try").disabled = !world;
    $("try-world").textContent = world ? `: ${worldLabel(world)}` : "";
    press("learning", value => (value === "on") === (state.learning && !state.compare));
    showLearning();
  }

  function setLearning(on) {
    state.learning = on;
    if (on) {
      state.herd = false;
      state.tab = "learn";
      if (state.compare) { state.compare = false; buildLanes(); }
      else restart();                               // it and its twin start together
    } else for (const lane of lanes) if (lane.twin()) { lane.herd = []; lane.showName(); }
  }

  function showLearning() {
    if (state.tab !== "learn" || !canLearn()) return;
    const [lane] = lanes, { sim, curve } = lane, twin = lane.twin(), { learned } = sim;
    const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
    const speed = value => value.toFixed(2).replace("-0.00", "0.00");
    const { tour } = state, { event, memories, current } = learned, fresh = event && sim.state.time - event.time < 6 && sim.state.time >= event.time;
    const ordered = Math.abs(sim.command.speed) >= 0.3;
    set("learn-state", state.compare ? "Off while two brains are compared." : !state.learning ? "Learning is off." : lane.replaying ? "Replay of the record."
      : fresh ? (event.type === "new" ? "This feels new: it opened a memory." : "It recognised this and took back what it had learned.")
      : !learned.canRemember ? "Getting ready: it is learning how plain ground feels." : learned.checking && learned.active ? "Something feels different."
      : learned.active ? "It is learning now." : sim.state.down ? "It pauses until it stands again." : !ordered ? "It pauses while it stands. Order it to walk." : "It pauses for a few seconds after a start, a new order or a fall.");
    set("lead", !tour ? "" : tour.done ? "The tour is over." : tour.step < 0 ? "The tour starts then."
      : `Tour ${tour.step + 1} of ${TOUR.length}: ${tourName(tour.step)}, ${Math.ceil(tour.left)} s.`);
    set("late", !learned.delay ? "" : `It has found out that its senses come ${learned.delay} ms late, and now acts ahead.`);
    set("make-late", state.world.sag > 0 ? "Senses on time again" : "Make its senses 0.08 s late");
    set("error-own", speed(learned.error));
    set("error-twin", twin ? speed(twin.learned.error) : "–");
    showMemories(memories, current, lane.meetings);
    $("forget").disabled = $("learned-save").disabled = !(learned.changed > 0 || learned.delay > 0 || memories.length > 1);
    $("learned-name").placeholder = learnedName();
    drawCurves(curve);
  }

  // A card for each memory: its name, how well it did at the first and the second meeting, and how far its synapses changed.
  function showMemories(memories, current, meetings) {
    const box = $("memories");
    while (box.children.length > memories.length) box.lastChild.remove();
    while (box.children.length < memories.length) {
      const card = document.createElement("li");
      card.innerHTML = `<b></b><span>1st time <i></i></span><span>2nd time <i></i></span><small></small>`;
      box.append(card);
    }
    box.classList.toggle("many", memories.length > 3);
    memories.forEach(({ id, name, changed }, n) => {
      const card = box.children[n], [title, first, second, note] = [card.querySelector("b"), ...card.querySelectorAll("i"), card.querySelector("small")];
      const met = meetings[id] || [], back = id === 0 ? 0 : 1, off = value => (value === undefined ? "–" : value.toFixed(2));
      const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
      if (id === current && !card.classList.contains("now")) box.scrollTop = card.offsetTop - box.offsetTop;
      card.classList.toggle("now", id === current);
      card.toggleAttribute("aria-current", id === current);
      put(title, name || "no name");
      put(first, id === 0 ? "in training" : off(met[0]));
      put(second, off(met[back]));
      put(note, `synapses ${(changed * 100).toFixed(1)}% changed`);
    });
  }

  // How much slower than ordered the learner and its twin feel, over the last minute
  function drawCurves(curve) {
    const canvas = $("error-chart");
    fitCanvas(canvas);
    const g = canvas.getContext("2d"), dpr = Math.min(window.devicePixelRatio || 1, 2), w = canvas.width / dpr, h = canvas.height / dpr;
    const left = 36, right = w - 8, top = 10, bottom = h - 22, step = 0.1;
    const values = curve.flatMap(([, a, b]) => [a, b]);
    const high = Math.max(2, Math.ceil(Math.max(0, ...values) / step)) * step, low = Math.min(-1, Math.floor(Math.min(0, ...values) / step)) * step;
    const from = curve[0]?.[0] || 0, to = Math.max(from + 20, curve.at(-1)?.[0] || 0);
    const X = x => left + (x - from) / (to - from) * (right - left), Y = y => bottom - (y - low) / (high - low) * (bottom - top);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.font = `500 12px ${colours.font}`;
    g.textBaseline = "middle";
    g.lineWidth = 1;
    const every = Math.max(1, Math.ceil((high - low) / step / 5));
    for (let n = Math.round(low / step); n <= Math.round(high / step); n++) {
      if (n % every) continue;
      const y = Y(n * step);
      g.strokeStyle = n ? "#1f2836" : "#66758a";
      g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
      g.fillStyle = "#9aa7b6";
      g.textAlign = "right";
      g.fillText((n * step).toFixed(1), left - 8, y);
    }
    g.fillStyle = "#9aa7b6";
    g.textBaseline = "alphabetic";
    g.fillText(`${Math.round(to)} s`, right, h - 4);
    g.textAlign = "left";
    g.fillText(`${Math.round(from)} s`, left, h - 4);
    g.fillText("0 = as fast as ordered", left + 6, Y(0) + 15);
    g.lineWidth = 2;
    g.lineJoin = "round";
    [[2, `hsl(${TWIN_HUE} 100% 61%)`], [1, colours.hidden]].forEach(([n, colour]) => {
      g.strokeStyle = colour;
      g.beginPath();
      for (const point of curve) g.lineTo(X(point[0]), Y(point[n]));
      g.stroke();
    });
    const last = curve.at(-1);
    canvas.setAttribute("aria-label", last ? `After ${last[0].toFixed(0)} seconds the learning body is ${last[1].toFixed(2)} metres per second too slow, its twin ${last[2].toFixed(2)}` : "No curves yet");
  }

  function sayLearned(text, isError = false) {
    $("learned-note").textContent = text;
    $("learned-note").classList.toggle("error", isError);
  }

  const learnedName = () => {
    const names = lanes[0].sim.learned.memories.map(({ name }) => name).filter(name => name && name !== "plain");
    return `${creature.label}, knows ${names.length > 3 ? `${names.length} worlds` : names.join(", ") || "plain ground"}`;
  };

  // A learned brain is saved without a training: it is the trained brain and the small change it made to itself.
  async function saveLearned() {
    const [lane] = lanes, name = $("learned-name").value.trim() || learnedName(), { changed, delay, memories } = lane.sim.learned;
    if (!(changed > 0) && !(delay > 0) && memories.length < 2) return;
    const { generation, lived, ...brain } = lane.sim.learnedBrain();
    const text = JSON.stringify({ app: APP, version: 1, body: creature.key, kind: "learned", name, changed, generation: lane.generation || 0, meetings: lane.meetings, brain });
    try {
      if (!hasList() && !await openStore()) throw new Error();
      await writeEntry({ id: newId(), creature: creature.key, name, savedAt: Date.now(), learned: changed, memories: memories.map(m => m.name) }, text);
      $("learned-name").value = "";
      sayLearned(`Saved “${name}” in My brains.`);
    } catch { sayLearned("This browser could not save it.", true); }
  }

  // Reads a saved learned brain, or answers null if the text is something else.
  function readLearned(text) {
    let saved = null;
    try { saved = JSON.parse(text); } catch { return null; }
    if (saved?.app !== APP || saved.kind !== "learned") return null;
    const owner = creatures.find(c => c.key === saved.body);
    if (!owner) throw new Error("belongs to an unknown creature");
    try {
      const probe = new BodySim(null, { body: owner.key }), { learned, ...born } = saved.brain, check = ok => { if (!ok) throw new Error(); };
      const numbers = (list, length) => Array.isArray(list) && list.length === length && list.every(Number.isFinite);
      probe.setBrain(born);
      check(probe.canLearn);
      if (Array.isArray(learned)) check(numbers(learned, 2));       // saved before there were memories
      else {
        const feels = probe.cfg.angles?.length ?? learned.memories[0].feel.length;
        check(learned.memories.length > 0 && learned.memories.length <= 12 && learned.memories.some(m => m.id === learned.current));
        for (const m of learned.memories) check(Number.isInteger(m.id) && m.id >= 0 && numbers(m.gain, 2) && numbers(m.feel, feels) && Number.isFinite(m.seconds) && Number.isInteger(m.visits) && typeof m.name === "string" && m.name.length <= 80);
      }
      probe.setBrain(saved.brain);
      for (const list of Object.values(saved.brain)) {
        if (typeof list === "string" && list.length >= 40 && !new Float32Array(Uint8Array.from(atob(list), c => c.charCodeAt(0)).buffer).every(Number.isFinite)) throw new Error();
      }
    } catch { throw new Error("was made for an older body or is damaged, so it cannot be opened here"); }
    const meetings = Object.fromEntries(Object.entries(saved.meetings || {}).map(([id, met]) => [id, (Array.isArray(met) ? met : []).filter(Number.isFinite)]));
    const names = saved.brain.learned.memories?.map(m => m.name);
    return { owner, brain: saved.brain, generation: Number(saved.generation) || 0, learned: Number(saved.changed) || 0, meetings, names };
  }

  // One sentence about the creature and where its brain comes from
  function refreshBlurb() {
    const story = lanes.length > 1 ? `Left brain: ${origin(lanes[0])}. Right brain: ${origin(lanes[1])}.`
      : `Its brain has ${count(lanes[0].cfg.nHidden + lanes[0].cfg.nMotor)} spiking neurons (${lanes[0].cfg.nHidden} inner), ${origin(lanes[0])}.`;
    $("blurb").textContent = `${creature.blurb} ${story}`;
  }

  // How the brain on stage came to be
  function origin({ brain, generation }) {
    if (brain === "saved" && creature.brains.saved.lived) return "saved by you after it learned while it lived";
    if (brain === "saved") return `saved by you after ${count(generation)} generation${generation === 1 ? "" : "s"}`;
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
    press("mouse", value => value === state.mouse);
    $("kick-hint").textContent = state.mouse === "grab" ? (touch ? "Set Mouse to Kick to tap it." : "Or press K.") : touch ? "Or tap the body where you want." : "Or press K, or click the body.";
    for (const { root } of lanes) root.querySelector(".view-hint").textContent = `${state.mouse === "grab" ? "Drag the body to hold, lift or throw it. " : ""}Drag the background to look around${state.mouse === "grab" ? "" : ", scroll or pinch to zoom"}`;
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
    sayLearned("");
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
    fillButtons("brains", [...ready.map(key => [key, nameOf(key)]), ["yours", "Your brain"], ...(creature.brains.saved ? [["saved", creature.savedName]] : [])]);
    fillButtons("origins", [["random", "Random"], ...trainable.map(key => [key, key === "notax" ? "Free spikes" : nameOf(key)])]);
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
  const TRAINING = "Training. Saved in this browser as you go.";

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
      trainer, startedFrom, newest, dist, families, top: [], events: [], stages: [], byWorld: {}, keptAt: 0, look: "newest", tested: dist.at(-1)?.y || 0, waiting: false,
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
      const place = (typeof info.world === "string" && info.world) || trainingIn(), stage = train.stages.at(-1);
      if (stage?.name === place) stage.to = info.generation;
      else train.stages.push({ name: place, from: info.generation, to: info.generation });
      train.pace = [...train.pace, info.ms].slice(-10);
      train.rate.push(ratePoint(info));
      train.changed = train.redraw = true;
      if (train.showNext) {
        train.showNext = false;
        say("train-note", TRAINING);
        showBrain("yours");
        refresh();
      } else refreshTraining();
      if (performance.now() - train.savedAt > Math.max(SAVE_EVERY * 1000, train.saving * 100)) autosave();
    };
    trainer.onTest = ({ generation, dist: y, distSe, byWorld }) => {
      if (trainer !== train.trainer) return;
      train.dist.push({ x: generation, y, spread: distSe });
      train.tested = y;
      for (const { name, dist } of byWorld || [{ name: trainingIn(), dist: y }]) {
        train.byWorld[name] = { now: dist, best: Math.max(dist, train.byWorld[name]?.best ?? dist) };
      }
      if (train.dist.length > MAX_POINTS) train.dist = train.dist.filter((_, i) => i % 2 === 0 || i > MAX_POINTS / 2);
      train.changed = train.redraw = true;
      refreshTraining();
    };
    trainer.onError = message => say("train-note", message, true);
  }

  function newTrainer() {
    const seed = Math.floor(Math.random() * 2 ** 31);
    useTrainer(new BodyTrainer({ body: creature.key, from: creature.brains[train.origin] || "random", seed, spikeCost: creature.price, ...train.settings }), train.origin, null);
    applyTrainWorld();
  }

  function startTraining() {
    if (!creature.restored) return;                 // the last training is still being looked for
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
    const { trainer, startedFrom, newest, dist, families, top, events, stages, byWorld, world, keptAt } = train;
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
      app: APP, version: 1, body: creature.key, startedFrom, families, top, events, stages, byWorld, world, keptAt, price: creature.price, newest, training,
      dist: thin(dist, rows).map(p => [p.x, short(p.y), short(p.spread)]),
    });
  }

  // Shrinks the saved parents to the fittest few; the next generation grows from them to full size.
  function keepBest(training, few) {
    const { fitness } = training, order = fitness.map((_, i) => i).sort((a, b) => fitness[b] - fitness[a]).slice(0, few);
    const bytes = atob(training.genomes), size = bytes.length / fitness.length;
    training.genomes = btoa(order.map(i => bytes.slice(i * size, (i + 1) * size)).join(""));
    for (const key of ["fitness", "sigma", "families", "dist", "upright"]) if (training[key]) training[key] = order.map(i => training[key][i]);
  }

  /* ---------- the store: a database in this browser, because trained brains are too large for simple storage ---------- */

  // Two tables: "list" holds what My brains shows, "data" the full text of each save. Both change together or not at all.
  const kept = { db: null, list: [], ready: null };
  const DB_WAIT = 6000;     // milliseconds; a browser that does not answer must not stop the page

  const inTime = promise => new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("no answer")), DB_WAIT);
    promise.then(resolve, reject).finally(() => clearTimeout(late));
  });

  const connect = () => inTime(new Promise((resolve, reject) => {
    const request = indexedDB.open("echospike", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("list", { keyPath: "id" });
      request.result.createObjectStore("data");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(request.error);
  }));

  function openStore() {
    kept.ready ||= (async () => {
      try {
        kept.db = await connect();
        await adoptOldSaves();
        kept.list = await ask("list", "readonly", tables => tables.list.getAll());
        return true;
      } catch {
        kept.db?.close();
        kept.db = null;
        return false;
      }
    })();
    return kept.ready;
  }

  // Runs one transaction and answers only when it is really on the disk. The explicit commit lets the browser finish
  // it even if the page is closed meanwhile; without it, Safari can keep the database locked for the next visit.
  async function ask(tables, how, work) {
    kept.db ||= kept.closed ? await connect() : null;
    if (!kept.db) throw new Error("no database");
    return inTime(new Promise((resolve, reject) => {
      const names = [].concat(tables), change = kept.db.transaction(names, how);
      const request = work(Object.fromEntries(names.map(name => [name, change.objectStore(name)])));
      change.oncomplete = () => resolve(request?.result);
      change.onerror = change.onabort = () => reject(change.error);
      change.commit?.();
    }));
  }

  // A page that is left lets go of the database. It opens again if the page comes back.
  function letGo() {
    if (!kept.db) return;
    kept.db.close();
    kept.db = null;
    kept.closed = true;
  }

  const hasList = () => Boolean(kept.db || kept.closed);
  const readData = id => ask("data", "readonly", tables => tables.data.get(id));

  async function writeEntry(entry, text) {
    await ask(["list", "data"], "readwrite", tables => { tables.list.put(entry); if (text !== undefined) tables.data.put(text, entry.id); });
    kept.list = [...kept.list.filter(({ id }) => id !== entry.id), entry];
    if (!entry.auto) showKept();
  }

  // Saves from before My brains live in localStorage. Each is copied once, read back and compared. The original stays where it is.
  async function adoptOldSaves() {
    const known = new Set(await ask("list", "readonly", tables => tables.list.getAllKeys()));
    for (const { key, label } of creatures) {
      for (const source of [STORE(key), `${STORE(key)}.older`]) {
        let text = null;
        try { text = localStorage.getItem(source); } catch { /* storage is switched off */ }
        if (!text) continue;
        let hash = text.length;
        for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
        const id = `old/${key}/${hash >>> 0}`;
        if (known.has(id)) continue;
        let about = {}, fits = true;
        try { about = describe(JSON.parse(text)); } catch { /* kept all the same, as it is */ }
        try { readSnapshot(text).trainer.dispose(); } catch { fits = false; }
        const entry = { ...about, id, source, unread: !fits, creature: key, name: `${label} from ${fits ? "before" : "an older body"}`, savedAt: Date.now() };
        await ask(["list", "data"], "readwrite", tables => { tables.list.put(entry); tables.data.put(text, id); });
        known.add(id);
        if (await readData(id) !== text) throw new Error("the copy differs");
      }
    }
  }

  // What the list shows of a save
  const describe = ({ newest, stages, byWorld, startedFrom }) =>
    ({ generation: newest?.generation || 0, stages: stages || [], byWorld: byWorld || {}, startedFrom: startedFrom || "random" });

  // Large brains keep their best parents only; the next generation grows from them to full size.
  const formOf = () => (creature.cfg.nHidden > 100 || train.newest.brain.nHidden > 100 ? { parents: 12, milestones: 8, rows: 1000 } : {});

  // Without a database the best parents are squeezed into localStorage, about five million characters for everything.
  const SAVE_LIMIT = 900_000;
  const FORMS = [{ milestones: 12, rows: 500 }, { parents: 60, milestones: 12, rows: 500 }, { parents: 30, milestones: 8, rows: 300 },
    { parents: 12, milestones: 4, rows: 200 }, { parents: 6, milestones: 0, rows: 100 }, { parents: 3, milestones: 0, rows: 100 }];

  function saveSmall() {
    if (train.unread) return say("file-note", "This browser keeps no list here, and an older save is in the way. Use Save to file.", true);
    for (const form of FORMS) {
      const text = snapshot(form);
      if (text.length > SAVE_LIMIT && form !== FORMS.at(-1)) continue;
      try {
        localStorage.setItem(STORE(creature.key), text);
        train.changed = false;
        return say("file-note", form.parents ? `Saved in this browser, shortened to the best ${form.parents} brains.` : "Saved in this browser.");
      } catch { /* full: try a shorter form */ }
    }
    say("file-note", "It does not fit in this browser. Use Save to file.", true);
  }

  async function autosave() {
    if (!train.newest || !train.changed || !creature.restored) return;
    const own = train, { key, label } = creature, started = performance.now();
    own.savedAt = started;
    if (!hasList()) return saveSmall();
    const text = snapshot(formOf());
    own.saving = performance.now() - started;
    own.changed = false;
    try {
      await writeEntry({ ...describe(own), id: `auto/${key}`, auto: true, creature: key, name: label, savedAt: Date.now() }, text);
    } catch {
      own.changed = true;
      if (own === train) say("train-note", "This browser could not save the training. Use Save to file in My brains.", true);
    }
  }

  // Reads a saved text completely before anything changes. Throws a reason that fits after the name of the save.
  function readSnapshot(text) {
    let saved = null;
    try { saved = JSON.parse(text); } catch { /* reported below */ }
    if (saved?.app !== APP) throw new Error("is not a saved Walk brain");
    const owner = creatures.find(c => c.key === saved.body);
    if (!owner) throw new Error("belongs to an unknown creature");
    try {
      const { newest, training, dist, families } = saved;
      const numbers = row => row.every(Number.isFinite), isText = value => typeof value === "string";
      const probe = new BodySim(null, { body: owner.key });
      const check = ok => { if (!ok) throw new Error(); };
      for (const m of [newest, ...training.milestones, ...(training.best ? [training.best] : [])]) {
        probe.setBrain(m.brain);                  // throws if a weight list has the wrong length
        check(m.brain && m.generation > 0 && Object.values(m.brain).every(w => typeof w !== "string" || w.length < 40
          || new Float32Array(Uint8Array.from(atob(w), c => c.charCodeAt(0)).buffer).every(Number.isFinite)));
      }
      check(typeof training.genomes === "string" && training.history.every(row => numbers([row.generation, row.rateMean])));
      check(dist.every(row => row.length === 3 && numbers(row)));
      check(!families || families.list.every(f => numbers([f.hue, f.share])));
      const { world } = saved, known = key => key === "own" || PRESETS.some(([k]) => k === key);
      const trainer = new BodyTrainer({ body: owner.key, from: training });
      return {
        owner, newest, families: families || null, trainer,
        startedFrom: owner.ready.includes(saved.startedFrom) ? saved.startedFrom : "random",
        dist: dist.map(([x, y, spread]) => ({ x, y, spread })),
        price: saved.price >= 0 && saved.price <= owner.cfg.spikeCost * 4 ? saved.price : owner.price,
        more: {
          settings: {}, keptAt: Number(saved.keptAt) || 0,
          top: (saved.top || []).filter(t => isText(t.name) && numbers([t.dist, t.family?.hue])),
          events: (saved.events || []).filter(e => isText(e.text) && Number.isFinite(e.generation)),
          stages: (saved.stages || trainer.stages || []).map(({ name, from, to }) => ({ name, from, to })).filter(s => isText(s.name) && numbers([s.from, s.to])),
          byWorld: Object.fromEntries(Object.entries(saved.byWorld || {}).filter(([, w]) => numbers([w.now, w.best]))),
          world: known(world?.key) ? { key: world.key, own: world.own || null, mix: (world.mix || []).filter(known) } : { key: "normal", own: null, mix: [] },
        },
      };
    } catch { throw new Error("was made for an older body or is damaged, so it cannot be opened here"); }
  }

  // Puts a read save in the place of the current training of the creature on screen.
  function useSnapshot({ trainer, startedFrom, newest, dist, families, price, more }) {
    useTrainer(trainer, startedFrom, newest, dist, families);
    Object.assign(train, more, { origin: startedFrom });
    creature.price = price;
    applyTrainWorld();
  }

  // Bring back a creature's training the first time it comes on screen. The ready-made walker stays on stage.
  async function restoreTraining() {
    if (creature.restored || creature.restoring) return;
    const own = creature;
    own.restoring = true;
    say("train-note", "Looking for your last training…");
    const ok = await openStore();
    let text = null, name = "";
    try {
      if (ok) {
        const old = kept.list.filter(e => e.creature === own.key && e.id.startsWith("old/") && !e.source?.endsWith(".older")).sort((a, b) => b.savedAt - a.savedAt)[0];
        const entry = kept.list.find(e => e.id === `auto/${own.key}`) || old;
        if (entry) text = await readData(entry.id);
      } else text = localStorage.getItem(STORE(own.key));
    } catch { /* told below */ name = "unread"; }
    own.restoring = false;
    if (own !== creature) return;                   // it is read again when this creature comes back
    own.restored = true;
    say("train-note", "");
    try {
      if (name) throw new Error();
      if (text) {
        const save = readSnapshot(text);
        useSnapshot(save);
        say("train-note", `Restored generation ${count(madeSoFar())} from your last visit. Training is paused.`);
      }
    } catch {
      train.unread = true;
      say("train-note", ok ? "Your last training was made for an older body. It is kept in My brains." : "Your last training could not be opened. It was left untouched.", true);
      if (ok && text) await putAside(own, text);
    }
    fillCreature();
    showKept();
    refresh();
  }

  // An automatic save that this version cannot open moves to the list before a new one takes its place.
  async function putAside({ key, label }, text) {
    if (!kept.list.some(e => e.id === `auto/${key}`)) return;       // an old save is in the list already
    let about = {};
    try { about = describe(JSON.parse(text)); } catch { /* kept as it is */ }
    try { await writeEntry({ ...about, id: newId(), creature: key, unread: true, name: `${label} from an older body`, savedAt: Date.now() }, text); }
    catch { creature.restored = false; }            // no copy, so nothing may overwrite it
  }

  /* ---------- My brains ---------- */

  const newId = () => `kept/${Date.now()}/${Math.random().toString(36).slice(2, 8)}`;
  const usualName = () => {
    const last = train.stages.at(-1)?.name;
    return `${creature.label}${last ? `, ${last}` : ""}, generation ${count(madeSoFar())}`;
  };

  // Puts the current training into the list. Answers whether it is safe there.
  async function keepBrain(name = usualName()) {
    if (!train.newest) return true;
    if (!hasList()) { say("file-note", "This browser does not allow a list of brains here. Use Save to file.", true); return false; }
    const own = train, generation = madeSoFar(), before = own.keptAt;
    own.keptAt = generation;
    const text = snapshot(formOf());
    try {
      await writeEntry({ ...describe(own), id: newId(), creature: creature.key, name, savedAt: Date.now() }, text);
      say("file-note", `Saved “${name}”.`);
      own.changed = true;
      return true;
    } catch {
      own.keptAt = before;
      say("file-note", "This browser could not save it. Use Save to file.", true);
      return false;
    }
  }

  // Before another brain takes its place, a training that is not in the list yet goes there by itself.
  const keepIfNew = async () => !train.newest || train.keptAt === madeSoFar() || keepBrain();

  async function showSaved(entry, how) {
    try {
      const text = await readData(entry.id), lived = readLearned(text), save = lived || readSnapshot(text);
      if (save.owner !== creature) {
        showCreature(save.owner.key);
        while (creature.restoring) await new Promise(next => setTimeout(next, 30));
        if (save.owner !== creature) return;
      }
      if (how === "watch") {
        creature.brains.saved = lived ? { ...lived.brain, generation: lived.generation, lived: true } : { ...save.newest.brain, generation: save.newest.generation };
        if (lived) creature.learnt.saved = { weights: creature.brains.saved, brain: creature.brains.saved, meetings: lived.meetings };
        for (const lane of made) if (lane.key === "saved") lane.passing = true;   // what is on stage does not belong to this brain
        creature.savedName = entry.name;
        delete creature.records.saved;
        save.trainer?.dispose();
        fillCreature();
        state.compare = false;
        showBrain("saved");
      } else {
        train.trainer?.pause();
        if (!await keepIfNew()) return;
        useSnapshot(save);
        train.keptAt = madeSoFar();
        train.changed = true;
        autosave();
        say("train-note", `“${entry.name}” is ready. Choose where to train it next.`);
        state.tab = "train";
        delete creature.records.yours;
        state.compare = false;
        showBrain("yours");
      }
      refresh();
    } catch (error) { say("file-note", `“${entry.name}” ${error.message || "could not be read"}. It is still in the list.`, true); }
  }

  async function copyEntry(entry) {
    await writeEntry({ ...entry, id: newId(), name: `${entry.name} copy`, savedAt: Date.now() }, await readData(entry.id));
  }

  async function dropEntry(entry) {
    await ask(["list", "data"], "readwrite", tables => { tables.list.delete(entry.id); tables.data.delete(entry.id); });
    // The original of an old save goes with it, or it would come back.
    if (entry.id.startsWith("old/")) localStorage.removeItem(entry.source || STORE(entry.creature));
    kept.list = kept.list.filter(e => e !== entry);
    showKept();
  }

  function saveFile(text, { creature: key, name }) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    link.download = `echospike-${key}-${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    say("file-note", `Saved “${name}” to a file.`);
  }

  // A file joins the list; the current training goes on.
  async function loadFile(file) {
    try {
      const text = await file.text(), name = file.name.replace(/\.json$/i, "").replace(/^echospike-/, ""), lived = readLearned(text);
      if (lived) {
        if (!hasList()) throw new Error("needs My brains, which this browser does not allow here");
        await writeEntry({ id: newId(), creature: lived.owner.key, name, savedAt: Date.now(), learned: lived.learned, memories: lived.names }, text);
        say("file-note", `Added “${name}”. Press Watch to see it.`);
        return;
      }
      const save = readSnapshot(text);
      save.trainer.dispose();
      if (hasList()) {
        await writeEntry({ ...describe(JSON.parse(text)), id: newId(), creature: save.owner.key, name, savedAt: Date.now() }, text);
        say("file-note", `Added “${name}”. Press Train on to go on with it.`);
      } else if (save.owner !== creature) throw new Error(`belongs to ${save.owner.label}. Choose ${save.owner.label} first`);
      else {
        useSnapshot(readSnapshot(text));
        say("file-note", `Loaded generation ${count(madeSoFar())}.`);
        showBrain("yours");
        refresh();
      }
    } catch (error) { say("file-note", `${file.name} ${error.message}. Nothing was changed.`, true); }
  }

  const stageText = stages => stages.map(({ name, from, to }) => `${name} ${from === to ? from : `${count(from)}–${count(to)}`}`).join(", then ");

  function showKept() {
    const make = (tag, text = "", className = "") => Object.assign(document.createElement(tag), { textContent: text, className });
    const link = (text, act) => {
      const button = make("button", text, "link");
      button.type = "button";
      button.addEventListener("click", () => Promise.resolve(act(button)).catch(() => say("file-note", "This browser could not do that. Nothing was lost.", true)));
      return button;
    };
    const entries = kept.list.filter(e => !e.auto).sort((a, b) => b.savedAt - a.savedAt);
    $("kept").replaceChildren(...entries.map(entry => {
      const row = make("li"), title = make("div", "", "title"), does = make("div", "", "does"), owner = creatures.find(c => c.key === entry.creature);
      const { generation = 0, stages = [], byWorld = {} } = entry, name = make("span", entry.name);
      title.append(name, make("small", `${owner?.label || entry.creature}, ${new Date(entry.savedAt).toLocaleDateString("en", { day: "numeric", month: "short" })}`));
      const story = make("p", entry.learned !== undefined ? `Learned while it lived${entry.memories?.length > 1 ? `. Memories: ${entry.memories.join(", ")}` : `: synapses changed by ${(entry.learned * 100).toFixed(1)}%`}` : `${count(generation)} generation${generation === 1 ? "" : "s"}${stages.length ? `: ${stageText(stages)}` : ""}${entry.unread ? ". It does not fit today's body, so it can only be kept." : ""}`);
      const metres = make("p", "", "metres-in");
      for (const [world, { now }] of Object.entries(byWorld)) {
        const cell = make("span", `${world} `);
        cell.append(make("b", `${now.toFixed(1)} m`));
        metres.append(cell);
      }
      let armed = 0;
      does.append(
        // A brain of an older body can only be kept, as a file or here.
        ...(entry.unread ? [] : [link("Watch", () => showSaved(entry, "watch")), ...(entry.learned === undefined ? [link("Train on", () => showSaved(entry, "train"))] : []), link("Copy", () => copyEntry(entry))]),
        link("Rename", () => {
          const input = make("input");
          Object.assign(input, { type: "text", value: entry.name, maxLength: 60, ariaLabel: "New name" });
          const done = keep => {
            if (!input.isConnected) return;
            const text = input.value.trim();
            if (keep && text && text !== entry.name) writeEntry({ ...entry, name: text }).catch(showKept);
            else showKept();
          };
          input.addEventListener("keydown", event => { if (event.key === "Enter") done(true); else if (event.key === "Escape") done(false); });
          input.addEventListener("blur", () => done(true));
          name.replaceWith(input);
          input.select();
        }),
        link("Delete", button => {
          if (armed) { clearTimeout(armed); return dropEntry(entry); }
          button.textContent = "Delete for good?";
          button.classList.add("armed");
          armed = setTimeout(() => { armed = 0; button.textContent = "Delete"; button.classList.remove("armed"); }, 5000);
          return null;
        }),
        link("Save to file", async () => saveFile(await readData(entry.id), entry)));
      row.append(title, story);
      if (metres.childNodes.length) row.append(metres);
      row.append(does);
      return row;
    }));
    if (!entries.length) $("kept").append(make("li", !hasList() && creature.restored ? "This browser does not allow a list of brains here. Use Save to file." : "Nothing saved yet. Save a brain as often as you like, then train any of them on in another world.", "hint"));
  }

  /* ---------- the world it trains in ---------- */

  // The names of the settings differ a little between a body on stage and a training
  function trainingWorld(key) {
    const { tilt, load, map, ...rest } = key === "own" ? train.world.own || state.world : presetWorld(PRESETS.find(([k]) => k === key)[2]);
    return { ...rest, ...(MAPS && { map: map ? { ...BodySim.mapOf(map), seed: null } : null }), ...(load === undefined ? {} : { cargo: load }), floorTilt: tilt * Math.PI / 180, name: worldName(key) };
  }

  function applyTrainWorld() {
    const { trainer, world } = train;
    if (!trainer || !canTrainIn) return;
    const mixed = world.mix.length > 1;
    trainer.worlds = mixed ? world.mix.map(key => ({ name: worldName(key), share: 1 / world.mix.length, world: trainingWorld(key) })) : null;
    trainer.world = trainingWorld(world.mix[0] || world.key);
  }

  // One world replaces the last one. While Mix is on, a press adds a world or takes it out.
  function trainIn(key) {
    const { world } = train;
    if (key === "own") world.own = { ...state.world };
    if (world.mix.length) {
      const rest = world.mix.filter(k => k !== key);
      if (rest.length === world.mix.length) world.mix = [...world.mix, key];
      else if (rest.length) world.mix = rest;
    } else world.key = key;
    applyTrainWorld();
    train.changed = true;
  }

  function toggleMix() {
    const { world, byWorld } = train;
    if (world.mix.length) { world.key = world.mix.at(-1); world.mix = []; }
    else {
      const seen = [...PRESETS.map(([key]) => key), "own"].filter(key => worldName(key) in byWorld);
      world.mix = [...new Set([...seen, world.key])];   // what it has learned so far stays in
    }
    applyTrainWorld();
    train.changed = true;
  }

  const trainingIn = () => (train.world.mix.length ? (train.world.mix.length > 1 ? "Mix" : worldName(train.world.mix[0])) : worldName(train.world.key));

  function refreshTrainWorld() {
    $("train-in-box").hidden = !canTrainIn;
    const { mix, key, own } = train.world, active = mix.length ? mix : [key];
    press("train-in", value => active.includes(value));
    $("mix").setAttribute("aria-pressed", mix.length > 0);
    $("train-in-hint").textContent = mix.length === 1 ? "Press more worlds to mix them." : mix.length ? "It meets all of these in turn, to keep its old skills."
      : trainingWorld(key).map ? "Every try gets a new map." : key === "own" ? "It is set with the sliders of the World tab." : train.newest ? "Change it any time, the brains stay. The stage keeps its own world." : "";
    const names = Object.keys(train.byWorld), table = $("worlds"), cell = (tag, text, className = "") => Object.assign(document.createElement(tag), { textContent: text, className });
    const row = (first, texts, className = "") => { const tr = cell("tr", "", className); tr.append(cell("th", first), ...texts); return tr; };
    table.replaceChildren(...(names.length ? [
      row("Tested in", names.map(name => cell("th", name, active.some(k => worldName(k) === name) ? "now" : ""))),
      row("Metres now", names.map(name => cell("td", train.byWorld[name].now.toFixed(1)))),
      row("Best so far", names.map(name => cell("td", train.byWorld[name].best.toFixed(1))), "less"),
    ] : []));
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
      panel(name).hidden = !on;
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
    $("start-over").disabled = $("keep").disabled = $("save-file").disabled = $("keep-now").disabled = !generation;
    $("train-toggle").disabled = !creature.restored;
    if (document.activeElement !== $("keep-name")) $("keep-name").placeholder = generation ? usualName() : "Train a brain first";
    refreshTrainWorld();
    $("dist-now").textContent = dist.length ? `${dist.at(-1).y.toFixed(1)} m` : "";
    $("dist-best").textContent = dist.length ? `longest ${longest().y.toFixed(1)} m` : "";
    const hertz = rate.length ? rate.at(-1).y.toFixed(0) : "";
    $("rate-now").innerHTML = hertz ? `${hertz} <small>/s</small>` : "–";
    $("rate-last").textContent = hertz ? `${hertz} per second` : "";
    showTraining.forEach(show => show());
    if (!trainer && !$("train-note").textContent) say("train-note", "Evolve your own walker, for as long as you like.");
    if (generation && !running && train.origin !== train.startedFrom) {
      say("train-note", `Press Start over to begin again from “${train.origin === "random" ? "Random" : nameOf(train.origin)}”.`);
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
    const bands = train.stages.length > 1 || (train.stages[0] && train.stages[0].name !== "Normal") ? train.stages : [];
    if (state.tab === "train") {
      drawChart($(chart), dist, { ...shared, colour: colours.food, floor: 2, parts: 4, bands,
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
    document.getElementById("body-lane").content.querySelector(".lying").textContent = "Down. Tap Get up.";
  }
  fillButtons("presets", PRESETS);
  fillButtons("train-in", [...PRESETS.map(([key, name]) => [key, name]), ["own", OWN]]);
  const showSliders = [
    slider("strength", () => state.strength, value => { state.strength = value; }, () => 0.4),
    ...WORLD.map(setting => addSlider("world-sliders", setting, () => state.world[setting.key],
      value => {
        state.world[setting.key] = value;
        keepOwn();
      }, () => setting.value)),
    ...Object.entries(MAPS || {}).flatMap(([name, { settings }]) => settings.map(setting => {
      const [min, usual, max] = BodySim.maps[name][setting.key], now = () => [draft, state.world.map].find(map => map?.map === name)?.[setting.key] ?? usual;
      return addSlider(`map-${name}`, { ...setting, min, max }, now, value => { draft = { ...(draft || state.world.map), [setting.key]: value }; }, () => usual);
    })),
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
  const flip = () => lanes.forEach(lane => { if (lane.freeToFlip()) lane.act("flip"); });
  choose("cameras", value => {
    state.camera = value;
    for (const { view } of lanes) Object.assign(view, { yawTo: 0.52, pitchTo: 0.21 });   // undo what the visitor turned
    try { localStorage.setItem(CAMERA, value); } catch { /* it works, but is not remembered */ }
  });
  choose("mouse", value => {
    state.mouse = value;
    lanes.forEach(lane => lane.drop());
    try { localStorage.setItem(MOUSE, value); } catch { /* it works, but is not remembered */ }
  });
  const dropAll = () => lanes.forEach(lane => lane.drop());
  addEventListener("blur", dropAll);
  document.addEventListener("visibilitychange", dropAll);
  choose("auto-getup", value => {
    state.autoGetUp = value === "on";
    try { localStorage.setItem(GET_UP, value); } catch { /* it works, but is not remembered */ }
  });
  choose("presets", value => {
    const changes = PRESETS.find(([key]) => key === value)[2], world = presetWorld(changes);
    if (!inWorld(changes)) state.world = { ...world, ...(MAPS && { map: mapped(world.map) }) };
  });
  if (MAPS) {
    $("map-box").hidden = false;
    fillButtons("maps", [["flat", "Flat"], ...Object.entries(MAPS).map(([key, { label }]) => [key, label])]);
    choose("maps", value => { if (value !== (state.world.map?.map || "flat")) setMap(value === "flat" ? null : mapped(value)); });
    $("new-map").addEventListener("click", () => { setMap(mapped(state.world.map)); refresh(); });
    for (const name of Object.keys(MAPS)) $(`map-${name}`).addEventListener("change", () => { if (draft) { setMap(draft); refresh(); } });
    $("map-code").addEventListener("change", pasteMap);
    $("map-code").addEventListener("focus", event => event.target.select());
  }
  $("reset").addEventListener("click", () => { state.world = presetWorld({}); refresh(); });
  $("make-late").addEventListener("click", () => { state.world = { ...state.world, sag: state.world.sag > 0 ? 0 : 0.08 }; refresh(); });
  $("run-herd").addEventListener("click", () => {
    state.herd = !(state.herd && creature.brain === "yours" && !state.compare);
    if (state.herd) { state.compare = false; state.learning = false; train.look = "newest"; }
    showBrain("yours");
    refresh();
  });
  choose("train-in", trainIn);
  if (EchoLook) {
    EchoLook.fillPanel($("look-panel"));
    EchoLook.onChange(look => { for (const { view } of made) view.look = look; });
  }
  choose("learning", value => { if ((value === "on") !== (state.learning && !state.compare)) setLearning(value === "on"); });
  $("try").addEventListener("click", startTour);
  $("forget").addEventListener("click", () => { lanes[0].act("forget"); lanes[0].meetings = {}; state.tour = null; sayLearned(""); refresh(); });
  $("learned-form").addEventListener("submit", event => { event.preventDefault(); saveLearned(); });
  $("mix").addEventListener("click", () => { toggleMix(); refresh(); });
  choose("tools", tool => { state.tool = state.tool === tool ? null : tool; });
  $("clear").addEventListener("click", () => {
    state.placed = [];
    for (const key of ["clutter", "stairs"]) if (key in state.world) state.world[key] = 0;
    lanes.forEach(lane => { lane.applyWorld(); lane.act("clear"); });
    refresh();
  });
  $("keep").addEventListener("click", async () => { if (await keepBrain()) say("train-note", `Saved as “${usualName()}” in My brains.`); refresh(); });
  $("keep-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (await keepBrain($("keep-name").value.trim() || undefined)) $("keep-name").value = "";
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
    else if (event.key.toLowerCase() === "f" && !event.repeat) flip();
    else if (event.key in TURN_KEYS && commandable()) { event.preventDefault(); steer(TURN_KEYS[event.key]); }
    else if (button && (event.key === "Enter" || event.code === "Space")) steer(Number(button.dataset.turn));
  });
  document.addEventListener("keyup", () => { if (state.command?.turn) steer(0); });
  $("flip").addEventListener("click", flip);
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
  // With a list, the old training goes there first. Without one, a second click is needed.
  onSecondClick($("start-over"), () => (hasList() ? 0 : madeSoFar()), async () => {
    train.trainer?.pause();
    if (hasList() && !await keepIfNew()) return;
    const { world } = train;
    newTrainer();
    say("file-note", "");
    train.world = world;
    delete creature.records.yours;
    if (creature.brain === "yours") showBrain(creature.first);   // the old brain is gone until the first new generation is done
    startTraining();
    refresh();
  });
  $("save-file").addEventListener("click", () => saveFile(snapshot(formOf()), { creature: creature.key, name: $("keep-name").value.trim() || usualName() }));
  onSecondClick($("load-file"), () => (hasList() ? 0 : madeSoFar()), () => $("file").click());
  $("file").addEventListener("change", event => {
    const [file] = event.target.files;
    event.target.value = "";
    if (file) loadFile(file).then(refresh);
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
  addEventListener("pagehide", () => { autosave(); letGo(); });

  /* ---------------------------------------------------------------- the mode */

  let phase = 0, started = false;
  EchoUI.addMode("walk", {
    togglePause,
    frame(now, dt) {
      if (!state.paused) phase += dt * state.speed / lanes[0].cfg.dtTick;
      const moved = phase >= 1;
      for (; phase >= 1; phase -= 1) {
        for (const lane of lanes) lane.advance();
        followTour();
      }
      if (moved) for (const lane of lanes) if (!lane.over) lane.readouts();
      $("flip").disabled = !lanes.some(lane => lane.freeToFlip());
      $("getup").disabled = !lanes.some(lane => lane.isDown() && lane.sim.state.skill !== "getup");
      updateEnds(dt);
      if (outdated()) restart();
      for (const lane of lanes) lane.draw(phase, dt);
      drawCharts();
      if (moved) showLearning();
      goOnTesting();
    },
    enter() {
      if (!started) {                               // nothing is built before the mode is first opened
        started = true;
        fillCreature();
        buildLanes();
        restoreTraining();
      }
      resumeTraining();
      refresh();
    },
    leave() {
      dropAll();
      return holdTraining();
    },
  });
})();
