// Browser port of src/env.py and src/snn.py for one animal in one arena.
// Math.fround keeps the arithmetic in float32, like the NumPy original.
(() => {
  "use strict";
  const { cfg, brains } = window.ECHO_DATA;
  const f = Math.fround;
  const { T, n_rays: R, n_hidden: H, T_in } = cfg;
  const N_IN = 2 * R;
  const M = 4; // forward, brake, left, right
  const DT_PING = T * cfg.dt;
  const DECAY = f(Math.exp(-cfg.dt / cfg.tau));
  const ANGLES = Float32Array.from({ length: R }, (_, i) => cfg.fov / 2 - (i * cfg.fov) / (R - 1));

  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const circle = ([x, y, r]) => ({ x: f(x), y: f(y), r: f(r) });

  // Weights are base64 float32, or any array of numbers.
  function decode(brain) {
    const out = {};
    for (const key of ["w_in", "w_rec", "w_out", "bias_h", "bias_m", "th_h", "th_m"]) {
      const w = brain[key];
      out[key] = typeof w === "string"
        ? new Float32Array(Uint8Array.from(atob(w), c => c.charCodeAt(0)).buffer)
        : Float32Array.from(w);
    }
    return out;
  }
  const decoded = Object.fromEntries(Object.entries(brains).map(([k, b]) => [k, decode(b)]));

  // current[j] = bias[j] + sum of w[i][j] over the inputs i that spiked
  function drive(current, spk, offset, nPre, w, bias) {
    const n = current.length;
    current.fill(0);
    for (let i = 0; i < nPre; i++) {
      if (spk[offset + i]) for (let j = 0; j < n; j++) current[j] += w[i * n + j];
    }
    for (let j = 0; j < n; j++) current[j] += bias[j];
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class EchoSim {
    static cfg = cfg;

    // Same placement rules as make_arenas, with a different random generator.
    static randomArena(seed = Math.random() * 2 ** 32) {
      const rand = mulberry32(seed);
      const uniform = (lo, hi) => lo + (hi - lo) * rand();
      const circles = [];
      const free = (r, gap) => {
        for (;;) {
          const x = uniform(r + 0.1, cfg.W - r - 0.1);
          const y = uniform(r + 0.1, cfg.H - r - 0.1);
          if (circles.every(c => Math.hypot(x - c[0], y - c[1]) > r + c[2] + gap)) return [x, y];
        }
      };
      for (const [lo, hi, n] of [[0.5, 0.9, cfg.n_obstacles], [0.4, 0.6, cfg.n_hazards]]) {
        for (let i = 0; i < n; i++) {
          const r = uniform(lo, hi);
          circles.push([...free(r, 0.7), r]);
        }
      }
      return {
        obstacles: circles.slice(0, cfg.n_obstacles),
        hazards: circles.slice(cfg.n_obstacles),
        start: [...free(cfg.agent_r, 0.5), uniform(-Math.PI, Math.PI)],
        spots: Array.from({ length: 64 }, () => free(cfg.food_r, 0.3)),
      };
    }

    constructor(brain, arena, { sense = "intact", spikeCost = cfg.spike_cost } = {}) {
      this.sense = sense;
      this.spikeCost = spikeCost;
      this.setBrain(brain);
      this.reset(arena || window.ECHO_DATA.showcase);
    }

    // Swap the network in place; the body and the world stay as they are.
    // Takes a key of ECHO_DATA.brains or a brain object.
    setBrain(brain) {
      const named = typeof brain === "string";
      if (named ? !decoded[brain] : !brain) throw new Error(`unknown brain: ${brain}`);
      this.brainKey = named ? brain : null;
      this.brain = named ? decoded[brain] : decode(brain);
      this.clearState();
    }

    clearState() {
      this.vH = new Float32Array(H);
      this.vM = new Float32Array(M);
      this.sH = new Uint8Array(H); // hidden spikes of the last substep, for the recurrence
    }

    // Without an argument, restart the current arena as it was first given.
    reset(arena = this.arena) {
      this.arena = arena;
      this.obstacles = arena.obstacles.map(circle);
      this.hazards = arena.hazards.map(circle);
      this.food = arena.spots.slice(0, cfg.n_food).map(([x, y]) => circle([x, y, cfg.food_r]));
      this.nextSpot = cfg.n_food;
      const [x, y, heading] = arena.start.map(f);
      this.agent = { x, y, heading, energy: cfg.energy_start, alive: true,
                     time: 0, eaten: 0, hits: 0, spikes: 0 };
      this.steps = 0;
      this.frame = null;
      this.clearState();
    }

    // Nearest hit along one ray; walls and hazards both count as danger.
    raycast(angle) {
      const { x, y } = this.agent;
      const c = f(Math.cos(angle)), s = f(Math.sin(angle));
      let dist = Infinity, kind = 0;
      if (c) dist = f(f(c > 0 ? cfg.W - x : -x) / c);
      if (s) dist = Math.min(dist, f(f(s > 0 ? cfg.H - y : -y) / s));
      const scan = (items, k) => {
        for (const o of items) {
          const dx = f(o.x - x), dy = f(o.y - y);
          const along = f(f(dx * c) + f(dy * s));
          const off2 = f(f(f(dx * dx) + f(dy * dy)) - f(along * along));
          const half2 = f(f(f(o.r) * f(o.r)) - off2);
          if (half2 <= 0 || along <= 0) continue;
          const d = f(along - f(Math.sqrt(half2)));
          if (d < dist) { dist = d; kind = k; }
        }
      };
      scan(this.obstacles, 0);
      scan(this.hazards, 0);
      scan(this.food, 1);
      dist = Math.max(dist, 0);
      return dist >= cfg.sonar_range ? { dist: cfg.sonar_range, kind: -1 } : { dist, kind };
    }

    // Latency code: the nearer the hit, the earlier the spike.
    echoes(rays) {
      const spk = new Uint8Array(T * N_IN);
      if (this.sense === "deaf") return spk;
      rays.forEach(({ dist, kind }, i) => {
        if (kind < 0) return;
        const lat = this.sense === "scrambled"
          ? Math.floor(Math.random() * T_in)
          : Math.min(Math.floor(f(f(dist / cfg.sonar_range) * T_in)), T_in - 1);
        spk[lat * N_IN + i + kind * R] = 1;
      });
      return spk;
    }

    // Run T substeps; hidV is sampled before the reset, so it crosses threshold on spikes.
    think(inSpk) {
      const { brain: b, vH, vM, sH } = this;
      const hidSpk = new Uint8Array(T * H), motSpk = new Uint8Array(T * M);
      const hidV = new Float32Array(T * H);
      const curH = new Float32Array(H), recH = new Float32Array(H), curM = new Float32Array(M);
      const none = new Float32Array(H);
      for (let t = 0; t < T; t++) {
        drive(curH, inSpk, t * N_IN, N_IN, b.w_in, b.bias_h);
        drive(recH, sH, 0, H, b.w_rec, none);
        for (let j = 0; j < H; j++) {
          const v = f(f(vH[j] * DECAY) + f(curH[j] + recH[j]));
          const s = v >= b.th_h[j] ? 1 : 0;
          hidV[t * H + j] = v;
          hidSpk[t * H + j] = sH[j] = s;
          vH[j] = s ? 0 : v;
        }
        drive(curM, sH, 0, H, b.w_out, b.bias_m);
        for (let j = 0; j < M; j++) {
          const v = f(f(vM[j] * DECAY) + curM[j]);
          const s = v >= b.th_m[j] ? 1 : 0;
          motSpk[t * M + j] = s;
          vM[j] = s ? 0 : v;
        }
      }
      return { hidSpk, motSpk, hidV };
    }

    // Eaten food moves to the next listed spot that no edited obstacle or hazard covers.
    respawn(item) {
      const { spots } = this.arena;
      const solid = [...this.obstacles, ...this.hazards];
      for (let i = 0; i < spots.length; i++) {
        const [x, y] = spots[this.nextSpot++ % spots.length];
        if (solid.some(o => Math.hypot(x - o.x, y - o.y) < o.r + item.r)) continue;
        item.x = f(x);
        item.y = f(y);
        return true;
      }
      return false;
    }

    // Advance one ping (80 ms). Once dead, nothing changes and the last frame is returned.
    step() {
      const a = this.agent;
      if (!a.alive) return this.frame;

      // hear
      const rays = Array.from(ANGLES, angle => ({ angle, ...this.raycast(f(a.heading + angle)) }));
      const inSpk = this.echoes(rays);
      // think
      const { hidSpk, motSpk, hidV } = this.think(inSpk);
      const count = [0, 0, 0, 0];
      let nSpk = 0;
      for (const s of hidSpk) nSpk += s;
      motSpk.forEach((s, i) => { count[i % M] += s; nSpk += s; });
      // move
      const [fwd, brake, left, right] = count;
      const thrust = f(clamp((fwd - brake) / cfg.full_thrust, 0, 1));
      const steer = f(clamp((left - right) * cfg.turn_gain, -cfg.turn_max, cfg.turn_max));
      a.heading = f(a.heading + steer);
      const go = f(f(cfg.v_max * DT_PING) * thrust);
      let x = f(a.x + f(go * f(Math.cos(a.heading))));
      let y = f(a.y + f(go * f(Math.sin(a.heading))));
      // touch: solids push the body out, hazards burn, food is eaten
      const gap = o => f(Math.hypot(f(x - o.x), f(y - o.y)));
      const reach = o => f(f(o.r) + f(cfg.agent_r));
      const touches = o => gap(o) < reach(o);
      const burn = this.hazards.some(touches);
      const eaten = this.food.filter(touches);
      let pushX = 0, pushY = 0, crash = false;
      for (const o of this.obstacles) {
        if (!touches(o)) continue;
        const push = f(f(reach(o) / Math.max(gap(o), 1e-6)) - 1);
        pushX = f(pushX + f(f(x - o.x) * push));
        pushY = f(pushY + f(f(y - o.y) * push));
        crash = true;
      }
      x = f(x + pushX);
      y = f(y + pushY);
      a.x = f(clamp(x, cfg.agent_r, cfg.W - cfg.agent_r));
      a.y = f(clamp(y, cfg.agent_r, cfg.H - cfg.agent_r));
      crash = crash || a.x !== x || a.y !== y;
      for (const item of eaten) {
        if (!this.respawn(item)) this.food.splice(this.food.indexOf(item), 1);
      }
      // pay
      const cost = {
        base: cfg.base_cost * DT_PING,
        spikes: this.spikeCost * nSpk,
        damage: cfg.crash_cost * crash + cfg.hazard_cost * burn,
      };
      const spent = f(f(cost.base) + f(f(this.spikeCost) * nSpk));
      a.energy = f(Math.min(a.energy - (spent + cost.damage)
                            + cfg.food_gain * eaten.length, cfg.energy_max));
      a.alive = a.energy > 0;
      a.time = ++this.steps * DT_PING;
      a.eaten += eaten.length;
      a.hits += crash || burn ? 1 : 0;
      a.spikes += nSpk;
      this.frame = { rays, inSpk, hidSpk, motSpk, hidV, thrust, steer, cost,
                     ate: eaten.length > 0, hit: crash || burn,
                     rate: nSpk / ((H + M) * DT_PING) };
      return this.frame;
    }
  }

  window.EchoSim = EchoSim;
})();
