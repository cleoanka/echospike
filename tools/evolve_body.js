// Evolve the brains of the walk mode with the page's own code (docs/body.js) and write them into
// docs/body-brains.js.
//   node tools/evolve_body.js --body dog [--generations 300] [--pop 120] [--seed 1] [--workers 4]
//                             [--only final|notax] [--price 1] [--state file]   (saves there and continues)
//   node tools/evolve_body.js --report [--body dog]    measure the brains and the controls
// final and notax start from the same random brains; notax pays nothing for its spikes.
// The shipped dog and its free-spike twin: --body dog --seed 2 --pop 100 --generations 120
// --price 5 breeds with five times the usual price per spike; with --dry nothing is written.
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");
const { Worker: Thread } = require("worker_threads");

const DOCS = path.join(__dirname, "..", "docs"), BRAINS = path.join(DOCS, "body-brains.js");
const { argv } = process;
const flag = (name, value) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : value);
const has = name => argv.includes(`--${name}`);

// The few browser names that body.js needs; a "blob URL" is the source text itself.
global.window = global;
global.Blob = class { constructor(parts) { this.text = parts.join(""); } };
URL.createObjectURL = blob => blob.text;
URL.revokeObjectURL = () => {};
global.Worker = class {
  constructor(source) {
    this.thread = new Thread(`const { parentPort } = require("worker_threads");
      global.self = { postMessage: (m, t) => parentPort.postMessage(m, t) };
      parentPort.on("message", data => self.onmessage({ data }));\n${source}`, { eval: true });
    this.thread.on("message", data => this.onmessage({ data }));
    this.thread.on("error", err => { console.error(err); this.onerror(err); });
  }
  postMessage(message, transfer) { this.thread.postMessage(message, transfer); }
  terminate() { this.thread.terminate(); }
};
for (const file of [BRAINS, path.join(DOCS, "body.js")]) {
  if (fs.existsSync(file)) vm.runInThisContext(fs.readFileSync(file, "utf8"), { filename: file });
}
const { BodySim, BodyTrainer } = window, { cfg } = BodySim;

// brains trained with gradients, in files of their own
for (const { key } of BodySim.bodies) {
  const file = path.join(DOCS, `${key}-brain.js`);
  if (fs.existsSync(file)) vm.runInThisContext(fs.readFileSync(file, "utf8"), { filename: file });
}

// Lives that neither training nor the champion test uses: one set to pick a brain, one to report.
const PICK = 0xb0000000, UNSEEN = 0xc0000000;

// n lives of a brain; one kick after 5 s, in one of eight directions, or a start in mid-fall.
function lives(body, brain, { numb = false, kick = 0, fall = false, assist, n = 64, seeds = UNSEEN, seconds = 15 } = {}) {
  const sim = new BodySim(brain, { body, pushes: false }), out = { distance: [], upright: [], rate: [], falls: 0, assist: 0 };
  if (numb) sim.throttle = "numb";
  if (assist !== undefined) sim.assist = assist;
  sim.autoGetUp = false;
  for (let i = 0; i < n; i++) {
    const angle = Math.PI / 4 * i, { state } = sim;
    let kicked = false;
    sim.reset(seeds + i);
    if (fall) sim.engine.tip(angle, 0.44, 1); // 25 degrees, turning on at 1 rad/s
    while (!state.down && state.alive && state.time < seconds - 1e-9) {
      if (kick && !kicked && state.time >= 5) {
        sim.kick([Math.cos(angle), 0, Math.sin(angle)], kick);
        kicked = true;
      }
      sim.step();
    }
    const { nHidden, nMotor } = sim.cfg;
    out.distance.push(state.distance);
    out.upright.push(state.time);
    out.rate.push(state.spikes / state.time / (nHidden + nMotor));
    if (state.down || !state.alive) out.falls++;
  }
  out.assist = sim.assist;
  return out;
}

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
function withError(a) {
  const m = mean(a), se = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1) / a.length);
  return `${m.toFixed(2)} ± ${se.toFixed(2)}`;
}

function report() {
  for (const { key, brainKeys } of BodySim.bodies) {
    if (flag("body", key) !== key) continue;
    const { brains } = window.BODY_DATA.bodies[key], trained = window[`${key.toUpperCase()}_BRAIN`], rows = {};
    const main = trained || brains.final;
    if (!main) continue;
    const row = (name, brain, options) => {
      const r = lives(key, brain, options);
      rows[name] = { "distance (m)": withError(r.distance), "upright (s)": withError(r.upright), "rate (Hz)": withError(r.rate),
                     falls: `${r.falls} of ${r.distance.length}`, support: r.assist };
    };
    row("passive", null, { assist: main.assist || 0 });
    for (const name of brainKeys) row(name, brains[name]);
    if (trained) row("gradient", trained);
    const name = trained ? "gradient" : "final";
    row(`${name}, numb`, main, { numb: true });
    row(`${name}, kick 0.4`, main, { kick: 0.4, seconds: 10 });
    row(`${name}, kick 0.8`, main, { kick: 0.8, seconds: 10 });
    row(`${name}, mid-fall start`, main, { fall: true, seconds: 5 });
    if (main.assist) row(`${name}, no support`, main, { assist: 0 });
    console.log(`${key}: 64 unseen lives of 15 s; 10 s with a kick after 5 s; 5 s from a mid-fall start`);
    console.table(rows);
  }
}

// Of some brains, the one that gets furthest without and with kicks; a fall costs 10 m, and spikes their
// price in the fitness of docs/body.js.
function steadiest(body, brains, spikeCost) {
  const { thrift, priceNeurons } = BodySim.cfg;
  const worth = brain => mean([0, 0.4, 0.8].map(kick => {
    const r = lives(body, brain, { kick, n: 32, seeds: PICK, seconds: 10 });
    return mean(r.distance) - 10 * r.falls / 32 - thrift * spikeCost * mean(r.rate) * priceNeurons * 10;
  }));
  const values = brains.map(worth);
  return brains[values.indexOf(Math.max(...values))];
}

function evolve(name, options, generations) {
  return new Promise(resolve => {
    const file = flag("state") && `${flag("state")}.${name}.json`, found = file && fs.existsSync(file);
    const from = found ? JSON.parse(fs.readFileSync(file, "utf8")) : "random";
    const t = new BodyTrainer({ ...options, from, workers: Number(flag("workers", 4)) }), f = (x, n = 1) => x.toFixed(n);
    let rounds = t.generation;
    t.onError = console.error;
    t.onGeneration = i => { rounds = i.generation; };
    t.onTest = i => {
      const last = t.history.at(-1);
      console.log(`${options.body} ${name} gen ${i.generation}  distance ${f(i.dist, 2)} ± ${f(i.distSe, 2)} m  `
        + `falls ${f(100 * i.falls, 0)}%  slip ${f(i.slip, 2)} m  rate ${f(i.rate)} Hz  support ${f(i.assist, 2)}  pushes ${f(i.pushes, 2)}  `
        + `(population: ${f(last.distMean, 2)} m, ${f(last.rateMean)} Hz, costs capped in ${f(100 * last.capped, 0)}% of lives over 3 m, ${last.familyCount} families, ${f(last.ms / 1000)} s per generation)`);
      if (file && i.generation % 10 === 0) fs.writeFileSync(file, JSON.stringify(t.save()));
      if (rounds < generations) return;
      t.dispose();
      resolve(t);
    };
    t.start();
  });
}

async function main() {
  if (has("report")) return report();
  const body = flag("body", "dog"), only = flag("only"), generations = Number(flag("generations", 300));
  const options = { body, seed: Number(flag("seed", 1)), pop: Number(flag("pop", 120)),
                    spikeCost: BodySim.cfg.spikeCost * Number(flag("price", 1)) }, found = {};
  const keep = (key, label, { family, ...weights }) => { found[key] = { ...weights, label }; };
  // the best brain of the run's tests against the best three of the last generation
  const pick = t => steadiest(body, [t.best.brain, ...t.crowd(3).map(c => c.brain)], t.spikeCost);
  if (only !== "notax") {
    const t = await evolve("final", options, generations);
    keep("gen1", "Generation 1", t.milestones[0].brain);
    keep("final", "Evolved", pick(t));
  }
  if (only !== "final") {
    keep("notax", "Evolved, free spikes", pick(await evolve("notax", { ...options, spikeCost: 0 }, generations)));
  }
  if (has("dry")) return;
  // read again: another run may have written its body meanwhile
  if (fs.existsSync(BRAINS)) vm.runInThisContext(fs.readFileSync(BRAINS, "utf8"));
  const all = window.BODY_DATA?.bodies || {};
  all[body] = { brains: { ...all[body]?.brains, ...found } };
  const lines = Object.entries(all).map(([k, { brains }]) =>
    `${k}: { brains: {\n${Object.entries(brains).map(([b, w]) => `  ${b}: ${JSON.stringify(w)}`).join(",\n")}\n} }`);
  fs.writeFileSync(BRAINS, `// Written by tools/evolve_body.js.\nwindow.BODY_DATA = { bodies: {\n${lines.join(",\n")}\n} };\n`);
}
main();
