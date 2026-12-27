// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/FasterWorldScanner.java
//
// TS / world-view adaptations:
// - Upstream reads client LevelChunkSection paletted containers directly. This port's loaded
//   world exposes only hasChunk/getState over the world's vertical range, so each chunk is
//   scanned section by section through world.getState(); there is no palette lookup, no
//   single-value palette fast path, and no GlobalPalette registry scan shortcut. Section visit
//   order (playerSection, playerSection - 1, playerSection + 1, ...) and within-section
//   palette-index order (y, z, x) match upstream, except that the upstream SingleValuePalette
//   x/y/z loop order is not distinguished.
// - Like upstream, yLevelThreshold is not used by FasterWorldScanner (only WorldScanner uses it).
// - repack takes snapshots via the shared helper because ICachedWorld#queueForPacking accepts
//   ChunkSnapshot rather than the Minecraft LevelChunk.

import { BlockPos } from '../api/utils/BlockPos'
import type { IWorldScanner, ChunkPos } from '../api/cache/IWorldScanner'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import type { WorldLike } from '../api/utils/WorldLike'
import { repackLoadedChunks } from './worldScannerHelpers'

const DEFAULT_REPACK_RANGE = 40

export class FasterWorldScanner implements IWorldScanner {
  static readonly INSTANCE = new FasterWorldScanner()

  private constructor () {}

  scanChunkRadius (
    ctx: IPlayerContext,
    filter: BlockOptionalMetaLookup,
    max: number,
    _yLevelThreshold: number,
    maxSearchRadius: number
  ): BlockPos[] {
    if (maxSearchRadius < 0) {
      throw new Error('chunkRange must be >= 0')
    }
    const feet = ctx.playerFeet()
    return this.scanChunksInternal(
      ctx,
      filter,
      FasterWorldScanner.getChunkRange(feet.x >> 4, feet.z >> 4, maxSearchRadius),
      max
    )
  }

  scanChunk (
    ctx: IPlayerContext,
    filter: BlockOptionalMetaLookup,
    pos: ChunkPos,
    max: number,
    _yLevelThreshold: number
  ): BlockPos[] {
    const positions = this.scanChunkInternal(ctx, filter, pos, max)
    if (max >= 0) {
      return positions.slice(0, max)
    }
    return positions
  }

  repack (ctx: IPlayerContext): number
  repack (ctx: IPlayerContext, range: number): number
  repack (ctx: IPlayerContext, range: number = DEFAULT_REPACK_RANGE): number {
    return repackLoadedChunks(ctx, range)
  }

  // ordered in a way that the closest blocks are generally first
  static getChunkRange (centerX: number, centerZ: number, chunkRadius: number): ChunkPos[] {
    const chunks: ChunkPos[] = []
    // spiral out
    chunks.push({ x: centerX, z: centerZ })
    for (let i = 1; i < chunkRadius; i++) {
      for (let j = 0; j <= i; j++) {
        chunks.push({ x: centerX - j, z: centerZ - i })
        if (j !== 0) {
          chunks.push({ x: centerX + j, z: centerZ - i })
          chunks.push({ x: centerX - j, z: centerZ + i })
        }
        chunks.push({ x: centerX + j, z: centerZ + i })
        if (j !== i) {
          chunks.push({ x: centerX - i, z: centerZ - j })
          chunks.push({ x: centerX + i, z: centerZ - j })
          if (j !== 0) {
            chunks.push({ x: centerX - i, z: centerZ + j })
            chunks.push({ x: centerX + i, z: centerZ + j })
          }
        }
      }
    }
    return chunks
  }

  private scanChunksInternal (
    ctx: IPlayerContext,
    lookup: BlockOptionalMetaLookup,
    chunkPositions: readonly ChunkPos[],
    maxBlocks: number
  ): BlockPos[] {
    const results: BlockPos[] = []
    for (const pos of chunkPositions) {
      if (maxBlocks >= 0 && results.length >= maxBlocks) {
        break
      }
      const chunkBlocks = this.scanChunkInternal(ctx, lookup, pos, maxBlocks)
      for (const blockPos of chunkBlocks) {
        if (maxBlocks >= 0 && results.length >= maxBlocks) {
          return results
        }
        results.push(blockPos)
      }
    }
    return results
  }

  // max < 0 means no limit
  private scanChunkInternal (
    ctx: IPlayerContext,
    lookup: BlockOptionalMetaLookup,
    pos: ChunkPos,
    max: number
  ): BlockPos[] {
    const world = ctx.world()
    if (!world.hasChunk(pos.x, pos.z)) {
      return []
    }
    const chunkX = pos.x << 4
    const chunkZ = pos.z << 4
    const minY = world.minY
    const height = world.height
    const playerSectionY = (ctx.playerFeet().y - minY) >> 4
    const limit = max < 0 ? Number.MAX_SAFE_INTEGER : max
    return collectChunkSections(
      world,
      lookup,
      chunkX,
      chunkZ,
      minY,
      height,
      playerSectionY,
      limit
    )
  }
}

function collectChunkSections (
  world: WorldLike,
  lookup: BlockOptionalMetaLookup,
  chunkX: number,
  chunkZ: number,
  minY: number,
  height: number,
  playerSection: number,
  max: number
): BlockPos[] {
  // iterate over sections relative to player
  // the caller only keeps the first max hits overall, in order, so no one chunk can ever contribute
  // more than max. stop there.
  const blocks: BlockPos[] = []
  const sectionCount = Math.floor(height / 16)
  let i = playerSection - 1
  let j = playerSection
  for (; (i >= 0 || j < sectionCount) && blocks.length < max; ++j, --i) {
    if (j >= 0 && j < sectionCount) {
      visitSection(world, lookup, blocks, chunkX, minY + j * 16, chunkZ, max)
    }
    if (i >= 0 && i < sectionCount && blocks.length < max) {
      visitSection(world, lookup, blocks, chunkX, minY + i * 16, chunkZ, max)
    }
  }
  return blocks
}

function visitSection (
  world: WorldLike,
  lookup: BlockOptionalMetaLookup,
  blocks: BlockPos[],
  chunkX: number,
  sectionY: number,
  chunkZ: number,
  max: number
): void {
  // Palette storage index order: idx = (y << 8) | (z << 4) | x.
  for (let localY = 0; localY < 16; localY++) {
    for (let localZ = 0; localZ < 16; localZ++) {
      for (let localX = 0; localX < 16; localX++) {
        if (blocks.length >= max) {
          return
        }
        const state = world.getState(chunkX + localX, sectionY + localY, chunkZ + localZ)
        if (state !== null && lookup.has(state)) {
          blocks.push(new BlockPos(chunkX + localX, sectionY + localY, chunkZ + localZ))
        }
      }
    }
  }
}
