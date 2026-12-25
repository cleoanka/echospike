"""Genetic algorithm: elitism, tournament selection, Gaussian mutation with self-adaptive sigma."""
import numpy as np

from .env import make_arenas, rollout
from .snn import TH_MIN, init_genomes

TRAIN, SELECT, HELD_OUT = 0, 1, 2  # disjoint arena seed streams


def arena_seeds(seed, stream, gen, n):
    return [(seed, stream, gen, i) for i in range(n)]


def take(genomes, idx):
    return {k: v[idx] for k, v in genomes.items()}


def _job(args):
    genomes, seeds, cfg = args
    return rollout(genomes, make_arenas(seeds, cfg), cfg)


def evaluate(pool, genomes, seeds, cfg, n_chunks):
    """Score a population on the given arenas, split across worker processes."""
    parts = np.array_split(np.arange(len(genomes["w_in"])), n_chunks)
    out = pool.map(_job, [(take(genomes, p), seeds, cfg) for p in parts if len(p)], chunksize=1)
    return {k: np.concatenate([o[k] for o in out]) for k in out[0]}


def breed(genomes, fitness, rng, n_elite, k_tour):
    """Next generation: elites unchanged, the rest are mutated tournament winners."""
    pop = len(fitness)
    elite = np.argsort(-fitness)[:n_elite]
    rivals = rng.integers(0, pop, (pop - n_elite, k_tour))
    winners = rivals[np.arange(len(rivals)), fitness[rivals].argmax(1)]
    kids = take(genomes, winners)
    # each lineage carries its own step size, which mutates first and is selected with the brain
    kids["sigma"] = np.clip(kids["sigma"] * np.exp(rng.normal(0, 0.25, len(winners))),
                            0.03, 0.4).astype(np.float32)
    for k in kids:
        if k == "sigma":
            continue
        step = kids["sigma"].reshape(-1, *[1] * (kids[k].ndim - 1))
        noise = rng.standard_normal(kids[k].shape, np.float32)
        noise *= rng.random(kids[k].shape, np.float32) < 0.3
        kids[k] = kids[k] + step * noise
        if k == "th_h":  # whole-brain excitability drifts too, unbiased in log space
            kids[k] *= np.exp(2 * step * rng.standard_normal(step.shape, np.float32))
        if k.startswith("th"):
            kids[k] = np.maximum(kids[k], TH_MIN)
    return {k: np.concatenate([genomes[k][elite], kids[k]]) for k in genomes}


def champion(pool, genomes, fitness, seed, cfg, n_chunks, k=12, n_arenas=48):
    """Re-score the top k on a separate selection set, so the pick is not one lucky map."""
    top = take(genomes, np.argsort(-fitness)[:k])
    score = evaluate(pool, top, arena_seeds(seed, SELECT, 0, n_arenas), cfg, n_chunks)
    return take(top, [score["fitness"].mean(1).argmax()])


def evolve(pool, cfg, generations, pop, seed, n_arenas=8, n_elite=6, k_tour=4, n_chunks=10,
           log=print):
    """Run the GA. Returns (history, gen-1 champion, final champion)."""
    rng = np.random.default_rng(seed)
    genomes = init_genomes(rng, pop, cfg.n_in, cfg.n_hidden)
    rows, first = [], None
    for gen in range(1, generations + 1):
        s = evaluate(pool, genomes, arena_seeds(seed, TRAIN, gen, n_arenas), cfg, n_chunks)
        s["rate"] = s["spikes"].sum(1, keepdims=True) / (
            s["steps"].sum(1, keepdims=True) * cfg.dt_ping * (cfg.n_hidden + 4))
        m = {k: s[k].mean(1) for k in ("fitness", "rate", "food", "surv")}
        b = m["fitness"].argmax()
        rows.append(dict(
            fit_max=m["fitness"][b], fit_mean=m["fitness"].mean(),
            rate_mean=m["rate"].mean(), rate_best=m["rate"][b],
            food_mean=m["food"].mean(), food_best=m["food"][b],
            surv_mean=m["surv"].mean(), surv_best=m["surv"][b]))
        r = rows[-1]
        log(f"gen {gen:3d}  fit {r['fit_mean']:5.1f} / {r['fit_max']:5.1f}  "
            f"rate {r['rate_mean']:5.1f} Hz  food {r['food_mean']:4.1f} / {r['food_best']:4.1f}  "
            f"alive {r['surv_mean']:4.1f} / {r['surv_best']:4.1f} s  "
            f"sigma {np.median(genomes['sigma']):.3f}")
        if gen == 1:
            first = champion(pool, genomes, m["fitness"], seed, cfg, n_chunks)
        if gen < generations:
            genomes = breed(genomes, m["fitness"], rng, n_elite, k_tour)
    last = champion(pool, genomes, m["fitness"], seed, cfg, n_chunks)
    return {k: np.array([r[k] for r in rows]) for k in rows[0]}, first, last
