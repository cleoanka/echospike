// Evolution in the page: a port of src/evolve.py that spreads the rollouts over web workers.
(() => {
  "use strict";
  const { ECHO_DATA, EchoSim } = window;
  const { cfg } = ECHO_DATA;

  const N_IN = 2 * cfg.n_rays, N_HID = cfg.n_hidden, N_MOTOR = 4;
  const TH_MIN = 0.3;
  const N_ARENAS = 8, N_ELITE = 6, K_TOUR = 4;
  const SIGMA = 0.1, SIGMA_MIN = 0.03, SIGMA_MAX = 0.4, MUTATED = 0.3;
  const N_TEST = 64, TEST_EVERY = 5;
  const POP_MIN = N_ELITE + 2, POP_MAX = 1000;
  const MAX_HISTORY = 4000, MAX_MILESTONES = 40, MAX_FAMILIES = 12;
  const EARLY_MILESTONES = [1, 2, 5, 10, 20, 50];
  const DT_PING = cfg.T * cfg.dt;

  // One genome is a flat run of float32: [field, length, mean and spread of a random brain].
  const FIELDS = [
    ["w_in", N_IN * N_HID, 0, 0.6],
    ["w_rec", N_HID * N_HID, 0, 1.2 / Math.sqrt(N_HID)],
    ["w_out", N_HID * N_MOTOR, 0, 1.5 / Math.sqrt(N_HID)],
    ["bias_h", N_HID, 0.15, 0.15],
    ["bias_m", N_MOTOR, 0.1, 0.15],
    ["th_h", N_HID, 1, 0.2],
    ["th_m", N_MOTOR, 1, 0.2],
  ];
  const SIZE = FIELDS.reduce((n, [, len]) => n + len, 0);

  // Runs inside the workers, so it may use nothing from outside. It repeats EchoSim.step for an
  // unedited arena with the same float32 rounding, but allocates nothing per ping.
  function makeEngine(cfg) {
    const f = Math.fround, { cos, sin, sqrt, min, max } = Math;
    const { T, T_in, n_rays: R, n_hidden: H, W, H: HEIGHT } = cfg;
    const M = 4, N_IN = 2 * R, N_SPOTS = 64;
    const N_OBS = cfg.n_obstacles, N_FIXED = N_OBS + cfg.n_hazards, N_CIRC = N_FIXED + cfg.n_food;
    const ARENA = 3 * N_FIXED + 3 + 2 * N_SPOTS; // circles, start, spots
    const DT_PING = T * cfg.dt, DECAY = f(Math.exp(-cfg.dt / cfg.tau));
    const REACH = f(cfg.agent_r), BASE = f(cfg.base_cost * DT_PING), GO = f(cfg.v_max * DT_PING);
    const angles = Float32Array.from({ length: R }, (_, i) => cfg.fov / 2 - (i * cfg.fov) / (R - 1));

    const wIn = new Float32Array(N_IN * H), wRec = new Float32Array(H * H);
    const wOut = new Float32Array(H * M), biasH = new Float32Array(H), biasM = new Float32Array(M);
    const thH = new Float32Array(H), thM = new Float32Array(M);
    const parts = [wIn, wRec, wOut, biasH, biasM, thH, thM];
    const size = parts.reduce((n, p) => n + p.length, 0);

    const vH = new Float32Array(H), vM = new Float32Array(M);
    const cur = new Float32Array(H), rec = new Float32Array(H), curM = new Float32Array(M);
    const cx = new Float32Array(N_CIRC), cy = new Float32Array(N_CIRC), cr = new Float32Array(N_CIRC);
    const dx = new Float32Array(N_CIRC), dy = new Float32Array(N_CIRC);
    const d2 = new Float32Array(N_CIRC), r2 = new Float32Array(N_CIRC);
    const events = new Int32Array(R + 1), fired = new Int32Array(H), count = new Int32Array(M);

    function load(genomes, index) {
      let at = index * size;
      for (const p of parts) for (let i = 0; i < p.length; i++) p[i] = genomes[at++];
    }

    // Live the loaded genome in one arena; writes pings lived, food eaten and spikes to out[at..].
    function live(arenas, index, spikeCost, out, at) {
      const base = index * ARENA, spots = base + 3 * N_FIXED + 3;
      for (let k = 0; k < N_CIRC; k++) {
        const fixed = k < N_FIXED, p = fixed ? base + 3 * k : spots + 2 * (k - N_FIXED);
        cx[k] = arenas[p];
        cy[k] = arenas[p + 1];
        cr[k] = fixed ? arenas[p + 2] : cfg.food_r;
        r2[k] = cr[k] * cr[k];
      }
      let x = arenas[spots - 3], y = arenas[spots - 2], heading = arenas[spots - 1];
      let nextSpot = cfg.n_food, energy = cfg.energy_start, steps = 0, food = 0, spikes = 0;
      let nFired = 0;
      const price = f(spikeCost);
      vH.fill(0);
      vM.fill(0);

      while (steps < cfg.max_steps && energy > 0) {
        // hear: a sorted list of substep * N_IN + input
        for (let k = 0; k < N_CIRC; k++) {
          dx[k] = cx[k] - x;
          dy[k] = cy[k] - y;
          d2[k] = f(dx[k] * dx[k]) + f(dy[k] * dy[k]);
        }
        let nEvents = 0;
        for (let i = 0; i < R; i++) {
          const angle = f(heading + angles[i]), c = f(cos(angle)), s = f(sin(angle));
          let dist = Infinity, isFood = 0;
          if (c) dist = f(f(c > 0 ? W - x : -x) / c);
          if (s) dist = min(dist, f(f(s > 0 ? HEIGHT - y : -y) / s));
          for (let k = 0; k < N_CIRC; k++) {
            const along = f(f(dx[k] * c) + f(dy[k] * s));
            if (along <= 0) continue;
            const half2 = f(r2[k] - f(d2[k] - f(along * along)));
            if (half2 <= 0) continue;
            const d = f(along - f(sqrt(half2)));
            if (d < dist) { dist = d; isFood = k >= N_FIXED ? 1 : 0; }
          }
          if (dist >= cfg.sonar_range) continue;
          const lat = min(f(f(max(dist, 0) / cfg.sonar_range) * T_in) | 0, T_in - 1);
          const event = lat * N_IN + i + isFood * R;
          let j = nEvents++;
          for (; j > 0 && events[j - 1] > event; j--) events[j] = events[j - 1];
          events[j] = event;
        }
        events[nEvents] = T * N_IN;

        // think
        count.fill(0);
        let nSpk = 0, e = 0;
        for (let t = 0; t < T; t++) {
          cur.fill(0);
          rec.fill(0);
          for (const end = (t + 1) * N_IN; events[e] < end; e++) {
            const row = (events[e] - t * N_IN) * H;
            for (let j = 0; j < H; j++) cur[j] += wIn[row + j];
          }
          for (let i = 0; i < nFired; i++) {
            const row = fired[i] * H;
            for (let j = 0; j < H; j++) rec[j] += wRec[row + j];
          }
          nFired = 0;
          for (let j = 0; j < H; j++) {
            const v = f(f(vH[j] * DECAY) + f(f(cur[j] + biasH[j]) + rec[j]));
            if (v >= thH[j]) {
              fired[nFired++] = j;
              vH[j] = 0;
            } else vH[j] = v;
          }
          nSpk += nFired;
          curM.fill(0);
          for (let i = 0; i < nFired; i++) {
            const row = fired[i] * M;
            for (let j = 0; j < M; j++) curM[j] += wOut[row + j];
          }
          for (let j = 0; j < M; j++) {
            const v = f(f(vM[j] * DECAY) + f(curM[j] + biasM[j]));
            if (v >= thM[j]) {
              count[j]++;
              nSpk++;
              vM[j] = 0;
            } else vM[j] = v;
          }
        }

        // move
        const thrust = f(min(max((count[0] - count[1]) / cfg.full_thrust, 0), 1));
        const turn = (count[2] - count[3]) * cfg.turn_gain;
        heading = f(heading + f(min(max(turn, -cfg.turn_max), cfg.turn_max)));
        const go = f(GO * thrust);
        x = f(x + f(go * f(cos(heading))));
        y = f(y + f(go * f(sin(heading))));
        // touch
        let pushX = 0, pushY = 0, crash = 0, burn = 0, ate = 0;
        for (let k = 0; k < N_CIRC; k++) {
          const gx = f(x - cx[k]), gy = f(y - cy[k]);
          const gap = f(sqrt(gx * gx + gy * gy)), reach = f(cr[k] + REACH);
          if (gap >= reach) continue;
          if (k < N_OBS) {
            const push = f(f(reach / max(gap, 1e-6)) - 1);
            pushX = f(pushX + f(gx * push));
            pushY = f(pushY + f(gy * push));
            crash = 1;
          } else if (k < N_FIXED) burn = 1;
          else {
            const p = spots + 2 * (nextSpot++ % N_SPOTS);
            cx[k] = arenas[p];
            cy[k] = arenas[p + 1];
            ate++;
          }
        }
        const px = f(x + pushX), py = f(y + pushY);
        x = f(min(max(px, cfg.agent_r), W - cfg.agent_r));
        y = f(min(max(py, cfg.agent_r), HEIGHT - cfg.agent_r));
        if (x !== px || y !== py) crash = 1;
        // pay
        const cost = f(BASE + f(price * nSpk)) + (cfg.crash_cost * crash + cfg.hazard_cost * burn);
        energy = f(min(energy - cost + cfg.food_gain * ate, cfg.energy_max));
        steps++;
        food += ate;
        spikes += nSpk;
      }
      out[at] = steps;
      out[at + 1] = food;
      out[at + 2] = spikes;
    }
    return { load, live, arenaSize: ARENA };
  }

  function workerMain(engine) {
    self.onmessage = ({ data: { genomes, nGenomes, arenas, nArenas, spikeCost } }) => {
      const out = new Float64Array(nGenomes * nArenas * 3);
      for (let g = 0; g < nGenomes; g++) {
        engine.load(genomes, g);
        for (let a = 0; a < nArenas; a++) {
          engine.live(arenas, a, spikeCost, out, (g * nArenas + a) * 3);
        }
      }
      self.postMessage({ out }, [out.buffer]);
    };
    self.postMessage({ ready: true });
  }

  const engine = makeEngine(cfg);

  function packArenas(seeds) {
    const out = new Float32Array(seeds.length * engine.arenaSize);
    seeds.forEach((seed, i) => {
      const a = EchoSim.randomArena(seed);
      out.set([...a.obstacles, ...a.hazards, a.start, ...a.spots].flat(), i * engine.arenaSize);
    });
    return out;
  }

  // Shares jobs (genomes x arenas) between workers, or runs them in short slices on the main
  // thread if workers cannot start.
  class Pool {
    constructor(onError) {
      this.onError = onError;
      this.queue = [];
      this.workers = [];
      this.local = null;
      this.timer = 0;
      this.size = Math.min(Math.max((navigator.hardwareConcurrency || 4) - 2, 1), 8);
      try {
        const source = `"use strict";(${workerMain})((${makeEngine})(${JSON.stringify(cfg)}));`;
        this.url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        for (let i = 0; i < this.size; i++) this.addWorker();
        this.startup = setTimeout(() => {
          for (const w of [...this.workers]) if (!w.ready) this.lose(w);
        }, 15000);
      } catch (err) {
        for (const w of [...this.workers]) this.lose(w);
        if (!this.local) this.runLocally();
      }
    }

    addWorker() {
      const w = { thread: new Worker(this.url), ready: false, task: null };
      this.workers.push(w);
      w.thread.onmessage = ({ data }) => {
        if (data.ready) w.ready = true;
        else {
          const { task } = w;
          w.task = null;
          this.finish(task, data.out);
        }
        this.dispatch();
      };
      w.thread.onerror = event => {
        event.preventDefault();
        this.lose(w);
      };
    }

    // A dead worker's task goes back to the queue; with no worker left the main thread takes over.
    lose(w) {
      const i = this.workers.indexOf(w);
      if (i < 0) return;
      this.workers.splice(i, 1);
      w.thread.terminate();
      if (w.task && !w.task.job.cancelled) this.queue.unshift(w.task);
      w.task = null;
      if (this.workers.length) this.dispatch();
      else this.runLocally();
    }

    // Resolves through done(stats): pings, food and spikes for every genome in every arena.
    submit({ genomes, nGenomes, arenas, nArenas, spikeCost, done }) {
      const job = { genomes, arenas, spikeCost, nGenomes, nArenas, done, cancelled: false,
                    out: new Float64Array(nGenomes * nArenas * 3), left: nGenomes * nArenas };
      // a population is split by genome, a single brain by arena
      const perG = Math.ceil(nGenomes / (this.size * 4));
      const perA = nGenomes > 1 ? nArenas : Math.ceil(nArenas / this.size);
      for (let g = 0; g < nGenomes; g += perG) {
        for (let a = 0; a < nArenas; a += perA) {
          this.queue.push({ job, g, a, nG: Math.min(perG, nGenomes - g),
                            nA: Math.min(perA, nArenas - a) });
        }
      }
      this.dispatch();
      return job;
    }

    cancel(job) {
      job.cancelled = true;
      this.queue = this.queue.filter(task => task.job !== job);
    }

    dispatch() {
      if (this.workers.length === 0) {
        if (this.local && !this.timer && (this.queue.length || this.local.task)) {
          this.timer = setTimeout(() => this.slice(), 0);
        }
        return;
      }
      for (const w of this.workers) {
        if (!w.ready || w.task) continue;
        const task = this.queue.shift();
        if (!task) return;
        const { job, g, a, nG, nA } = task;
        const genomes = job.genomes.slice(g * SIZE, (g + nG) * SIZE);
        const arenas = job.arenas.slice(a * engine.arenaSize, (a + nA) * engine.arenaSize);
        w.task = task;
        w.thread.postMessage({ genomes, nGenomes: nG, arenas, nArenas: nA,
                               spikeCost: job.spikeCost }, [genomes.buffer, arenas.buffer]);
      }
    }

    finish({ job, g, a, nG, nA }, out) {
      if (job.cancelled) return;
      for (let i = 0; i < nG; i++) {
        job.out.set(out.subarray(i * nA * 3, (i + 1) * nA * 3), ((g + i) * job.nArenas + a) * 3);
      }
      job.left -= nG * nA;
      if (job.left === 0) job.done(job.out);
    }

    runLocally() {
      this.local = { task: null, at: 0, out: null };
      this.onError("Web workers are not available; training continues more slowly in the page.");
      this.dispatch();
    }

    slice() {
      const { local } = this, stop = performance.now() + 10;
      this.timer = 0;
      do {
        if (!local.task || local.task.job.cancelled) {
          local.task = this.queue.shift();
          if (!local.task) return;
          local.at = 0;
          local.out = new Float64Array(local.task.nG * local.task.nA * 3);
        }
        const { task, at } = local, { job, nG, nA } = task;
        engine.load(job.genomes, task.g + Math.floor(at / nA));
        engine.live(job.arenas, task.a + (at % nA), job.spikeCost, local.out, at * 3);
        if (++local.at === nG * nA) {
          local.task = null;
          this.finish(task, local.out);
        }
      } while (performance.now() < stop);
      this.dispatch();
    }

    dispose() {
      clearTimeout(this.startup);
      clearTimeout(this.timer);
      for (const w of this.workers) w.thread.terminate();
      this.workers = [];
      this.queue = [];
      this.local = null;
      if (this.url) URL.revokeObjectURL(this.url);
    }
  }

  // sfc32 with its state in the open, so that a saved run continues with the same numbers.
  class Random {
    constructor(state) { this.state = Uint32Array.from(state); }

    static seeded(seed) {
      const rng = new Random([seed, seed ^ 0x9e3779b9, 0x243f6a88, 1]);
      for (let i = 0; i < 20; i++) rng.uniform();
      return rng;
    }

    uniform() {
      const s = this.state, t = (s[0] + s[1] + s[3]) >>> 0;
      s[3]++;
      s[0] = s[1] ^ (s[1] >>> 9);
      s[1] = s[2] + (s[2] << 3);
      s[2] = ((s[2] << 21) | (s[2] >>> 11)) + t;
      return t / 4294967296;
    }

    normal() {
      return Math.sqrt(-2 * Math.log(1 - this.uniform())) * Math.cos(2 * Math.PI * this.uniform());
    }

    below(n) { return Math.floor(this.uniform() * n); }
  }

  function hash(...values) {
    let h = 0x811c9dc5;
    for (const v of values) {
      h = Math.imul(h ^ v, 0xcc9e2d51);
      h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
      h ^= h >>> 13;
    }
    return h >>> 0;
  }

  // The top bit keeps the arena seeds of training and test apart.
  const trainSeeds = (seed, gen) =>
    Array.from({ length: N_ARENAS }, (_, i) => hash(seed, gen, i) >>> 1);
  const testSeeds = Array.from({ length: N_TEST }, (_, i) => (0x80000000 + i) >>> 0);

  function toBase64(array) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(text);
  }
  const fromBase64 = text => new Float32Array(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer);

  // Same format as ECHO_DATA.brains.
  function toBrain(genomes, index, label) {
    const brain = { label };
    let at = index * SIZE;
    for (const [key, len] of FIELDS) {
      brain[key] = toBase64(genomes.subarray(at, at + len));
      at += len;
    }
    return brain;
  }

  function fromBrain(brain) {
    const genome = new Float32Array(SIZE);
    let at = 0;
    for (const [key, len] of FIELDS) {
      const w = typeof brain[key] === "string" ? fromBase64(brain[key]) : brain[key];
      if (!w || w.length !== len) throw new Error(`brain has a bad ${key}`);
      genome.set(w, at);
      at += len;
    }
    return genome;
  }

  // Random, unstructured brains; a per-genome threshold gain spreads them from calm to manic.
  function randomGenomes(rng, pop) {
    const genomes = new Float32Array(pop * SIZE);
    let at = 0;
    for (let g = 0; g < pop; g++) {
      const gain = Math.exp(0.4 * rng.normal());
      for (const [key, len, mean, spread] of FIELDS) {
        for (let i = 0; i < len; i++) {
          const v = mean + spread * rng.normal();
          genomes[at++] = key === "th_h" ? Math.max(gain * v, TH_MIN)
            : key === "th_m" ? Math.max(v, TH_MIN) : v;
        }
      }
    }
    return genomes;
  }

  function mutate(rng, genomes, index, sigma) {
    let at = index * SIZE;
    for (const [key, len] of FIELDS) {
      const start = at;
      for (; at < start + len; at++) {
        if (rng.uniform() < MUTATED) genomes[at] += sigma * rng.normal();
      }
      if (key === "th_h") { // whole-brain excitability drifts too, unbiased in log space
        const drift = Math.exp(2 * sigma * rng.normal());
        for (let i = start; i < at; i++) genomes[i] *= drift;
      }
      if (key.startsWith("th")) {
        for (let i = start; i < at; i++) genomes[i] = Math.max(genomes[i], TH_MIN);
      }
    }
  }

  // The first generation: random brains, or one brain and its mutated copies. Each founds a family.
  function firstPopulation(rng, origin, pop) {
    const sigma = new Float32Array(pop).fill(SIGMA);
    const family = Array.from({ length: pop }, (_, g) => g);
    if (origin === "random") return { genomes: randomGenomes(rng, pop), sigma, family };
    const parent = fromBrain(origin), genomes = new Float32Array(pop * SIZE);
    for (let g = 0; g < pop; g++) {
      genomes.set(parent, g * SIZE);
      if (g > 0) mutate(rng, genomes, g, SIGMA);
    }
    return { genomes, sigma, family };
  }

  // Next generation: elites unchanged, the rest are mutated tournament winners.
  function breed(rng, parents, pop) {
    const { fitness } = parents, n = fitness.length;
    const genomes = new Float32Array(pop * SIZE), sigma = new Float32Array(pop);
    const family = [];
    const ranked = Array.from(fitness.keys()).sort((a, b) => fitness[b] - fitness[a]);
    for (let g = 0; g < pop; g++) {
      let from = ranked[g];
      if (g >= N_ELITE) {
        from = rng.below(n);
        for (let k = 1; k < K_TOUR; k++) {
          const rival = rng.below(n);
          if (fitness[rival] > fitness[from]) from = rival;
        }
      }
      genomes.set(parents.genomes.subarray(from * SIZE, (from + 1) * SIZE), g * SIZE);
      sigma[g] = parents.sigma[from];
      family[g] = parents.family[from];
      if (g >= N_ELITE) {
        // each lineage carries its own step size, which mutates first and is selected with the brain
        sigma[g] = Math.min(Math.max(sigma[g] * Math.exp(0.25 * rng.normal()), SIGMA_MIN), SIGMA_MAX);
        mutate(rng, genomes, g, sigma[g]);
      }
    }
    return { genomes, sigma, family };
  }

  // Golden-ratio steps keep the hues of neighbouring founders far apart.
  const familyTag = id => ({ id, hue: (id * 0.6180339887498949) % 1 });

  function largestFamilies(family) {
    const size = new Map();
    for (const id of family) size.set(id, (size.get(id) || 0) + 1);
    const families = [...size].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_FAMILIES)
      .map(([id, n]) => ({ ...familyTag(id), share: n / family.length }));
    return { families, familyCount: size.size };
  }

  // Per-genome means over the arenas.
  function score(out, nGenomes, nArenas) {
    const s = { fitness: [], food: [], surv: [], rate: [] };
    for (let g = 0; g < nGenomes; g++) {
      let steps = 0, food = 0, spikes = 0;
      for (let i = g * nArenas * 3; i < (g + 1) * nArenas * 3; i += 3) {
        steps += out[i];
        food += out[i + 1];
        spikes += out[i + 2];
      }
      const seconds = steps * DT_PING;
      s.fitness.push((seconds + cfg.food_bonus * food) / nArenas);
      s.food.push(food / nArenas);
      s.surv.push(seconds / nArenas);
      s.rate.push(spikes / (seconds * (N_HID + N_MOTOR)));
    }
    return s;
  }

  const mean = a => a.reduce((sum, v) => sum + v, 0) / a.length;

  class EchoTrainer {
    constructor({ from = "random", seed = Math.random() * 2 ** 32, spikeCost, pop } = {}) {
      this.running = false;
      this.disposed = false;
      this.onGeneration = this.onTest = this.onError = null;
      this.pool = null;
      this.job = null;      // rollouts of the generation in flight
      this.testing = false;
      this.run = 0;         // changes on every start and pause
      if (from && typeof from === "object" && from.genomes !== undefined) this.restore(from);
      else {
        const origin = typeof from === "string" && from !== "random" ? ECHO_DATA.brains[from] : from;
        if (!origin) throw new Error(`unknown brain: ${from}`);
        if (origin !== "random") fromBrain(origin); // fail now, not in the first generation
        this.origin = origin;
        this.seed = seed >>> 0;
        this.rng = Random.seeded(this.seed);
        this.generation = 0;
        this.parents = null; // the last evaluated population: { genomes, sigma, family, fitness }
        this.history = [];
        this.milestones = [];
        this.milestoneStep = 50;
        this.best = null;    // the champion with the best test: { generation, brain, food }
        this.pending = [];   // champions waiting for their test: { generation, brain, spikeCost }
        this.spikeCost = cfg.spike_cost;
        this.pop = 120;
      }
      if (spikeCost !== undefined) this.spikeCost = spikeCost;
      if (pop !== undefined) this.pop = pop;
    }

    start() {
      if (this.running || this.disposed) return;
      this.running = true;
      this.run++;
      if (!this.pool) this.pool = new Pool(msg => this.emit("onError", msg));
      this.testNext();
      this.evolve();
    }

    // Drops the generation in flight; start() repeats it with the same random numbers.
    pause() {
      if (!this.running) return;
      this.running = false;
      this.run++;
      if (this.job) this.pool.cancel(this.job);
      this.job = null;
    }

    dispose() {
      this.pause();
      this.disposed = true;
      if (this.pool) this.pool.dispose();
      this.pool = null;
    }

    // A listener that throws must not stop the training.
    emit(name, info) {
      if (this.disposed || !this[name]) return;
      try {
        this[name](info);
      } catch (err) {
        setTimeout(() => { throw err; });
      }
    }

    // Nothing in the saved state changes before the whole generation has been evaluated.
    evolve() {
      const t0 = performance.now(), generation = this.generation + 1;
      const spikeCost = Math.max(Number(this.spikeCost) || 0, 0);
      const pop = Math.min(Math.max(Math.round(Number(this.pop)) || 120, POP_MIN), POP_MAX);
      const rng = new Random(this.rng.state);
      const next = this.parents ? breed(rng, this.parents, pop)
        : firstPopulation(rng, this.origin, pop);
      this.job = this.pool.submit({
        genomes: next.genomes, nGenomes: pop, spikeCost,
        arenas: packArenas(trainSeeds(this.seed, generation)), nArenas: N_ARENAS,
        done: out => {
          this.job = null;
          const s = score(out, pop, N_ARENAS);
          const best = s.fitness.indexOf(Math.max(...s.fitness));
          this.generation = generation;
          this.rng = rng;
          this.parents = { ...next, fitness: s.fitness };
          const champion = toBrain(next.genomes, best, `Generation ${generation}`);
          champion.family = familyTag(next.family[best]);
          const { families, familyCount } = largestFamilies(next.family);
          const info = {
            generation, fitMax: s.fitness[best], fitMean: mean(s.fitness), rateMean: mean(s.rate),
            foodMean: mean(s.food), foodBest: s.food[best], survMean: mean(s.surv),
            familyCount, ms: performance.now() - t0,
          };
          this.record(info);
          if (this.isTested(generation) || this.isMilestone(generation)) {
            this.pending.push({ generation, brain: champion, spikeCost });
            this.testNext();
          }
          const { run } = this;
          this.emit("onGeneration", { ...info, families, champion });
          if (this.run === run) this.evolve();
        },
      });
    }

    // Long runs keep the recent past in full and every other entry of the older half.
    record(info) {
      this.history.push(info);
      if (this.history.length <= MAX_HISTORY) return;
      const half = MAX_HISTORY / 2;
      this.history.splice(0, half, ...this.history.slice(0, half).filter((_, i) => i % 2 === 0));
    }

    isTested(gen) { return gen === 1 || gen % TEST_EVERY === 0; }

    isMilestone(gen) { return EARLY_MILESTONES.includes(gen) || gen % this.milestoneStep === 0; }

    // Tests run one at a time beside the training. A champion leaves the list once its result is in.
    testNext() {
      if (this.testing || !this.pool || !this.pending.length) return;
      this.testing = true;
      const { generation, brain, spikeCost } = this.pending[0];
      this.testArenas ||= packArenas(testSeeds);
      this.pool.submit({
        genomes: fromBrain(brain), nGenomes: 1, spikeCost, arenas: this.testArenas, nArenas: N_TEST,
        done: out => {
          this.testing = false;
          this.pending.shift();
          const s = score(out, 1, N_TEST), food = s.food[0];
          let ss = 0;
          for (let i = 1; i < out.length; i += 3) ss += (out[i] - food) ** 2;
          const foodSe = Math.sqrt(ss / (N_TEST - 1) / N_TEST);
          if (this.isMilestone(generation)) this.addMilestone({ generation, brain, food });
          const tested = this.isTested(generation);
          if (tested && !(food <= this.best?.food)) this.best = { generation, brain, food };
          this.testNext();
          if (tested) {
            this.emit("onTest", { generation, food, foodSe, surv: s.surv[0], rate: s.rate[0], brain });
          }
        },
      });
    }

    addMilestone(milestone) {
      this.milestones.push(milestone);
      while (this.milestones.length > MAX_MILESTONES) {
        this.milestoneStep *= 2;
        const kept = this.milestones.filter(m => this.isMilestone(m.generation));
        this.milestones.splice(0, Infinity, ...kept);
      }
    }

    save() {
      const { parents } = this;
      return {
        version: 1, origin: this.origin, seed: this.seed, spikeCost: this.spikeCost, pop: this.pop,
        generation: this.generation, rng: Array.from(this.rng.state),
        genomes: parents && toBase64(parents.genomes), sigma: parents && Array.from(parents.sigma),
        fitness: parents && [...parents.fitness], families: parents && [...parents.family],
        best: this.best && { ...this.best },
        history: this.history.map(h => ({ ...h })), milestones: this.milestones.map(m => ({ ...m })),
        milestoneStep: this.milestoneStep, pending: this.pending.map(p => ({ ...p })),
      };
    }

    restore(saved) {
      const { origin, seed, spikeCost, pop, generation, milestoneStep } = saved;
      const genomes = saved.genomes && fromBase64(saved.genomes);
      const n = genomes ? genomes.length / SIZE : 0;
      if (saved.version !== 1 || (generation > 0 && !n)
          || (n && (saved.sigma.length !== n || saved.fitness.length !== n
            || saved.families.length !== n))) {
        throw new Error("this saved training run cannot be read");
      }
      Object.assign(this, { origin, seed, spikeCost, pop, generation, milestoneStep });
      this.rng = new Random(saved.rng);
      this.parents = n ? { genomes, sigma: Float32Array.from(saved.sigma), family: [...saved.families],
                           fitness: [...saved.fitness] } : null;
      this.best = saved.best && { ...saved.best };
      this.history = saved.history.map(h => ({ ...h }));
      this.milestones = saved.milestones.map(m => ({ ...m }));
      this.pending = saved.pending.map(p => ({ ...p }));
    }
  }

  window.EchoTrainer = EchoTrainer;
})();
