"""Dark arena, analytic sonar and batched rollouts."""
from dataclasses import dataclass

import numpy as np

from .snn import LIFPopulation


@dataclass(frozen=True)
class Config:
    # arena
    W: float = 14.0
    H: float = 10.0
    n_obstacles: int = 4
    n_hazards: int = 4
    n_food: int = 6
    food_r: float = 0.35
    agent_r: float = 0.25
    # sonar: one ping = T substeps, echoes arrive in the first T_in
    n_rays: int = 11
    fov: float = 2.1
    sonar_range: float = 8.0
    T: int = 16
    T_in: int = 12
    dt: float = 0.005
    # brain
    n_hidden: int = 32
    tau: float = 0.03
    # motion
    v_max: float = 2.5
    full_thrust: float = 6.0   # net forward spikes per ping for full speed
    turn_gain: float = 0.12    # rad per net left/right spike
    turn_max: float = 0.6      # rad per ping
    # energy
    energy_max: float = 100.0
    energy_start: float = 50.0
    base_cost: float = 5.0     # per second, alive or idle
    spike_cost: float = 0.008  # per hidden or motor spike
    food_gain: float = 25.0
    crash_cost: float = 1.0    # per ping touching a wall or obstacle
    hazard_cost: float = 4.0   # per ping inside a hazard
    # episode and fitness
    max_steps: int = 400
    food_bonus: float = 10.0   # fitness = seconds survived + food_bonus * food eaten

    @property
    def dt_ping(self):
        return self.T * self.dt

    @property
    def n_in(self):
        return 2 * self.n_rays

    @property
    def ray_angles(self):
        return np.linspace(self.fov / 2, -self.fov / 2, self.n_rays, dtype=np.float32)


def make_arenas(seeds, cfg, n_spots=64):
    """Build one arena per seed. Food respawns walk through a per-arena list of free spots."""
    out = {"obstacles": [], "hazards": [], "spots": [], "start": []}
    size = np.array([cfg.W, cfg.H])
    for seed in seeds:
        rng = np.random.default_rng(seed)

        def free(circles, r, gap):
            while True:
                p = rng.uniform(r + 0.1, size - r - 0.1)
                if all(np.hypot(*(p - c[:2])) > r + c[2] + gap for c in circles):
                    return p
        circles = []
        for lo, hi, n in ((0.5, 0.9, cfg.n_obstacles), (0.4, 0.6, cfg.n_hazards)):
            for _ in range(n):
                r = rng.uniform(lo, hi)
                circles.append(np.array([*free(circles, r, 0.7), r]))
        out["obstacles"].append(circles[:cfg.n_obstacles])
        out["hazards"].append(circles[cfg.n_obstacles:])
        out["start"].append([*free(circles, cfg.agent_r, 0.5), rng.uniform(-np.pi, np.pi)])
        out["spots"].append([free(circles, cfg.food_r, 0.3) for _ in range(n_spots)])
    return {k: np.array(v, np.float32) for k, v in out.items()}


def raycast(x, y, ang, circles, cfg):
    """Nearest hit per ray. x,y (...,), ang (...,R), circles (...,C,3) -> distance and circle index.

    Index -1 is a wall; distances are not range-limited.
    """
    c, s = np.cos(ang), np.sin(ang)
    with np.errstate(divide="ignore", invalid="ignore"):
        wall_x = np.where(c > 0, cfg.W - x[..., None], -x[..., None]) / c
        wall_y = np.where(s > 0, cfg.H - y[..., None], -y[..., None]) / s
    wall = np.fmin(wall_x, wall_y)
    dx = (circles[..., 0] - x[..., None])[..., None, :]
    dy = (circles[..., 1] - y[..., None])[..., None, :]
    along = dx * c[..., None] + dy * s[..., None]
    half2 = circles[..., None, :, 2] ** 2 - (dx * dx + dy * dy - along * along)
    dist = np.where((half2 > 0) & (along > 0), along - np.sqrt(np.maximum(half2, 0)), np.inf)
    idx = dist.argmin(-1)
    near = np.take_along_axis(dist, idx[..., None], -1)[..., 0]
    return np.maximum(np.minimum(near, wall), 0), np.where(near < wall, idx, -1)


def echoes(dist, kind, cfg, sense="intact", rng=None):
    """Latency-code ray hits into input spikes (...,T,2R). `sense` can lesion the ear."""
    spk = np.zeros((*dist.shape[:-1], cfg.T, cfg.n_in), np.float32)
    if sense == "deaf":
        return spk
    lat = np.minimum((dist / cfg.sonar_range * cfg.T_in).astype(int), cfg.T_in - 1)
    if sense == "scrambled":
        lat = rng.integers(0, cfg.T_in, lat.shape)
    where = np.nonzero(kind >= 0)
    spk[(*where[:-1], lat[where], where[-1] + kind[where] * cfg.n_rays)] = 1
    return spk


def rollout(genomes, arenas, cfg, sense="intact", rng=None, record=False):
    """Live P genomes in A arenas each. Returns per-(P,A) statistics, plus a trace if `record`.

    The trace is for the first genome in the first arena. hid_v is sampled before the reset (so it
    crosses threshold on spikes) and rounded to 1/256 to keep the file small.
    """
    pop, n_ar = len(genomes["w_in"]), len(arenas["start"])
    shape = (pop, n_ar)

    def tile(a):
        return np.broadcast_to(a, (pop, *a.shape))
    net = LIFPopulation(genomes, n_ar, np.exp(-cfg.dt / cfg.tau))
    x, y, th = (tile(arenas["start"])[..., i].copy() for i in range(3))
    fixed = np.concatenate([arenas["obstacles"], arenas["hazards"]], 1)
    n_fixed, n_obs = fixed.shape[1], cfg.n_obstacles
    spots, ar_idx = arenas["spots"], np.arange(n_ar)[None, :, None]
    circles = np.empty((*shape, n_fixed + cfg.n_food, 3), np.float32)
    circles[:, :, :n_fixed] = fixed
    circles[:, :, n_fixed:, 2] = cfg.food_r
    food_id = np.broadcast_to(np.arange(cfg.n_food), (*shape, cfg.n_food)).copy()
    circles[:, :, n_fixed:, :2] = spots[ar_idx, food_id]
    next_id = np.full(shape, cfg.n_food)
    energy = np.full(shape, cfg.energy_start, np.float32)
    alive = np.ones(shape, bool)
    stats = {k: np.zeros(shape) for k in ("steps", "food", "spikes", "hits", "near")}
    log = []

    for _ in range(cfg.max_steps):
        # hear
        dist, idx = raycast(x, y, th[..., None] + cfg.ray_angles, circles, cfg)
        kind = np.where(dist >= cfg.sonar_range, -1, (idx >= n_fixed).astype(int))
        in_spk = echoes(dist, kind, cfg, sense, rng)
        # think
        hid, mot, volt = net.ping(in_spk)
        n_spk = hid.sum((2, 3)) + mot.sum((2, 3))
        # move
        fwd, brake, left, right = np.moveaxis(mot.sum(2), -1, 0)
        thrust = np.clip((fwd - brake) / cfg.full_thrust, 0, 1)
        steer = np.clip((left - right) * cfg.turn_gain, -cfg.turn_max, cfg.turn_max)
        if record:
            before = dict(pos=np.array([x[0, 0], y[0, 0]]), heading=th[0, 0], energy=energy[0, 0],
                          food=circles[0, 0, n_fixed:].copy())
        th = th + steer * alive
        step = cfg.v_max * cfg.dt_ping * thrust * alive
        x, y = x + step * np.cos(th), y + step * np.sin(th)
        # touch: solids push the body out, hazards burn, food is eaten
        dx, dy = x[..., None] - circles[..., 0], y[..., None] - circles[..., 1]
        gap = np.hypot(dx, dy)
        touch = gap < circles[..., 2] + cfg.agent_r
        push = np.where(touch, (circles[..., 2] + cfg.agent_r) / np.maximum(gap, 1e-6) - 1, 0)
        x = x + (dx * push)[..., :n_obs].sum(-1)
        y = y + (dy * push)[..., :n_obs].sum(-1)
        cx = np.clip(x, cfg.agent_r, cfg.W - cfg.agent_r)
        cy = np.clip(y, cfg.agent_r, cfg.H - cfg.agent_r)
        crash = touch[..., :n_obs].any(-1) | (cx != x) | (cy != y)
        burn = touch[..., n_obs:n_fixed].any(-1)
        x, y = cx, cy
        eaten = touch[..., n_fixed:] & alive[..., None]
        n_eaten = eaten.sum(-1)
        if n_eaten.any():
            p, a, f = np.nonzero(eaten)
            new = next_id[p, a] + (np.cumsum(eaten, -1) - 1)[p, a, f]
            circles[p, a, n_fixed + f, :2] = spots[a, new % spots.shape[1]]
            next_id += n_eaten
        # pay
        stats["steps"] += alive
        stats["food"] += n_eaten
        stats["spikes"] += n_spk * alive
        stats["hits"] += (crash | burn) & alive
        stats["near"] += ((kind == 0) & (dist < 1.2)).any(-1) & alive
        cost = (cfg.base_cost * cfg.dt_ping + cfg.spike_cost * n_spk
                + cfg.crash_cost * crash + cfg.hazard_cost * burn)
        energy = np.where(alive, np.minimum(energy - cost + cfg.food_gain * n_eaten,
                                            cfg.energy_max), energy).astype(np.float32)
        if record:
            log.append(dict(before, ray_dist=np.minimum(dist[0, 0], cfg.sonar_range),
                            ray_hit=kind[0, 0], ate=n_eaten[0, 0] > 0,
                            hit=(crash | burn)[0, 0], in_spk=in_spk[0, 0] > 0,
                            hid_spk=hid[0, 0] > 0, mot_spk=mot[0, 0] > 0, hid_v=np.round(volt[0, 0] * 256) / 256,
                            thrust=thrust[0, 0], steer=steer[0, 0]))
        alive = alive & (energy > 0)
        if not alive.any():
            break

    n_neurons = net.v_h.shape[-1] + net.v_m.shape[-1]
    seconds = stats["steps"] * cfg.dt_ping
    stats.update(surv=seconds, rate=stats["spikes"] / (n_neurons * seconds),
                 fitness=seconds + cfg.food_bonus * stats["food"])
    if not record:
        return stats
    trace = {k: np.array([row[k] for row in log]) for k in log[0]}
    trace = {k: v.astype(np.float32) if v.dtype == np.float64 else v for k, v in trace.items()}
    trace.update(energy_max=cfg.energy_max, alive_steps=len(log), max_steps=cfg.max_steps,
                 ray_angles=cfg.ray_angles, sonar_range=cfg.sonar_range, W=cfg.W, H=cfg.H,
                 agent_r=cfg.agent_r, obstacles=arenas["obstacles"][0],
                 hazards=arenas["hazards"][0], v_th=genomes["th_h"][0],
                 dt_ping=cfg.dt_ping, T=cfg.T)
    return stats, trace
