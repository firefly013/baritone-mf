// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/FasterWorldScanner.java
//
// The upstream scanner walks Minecraft paletted chunk sections directly. This port reads the
// same block positions through WorldLike/LoadedChunkSource#getState (the world abstraction
// Baritone-mf exposes on the main thread): chunks are visited in the upstream spiral order,
// sections in the upstream player-section-outward order, and within a section the storage
// order (y, z, x) matches PalettedContainer's bit-storage index; single-state (single-value
// palette) sections use the upstream x, y, z iteration order. The yLevelThreshold parameter
// is ignored by FasterWorldScanner upstream as well.

import { BlockPos } from '../api/utils/BlockPos'
import { BlockState } from '../utils/BlockState'
import { getRegistryBlock } from '../utils/BlockRegistry'
import type { IWorldScanner, ChunkPos } from '../api/cache/IWorldScanner'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import type { WorldLike } from '../api/utils/WorldLike'
import type { ChunkSnapshot } from '../utils/WorldView'

const AIR_STATE_ID = BlockState.fromStateId(0).stateId
const SECTION_SIZE = 16 * 16 * 16

interface ChunkSourceLike {
  getChunk(x: number, z: number, ...rest: unknown[]): ChunkSnapshot | null
}

let airStateIds: Set<number> | null = null

function getAirStateIds(): Set<number> {
  if (airStateIds !== null) {
    return airStateIds
  }
  const ids = new Set<number>()
  for (const name of ['air', 'cave_air', 'void_air']) {
    const block = getRegistryBlock(name)
    for (let stateId = block.minStateId; stateId <= block.maxStateId; stateId++) {
      ids.add(stateId)
    }
  }
  airStateIds = ids
  return ids
}

function captureSnapshot(world: WorldLike, chunkX: number, chunkZ: number): ChunkSnapshot | null {
  if (!world.hasChunk(chunkX, chunkZ)) {
    return null
  }
  const minY = world.minY
  const height = world.height
  const states = new Uint16Array(height * 256)
  const baseX = chunkX * 16
  const baseZ = chunkZ * 16
  let index = 0
  for (let y = 0; y < height; y++) {
    const worldY = minY + y
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const state = world.getState(baseX + x, worldY, baseZ + z)
        states[index++] = state === null ? AIR_STATE_ID : state.stateId
      }
    }
  }
  return { chunkX, chunkZ, minY, height, states }
}

function snapshotIsEmpty(snapshot: ChunkSnapshot): boolean {
  const air = getAirStateIds()
  for (let i = 0; i < snapshot.states.length; i++) {
    if (!air.has(snapshot.states[i]!)) {
      return false
    }
  }
  return true
}

export class FasterWorldScanner implements IWorldScanner {
  static readonly INSTANCE = new FasterWorldScanner()

  private constructor () {}

  scanChunkRadius(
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
    const chunkPositions = FasterWorldScanner.getChunkRange(feet.x >> 4, feet.z >> 4, maxSearchRadius)
    return this.scanChunksInternal(ctx, filter, chunkPositions, max)
  }

  scanChunk(
    ctx: IPlayerContext,
    filter: BlockOptionalMetaLookup,
    pos: ChunkPos,
    max: number,
    _yLevelThreshold: number
  ): BlockPos[] {
    const blocks = this.scanChunkInternal(ctx, filter, pos, max)
    return max >= 0 && blocks.length > max ? blocks.slice(0, max) : blocks
  }

  repack(ctx: IPlayerContext): number
  repack(ctx: IPlayerContext, range: number): number
  repack(ctx: IPlayerContext, range = 40): number {
    const world = ctx.world()
    const cachedWorld = ctx.worldData().getCachedWorld()
    const playerPos = ctx.playerFeet()
    const playerChunkX = playerPos.x >> 4
    const playerChunkZ = playerPos.z >> 4

    const minX = playerChunkX - range
    const minZ = playerChunkZ - range
    const maxX = playerChunkX + range
    const maxZ = playerChunkZ + range

    const worldWithSource = world as WorldLike & { getChunkSource?(): ChunkSourceLike }
    const source = typeof worldWithSource.getChunkSource === 'function'
      ? worldWithSource.getChunkSource()
      : undefined
    const getChunk = source !== undefined
      ? (x: number, z: number): ChunkSnapshot | null => source.getChunk(x, z, null, false)
      : (x: number, z: number): ChunkSnapshot | null => captureSnapshot(world, x, z)

    let queued = 0
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const chunk = getChunk(x, z)
        if (chunk !== null && !snapshotIsEmpty(chunk)) {
          queued++
          cachedWorld.queueForPacking(chunk)
        }
      }
    }
    return queued
  }

  // ordered in a way that the closest blocks are generally first
  static getChunkRange(centerX: number, centerZ: number, chunkRadius: number): ChunkPos[] {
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

  private scanChunksInternal(
    ctx: IPlayerContext,
    lookup: BlockOptionalMetaLookup,
    chunkPositions: readonly ChunkPos[],
    maxBlocks: number
  ): BlockPos[] {
    const result: BlockPos[] = []
    for (const pos of chunkPositions) {
      if (maxBlocks >= 0 && result.length >= maxBlocks) {
        break
      }
      const found = this.scanChunkInternal(ctx, lookup, pos, maxBlocks)
      for (const blockPos of found) {
        if (maxBlocks >= 0 && result.length >= maxBlocks) {
          break
        }
        result.push(blockPos)
      }
    }
    return result
  }

  // max < 0 means no limit
  private scanChunkInternal(
    ctx: IPlayerContext,
    lookup: BlockOptionalMetaLookup,
    pos: ChunkPos,
    max: number
  ): BlockPos[] {
    const world = ctx.world()
    // if chunk is not loaded, return empty
    if (!world.hasChunk(pos.x, pos.z)) {
      return []
    }
    const chunkX = pos.x << 4
    const chunkZ = pos.z << 4
    const playerSectionY = (ctx.playerFeet().y - world.getMinY()) >> 4
    const maxBlocks = max < 0 ? Number.POSITIVE_INFINITY : max
    return this.collectChunkSections(ctx, lookup, chunkX, chunkZ, playerSectionY, maxBlocks)
  }

  private collectChunkSections(
    ctx: IPlayerContext,
    lookup: BlockOptionalMetaLookup,
    chunkX: number,
    chunkZ: number,
    playerSection: number,
    max: number
  ): BlockPos[] {
    const world = ctx.world()
    const blocks: BlockPos[] = []
    const chunkY = world.getMinY()
    const sections = Math.floor(world.getHeight() / 16)
    let i = playerSection - 1
    let j = playerSection
    for (; (i >= 0 || j < sections) && blocks.length < max; ++j, --i) {
      if (j >= 0 && j < sections) {
        this.visitSection(ctx, lookup, chunkX, chunkY + j * 16, chunkZ, blocks, max)
      }
      if (i >= 0 && i < sections && blocks.length < max) {
        this.visitSection(ctx, lookup, chunkX, chunkY + i * 16, chunkZ, blocks, max)
      }
    }
    return blocks
  }

  private visitSection(
    ctx: IPlayerContext,
    lookup: BlockOptionalMetaLookup,
    chunkX: number,
    sectionY: number,
    chunkZ: number,
    blocks: BlockPos[],
    max: number
  ): void {
    const world = ctx.world()
    const states = new Array<BlockState | null>(SECTION_SIZE)
    let firstState: BlockState | null = null
    let firstStateId = -1
    let allSame = true
    let allAir = true
    let index = 0
    for (let y = 0; y < 16; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++, index++) {
          const state = world.getState(chunkX + x, sectionY + y, chunkZ + z)
          states[index] = state
          if (state === null) {
            allSame = false
            continue
          }
          if (firstState === null) {
            firstState = state
            firstStateId = state.stateId
          } else if (allSame && state.stateId !== firstStateId) {
            allSame = false
          }
          if (allAir && !state.isAir()) {
            allAir = false
          }
        }
      }
    }
    if (allAir || firstState === null) {
      return
    }

    if (allSame) {
      // single-value palette doesn't have any data
      if (lookup.has(firstState)) {
        // this is 4k hits, but collectChunkSections's max keeps us from returning more than anyone will look at
        for (let x = 0; x < 16; x++) {
          for (let y = 0; y < 16; y++) {
            for (let z = 0; z < 16; z++) {
              if (blocks.length >= max) {
                return
              }
              blocks.push(new BlockPos(chunkX + x, sectionY + y, chunkZ + z))
            }
          }
        }
      }
      return
    }

    for (let idx = 0; idx < SECTION_SIZE; idx++) {
      const state = states[idx]
      if (state === null || state === undefined || !lookup.has(state)) {
        continue
      }
      if (blocks.length >= max) {
        return
      }
      const x = idx & 15
      const z = (idx >> 4) & 15
      const y = idx >> 8
      blocks.push(new BlockPos(chunkX + x, sectionY + y, chunkZ + z))
    }
  }
}
