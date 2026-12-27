// Adapter implementing IPlayerController over mineflayer / minecraft-protocol packets.
// Mirrors the subset of vanilla 1.21.4 MultiPlayerGameMode used by Baritone:
// block destroying progress (start/continue/stop/abort), right-click item use, window clicks.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import registryLoader from 'prismarine-registry'
import blockLoader from 'prismarine-block'
import { BlockPos } from '../api/utils/BlockPos'
import { Direction } from '../api/utils/Direction'
import type { BlockHitResult } from '../api/utils/HitResult'
import type {
  ClickType,
  GameMode,
  InteractionHand,
  InteractionResult,
  IPlayerController
} from '../api/utils/IPlayerController'
import type { PlayerLike } from '../api/utils/PlayerLike'
import type { WorldLike } from '../api/utils/WorldLike'
import type { Settings } from '../api/Settings'
import type { BlockState } from '../utils/BlockState'

const registry = registryLoader('1.21.4') as unknown as {
  effectsByName: Record<string, { id: number }>
  materials: Record<string, Record<string, number>>
}
const Block = blockLoader(registry as never) as unknown as {
  fromStateId(stateId: number, biomeId: number): {
    material: string
    hardness: number
    canHarvest(heldItemType: number | null): boolean | undefined
  }
}

const ACTION_START_DESTROY_BLOCK = 0
const ACTION_ABORT_DESTROY_BLOCK = 1
const ACTION_STOP_DESTROY_BLOCK = 2

/** Vanilla Direction.get3DDataValue order: DOWN, UP, NORTH, SOUTH, WEST, EAST */
const DIRECTION_3D_ORDER: readonly Direction[] = [
  Direction.DOWN,
  Direction.UP,
  Direction.NORTH,
  Direction.SOUTH,
  Direction.WEST,
  Direction.EAST
]

function direction3DData (direction: Direction): number {
  const index = DIRECTION_3D_ORDER.indexOf(direction)
  return index === -1 ? 0 : index
}

const CLICK_TYPE_MODE: Record<ClickType, number> = {
  PICKUP: 0,
  QUICK_MOVE: 1,
  SWAP: 2,
  CLONE: 3,
  THROW: 4,
  QUICK_CRAFT: 5,
  PICKUP_ALL: 6
}

export interface ControllerHost {
  world(): WorldLike
  player(): PlayerLike
  settings(): Settings
}

export class MineflayerPlayerController implements IPlayerController {
  private readonly bot: Bot
  private readonly host: ControllerHost
  private isDestroying = false
  private destroyBlockPos: BlockPos | null = null
  private destroyProgress = 0
  private destroyTicks = 0
  private destroyDelay = 0
  private lastSentHeldSlot = -1
  private fallbackSequence = 0

  constructor (bot: Bot, host: ControllerHost) {
    this.bot = bot
    this.host = host
  }

  private nextSequence (): number {
    const fn = (this.bot as unknown as { _nextSequence?: () => number })._nextSequence
    if (typeof fn === 'function') {
      return fn.call(this.bot)
    }
    return (this.fallbackSequence = (this.fallbackSequence + 1) & 0x7fffffff)
  }

  private write (name: string, data: Record<string, unknown>): void {
    const client = (this.bot as unknown as { _client: { write(name: string, data: unknown): void } })._client
    client.write(name, data)
  }

  private sendBlockDig (status: number, pos: BlockPos, face: Direction | null): void {
    this.write('block_dig', {
      status,
      location: new Vec3(pos.x, pos.y, pos.z),
      face: face === null ? 0 : direction3DData(face),
      sequence: this.nextSequence()
    })
  }

  private sameDestroyTarget (pos: BlockPos): boolean {
    return this.isDestroying && this.destroyBlockPos !== null && this.destroyBlockPos.equals(pos)
  }

  syncHeldItem (): void {
    const selected = this.host.player().getInventory().selected
    if (selected !== this.lastSentHeldSlot) {
      this.lastSentHeldSlot = selected
      this.write('held_item_slot', { slotId: selected })
    }
  }

  hasBrokenBlock (): boolean {
    // Upstream IPlayerController#hasBrokenBlock maps to !gameMode.isHittingBlock
    return !this.isDestroying
  }

  setHittingBlock (hittingBlock: boolean): void {
    // Upstream accessor maps to MultiPlayerGameMode#isDestroying
    this.isDestroying = hittingBlock
  }

  private startDestroyBlock (pos: BlockPos, face: Direction): boolean {
    if (this.sameDestroyTarget(pos)) {
      return true
    }
    this.isDestroying = false
    const state = this.host.world().getBlockState(pos)
    if (state.isAir()) {
      return false
    }
    this.sendBlockDig(ACTION_START_DESTROY_BLOCK, pos, face)
    this.destroyProgress = 0
    this.destroyTicks = 0
    this.isDestroying = true
    this.destroyBlockPos = pos
    return true
  }

  private stopDestroyBlock (): void {
    if (this.isDestroying) {
      this.sendBlockDig(ACTION_ABORT_DESTROY_BLOCK, this.destroyBlockPos ?? BlockPos.ZERO, Direction.DOWN)
      this.isDestroying = false
      this.destroyProgress = 0
      this.destroyTicks = 0
      this.destroyDelay = 0
    }
  }

  /**
   * Vanilla BlockState#getDestroyProgress per tick: toolSpeed / hardness / (canHarvest ? 30 : 100),
   * with Efficiency, Haste/Conduit Power, Mining Fatigue, water and airborne penalties.
   */
  private destroyDelta (state: BlockState): number {
    const player = this.host.player()
    if (player.isCreative()) {
      return 1
    }
    const pBlock = Block.fromStateId(state.stateId, 0)
    const hardness = pBlock.hardness
    if (hardness === -1) {
      return 0
    }
    const item = player.getItemInHand()
    const heldItemType = item.isEmpty() ? null : item.type
    const materialTools = registry.materials[pBlock.material]
    let speed = 1
    if (heldItemType !== null && materialTools !== undefined && materialTools[heldItemType] !== undefined) {
      speed = materialTools[heldItemType]!
    }
    const enchantments = item.enchantments ?? []
    const getEnchant = (name: string): number => {
      for (const ench of enchantments) {
        if (ench.name.includes(name)) return ench.level
      }
      return 0
    }
    if (speed > 1) {
      const efficiency = getEnchant('efficiency')
      if (efficiency > 0) {
        speed += efficiency * efficiency + 1
      }
    }
    const effects = (this.bot.entity as unknown as { effects?: Record<number, { amplifier?: number }> }).effects ?? {}
    const getEffect = (name: string): number => {
      const descriptor = registry.effectsByName[name]
      if (descriptor === undefined) return 0
      const info = effects[descriptor.id]
      return info === undefined ? 0 : (info.amplifier ?? 0) + 1
    }
    const haste = Math.max(getEffect('Haste'), getEffect('ConduitPower'))
    if (haste > 0) {
      speed *= 1 + 0.2 * haste
    }
    const fatigue = getEffect('MiningFatigue')
    if (fatigue > 0) {
      speed *= Math.pow(0.3, Math.min(fatigue, 4))
    }
    if (player.isInWater() && getEnchant('aqua_affinity') === 0) {
      speed /= 5
    }
    if (!player.onGround()) {
      speed /= 5
    }
    const canHarvest = pBlock.canHarvest(heldItemType) === true
    const multiplier = canHarvest ? 30 : 100
    if (hardness === 0) {
      return 1
    }
    return speed / hardness / multiplier
  }

  onPlayerDamageBlock (pos: BlockPos, side: Direction): boolean {
    // continueDestroyBlock
    this.syncHeldItem()
    if (this.destroyDelay > 0) {
      --this.destroyDelay
      return true
    }
    if (this.sameDestroyTarget(pos)) {
      const state = this.host.world().getBlockState(pos)
      if (state.isAir()) {
        this.isDestroying = false
        return false
      }
      this.destroyProgress += this.destroyDelta(state)
      this.destroyTicks++
      if (this.destroyProgress >= 1) {
        this.isDestroying = false
        this.sendBlockDig(ACTION_STOP_DESTROY_BLOCK, pos, side)
        this.destroyProgress = 0
        this.destroyTicks = 0
        this.destroyDelay = 5
      }
      return true
    }
    return this.startDestroyBlock(pos, side)
  }

  resetBlockRemoving (): void {
    this.stopDestroyBlock()
  }

  clickBlock (loc: BlockPos, face: Direction): boolean {
    return this.startDestroyBlock(loc, face)
  }

  windowClick (windowId: number, slotId: number, mouseButton: number, clickType: ClickType, _player: PlayerLike): void {
    const mode = CLICK_TYPE_MODE[clickType]
    const clickWindow = (this.bot as unknown as { clickWindow?: (slot: number, button: number, mode: number) => Promise<unknown> }).clickWindow
    if (typeof clickWindow !== 'function') {
      throw new Error('mineflayer clickWindow is not available')
    }
    if (windowId !== 0 && windowId !== this.host.player().containerMenu.containerId) {
      throw new Error(`windowClick: unsupported windowId ${windowId}`)
    }
    // mineflayer's clickWindow does client-side window prediction and writes window_click
    Promise.resolve(clickWindow.call(this.bot, slotId, mouseButton, mode)).catch((err: unknown) => {
      console.error('baritone-mf: windowClick failed', err)
    })
  }

  getGameType (): GameMode {
    const mode = (this.bot as unknown as { game?: { gameMode?: string } }).game?.gameMode
    if (mode === 'creative' || mode === 'adventure' || mode === 'spectator') return mode
    return 'survival'
  }

  processRightClickBlock (player: PlayerLike, _world: WorldLike, hand: InteractionHand, result: BlockHitResult): InteractionResult {
    this.syncHeldItem()
    const blockPos = result.getBlockPos()
    const location = result.getLocation()
    this.write('block_place', {
      hand: hand === 'off_hand' ? 1 : 0,
      location: new Vec3(blockPos.x, blockPos.y, blockPos.z),
      direction: direction3DData(result.getDirection()),
      cursorX: location.x - blockPos.x,
      cursorY: location.y - blockPos.y,
      cursorZ: location.z - blockPos.z,
      insideBlock: result.isInside(),
      worldBorderHit: false,
      sequence: this.nextSequence()
    })
    return 'SUCCESS'
  }

  processRightClick (player: PlayerLike, _world: WorldLike, hand: InteractionHand): InteractionResult {
    this.write('use_item', {
      hand: hand === 'off_hand' ? 1 : 0,
      sequence: this.nextSequence(),
      rotation: { x: player.getYRot(), y: player.getXRot() }
    })
    return 'SUCCESS'
  }

  getBlockReachDistance (): number {
    if (this.getGameType() === 'creative') {
      return 5.0
    }
    return this.host.settings().blockReachDistance.value
  }
}
