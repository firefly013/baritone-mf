// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/BlockChangeEvent.java

import { BlockPos } from '../../utils/BlockPos'
import { Pair } from '../../utils/Pair'

// Minimal stand-ins for the Minecraft types replaced by our TS types (Task 4 owns the real
// BlockState/BlockDef; Task 18 swaps these aliases for the real imports).
export interface BlockDefLike {
  readonly id: number
  readonly name: string
}

export interface BlockStateLike {
  getBlock(): BlockDefLike
}

export interface ChunkPosLike {
  readonly x: number
  readonly z: number
}

/**
 * @author Brady
 */
export class BlockChangeEvent {
  private readonly chunk: ChunkPosLike
  private readonly blocks: readonly Pair<BlockPos, BlockStateLike>[]

  constructor(pos: ChunkPosLike, blocks: readonly Pair<BlockPos, BlockStateLike>[]) {
    this.chunk = pos
    this.blocks = blocks
  }

  getChunkPos(): ChunkPosLike {
    return this.chunk
  }

  getBlocks(): readonly Pair<BlockPos, BlockStateLike>[] {
    return this.blocks
  }
}
