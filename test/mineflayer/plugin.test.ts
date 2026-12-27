import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Baritone } from '../../src/core/Baritone'
import { baritone as defaultPlugin, createBaritonePlugin, getBaritone } from '../../src/mineflayer/plugin'
import { asBot, createFakeBot, FakePathWorker, type FakeBot } from './fakeBot'
import { PathWorkerClient } from '../../src/worker/pathWorkerClient'
import { CachedWorld } from '../../src/cache/CachedWorld'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import type { Plugin } from 'mineflayer'

const STONE_ID = BlockState.fromName('stone').stateId
const CHEST_ID = BlockState.fromName('chest').stateId
const AIR_ID = BlockState.fromName('air').stateId

let dirs: string[] = []
let bots: FakeBot[] = []
let restores: Array<() => void> = []

afterEach(() => {
  for (const restore of restores) {
    restore()
  }
  restores = []
  for (const bot of bots) {
    if (bot.baritone !== undefined) {
      bot.emit('end', 'cleanup')
    }
  }
  bots = []
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs = []
})

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-plugin-'))
  dirs.push(dir)
  return dir
}

function track (bot: FakeBot): FakeBot {
  bots.push(bot)
  return bot
}

function invokePlugin (plugin: Plugin, bot: FakeBot): void {
  plugin(asBot(bot), {} as never)
}

/** Intercept PathWorkerClient post methods so tests never spawn a real worker thread. */
function mockWorkerPosts () {
  const calls: Array<{ method: string; args: unknown[]; instance: unknown }> = []
  const proto = PathWorkerClient.prototype as unknown as Record<string, (...args: any[]) => void>
  for (const method of ['chunkLoad', 'chunkUnload', 'blockUpdate', 'cacheChunk'] as const) {
    const spy = vi.spyOn(proto, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
      calls.push({ method, args, instance: this })
    })
    restores.push(() => { spy.mockRestore() })
  }
  return calls
}

describe('mineflayer plugin entry', () => {
  it('attaches bot.baritone, exposes the Baritone API, and is idempotent on re-invocation', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'settings.txt'), 'allowParkour true\n', 'utf8')
    const bot = track(createFakeBot({ loadedChunks: [] }))
    const logs: Array<{ level: string; message: string }> = []
    const plugin = createBaritonePlugin({
      dataDir: dir,
      logger: (level, message) => logs.push({ level, message })
    })

    invokePlugin(plugin, bot)
    expect(bot.baritone).toBeInstanceOf(Baritone)
    const baritone = getBaritone(asBot(bot))
    expect(baritone.settings().allowParkour.value).toBe(true)
    expect(baritone.settingsFile()).toBe(join(dir, 'settings.txt'))
    expect(baritone.getGameEventHandler()).toBeDefined()
    expect(baritone.getCustomGoalProcess()).toBeDefined()
    expect(baritone.getCommandManager()).toBeDefined()
    expect(baritone.getPathingBehavior()).toBeDefined()

    const endListeners = bot.listenerCount('end')
    const kickedListeners = bot.listenerCount('kicked')
    const tickListeners = bot.listenerCount('physicsTick')

    // Calling the same plugin function again (or a fresh factory function) is a no-op.
    invokePlugin(plugin, bot)
    invokePlugin(createBaritonePlugin({ dataDir: dir }), bot)

    expect(bot.baritone).toBe(baritone)
    expect(bot.listenerCount('end')).toBe(endListeners)
    expect(bot.listenerCount('kicked')).toBe(kickedListeners)
    expect(bot.listenerCount('physicsTick')).toBe(tickListeners)
  })

  it('initializes world, worker and existing chunks when installed on an already-spawned bot', async () => {
    const dir = tempDir()
    const calls = mockWorkerPosts()
    // Fake bot already has game + world columns loaded; no `game` event is emitted after load.
    const bot = track(createFakeBot({ loadedChunks: [[0, 0], [1, -1]] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))

    expect(baritone.getWorldProvider().getCurrentWorld()).not.toBeNull()
    expect(baritone.pathWorker).not.toBeNull()
    const loads = calls.filter(call => call.method === 'chunkLoad')
    expect(loads).toHaveLength(2)
    const coords = loads.map(call => {
      const snapshot = call.args[0] as ChunkSnapshot
      return [snapshot.chunkX, snapshot.chunkZ]
    })
    expect(coords).toEqual(expect.arrayContaining([[0, 0], [1, -1]]))
    const cacheChunks = calls.filter(call => call.method === 'cacheChunk')
    expect(cacheChunks).toHaveLength(2)
    // Each seeded chunk is loaded into the worker before its packed chunk is mirrored.
    const sequence = calls
      .filter(call => call.method === 'chunkLoad' || call.method === 'cacheChunk')
      .map(call => call.method)
    expect(sequence).toEqual(['chunkLoad', 'cacheChunk', 'chunkLoad', 'cacheChunk'])
    expect(baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(0, 0)).not.toBeNull()
    expect(baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(1, -1)).not.toBeNull()

    expect(() => {
      bot.emit('physicsTick')
      bot.emit('physicsTick')
    }).not.toThrow()
    await new Promise(resolve => process.nextTick(resolve))
    expect(baritone.bsi).toBeNull()
  })

  it('waits for the first game event on a not-yet-spawned bot, then initializes and seeds', () => {
    const dir = tempDir()
    const calls = mockWorkerPosts()
    const bot = track(createFakeBot({ loadedChunks: [[0, 0]] }))
    bot.game = {} // login/game packet has not arrived yet
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    expect(baritone.getWorldProvider().getCurrentWorld()).toBeNull()
    expect(baritone.pathWorker).toBeNull()

    bot.game = { minY: -64, height: 384, dimension: 'overworld', gameMode: 'survival' }
    bot.emit('game')
    expect(baritone.getWorldProvider().getCurrentWorld()).not.toBeNull()
    expect(baritone.pathWorker).not.toBeNull()
    expect(calls.filter(call => call.method === 'chunkLoad')).toHaveLength(1)
    expect(calls.filter(call => call.method === 'cacheChunk')).toHaveLength(1)
  })

  it('mirrors loaded chunks, unload repacks, tracked block-change repacks and block updates', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker

    bot.addChunk(0, 0)
    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(worker.chunks).toHaveLength(1)
    const snapshot = worker.chunks[0]!
    expect(snapshot.chunkX).toBe(0)
    expect(snapshot.chunkZ).toBe(0)
    expect(snapshot.states.length).toBe(256 * 384)
    expect(worker.cacheChunks).toHaveLength(1)
    expect(worker.cacheChunks[0]!.x).toBe(0)
    expect(baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(0, 0)).not.toBeNull()

    // Unload: prismarine-world deletes the column before the event; the tracked snapshot packs it.
    bot.removeChunk(0, 0)
    bot.emit('chunkColumnUnload', { x: 0, z: 0 })
    expect(worker.unloaded).toEqual([[0, 0]])
    expect(worker.cacheChunks).toHaveLength(2)
    expect(worker.cacheChunks.at(-1)!.x).toBe(0)
    expect(worker.cacheChunks.at(-1)!.z).toBe(0)

    // Tracked block change repacks and mirrors the chunk; untracked changes only update worker blocks.
    bot.addChunk(1, -1)
    bot.emit('chunkColumnLoad', { x: 16, z: -16 })
    const beforeBlock = worker.cacheChunks.length
    bot.setBlockState(17, 100, -15, CHEST_ID)
    bot.emit('blockUpdate',
      { position: { x: 17, y: 100, z: -15 }, stateId: AIR_ID },
      { position: { x: 17, y: 100, z: -15 }, stateId: CHEST_ID }
    )
    expect(worker.blockUpdates).toEqual([[17, 100, -15, CHEST_ID]])
    expect(worker.cacheChunks.length).toBe(beforeBlock + 1)
    expect(worker.cacheChunks.at(-1)!.special.some(([name]) => name === 'chest')).toBe(true)

    const beforeUntracked = worker.cacheChunks.length
    bot.setBlockState(17, 101, -15, STONE_ID)
    bot.emit('blockUpdate',
      { position: { x: 17, y: 101, z: -15 }, stateId: AIR_ID },
      { position: { x: 17, y: 101, z: -15 }, stateId: STONE_ID }
    )
    expect(worker.blockUpdates.at(-1)).toEqual([17, 101, -15, STONE_ID])
    expect(worker.cacheChunks.length).toBe(beforeUntracked)
  })

  it('mirrors disk-loaded cached chunks and repack-command results into the path worker', () => {
    const dir = tempDir()
    const dimension = { name: 'overworld' as const, logicalHeight: 384, minY: -64 }
    const cacheDir = join(dir, '127.0.0.1:25565', 'minecraft', 'overworld_384', 'cache')
    // Write a cached region to disk before the plugin opens the world.
    const disk = new CachedWorld(cacheDir, dimension)
    const states = new Uint16Array(256 * 384)
    states[((99 - -64) * 256) + 0] = STONE_ID
    disk.queueForPacking({ chunkX: 0, chunkZ: 0, minY: -64, height: 384, states })
    disk.save()

    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker

    // Loading the region from disk notifies the worker mirror.
    baritone.getWorldProvider().getCurrentWorld()!.cache.tryLoadFromDisk(0, 0)
    expect(worker.cacheChunks.some(msg => msg.x === 0 && msg.z === 0)).toBe(true)

    // reloadAllFromDisk re-notifies every chunk in the reloaded region.
    const beforeReload = worker.cacheChunks.length
    baritone.getWorldProvider().getCurrentWorld()!.cache.reloadAllFromDisk()
    expect(worker.cacheChunks.length).toBeGreaterThan(beforeReload)

    // `repack` queues loaded chunks -> CachedWorld update -> mirrored cacheChunk.
    const beforeRepack = worker.cacheChunks.length
    bot.addChunk(0, 0)
    const command = baritone.getCommandManager().execute('repack')
    expect(command?.getNames()).toContain('repack')
    expect(worker.cacheChunks.length).toBeGreaterThan(beforeRepack)
  })

  it('resets workers and cancels pathing when the dimension changes', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const firstWorker = new FakePathWorker()
    baritone.pathWorker = firstWorker as unknown as typeof baritone.pathWorker

    bot.game.dimension = 'the_nether'
    bot.game.minY = 0
    bot.game.height = 256
    bot.emit('game')

    expect(baritone.getWorldProvider().getCurrentWorld()!.dimension.name).toBe('nether')
    expect(baritone.pathWorker).not.toBe(firstWorker)
    expect(firstWorker.terminated).toBe(1)
  })

  it('updates world bounds dynamically after an overworld -> nether dimension switch', () => {
    const dir = tempDir()
    const calls = mockWorkerPosts()
    const bot = track(createFakeBot({ loadedChunks: [[0, 0]] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const ctx = baritone.getPlayerContext()
    expect(ctx.world().getMinY()).toBe(-64)
    expect(ctx.world().getMaxY()).toBe(319)
    expect(new CalculationContext(baritone).minY).toBe(-64)
    expect(new CalculationContext(baritone).maxY).toBe(319)

    bot.removeChunk(0, 0)
    bot.game.dimension = 'the_nether'
    bot.game.minY = 0
    bot.game.height = 256
    bot.emit('game')
    bot.addChunk(0, 0)
    bot.setBlockState(0, 230, 0, STONE_ID)
    bot.setBlockState(0, -10, 0, STONE_ID)

    expect(ctx.world().getMinY()).toBe(0)
    expect(ctx.world().getMaxY()).toBe(255)
    const context = new CalculationContext(baritone)
    expect(context.minY).toBe(0)
    expect(context.maxY).toBe(255)
    expect(ctx.world().getBlockState(new BlockPos(0, 230, 0)).stateId).toBe(STONE_ID)
    // y = -10 is out of the nether range, so the view treats it as air despite the raw block map.
    expect(ctx.world().getBlockState(new BlockPos(0, -10, 0)).isAir()).toBe(true)
    expect(calls.filter(call => call.method === 'chunkLoad')).toHaveLength(1)
  })

  it('shuts down on end: releases controls, detaches listeners, removes bot.baritone and world data', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    baritone.getInputOverrideHandler().setControlState('forward', true)
    expect(bot.getControlState('forward')).toBe(true)
    expect(bot._client.listenerCount('initialize_world_border')).toBe(1)
    expect(bot._client.listenerCount('world_border_center')).toBe(1)
    expect(bot.listenerCount('end')).toBe(1)
    expect(bot.listenerCount('kicked')).toBe(1)

    bot.emit('end', 'bye')

    expect(bot.baritone).toBeUndefined()
    expect(() => getBaritone(asBot(bot))).toThrow(/not loaded/)
    expect(bot.getControlState('forward')).toBe(false)
    expect(bot._client.listenerCount('initialize_world_border')).toBe(0)
    expect(bot._client.listenerCount('world_border_center')).toBe(0)
    expect(bot._client.listenerCount('world_border_size')).toBe(0)
    expect(bot._client.listenerCount('world_border_lerp_size')).toBe(0)
    expect(bot.listenerCount('end')).toBe(0)
    expect(bot.listenerCount('kicked')).toBe(0)
    // tickDriver removed its physicsTick listener; only the physics extension listener remains.
    expect(bot.listenerCount('physicsTick')).toBe(1)
    expect(worker.terminated).toBe(1)
    expect(baritone.getWorldProvider().getCurrentWorld()).toBeNull()

    // shutdown is idempotent
    expect(() => baritone.shutdown()).not.toThrow()
    expect(worker.terminated).toBe(1)
  })

  it('shuts down on kicked and allows loading again on a fresh plugin invocation', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    const plugin = createBaritonePlugin({ dataDir: dir, logger: () => {} })
    invokePlugin(plugin, bot)
    const first = getBaritone(asBot(bot))
    bot.emit('kicked', 'kicked', false)
    expect(bot.baritone).toBeUndefined()
    expect(first.getWorldProvider().getCurrentWorld()).toBeNull()

    invokePlugin(plugin, bot)
    expect(bot.baritone).toBeInstanceOf(Baritone)
    expect(bot.baritone).not.toBe(first)
    bot.emit('end', 'bye')
    expect(bot.baritone).toBeUndefined()
  })

  it('keeps per-bot WorldData and Settings isolated across two bots sharing a dataDir', () => {
    const dir = tempDir()
    const botA = track(createFakeBot({ loadedChunks: [] }))
    const botB = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), botA)
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), botB)
    const a = getBaritone(asBot(botA))
    const b = getBaritone(asBot(botB))

    const worldA = a.getWorldProvider().getCurrentWorld()
    const worldB = b.getWorldProvider().getCurrentWorld()
    expect(worldA).not.toBeNull()
    expect(worldB).not.toBeNull()
    expect(worldA).not.toBe(worldB)
    a.settings().allowParkour.value = true
    expect(b.settings().allowParkour.value).toBe(false)
    a.shutdown()
    expect(b.getWorldProvider().getCurrentWorld()).toBe(worldB)
    expect(botB.baritone).toBe(b)
  })

  it('dispatches tick IN, PlayerUpdate PRE/POST, onPostTick, chunk and packet events to listeners', async () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    const seen: string[] = []
    baritone.getGameEventHandler().registerEventListener({
      onTick: (event) => { seen.push(`tick:${event.getType()}`) },
      onPlayerUpdate: (event) => { seen.push(`playerUpdate:${event.getState()}`) },
      onPostTick: (event) => { seen.push(`postTick:${event.getState()}:${event.getType()}`) },
      onChunkEvent: (event) => { seen.push(`chunk:${event.getType()}`) },
      onReceivePacket: (event) => {
        seen.push(`receive:${event.getState()}:${(event.getPacket() as { name?: string }).name}`)
      }
    })

    bot.emit('physicsTick')
    await new Promise(resolve => process.nextTick(resolve))
    expect(seen).toContain('tick:IN')
    expect(seen).toContain('playerUpdate:PRE')
    expect(seen).toContain('playerUpdate:POST')
    expect(seen).toContain('postTick:POST:IN')

    bot.addChunk(0, 0)
    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(seen).toContain('chunk:POPULATE_FULL')

    bot._client.emit('packet',
      { teleportId: 1, x: 1, y: 100, z: 1, yaw: 0, pitch: 0 },
      { name: 'position', state: 'play' }
    )
    await Promise.resolve()
    expect(seen).toContain('receive:PRE:position')
    expect(seen).toContain('receive:POST:position')

    bot.emit('end', 'bye')
    expect(bot._client.listenerCount('packet')).toBe(0)
  })

  it('exports the default plugin function (bot.loadPlugin(baritone) entry)', () => {
    expect(typeof defaultPlugin).toBe('function')
  })
})
