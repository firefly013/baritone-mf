# baritone-mf

Baritone (Minecraft Java 1.21.4, [cabaletta/baritone](https://github.com/cabaletta/baritone)) ported to
[Mineflayer](https://github.com/PrismarineJS/mineflayer) as a TypeScript library / plugin.

Licensed under LGPL-3.0. Derived from cabaletta/baritone — see NOTICE.

## Usage

```ts
import mineflayer from 'mineflayer'
import baritone, { GoalBlock } from 'baritone-mf'

const bot = mineflayer.createBot({ host: 'localhost', username: 'bot', version: '1.21.4' })
bot.loadPlugin(baritone)

bot.once('spawn', async () => {
  // Programmatic API (upstream Baritone semantics)
  bot.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(100, 64, 200))

  // Or via commands
  bot.baritone.getCommandManager().execute('goto 100 64 200')
  bot.baritone.getCommandManager().execute('mine diamond_ore')
  bot.baritone.getCommandManager().execute('set allowParkour true')
})
```

Options per bot: `bot.loadPlugin(createBaritonePlugin({ dataDir, chatControl, logger, workerSetupModule }))`.
A bot can only have one Baritone instance; loading twice is a no-op. Shutdown happens on the bot's
`end`/`kicked` events (workers are terminated, listeners detached, held inputs released).

## What is implemented

- Pathfinding core: A* (segmented, incremental timeout backoff, splicing / cutoff), the full movement
  set (traverse, ascend/descend, diagonal, pillar, parkour + parkour place, downward, fall, bridge,
  swim), Look/Input override behaviors, PathExecutor, PathingBehavior with worker-backed search.
- Processes: CustomGoal, GetToBlock, Mine, Follow, Farm, Explore, Backfill, InventoryPauser, Builder
  (schematic placement), Elytra (nether pathfinder + flight behavior in a worker).
- Goals: the upstream goal set (`GoalBlock`, `GoalXZ`, `GoalNear`, `GoalComposite`, ...) plus the
  serializable goal codecs used across the worker boundary. Custom goals can be registered with
  `registerGoalCodec`.
- Commands: the Baritone command system with upstream command set (`goto`, `goal`, `mine`, `explore`,
  `follow`, `farm`, `build`, `tunnel`, `surface`, `litematica`, `sel`, `waypoints`, `elytra`, `set`,
  `pause`/`resume`/`cancel`, ...), argument autocompletion and `chatControl` (`#goto ...` in chat).
- Settings: all upstream settings, per-bot values, load/save to `<dataDir>/settings.txt`, `set`/`set save`.
- World cache: 2-bit chunk cache (packed from loaded chunks), disk persistence, `repack`/`saveall`/
  `reloadall`, waypoints, selection.
- Schematics: Sponge v1/v2, MCEdit, Litematica v7 readers and schematic wrappers/masks.

## Architecture notes

- Per-bot `Baritone` instance: settings, behaviors, processes, workers, cache and command manager are
  all per bot (no process-wide state besides caches keyed by world).
- Search runs in a `worker_threads` worker (world mirror + 2-bit cache mirror, snapshot semantics);
  PathingBehavior consumes worker-authoritative movement steps. Elytra pathfinding runs in its own
  worker; the per-tick flight solver runs on the main thread (~2 ms average).
- Block state / registry data comes from prismarine-registry / prismarine-block / minecraft-data for
  1.21.4; vanilla 1.21.4 semantics (block shapes, tool speeds, loot-table drops, block-state
  rotate/mirror) are reproduced by generated tables and dedicated modules.
- Mineflayer physics is extended at runtime (wrap of `bot.physics.simulatePlayer` + entity state
  patches) for swimming, pose/eye-height, collision-box changes and sprinting — no fork or npm
  override needed. The bot must be running with mineflayer's built-in physics enabled.

## Development

```sh
npm test                      # unit tests (vitest)
npm run typecheck
npm run build                 # ESM + CJS + d.ts + dist/worker/*.mjs
npx vitest run --config vitest.e2e.config.ts e2e/phase1/terrainSmoke.test.ts
```

E2E acceptance tests run against a real 1.21.4 dedicated server (`e2e/harness`, Java 21 required) —
see `e2e/phase1/SCENARIOS.md`.

Design and plans live in `docs/superpowers/`.
