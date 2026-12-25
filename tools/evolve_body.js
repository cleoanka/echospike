// Evolve the brains of the walk mode with the page's own code (docs/body.js) and write them into
// docs/body-brains.js.
//   node tools/evolve_body.js --body dog [--generations 300] [--pop 120] [--seed 1] [--workers 4]
//                             [--only final|notax] [--state file]   (saves there and continues from it)
//   node tools/evolve_body.js --report [--body dog]    measure the brains and the controls
// final and notax start from the same random brains; notax pays nothing for its spikes.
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

const unseen = i => (0xc0000000 + i) >>> 0; // lives that neither training nor the champion test uses

function measure(body, brain, { numb = false, pushes = 0, assist, n = 64 } = {}) {
  const stats = { "distance (m)": [], "upright (s)": [], "rate (Hz)": [] };
  const sim = new BodySim(brain, { body, pushes: false }), { env } = sim.engine;
  if (numb) sim.throttle = "numb";
  if (assist !== undefined) sim.assist = assist;
  sim.pushes = pushes > 0;
  for (let i = 0; i < n; i++) {
    sim.reset(unseen(i));
    while (sim.state.alive && sim.state.time < sim.cfg.maxTime - 1e-9) sim.step();
    const { time, distance, spikes } = sim.state;
    stats["distance (m)"].push(distance);
    stats["upright (s)"].push(time);
    stats["rate (Hz)"].push(spikes / time / (sim.cfg.nHidden + sim.cfg.nMotor));
  }
  const row = {};
  for (const [name, a] of Object.entries(stats)) {
    const m = a.reduce((x, y) => x + y) / n, se = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1) / n);
    row[name] = `${m.toFixed(2)} ± ${se.toFixed(2)}`;
  }
  return { ...row, assist: env.assist };
}

function report() {
  for (const { key, brainKeys } of BodySim.bodies) {
    if (flag("body", key) !== key || !brainKeys.includes("final")) continue;
    const { assist = 0 } = window.BODY_DATA.bodies[key].brains.final, rows = {};
    rows.passive = measure(key, null, { assist });
    rows.numb = measure(key, "final", { numb: true });
    for (const brain of brainKeys) rows[brain] = measure(key, brain);
    if (assist) rows["final without support"] = measure(key, "final", { assist: 0 });
    rows["final, pushed"] = measure(key, "final", { pushes: 1 });
    console.log(`${key}: 64 unseen lives of at most ${BodySim.cfg.maxTime} s`);
    console.table(rows);
  }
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
        + `(population: ${f(last.distMean, 2)} m, ${last.familyCount} families, ${f(last.ms / 1000)} s per generation)`);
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
  const options = { body, seed: Number(flag("seed", 1)), pop: Number(flag("pop", 120)) }, found = {};
  const keep = (key, label, { brain: { family, ...weights } }) => { found[key] = { ...weights, label }; };
  if (only !== "notax") {
    const t = await evolve("final", options, generations);
    keep("gen1", "Generation 1", t.milestones[0]);
    keep("final", "Evolved", t.best);
  }
  if (only !== "final") keep("notax", "Evolved, free spikes", (await evolve("notax", { ...options, spikeCost: 0 }, generations)).best);
  // read again: another run may have written its body meanwhile
  if (fs.existsSync(BRAINS)) vm.runInThisContext(fs.readFileSync(BRAINS, "utf8"));
  const all = window.BODY_DATA?.bodies || {};
  all[body] = { brains: { ...all[body]?.brains, ...found } };
  const lines = Object.entries(all).map(([k, { brains }]) =>
    `${k}: { brains: {\n${Object.entries(brains).map(([b, w]) => `  ${b}: ${JSON.stringify(w)}`).join(",\n")}\n} }`);
  fs.writeFileSync(BRAINS, `// Written by tools/evolve_body.js.\nwindow.BODY_DATA = { bodies: {\n${lines.join(",\n")}\n} };\n`);
}
main();
