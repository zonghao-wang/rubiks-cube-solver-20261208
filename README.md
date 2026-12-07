# rubiks-cube-solver-20261208

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zonghao-wang/rubiks-cube-solver-20261208/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/zonghao-wang/rubiks-cube-solver-20261208/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver in a single TypeScript file: Kociemba's two-phase
algorithm with all tables generated at run time (coordinate move tables for
twist / flip / slice / corner permutation / phase-2 edge permutation, plus
BFS pruning tables over coordinate pairs). The search enumerates phase-1
sequences by increasing depth and completes each with an IDA* phase-2 search
under a shrinking total-length bound, then repeats the whole search on the
inverse cube and keeps the better result. Each phase-2 attempt runs on a
capped sub-budget, so one hard prefix cannot starve the rest of the set.
Fully deterministic: no clock, no randomness, all budgets counted in
expanded nodes, so two runs on the same set write the same bytes.

On the kit's practice set it scores 628,664 against the house two-phase
baseline's 585,405 (solutions of 19–22 moves against the baseline's 20–22),
and finishes the whole 10-cube set in about 5 seconds.

## Run it

```sh
node main.ts    (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt;
                 MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the mounts)
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=wvxqp48y&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
