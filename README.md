# cube-two-phase — a Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/wzs2004816/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/wzs2004816/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A solver for the 3x3x3 Rubik's Cube that answers all ten instances of a
set in one run, as short as it can in the half-turn metric. One file,
`main.ts`, Node 22, standard library only, no dependencies, no network.

## Approach

Kociemba's two-phase algorithm, implemented from scratch:

- The cube is held in cubie form (corner/edge permutation and
  orientation), parsed from the 54-letter Kociemba facelet string.
- **Phase 1** drives the cube into the subgroup G1 (all corners and
  edges oriented, the four E-slice edges in the slice) with a
  depth-first search guided by three pruning tables: twist x slice,
  flip x slice, and twist x flip. The tables are built at startup by
  breadth-first search over the coordinate projections, so the
  repository ships no lookup tables.
- **Phase 2** solves inside G1 (ten moves: U, U2, U', D, D2, D', R2,
  L2, F2, B2) with an IDA* search guided by two pruning tables:
  corner permutation x E-slice permutation, and UD-edge permutation
  x E-slice permutation, also built at startup.
- G1 states are enumerated by **increasing phase-1 depth** (shallow
  first): a shallow G1 state leaves the most room for phase 2, so the
  shortest totals surface in the early, cheap levels. At every G1
  state, phase 2 runs with whatever limit would beat the best total
  found so far, and the best solution only improves while the budget
  lasts.

## Properties

- **Deterministic.** All work is budgeted by counted search
  expansions, never by the clock; there is no randomness and no
  wall-clock read, so two executions write byte-identical outputs.
- **Standard library only.** No dependencies, no network access, no
  files read outside `/input`, `/output` and `/bot`.
- **Fast.** On the practice set the whole run (table generation plus
  ten cubes) takes about 15 seconds on this machine, well inside the
  60-second wall; the practice score is 641,301 against the house
  baseline's 564,967.

## Run

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`–`i010` and writes
`/output/<id>/solution.txt` (moves separated by spaces), creating the
output directories itself. For local testing, `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` override the paths.
