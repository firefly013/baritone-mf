// Adapter: loaded-chunk world access and mineflayer event conversion.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { BlockState } from '../utils/BlockState'
import type { ChunkSnapshot, LoadedChunkSource } from '../utils/WorldView'
import { ChunkEvent, ChunkEventType } from '../api/event/events/ChunkEvent'
import { BlockChangeEvent } from '../api/event/events/BlockChangeEvent'
import { EventState } from '../api/event/events/type/EventState'
import { BlockPos } from '../api/utils/BlockPos'
import { Pair } from '../api/utils/Pair'

export interface ColumnLike {
  minY?: number
  worldHeight?: number
  getBlockStateId(pos: Vec3): number
}

export interface WorldColumnSource {
  getColumn(chunkX: number, chunkZ: number): ColumnLike | null | undefined
}

function getColumnSource (bot: Bot): WorldColumnSource {
  return (bot.world as unknown as WorldColumnSource)
}

/**
 * Capture a full chunk column as a ChunkSnapshot (layout: ((y-minY)*256)+(z*16)+x).
 * Returns null when the chunk is not loaded.
 */
export function captureChunk (bot: Bot, chunkX: number, chunkZ: number): ChunkSnapshot | null {
  const column = getColumnSource(bot).getColumn(chunkX, chunkZ)
  if (column == null) return null
  const game = bot.game as unknown as { minY?: number; height?: number }
  const minY = column.minY ?? game.minY ?? -64
  const height = column.worldHeight ?? game.height ?? 384
  const states = new Uint16Array(256 * height)
  const baseX = chunkX * 16
  const baseZ = chunkZ * 16
  let index = 0
  for (let y = 0; y < height; y++) {
    const worldY = minY + y
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        states[index++] = column.getBlockStateId(new Vec3(baseX + x, worldY, baseZ + z)) & 0xffff
      }
    }
  }
  return { chunkX, chunkZ, minY, height, states }
}

export class MineflayerLoadedChunkSource implements LoadedChunkSource {
  private readonly bot: Bot

  constructor (bot: Bot) {
    this.bot = bot
  }

  /** Dynamic so dimension changes (bot.game updated by mineflayer) apply without recreating the view. */
  get minY (): number {
    const game = this.bot.game as unknown as { minY?: number } | undefined
    return game?.minY ?? -64
  }

  get height (): number {
    const game = this.bot.game as unknown as { height?: number } | undefined
    return game?.height ?? 384
  }

  private column (chunkX: number, chunkZ: number): ColumnLike | null {
    // Always read the live column: the previous column object becomes stale after a chunk
    // reload/dimension change (and prismarine-world deletes columns on unload).
    return getColumnSource(this.bot).getColumn(chunkX, chunkZ) ?? null
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.column(chunkX, chunkZ) !== null
  }

  getState (x: number, y: number, z: number): BlockState | null {
    const minY = this.minY
    const height = this.height
    if (y < minY || y >= minY + height) return null
    const column = this.column(x >> 4, z >> 4)
    if (column === null) return null
    return BlockState.fromStateId(column.getBlockStateId(new Vec3(x, y, z)))
  }
}

/** chunkColumnLoad / chunkColumnUnload pass the chunk corner Vec3(chunkX*16, 0, chunkZ*16). */
export function chunkCoordsFromCorner (corner: { x: number; z: number }): { chunkX: number; chunkZ: number } {
  return { chunkX: Math.floor(corner.x) >> 4, chunkZ: Math.floor(corner.z) >> 4 }
}

export function toChunkEvent (corner: { x: number; z: number }, state: EventState, type: ChunkEventType): ChunkEvent {
  const { chunkX, chunkZ } = chunkCoordsFromCorner(corner)
  return new ChunkEvent(state, type, chunkX, chunkZ)
}

interface BlockUpdateLike {
  position: Vec3
  stateId: number
}

export function toBlockChangeEvent (_oldBlock: BlockUpdateLike | null, newBlock: BlockUpdateLike | null): BlockChangeEvent | null {
  if (newBlock == null) return null
  const newState = BlockState.fromStateId(newBlock.stateId)
  const pos = new BlockPos(Math.floor(newBlock.position.x), Math.floor(newBlock.position.y), Math.floor(newBlock.position.z))
  const chunk = { x: pos.x >> 4, z: pos.z >> 4 }
  return new BlockChangeEvent(chunk, [new Pair<BlockPos, BlockState>(pos, newState)])
}
