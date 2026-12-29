# 🥌 Button & Brush — Curling

[![make.fun](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/7tomars/button-and-brush-curling/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125/leaderboard)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/7tomars/button-and-brush-curling/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)

A complete four-end curling match against a computer skip, played from above
on one pebbled sheet. You throw teal, the computer throws amber. Draw around
guards, freeze to the button, call the takeout — then sweep your stone home.

![Aiming a draw in end 3](screenshots/1-start.jpg)

## How to play

| Input | Action |
| --- | --- |
| Mouse | Aim — the dotted line is the true curl path, the ring is where the stone stops |
| Wheel / `W` `S` | Weight (guard → draw → hit-and-roll → takeout) |
| `Q` / `E` | Curl: how much turn, and which way it bends late |
| Click / `Space` | Throw |
| **Hold** mouse / `Space` / `B` | Sweep: farther and straighter, while stamina lasts |
| `1` `2` `3` | Level on the title screen (Club / League / Championship) |
| `H` / `P` / `M` / `R` | Help / pause / sound / restart |

## The rules, as played

- **4 ends, 4 stones each**, alternating throws. The team that did not score
  holds the **hammer** (last stone) next end; a blank end keeps it.
- Only the team with the stone **closest to the button** scores — one point
  per stone inside the opponent's best. Tied after four ends? Extra end.
- A stone that stops short of the **hog line**, or slides out the **back**,
  is removed.
- **Free-guard rule:** for the first four throws of an end, a guard in front
  of the house cannot be removed — knock one out and the sheet is restored
  and your stone is taken off.
- Curl bites harder as the stone slows, so late sweeping is what holds a
  line. Stamina refills between stones, not during one heroic sweep.

## The computer skip

The CPU does not throw on rails. For every delivery it simulates dozens of
candidate shots — draws at several weights, centre guards, and takeouts aimed
at each of your stones, with both turns of curl — using the **same physics
integrator** as the live game and your aim preview. It scores each resting
sheet (points counting, proximity to the button, guard value, hog risk) and
plays the best, blurred by an error that shrinks from Club to Championship.

## Run it

No build step, no dependencies, no network requests. Node 22+ for the
included static server, or any static host pointed at `game/`:

```sh
node serve.ts          # http://localhost:8080
```

`main.ts` is the make.fun entry program: it copies `game/` and
`screenshots/` to `/output` (or `MAKEFUN_OUTPUT_DIR`) and writes
`dossier.json` with the vendored library in `vendor/`.

Deterministic scenes for screenshots: `?shot=start|play|end&seed=1`.
Add `?seed=N` to a normal game to fix the CPU's error rolls.

## Layout

- `game/index.html` — the page (one canvas)
- `game/src/main.js` — physics, CPU skip, rendering, sound, input
- `screenshots/` — start / sweeping / scored-end captures
- `main.ts`, `serve.ts`, `shots.json` — entry program and local server

Sound is synthesised with WebAudio (ice slide, stone clack, brush, chime);
art is drawn in code. MIT licensed.
