# Pawn Forge

You run a mobile forge and pawn stall in the middle of a sect war. You never fight. You sell, lease and pawn weapons to the Righteous Sect (jade and ivory) and the Demon Sect (crimson and obsidian), keep the war level enough to stay in business, and pull your property back off the battlefield when customers stop paying.

Plays in a browser with a mouse and keyboard, a mouse alone, or a phone held sideways. The original title is "Chủ Tiệm Đóng Thế".

![A bidding war between the two sects](docs/screenshots/bidding-war.png)

## Run it

Needs Node 22.12+ and pnpm 10. The built models are committed, so Blender is optional.

```bash
pnpm install
```

```bash
pnpm dev
```

| Command | What it does |
| --- | --- |
| `pnpm env:check` | Lists Node, pnpm, Blender, gltf-transform, Chromium and headless WebGL2. Missing tools are reported, never fatal. |
| `pnpm assets:build` | Rebuilds the five `.glb` files and `public/assets/manifest.json` in headless Blender. |
| `pnpm typecheck` | Strict TypeScript. |
| `pnpm test` | Tests of the simulation, touch gestures and hints, no browser needed. |
| `pnpm build` | Production build in `dist/`. Works from any static host or subfolder. |
| `pnpm verify:webgl` | Plays the production build in headless Chromium, or in the Chrome on this machine if Playwright's is not installed, and saves the screenshots in `docs/screenshots/`. Run `pnpm build` first. |

`assets:build` uses the `blender` command, then `BLENDER_BIN`, then a Python that can `import bpy` (`pip install bpy`, or point `BPY_PYTHON` at one). With none of them it keeps the committed files.

## How to play

A campaign lasts 300 seconds and ends one of three ways:

- **Merchant Win:** reach the closing bell with a net margin of at least 40% and bad debt at or under 40%.
- **Market Collapse:** one sect is wiped out, War-Balance stays beyond ±60 for too long, the stall goes insolvent, or the margin is too thin at the bell.
- **Debt Mutiny:** bad debt stays above 50% for too long, or is still above 40% at the bell.

What you control:

- **Terms.** Each item can be sold upfront, leased, or lent against collateral, at a price you set. Leased and pledged goods stay tethered to the stall.
- **Subsidy.** Discount one sect at the other's expense to pull War-Balance back into the ±35 trading band.
- **Faulty batch.** The leading sect gets a 35% discount on goods that can blow up in its ranks. It costs reputation and raises audit heat.
- **Repo.** Yank an item back mid-fight. It staggers the holder, earns a recovery fee on bad debt, and costs a refund if the customer was paying. Each recall heats the furnace.
- **Pawn Pylon.** Place a truce zone. Fighters inside stand down, and may turn on someone new when it ends.
- **Salvage route.** Pick or draw the runner's path. Scrap becomes stock and furnace heat.

Everything a key does also has a button.

| Key | Action | Button |
| --- | --- | --- |
| Space | Pause | Pause |
| R | Repo all bad debt | Repo bad debt |
| F | Faulty batch | Faulty batch |
| P | Place a pylon | Pawn Pylon |
| C | Next camera | Valley, Stall, Lane |
| D | Open or close the ledger drawer | Open ledger, Close ledger |
| \` | Performance overlay | Perf |
| Esc | Cancel or deselect | Cancel, Clear |

| | Mouse | Touch |
| --- | --- | --- |
| Look around | Drag | Drag with one finger |
| Zoom | Scroll | Pinch with two fingers |
| Pick a fighter, or place something | Click | Tap |

On a phone the ledger starts closed. Held upright, the game asks to be turned, and waits if a campaign is running.

Up to three hints appear in the first minutes: set your terms, level the war, pull back an unpaid weapon. Each goes away once you have done it.

**Export ledger** on the settlement screen writes `docs/ledger-report.md` when the game runs from `pnpm dev` or `pnpm preview`. On a static host it downloads the file instead.

## Code layout

| Path | Contents |
| --- | --- |
| `scripts/blender/build_assets.py` | All models, generated in code |
| `src/game/engine/` | Game loop, faction AI, economy, camera, materials, post-processing, disposal registry |
| `src/game/world/` | Salvage rules and everything drawn in the scene |
| `src/game/config.ts` | Balance numbers |
| `src/game/snapshot.ts` | HUD snapshot and test hooks |
| `src/ui/` | React ledger UI |

The simulation has no Three.js or React in it, runs at a fixed 30 Hz, and is deterministic for a seed. React only sees a snapshot about 12 times a second, plus one right after each command.

Models share one material: base colour is in `COLOR_0`, the emissive mask is in `TEXCOORD_0.x`, and ink outlines are baked into the mesh. Attachment points are empties named `socket_*`, `*__grip` and `*__tether`.

## Put it online

`dist/` is a static site. It needs no server code, and it runs under a strict Content-Security-Policy: no inline scripts or styles, no `eval`, nothing from another host. `deploy/security-headers.conf` has the nginx headers, and `pnpm preview` sends the same ones.

The game runs at [pawn-forge.alandev.io.vn](https://pawn-forge.alandev.io.vn). Argo CD runs it as one pod in the namespace `indie-game-libraries` of a k3s cluster, from the manifests in `deploy/`. `deploy/argocd.yaml` sets that up and is applied once.

To publish a new version, run `deploy/release.sh`. It checks and builds the game, puts the build on the branch `release`, and commits that build's hash to `deploy/app.yaml`, which Argo CD picks up. Players keep the old version until the new one answers.

The policy lets one site, `https://alandev.io.vn`, show the game in a frame. There, Escape with nothing left to cancel sends that page the message `leave-game`.

## Test hooks

`window.__PAWN_FORGE__` is available in every build:

```js
const g = window.__PAWN_FORGE__;
g.restart(231);                    // new campaign from a seed
g.advance(20);                     // step the simulation 20 seconds
g.setWarBalance('righteous-lead'); // or 'demon-lead', 'bidding-war', 'debt-crisis', 'even', or a number
g.setFaulty(true);
g.repo('all');                     // or 'bad', 'captain', or a contract id
g.advanceUntil('backlash', 45);    // stop at the next event of that kind
g.setCamera('lane', true);         // 'overview', 'stall' or 'lane'
g.snapshot();                      // funds, debts, balance, reputation, perf
g.picture();                       // stop the clock and draw the next 1/30 s, for filming without dropped frames
```

## Licence

[Apache License 2.0](LICENSE). The notices for three.js, React and the two fonts are in [`public/licenses.txt`](public/licenses.txt), which ships with the game.
