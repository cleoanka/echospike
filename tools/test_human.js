// How well one brain copes with everything the page can do to it: grip, slopes, bumps, loads, gravity,
// wind, slow nerves, weak muscles, obstacles, kicks, falls, and random mixtures. It runs docs/body.js the
// way the page does, on seeds that no training uses.
//   node tools/test_human.js [brain.js] [other brain.js] [--runs 16] [--workers 3] [--only text]
// With two brains every number reads first > second. The columns, in percent of the runs of a row:
//   no fall   up from the start to the end, 12 s; not counted where it is knocked over on purpose
//   way       metres in the ordered direction against the ordered ones (in the mean held to 0..100); for
//             standing the metres of drift
//   got up    falls after which it stood again within 6 s, by itself
//   upright   share of the 12 s not spent down
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");

const DOCS = path.join(__dirname, "..", "docs"), SEED = 7700000;
const TICK = 0.02, LENGTH = 600, RISE = 300; // ticks of a run, and to get up in
const SLOPE = Math.PI / 180, WALK = 1.2;
const NEUTRAL = { friction: 1, load: 0, clutter: 0, floorTilt: 0, terrain: 0, wind: 0, gravity: 9.81, sag: 0, strength: 1 };

global.window = global;
vm.runInThisContext(fs.readFileSync(path.join(DOCS, "body.js"), "utf8"));
function loadBrain(file) {
  const text = fs.readFileSync(file, "utf8"), name = /window\.(\w+_BRAIN)\s*=/.exec(text);
  if (!name) throw new Error(`no brain in ${file}`);
  vm.runInThisContext(text);
  return window[name[1]];
}

/* ---------- the rows ---------- */

// { name, speed, kick, across, knock (kicked until it is down), and any of the settings in NEUTRAL }
function makeRows() {
  const rows = [], add = (name, row = {}) => rows.push({ name, speed: WALK, kick: 0, ...row });
  for (const speed of [0, 1.2, 3, 4]) add(`plain, ${speed} m/s`, { speed });
  add("grip 0.1", { friction: 0.1 });
  add("ice (grip 0.2)", { friction: 0.2 });
  add("ice, standing", { friction: 0.2, speed: 0 });
  add("ice, 3 m/s", { friction: 0.2, speed: 3 });
  for (const degrees of [5, 10]) {
    add(`${degrees} deg up`, { floorTilt: degrees * SLOPE });
    add(`${degrees} deg down`, { floorTilt: -degrees * SLOPE });
    add(`${degrees} deg across`, { floorTilt: degrees * SLOPE, across: true });
  }
  for (const terrain of [0.5, 1]) add(`bumps ${terrain}`, { terrain });
  for (const load of [8, 15, 20]) for (const speed of [0, WALK]) add(`${load} kg, ${speed ? "walking" : "standing"}`, { load, speed });
  add("moon", { gravity: 1.62 });
  add("gravity 25", { gravity: 25 });
  for (const wind of [40, 80]) add(`wind ${wind} N`, { wind });
  for (const sag of [0.1, 0.2]) add(`nerves ${sag} s late`, { sag });
  for (const strength of [0.7, 0.5]) add(`muscles x${strength}`, { strength });
  for (const clutter of [0.3, 0.5, 1]) add(`obstacles ${clutter}`, { clutter });
  const places = [["", {}], [", ice", { friction: 0.2 }], [", 5 deg up", { floorTilt: 5 * SLOPE }], [", bumps 0.5", { terrain: 0.5 }], [", 15 kg", { load: 15 }]];
  for (const [where, place] of places) for (const kick of [0.4, 0.8, 1]) add(`kicks ${kick}${where}`, { kick, ...place });
  for (const [where, place] of places) add(`knocked over${where}`, { knock: true, ...place });
  // mixtures: always the same twelve, each thing in about half of them, and none that is hopeless
  let state = 12345;
  const random = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) / 2 ** 24; };
  const some = (low, high, step) => Math.round((low + (high - low) * random()) / step) * step;
  for (let n = 1; n <= 12;) {
    const maybe = (low, high, step, usual) => { const v = some(low, high, step); return random() < 0.5 ? v : usual; };
    const row = { speed: some(0, 3, 0.5), friction: maybe(0.2, 1, 0.1, 1), load: maybe(3, 20, 1, 0), clutter: maybe(0.1, 0.6, 0.1, 0),
                  floorTilt: maybe(-10, 10, 1, 0) * SLOPE, terrain: maybe(0.2, 1, 0.1, 0), wind: maybe(-80, 80, 10, 0),
                  gravity: maybe(3, 15, 1, NEUTRAL.gravity), sag: maybe(0.02, 0.1, 0.02, 0), strength: maybe(0.7, 1.3, 0.1, 1), kick: maybe(0.2, 1, 0.2, 0) };
    if (hopeless(row, 0.6)) continue; // walking itself needs some of the grip
    add(`mix ${n++}`, row);
  }
  return rows;
}

// Whether a row asks for more grip than there is, whatever the brain does: the floor has to hold the body
// against the slope and the wind, with this share of its grip.
function hopeless({ friction = 1, floorTilt = 0, wind = 0, load = 0, gravity = NEUTRAL.gravity, across }, share = 1) {
  const { friction: grip, links } = BodySim.world("human").cfg, mass = links.reduce((a, l) => a + l.mass, 0) + load;
  const slope = Math.tan(Math.abs(floorTilt)), blown = Math.abs(wind) / mass / gravity;
  const need = across ? slope + blown : Math.hypot(slope, blown), have = grip * friction;
  return need >= share * have ? `slides whatever it does: needs grip ${need.toFixed(2)}, has ${have.toFixed(2)}` : "";
}

const describe = row => [`${row.speed} m/s`, row.friction !== 1 && `grip ${row.friction.toFixed(1)}`, row.load && `${row.load} kg`,
  row.clutter && `obstacles ${row.clutter.toFixed(1)}`, row.floorTilt && `${Math.round(row.floorTilt / SLOPE)} deg`, row.terrain && `bumps ${row.terrain.toFixed(1)}`,
  row.wind && `wind ${row.wind} N`, row.gravity !== NEUTRAL.gravity && `gravity ${row.gravity}`, row.sag && `nerves ${row.sag.toFixed(2)} s`,
  row.strength !== 1 && `muscles x${row.strength.toFixed(1)}`, row.kick && `kicks ${row.kick.toFixed(1)}`].filter(Boolean).join(", ");

/* ---------- one run ---------- */

function setWorld(sim, row) {
  for (const key in NEUTRAL) sim[key] = row[key] ?? NEUTRAL[key];
}

function live(sim, row, run, seed) {
  const { command } = sim, late = (seed * 7919) % 50; // a kick can meet any moment of a stride
  const kicks = [150 + late, 350 + late], slope = row.floorTilt || 0;
  let facing = 0, start = 0;
  setWorld(sim, row);
  if (row.across) sim.floorTilt = 0;
  Object.assign(command, { speed: row.speed, turn: 0, skill: "move" });
  sim.reset(seed);
  let falls = 0, rises = 0, up = 0, down = -1;
  const step = tick => {
    const was = sim.state.down;
    sim.step();
    const now = sim.state.down;
    if (now && !was) {
      if (tick < LENGTH) falls++;
      down = tick;
    }
    if (was && !now) {
      if (tick - down <= RISE) rises++;
      down = -1;
    }
  };
  if (row.across) { // walk a quarter turn first, then the floor tilts
    command.turn = 0.5;
    for (; facing < Math.PI / 2 - 1e-9; start++) { step(start - LENGTH); facing += command.turn * TICK; }
    command.turn = 0;
    sim.floorTilt = slope;
  }
  const from = [...sim.com];
  for (let tick = 0; tick < LENGTH; tick++) {
    if (row.kick && kicks.includes(tick) && !sim.state.down) {
      const a = facing + (run + (tick > kicks[0] ? 3 : 0)) * Math.PI / 4; // from eight sides
      sim.kick([Math.cos(a), 0, Math.sin(a)], row.kick);
    }
    if (row.knock && tick >= kicks[0] && tick % 20 === 0 && !falls) {
      const a = facing + run * Math.PI / 4;
      sim.kick([Math.cos(a), 0, Math.sin(a)], 2.5);
    }
    step(tick);
    if (!sim.state.down) up++;
  }
  const x = sim.com[0] - from[0], z = sim.com[2] - from[2];
  const way = row.speed ? (x * Math.cos(facing) + z * Math.sin(facing)) / (row.speed * LENGTH * TICK) : Math.hypot(x, z);
  // the last fall gets its 6 s too
  for (let tick = LENGTH; sim.state.down && tick - down <= RISE; tick++) step(tick);
  return { falls, rises, way, upright: up / LENGTH };
}

/* ---------- are the settings real? ---------- */

// A property with a wrong name would change nothing and say nothing. So each setting has to reach the
// engine with its value, and to change how the body moves.
function checkSettings(brain) {
  const { friction: grip } = BodySim.world("human").cfg;
  const tries = { friction: 0.3, load: 12, clutter: 1, floorTilt: 0.06, terrain: 0.7, wind: 50, gravity: 5, sag: 0.1, strength: 0.7 };
  const inEngine = {
    friction: e => e.env.friction / grip, load: e => e.cargo(), clutter: e => e.env.clutter, floorTilt: e => e.env.tilt, terrain: e => e.env.terrain,
    wind: e => e.env.wind, gravity: e => e.env.gravity, sag: e => e.env.sag, strength: e => e.env.strength,
  };
  const move = row => {
    const sim = new BodySim(brain, { body: brain.body || "human", pushes: false });
    setWorld(sim, row);
    sim.command.speed = WALK;
    sim.reset(SEED - 1);
    for (let n = 0; n < 1000; n++) { // long enough to meet an obstacle
      if (n === 100 && row.kick) sim.kick([0, 0, 1], row.kick);
      sim.step();
    }
    return sim;
  };
  const plain = move({}), wrong = [];
  for (const [key, value] of Object.entries(tries)) {
    const sim = move({ [key]: value }), got = inEngine[key](sim.engine);
    if (!(Math.abs(got - value) < 1e-9)) wrong.push(`${key} is ${got} in the engine, not ${value}`);
    else if (Math.hypot(...sim.com.map((v, r) => v - plain.com[r])) < 1e-3) wrong.push(`${key} changes nothing`);
  }
  if (Math.hypot(...move({ kick: 0.5 }).com.map((v, r) => v - plain.com[r])) < 1e-3) wrong.push("a kick changes nothing");
  if (wrong.length) throw new Error(`settings without effect: ${wrong.join("; ")}`);
}

/* ---------- workers and the table ---------- */

if (!isMainThread) {
  const rows = makeRows(), brains = workerData.map(loadBrain);
  parentPort.on("message", job => { // a new body for every run, so that nothing is left over from the last one
    const brain = brains[job.brain], sim = new BodySim(brain, { body: brain.body || "human", pushes: false });
    parentPort.postMessage({ job, out: live(sim, rows[job.row], job.run, SEED + 1000 * job.row + job.run) });
  });
} else {
  const args = process.argv.slice(2);
  const option = (name, value) => { const i = args.indexOf(`--${name}`); return i < 0 ? value : args.splice(i, 2)[1]; };
  const runs = +option("runs", 16), workers = +option("workers", 3), only = option("only", "");
  const files = (args.length ? args : [path.join(DOCS, "human-brain.js")]).map(f => path.resolve(f));
  const rows = makeRows(), began = Date.now();
  files.forEach(file => checkSettings(loadBrain(file)));

  const jobs = [], results = files.map(() => rows.map(() => []));
  rows.forEach((row, r) => {
    if (row.name.includes(only)) for (let run = 0; run < runs; run++) files.forEach((_, brain) => jobs.push({ brain, row: r, run }));
  });
  let next = 0, done = 0;
  for (let n = 0; n < workers; n++) {
    const worker = new Worker(__filename, { workerData: files });
    const send = () => (next < jobs.length ? worker.postMessage(jobs[next++]) : worker.terminate());
    worker.on("message", ({ job, out }) => {
      results[job.brain][job.row][job.run] = out;
      if (++done === jobs.length) report();
      send();
    });
    worker.on("error", err => { console.error(err); process.exit(1); });
    send();
  }

  function report() {
    const mean = list => (list.length ? list.reduce((a, v) => a + v, 0) / list.length : NaN);
    const table = rows.map((row, r) => ({
      row, hopeless: hopeless(row),
      brains: results.map(all => all[r]).map(list => {
        const falls = list.reduce((a, v) => a + v.falls, 0);
        return { still: rows[r].knock ? NaN : mean(list.map(v => +!v.falls)), way: mean(list.map(v => v.way)), upright: mean(list.map(v => v.upright)),
                 rose: falls ? Math.min(list.reduce((a, v) => a + v.rises, 0) / falls, 1) : NaN };
      }),
    })).filter((_, r) => results[0][r].length);
    const percent = v => (Number.isFinite(v) ? (100 * v).toFixed(0) : "-"), width = files.length > 1 ? 11 : 9;
    const cells = (list, show) => list.map(show).join(" > ").padStart(width);
    const line = (name, brains, standing, note) => console.log(`${name.padEnd(24)}${cells(brains, b => percent(b.still))}${
      cells(brains, b => (standing ? `${b.way.toFixed(1)} m` : percent(b.way)))}${cells(brains, b => percent(b.rose))}${cells(brains, b => percent(b.upright))}  ${note}`.trimEnd());
    files.forEach((file, i) => console.log(`${files.length > 1 ? `${i + 1}. ` : ""}${file}`));
    console.log(`${runs} runs per row, 12 s each, seeds from ${SEED}; percent, one row is good to about ${(50 / Math.sqrt(runs)).toFixed(0)} points\n`);
    console.log("".padEnd(24) + ["no fall", "way", "got up", "upright"].map(t => t.padStart(width)).join(""));
    for (const { row, brains, hopeless: why } of table) line(row.name, brains, !row.speed, why || (row.name.startsWith("mix") ? describe(row) : ""));
    const fair = table.filter(t => !t.hopeless);
    const over = (list, key) => mean(list.map(b => b[key]).filter(Number.isFinite));
    const all = files.map((_, i) => ({ still: over(fair.map(t => t.brains[i]), "still"), upright: over(fair.map(t => t.brains[i]), "upright"),
                                       rose: over(fair.map(t => t.brains[i]), "rose"), way: mean(fair.filter(t => t.row.speed).map(t => Math.min(Math.max(t.brains[i].way, 0), 1))) }));
    console.log("");
    line("mean of the fair rows", all, false, "");
    files.forEach((_, i) => {
      const good = t => (t.row.knock ? t.brains[i].rose : t.brains[i].still);
      const worst = [...fair].sort((a, b) => good(a) - good(b) || a.brains[i].upright - b.brains[i].upright).slice(0, 5);
      console.log(`worst five${files.length > 1 ? ` of ${i + 1}` : ""}: ${worst.map(t => `${t.row.name} (${percent(good(t))}, upright ${percent(t.brains[i].upright)})`).join("; ")}`);
    });
    console.log(`${((Date.now() - began) / 1000).toFixed(0)} s`);
  }
}
