// Adapter: WorldLike implementation over a mineflayer bot's loaded chunks.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { BlockState } from '../utils/BlockState'
import { clip } from '../utils/BlockClip'
import { captureChunk, MineflayerLoadedChunkSource } from './worldBridge'
import type { WorldLike, ClipOptions } from '../api/utils/WorldLike'
import type { HitResult } from '../api/utils/HitResult'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { WorldBorderLike } from '../api/utils/WorldBorderLike'

const AIR = BlockState.fromStateId(0)

const DEFAULT_WORLD_BORDER: WorldBorderLike = {
  getMinX: () => -14999992,
  getMaxX: () => 14999992,
  getMinZ: () => -14999992,
  getMaxZ: () => 14999992
}

export interface MineflayerWorldViewOptions {
  getWorldBorder?: () => WorldBorderLike
  onDisconnect?: () => void
}

export class MineflayerWorldView implements WorldLike {
  private readonly bot: Bot
  private readonly source: MineflayerLoadedChunkSource
  private readonly options: MineflayerWorldViewOptions

  constructor (bot: Bot, options: MineflayerWorldViewOptions = {}) {
    this.bot = bot
    this.source = new MineflayerLoadedChunkSource(bot)
    this.options = options
  }

  /** Dynamic bounds: track bot.game minY/height across dimension changes. */
  get minY (): number {
    return this.source.minY
  }

  get height (): number {
    return this.source.height
  }

  getState (x: number, y: number, z: number): BlockState | null {
    return this.source.getState(x, y, z)
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.source.hasChunk(chunkX, chunkZ)
  }

  getBlockState (pos: { x: number; y: number; z: number }): BlockState {
    return this.source.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number {
    return this.minY
  }

  getMaxY (): number {
    return this.minY + this.height - 1
  }

  getHeight (): number {
    return this.height
  }

  isLoaded (x: number, z: number): boolean {
    return this.source.hasChunk(x >> 4, z >> 4)
  }

  clip (start: Vec3, end: Vec3, options: ClipOptions): HitResult {
    return clip(this, start, end, options)
  }

  getWorldBorder (): WorldBorderLike {
    return this.options.getWorldBorder?.() ?? DEFAULT_WORLD_BORDER
  }

  disconnect (): void {
    if (this.options.onDisconnect) {
      this.options.onDisconnect()
    } else {
      const quit = (this.bot as unknown as { quit?: (reason?: string) => void }).quit
      quit?.call(this.bot)
    }
  }

  // LevelChunkAccess shape used by GameEventHandler's chunk event handling (upstream
  // Level#getChunkSource/getChunk). getChunk returns a ChunkSnapshot so CachedWorld.queueForPacking
  // receives the shape it expects.
  getChunkSource (): { getChunk(x: number, z: number, unused: null, load: false): ChunkSnapshot | null } {
    return {
      getChunk: (x: number, z: number) => this.getChunk(x, z)
    }
  }

  getChunk (x: number, z: number): ChunkSnapshot | null {
    return captureChunk(this.bot, x, z)
  }
}
