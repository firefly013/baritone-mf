// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/MineProcess.java
// (searchWorld, prune, plausibleToBreak, isNextToAir).
//
// Provisional home: GetToBlockProcess calls MineProcess.searchWorld() upstream. MineProcess
// itself lands in Phase 2 with the remaining processes; this module keeps the shared search
// logic available to GetToBlockProcess without creating a partial MineProcess.ts.

import { CachedChunk } from '../cache/CachedChunk'
import { FasterWorldScanner } from '../cache/FasterWorldScanner'
import { Blocks } from '../utils/Blocks'
import { MovementHelper } from '../pathing/movement/MovementHelper'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import type { BlockPos } from '../api/utils/BlockPos'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import type { BlockDef } from '../utils/BlockState'
import type { CalculationContext } from '../pathing/movement/CalculationContext'

export function searchWorld (
  ctx: CalculationContext,
  filter: BlockOptionalMetaLookup,
  max: number,
  alreadyKnown: readonly BlockPos[],
  blacklist: readonly BlockPos[],
  dropped: BlockPos[]
): BlockPos[] {
  let locs: BlockPos[] = []
  const untracked: BlockDef[] = []
  const settings = ctx.settings
  for (const bom of filter.blocks()) {
    const block = bom.getBlock()
    if (CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(block)) {
      const pf = ctx.getBaritone().getPlayerContext().playerFeet()

      // maxRegionDistanceSq 2 means adjacent directly or adjacent diagonally; nothing further than that
      locs.push(...ctx.worldData.getCachedWorld().getLocationsOf(
        block.name,
        settings.maxCachedWorldScanCount.value,
        pf.x,
        pf.z,
        2
      ))
    } else {
      untracked.push(block)
    }
  }

  locs = prune(ctx, locs, filter, max, blacklist, dropped)

  if (untracked.length > 0 || (settings.extendCacheOnThreshold.value && locs.length < max)) {
    locs.push(...FasterWorldScanner.INSTANCE.scanChunkRadius(
      ctx.getBaritone().getPlayerContext(),
      filter,
      max,
      10,
      32
    )) // maxSearchRadius is NOT sq
  }

  locs.push(...alreadyKnown)

  return prune(ctx, locs, filter, max, blacklist, dropped)
}

export function prune (
  ctx: CalculationContext,
  locs2: readonly BlockPos[],
  filter: BlockOptionalMetaLookup,
  max: number,
  blacklist: readonly BlockPos[],
  dropped: BlockPos[]
): BlockPos[] {
  for (let i = dropped.length - 1; i >= 0; i--) {
    const drop = dropped[i]!
    for (const pos of locs2) {
      if (pos.distSqr(drop) <= 9 && filter.has(ctx.get(pos.x, pos.y, pos.z)) && plausibleToBreak(ctx, pos)) {
        // TODO maybe drop also has to be supported? no lava below?
        dropped.splice(i, 1)
        break
      }
    }
  }

  const settings = ctx.settings
  const seen = new Set<bigint>()
  let locs: BlockPos[] = []
  for (const pos of locs2) {
    const key = pos.asLong()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)

    // remove any that are within loaded chunks that aren't actually what we want
    if (ctx.bsi.worldContainsLoadedChunk(pos.x, pos.z) &&
      !filter.has(ctx.get(pos.x, pos.y, pos.z)) &&
      !dropped.some(drop => drop.equals(pos))) {
      continue
    }

    // remove any that are implausible to mine (encased in bedrock, or touching lava)
    if (!plausibleToBreak(ctx, pos)) {
      continue
    }

    if (settings.allowOnlyExposedOres.value && !isNextToAir(ctx, pos)) {
      continue
    }

    if (pos.y < settings.minYLevelWhileMining.value + ctx.minY) {
      continue
    }

    if (pos.y > settings.maxYLevelWhileMining.value) {
      continue
    }

    if (blacklist.some(b => b.equals(pos))) {
      continue
    }

    locs.push(pos)
  }

  const playerPos = ctx.getBaritone().getPlayerContext().player().blockPosition()
  locs = [...locs].sort((a, b) => playerPos.distSqr(a) - playerPos.distSqr(b))

  if (locs.length > max) {
    return locs.slice(0, max)
  }
  return locs
}

export function isNextToAir (ctx: CalculationContext, pos: BlockPos): boolean {
  const radius = ctx.settings.allowOnlyExposedOresDistance.value
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= radius &&
          MovementHelper.isTransparent(ctx.getBlock(pos.x + dx, pos.y + dy, pos.z + dz))) {
          return true
        }
      }
    }
  }
  return false
}

export function plausibleToBreak (ctx: CalculationContext, pos: BlockPos): boolean {
  const state = ctx.bsi.get0(pos.x, pos.y, pos.z)
  if (MovementHelper.getMiningDurationTicks(ctx, pos.x, pos.y, pos.z, state, true) >= COST_INF) {
    return false
  }
  if (MovementHelper.avoidBreaking(ctx.bsi, pos.x, pos.y, pos.z, state, ctx.settings)) {
    return false
  }

  // bedrock above and below makes it implausible, otherwise we're good
  return !(ctx.bsi.get0(pos.x, pos.y + 1, pos.z).getBlock() === Blocks.BEDROCK &&
    ctx.bsi.get0(pos.x, pos.y - 1, pos.z).getBlock() === Blocks.BEDROCK)
}
