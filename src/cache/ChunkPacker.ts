// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/ChunkPacker.java

import { BlockPos } from '../api/utils/BlockPos'
import { PathingBlockType } from '../pathing/PathingBlockType'
import { BlockState } from '../utils/BlockState'
import type { ChunkSnapshot, LoadedChunkSource } from '../utils/WorldView'
import { BitSet, CachedChunk } from './CachedChunk'
import {
  hasEndEffects,
  isNatural,
  isUltraWarm,
  worldHeight,
  type DimensionInfo
} from './DimensionInfo'

const AIR = BlockState.fromName('air')
const AIR_STATE_IDS: ReadonlySet<number> = new Set([
  BlockState.fromName('air').stateId,
  BlockState.fromName('cave_air').stateId,
  BlockState.fromName('void_air').stateId
])

const BASE_FIRE_BLOCKS = new Set(['fire', 'soul_fire'])
const TALL_GRASS_BLOCKS = new Set(['short_grass', 'fern'])
// DoublePlantBlock and its subclass TallFlowerBlock.
const DOUBLE_PLANT_BLOCKS = new Set([
  'tall_grass', 'large_fern', 'pitcher_plant',
  'sunflower', 'lilac', 'rose_bush', 'peony'
])
// FlowerBlock and its subclasses WitherRoseBlock and EyeblossomBlock.
const FLOWER_BLOCKS = new Set([
  'dandelion', 'torchflower', 'poppy', 'blue_orchid', 'allium', 'azure_bluet',
  'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'wither_rose', 'open_eyeblossom',
  'closed_eyeblossom'
])

type FluidKind = 'empty' | 'water' | 'lava'

interface CachedFluidState {
  readonly kind: FluidKind
  readonly amount: number
  readonly falling: boolean
}

const EMPTY_FLUID: CachedFluidState = { kind: 'empty', amount: 0, falling: false }
const WATER_SOURCE: CachedFluidState = { kind: 'water', amount: 8, falling: false }
const LAVA_SOURCE: CachedFluidState = { kind: 'lava', amount: 8, falling: false }

/**
 * Fluid state as LiquidBlock#getFluidState and the FlowingFluid state classes
 * expose it for the block states we can represent. For liquid blocks the block
 * LEVEL maps into the 9-entry list:
 *   0        -> source (amount 8, not falling)
 *   1..7     -> FlowingFluid.getFlowing(8 - level, false) (amount 8 - level)
 *   8..15    -> FlowingFluid.getFlowing(8, true) (amount 8, falling)
 * Waterlogged blocks and water plants use the WATER source state.
 */
function fluidStateOf (state: BlockState): CachedFluidState {
  const name = state.getName()
  if (name === 'water' || name === 'lava') {
    const kind: FluidKind = name === 'water' ? 'water' : 'lava'
    const rawLevel = Number(state.getValue('level') ?? 0)
    const level = Math.min(Number.isFinite(rawLevel) ? Math.trunc(rawLevel) : 0, 8)
    if (level === 0) return kind === 'water' ? WATER_SOURCE : LAVA_SOURCE
    if (level < 8) return { kind, amount: 8 - level, falling: false }
    return { kind, amount: 8, falling: true }
  }
  const fluid = state.getFluidState()
  if (fluid.isEmpty()) return EMPTY_FLUID
  if (fluid.isWater()) return WATER_SOURCE
  if (fluid.isLava()) return LAVA_SOURCE
  return EMPTY_FLUID
}

/** MovementHelper#possiblyFlowing: FlowingFluid whose getAmount != 8. */
function possiblyFlowing (fluid: CachedFluidState): boolean {
  return fluid.kind !== 'empty' && fluid.amount !== 8
}

/** MovementHelper#isWater: fluid type is WATER or FLOWING_WATER. */
function isWaterFluid (fluid: CachedFluidState): boolean {
  return fluid.kind === 'water'
}

/** MovementHelper#avoidWalkingInto (allowWalkOnMagmaBlocks defaults to false). */
function avoidWalkingInto (state: BlockState): boolean {
  const name = state.getName()
  return !state.getFluidState().isEmpty() ||
    name === 'magma_block' ||
    name === 'cactus' ||
    name === 'sweet_berry_bush' ||
    name === 'wither_rose' ||
    BASE_FIRE_BLOCKS.has(name) ||
    name === 'end_portal' ||
    name === 'cobweb' ||
    name === 'bubble_column'
}

/** MovementHelper#isBottomSlab */
function isBottomSlab (state: BlockState): boolean {
  return state.getName().endsWith('_slab') && state.getValue('type') === 'bottom'
}

/** Upstream checks block instanceof AirBlock / TallGrassBlock / DoublePlantBlock / FlowerBlock. */
function isAirOrPlantForPacking (state: BlockState): boolean {
  if (state.isAir()) return true
  const name = state.getName()
  return TALL_GRASS_BLOCKS.has(name) || DOUBLE_PLANT_BLOCKS.has(name) || FLOWER_BLOCKS.has(name)
}

/**
 * Port of BlockStateBase#blocksMotion / calculateSolid for the neighbor check in
 * vanilla FlowingFluid#getFlow. Prismarine supplies collision shapes; for the
 * blocks involved in water flow this matches their occlusion shape.
 */
function blocksMotion (state: BlockState): boolean {
  const name = state.getName()
  if (name === 'cobweb' || name === 'bamboo_sapling') return false
  if (state.isAir()) return false
  const shapes = state.getShapes()
  if (shapes.length === 0) return false
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let hasBox = false
  for (const raw of shapes) {
    if (raw.length !== 6) continue
    const x1 = raw[0]!
    const y1 = raw[1]!
    const z1 = raw[2]!
    const x2 = raw[3]!
    const y2 = raw[4]!
    const z2 = raw[5]!
    if (![x1, y1, z1, x2, y2, z2].every(Number.isFinite)) continue
    hasBox = true
    minX = Math.min(minX, x1, x2)
    minY = Math.min(minY, y1, y2)
    minZ = Math.min(minZ, z1, z2)
    maxX = Math.max(maxX, x1, x2)
    maxY = Math.max(maxY, y1, y2)
    maxZ = Math.max(maxZ, z1, z2)
  }
  if (!hasBox) return false
  const sizeX = maxX - minX
  const sizeY = maxY - minY
  const sizeZ = maxZ - minZ
  const average = (sizeX + sizeY + sizeZ) / 3
  if (average >= 0.7291666666666666) return true
  return sizeY >= 1.0
}

interface HorizontalDirection {
  readonly dx: number
  readonly dz: number
}

// Direction.Plane.HORIZONTAL order: NORTH, EAST, SOUTH, WEST.
const HORIZONTAL_DIRECTIONS: readonly HorizontalDirection[] = [
  { dx: 0, dz: -1 },
  { dx: 1, dz: 0 },
  { dx: 0, dz: 1 },
  { dx: -1, dz: 0 }
]

const NORMALIZE_EPSILON = Math.fround(1.0E-5)
const EIGHT_NINTHS = Math.fround(0.8888889)

interface FlowVec {
  readonly x: number
  readonly y: number
  readonly z: number
}

function normalize (x: number, y: number, z: number): FlowVec {
  const length = Math.sqrt(x * x + y * y + z * z)
  if (length < NORMALIZE_EPSILON) {
    return { x: 0, y: 0, z: 0 }
  }
  return { x: x / length, y: y / length, z: z / length }
}

function affectsFlow (neighbor: CachedFluidState, currentKind: FluidKind): boolean {
  // FlowingFluid#affectsFlow: fluidState.isEmpty() || fluidState.getType().isSame(this)
  return neighbor.kind === 'empty' || neighbor.kind === currentKind
}

function getSnapshotState (snapshot: ChunkSnapshot, x: number, relY: number, z: number): BlockState {
  if (relY < 0 || relY >= snapshot.height || x < 0 || x > 15 || z < 0 || z > 15) {
    return AIR
  }
  const stateId = snapshot.states[(relY * 256) + (z * 16) + x]
  if (stateId === undefined) return AIR
  return BlockState.fromStateId(stateId)
}

function getWorldState (
  worldX: number,
  worldY: number,
  worldZ: number,
  snapshot: ChunkSnapshot,
  dimension: DimensionInfo,
  loaded: LoadedChunkSource | undefined
): BlockState {
  if (loaded !== undefined) {
    const state = loaded.getState(worldX, worldY, worldZ)
    if (state !== null) return state
  }
  const localX = worldX - (snapshot.chunkX << 4)
  const localZ = worldZ - (snapshot.chunkZ << 4)
  return getSnapshotState(snapshot, localX, worldY - dimension.minY, localZ)
}

/**
 * FlowingFluid#getFlow for the water branch of getPathingBlockType. Only the
 * horizontal zero-ness of the result is consumed (flow.x == 0 && flow.z == 0);
 * the FALLING branch only changes y, so it cannot change that predicate.
 */
function getFlow (
  state: BlockState,
  worldX: number,
  worldY: number,
  worldZ: number,
  snapshot: ChunkSnapshot,
  dimension: DimensionInfo,
  loaded: LoadedChunkSource | undefined
): FlowVec {
  const current = fluidStateOf(state)
  const currentHeight = Math.fround(current.amount / 9)
  let flowX = 0
  let flowZ = 0
  for (const direction of HORIZONTAL_DIRECTIONS) {
    const neighborX = worldX + direction.dx
    const neighborZ = worldZ + direction.dz
    const neighborState = getWorldState(neighborX, worldY, neighborZ, snapshot, dimension, loaded)
    const neighbor = fluidStateOf(neighborState)
    if (!affectsFlow(neighbor, current.kind)) continue
    let height = Math.fround(neighbor.amount / 9)
    let delta = 0
    if (height === 0) {
      const belowState = getWorldState(neighborX, worldY - 1, neighborZ, snapshot, dimension, loaded)
      const below = fluidStateOf(belowState)
      if (!blocksMotion(neighborState) && affectsFlow(below, current.kind)) {
        height = Math.fround(below.amount / 9)
        if (height > 0) {
          delta = Math.fround(currentHeight - Math.fround(height - EIGHT_NINTHS))
        }
      }
    } else if (height > 0) {
      delta = Math.fround(currentHeight - height)
    }
    if (delta === 0) continue
    flowX += Math.fround(direction.dx * delta)
    flowZ += Math.fround(direction.dz * delta)
  }
  return normalize(flowX, 0, flowZ)
}

function getPathingBlockType (
  state: BlockState,
  snapshot: ChunkSnapshot,
  dimension: DimensionInfo,
  x: number,
  relY: number,
  z: number,
  loaded: LoadedChunkSource | undefined
): PathingBlockType {
  const fluid = fluidStateOf(state)
  if (isWaterFluid(fluid)) {
    // only water source blocks are plausibly usable, flowing water should be avoid
    // FLOWING_WATER is a waterfall, it doesn't really matter and caching it as AVOID just makes it look wrong
    if (possiblyFlowing(fluid)) {
      return PathingBlockType.AVOID
    }
    if (
      (x !== 15 && possiblyFlowing(fluidStateOf(getSnapshotState(snapshot, x + 1, relY, z)))) ||
      (x !== 0 && possiblyFlowing(fluidStateOf(getSnapshotState(snapshot, x - 1, relY, z)))) ||
      (z !== 15 && possiblyFlowing(fluidStateOf(getSnapshotState(snapshot, x, relY, z + 1)))) ||
      (z !== 0 && possiblyFlowing(fluidStateOf(getSnapshotState(snapshot, x, relY, z - 1))))
    ) {
      return PathingBlockType.AVOID
    }
    if (x === 0 || x === 15 || z === 0 || z === 15) {
      const worldX = (snapshot.chunkX << 4) + x
      const worldY = relY + dimension.minY
      const worldZ = (snapshot.chunkZ << 4) + z
      const flow = getFlow(state, worldX, worldY, worldZ, snapshot, dimension, loaded)
      if (flow.x === 0.0 && flow.z === 0.0) {
        return PathingBlockType.WATER
      }
      return PathingBlockType.AVOID
    }
    return PathingBlockType.WATER
  }

  if (avoidWalkingInto(state) || isBottomSlab(state)) {
    return PathingBlockType.AVOID
  }
  // We used to do an AABB check here
  // however, this failed in the nether when you were near a nether fortress
  // because fences check their adjacent blocks in the world for their fence connection status to determine AABB shape
  // this caused a nullpointerexception when we saved chunks on unload, because they were unable to check their neighbors
  if (isAirOrPlantForPacking(state)) {
    return PathingBlockType.AIR
  }

  return PathingBlockType.SOLID
}

/**
 * @author Brady
 * @since 8/3/2018
 */
export class ChunkPacker {
  private constructor () {}

  /**
   * Packs a loaded chunk snapshot. When the optional loaded chunk source is
   * supplied, the vanilla flow-vector check on chunk-edge water can also read
   * neighboring chunks; without it, positions outside the snapshot are treated
   * as the unloaded-chunk air that a vanilla client Level returns.
   */
  static packChunk (
    snapshot: ChunkSnapshot,
    dimension: DimensionInfo,
    loaded?: LoadedChunkSource
  ): CachedChunk {
    const height = worldHeight(dimension)
    if (snapshot.height !== height) {
      throw new Error(
        `Chunk snapshot height ${snapshot.height} does not match ${dimension.name} height ${height}`
      )
    }
    if (snapshot.minY !== dimension.minY) {
      throw new Error(
        `Chunk snapshot minY ${snapshot.minY} does not match ${dimension.name} minY ${dimension.minY}`
      )
    }

    const specialBlocks = new Map<string, BlockPos[]>()
    const bitSet = new BitSet(CachedChunk.size(height))

    for (let y0 = 0; y0 < height / 16; y0++) {
      const sectionBase = y0 << 4
      let allAir = true
      for (let offset = 0; offset < 16 * 256; offset++) {
        const stateId = snapshot.states[sectionBase * 256 + offset]
        if (stateId === undefined || !AIR_STATE_IDS.has(stateId)) {
          allAir = false
          break
        }
      }
      if (allAir) {
        // any 16x16x16 area that's all air can be skipped entirely
        // since the index into the bitset is calculated from the x y and z
        // and doesn't function as an append, we can entirely skip the scanning
        // since a bitset is initialized to all zero, and air is saved as zeros
        continue
      }
      for (let y1 = 0; y1 < 16; y1++) {
        const relY = y1 | sectionBase
        for (let z = 0; z < 16; z++) {
          for (let x = 0; x < 16; x++) {
            const stateId = snapshot.states[(relY * 256) + (z * 16) + x]
            const state = stateId === undefined ? AIR : BlockState.fromStateId(stateId)
            const index = CachedChunk.getPositionIndex(x, relY, z)
            const type = getPathingBlockType(state, snapshot, dimension, x, relY, z, loaded)
            bitSet.set(index, (type & 0b10) !== 0)
            bitSet.set(index + 1, (type & 0b01) !== 0)
            const block = state.getBlock()
            if (CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(block)) {
              const name = block.name
              let list = specialBlocks.get(name)
              if (list === undefined) {
                list = []
                specialBlocks.set(name, list)
              }
              list.push(new BlockPos(x, relY + dimension.minY, z))
            }
          }
        }
      }
    }

    const overview = new Array<BlockState>(256)
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        let top: BlockState | null = null
        for (let y = height - 1; y >= 0; y--) {
          const index = CachedChunk.getPositionIndex(x, y, z)
          if (bitSet.get(index) || bitSet.get(index + 1)) {
            top = getSnapshotState(snapshot, x, y, z)
            break
          }
        }
        overview[(z << 4) | x] = top ?? AIR
      }
    }

    return new CachedChunk(snapshot.chunkX, snapshot.chunkZ, height, bitSet, overview, specialBlocks, Date.now())
  }

  static pathingTypeToBlock (type: PathingBlockType, dimension: DimensionInfo): BlockState {
    switch (type) {
      case PathingBlockType.AIR:
        return BlockState.fromName('air')
      case PathingBlockType.WATER:
        return BlockState.fromName('water')
      case PathingBlockType.AVOID:
        return BlockState.fromName('lava')
      case PathingBlockType.SOLID:
        // Dimension solid types
        if (isNatural(dimension)) {
          return BlockState.fromName('stone')
        }
        if (isUltraWarm(dimension)) {
          return BlockState.fromName('netherrack')
        }
        if (hasEndEffects(dimension)) {
          return BlockState.fromName('end_stone')
        }
        throw new Error(`No solid block mapping for dimension ${dimension.name}`)
    }
  }
}
