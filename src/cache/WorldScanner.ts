// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WorldScanner.java
//
// TS / world-view adaptations:
// - Upstream reads client LevelChunkSection paletted containers; this port's loaded world exposes
//   hasChunk/getState over the world's vertical range, so sections are visited in upstream order
//   (sections sorted by distance from the player's section) and blocks in y/z/x loop order.
//   There is no palette lookup or all-air section shortcut (sections are checked block by block).
// - repack takes snapshots via the shared helper because ICachedWorld#queueForPacking accepts
//   ChunkSnapshot rather than the Minecraft LevelChunk.

import { BlockPos } from '../api/utils/BlockPos'
import type { IWorldScanner, ChunkPos } from '../api/cache/IWorldScanner'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import type { WorldLike } from '../api/utils/WorldLike'
import { isLoadedChunkEmpty, repackLoadedChunks } from './worldScannerHelpers'

const DEFAULT_REPACK_RANGE = 40

function coordinateIterationOrder (sectionCount: number, playerSection: number): number[] {
  const order: number[] = []
  for (let y = 0; y < sectionCount; y++) {
    order.push(y)
  }
  order.sort((a, b) => {
    const diff = Math.abs(a - playerSection) - Math.abs(b - playerSection)
    return diff !== 0 ? diff : a - b
  })
  return order
}

export class WorldScanner implements IWorldScanner {
  static readonly INSTANCE = new WorldScanner()

  private constructor () {}

  scanChunkRadius (
    ctx: IPlayerContext,
    filter: BlockOptionalMetaLookup,
    max: number,
    yLevelThreshold: number,
    maxSearchRadius: number
  ): BlockPos[] {
    const res: BlockPos[] = []

    if (filter.blocks().length === 0) {
      return res
    }
    const world = ctx.world()
    const feet = ctx.playerFeet()

    const maxSearchRadiusSq = maxSearchRadius * maxSearchRadius
    const playerChunkX = feet.x >> 4
    const playerChunkZ = feet.z >> 4
    const minY = world.minY
    const playerY = feet.y - minY

    const playerYBlockStateContainerIndex = playerY >> 4
    const sectionCount = Math.floor(world.height / 16)
    const order = coordinateIterationOrder(sectionCount, playerYBlockStateContainerIndex)

    let searchRadiusSq = 0
    let foundWithinY = false
    while (true) {
      let allUnloaded = true
      let foundChunks = false
      for (let xoff = -searchRadiusSq; xoff <= searchRadiusSq; xoff++) {
        for (let zoff = -searchRadiusSq; zoff <= searchRadiusSq; zoff++) {
          const distance = xoff * xoff + zoff * zoff
          if (distance !== searchRadiusSq) {
            continue
          }
          foundChunks = true
          const chunkX = xoff + playerChunkX
          const chunkZ = zoff + playerChunkZ
          if (!world.hasChunk(chunkX, chunkZ)) {
            continue
          }
          allUnloaded = false
          if (isLoadedChunkEmpty(world, chunkX, chunkZ)) {
            continue
          }
          if (scanChunkInto(
            world,
            chunkX << 4,
            chunkZ << 4,
            minY,
            filter,
            res,
            max,
            yLevelThreshold,
            playerY,
            order
          )) {
            foundWithinY = true
          }
        }
      }
      if ((allUnloaded && foundChunks) ||
        (res.length >= max &&
          (searchRadiusSq > maxSearchRadiusSq || (searchRadiusSq > 1 && foundWithinY)))
      ) {
        return res
      }
      searchRadiusSq++
    }
  }

  scanChunk (
    ctx: IPlayerContext,
    filter: BlockOptionalMetaLookup,
    pos: ChunkPos,
    max: number,
    yLevelThreshold: number
  ): BlockPos[] {
    if (filter.blocks().length === 0) {
      return []
    }
    const world = ctx.world()
    const minY = world.minY
    const feet = ctx.playerFeet()
    const playerY = feet.y - minY

    if (!world.hasChunk(pos.x, pos.z) || isLoadedChunkEmpty(world, pos.x, pos.z)) {
      return []
    }

    const res: BlockPos[] = []
    const sectionCount = Math.floor(world.height / 16)
    const order: number[] = []
    for (let i = 0; i < sectionCount; i++) {
      order.push(i)
    }
    scanChunkInto(
      world,
      pos.x << 4,
      pos.z << 4,
      minY,
      filter,
      res,
      max,
      yLevelThreshold,
      playerY,
      order
    )
    return res
  }

  repack (ctx: IPlayerContext): number
  repack (ctx: IPlayerContext, range: number): number
  repack (ctx: IPlayerContext, range: number = DEFAULT_REPACK_RANGE): number {
    return repackLoadedChunks(ctx, range)
  }
}

function scanChunkInto (
  world: WorldLike,
  chunkX: number,
  chunkZ: number,
  minY: number,
  filter: BlockOptionalMetaLookup,
  result: BlockPos[],
  max: number,
  yLevelThreshold: number,
  playerY: number,
  coordinateIterationOrder: readonly number[]
): boolean {
  let foundWithinY = false
  for (const y0 of coordinateIterationOrder) {
    const yReal = y0 << 4
    const worldSectionY = minY + yReal
    for (let yy = 0; yy < 16; yy++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          const state = world.getState(chunkX + x, worldSectionY + yy, chunkZ + z)
          if (state !== null && filter.has(state)) {
            const y = yReal | yy
            if (result.length >= max) {
              if (Math.abs(y - playerY) < yLevelThreshold) {
                foundWithinY = true
              } else if (foundWithinY) {
                // have found within Y in this chunk, so don't need to consider outside Y
                return true
              }
            }
            result.push(new BlockPos(chunkX + x, y + minY, chunkZ + z))
          }
        }
      }
    }
  }
  return foundWithinY
}
