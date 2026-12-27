// Ported from Baritone (LGPL-3.0): src/main/java/baritone/behavior/InventoryBehavior.java
// and net.minecraft.world.entity.player.Inventory#isHotbarSlot / #findSlotMatchingItem.
//
// Phase 1 movement-module helper: InventoryBehavior lands in Task 17. These mirror the
// InventoryBehavior methods used during movement cost calculation and block placement
// (hasGenericThrowaway / selectThrowawayForLocation / throwaway) against PlayerLike's
// 36-slot inventory + offhand. Main-inventory hotbar swapping (allowInventory) needs
// InventoryBehavior#requestSwapWithHotBar; until Task 17/18 consolidates this helper only
// updates the selected slot (no windowClick packet).

import { Vec3 } from 'vec3'
import type { IBaritone } from '../../api/IBaritone'
import type { Settings } from '../../api/Settings'
import type { ItemLike, PlayerLike } from '../../api/utils/PlayerLike'
import { BlockPos } from '../../api/utils/BlockPos'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { Direction } from '../../api/utils/Direction'
import { BlockHitResult } from '../../api/utils/HitResult'
import { BlockPlaceContext, blockForBlockItem, getStateForPlacement } from '../../utils/BlockPlacement'
import type { BlockState } from '../../utils/BlockState'

function normalize (name: string): string {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

export function isHotbarSlot (slot: number): boolean {
  return slot >= 0 && slot < 9
}

export function findSlotMatchingItem (player: PlayerLike, itemName: string): number {
  const target = normalize(itemName)
  const items = player.getInventory().items
  for (let i = 0; i < items.length; i++) {
    const stack = items[i]!
    if (!stack.isEmpty() && normalize(stack.name) === target) {
      return i
    }
  }
  return -1
}

function isPickaxe (stack: ItemLike): boolean {
  return normalize(stack.name).endsWith('_pickaxe')
}

function throwaway (
  player: PlayerLike,
  select: boolean,
  desired: (stack: ItemLike) => boolean,
  allowInventory: boolean
): boolean {
  const inventory = player.getInventory()
  const inv = inventory.items
  for (let i = 0; i < 9; i++) {
    const item = inv[i]!
    if (desired(item)) {
      if (select) {
        inventory.selected = i
      }
      return true
    }
  }
  const offhand = inventory.offhand[0]
  if (offhand !== undefined && desired(offhand)) {
    // main hand takes precedence over off hand; select something in the main hand that
    // doesn't right click (empty or a pickaxe)
    for (let i = 0; i < 9; i++) {
      const item = inv[i]!
      if (item.isEmpty() || isPickaxe(item)) {
        if (select) {
          inventory.selected = i
        }
        return true
      }
    }
  }
  if (allowInventory) {
    for (let i = 9; i < 36; i++) {
      if (desired(inv[i]!)) {
        if (select) {
          // TODO(Task 17/18): delegate to InventoryBehavior#throwaway/requestSwapWithHotBar
          inventory.selected = 7
        }
        return true
      }
    }
  }
  return false
}

export function hasGenericThrowaway (player: PlayerLike, settings: Settings): boolean {
  for (const item of settings.acceptableThrowawayItems.value) {
    const target = normalize(item)
    if (throwaway(player, false, stack => !stack.isEmpty() && normalize(stack.name) === target, settings.allowInventory.value)) {
      return true
    }
  }
  return false
}

interface BuilderProcessLike {
  placeAt (x: number, y: number, z: number, current: BlockState): BlockState | null
}

export function selectThrowawayForLocation (
  baritone: IBaritone,
  select: boolean,
  x: number,
  y: number,
  z: number
): boolean {
  const settings = baritone.settings()
  const ctx = baritone.getPlayerContext()
  const player = ctx.player()
  const optional = baritone as unknown as { getBuilderProcess?(): BuilderProcessLike | null }
  const builder = typeof optional.getBuilderProcess === 'function' ? optional.getBuilderProcess() : null
  const existing = baritone.bsi?.get0(x, y, z) ??
    BlockStateInterface.get(ctx, new BlockPos(x, y, z))
  const maybe = builder?.placeAt(x, y, z, existing) ?? null
  const placementContext = (stack: ItemLike): BlockPlaceContext => {
    const pos = player.position()
    const hit = new BlockHitResult(new Vec3(pos.x, pos.y, pos.z), Direction.UP, ctx.playerFeet(), false)
    return new BlockPlaceContext(ctx.world(), player, 'main_hand', stack, hit)
  }
  if (maybe !== null) {
    if (throwaway(player, select, stack => {
      const block = blockForBlockItem(stack)
      if (block === null) return false
      const wouldBePlaced = getStateForPlacement(block, placementContext(stack))
      return wouldBePlaced !== null && wouldBePlaced.stateId === maybe.stateId
    }, settings.allowInventory.value)) {
      return true
    }
    if (throwaway(player, select, stack => {
      const block = blockForBlockItem(stack)
      return block !== null && block.id === maybe.getBlock().id
    }, settings.allowInventory.value)) {
      return true
    }
  }
  const allowInventory = settings.allowInventory.value
  for (const item of settings.acceptableThrowawayItems.value) {
    const target = normalize(item)
    if (throwaway(player, select, stack => !stack.isEmpty() && normalize(stack.name) === target, allowInventory)) {
      return true
    }
  }
  return false
}
