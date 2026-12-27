// Minimal local interface until Phase 2A's WorldScanner port lands.
// Mirrors the part of upstream src/api/java/baritone/api/cache/IWorldScanner.java used by
// FarmProcess; upstream's `List<Block>` overload maps to readonly BlockDef[].

import type { BlockDef } from '../../utils/BlockState'
import type { BlockPos } from '../utils/BlockPos'
import type { IPlayerContext } from '../utils/IPlayerContext'

export interface IWorldScanner {
  scanChunkRadius (
    ctx: IPlayerContext,
    filter: readonly BlockDef[],
    max: number,
    yLevelThreshold: number,
    maxSearchRadius: number
  ): BlockPos[]

  repack (ctx: IPlayerContext, range?: number): number
}
