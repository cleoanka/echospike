"""Evolve spiking echolocators with and without a price on spikes, then test them on unseen arenas."""
import os
for _var in ("VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[_var] = "1"  # parallelism comes from worker processes, not BLAS

import argparse
import json
import multiprocessing as mp
import time
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np

from src.env import Config, make_arenas, rollout
from src.evolve import HELD_OUT, arena_seeds, evolve

ROOT = Path(__file__).resolve().parent
RUNS, ASSETS = ROOT / "runs", ROOT / "assets"
METRICS = ("fitness", "food", "surv", "rate", "hits")


def held_out(genome, arenas, cfg, sense="intact"):
    """Mean and standard error over held-out arenas for one brain, plus the raw statistics."""
    s = rollout(genome, arenas, cfg, sense, np.random.default_rng(0))
    out = {k: {"mean": round(float(s[k].mean()), 3),
               "se": round(float(s[k].std(ddof=1) / np.sqrt(s[k].size)), 3)} for k in METRICS}
    out["survived_to_end"] = round(float((s["steps"] == cfg.max_steps).mean()), 3)
    return out, s


def save_champion(name, genome, cfg):
    """Checkpoint one brain: weights, biases, thresholds, and the config as a JSON string."""
    np.savez_compressed(RUNS / f"champion_{name}.npz", config=json.dumps(asdict(cfg)),
                        **{k: v[0] for k, v in genome.items()})


def write_traces(first, last, seeds, stats, cfg, generations):
    """Record both champions in the held-out arena that best shows feeding next to danger."""
    showcase = stats["food"] + 0.05 * np.minimum(stats["near"], 80) - 0.5 * stats["hits"]
    pick = int(showcase[0].argmax())
    arena = make_arenas([seeds[pick]], cfg)
    info = {"seed": list(seeds[pick]), "index": pick,
            "rule": "held-out arena maximising food + 0.05 * min(pings with danger within 1.2 m, 80) "
                    "- 0.5 * hits for the final champion; not a typical arena"}
    for name, genome, gen in (("gen1", first, 1), ("final", last, generations)):
        s, trace = rollout(genome, arena, cfg, record=True)
        np.savez_compressed(RUNS / f"trace_{name}.npz", **trace, generation=gen, seed=pick)
        info[name] = {k: round(float(s[k][0, 0]), 2) for k in METRICS}
    return info


def simulate(args):
    cfg = Config()
    free = replace(cfg, spike_cost=0.0)
    RUNS.mkdir(exist_ok=True)
    if not args.control:  # never plot a control left over from an earlier run
        for name in ("history_notax", "champion_notax"):
            (RUNS / f"{name}.npz").unlink(missing_ok=True)
    wall, t0 = {}, time.time()
    n_proc = max(2, min(10, (os.cpu_count() or 4) - 2))
    ga = dict(generations=args.generations, pop=args.pop, seed=args.seed, n_chunks=n_proc)
    with mp.get_context("spawn").Pool(n_proc) as pool:
        print(f"-- spikes cost energy ({cfg.spike_cost} each); columns are mean / best")
        hist, first, last = evolve(pool, cfg, **ga)
        wall["evolution_tax_s"] = round(time.time() - t0, 1)
        np.savez_compressed(RUNS / "history.npz", **hist)
        if args.control:
            t1 = time.time()
            print("-- control: spikes are free")
            hist_free, _, last_free = evolve(pool, free, **ga)
            wall["evolution_notax_s"] = round(time.time() - t1, 1)
            np.savez_compressed(RUNS / "history_notax.npz", **hist_free)

    seeds = arena_seeds(args.seed, HELD_OUT, 0, args.held_out)
    arenas = make_arenas(seeds, cfg)
    res = {"gen1_champion": held_out(first, arenas, cfg)[0]}
    res["final_champion"], stats = held_out(last, arenas, cfg)
    res["final_deaf"] = held_out(last, arenas, cfg, "deaf")[0]
    res["final_scrambled_latency"] = held_out(last, arenas, cfg, "scrambled")[0]
    if args.control:
        res["notax_champion_in_notax_world"] = held_out(last_free, arenas, free)[0]
        res["notax_champion_in_tax_world"] = held_out(last_free, arenas, cfg)[0]
    save_champion("gen1", first, cfg)
    save_champion("final", last, cfg)
    if args.control:
        save_champion("notax", last_free, free)
    trace = write_traces(first, last, seeds, stats, cfg, args.generations)

    ends = {k: [round(float(hist[k][i]), 3) for i in (0, -1)] for k in hist}
    summary = {
        "fitness": f"seconds survived + {cfg.food_bonus:g} * food eaten, averaged over arenas",
        "held_out_arenas": args.held_out, "held_out": res,
        "population_gen1_vs_final": ends, "trace_arena": trace}
    if args.control:
        summary["population_gen1_vs_final_notax"] = {
            k: [round(float(hist_free[k][i]), 3) for i in (0, -1)] for k in hist_free}
    wall["total_simulation_s"] = round(time.time() - t0, 1)
    summary.update(wall_time=wall, run={k: ga[k] for k in ("generations", "pop", "seed")},
                   config=asdict(cfg))
    (RUNS / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    report(summary)


def report(summary):
    print(f"\nheld-out, {summary['held_out_arenas']} unseen arenas (mean +- s.e.)")
    print(f"{'':32s}{'food':>14s}{'alive s':>14s}{'rate Hz':>14s}")
    for name, r in summary["held_out"].items():
        print(f"{name:32s}" + "".join(
            f"{r[k]['mean']:7.1f} +-{r[k]['se']:4.1f}" for k in ("food", "surv", "rate")))
    a, b = summary["population_gen1_vs_final"]["rate_mean"]
    print(f"population rate {a:.1f} -> {b:.1f} Hz; wall {summary['wall_time']}")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--generations", type=int, default=70)
    p.add_argument("--pop", type=int, default=120)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--held-out", type=int, default=128, help="number of unseen test arenas")
    p.add_argument("--no-control", dest="control", action="store_false")
    p.add_argument("--render-only", action="store_true")
    args = p.parse_args()
    if not args.render_only:
        simulate(args)
    from src.visualize import render_all
    render_all(RUNS, ASSETS)


if __name__ == "__main__":
    main()
