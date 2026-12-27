// Path worker: runs A* on the worker thread against a mirror of the main thread's world.
//
// Snapshot semantics: the worker handles messages serially. World messages (chunkLoad,
// chunkUnload, blockUpdate, cacheChunk) that arrive during a synchronous search are queued
// by the Node event loop and applied only after the search returns, so the next search sees
// them. A running search is interrupted through the shared cancelBuffer flag, not messages.

import { parentPort, workerData } from 'node:worker_threads'
import { Vec3 } from 'vec3'
import { Settings } from '../api/Settings'
import { goalFromJSON, setGoalSettings } from '../api/pathing/goals'
import { AStarPathFinder } from '../pathing/calc/AStarPathFinder'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { WorkerBuilderCalculationContext } from './builderCalculationContext'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import { Moves } from '../pathing/movement/Moves'
import { MovementDownward } from '../pathing/movement/movements/MovementDownward'
import { MovementPillar } from '../pathing/movement/movements/MovementPillar'
import { MovementTraverse } from '../pathing/movement/movements/MovementTraverse'
import { MovementAscend } from '../pathing/movement/movements/MovementAscend'
import { MovementDescend } from '../pathing/movement/movements/MovementDescend'
import { MovementFall } from '../pathing/movement/movements/MovementFall'
import { MovementDiagonal } from '../pathing/movement/movements/MovementDiagonal'
import { MovementParkour } from '../pathing/movement/movements/MovementParkour'
import { PathCalculationResultType, type PathCalculationResult } from '../api/utils/PathCalculationResult'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { BlockPos } from '../api/utils/BlockPos'
import { AABB } from '../api/utils/AABB'
import { IPlayerContext } from '../api/utils/IPlayerContext'
import { IPath } from '../api/pathing/calc/IPath'
import { BlockState } from '../utils/BlockState'
import { WorldMirror } from './worldMirror'
import { MirrorCachedWorld, mirrorWorldData } from './mirrorCachedWorld'
import { applySettingsSnapshot } from './settingsSnapshot'
import { isUltraWarm, type DimensionInfo } from '../cache/DimensionInfo'
import { Favoring } from '../utils/pathing/Favoring'
import type { IBaritone } from '../api/IBaritone'
import type { IWorldData } from '../api/cache/IWorldData'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { Goal } from '../api/pathing/goals/Goal'
import type { IMovement } from '../api/pathing/movement/IMovement'
import type { EquipmentSlot, ItemLike, InventoryLike, PlayerLike, FoodDataLike, AbilitiesLike, EffectInstanceLike } from '../api/utils/PlayerLike'
import type { WorldLike, ClipOptions } from '../api/utils/WorldLike'
import type { WorldBorderLike } from '../api/utils/WorldBorderLike'
import type { IPlayerController, ClickType, InteractionHand, GameMode } from '../api/utils/IPlayerController'
import type { Direction } from '../api/utils/Direction'
import type { BlockHitResult, HitResult } from '../api/utils/HitResult'
import type { EntityLike } from '../api/utils/EntityLike'
import type {
  AvoidanceEntitySnapshot,
  BlockCoord,
  ItemLikeSnapshot,
  MainToWorkerMessage,
  PathStepDescriptor,
  PathStepKind,
  PathWorkerInitData,
  SearchRequestMessage,
  SearchResultMessage,
  WorkerPlayerSnapshot,
  WorkerToMainMessage
} from './protocol'

const PROGRESS_THROTTLE_MS = 50
const AIR = BlockState.fromStateId(0)

export interface PathWorkerState {
  mirror: WorldMirror
  cachedWorld: MirrorCachedWorld
  settings: Settings
  postMessage?: (message: WorkerToMainMessage) => void
}

const EMPTY_ITEM: ItemLike = {
  type: 0,
  name: 'air',
  count: 0,
  enchantments: [],
  isEmpty: () => true
}

function itemFromSnapshot (snapshot: ItemLikeSnapshot): ItemLike {
  const damage = snapshot.damage
  const maxDamage = snapshot.maxDamage
  return {
    type: snapshot.type,
    name: snapshot.name,
    count: snapshot.count,
    enchantments: snapshot.enchantments?.map(e => ({ name: e.name, level: e.level })) ?? [],
    isEmpty: () => snapshot.count <= 0,
    ...(damage === undefined ? {} : { getDamageValue: () => damage }),
    ...(maxDamage === undefined ? {} : { getMaxDamage: () => maxDamage })
  }
}

class WorkerInventory implements InventoryLike {
  readonly items: readonly ItemLike[]
  selected: number
  readonly offhand: readonly ItemLike[]

  constructor (inventory: WorkerPlayerSnapshot['inventory']) {
    this.items = inventory.items.map(itemFromSnapshot)
    this.selected = inventory.selected
    this.offhand = inventory.offhand.map(itemFromSnapshot)
  }

  getItem (slot: number): ItemLike {
    return this.items[slot] ?? EMPTY_ITEM
  }
}

class WorkerPlayer implements PlayerLike {
  private readonly inventory: WorkerInventory
  private readonly equipment: Partial<Record<EquipmentSlot, ItemLike>>
  private readonly effects: Map<string, number>
  private readonly attributes: Record<string, number>
  private readonly foodLevel: number
  private readonly creative: boolean

  constructor (snapshot: WorkerPlayerSnapshot) {
    this.inventory = new WorkerInventory(snapshot.inventory)
    this.equipment = {}
    if (snapshot.equipment !== undefined) {
      for (const [slot, item] of Object.entries(snapshot.equipment)) {
        if (item !== undefined) {
          this.equipment[slot as EquipmentSlot] = itemFromSnapshot(item)
        }
      }
    }
    this.effects = new Map(snapshot.effects.map(e => [e.name, e.amplifier]))
    this.attributes = snapshot.attributes
    this.foodLevel = snapshot.foodLevel
    this.creative = snapshot.creative
  }

  position (): Vec3 { return new Vec3(0, 0, 0) }
  getX (): number { return 0 }
  getY (): number { return 0 }
  getZ (): number { return 0 }
  getDeltaMovement (): Vec3 { return new Vec3(0, 0, 0) }
  onGround (): boolean { return false }
  isInWater (): boolean { return false }
  isInLava (): boolean { return false }
  isSwimming (): boolean { return false }
  isUnderWater (): boolean { return false }
  isFallFlying (): boolean { return false }
  isCrouching (): boolean { return false }
  isSprinting (): boolean { return false }
  setSprinting (_sprinting: boolean): void {}
  getYRot (): number { return 0 }
  getXRot (): number { return 0 }
  setYRot (_yRot: number): void {}
  setXRot (_xRot: number): void {}
  yRotO = 0
  xRotO = 0
  // SprintJump (the only getSpeed consumer) runs on the main thread; worker pathfinding never reads it.
  getSpeed (): number { return 0.13 }
  getEyeHeight (_pose?: string): number { return 1.62 }
  getEyePosition (_partialTicks?: number): Vec3 { return new Vec3(0, 1.62, 0) }
  getFoodData (): FoodDataLike { return { getFoodLevel: () => this.foodLevel } }
  getAirSupply (): number { return 300 }
  getMaxAirSupply (): number { return 300 }
  getAbilities (): AbilitiesLike { return { flying: false } }
  getInventory (): InventoryLike { return this.inventory }
  onClimbable (): boolean { return false }
  isInWall (): boolean { return false }
  getBoundingBox (): AABB { return new AABB(0, 0, 0, 0.6, 1.8, 0.6) }
  getFluidHeight (_fluid: string): number { return 0 }
  horizontalCollision = false
  blockPosition (): BlockPos { return new BlockPos(0, 0, 0) }
  getBlockX (): number { return 0 }
  getBlockY (): number { return 0 }
  getBlockZ (): number { return 0 }
  hasEffect (effect: string): boolean { return this.effects.has(effect) }
  getEffect (effect: string): EffectInstanceLike | null {
    const amplifier = this.effects.get(effect)
    return amplifier === undefined ? null : { getAmplifier: () => amplifier }
  }
  getAttributeValue (attribute: string): number { return this.attributes[attribute] ?? 0 }
  getItemInHand (): ItemLike { return this.inventory.getItem(this.inventory.selected) }
  getItemBySlot (slot: EquipmentSlot): ItemLike {
    const captured = this.equipment[slot]
    if (captured !== undefined) return captured
    if (slot === 'mainhand') return this.getItemInHand()
    if (slot === 'offhand') return this.inventory.offhand[0] ?? EMPTY_ITEM
    return EMPTY_ITEM
  }
  isHandsBusy (): boolean { return false }
  swing (): void {}
  isCreative (): boolean { return this.creative }
  inventoryMenu = { containerId: 0 }
  containerMenu = { containerId: 0 }
}

class WorkerWorld implements WorldLike {
  readonly minY: number
  readonly height: number
  private readonly mirror: WorldMirror
  private readonly border: WorldBorderLike
  private readonly dimension: DimensionInfo

  constructor (mirror: WorldMirror, border: WorldBorderLike, dimension: DimensionInfo) {
    this.mirror = mirror
    this.minY = mirror.minY
    this.height = mirror.height
    this.border = border
    this.dimension = dimension
  }

  getState (x: number, y: number, z: number): BlockState | null {
    return this.mirror.getState(x, y, z)
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.mirror.hasChunk(chunkX, chunkZ)
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.mirror.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }

  isLoaded (x: number, z: number): boolean {
    return this.mirror.hasChunk(x >> 4, z >> 4)
  }

  clip (_start: Vec3, _end: Vec3, _options: ClipOptions): HitResult {
    throw new Error('WorkerWorld.clip is not available in the path worker')
  }

  getWorldBorder (): WorldBorderLike {
    return this.border
  }

  dimensionType (): { ultraWarm(): boolean } {
    return { ultraWarm: () => isUltraWarm(this.dimension) }
  }
}

class WorkerPlayerController implements IPlayerController {
  setDestroyDelay (_delay: number): void {}
  private readonly settings: Settings

  constructor (settings: Settings) {
    this.settings = settings
  }

  private unsupported (name: string): never {
    throw new Error(`WorkerPlayerController.${name} is not available in the path worker`)
  }

  syncHeldItem (): void { this.unsupported('syncHeldItem') }
  hasBrokenBlock (): boolean { return this.unsupported('hasBrokenBlock') }
  onPlayerDamageBlock (_pos: BlockPos, _side: Direction): boolean { return this.unsupported('onPlayerDamageBlock') }
  resetBlockRemoving (): void { this.unsupported('resetBlockRemoving') }
  windowClick (_windowId: number, _slotId: number, _mouseButton: number, _clickType: ClickType, _player: PlayerLike): void {
    this.unsupported('windowClick')
  }
  getGameType (): GameMode { return this.unsupported('getGameType') }
  processRightClickBlock (_player: PlayerLike, _world: WorldLike, _hand: InteractionHand, _result: BlockHitResult): 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL' {
    return this.unsupported('processRightClickBlock')
  }
  processRightClick (_player: PlayerLike, _world: WorldLike, _hand: InteractionHand): 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL' {
    return this.unsupported('processRightClick')
  }
  clickBlock (_loc: BlockPos, _face: Direction): boolean { return this.unsupported('clickBlock') }
  setHittingBlock (_hittingBlock: boolean): void { this.unsupported('setHittingBlock') }
  getBlockReachDistance (): number { return this.settings.blockReachDistance.value }
}

/** EntityLike view over a main-thread entity snapshot for worker-side Avoidance.create. */
class WorkerAvoidanceEntity {
  private readonly snapshot: AvoidanceEntitySnapshot
  private readonly positionVec: Vec3

  constructor (snapshot: AvoidanceEntitySnapshot) {
    this.snapshot = snapshot
    this.positionVec = new Vec3(snapshot.x, snapshot.y, snapshot.z)
  }

  get position (): Vec3 {
    return this.positionVec
  }

  getX (): number { return this.snapshot.x }
  getY (): number { return this.snapshot.y }
  getZ (): number { return this.snapshot.z }
  blockPosition (): BlockPos { return new BlockPos(this.snapshot.x, this.snapshot.y, this.snapshot.z) }
  getName (): string { return this.snapshot.name }
  getType (): string {
    return this.snapshot.type ?? (this.snapshot.name.includes(':') ? this.snapshot.name : `minecraft:${this.snapshot.name}`)
  }

  getCategory (): string | undefined {
    return this.snapshot.category ?? undefined
  }

  isMob (): boolean | undefined {
    if (this.snapshot.mob !== null) {
      return this.snapshot.mob
    }
    if (this.snapshot.category !== null) {
      return this.snapshot.category === 'Hostile mobs' || this.snapshot.category === 'Passive mobs'
    }
    return undefined
  }

  isCreepy (): boolean | undefined {
    return this.snapshot.creepy === null ? undefined : this.snapshot.creepy
  }

  isLiving (): boolean {
    return this.snapshot.living === true
  }

  isAlive (): boolean {
    return this.snapshot.alive
  }
}

class WorkerPlayerContext extends IPlayerContext {
  private readonly settingsImpl: Settings
  private readonly playerImpl: WorkerPlayer
  private readonly worldImpl: WorkerWorld
  private readonly worldDataImpl: IWorldData
  private readonly controllerImpl: WorkerPlayerController
  private readonly entitiesList: readonly EntityLike[]

  constructor (
    settings: Settings,
    player: WorkerPlayer,
    world: WorkerWorld,
    worldData: IWorldData,
    entities: readonly EntityLike[] = []
  ) {
    super()
    this.settingsImpl = settings
    this.playerImpl = player
    this.worldImpl = world
    this.worldDataImpl = worldData
    this.controllerImpl = new WorkerPlayerController(settings)
    this.entitiesList = entities
  }

  player (): PlayerLike { return this.playerImpl }
  playerController (): IPlayerController { return this.controllerImpl }
  world (): WorldLike { return this.worldImpl }
  worldData (): IWorldData { return this.worldDataImpl }
  objectMouseOver (): HitResult | null { return null }
  viewerPos (): BetterBlockPos { return new BetterBlockPos(0, 0, 0) }
  entities (): Iterable<EntityLike> { return this.entitiesList }
  settings (): Settings { return this.settingsImpl }
}

/** Minimal IPath over the previous search's positions; Favoring only reads positions(). */
class SnapshotPath extends IPath {
  private readonly path: BetterBlockPos[]
  private readonly goal: Goal

  constructor (path: BetterBlockPos[], goal: Goal) {
    super()
    this.path = path
    this.goal = goal
  }

  movements (): IMovement[] {
    throw new Error('SnapshotPath has no movements')
  }

  positions (): BetterBlockPos[] {
    return this.path
  }

  getGoal (): Goal {
    return this.goal
  }

  getNumNodesConsidered (): number {
    return 0
  }
}

function toBlockCoord (pos: { x: number; y: number; z: number }): BlockCoord {
  return [pos.x, pos.y, pos.z]
}

function avoidanceWorldData (
  state: PathWorkerState,
  dimension: DimensionInfo,
  spawners: readonly BlockCoord[]
): IWorldData & { dimension: DimensionInfo } {
  const base = mirrorWorldData(state.cachedWorld)
  const baseCache = base.getCachedWorld()
  const cached: ICachedWorld = {
    getRegion: (regionX, regionZ) => baseCache.getRegion(regionX, regionZ),
    queueForPacking: () => { throw new Error('MirrorCachedWorld is read-only') },
    isCached: (blockX, blockZ) => baseCache.isCached(blockX, blockZ),
    // The main thread already queried spawners around the real player feet with upstream args;
    // return exactly those (ignoring the worker player's placeholder position).
    getLocationsOf: (block, maximum, centerX, centerZ, maxRegionDistanceSq) =>
      block === 'spawner'
        ? spawners.map(([x, y, z]) => new BlockPos(x, y, z))
        : baseCache.getLocationsOf(block, maximum, centerX, centerZ, maxRegionDistanceSq),
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  return {
    getCachedWorld: () => cached,
    getWaypoints: () => base.getWaypoints(),
    dimension
  }
}

export function createCalculationContext (
  message: SearchRequestMessage,
  state: PathWorkerState
): { context: CalculationContext, playerContext: WorkerPlayerContext } {
  const snapshot = message.context
  applySettingsSnapshot(state.settings, snapshot.settings)
  const border = snapshot.worldBorder
  const worldBorder: WorldBorderLike = {
    getMinX: () => border.minX,
    getMaxX: () => border.maxX,
    getMinZ: () => border.minZ,
    getMaxZ: () => border.maxZ
  }
  const world = new WorkerWorld(state.mirror, worldBorder, message.dimension)
  const entities: EntityLike[] = (message.avoidance?.entities ?? [])
    .map(entity => new WorkerAvoidanceEntity(entity) as unknown as EntityLike)
  const worldData = avoidanceWorldData(state, message.dimension, message.avoidance?.spawners ?? [])
  const player = new WorkerPlayer(snapshot.player)
  const playerContext = new WorkerPlayerContext(state.settings, player, world, worldData, entities)
  const baritone = {
    settings: () => state.settings,
    getPlayerContext: () => playerContext,
    logDirect: () => {},
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
  const context: CalculationContext = snapshot.builder !== undefined
    ? new WorkerBuilderCalculationContext(baritone, snapshot.builder)
    : new CalculationContext(baritone, true)
  if (snapshot.allowFallIntoLava !== undefined) {
    context.allowFallIntoLava = snapshot.allowFallIntoLava
  }
  if (snapshot.minFallHeight !== undefined) {
    context.minFallHeight = snapshot.minFallHeight
  }
  if (snapshot.maxFallHeightNoWater !== undefined) {
    context.maxFallHeightNoWater = snapshot.maxFallHeightNoWater
  }
  if (snapshot.jumpPenalty !== undefined) {
    context.jumpPenalty = snapshot.jumpPenalty
  }
  if (snapshot.backtrackCostFavoringCoefficient !== undefined) {
    context.backtrackCostFavoringCoefficient = snapshot.backtrackCostFavoringCoefficient
  }
  if (snapshot.forbidBlockChanges === true) {
    context.costOfPlacingAt = () => COST_INF
    context.breakCostMultiplierAt = () => COST_INF
    context.placeBucketCost = () => COST_INF
  }
  return { context, playerContext }
}

function movementStepKind (movement: IMovement): PathStepKind {
  if (movement instanceof MovementDownward) return 'DOWNWARD'
  if (movement instanceof MovementPillar) return 'PILLAR'
  if (movement instanceof MovementTraverse) return 'TRAVERSE'
  if (movement instanceof MovementAscend) return 'ASCEND'
  if (movement instanceof MovementDescend) return 'DESCEND'
  if (movement instanceof MovementFall) return 'FALL'
  if (movement instanceof MovementDiagonal) return 'DIAGONAL'
  if (movement instanceof MovementParkour) return 'PARKOUR'
  throw new Error(`Unsupported movement class ${(movement as object).constructor?.name ?? 'unknown'}`)
}

function describePathSteps (movements: readonly IMovement[], context: CalculationContext): PathStepDescriptor[] {
  return movements.map(movement => {
    const src = movement.getSrc()
    const dest = movement.getDest()
    let moveName = (movement as { movesName?: string | null }).movesName ?? null
    if (moveName === null) {
      for (const moves of Moves.values()) {
        if (moves.apply0(context, src).getDest().equals(dest)) {
          moveName = moves.name
          break
        }
      }
    }
    if (moveName === null) {
      throw new Error(`No Moves entry reproduces ${src.toString()} -> ${dest.toString()}`)
    }
    return {
      move: moveName,
      kind: movementStepKind(movement),
      src: toBlockCoord(src),
      dest: toBlockCoord(dest),
      cost: movement.getCost(),
      calculatedWhileLoaded: movement.calculatedWhileLoaded()
    }
  })
}

function exceptionResult (id: number, error: string, numNodesConsidered: number): SearchResultMessage {
  return {
    type: 'result',
    id,
    status: 'exception',
    positions: null,
    steps: null,
    numNodesConsidered,
    error
  }
}

function buildResult (
  id: number,
  result: PathCalculationResult,
  finder: AStarPathFinder,
  context: CalculationContext
): SearchResultMessage {
  const numNodesConsidered = finder.numNodesConsidered
  switch (result.getType()) {
    case PathCalculationResultType.SUCCESS_TO_GOAL:
    case PathCalculationResultType.SUCCESS_SEGMENT: {
      const path = result.getPath()
      if (path === null) {
        return exceptionResult(id, 'PathCalculationResult reported success without a path', numNodesConsidered)
      }
      const positions = path.positions().map(toBlockCoord)
      const steps = describePathSteps(path.movements(), context)
      return { type: 'result', id, status: 'success', positions, steps, numNodesConsidered }
    }
    case PathCalculationResultType.CANCELLATION:
      return { type: 'result', id, status: 'cancelled', positions: null, steps: null, numNodesConsidered }
    case PathCalculationResultType.EXCEPTION:
      return exceptionResult(
        id,
        finder.getLastError() ?? 'Path calculation failed with an exception',
        numNodesConsidered
      )
    case PathCalculationResultType.FAILURE:
    default:
      return { type: 'result', id, status: 'failure', positions: null, steps: null, numNodesConsidered }
  }
}

export function handleSearchRequest (message: SearchRequestMessage, state: PathWorkerState): SearchResultMessage {
  try {
    applySettingsSnapshot(state.settings, message.context.settings)
    setGoalSettings(state.settings)
    const goal = goalFromJSON(message.goal)
    const { context, playerContext } = createCalculationContext(message, state)

    const [startX, startY, startZ] = message.start
    const start = new BetterBlockPos(startX, startY, startZ)
    const realStart = message.realStart === undefined
      ? start
      : new BetterBlockPos(message.realStart[0], message.realStart[1], message.realStart[2])
    const previousPath = message.previousPath === null
      ? null
      : new SnapshotPath(
          message.previousPath.map(([x, y, z]) => new BetterBlockPos(x, y, z)),
          goal
        )
    const favoring = new Favoring(playerContext, previousPath, context, state.settings)
    const finder = new AStarPathFinder(realStart, startX, startY, startZ, goal, favoring, context)
    if (message.cancelBuffer !== undefined) {
      finder.cancelFlag = new Int32Array(message.cancelBuffer)
    }

    let lastProgressAt = 0
    finder.progressCallback = () => {
      const post = state.postMessage
      if (post === undefined) return
      const now = Date.now()
      if (now - lastProgressAt < PROGRESS_THROTTLE_MS) return
      const best = finder.bestPathSoFar()
      if (best === null) return
      lastProgressAt = now
      post({
        type: 'progress',
        id: message.id,
        positions: best.positions().map(toBlockCoord),
        steps: []
      })
    }

    const result = finder.calculate(message.primaryTimeoutMS, message.failureTimeoutMS)
    return buildResult(message.id, result, finder, context)
  } catch (err) {
    return exceptionResult(message.id, err instanceof Error ? err.message : String(err), 0)
  }
}

function handleWorkerMessage (message: MainToWorkerMessage, state: PathWorkerState): SearchResultMessage | null {
  switch (message.type) {
    case 'chunkLoad':
      state.mirror.applyChunkLoad(message)
      return null
    case 'chunkUnload':
      state.mirror.applyChunkUnload(message)
      return null
    case 'blockUpdate':
      state.mirror.applyBlockUpdate(message)
      return null
    case 'cacheChunk':
      state.cachedWorld.putChunk(message)
      return null
    case 'search':
      return handleSearchRequest(message, state)
    case 'cancel':
      // A synchronous search cannot yield to process this message; the shared cancelBuffer
      // is the mechanism that interrupts a running search. Accept and ignore it here.
      return null
  }
}

const port = parentPort
if (port !== null) {
  const init = workerData as PathWorkerInitData
  const pending: MainToWorkerMessage[] = []
  let handler: ((message: MainToWorkerMessage) => void) | null = null
  port.on('message', (raw: unknown) => {
    const message = raw as MainToWorkerMessage
    if (handler === null) {
      pending.push(message)
    } else {
      handler(message)
    }
  })
  void (async () => {
    if (init.workerSetupModule !== undefined) {
      await import(init.workerSetupModule)
    }
    const state: PathWorkerState = {
      mirror: new WorldMirror(init.minY, init.height),
      cachedWorld: new MirrorCachedWorld(init.dimension),
      settings: new Settings(),
      postMessage: message => port.postMessage(message)
    }
    handler = message => {
      const result = handleWorkerMessage(message, state)
      if (result !== null) {
        port.postMessage(result)
      }
    }
    for (const message of pending.splice(0)) {
      handler(message)
    }
  })().catch(error => {
    // Surface setup failures (e.g. workerSetupModule import) as an uncaught worker error.
    setTimeout(() => { throw error }, 0)
  })
}
