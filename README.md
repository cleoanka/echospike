<div align="center">

# echospike

**Spiking brains that evolve to hear in the dark, and pay for every spike.**

![Python](https://img.shields.io/badge/python-3.10+-3776AB?logo=python&logoColor=white)
![NumPy](https://img.shields.io/badge/simulation-NumPy%20only-013243?logo=numpy&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-a78bfa)](LICENSE)

<img src="assets/hero_evolution.gif" width="100%" alt="Generation 1 starves after 7 seconds while the generation 70 champion forages by sonar in the same arena">

</div>

Blind agents live in a dark arena with food, hazards and obstacles. Their only sense is sonar, their only controller is a small spiking network, and every spike burns energy. No gradients, no training data: just NumPy, a genetic algorithm and starvation.

Both sides of the animation show the same unseen arena. It was chosen because the evolved champion feeds close to danger there, so it is a highlight, not an average life. The averages are [below](#results).

## Play with it

<img src="assets/live_ui.png" width="100%" alt="The live page: the arena on the left, energy and spikes of all 36 neurons on the right">

**Try it live: [cleoanka.github.io/echospike](https://cleoanka.github.io/echospike/).** Or clone the repo and open `docs/index.html` in a browser. There is nothing to install and no server to run.

Drop food, obstacles and hazards in the agent's way, scramble its hearing or make it deaf, change the price of a spike, or run generation 1 beside generation 70. The page runs the same evolved brains as the Python code; on both recorded lives it reproduces every spike.

**Train your own.** Press *Start training* and evolution runs in your browser for as long as you let it, starting from random brains or from an evolved one. The arena shows your newest champion at each new life, and the chart scores it in 64 arenas it never trained in. Progress is kept in the browser and can be saved to a file. Results differ from run to run.

<img src="assets/live_train.png" width="100%" alt="Training in the browser: food eaten in unseen arenas rises while the firing rate of the population falls">

The coloured families, which show whose descendants are taking over, are inspired by [evrim](https://github.com/SelmanBoray/evrim).

### Walk: the same idea with a body

<img src="assets/live_walk.png" width="100%" alt="Six evolved variants of the trained human walking together, with leaders, families and a chronicle beside them">

**Play** lets you steer the human, the dog or the raptor yourself: W, A and D to walk and turn, S to stop and (human) walk backwards, Shift to run, G to get up, F for a backflip (human), K to kick yourself. Your keys only give orders for speed and direction; the spiking brain moves the muscles and keeps the balance.

<img src="assets/live_play.png" width="100%" alt="Play mode: the human runs, with the keys shown on the stage">

Switch the page to **Walk** for 3D creatures with joints, muscles and weight. Tilt, joint angles and foot contacts reach a spiking brain as spikes, along with a rhythm; its motor spikes drive the joints. No gait is scripted. For the evolved creatures the fitness rewards distance, minus a price for spikes and muscle effort. Kick the creature, put it on ice, on the moon or in a storm, load its back, or evolve your own: from random brains, or from a trained one that you harden against kicks and bumps. The herd view runs the best of a generation together.

**The human is trained differently.** Evolution did not get two human legs to walk upright, so this brain of spiking neurons learned offline with gradients: a conventional network first learned to walk by reinforcement learning, and the spiking one then learned from it. Only the spiking brain runs in the page, with no side support. Its rewards ask for a human-like gait: footfall rhythm, upright trunk, arm swing, and average human joint angles over a stride as a soft target. A rhythm that speeds up with the ordered speed reaches the brain as spikes. Set its speed from walking backwards (it reaches about 0.7 m/s) to running (4 m/s), steer it, and kick it.

One brain is trained for everything the page can do to it: grip, slopes, bumps, loads, wind, gravity, weak muscles, late nerves, kicks, logs, steps and stones, mixed at random. `node tools/test_human.js docs/human-brain.js` measures it in 53 single cases and 12 random mixtures, 16 runs of 12 s each. Next to it the earlier brain, trained on plain ground only (same seeds):

| Human | No fall, earlier brain | No fall, this brain |
|---|---:|---:|
| Mean of all worlds and mixtures | 60% | 82% |
| Plain ground, slopes of 5 and 10 degrees, bumps, wind | 94 to 100% | 100% |
| Plain ground, two 100% kicks (96 runs) | 98% | 100% |
| Ice, walking | 56% | 100% |
| Ice, 3 m/s | 0% | 100% |
| Standing with 20 kg | 0% | 100% |
| Walking with 20 kg | 6% | 100% |
| Half the muscle strength | 19% | 100% |
| Moon | 0% | 94% |
| Obstacles at a half / at full | 25% / 25% | 88% / 81% |
| Hardly any grip (0.1) | 0% | 6% |
| Nerves 0.1 s late | 0% | 0% |
| Gravity 25 m/s² | 0% | 0% |

After a fall it stood again within 6 s in 59% of the cases, against 26%. It pays for this with speed: it covers 75 to 90% of the ordered distance on plain ground, against 91 to 97%. Learning while it lives, described below, wins most of that back at walking speed.

<img src="assets/live_run.png" width="100%" alt="Eight moments of the human running at 3.5 m/s, with both feet off the ground in between">

<img src="assets/live_kick.png" width="100%" alt="A sideways kick while walking: the arms fly out, the legs cross, and a wide step catches the fall">

**It gets up again.** When a kick does bring it down, it goes limp for a moment and then gets up by itself, or waits for you to press *Get up*. A second spiking brain does this, with muscles and ground contact only. On plain ground, in 208 unseen falls it stood again within 6 s in 99%, and in 98% it then walked on for 5 s without falling again. On the Moon and under heavy gravity it mostly fails. An upward help force was used early in its training and faded to zero.

<img src="assets/live_getup.png" width="100%" alt="From lying on the ground to standing in about three seconds: roll over, prop on an arm, lunge, stand">

*The human and the raptor have had newer brains since 26 December 2026. In an independent check over all test worlds, 16 unseen lives each, the raptor stayed up in 93% of them against 70% for its earlier brain, and the human in 84% against 82%. The human now flips straight out of a walk: 98% of 96 backflips at 1.2 m/s landed. The more detailed numbers below were measured with the earlier brains.*

**It does a backflip.** Press *Flip*: it stops if it is moving, jumps, turns over backwards and walks on. A third spiking brain does this without any outside force. It landed in 72 of 72 unseen tries, ordered while standing, walking and running, and 71 times it was still up 9 s later. It learned this on normal ground only: on ice, with 10 kg on its back or with weak muscles it never landed.

<img src="assets/live_flip.png" width="100%" alt="The backflip: crouch, swing the arms, jump, upside down in the air, land on both feet">

**Mountain and Wild land.** Two maps are made by a formula from a number, so every *New map* is another land and the same code always gives the same one. Their slopes, ridges, bumps, ditches and rocks can be set, in Walk, in Play and for training. They are hard: the brains shown have not been trained on them. An earlier human brain walked 30 s without a fall on 59% of easy mountain maps and on none of middle steepness; on rugged land with middle settings it was 88%.

**It does a front flip out of a run.** At an ordered speed of 1.5 m/s and more the same key gives a front flip instead of a backflip, without a stop, and the body runs on. A spiking brain of its own takes over after listening to the run for 0.3 s. In 48 unseen tries per speed it landed all at 2.5 and 3 m/s and 71% at 3.8 m/s, so Play runs at 3.2 m/s. Landing costs speed for a few seconds.

**The human can be dressed.** The Look tab offers a robot, a man and a woman, three outfits, five hair styles and colours. A look is one skinned mesh made in the browser over the same body, so nothing is downloaded and nothing is trained again: physics and brain do not know about it.

**The dog has both kinds of brain.** The default one was trained like the human and in the same mix of worlds, with rewards for a foot path and an order of footfalls but no recorded animal movement. It follows speed orders up to 3.5 m/s and turns, also on the spot. Over 24 kinds of world it stays up for 15 s in 97% of the runs, against 83% for its earlier brain, which knew plain ground only; it never fell after two full-strength kicks on plain ground. It gets up with a second spiking brain, on plain ground every time and in 84% over all worlds, against 57%. With 10 kg or more on its back it cannot get up yet. The evolved one stays selectable.

<img src="assets/live_dogup.png" width="100%" alt="The dog rises from its side: chest and front legs first, then the hindquarters">

<img src="assets/live_human.png" width="100%" alt="Four moments of the human walking: heel lifts, leg swings, arms swing against the legs">

**The raptor balances with its tail.** It was trained like the dog, needs no side support, follows speed orders up to 4 m/s and turns. In 48 unseen runs per case it never fell undisturbed, nor after a full-strength kick at 1.2 or 3 m/s. To see what the tail does, we silenced its motor neurons, so that its muscles only hold it at rest (96 runs each, at 1.2 m/s):

| Raptor, still up 5 s later | Tail free | Tail held at rest |
|---|---:|---:|
| Kick of 100% | 100% | 94% |
| Kick of 150% | 79% | 57% |
| Kick of 200% | 56% | 28% |
| Tipped over by 10 degrees and still turning | 89% | 55% |
| Tipped over by 15 degrees and still turning | 73% | 34% |

The brain learned with a free tail, so part of the difference may come from a still one being new to it.

<img src="assets/live_raptor.png" width="100%" alt="A kick from the side at 150%: a wide side step while the tail whips across, then it walks on">

After a fall it gets up with a second spiking brain, using its tail as a third leg: in 104 unseen falls it stood within 6 s in 99% (median 1.6 s) and then always walked on. Nearly all of those falls ended on a side.

<img src="assets/live_raptorup.png" width="100%" alt="The raptor rolls over its shoulder, draws its legs in and pushes itself up with the tail">

**It learns while it walks.** Switch on *Learn while it lives*. The brain feels that it is slower or faster than ordered, and the 1,024 synapses that carry the ordered speed grow stronger or weaker with every step: no pause, no restart, no training run. A twin that does not learn walks beside it. In 8 unseen lives per case, 10 degrees uphill at an order of 1.2 m/s, the human covered 69% of the ordered distance without learning and 99% with it, measured from 50 to 70 s, and none fell. It learns to keep its speed, not to fall less, and in a side wind it does not help.

**It learns not to fall when its senses come late.** It learns what it will feel next, finds out by itself how late its senses are, and acts ahead by that much. In 32 unseen lives of two minutes, falls per minute at walking speed went from 3.7 to 0.02 with senses 0.08 s late, and from 7.4 to 0.5 at 0.1 s; the raptor fell from 0.54 to 0.16 at 0.1 s. It does not help at a run of 3 m/s, where it fell a little more often (4.0 to 5.1), on ice, on the Moon, or against falls with other causes.

**It remembers.** For each kind of ground or body that feels different, the brain keeps its own memory. When it meets that situation again it recognises it by feel and takes back what it learned there. In 8 unseen lives that went from plain ground to a 10 degree slope twice, the speed error 5 to 15 s after the change was 0.15 m/s the first time and 0.02 m/s the second; without learning it was 0.45 both times. It is not perfect: now and then it opens two memories for the same slope.

What did not work: learning to fall less from small random tries and a reward. It helped with nerves 0.06 s late and did harm at 0.08 s, so it is not in the page.

<img src="assets/live_learn.png" width="100%" alt="The human uphill for the second time: its speed error falls to zero within seconds while that of its twin stays, and two memories are shown, plain and uphill">

**Train in one world, then in the next.** Choose where training happens (ice, moon, storm, rough ground, obstacles, or your own settings) and change it whenever you like: the brains carry on from what they know. A table shows the metres in every world so far, so you can see what was gained and what was forgotten. *Mix* trains in several worlds at once. In three runs with the dog, training on ice alone cut its walk on normal ground from 24 to 20 m on average; mixing both brought it back to 24 m, and 15 more generations on ice only to 22 m. *My brains* keeps as many named versions as you want, in your browser or as files, and any of them can be trained further.

**Obstacles and loads are physical.** Logs, steps, stones and crates that can be pushed meet the whole body. The creatures cannot see them, only feel them. The human and the dog were trained with logs, steps and stones, the raptor was not: with the obstacle slider at half, it fell in 3 of 16 runs of 12 s. A pack of up to 20 kg sits on the back with its real mass; all three stand and walk with it.

<img src="assets/live_obstacles.png" width="100%" alt="The human trips over a log on a path with a step and a stone">

The evolved dog compares like this:

| 32 unseen lives of 15 s | Median distance | Falls |
|---|---:|---:|
| Dog, 120 generations | 20.8 m | 0 |
| Dog, free spikes (twin run) | 21.7 m | 0 of 64 |
| Dog, senses cut | 13.9 m | 0 |
| Dog, one 80% kick | 20.2 m | 6 |

This part is young. The evolved dog has a bending spine, a loose neck and tail and driven paws, and met kicks of growing strength during evolution. A higher price per spike breeds quieter and slower dogs, and five times the default stops them from walking. At the default the effect is modest and varies: at generation 30, the population fired at 35, 22 and 43 Hz in three runs, against 46, 46 and 43 Hz with free spikes.

## Why metabolic SNNs?

Spikes are expensive in real brains. In most simulated ones they are free, so nothing stops a network from firing constantly.

Here, each hidden or motor spike costs 0.008 energy on top of a resting cost of 5 per second. An idle, silent agent starves in 10 seconds, and a noisy one starves sooner. Fitness is only `seconds survived + 10 × food eaten`; **it never mentions sparsity**. A control evolution with free spikes shows what the price changes.

## How temporal echolocation works

```mermaid
flowchart LR
    W["Dark arena"] -->|"11 sonar rays"| E["Echo<br/>distance → spike latency"]
    E -->|"danger channel"| H["32 recurrent<br/>LIF neurons"]
    E -->|"food channel"| H
    H --> H
    H --> M["4 motor neurons<br/>forward · brake · left · right"]
    M -->|"thrust, steering"| W
    H -.->|"cost per spike"| B[("Energy")]
    M -.->|"cost per spike"| B
    W -.->|"food + / hazards −"| B
    B -.->|"survival"| G["Genetic algorithm"]
    G -.->|"weights, biases, thresholds"| H
```

1. **Ping.** Every 80 ms the agent casts 11 rays over 120°. The nearest surface on each ray returns the echo and hides whatever is behind it.
2. **Encode.** Each echo becomes one spike. A close object spikes early in the window, a far one late, and nothing within 8 m means no spike. Danger (walls, obstacles, hazards) and food use separate channels.
3. **Think.** The leaky integrate-and-fire network runs 16 steps of 5 ms per ping. Membrane potentials carry over from one ping to the next.
4. **Move.** Motor spike counts set thrust and steering.
5. **Evolve.** 120 brains per generation, 8 new arenas each time, 6 elites, tournaments of 4, and Gaussian mutation of weights, biases and thresholds with a self-adapting step size.

## Results

70 generations, seed 0. The taxed evolution took 32 s on a 12-core Apple Silicon CPU.

<img src="assets/evolution_metrics.png" width="100%" alt="Fitness, firing rate with and without the spike cost, food and survival over 70 generations">

**Population**

| | Generation 1 | Generation 70 |
|---|---:|---:|
| Mean fitness | 6.5 | **78.5** |
| Best fitness | 15.8 | **143.0** |
| Mean firing rate, spikes cost energy | 30.1 Hz | **19.2 Hz** |
| Mean firing rate, spikes free (control) | 30.1 Hz | 38.7 Hz |

**Champions on 128 arenas never used in evolution** (mean ± standard error; a life lasts at most 32 s)

| Brain | Food eaten | Survival (s) | Firing rate (Hz) |
|---|---:|---:|---:|
| Generation 1 | 0.2 ± 0.04 | 7.9 ± 0.2 | 6.4 |
| **Generation 70** | **9.7 ± 0.7** | **19.3 ± 1.0** | 19.6 |
| Generation 70, echo timing scrambled | 7.0 ± 0.6 | 15.6 ± 1.0 | 19.3 |
| Generation 70, deaf | 0.3 ± 0.05 | 4.9 ± 0.1 | 20.8 |
| Evolved with free spikes, now taxed | 5.7 ± 0.6 | 12.4 ± 0.9 | 27.9 |

- **The price makes the population quieter.** Same starting brains, same physics: firing falls by 36% when spikes cost energy and does not fall when they are free.
- **The agents really use sonar.** Without echoes the champion does no better than generation 1.
- **Echo timing carries part of the signal.** Randomising spike latency while keeping the same rays and channels costs this champion 29% of its food. Which rays return an echo carries much of the rest.

<img src="assets/spike_raster.png" width="100%" alt="Sonar input, hidden spikes, motor commands and membrane potentials of the generation 70 champion while feeding near danger">

### Replication

Five independent evolutions with the same settings. Food is the champion's average over 128 unseen arenas.

| Seed | Firing rate, spikes taxed (Hz) | Firing rate, spikes free (Hz) | Food, gen 1 | Food, gen 70 | Timing scrambled | Deaf |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 30.1 → 19.2 | 30.1 → 38.7 | 0.2 | **9.7** | 7.0 | 0.3 |
| 1 | 30.3 → 14.4 | 30.4 → 57.9 | 0.5 | **7.2** | 6.7 | 0.6 |
| 2 | 29.6 → 15.7 | 29.7 → 31.6 | 1.1 | **10.8** | 2.5 | 0.6 |
| 3 | 30.5 → 14.3 | 30.6 → 30.0 | 1.3 | **15.5** | 10.2 | 0.4 |
| 4 | 31.1 → 13.8 | 31.1 → 38.5 | 1.5 | **13.6** | 9.3 | 0.4 |

The population becomes quieter under the tax in all five runs. Echo timing matters in four; in seed 1 the effect is within noise. Runs vary a lot: across 40 further seeds stopped at generation 20, the taxed population averaged 9.7 ± 0.7 Hz, so these five sit at the high end of the firing rates evolution finds. Training in the live page matches that sample (9.8 ± 0.8 Hz over 40 runs).

### What this does not show

- **A champion is not always quieter than its ancestor.** In seed 0, generation 1's best brain fires at only 6.4 Hz because it barely acts. Sparsity here describes the population, and most of the drop happens within 10 generations.
- **Timing use may be coarse.** Uniform scrambling also shifts the average latency, and swapping real latencies between rays did not hurt the seed 0 champion. It seems to use how soon echoes arrive overall, not which ray is nearer.
- **Sparsity is not free.** With free spikes, evolution finds a better forager: 14.0 food per life in its own untaxed world.
- **Navigation is far from perfect.** The champion survives the full 32 s in 30% of unseen arenas and still bumps into things.

## Quickstart

```bash
git clone https://github.com/cleoanka/echospike.git && cd echospike
pip install -r requirements.txt && python run.py
```

This runs both evolutions, the held-out tests and all figures.

| Option | Effect |
|---|---|
| `--seed 3` | a different evolution |
| `--generations 150 --pop 200` | a longer, larger search |
| `--no-control` | skip the free-spike evolution |
| `--render-only` | redraw the figures from `runs/` |

```text
src/snn.py         LIF population, batched over genomes and arenas
src/env.py         arena, sonar, energy, rollout; every constant is in Config
src/evolve.py      genetic algorithm
src/visualize.py   GIF and figures
docs/              live page: open index.html (Sonar and Walk)
tools/             export the sonar brains, evolve the walking ones
runs/              histories, champion brains, traces and summary.json from the run above
```

## License

[MIT](LICENSE)
