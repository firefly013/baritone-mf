// Message protocol between the main thread and the path/packer workers.

import type { GoalJSON } from '../api/pathing/goals/Goal'
import type { EquipmentSlot } from '../api/utils/PlayerLike'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'

export type BlockCoord = [number, number, number]

export type SettingsSnapshot = Record<string, unknown>

export interface ItemLikeSnapshot {
  type: number
  name: string
  count: number
  enchantments?: { name: string; level: number }[]
  /** Damage taken (vanilla ItemStack#getDamageValue) when the item exposes durability. */
  damage?: number
  /** Max durability (vanilla ItemStack#getMaxDamage) when the item exposes durability. */
  maxDamage?: number
}

export interface WorkerPlayerSnapshot {
  effects: { name: string; amplifier: number }[]
  attributes: Record<string, number>
  inventory: {
    items: ItemLikeSnapshot[]
    selected: number
    offhand: ItemLikeSnapshot[]
  }
  creative: boolean
  foodLevel: number
  equipment?: Partial<Record<EquipmentSlot, ItemLikeSnapshot>>
}

export interface WorldBorderSnapshot {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export interface CalculationContextSnapshot {
  settings: SettingsSnapshot
  player: WorkerPlayerSnapshot
  worldBorder: WorldBorderSnapshot
  minY: number
  maxY: number
  dimensionName: string
  /** Optional custom CalculationContext overrides (ElytraProcess#WalkOffCalculationContext). */
  allowFallIntoLava?: boolean
  minFallHeight?: number
  maxFallHeightNoWater?: number
  /** True when costOfPlacingAt / breakCostMultiplierAt / placeBucketCost must return COST_INF. */
  forbidBlockChanges?: boolean
}

export interface SearchRequestMessage {
  type: 'search'
  id: number
  start: BlockCoord
  /**
   * Upstream PathingBehavior#createPathfinder uses player feet as realStart when feet and start
   * share Y and are within 1 block horizontally (Path's PR #4519 zero-length start node).
   * Optional; defaults to start.
   */
  realStart?: BlockCoord
  goal: GoalJSON
  context: CalculationContextSnapshot
  previousPath: BlockCoord[] | null
  primaryTimeoutMS: number
  failureTimeoutMS: number
  dimension: DimensionInfo
  /**
   * Shared 4-byte cancellation flag (Int32Array[1]) created per search. The main thread
   * stores 1 to cancel; the worker polls it with Atomics.load inside the A* loop, since
   * message-based cancel cannot interrupt a synchronous search.
   */
  cancelBuffer?: SharedArrayBuffer
}

export interface CancelMessage {
  type: 'cancel'
  id: number
}

export interface ChunkLoadMessage {
  type: 'chunkLoad'
  chunkX: number
  chunkZ: number
  minY: number
  height: number
  /** Transferable buffer; index = ((y - minY) * 256) + (z * 16) + x. */
  states: Uint16Array
}

export interface ChunkUnloadMessage {
  type: 'chunkUnload'
  chunkX: number
  chunkZ: number
}

export interface BlockUpdateMessage {
  type: 'blockUpdate'
  x: number
  y: number
  z: number
  stateId: number
}

/**
 * A packed 2-bit cached chunk sent to the path worker so its BlockStateInterface
 * can fall back to the cached world for unloaded chunks.
 */
export interface CacheChunkMessage {
  type: 'cacheChunk'
  x: number
  z: number
  height: number
  /** BitSet.toByteArray() of the PathingBlockType data. */
  bytes: Uint8Array
  /** Surface overview block state ids (256 entries, index (z << 4) | x). */
  overviewStateIds: Uint16Array
  /** Tracked block locations: [name, [[x, y, z], ...]]. */
  special: [string, BlockCoord[]][]
  cacheTimestamp: number
}

/**
 * One path step as reported by the worker. `move` is the Moves enum entry name
 * (e.g. 'TRAVERSE_NORTH', 'PARKOUR_EAST') so the main thread can rebuild the
 * exact Movement via Moves.valueOf(move).apply0(context, src).
 */
export interface PathStepDescriptor {
  move: string
  src: BlockCoord
  dest: BlockCoord
  /** Cost of the movement as overridden by Path.postProcess (min of calculated and node cost diff). */
  cost: number
}

export interface SearchProgressMessage {
  type: 'progress'
  id: number
  /** Best path so far (positions + steps), used for backtrack pause detection. */
  positions: BlockCoord[]
  steps: PathStepDescriptor[]
}

export interface SearchResultMessage {
  type: 'result'
  id: number
  status: 'success' | 'failure' | 'cancelled' | 'exception'
  positions: BlockCoord[] | null
  steps: PathStepDescriptor[] | null
  numNodesConsidered: number
  error?: string
}

export type MainToWorkerMessage =
  | SearchRequestMessage
  | CancelMessage
  | ChunkLoadMessage
  | ChunkUnloadMessage
  | BlockUpdateMessage
  | CacheChunkMessage

export type WorkerToMainMessage =
  | SearchProgressMessage
  | SearchResultMessage

/** Worker startup config passed via workerData. */
export interface PathWorkerInitData {
  minY: number
  height: number
  dimension: DimensionInfo
  workerSetupModule?: string
}

// ---- packer worker messages ----

export interface PackRequestMessage {
  type: 'pack'
  id: number
  snapshot: ChunkSnapshot
  /** Settings snapshot at request time (ChunkPacker consults allowWalkOnMagmaBlocks). */
  settings?: SettingsSnapshot
}

export interface PackResultMessage {
  type: 'packed'
  id: number
  message: CacheChunkMessage
}

export interface PackErrorMessage {
  type: 'packError'
  id: number
  error: string
}

export type PackerWorkerResponse = PackResultMessage | PackErrorMessage
