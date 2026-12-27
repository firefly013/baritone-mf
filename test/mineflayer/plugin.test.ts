import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Baritone } from '../../src/core/Baritone'
import { baritone as defaultPlugin, createBaritonePlugin, getBaritone } from '../../src/mineflayer/plugin'
import { asBot, createFakeBot, FakePathWorker, type FakeBot } from './fakeBot'
import type { Plugin } from 'mineflayer'

let dirs: string[] = []
let bots: FakeBot[] = []

afterEach(() => {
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

describe('mineflayer plugin entry', () => {
  it('attaches bot.baritone, exposes the Baritone API, and is idempotent on re-invocation', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'settings.txt'), 'allowParkour true\n', 'utf8')
    const bot = track(createFakeBot())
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

  it('constructs and ticks headlessly after the world descriptor arrives', async () => {
    const dir = tempDir()
    const bot = track(createFakeBot())
    const plugin = createBaritonePlugin({ dataDir: dir, logger: () => {} })
    invokePlugin(plugin, bot)
    const baritone = getBaritone(asBot(bot))

    bot.emit('game')
    expect(baritone.getWorldProvider().getCurrentWorld()).not.toBeNull()
    expect(baritone.pathWorker).not.toBeNull()
    // Replace the real worker client before any worker thread is spawned.
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker

    expect(() => {
      bot.emit('physicsTick')
      bot.emit('physicsTick')
    }).not.toThrow()
    await new Promise(resolve => process.nextTick(resolve))
    // tickDriver clears the BlockStateInterface at the end of every tick.
    expect(baritone.bsi).toBeNull()
    expect(worker.requests).toHaveLength(0)
  })

  it('mirrors loaded chunks, cached chunks, unloads and block updates into the path worker', async () => {
    const dir = tempDir()
    const bot = track(createFakeBot())
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    bot.emit('game')
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker

    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(worker.chunks).toHaveLength(1)
    const snapshot = worker.chunks[0]!
    expect(snapshot.chunkX).toBe(0)
    expect(snapshot.chunkZ).toBe(0)
    expect(snapshot.states.length).toBe(256 * 384)
    // GameEventHandler queued the same snapshot for packing, then the packed chunk was mirrored.
    expect(worker.cacheChunks).toHaveLength(1)
    const cached = baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(0, 0)
    expect(cached).not.toBeNull()
    expect(worker.cacheChunks[0]!.x).toBe(0)
    expect(worker.cacheChunks[0]!.z).toBe(0)

    bot.emit('chunkColumnUnload', { x: 16, z: -16 })
    expect(worker.unloaded).toEqual([[1, -1]])

    bot.emit('blockUpdate',
      { position: { x: 1, y: 100, z: 2 }, stateId: 0 },
      { position: { x: 1, y: 100, z: 2 }, stateId: 1 }
    )
    expect(worker.blockUpdates).toEqual([[1, 100, 2, 1]])
  })

  it('resets workers and cancels pathing when the dimension changes', () => {
    const dir = tempDir()
    const bot = track(createFakeBot())
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    bot.emit('game')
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

  it('shuts down on end: removes bot.baritone, listeners, workers and world data', () => {
    const dir = tempDir()
    const bot = track(createFakeBot())
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    bot.emit('game')
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    expect(bot.listenerCount('end')).toBe(1)
    expect(bot.listenerCount('kicked')).toBe(1)

    bot.emit('end', 'bye')

    expect(bot.baritone).toBeUndefined()
    expect(() => getBaritone(asBot(bot))).toThrow(/not loaded/)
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
    const bot = track(createFakeBot())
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

  it('exports the default plugin function (bot.loadPlugin(baritone) entry)', () => {
    expect(typeof defaultPlugin).toBe('function')
  })
})
