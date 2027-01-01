// Play mode: the visitor steers a creature. The keys only set the orders (speed, turn, skill) that the spiking brain hears.
(() => {
  "use strict";
  const { EchoUI, EchoLook, BodySim, BodyView, PLAY_SCENE: scene } = window;
  if (!BodySim || !BodyView || !scene) return;
  const { clamp, reduced } = EchoUI;
  const $ = id => document.getElementById(`p-${id}`), root = document.getElementById("play-mode");

  const WALK = 1.2;                                 // m/s
  const KICK = 0.6;                                 // 1 changes the speed of the whole body by 1.2 m/s
  const AVERAGE = 20;                               // ticks the shown speed is taken over
  const ZOOM = 0.72, BEHIND = 42;                   // farther away than in Walk, and more from straight behind (pixels of a drag)
  // How fast the orders may change without more falls, measured with hundreds of lives: brake (S) and coast (W let go)
  // in m/s per second, everything else at once. top: the order for running, in m/s. curve: the most it is asked for
  // while it turns before it runs at full speed.
  const LIMITS = {
    human: { brake: Infinity, coast: 3, top: 3.2 },  // faster, the front flip falls more often
    dog: { brake: Infinity, coast: 4 },
    raptor: { brake: Infinity, coast: 2, top: 3, curve: 2 },
  };
  const SETTLED = 1.5;                              // seconds at full speed until it may turn there
  // Brains without turnClock cannot turn on the spot: they take small steps while they turn. m/s, as slow as still turns well.
  const STEP = { human: 0, dog: 0.4, raptor: 0.25 };

  // Keys by their place on the keyboard, so that they work in every layout.
  const HOLD = {
    KeyW: "forward", ArrowUp: "forward", KeyS: "brake", ArrowDown: "brake", KeyA: "left", ArrowLeft: "left",
    KeyD: "right", ArrowRight: "right", ShiftLeft: "run", ShiftRight: "run",
  };
  const TAP = { KeyG: "getUp", KeyF: "flip", KeyK: "kick", KeyR: "restart", Escape: "leave" };   // Space is in ui.js

  // Only brains that take orders can be steered.
  const creatures = BodySim.bodies.map(({ key, label }) => ({ key, label, brain: window[`${key.toUpperCase()}_BRAIN`] }))
    .filter(({ brain }) => brain?.commandRange?.speed[1] > 0)
    .sort((a, b) => (b.key === "human") - (a.key === "human"));
  if (!creatures.length) return;

  const touch = matchMedia("(pointer: coarse)");    // no keyboard: the hints name the buttons
  const say = (keys, buttons) => (touch.matches ? buttons : keys);

  let creature = creatures[0], sim = null, view = null, previous = null;
  let paused = false, phase = 0, autoGetUp = false, learning = false, named = null, order = { speed: 0, turn: 0 }, asked = order, settled = 0, path = [];
  let learnt = 0;                                   // the first hints: 0 walk, 1 run, 2 done
  const held = new Map();                           // what holds a control down (a key or a finger): the control

  // The maps, when the engine makes them and the drawing shows them. null is the ground of the scene.
  const MAPS = BodyView.features?.maps && BodySim.maps ? { flat: "Flat", mountain: "Mountain", wild: "Wild land" } : null;
  let map = null;

  const GET_UP = "echospike.play.getup";            // remembers the switch
  try { autoGetUp = localStorage.getItem(GET_UP) === "on"; } catch { /* storage is switched off */ }

  /* ---------------------------------------------------------------- orders */

  const wants = name => [...held.values()].includes(name);
  const down = () => Boolean(sim.state.down);
  const rising = () => sim.state.skill === "getup";

  function wanted() {
    const { top = Infinity, curve = Infinity } = LIMITS[creature.key] || {}, [slowest, most] = sim.commandRange.speed, [left, right] = sim.commandRange.turn;
    const turn = (wants("right") ? right : 0) + (wants("left") ? left : 0);         // positive turns to its right
    const run = Math.min(top, most), fast = wants("run") ? (turn && settled < SETTLED ? Math.min(curve, run) : run) : Math.min(WALK, run);
    // S stops it. Held on, it walks backwards, if its brain has learned that.
    const back = order.speed < 0 || speedNow() < 0.4 ? Math.min(slowest, 0) : 0;
    const speed = wants("brake") ? back : wants("forward") ? fast : turn ? (creature.brain.params?.turnClock ? 0 : STEP[creature.key]) || 0 : 0;
    settled = order.speed === run ? settled + sim.cfg.dtTick : 0;
    return { speed, turn };
  }

  const towards = (from, to, rate) => from + clamp(to - from, -rate * sim.cfg.dtTick, rate * sim.cfg.dtTick);

  function giveOrders() {
    const { brake = 3, coast = 3 } = LIMITS[creature.key] || {};
    asked = down() ? { speed: 0, turn: 0 } : wanted();   // it starts again from a stand
    order.turn = asked.turn;
    if (down() || asked.speed > order.speed) order.speed = asked.speed;
    else order.speed = towards(order.speed, asked.speed, wants("forward") || wants("brake") ? brake : coast);
    Object.assign(sim.command, order);
  }

  function release() {
    if (!sim) return;
    held.clear();
    showKeys();
  }

  /* ---------------------------------------------------------------- actions */

  const actions = {
    getUp() { sim.getUp(); },
    flip() { sim.flip(); },
    kick() {
      const angle = Math.random() * 2 * Math.PI, side = [Math.cos(angle), 0, Math.sin(angle)];
      sim.kick(side, KICK);
      view.showPush(sim.parts[0].pos, side.map(v => v * KICK * sim.body.kickSize));
    },
    restart() { start(); },
    pause() { togglePause(); },
    leave() { location.hash = "#walk"; },
  };
  const canFlip = () => sim.skills.includes("flip");
  const FLIPPING = { slowing: "Slowing down to flip", ready: "Getting ready to flip", air: "In the air", landing: "Landing", landed: "Landed", failed: "Missed the landing" };

  function act(name) {
    if (name === "flip" && !canFlip()) return;
    if (paused && ["getUp", "flip", "kick"].includes(name)) togglePause();
    actions[name]();
    showKeys();
  }

  function togglePause() {
    paused = !paused;
    showKeys();
  }

  function start() {
    if (sim.creature !== creature.key) makeBody();
    sim.reset(Math.floor(Math.random() * 2 ** 31));
    sim.command.skill = "move";
    order = { speed: 0, turn: 0 };
    settled = 0;
    path = [];
    phase = 0;
    paused = false;
    scene.build(sim);
    view.forget();
    previous = BodyView.snapshot(sim);
    showKeys();
  }

  function makeBody() {
    if (sim?.canLearn) creatures.find(({ key }) => key === sim.creature).brain = sim.learnedBrain();   // it keeps what it has learned
    sim = new BodySim(creature.brain, { body: creature.key });
    sim.creature = creature.key;
    Object.assign(sim, scene.world, { pushes: false, autoGetUp, learning });
    if (map) sim.map = map;
    const { nHidden, nMotor } = sim.cfg;
    set("blurb", `You steer it. Your keys only give orders: a brain of ${EchoUI.count(nHidden + nMotor)} spiking neurons (${nHidden} inner) moves the muscles and keeps the balance.`);
  }

  /* ---------------------------------------------------------------- what the page shows */

  const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

  function showKeys() {
    for (const key of root.querySelectorAll("[data-hold]")) key.classList.toggle("on", wants(key.dataset.hold));
    const flip = root.querySelector('[data-tap="flip"]');
    flip.querySelector("span").textContent = canFlip() ? "Flip" : "Flip, still in training";
    root.querySelector('[data-hold="run"] span').textContent = say("Hold with W to run", "Run");
    root.querySelector('[data-hold="brake"] span').textContent = sim.commandRange.speed[0] < 0 ? "Stop, back" : "Stop";
    root.querySelector('[data-tap="pause"] span').textContent = paused ? "Go on" : "Pause";
    for (const button of $("creatures").children) button.setAttribute("aria-pressed", button.dataset.value === creature.key);
    for (const button of $("rise").children) button.setAttribute("aria-pressed", (button.dataset.value === "on") === autoGetUp);
    for (const button of $("learning").children) button.setAttribute("aria-pressed", (button.dataset.value === "on") === learning);
    for (const button of $("maps").children) button.setAttribute("aria-pressed", button.dataset.value === (map?.map || "flat"));
    $("new-map").disabled = !map;
    $("learning-box").hidden = !sim.canLearn;
    $("look").hidden = !EchoLook || creature.key !== "human";
  }

  function speedNow() {
    if (path.length < 2) return 0;
    const [x, z] = path[0], [x1, z1] = path.at(-1);
    return Math.hypot(x1 - x, z1 - z) / ((path.length - 1) * sim.cfg.dtTick);
  }

  function showState() {
    const speed = speedNow(), { falls = 0, getUps = 0, recovering, flip, flips = 0, flipsLanded = 0 } = sim.state, turning = Math.abs(sim.command.turn) > 0.3;
    set("doing", paused ? "Paused" : rising() ? "Getting up" : down() ? "Down" : FLIPPING[flip] ? FLIPPING[flip] : recovering ? "Catching its balance"
      : speed > 0.35 && order.speed < 0 ? "Walking backwards" : speed > 2.2 ? "Running" : speed > 0.35 ? "Walking" : turning ? "Turning" : "Standing");
    set("speed", speed.toFixed(1));
    set("asked", asked.speed.toFixed(1));
    set("climbed", map ? `${(sim.state.climbed || 0).toFixed(1).replace("-0.0", "0.0")} m above the start` : "");
    set("falls", falls ? `Falls ${falls}, got up ${getUps}` : "");
    const { memories = [], current, canRemember, event } = sim.learned || {};
    if (event && event !== named && event.type === "new") sim.nameMemory(event.id, `something new ${event.id}`);   // Play has one world, so it cannot tell what changed
    named = event;
    const now = memories.find(({ id }) => id === current);
    set("changed", !learning ? "keeps its speed better" : !canRemember ? "getting ready to remember" : `${memories.length} memor${memories.length === 1 ? "y" : "ies"}, now ${now?.name || "plain"}`);
    set("flips", flips ? `Flips landed ${flipsLanded} of ${flips}` : "");

    root.querySelector('[data-tap="flip"]').disabled = !canFlip() || down() || sim.flipping();
    const waiting = down() && !rising();
    if (learnt === 0 && speed > 0.6 && wants("forward")) learnt = 1;
    if (learnt === 1 && speed > 2.2) learnt = 2;
    set("cue", paused ? say("Paused. Press Space to go on.", "Paused") : waiting && !autoGetUp ? say("Down. Press G to get up.", "Down. Touch Get up.")
      : down() ? "" : learnt === 0 ? say("Hold W to walk", "Hold Walk") : learnt === 1 && !wants("run") ? say("Hold Shift and W to run", "Hold Run to go faster") : "");
    const next = waiting && !autoGetUp ? "getUp" : !down() && learnt === 0 && !wants("forward") ? "forward" : !down() && learnt === 1 && !wants("run") ? "run" : "";
    for (const key of root.querySelectorAll(".key")) key.classList.toggle("next", !paused && next === (key.dataset.hold || key.dataset.tap));
  }

  /* ---------------------------------------------------------------- keys, buttons and the view */

  const playing = () => !root.hidden;
  const typing = event => event.target.closest?.("input[type=text], textarea");

  document.addEventListener("keydown", event => {
    if (!playing() || typing(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return release();     // a shortcut of the browser, and its key-up may never come
    const hold = HOLD[event.code], tap = TAP[event.code];
    if (!hold && !tap) return;
    event.preventDefault();                         // arrows would scroll the page
    if (event.repeat) return;
    if (tap) return act(tap);
    if (paused) togglePause();
    held.set(event.code, hold);
    showKeys();
  });
  document.addEventListener("keyup", event => {
    if (event.key === "Meta") return release();     // a Mac drops the key-up of keys let go while Command is down
    if (held.delete(event.code)) showKeys();
  });
  addEventListener("blur", release);
  addEventListener("pagehide", release);
  document.addEventListener("visibilitychange", release);

  for (const button of root.querySelectorAll("[data-hold]")) {
    const { hold } = button.dataset;
    const press = id => {
      if (paused) togglePause();
      held.set(id, hold);
      if (hold === "run") held.set(`${id}+`, "forward");   // one finger is enough to run
      showKeys();
    };
    const letGo = id => {
      held.delete(id);
      held.delete(`${id}+`);
      showKeys();
    };
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      button.setPointerCapture(event.pointerId);
      press(event.pointerId);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, event => letGo(event.pointerId));
    // Enter or Space on a focused button
    button.addEventListener("keydown", event => { if (["Enter", "Space"].includes(event.code)) { event.preventDefault(); if (!event.repeat) press(hold); } });
    button.addEventListener("keyup", event => { if (["Enter", "Space"].includes(event.code)) letGo(hold); });
    button.addEventListener("blur", () => letGo(hold));
  }
  for (const button of root.querySelectorAll("[data-tap]")) button.addEventListener("click", () => act(button.dataset.tap));
  root.addEventListener("contextmenu", event => { if (event.target.closest(".key")) event.preventDefault(); });   // a long touch

  $("rise").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    autoGetUp = button.dataset.value === "on";
    sim.autoGetUp = autoGetUp;
    try { localStorage.setItem(GET_UP, autoGetUp ? "on" : "off"); } catch { /* storage is switched off */ }
    showKeys();
  });

  $("learning").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    learning = sim.learning = button.dataset.value === "on";
    showKeys();
  });

  const buttons = pairs => pairs.map(([value, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.value = value;
    button.textContent = label;
    return button;
  });
  $("creatures").append(...buttons(creatures.map(({ key, label }) => [key, label])));
  $("creatures").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.dataset.value === creature.key) return;
    creature = creatures.find(({ key }) => key === button.dataset.value);
    release();
    start();
  });

  function useMap(name) {
    map = name === "flat" ? null : { ...BodySim.mapOf(name), seed: Math.floor(Math.random() * 1e6) };
    sim.map = map;
    release();
    start();
  }
  if (MAPS) {
    $("map-box").hidden = false;
    $("maps").append(...buttons(Object.entries(MAPS)));
    $("maps").addEventListener("click", event => {
      const name = event.target.closest("button")?.dataset.value;
      if (name && name !== (map?.map || "flat")) useMap(name);
    });
    $("new-map").addEventListener("click", () => useMap(map.map));
  }

  EchoLook?.fillRow($("look"));
  // The row may need more lines on a narrow screen: everything else on the stage starts below it.
  new ResizeObserver(() => root.style.setProperty("--row", `${$("setup").offsetHeight}px`)).observe($("setup"));

  function listenToView() {
    const canvas = $("stage"), fingers = new Map();
    const gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.classList.add("turning");
    });
    canvas.addEventListener("pointermove", event => {
      const last = fingers.get(event.pointerId);
      if (!last) return;
      const before = fingers.size === 2 ? gap() : 0;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (before > 0) view.zoom(gap() / before);
      else if (fingers.size === 1) view.orbit(event.clientX - last.x, event.clientY - last.y);
    });
    for (const type of ["pointerup", "pointercancel"]) {
      canvas.addEventListener(type, event => {
        fingers.delete(event.pointerId);
        canvas.classList.toggle("turning", fingers.size > 0);
      });
    }
    canvas.addEventListener("wheel", event => {
      event.preventDefault();
      view.zoom(Math.exp(-clamp(event.deltaY, -60, 60) * 0.004));
    }, { passive: false });
  }

  /* ---------------------------------------------------------------- the mode */

  EchoUI.addMode("play", {
    togglePause,
    frame(now, dt) {
      if (!paused) phase = Math.min(phase + dt / sim.cfg.dtTick, 6);          // a slow computer slows down instead of jumping
      for (; phase >= 1; phase -= 1) {
        giveOrders();
        previous = BodyView.snapshot(sim);
        sim.step();
        scene.tick(sim);
        path.push([sim.com[0], sim.com[2]]);
        if (path.length > AVERAGE) path.shift();
      }
      view.draw(sim, { alpha: phase, prev: previous, dt, ...scene.look(sim) });
      if (!view.ok) { $("problem").hidden = false; set("problem", view.error || "This browser cannot draw in 3D."); }
      showState();
    },
    enter() {
      if (!sim) {                                   // nothing is built before the mode is first opened
        view = new BodyView($("stage"), { reducedMotion: reduced.matches, follow: "heading" });
        reduced.addEventListener("change", () => { view.reducedMotion = reduced.matches; });
        EchoLook?.onChange(look => { view.look = look; });
        view.zoom(ZOOM);
        view.orbit(BEHIND, 0);
        listenToView();
        makeBody();
        start();
      }
      showKeys();
    },
    leave() {
      release();
      return false;                                 // no training runs here
    },
  });
})();
