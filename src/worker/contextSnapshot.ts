// Builds the main-thread CalculationContextSnapshot sent to the path worker.
// Captures only structured-clone-safe values: settings, the cost-relevant player state
// (inventory, equipment, food, potion effects, creative flag), world bounds and border.

import { MobEffects } from '../api/utils/MobEffects'
import { snapshotSettings } from './settingsSnapshot'
import type { IBaritone } from '../api/IBaritone'
import type { CalculationContext } from '../pathing/movement/CalculationContext'
import type { EquipmentSlot, ItemLike } from '../api/utils/PlayerLike'
import type { IWorldData } from '../api/cache/IWorldData'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type {
  CalculationContextSnapshot,
  ItemLikeSnapshot,
  WorkerPlayerSnapshot,
  WorldBorderSnapshot
} from './protocol'

const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = ['head', 'chest', 'legs', 'feet', 'mainhand', 'offhand']

// MobEffects values are the mineflayer effect names; capture each distinct one.
const EFFECT_NAMES: readonly string[] = [...new Set(Object.values(MobEffects))]

function toItemSnapshot (item: ItemLike): ItemLikeSnapshot {
  const snapshot: ItemLikeSnapshot = {
    type: item.type,
    name: item.name,
    count: item.count
  }
  if (item.enchantments !== undefined && item.enchantments.length > 0) {
    snapshot.enchantments = item.enchantments.map(e => ({ name: e.name, level: e.level }))
  }
  const damage = item.getDamageValue?.()
  if (damage !== undefined) {
    snapshot.damage = damage
  }
  const maxDamage = item.getMaxDamage?.()
  if (maxDamage !== undefined) {
    snapshot.maxDamage = maxDamage
  }
  return snapshot
}

export function buildCalculationContextSnapshot (
  baritone: IBaritone,
  worldBorder: WorldBorderSnapshot,
  customContext?: CalculationContext
): CalculationContextSnapshot {
  const settings = baritone.settings()
  const ctx = baritone.getPlayerContext()
  const player = ctx.player()
  const world = ctx.world()
  const worldData = ctx.worldData() as IWorldData & { dimension?: DimensionInfo }
  const dimension = worldData.dimension
  if (dimension === undefined) {
    throw new Error('buildCalculationContextSnapshot requires worldData.dimension (the active WorldData dimension)')
  }

  const inventory = player.getInventory()
  const equipment: Partial<Record<EquipmentSlot, ItemLikeSnapshot>> = {}
  const getItemBySlot = player.getItemBySlot
  if (typeof getItemBySlot === 'function') {
    for (const slot of EQUIPMENT_SLOTS) {
      const item = getItemBySlot.call(player, slot)
      if (item !== null && !item.isEmpty()) {
        equipment[slot] = toItemSnapshot(item)
      }
    }
  } else {
    // Adapters without getItemBySlot still expose the hands through the base PlayerLike API.
    const mainhand = player.getItemInHand()
    if (!mainhand.isEmpty()) {
      equipment.mainhand = toItemSnapshot(mainhand)
    }
    const offhand = inventory.offhand[0]
    if (offhand !== undefined && !offhand.isEmpty()) {
      equipment.offhand = toItemSnapshot(offhand)
    }
  }

  const effects: WorkerPlayerSnapshot['effects'] = []
  for (const name of EFFECT_NAMES) {
    if (!player.hasEffect(name)) {
      continue
    }
    const effect = player.getEffect(name)
    effects.push({ name, amplifier: effect?.getAmplifier() ?? 0 })
  }

  const playerSnapshot: WorkerPlayerSnapshot = {
    effects,
    attributes: {},
    inventory: {
      items: inventory.items.map(toItemSnapshot),
      selected: inventory.selected,
      offhand: inventory.offhand.map(toItemSnapshot)
    },
    creative: player.isCreative(),
    foodLevel: player.getFoodData().getFoodLevel(),
    equipment
  }

  const snapshot: CalculationContextSnapshot = {
    settings: snapshotSettings(settings),
    player: playerSnapshot,
    worldBorder,
    minY: world.getMinY(),
    maxY: world.getMaxY(),
    dimensionName: dimension.name
  }
  if (customContext !== undefined) {
    snapshot.allowFallIntoLava = customContext.allowFallIntoLava
    snapshot.minFallHeight = customContext.minFallHeight
    snapshot.maxFallHeightNoWater = customContext.maxFallHeightNoWater
    if ((customContext as unknown as { forbidBlockChanges?: boolean }).forbidBlockChanges === true) {
      snapshot.forbidBlockChanges = true
    }
  }
  return snapshot
}
