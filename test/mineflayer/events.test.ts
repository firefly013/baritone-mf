import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { wireBotEvents, worldDescriptorFor } from '../../src/mineflayer/events'
import { EventState } from '../../src/api/event/events/type/EventState'
import { ChunkEventType } from '../../src/api/event/events/ChunkEvent'
import { BlockState } from '../../src/utils/BlockState'
import type { BlockChangeEvent } from '../../src/api/event/events/BlockChangeEvent'
import type { ChunkEvent } from '../../src/api/event/events/ChunkEvent'
import type { WorldEvent } from '../../src/api/event/events/WorldEvent'

const STONE = BlockState.fromName('stone')

function setup (game: Record<string, any> = { dimension: 'overworld', minY: -64, height: 384 }) {
  const handlers = new Map<string, (...args: any[]) => void>()
  const bot = {
    options: { host: 'example.org', port: 25565 },
    game,
    on: (event: string, fn: (...args: any[]) => void) => handlers.set(event, fn),
    removeListener: (event: string) => handlers.delete(event)
  } as unknown as Bot
  const calls = {
    blocks: [] as BlockChangeEvent[],
    chunks: [] as ChunkEvent[],
    worlds: [] as WorldEvent[],
    deaths: 0,
    changed: 0
  }
  const events = {
    onBlockChange: (e: BlockChangeEvent) => calls.blocks.push(e),
    onChunkEvent: (e: ChunkEvent) => calls.chunks.push(e),
    onWorldEvent: (e: WorldEvent) => calls.worlds.push(e),
    onPlayerDeath: () => { calls.deaths++ }
  }
  const off = wireBotEvents(bot, events, { dataDir: '/data', onWorldChanged: () => { calls.changed++ } })
  return { bot, handlers, calls, off }
}

describe('worldDescriptorFor', () => {
  it('builds the per-server/dimension descriptor with logical heights', () => {
    const overworld = setup().bot
    expect(worldDescriptorFor(overworld, '/data')).toEqual({
      serverKey: 'example.org:25565',
      dimensionName: 'minecraft:overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir: '/data'
    })
    const nether = setup({ dimension: 'the_nether', minY: 0, height: 256 }).bot
    const desc = worldDescriptorFor(nether, '/data')
    expect(desc.dimensionName).toBe('minecraft:the_nether')
    expect(desc.dimensionHeight).toBe(128)
    expect(desc.minY).toBe(0)
  })
})

describe('wireBotEvents', () => {
  it('forwards block updates, chunk events, deaths and deduplicates world events', () => {
    const { handlers, calls, off, bot } = setup()
    handlers.get('blockUpdate')!(
      { position: new Vec3(5, 64, 5), stateId: 0 },
      { position: new Vec3(5, 64, 5), stateId: STONE.stateId }
    )
    expect(calls.blocks).toHaveLength(1)
    expect(calls.blocks[0]!.getBlocks()[0]!.second().getBlock().name).toBe('stone')

    handlers.get('chunkColumnLoad')!({ x: 16, z: -16 })
    expect(calls.chunks).toHaveLength(1)
    expect(calls.chunks[0]!.getType()).toBe(ChunkEventType.POPULATE_FULL)
    expect(calls.chunks[0]!.getState()).toBe(EventState.POST)
    expect(calls.chunks[0]!.getX()).toBe(1)

    handlers.get('chunkColumnUnload')!({ x: 0, z: 0 })
    expect(calls.chunks[1]!.getType()).toBe(ChunkEventType.UNLOAD)
    expect(calls.chunks[1]!.getState()).toBe(EventState.PRE)

    handlers.get('death')!()
    expect(calls.deaths).toBe(1)

    handlers.get('game')!()
    handlers.get('game')!()
    expect(calls.worlds).toHaveLength(1)
    expect(calls.changed).toBe(1)
    expect(calls.worlds[0]!.getState()).toBe(EventState.POST)
    expect((calls.worlds[0]!.getWorld() as any).dimensionName).toBe('minecraft:overworld')

    ;(bot.game as any).dimension = 'the_nether'
    handlers.get('game')!()
    expect(calls.worlds).toHaveLength(2)
    expect((calls.worlds[1]!.getWorld() as any).dimensionName).toBe('minecraft:the_nether')

    off()
    expect(handlers.size).toBe(0)
  })
})
