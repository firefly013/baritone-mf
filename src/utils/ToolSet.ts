// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/ToolSet.java
//
// Adaptations:
// - Per-bot settings are passed to the constructor: `new ToolSet(player, settings)`
//   (upstream read the static Baritone.settings()); if omitted, a fresh default Settings is used.
// - Mining speed is computed with prismarine-block's Block#digTime / #canHarvest rather than
//   Java ItemStack/BlockState virtual calls. `calculateSpeedVsBlock` returns 1 / (time in ticks)
//   the same way upstream returns the per-tick breaking delta: 50 / digTime(ms).
// - ItemLike has no vanilla durability getters; itemSaver reads optional
//   getDamageValue()/durabilityUsed/damage and getMaxDamage()/maxDurability/maxDamage fields,
//   falling back to minecraft-data's item maxDurability.
// - minecraft-data does not ship ItemTags, so material cost uses the 1.21.4 tool item name
//   prefixes (wooden_, stone_, iron_, golden_, diamond_, netherite_) in upstream priority order.
// - Helper methods that are private in Java are public here so tests and callers can inspect them.
// - The upstream toolset constructor parameter is narrowed structurally to the player members
//   ToolSet actually uses (getInventory, hasEffect, getEffect).

import { createBlockForStateId, normalizeBlockName, registry } from './BlockRegistry'
import type { PrismarineBlock } from './BlockRegistry'
import { BlockState, type BlockDef } from './BlockState'
import { Settings } from '../api/Settings'
import { MobEffects } from '../api/utils/MobEffects'
import type { ItemLike, PlayerLike } from '../api/utils/PlayerLike'

interface DiggableBlock extends PrismarineBlock {
  material?: string | null
  harvestTools?: Record<string, boolean>
  canHarvest (heldItemType: number | null): boolean
  digTime (
    heldItemType: number | null,
    creative: boolean,
    inWater: boolean,
    notOnGround: boolean,
    enchantments?: Array<{ name: string; lvl: number }>,
    effects?: Record<number, { amplifier: number }>
  ): number
}

interface ItemStackDurability {
  durabilityUsed?: number
  damage?: number
  maxDurability?: number
  maxDamage?: number
  getDamageValue?(): number
  getMaxDamage?(): number
}

interface RegistryItemInfo {
  maxDurability?: number
}

export type ToolSetPlayer = Pick<PlayerLike, 'getInventory' | 'hasEffect' | 'getEffect'>

export type ToolSetSettings = Pick<
Settings,
| 'considerPotionEffects'
| 'autoTool'
| 'useSwordToMine'
| 'itemSaver'
| 'itemSaverThreshold'
| 'blocksToAvoidBreaking'
| 'avoidBreakingMultiplier'
>

const diggableBlockCache = new Map<number, DiggableBlock>()
let registryItemsByName: Record<string, RegistryItemInfo> | null = null

function getDiggableBlock (state: BlockState): DiggableBlock {
  const cached = diggableBlockCache.get(state.stateId)
  if (cached !== undefined) {
    return cached
  }
  const block = createBlockForStateId(state.stateId) as unknown as DiggableBlock
  diggableBlockCache.set(state.stateId, block)
  return block
}

function maxDurabilityFromRegistry (itemName: string): number {
  if (registryItemsByName === null) {
    registryItemsByName = (registry as unknown as { itemsByName: Record<string, RegistryItemInfo> }).itemsByName
  }
  return registryItemsByName[normalizeBlockName(itemName)]?.maxDurability ?? 0
}

function normalizeEnchantmentName (name: string): string {
  const colon = name.lastIndexOf(':')
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase()
}

function isSword (item: ItemLike): boolean {
  return normalizeBlockName(item.name).endsWith('_sword')
}

const MATERIAL_COST_PREFIXES: readonly string[] = [
  'wooden_',
  'stone_',
  'iron_',
  'golden_',
  'diamond_',
  'netherite_'
]

/**
 * A cached list of the best tools on the hotbar for any block
 *
 * @author Avery, Brady, leijurv
 */
export class ToolSet {
  /**
   * A cache mapping a {@link BlockDef} to how long it will take to break
   * with this toolset, given the optimum tool is used.
   */
  private readonly breakStrengthCache = new Map<BlockDef, number>()

  /**
   * My buddy leijurv owned me so we have this to not create a new lambda instance.
   */
  private readonly backendCalculation: (b: BlockDef) => number

  private readonly player: ToolSetPlayer

  private readonly settings: ToolSetSettings

  constructor (player: ToolSetPlayer, settings: ToolSetSettings = new Settings()) {
    this.player = player
    this.settings = settings
    if (settings.considerPotionEffects.value) {
      const amplifier = this.potionAmplifier()
      this.backendCalculation = b => amplifier * this.getBestDestructionTime(b)
    } else {
      this.backendCalculation = b => this.getBestDestructionTime(b)
    }
  }

  /**
   * Using the best tool on the hotbar, how fast we can mine this block
   *
   * @param state the blockstate to be mined
   * @return the speed of how fast we'll mine it. 1/(time in ticks)
   */
  getStrVsBlock (state: BlockState): number {
    const block = state.getBlock()
    const cached = this.breakStrengthCache.get(block)
    if (cached !== undefined) {
      return cached
    }
    const value = this.backendCalculation(block)
    this.breakStrengthCache.set(block, value)
    return value
  }

  /**
   * Evaluate the material cost of a possible tool.
   * If all else is equal, we want to prefer the tool with the lowest material cost.
   * i.e. we want to prefer a wooden pickaxe over a stone pickaxe, if all else is equal.
   * @param itemStack a possibly empty ItemStack
   * @return values from 0 up
   */
  getMaterialCost (itemStack: ItemLike): number {
    const name = normalizeBlockName(itemStack.name)
    for (let i = 0; i < MATERIAL_COST_PREFIXES.length; i++) {
      if (name.startsWith(MATERIAL_COST_PREFIXES[i]!)) {
        return i
      }
    }
    return -1
  }

  hasSilkTouch (stack: ItemLike): boolean {
    for (const enchant of stack.enchantments ?? []) {
      // silk touch enchantment is still special cased as affecting block drops
      if (normalizeEnchantmentName(enchant.name) === 'silk_touch' && enchant.level > 0) {
        return true
      }
    }
    return false
  }

  /**
   * Calculate which tool on the hotbar is best for mining, depending on an override setting,
   * related to auto tool movement cost, it will either return current selected slot, or the best slot.
   *
   * @param b the blockstate to be mined
   * @return An int containing the index in the tools array that worked best
   */
  getBestSlot (b: BlockDef, preferSilkTouch: boolean, pathingCalculation: boolean = false): number {
    /*
    If we actually want know what efficiency our held item has instead of the best one
    possible, this lets us make pathing depend on the actual tool to be used (if auto tool is disabled)
    */
    if (!this.settings.autoTool.value && pathingCalculation) {
      return this.player.getInventory().selected
    }

    let best = 0
    let highestSpeed = Number.NEGATIVE_INFINITY
    let lowestCost = -2147483648
    let bestSilkTouch = false
    const blockState = BlockState.fromName(b.name)
    const inventory = this.player.getInventory()
    for (let i = 0; i < 9; i++) {
      const itemStack = inventory.getItem(i)
      if (!this.settings.useSwordToMine.value && isSword(itemStack)) {
        continue
      }
      if (this.settings.itemSaver.value && this.shouldSaveItem(itemStack)) {
        continue
      }
      const speed = ToolSet.calculateSpeedVsBlock(itemStack, blockState)
      const silkTouch = this.hasSilkTouch(itemStack)
      if (speed > highestSpeed) {
        highestSpeed = speed
        best = i
        lowestCost = this.getMaterialCost(itemStack)
        bestSilkTouch = silkTouch
      } else if (speed === highestSpeed) {
        const cost = this.getMaterialCost(itemStack)
        if ((cost < lowestCost && (silkTouch || !bestSilkTouch)) ||
            (preferSilkTouch && !bestSilkTouch && silkTouch)) {
          highestSpeed = speed
          best = i
          lowestCost = cost
          bestSilkTouch = silkTouch
        }
      }
    }
    return best
  }

  private getDamageValue (itemStack: ItemLike): number {
    const stack = itemStack as ItemLike & ItemStackDurability
    if (typeof stack.getDamageValue === 'function') {
      return stack.getDamageValue()
    }
    if (typeof stack.durabilityUsed === 'number') {
      return stack.durabilityUsed
    }
    if (typeof stack.damage === 'number') {
      return stack.damage
    }
    return 0
  }

  private getMaxDamage (itemStack: ItemLike): number {
    const stack = itemStack as ItemLike & ItemStackDurability
    if (typeof stack.getMaxDamage === 'function') {
      return stack.getMaxDamage()
    }
    if (typeof stack.maxDurability === 'number' && stack.maxDurability > 0) {
      return stack.maxDurability
    }
    if (typeof stack.maxDamage === 'number' && stack.maxDamage > 0) {
      return stack.maxDamage
    }
    return maxDurabilityFromRegistry(itemStack.name)
  }

  private shouldSaveItem (itemStack: ItemLike): boolean {
    const maxDamage = this.getMaxDamage(itemStack)
    return maxDamage > 1 &&
      (this.getDamageValue(itemStack) + this.settings.itemSaverThreshold.value) >= maxDamage
  }

  /**
   * Calculate how effectively a block can be destroyed
   *
   * @param b the blockstate to be mined
   * @return A double containing the destruction ticks with the best tool
   */
  getBestDestructionTime (b: BlockDef): number {
    const stack = this.player.getInventory().getItem(this.getBestSlot(b, false, true))
    return ToolSet.calculateSpeedVsBlock(stack, BlockState.fromName(b.name)) * this.avoidanceMultiplier(b)
  }

  avoidanceMultiplier (b: BlockDef): number {
    const matches = this.settings.blocksToAvoidBreaking.value.some(name => normalizeBlockName(name) === b.name)
    return matches ? this.settings.avoidBreakingMultiplier.value : 1
  }

  /**
   * Calculates how long would it take to mine the specified block given the best tool
   * in this toolset is used. A negative value is returned if the specified block is unbreakable.
   *
   * @param item  the item to mine it with
   * @param state the blockstate to be mined
   * @return how long it would take in ticks
   */
  static calculateSpeedVsBlock (item: ItemLike | null, state: BlockState): number {
    const hardness = state.getHardness()
    if (!Number.isFinite(hardness) || hardness < 0) {
      // can't easily determine the hardness so treat it as unbreakable
      return -1
    }

    const block = getDiggableBlock(state)
    const empty = item === null || item.isEmpty()
    const heldItemType = empty ? null : item.type
    const enchantments = empty
      ? []
      : (item.enchantments ?? []).map(enchant => ({
        name: normalizeEnchantmentName(enchant.name),
        lvl: enchant.level
      }))
    // Potion effects are applied by the ToolSet instance's potionAmplifier, matching upstream
    // where calculateSpeedVsBlock only handles item speed/efficiency/tool correctness.
    const digTime = block.digTime(heldItemType, false, false, false, enchantments, {})
    if (digTime === 0) {
      // hardness 0 (or instant break) => infinite speed, like Java speed / 0
      return Number.POSITIVE_INFINITY
    }
    if (!Number.isFinite(digTime)) {
      return -1
    }
    // digTime is milliseconds (ceil(ticks) * 50); upstream returns the per-tick delta 1/ticks.
    return 50 / digTime
  }

  /**
   * Calculates any modifier to breaking time based on status effects.
   *
   * @return a double to scale block breaking speed.
   */
  potionAmplifier (): number {
    let speed = 1
    if (this.player.hasEffect(MobEffects.DIG_SPEED)) {
      const effect = this.player.getEffect(MobEffects.DIG_SPEED)
      if (effect !== null) {
        speed *= 1 + (effect.getAmplifier() + 1) * 0.2
      }
    }
    if (this.player.hasEffect(MobEffects.DIG_SLOWDOWN)) {
      const effect = this.player.getEffect(MobEffects.DIG_SLOWDOWN)
      if (effect !== null) {
        switch (effect.getAmplifier()) {
          case 0:
            speed *= 0.3
            break
          case 1:
            speed *= 0.09
            break
          case 2:
            speed *= 0.0027 // you might think that 0.09*0.3 = 0.027 so that should be next, that would make too much sense. it's 0.0027.
            break
          default:
            speed *= 0.00081
            break
        }
      }
    }
    return speed
  }
}
