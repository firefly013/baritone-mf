// Adapter: mineflayer bot events -> Baritone GameEventHandler, plus world descriptor helper.

import type { Bot } from 'mineflayer'
import { EventState } from '../api/event/events/type/EventState'
import { ChunkEventType } from '../api/event/events/ChunkEvent'
import { WorldEvent } from '../api/event/events/WorldEvent'
import { captureChunk, chunkCoordsFromCorner, toBlockChangeEvent, toChunkEvent } from './worldBridge'
import type { InitWorldOptions } from '../cache/WorldProvider'
import type { GameEventHandler } from '../event/GameEventHandler'
import type { ChunkSnapshot } from '../utils/WorldView'

/** Vanilla 1.21.4 dimension_type logical_height values (dir suffix: overworld_384, the_nether_128, the_end_256). */
const LOGICAL_HEIGHTS: Record<string, number> = {
  overworld: 384,
  the_nether: 128,
  the_end: 256
}

export function worldDescriptorFor (bot: Bot, dataDir: string): InitWorldOptions {
  const options = (bot as unknown as { options?: { host?: string; port?: number } }).options ?? {}
  const serverKey = `${options.host ?? 'localhost'}:${options.port ?? 25565}`
  const game = bot.game as unknown as { dimension?: string; minY?: number; height?: number }
  const rawDimension = game.dimension ?? 'overworld'
  const cleanDimension = rawDimension.replace(/^minecraft:/, '')
  const height = game.height ?? 384
  const minY = game.minY ?? -64
  return {
    serverKey,
    dimensionName: `minecraft:${cleanDimension}`,
    dimensionHeight: LOGICAL_HEIGHTS[cleanDimension] ?? height,
    minY,
    dataDir
  }
}

export interface BotEventSource {
  on(event: string, listener: (...args: any[]) => void): void
  removeListener(event: string, listener: (...args: any[]) => void): void
}

export interface BotEventHooks {
  dataDir: string
  /** Called once per distinct world (server + dimension), after WorldEvent POST is dispatched. */
  onWorldChanged?: (descriptor: InitWorldOptions) => void
  /**
   * Called after the chunkColumnLoad ChunkEvent is dispatched, with the snapshot captured once
   * for the event (null when the column is already gone from the world).
   */
  onChunkColumnLoad?: (snapshot: ChunkSnapshot | null, chunkX: number, chunkZ: number) => void
  /** Called after the chunkColumnUnload ChunkEvent is dispatched. */
  onChunkColumnUnload?: (chunkX: number, chunkZ: number) => void
  /** Called after the blockUpdate BlockChangeEvent is dispatched. */
  onBlockUpdate?: (position: { x: number; y: number; z: number }, stateId: number) => void
}

export type BaritoneEventTarget = Pick<GameEventHandler, 'onBlockChange' | 'onChunkEvent' | 'onWorldEvent' | 'onPlayerDeath'>

/**
 * Wire mineflayer events to the Baritone event bus. Returns an unsubscribe function.
 * World events fire only when the server+dimension descriptor changes (deduplicated).
 */
export function wireBotEvents (bot: Bot, events: BaritoneEventTarget, hooks: BotEventHooks): () => void {
  const source = bot as unknown as BotEventSource
  let currentWorldKey = ''

  const onBlockUpdate = (oldBlock: unknown, newBlock: unknown): void => {
    const event = toBlockChangeEvent(oldBlock as never, newBlock as never)
    if (event === null) {
      return
    }
    events.onBlockChange(event)
    if (hooks.onBlockUpdate !== undefined) {
      const block = newBlock as { position: { x: number; y: number; z: number }; stateId: number }
      hooks.onBlockUpdate({
        x: Math.floor(block.position.x),
        y: Math.floor(block.position.y),
        z: Math.floor(block.position.z)
      }, block.stateId)
    }
  }
  const onChunkLoad = (corner: { x: number; z: number }): void => {
    const event = toChunkEvent(corner, EventState.POST, ChunkEventType.POPULATE_FULL)
    if (hooks.onChunkColumnLoad === undefined) {
      events.onChunkEvent(event)
      return
    }
    const { chunkX, chunkZ } = chunkCoordsFromCorner(corner)
    const snapshot = captureChunk(bot, chunkX, chunkZ)
    // GameEventHandler packs the same snapshot into the cached world (sync), then the owner
    // mirrors it into the path worker.
    events.onChunkEvent(event, snapshot)
    hooks.onChunkColumnLoad(snapshot, chunkX, chunkZ)
  }
  const onChunkUnload = (corner: { x: number; z: number }): void => {
    const event = toChunkEvent(corner, EventState.PRE, ChunkEventType.UNLOAD)
    events.onChunkEvent(event)
    if (hooks.onChunkColumnUnload !== undefined) {
      const { chunkX, chunkZ } = chunkCoordsFromCorner(corner)
      hooks.onChunkColumnUnload(chunkX, chunkZ)
    }
  }
  const onDeath = (): void => {
    events.onPlayerDeath()
  }
  const onGame = (): void => {
    if ((bot.game as unknown as { dimension?: string }).dimension === undefined) {
      return
    }
    const descriptor = worldDescriptorFor(bot, hooks.dataDir)
    const key = `${descriptor.serverKey}|${descriptor.dimensionName}|${descriptor.dimensionHeight}|${descriptor.minY}`
    if (key === currentWorldKey) {
      return
    }
    currentWorldKey = key
    events.onWorldEvent(new WorldEvent(descriptor, EventState.POST))
    hooks.onWorldChanged?.(descriptor)
  }

  source.on('blockUpdate', onBlockUpdate)
  source.on('chunkColumnLoad', onChunkLoad)
  source.on('chunkColumnUnload', onChunkUnload)
  source.on('death', onDeath)
  source.on('game', onGame)

  return () => {
    source.removeListener('blockUpdate', onBlockUpdate)
    source.removeListener('chunkColumnLoad', onChunkLoad)
    source.removeListener('chunkColumnUnload', onChunkUnload)
    source.removeListener('death', onDeath)
    source.removeListener('game', onGame)
  }
}
