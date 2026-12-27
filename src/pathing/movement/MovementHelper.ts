// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/MovementHelper.java
//
// TS adaptations:
// - Upstream reads the static Baritone.settings() in several predicates. Per-bot settings are
//   threaded through optional `settings` parameters (defaulting to a fresh default Settings) and
//   ctx overloads read IPlayerContext#settings?.().
// - `instanceof XxxBlock` checks become 1.21.4 block-name predicates.
// - Optional<Rotation>/Optional<T> become T | null.
// - The world border comes from BlockStateInterface#worldBorder (built from WorldLike#getWorldBorder).
// - attemptToPlaceABlock uses InventoryHelper (temporary stand-in for InventoryBehavior, Task 17).

import { Vec3 } from 'vec3'
import { BlockState, type BlockDef } from '../../utils/BlockState'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { ToolSet } from '../../utils/ToolSet'
import { Settings } from '../../api/Settings'
import { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { IBaritone } from '../../api/IBaritone'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { BlockPos } from '../../api/utils/BlockPos'
import { Direction } from '../../api/utils/Direction'
import { Rotation } from '../../api/utils/Rotation'
import { RotationUtils } from '../../utils/RotationUtils'
import { RayTraceUtils } from '../../utils/RayTraceUtils'
import { VecUtils } from '../../utils/VecUtils'
import { AABB } from '../../api/utils/AABB'
import { Input } from '../../api/utils/input/Input'
import { BlockHitResult, HitResultType } from '../../api/utils/HitResult'
import { MovementStatus } from '../../api/pathing/movement/MovementStatus'
import { MovementState, MovementTarget } from './MovementState'
import { MovementOption } from './MovementOption'
import { Ternary } from '../precompute/Ternary'
import { COST_INF } from '../../api/pathing/movement/ActionCosts'
import {
  isBaseFireBlock,
  isBlockNormalCube as semanticsIsBlockNormalCube,
  isWater as semanticsIsWater,
  isLava as semanticsIsLava,
  isWaterloggedSolidTop as semanticsIsWaterloggedSolidTop,
  isBottomSlab as semanticsIsBottomSlab
} from '../../utils/BlockSemantics'
import type { CalculationContext } from './CalculationContext'
import { selectThrowawayForLocation } from './InventoryHelper'
import type { EquipmentSlot, ItemLike, PlayerLike } from '../../api/utils/PlayerLike'

export enum PlaceResult {
  READY_TO_PLACE = 'READY_TO_PLACE',
  ATTEMPTING = 'ATTEMPTING',
  NO_OPTION = 'NO_OPTION'
}

const DEFAULT_SETTINGS = new Settings()

const DIRECTION_VALUES: readonly Direction[] = Direction.values()

export const HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP: readonly Direction[] = [
  Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST, Direction.DOWN
]

type BlockLike = BlockState | BlockDef

function blockName (b: BlockLike): string {
  return typeof (b as BlockState).getName === 'function' ? (b as BlockState).getName() : (b as BlockDef).name
}

function normalizeName (name: string): string {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

function settingsForCtx (ctx: IPlayerContext): Settings {
  return ctx.settings?.() ?? DEFAULT_SETTINGS
}

function bsiForCtx (ctx: IPlayerContext): BlockStateInterface {
  return new BlockStateInterface(ctx.world(), ctx.worldData(), {
    useTheRealWorld: !settingsForCtx(ctx).pathThroughCachedOnly.value,
    worldBorder: ctx.world().getWorldBorder?.()
  })
}

function isContext (x: unknown): x is CalculationContext {
  return typeof x === 'object' && x !== null && 'precomputedData' in x
}

function isBsi (x: unknown): x is BlockStateInterface {
  return typeof x === 'object' && x !== null && typeof (x as BlockStateInterface).get0 === 'function'
}

// ---------------------------------------------------------------------------
// 1.21.4 vanilla block-class membership (name based)
// ---------------------------------------------------------------------------

// BlockSetType#canOpenByHand(): true for all wooden and copper doors, false for iron.
const NON_WOODEN_DOORS = new Set(['iron_door'])

// AbstractSkullBlock is the superclass of both floor SkullBlock and WallSkullBlock.
const ALL_SKULL_NAMES = new Set([
  'skeleton_skull', 'skeleton_wall_skull',
  'wither_skeleton_skull', 'wither_skeleton_wall_skull',
  'player_head', 'player_wall_head',
  'zombie_head', 'zombie_wall_head',
  'creeper_head', 'creeper_wall_head',
  'dragon_head', 'dragon_wall_head',
  'piglin_head', 'piglin_wall_head'
])
// SkullBlock (extends AbstractSkullBlock): floor skulls/heads only; wall variants extend
// AbstractSkullBlock directly and are NOT instanceof SkullBlock (upstream quirk).
const SKULL_BLOCK_NAMES = new Set([
  'skeleton_skull', 'wither_skeleton_skull', 'player_head',
  'zombie_head', 'creeper_head', 'dragon_head', 'piglin_head'
])

const AMETHYST_CLUSTER_NAMES = new Set([
  'amethyst_cluster', 'large_amethyst_bud', 'medium_amethyst_bud', 'small_amethyst_bud'
])
const AZALEA_NAMES = new Set(['azalea', 'flowering_azalea'])
const WATERLILY_NAMES = new Set(['lily_pad'])
const CAULDRON_NAMES = new Set(['cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron'])

// FallingBlock subclasses in 1.21.4: AnvilBlock, ColoredFallingBlock (sand/red_sand/gravel),
// ConcretePowderBlock (16 colours), DragonEggBlock.
const FALLING_BLOCK_NAMES = new Set([
  'sand', 'red_sand', 'gravel',
  'anvil', 'chipped_anvil', 'damaged_anvil',
  'dragon_egg',
  'white_concrete_powder', 'orange_concrete_powder', 'magenta_concrete_powder',
  'light_blue_concrete_powder', 'yellow_concrete_powder', 'lime_concrete_powder',
  'pink_concrete_powder', 'gray_concrete_powder', 'light_gray_concrete_powder',
  'cyan_concrete_powder', 'purple_concrete_powder', 'blue_concrete_powder',
  'brown_concrete_powder', 'green_concrete_powder', 'red_concrete_powder',
  'black_concrete_powder'
])

// BlockBehaviour.BlockStateBase#canBeReplaced(): Properties#replaceable(), set for exactly
// the 25 blocks of the vanilla minecraft:replaceable tag in 1.21.4.
const REPLACEABLE_NAMES = new Set([
  'air', 'water', 'lava', 'short_grass', 'fern', 'dead_bush', 'seagrass',
  'tall_seagrass', 'fire', 'soul_fire', 'snow', 'vine', 'glow_lichen',
  'resin_clump', 'light', 'tall_grass', 'large_fern', 'structure_void',
  'void_air', 'cave_air', 'bubble_column', 'warped_roots', 'nether_sprouts',
  'crimson_roots', 'hanging_roots'
])

const CLIMBABLE_NAMES = new Set([
  'ladder', 'vine', 'weeping_vines', 'weeping_vines_plant', 'twisting_vines', 'twisting_vines_plant'
])

const INFESTED_NAMES = new Set([
  'infested_stone', 'infested_cobblestone', 'infested_stone_bricks',
  'infested_mossy_stone_bricks', 'infested_cracked_stone_bricks',
  'infested_chiseled_stone_bricks', 'infested_deepslate'
])

// Block.isShapeFullBlock(collisionShape): voxel occupancy equals the full unit cube.
function fullCollisionShape (state: BlockState): boolean {
  const shapes = state.getShapes()
  if (shapes.length === 0) return false
  const EPS = 1e-7
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  for (const raw of shapes) {
    xs.push(raw[0]!, raw[3]!)
    ys.push(raw[1]!, raw[4]!)
    zs.push(raw[2]!, raw[5]!)
  }
  const sortedUnique = (arr: number[]): number[] => {
    arr.sort((a, b) => a - b)
    const out: number[] = []
    for (const v of arr) {
      if (out.length === 0 || Math.abs(v - out[out.length - 1]!) > EPS) out.push(v)
    }
    return out
  }
  const ux = sortedUnique(xs)
  const uy = sortedUnique(ys)
  const uz = sortedUnique(zs)
  if (ux.length < 2 || uy.length < 2 || uz.length < 2) return false
  if (Math.abs(ux[0]!) > EPS || Math.abs(ux[ux.length - 1]! - 1) > EPS) return false
  if (Math.abs(uy[0]!) > EPS || Math.abs(uy[uy.length - 1]! - 1) > EPS) return false
  if (Math.abs(uz[0]!) > EPS || Math.abs(uz[uz.length - 1]! - 1) > EPS) return false
  const idx = (coords: number[], value: number): number => coords.findIndex(c => Math.abs(c - value) <= EPS)
  const nx = ux.length - 1
  const ny = uy.length - 1
  const nz = uz.length - 1
  const grid = new Uint8Array(nx * ny * nz)
  for (const raw of shapes) {
    const x1 = idx(ux, raw[0]!); const y1 = idx(uy, raw[1]!); const z1 = idx(uz, raw[2]!)
    const x2 = idx(ux, raw[3]!); const y2 = idx(uy, raw[4]!); const z2 = idx(uz, raw[5]!)
    if (x1 < 0 || y1 < 0 || z1 < 0 || x2 < 0 || y2 < 0 || z2 < 0) return false
    for (let y = y1; y < y2; y++) {
      for (let z = z1; z < z2; z++) {
        for (let x = x1; x < x2; x++) grid[(y * nz + z) * nx + x] = 1
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] !== 1) return false
  return true
}

/**
 * Vanilla 1.21.4 BlockState#isPathfindable(PathComputationType.LAND) for the block-state-only
 * path. Mirrors BlockSemantics's private helper (Task 4 bytecode reconstruction); kept here so
 * MovementHelper can evaluate the Ternary predicates with arbitrary settings.
 */
function isPathfindableLand (state: BlockState): boolean {
  const name = state.getName()
  if (name === 'powder_snow') return true
  if (name === 'water') return true
  if (name === 'lava') return false
  if (name.endsWith('_door')) return state.getValue('open') === true
  if (name.endsWith('_fence_gate')) return state.getValue('open') === true
  if (name.endsWith('_trapdoor')) return state.getValue('open') === true
  if (name === 'snow') return Number(state.getValue('layers') ?? 1) < 5
  if (
    name.endsWith('_slab') || name.endsWith('_stairs') || name.endsWith('_fence') ||
    name.endsWith('_wall') || name.endsWith('_pane') || name === 'iron_bars' ||
    CAULDRON_NAMES.has(name) || name.endsWith('_bed') || name.endsWith('candle_cake') ||
    name.endsWith('_wall_hanging_sign') || name === 'flower_pot' || name.startsWith('potted_') ||
    name === 'anvil' || name === 'chipped_anvil' || name === 'damaged_anvil' ||
    AZALEA_NAMES.has(name) || name === 'bamboo' || name === 'bell' || name === 'brewing_stand' ||
    name === 'cactus' || name === 'cake' || name === 'campfire' || name === 'soul_campfire' ||
    name === 'chain' || name === 'chest' || name === 'trapped_chest' ||
    name === 'chorus_plant' || name === 'cocoa' || name === 'composter' ||
    name === 'conduit' || name === 'decorated_pot' || name === 'dirt_path' ||
    name === 'dragon_egg' || name === 'enchanting_table' || name === 'end_portal_frame' ||
    name === 'ender_chest' || name === 'farmland' || name === 'grindstone' ||
    name === 'heavy_core' || name === 'hopper' || name === 'lantern' || name === 'soul_lantern' ||
    name === 'lectern' || name === 'mud' || name === 'pointed_dripstone' ||
    name === 'respawn_anchor' || name === 'end_rod' || name === 'lightning_rod' ||
    name === 'sculk_sensor' || name === 'calibrated_sculk_sensor' || name === 'sea_pickle' ||
    name === 'sniffer_egg' || name === 'soul_sand' || name === 'stonecutter' ||
    name === 'moving_piston' || name === 'piston' || name === 'sticky_piston' ||
    name === 'piston_head' || ALL_SKULL_NAMES.has(name)
  ) {
    return false
  }
  return !fullCollisionShape(state)
}

export class MovementHelper {
  static readonly PlaceResult = PlaceResult

  private constructor () {}

  // -------------------------------------------------------------------------
  // Block class / state helpers (replace Java instanceof checks)
  // -------------------------------------------------------------------------

  static isBlockNormalCube (state: BlockState): boolean {
    return semanticsIsBlockNormalCube(state)
  }

  static isWater (state: BlockState): boolean
  static isWater (ctx: IPlayerContext, bp: BlockPos): boolean
  static isWater (stateOrCtx: BlockState | IPlayerContext, bp?: BlockPos): boolean {
    if (bp !== undefined) {
      return MovementHelper.isWater(BlockStateInterface.get(stateOrCtx as IPlayerContext, bp))
    }
    return semanticsIsWater(stateOrCtx as BlockState)
  }

  static isLava (state: BlockState): boolean {
    return semanticsIsLava(state)
  }

  static isLiquid (ctx: IPlayerContext, p: BlockPos): boolean
  static isLiquid (state: BlockState): boolean
  static isLiquid (first: IPlayerContext | BlockState, p?: BlockPos): boolean {
    if (p !== undefined) {
      return MovementHelper.isLiquid(BlockStateInterface.get(first as IPlayerContext, p))
    }
    return !(first as BlockState).getFluidState().isEmpty()
  }

  static isWaterloggedSolidTop (state: BlockState): boolean {
    return semanticsIsWaterloggedSolidTop(state)
  }

  static isBottomSlab (state: BlockState): boolean {
    return semanticsIsBottomSlab(state)
  }

  static isClimbable (block: BlockLike): boolean {
    return CLIMBABLE_NAMES.has(blockName(block))
  }

  static isAirBlock (block: BlockLike): boolean {
    if (block instanceof BlockState) return block.isAir()
    return block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air'
  }

  static canBeReplaced (state: BlockState): boolean {
    return REPLACEABLE_NAMES.has(state.getName())
  }

  static isFallingBlock (block: BlockLike): boolean {
    return FALLING_BLOCK_NAMES.has(blockName(block))
  }

  static isFenceGate (block: BlockLike): boolean {
    return blockName(block).endsWith('_fence_gate')
  }

  static isDoor (block: BlockLike): boolean {
    return blockName(block).endsWith('_door')
  }

  static isWoodenDoor (block: BlockLike): boolean {
    const name = blockName(block)
    return name.endsWith('_door') && !NON_WOODEN_DOORS.has(name)
  }

  static isCarpet (block: BlockLike): boolean {
    const name = blockName(block)
    return name.endsWith('_carpet') && name !== 'pale_moss_carpet'
  }

  static isSlab (block: BlockLike): boolean {
    return blockName(block).endsWith('_slab')
  }

  static isStair (block: BlockLike): boolean {
    return blockName(block).endsWith('_stairs')
  }

  static isTrapDoor (block: BlockLike): boolean {
    return blockName(block).endsWith('_trapdoor')
  }

  static isAzalea (block: BlockLike): boolean {
    return AZALEA_NAMES.has(blockName(block))
  }

  static isShulkerBox (block: BlockLike): boolean {
    const name = blockName(block)
    return name === 'shulker_box' || name.endsWith('_shulker_box')
  }

  static isAmethystCluster (block: BlockLike): boolean {
    return AMETHYST_CLUSTER_NAMES.has(blockName(block))
  }

  static isStainedGlass (block: BlockLike): boolean {
    return blockName(block).endsWith('_stained_glass')
  }

  static isAbstractSkull (block: BlockLike): boolean {
    return ALL_SKULL_NAMES.has(blockName(block))
  }

  static isSkullBlock (block: BlockLike): boolean {
    return SKULL_BLOCK_NAMES.has(blockName(block))
  }

  static isCauldron (block: BlockLike): boolean {
    return CAULDRON_NAMES.has(blockName(block))
  }

  static isWaterlily (block: BlockLike): boolean {
    return WATERLILY_NAMES.has(blockName(block))
  }

  static isLiquidBlock (block: BlockLike): boolean {
    const name = blockName(block)
    return name === 'water' || name === 'lava'
  }

  static isBucketPickup (state: BlockState): boolean {
    // BucketPickup implementors: LiquidBlock (water/lava), BubbleColumnBlock, PowderSnowBlock,
    // and SimpleWaterloggedBlock (any state with the waterlogged property).
    const name = state.getName()
    return name === 'water' || name === 'lava' || name === 'bubble_column' ||
      name === 'powder_snow' || state.hasProperty('waterlogged')
  }

  static isLiquidBlockContainerAcceptingWater (state: BlockState): boolean {
    // LiquidBlockContainer implementors are Kelp/KelpPlant/Seagrass/TallSeagrass (canPlaceLiquid
    // returns false) and SimpleWaterloggedBlock (canPlaceLiquid returns fluid == WATER).
    return state.hasProperty('waterlogged')
  }

  static isTransparent (block: BlockDef): boolean {
    return block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air' ||
      block.name === 'lava' || block.name === 'water'
  }

  static isFluidSource (state: BlockState): boolean {
    if (state.getFluidState().isEmpty()) return false
    const name = state.getName()
    if (name === 'water' || name === 'lava') {
      return Number(state.getValue('level') ?? 0) === 0
    }
    // waterlogged blocks and water plants (seagrass/kelp/bubble_column) hold source water
    return true
  }

  private static fluidAmount (state: BlockState): number {
    if (state.getFluidState().isEmpty()) return 0
    const name = state.getName()
    if (name === 'water' || name === 'lava') {
      const level = Number(state.getValue('level') ?? 0)
      if (level <= 0 || level >= 8) return 8
      return 8 - level
    }
    return 8
  }

  static possiblyFlowing (state: BlockState): boolean {
    return !state.getFluidState().isEmpty() && MovementHelper.fluidAmount(state) !== 8
  }

  static isFlowing (x: number, y: number, z: number, state: BlockState, bsi: BlockStateInterface): boolean {
    if (state.getFluidState().isEmpty()) return false
    if (MovementHelper.fluidAmount(state) !== 8) return true
    return MovementHelper.possiblyFlowing(bsi.get0(x + 1, y, z)) ||
      MovementHelper.possiblyFlowing(bsi.get0(x - 1, y, z)) ||
      MovementHelper.possiblyFlowing(bsi.get0(x, y, z + 1)) ||
      MovementHelper.possiblyFlowing(bsi.get0(x, y, z - 1))
  }

  private static isFallingFree (state: BlockState): boolean {
    const name = state.getName()
    return state.isAir() ||
      name === 'fire' || name === 'soul_fire' ||
      name === 'water' || name === 'lava' || name === 'bubble_column' ||
      MovementHelper.canBeReplaced(state)
  }

  // -------------------------------------------------------------------------
  // avoidBreaking
  // -------------------------------------------------------------------------

  static avoidBreaking (context: CalculationContext, x: number, y: number, z: number, state: BlockState): boolean
  static avoidBreaking (bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState, settings?: Settings): boolean
  static avoidBreaking (
    first: CalculationContext | BlockStateInterface, x: number, y: number, z: number, state: BlockState, settingsArg?: Settings
  ): boolean {
    if (isContext(first)) {
      const context = first
      const bsi = context.bsi
      return !bsi.worldBorder.canPlaceAt(x, z) ||
        context.precomputedData.neverBreak(bsi, state) ||
        MovementHelper.avoidAdjacentBreaking(bsi, x, y + 1, z, true, context.settings) ||
        MovementHelper.avoidAdjacentBreaking(bsi, x + 1, y, z, false, context.settings) ||
        MovementHelper.avoidAdjacentBreaking(bsi, x - 1, y, z, false, context.settings) ||
        MovementHelper.avoidAdjacentBreaking(bsi, x, y, z + 1, false, context.settings) ||
        MovementHelper.avoidAdjacentBreaking(bsi, x, y, z - 1, false, context.settings)
    }
    const bsi = first
    const settings = settingsArg ?? DEFAULT_SETTINGS
    if (!bsi.worldBorder.canPlaceAt(x, z)) {
      return true
    }
    const block = state.getBlock()
    return settings.blocksToDisallowBreaking.value.some(name => normalizeName(name) === block.name) ||
      block.name === 'ice' // ice becomes water, and water can mess up the path
      || INFESTED_NAMES.has(block.name)
      || MovementHelper.avoidAdjacentBreaking(bsi, x, y + 1, z, true, settings)
      || MovementHelper.avoidAdjacentBreaking(bsi, x + 1, y, z, false, settings)
      || MovementHelper.avoidAdjacentBreaking(bsi, x - 1, y, z, false, settings)
      || MovementHelper.avoidAdjacentBreaking(bsi, x, y, z + 1, false, settings)
      || MovementHelper.avoidAdjacentBreaking(bsi, x, y, z - 1, false, settings)
  }

  static avoidAdjacentBreaking (
    bsi: BlockStateInterface, x: number, y: number, z: number, directlyAbove: boolean, settings: Settings = DEFAULT_SETTINGS
  ): boolean {
    const state = bsi.get0(x, y, z)
    const block = state.getBlock()
    if (!directlyAbove &&
      MovementHelper.isFallingBlock(block) &&
      settings.avoidUpdatingFallingBlocks.value &&
      MovementHelper.isFallingFree(bsi.get0(x, y - 1, z))) {
      return true
    }
    if (MovementHelper.isLiquidBlock(block)) {
      if (directlyAbove || settings.strictLiquidCheck.value) {
        return true
      }
      const level = Number(state.getValue('level') ?? 0)
      if (level === 0) {
        return true
      }
      return !MovementHelper.isLiquidBlock(bsi.get0(x, y - 1, z).getBlock())
    }
    return !state.getFluidState().isEmpty()
  }

  // -------------------------------------------------------------------------
  // canWalkThrough
  // -------------------------------------------------------------------------

  static canWalkThrough (ctx: IPlayerContext, pos: BlockPos): boolean
  static canWalkThrough (bsi: BlockStateInterface, x: number, y: number, z: number, state?: BlockState, settings?: Settings): boolean
  static canWalkThrough (context: CalculationContext, x: number, y: number, z: number, state?: BlockState): boolean
  static canWalkThrough (
    first: IPlayerContext | BlockStateInterface | CalculationContext,
    a: BlockPos | number, b?: number, c?: number, d?: BlockState, e?: Settings
  ): boolean {
    if (isContext(first)) {
      const x = a as number
      return first.precomputedData.canWalkThrough(first.bsi, x, b!, c!, d ?? first.get(x, b!, c!))
    }
    if (isBsi(first)) {
      const x = a as number
      const state = d ?? first.get0(x, b!, c!)
      const settings = e ?? DEFAULT_SETTINGS
      const ternary = MovementHelper.canWalkThroughBlockState(state, settings)
      if (ternary === Ternary.YES) return true
      if (ternary === Ternary.NO) return false
      return MovementHelper.canWalkThroughPosition(first, x, b!, c!, state, settings)
    }
    const ctx = first
    const pos = a as BlockPos
    return MovementHelper.canWalkThrough(bsiForCtx(ctx), pos.x, pos.y, pos.z, undefined, settingsForCtx(ctx))
  }

  static canWalkThroughBlockState (state: BlockState, settings: Settings = DEFAULT_SETTINGS): Ternary {
    const block = state.getBlock()
    const name = block.name
    if (state.isAir()) {
      return Ternary.YES
    }
    if (isBaseFireBlock(state) || name === 'cobweb' || name === 'end_portal' || name === 'cocoa' ||
      MovementHelper.isAbstractSkull(block) || name === 'bubble_column' || MovementHelper.isShulkerBox(block) ||
      MovementHelper.isSlab(block) || MovementHelper.isTrapDoor(block) || name === 'honey_block' ||
      name === 'end_rod' || name === 'sweet_berry_bush' || name === 'wither_rose' || name === 'pointed_dripstone' ||
      MovementHelper.isAmethystCluster(block) || MovementHelper.isAzalea(block)) {
      return Ternary.NO
    }
    if (name === 'big_dripleaf') {
      return Ternary.NO
    }
    if (name === 'powder_snow') {
      return Ternary.NO
    }
    if (settings.blocksToAvoid.value.some(b => normalizeName(b) === name)) {
      return Ternary.NO
    }
    if (MovementHelper.isDoor(block)) {
      return MovementHelper.isWoodenDoor(block) ? Ternary.YES : Ternary.NO
    }
    if (MovementHelper.isFenceGate(block)) {
      return Ternary.YES
    }
    if (MovementHelper.isCarpet(block)) {
      return Ternary.MAYBE
    }
    if (name === 'snow') {
      return Ternary.MAYBE
    }
    if (!state.getFluidState().isEmpty()) {
      if (MovementHelper.fluidAmount(state) !== 8) {
        return Ternary.NO
      } else {
        return Ternary.MAYBE
      }
    }
    if (MovementHelper.isCauldron(block)) {
      return Ternary.NO
    }
    return isPathfindableLand(state) ? Ternary.YES : Ternary.NO
  }

  static canWalkThroughPosition (
    bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState, settings: Settings = DEFAULT_SETTINGS
  ): boolean {
    const block = state.getBlock()
    if (MovementHelper.isCarpet(block)) {
      return MovementHelper.canWalkOn(bsi, x, y - 1, z, undefined, settings)
    }
    if (state.getName() === 'snow') {
      if (!bsi.worldContainsLoadedChunk(x, z)) {
        return true
      }
      if (Number(state.getValue('layers') ?? 0) >= 3) {
        return false
      }
      return MovementHelper.canWalkOn(bsi, x, y - 1, z, undefined, settings)
    }
    if (!state.getFluidState().isEmpty()) {
      if (MovementHelper.isFlowing(x, y, z, state, bsi)) {
        return false
      }
      if (settings.assumeWalkOnWater.value) {
        return false
      }
      const up = bsi.get0(x, y + 1, z)
      if (!up.getFluidState().isEmpty() || MovementHelper.isWaterlily(up.getBlock())) {
        return false
      }
      return state.getFluidState().isWater()
    }
    return isPathfindableLand(state)
  }

  static fullyPassableBlockState (state: BlockState): Ternary {
    const block = state.getBlock()
    const name = block.name
    if (state.isAir()) {
      return Ternary.YES
    }
    if (isBaseFireBlock(state) || name === 'tripwire' || name === 'cobweb' || name === 'vine' ||
      name === 'ladder' || name === 'cocoa' || MovementHelper.isAzalea(block) || MovementHelper.isDoor(block) ||
      MovementHelper.isFenceGate(block) || name === 'snow' || !state.getFluidState().isEmpty() ||
      MovementHelper.isTrapDoor(block) || name === 'end_portal' || MovementHelper.isSkullBlock(block) ||
      name === 'honey_block' || name === 'sweet_berry_bush' || name === 'wither_rose' ||
      name === 'big_dripleaf' || MovementHelper.isAmethystCluster(block) || MovementHelper.isShulkerBox(block)) {
      return Ternary.NO
    }
    return isPathfindableLand(state) ? Ternary.YES : Ternary.NO
  }

  static fullyPassable (context: CalculationContext, x: number, y: number, z: number, state?: BlockState): boolean
  static fullyPassable (ctx: IPlayerContext, pos: BlockPos): boolean
  static fullyPassable (
    first: CalculationContext | IPlayerContext, a: number | BlockPos, b?: number, c?: number, stateArg?: BlockState
  ): boolean {
    if (isContext(first)) {
      const x = a as number
      return first.precomputedData.fullyPassable(first.bsi, x, b!, c!, stateArg ?? first.get(x, b!, c!))
    }
    const ctx = first
    const pos = a as BlockPos
    const state = ctx.world().getBlockState(pos)
    const ternary = MovementHelper.fullyPassableBlockState(state)
    if (ternary === Ternary.YES) return true
    if (ternary === Ternary.NO) return false
    return MovementHelper.fullyPassablePosition(bsiForCtx(ctx), pos.x, pos.y, pos.z, state)
  }

  static fullyPassablePosition (_bsi: BlockStateInterface, _x: number, _y: number, _z: number, state: BlockState): boolean {
    return isPathfindableLand(state)
  }

  // -------------------------------------------------------------------------
  // isReplaceable
  // -------------------------------------------------------------------------

  static isReplaceable (x: number, y: number, z: number, state: BlockState, bsi: BlockStateInterface): boolean {
    const block = state.getBlock()
    if (state.isAir()) {
      return true
    }
    if (block.name === 'snow') {
      if (!bsi.worldContainsLoadedChunk(x, z)) {
        return true
      }
      return Number(state.getValue('layers') ?? 0) === 1
    }
    if (block.name === 'large_fern' || block.name === 'tall_grass') {
      return true
    }
    return MovementHelper.canBeReplaced(state)
  }

  // -------------------------------------------------------------------------
  // Doors / gates
  // -------------------------------------------------------------------------

  static isDoorPassable (state: BlockState, side: Direction): boolean {
    const open = state.getValue('open') === true
    const facingName = String(state.getValue('facing'))
    const closedFacing = Direction.byName(facingName)
    if (closedFacing === null) throw new Error(`Unknown door facing ${facingName}`)
    const openFacing = state.getValue('hinge') === 'left'
      ? closedFacing.getClockWise()
      : closedFacing.getCounterClockWise()
    return side !== (open ? openFacing : closedFacing)
  }

  static isGatePassable (ctx: IPlayerContext, gatePos: BlockPos, playerPos: BlockPos): boolean {
    if (playerPos.equals(gatePos)) {
      return false
    }
    const state = BlockStateInterface.get(ctx, gatePos)
    if (!MovementHelper.isFenceGate(state.getBlock())) {
      return true
    }
    return state.getValue('open') === true
  }

  // -------------------------------------------------------------------------
  // avoidWalkingInto
  // -------------------------------------------------------------------------

  static avoidWalkingInto (state: BlockState, settings: Settings = DEFAULT_SETTINGS): boolean {
    const block = state.getBlock()
    const name = block.name
    return !state.getFluidState().isEmpty() ||
      (name === 'magma_block' && !settings.allowWalkOnMagmaBlocks.value) ||
      name === 'cactus' ||
      name === 'sweet_berry_bush' ||
      name === 'wither_rose' ||
      isBaseFireBlock(state) ||
      name === 'end_portal' ||
      name === 'cobweb' ||
      name === 'bubble_column'
  }

  // -------------------------------------------------------------------------
  // canWalkOn
  // -------------------------------------------------------------------------

  static canWalkOn (ctx: IPlayerContext, pos: BlockPos, state?: BlockState): boolean
  static canWalkOn (bsi: BlockStateInterface, x: number, y: number, z: number, state?: BlockState, settings?: Settings): boolean
  static canWalkOn (context: CalculationContext, x: number, y: number, z: number, state?: BlockState): boolean
  static canWalkOn (
    first: IPlayerContext | BlockStateInterface | CalculationContext,
    a: any, b?: any, c?: any, d?: any, e?: any
  ): boolean {
    if (isContext(first)) {
      const x = a as number
      return first.precomputedData.canWalkOn(first.bsi, x, b as number, c as number, d ?? first.get(x, b as number, c as number))
    }
    if (isBsi(first)) {
      const x = a as number
      const state = (d as BlockState | undefined) ?? first.get0(x, b as number, c as number)
      const settings = (e as Settings | undefined) ?? DEFAULT_SETTINGS
      const ternary = MovementHelper.canWalkOnBlockState(state, settings)
      if (ternary === Ternary.YES) return true
      if (ternary === Ternary.NO) return false
      return MovementHelper.canWalkOnPosition(first, x, b as number, c as number, state, settings)
    }
    const ctx = first
    const pos = a as BlockPos
    return MovementHelper.canWalkOn(bsiForCtx(ctx), pos.x, pos.y, pos.z, b as BlockState | undefined, settingsForCtx(ctx))
  }

  static canWalkOnBlockState (state: BlockState, settings: Settings = DEFAULT_SETTINGS): Ternary {
    const block = state.getBlock()
    const name = block.name
    if (MovementHelper.isBlockNormalCube(state) &&
      (name !== 'magma_block' || settings.allowWalkOnMagmaBlocks.value) &&
      name !== 'bubble_column' && name !== 'honey_block') {
      return Ternary.YES
    }
    if (MovementHelper.isAzalea(block)) {
      return Ternary.YES
    }
    if (name === 'ladder' || (MovementHelper.isClimbable(block) && settings.allowVines.value)) {
      return Ternary.YES
    }
    if (name === 'farmland' || name === 'dirt_path' || name === 'soul_sand') {
      return Ternary.YES
    }
    if (name === 'ender_chest' || name === 'chest' || name === 'trapped_chest') {
      return Ternary.YES
    }
    if (name === 'glass' || MovementHelper.isStainedGlass(block)) {
      return Ternary.YES
    }
    if (MovementHelper.isStair(block)) {
      return Ternary.YES
    }
    if (MovementHelper.isWater(state) && !MovementHelper.isWaterloggedSolidTop(state) && !MovementHelper.isSlab(block)) {
      return Ternary.MAYBE
    }
    if (MovementHelper.isLava(state) && settings.assumeWalkOnLava.value) {
      return Ternary.MAYBE
    }
    if (MovementHelper.isSlab(block)) {
      if (!settings.allowWalkOnBottomSlab.value) {
        if (state.getValue('type') !== 'bottom') {
          return Ternary.YES
        }
        return Ternary.NO
      }
      return Ternary.YES
    }
    return Ternary.NO
  }

  static canWalkOnPosition (
    bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState, settings: Settings = DEFAULT_SETTINGS
  ): boolean {
    const block = state.getBlock()
    if (MovementHelper.isWater(state)) {
      const upState = bsi.get0(x, y + 1, z)
      const up = upState.getBlock()
      if (MovementHelper.isWaterlily(up) || MovementHelper.isCarpet(up)) {
        return true
      }
      if (MovementHelper.isFlowing(x, y, z, state, bsi) ||
        (MovementHelper.isWater(upState) && MovementHelper.possiblyFlowing(upState))) {
        return MovementHelper.isWater(upState) && !settings.assumeWalkOnWater.value
      }
      return MovementHelper.isWater(upState) !== settings.assumeWalkOnWater.value
    }
    if (MovementHelper.isLava(state) && !MovementHelper.isFlowing(x, y, z, state, bsi) && settings.assumeWalkOnLava.value) {
      return true
    }
    return false
  }

  // -------------------------------------------------------------------------
  // Frost walker
  // -------------------------------------------------------------------------

  private static equipmentItem (player: PlayerLike, slot: EquipmentSlot): ItemLike | null {
    if (typeof player.getItemBySlot === 'function') {
      return player.getItemBySlot(slot)
    }
    if (slot === 'mainhand') return player.getItemInHand()
    if (slot === 'offhand') return player.getInventory().offhand[0] ?? null
    return null
  }

  static hasFrostWalker (ctx: IPlayerContext): boolean {
    const slots: readonly EquipmentSlot[] = ['mainhand', 'offhand', 'feet', 'legs', 'chest', 'head']
    for (const slot of slots) {
      const stack = MovementHelper.equipmentItem(ctx.player(), slot)
      if (stack === null) continue
      for (const enchant of stack.enchantments ?? []) {
        if (normalizeName(enchant.name) === 'frost_walker' && slot === 'feet') {
          return true
        }
      }
    }
    return false
  }

  private static isFrostedIceMeltTarget (state: BlockState): boolean {
    return state.getName() === 'water' && Number(state.getValue('level') ?? 0) === 0
  }

  static canUseFrostWalker (context: CalculationContext, state: BlockState): boolean
  static canUseFrostWalker (ctx: IPlayerContext, pos: BlockPos): boolean
  static canUseFrostWalker (first: CalculationContext | IPlayerContext, arg: BlockState | BlockPos): boolean {
    if (isContext(first)) {
      return first.frostWalker !== 0 && MovementHelper.isFrostedIceMeltTarget(arg as BlockState)
    }
    const ctx = first
    const pos = arg as BlockPos
    const hasFrostWalker = MovementHelper.hasFrostWalker(ctx)
    const state = BlockStateInterface.get(ctx, pos)
    return hasFrostWalker && MovementHelper.isFrostedIceMeltTarget(state)
  }

  // -------------------------------------------------------------------------
  // mustBeSolidToWalkOn
  // -------------------------------------------------------------------------

  static mustBeSolidToWalkOn (context: CalculationContext, x: number, y: number, z: number, state: BlockState): boolean {
    const block = state.getBlock()
    if (MovementHelper.isClimbable(block)) {
      return false
    }
    if (!state.getFluidState().isEmpty()) {
      if (MovementHelper.isSlab(block)) {
        if (state.getValue('type') !== 'bottom') {
          return true
        }
      } else if (MovementHelper.isStair(block)) {
        if (state.getValue('half') === 'top') {
          return true
        }
        const shape = state.getValue('shape')
        if (shape === 'inner_left' || shape === 'inner_right') {
          return true
        }
      } else if (MovementHelper.isTrapDoor(block)) {
        if (state.getValue('open') !== true && state.getValue('half') === 'top') {
          return true
        }
      } else if (block.name === 'scaffolding') {
        return true
      } else if (block.name.endsWith('_leaves')) {
        return true
      }
      if (context.assumeWalkOnWater) {
        return false
      }
      const blockAbove = context.getBlock(x, y + 1, z)
      if (blockAbove.name === 'water' || blockAbove.name === 'lava') {
        return false
      }
    }
    return true
  }

  // -------------------------------------------------------------------------
  // canPlaceAgainst
  // -------------------------------------------------------------------------

  static canPlaceAgainst (context: CalculationContext, x: number, y: number, z: number, state?: BlockState): boolean
  static canPlaceAgainst (bsi: BlockStateInterface, x: number, y: number, z: number, state?: BlockState): boolean
  static canPlaceAgainst (bsi: BlockStateInterface, pos: BlockPos): boolean
  static canPlaceAgainst (ctx: IPlayerContext, pos: BlockPos): boolean
  static canPlaceAgainst (
    first: CalculationContext | BlockStateInterface | IPlayerContext,
    a: BlockPos | number, b?: number, c?: number, stateArg?: BlockState
  ): boolean {
    if (isContext(first)) {
      const x = a as number
      const state = stateArg ?? first.get(x, b!, c!)
      return first.bsi.worldBorder.canPlaceAt(x, c!) && first.precomputedData.canPlaceAgainst(first.bsi, state)
    }
    if (isBsi(first)) {
      if (typeof a !== 'number') {
        return MovementHelper.canPlaceAgainst(first, a.x, a.y, a.z)
      }
      const state = stateArg ?? first.get0(a, b!, c!)
      if (!first.worldBorder.canPlaceAt(a, c!)) {
        return false
      }
      return MovementHelper.canPlaceAgainstBlockState(state)
    }
    const ctx = first
    const pos = a as BlockPos
    return MovementHelper.canPlaceAgainst(bsiForCtx(ctx), pos)
  }

  static canPlaceAgainstBlockState (state: BlockState): boolean {
    return MovementHelper.isBlockNormalCube(state) || state.getBlock().name === 'glass' ||
      MovementHelper.isStainedGlass(state.getBlock())
  }

  // -------------------------------------------------------------------------
  // Mining duration
  // -------------------------------------------------------------------------

  static getMiningDurationTicks (
    context: CalculationContext, x: number, y: number, z: number,
    stateOrIncludeFalling: BlockState | boolean, includeFallingArg?: boolean
  ): number {
    let state: BlockState
    let includeFalling: boolean
    if (typeof stateOrIncludeFalling === 'boolean') {
      state = context.get(x, y, z)
      includeFalling = stateOrIncludeFalling
    } else {
      state = stateOrIncludeFalling
      includeFalling = includeFallingArg ?? false
    }
    const keys = includeFalling ? context.miningKeysFalling : context.miningKeys
    if (keys === null || context.miningOwner === null) {
      return MovementHelper.getMiningDurationTicks0(context, x, y, z, state, includeFalling)
    }
    const key = BigInt.asIntN(
      64,
      ((BigInt(x) & 0x3FFFFFFn) << 38n) |
      ((BigInt(z) & 0x3FFFFFFn) << 12n) |
      BigInt((y - context.minY) & 0xFFF)
    )
    const slot = Number((BigInt.asUintN(64, key * 0x9E3779B97F4A7C15n)) >> 48n)
    const vals = includeFalling ? context.miningValsFalling! : context.miningVals!
    if (keys[slot] === key) {
      return vals[slot]!
    }
    const result = MovementHelper.getMiningDurationTicks0(context, x, y, z, state, includeFalling)
    keys[slot] = key
    vals[slot] = result
    return result
  }

  static getMiningDurationTicks0 (
    context: CalculationContext, x: number, y: number, z: number, state: BlockState, includeFalling: boolean
  ): number {
    if (!MovementHelper.canWalkThrough(context, x, y, z, state)) {
      if (!state.getFluidState().isEmpty()) {
        return COST_INF
      }
      const mult = context.breakCostMultiplierAt(x, y, z, state)
      if (mult >= COST_INF) {
        return COST_INF
      }
      if (MovementHelper.avoidBreaking(context, x, y, z, state)) {
        return COST_INF
      }
      const strVsBlock = context.toolSet.getStrVsBlock(state)
      if (strVsBlock <= 0) {
        return COST_INF
      }
      let result = 1 / strVsBlock
      result += context.breakBlockAdditionalCost
      result *= mult
      if (includeFalling) {
        const above = context.get(x, y + 1, z)
        if (MovementHelper.isFallingBlock(above.getBlock())) {
          result += MovementHelper.getMiningDurationTicks(context, x, y + 1, z, above, true)
        }
      }
      return result
    }
    return 0
  }

  // -------------------------------------------------------------------------
  // Style / movement helpers
  // -------------------------------------------------------------------------

  static switchToBestToolFor (
    ctx: IPlayerContext, b: BlockState, ts?: ToolSet, preferSilkTouchArg?: boolean
  ): void {
    const settings = settingsForCtx(ctx)
    const toolSet = ts ?? new ToolSet(ctx.player(), settings)
    const preferSilkTouch = preferSilkTouchArg ?? settings.preferSilkTouch.value
    if (settings.autoTool.value && !settings.assumeExternalAutoTool.value) {
      ctx.player().getInventory().selected = toolSet.getBestSlot(b.getBlock(), preferSilkTouch)
    }
  }

  static moveTowards (ctx: IPlayerContext, state: MovementState, pos: BlockPos): void {
    state.setTarget(new MovementTarget(
      RotationUtils.calcRotationFromVec3d(
        ctx.playerHead(),
        VecUtils.getBlockPosCenter(pos),
        ctx.playerRotations()
      ).withPitch(ctx.playerRotations().getPitch()),
      false
    )).setInput(Input.MOVE_FORWARD, true)
  }

  static moveTowardsWithoutRotation (ctx: IPlayerContext, state: MovementState, idealYawOrDest: number | BlockPos): void {
    let idealYaw: number
    if (typeof idealYawOrDest === 'number') {
      idealYaw = idealYawOrDest
    } else {
      idealYaw = RotationUtils.calcRotationFromVec3d(
        ctx.playerHead(),
        VecUtils.getBlockPosCenter(idealYawOrDest),
        ctx.playerRotations()
      ).getYaw()
    }
    const settings = settingsForCtx(ctx)
    const yaw = ctx.playerRotations().getYaw()
    const options = MovementOption.getOptions(
      Math.sin(yaw * RotationUtils.DEG_TO_RAD_F),
      Math.cos(yaw * RotationUtils.DEG_TO_RAD_F),
      settings.allowSprint.value
    )
    const targetX = Math.sin(idealYaw * RotationUtils.DEG_TO_RAD_F)
    const targetZ = Math.cos(idealYaw * RotationUtils.DEG_TO_RAD_F)
    let best = options[0]!
    let bestDist = best.distanceToSq(targetX, targetZ)
    for (let i = 1; i < options.length; i++) {
      const option = options[i]!
      const dist = option.distanceToSq(targetX, targetZ)
      if (dist < bestDist) {
        best = option
        bestDist = dist
      }
    }
    best.setInputs(state)
  }

  static moveTowardsWithSlightRotation (ctx: IPlayerContext, state: MovementState, dest: BlockPos): void {
    const idealYaw = RotationUtils.calcRotationFromVec3d(
      ctx.playerHead(),
      VecUtils.getBlockPosCenter(dest),
      ctx.playerRotations()
    ).getYaw()
    const distance = Rotation.yawDistanceFromOffset(ctx.playerRotations().getYaw(), idealYaw) % 45
    const newYaw = distance > 0
      ? (distance > 22.5 ? distance - 45 : distance)
      : (distance < -22.5 ? distance + 45 : distance)
    state.setTarget(new MovementTarget(new Rotation(
      ctx.playerRotations().getYaw() - newYaw,
      ctx.playerRotations().getPitch()
    ), true))
    MovementHelper.moveTowardsWithoutRotation(ctx, state, idealYaw)
  }

  static openDoors (ctx: IPlayerContext, state: MovementState, from: BetterBlockPos, to: BetterBlockPos): boolean {
    const direction = DIRECTION_VALUES.find(d => from.relative(d).equals(to))
    if (direction === undefined) {
      throw new Error('NoSuchElementException: no direction from to')
    }
    for (const pos of [from, to, from.above(), to.above()]) {
      const side = pos.equals(to) || pos.equals(to.above()) ? direction : direction.getOpposite()
      const door = BlockStateInterface.get(ctx, pos)
      if (MovementHelper.isWoodenDoor(door) && !MovementHelper.isDoorPassable(door, side)) {
        state.setTarget(new MovementTarget(
          RotationUtils.calcRotationFromVec3d(
            ctx.playerHead(),
            VecUtils.calculateBlockCenter(ctx.world(), pos),
            ctx.playerRotations()
          ),
          true
        )).setInput(Input.CLICK_RIGHT, true)
        return false
      }
    }
    return true
  }

  static attemptToPlaceABlock (
    state: MovementState,
    baritone: IBaritone,
    placeAt: BlockPos,
    preferDown: boolean,
    wouldSneak: boolean
  ): PlaceResult {
    const ctx = baritone.getPlayerContext()
    const direct = RotationUtils.reachable(ctx, placeAt, wouldSneak)
    let found = false
    if (direct !== null) {
      state.setTarget(new MovementTarget(direct, true))
      found = true
    }
    for (let i = 0; i < 5; i++) {
      const against1 = placeAt.relative(HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[i]!)
      if (MovementHelper.canPlaceAgainst(ctx, against1)) {
        if (!selectThrowawayForLocation(baritone, false, placeAt.getX(), placeAt.getY(), placeAt.getZ())) {
          baritone.logDebug('bb pls get me some blocks. dirt, netherrack, cobble')
          state.setStatus(MovementStatus.UNREACHABLE)
          return PlaceResult.NO_OPTION
        }
        const faceX = (placeAt.getX() + against1.getX() + 1.0) * 0.5
        const faceY = (placeAt.getY() + against1.getY() + 0.5) * 0.5
        const faceZ = (placeAt.getZ() + against1.getZ() + 1.0) * 0.5
        const place = RotationUtils.calcRotationFromVec3d(
          wouldSneak ? RayTraceUtils.inferSneakingEyePosition(ctx.player()) : ctx.playerHead(),
          new Vec3(faceX, faceY, faceZ),
          ctx.playerRotations()
        )
        const actual = baritone.getLookBehavior().getAimProcessor().peekRotation(place)
        const res = RayTraceUtils.rayTraceTowards(
          ctx.world(), ctx.player(), actual, ctx.playerController().getBlockReachDistance(), wouldSneak
        )
        if (res.getType() === HitResultType.BLOCK) {
          const hit = res as BlockHitResult
          if (hit.getBlockPos().equals(against1) &&
            hit.getBlockPos().relative(hit.getDirection()).equals(placeAt)) {
            state.setTarget(new MovementTarget(place, true))
            found = true
            if (!preferDown) {
              break
            }
          }
        }
      }
    }
    const selectedBlock = ctx.getSelectedBlock()
    if (selectedBlock !== null) {
      const side = (ctx.objectMouseOver() as BlockHitResult).getDirection()
      if (selectedBlock.equals(placeAt) ||
        (MovementHelper.canPlaceAgainst(ctx, selectedBlock) && selectedBlock.relative(side).equals(placeAt))) {
        if (wouldSneak) {
          state.setInput(Input.SNEAK, true)
        }
        selectThrowawayForLocation(baritone, true, placeAt.getX(), placeAt.getY(), placeAt.getZ())
        return PlaceResult.READY_TO_PLACE
      }
    }
    if (found) {
      if (wouldSneak) {
        state.setInput(Input.SNEAK, true)
      }
      selectThrowawayForLocation(baritone, true, placeAt.getX(), placeAt.getY(), placeAt.getZ())
      return PlaceResult.ATTEMPTING
    }
    return PlaceResult.NO_OPTION
  }

  static steppingOnBlocks (ctx: IPlayerContext): BetterBlockPos[] {
    const blocks: BetterBlockPos[] = []
    const player = ctx.player()
    const bp = player.blockPosition()
    const playerBox = player.getBoundingBox()
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        const box = new AABB(
          bp.x + x, bp.y, bp.z + z,
          bp.x + x + 1, bp.y + 1, bp.z + z + 1
        )
        if (playerBox.intersects(box)) {
          blocks.push(new BetterBlockPos(player.getBlockX() + x, player.getBlockY() - 1, player.getBlockZ() + z))
        }
      }
    }
    return blocks
  }
}
