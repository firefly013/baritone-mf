// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/Avoidance.java
//
// Adaptations:
// - Settings come from ctx.settings?.() (upstream reads the static Baritone.settings()); an explicit
//   settings argument lets callers supply them instead.
// - `entity instanceof Mob` has no JS equivalent. isMobLike(entity) uses the adapter-provided
//   EntityLike.isMob() when present (MineflayerEntity maps minecraft-data's entity category:
//   Hostile/Passive mobs), otherwise falls back to the 1.21.4 entity registry category by entity
//   name. The name fallback cannot distinguish a player whose username collides with a mob name;
//   adapters should provide isMob() (the mineflayer adapter does).
// - Spiders (`ctx.player().getLightLevelDependentMagicValue() < 0.5`), ZombifiedPiglins
//   (`getLastHurtByMob() != null`) and EnderMen (`isCreepy()`) read state that EntityLike/PlayerLike
//   do not expose. Rather than dropping those mobs (which would fail to avoid a hostile spider in
//   the dark or an angry piglin/creepy enderman), all three stay avoided as if the upstream
//   exclusion condition were false. Over-avoiding a neutral mob only perturbs path costs.
// - `Long2DoubleOpenHashMap#defaultReturnValue(1.0D)` is represented by Map<bigint, number> with
//   explicit `?? 1.0` reads in applySpherical; Favoring.calculate does the same for misses.
// - Mob spawner lookups are unchanged: cachedWorld.getLocationsOf('mob_spawner', 1, feet.x, feet.z, 2).

import registryLoader from 'prismarine-registry'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { BlockPos } from '../../api/utils/BlockPos'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { EntityLike } from '../../api/utils/EntityLike'
import type { Settings } from '../../api/Settings'

// minecraft-data entity categories whose Java classes extend Mob (cf. Entity/Mob hierarchies in
// 1.21.4: hostile, animal, ambient, passive and water creatures are all Mob; players, items,
// projectiles, vehicles, display/immobile entities are not).
const MOB_CATEGORIES = new Set(['Hostile mobs', 'Passive mobs'])

interface EntityRegistryEntry {
  name: string
  category?: string
}

interface EntityRegistry {
  entitiesByName: Record<string, EntityRegistryEntry>
}

let mobEntityNames: ReadonlySet<string> | null = null

function getMobEntityNames (): ReadonlySet<string> {
  if (mobEntityNames === null) {
    const registry = registryLoader('1.21.4') as unknown as EntityRegistry
    mobEntityNames = new Set(
      Object.values(registry.entitiesByName)
        .filter(entry => entry.category !== undefined && MOB_CATEGORIES.has(entry.category))
        .map(entry => entry.name)
    )
  }
  return mobEntityNames
}

function normalizeEntityName (name: string): string {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
}

/**
 * Adapts `entity instanceof Mob`: Minecraft's Mob hierarchy covers hostile and passive mobs;
 * players, items, projectiles, vehicles and immobile entities are not Mob.
 */
export function isMobLike (entity: EntityLike): boolean {
  if (typeof entity.isMob === 'function') {
    return entity.isMob()
  }
  return getMobEntityNames().has(normalizeEntityName(entity.getName()))
}

export class Avoidance {
  private readonly centerX: number
  private readonly centerY: number
  private readonly centerZ: number
  private readonly coefficientValue: number
  private readonly radius: number
  private readonly radiusSq: number

  constructor(center: BlockPos, coefficient: number, radius: number)
  constructor(centerX: number, centerY: number, centerZ: number, coefficient: number, radius: number)
  constructor(
    centerXOrCenter: number | BlockPos,
    centerYOrCoefficient: number,
    centerZOrRadius: number,
    coefficient?: number,
    radius?: number
  ) {
    if (typeof centerXOrCenter === 'number') {
      this.centerX = centerXOrCenter
      this.centerY = centerYOrCoefficient
      this.centerZ = centerZOrRadius
      this.coefficientValue = coefficient!
      this.radius = radius!
    } else {
      this.centerX = centerXOrCenter.getX()
      this.centerY = centerXOrCenter.getY()
      this.centerZ = centerXOrCenter.getZ()
      this.coefficientValue = centerYOrCoefficient
      this.radius = centerZOrRadius
    }
    this.radiusSq = this.radius * this.radius
  }

  coefficient (x: number, y: number, z: number): number {
    const xDiff = x - this.centerX
    const yDiff = y - this.centerY
    const zDiff = z - this.centerZ
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff <= this.radiusSq ? this.coefficientValue : 1.0
  }

  static create (ctx: IPlayerContext, settingsOverride?: Settings): Avoidance[] {
    const settings = settingsOverride ?? ctx.settings?.()
    if (settings === undefined) {
      throw new Error('Avoidance.create requires settings: implement IPlayerContext.settings() or pass settings explicitly')
    }
    if (!settings.avoidance.value) {
      return []
    }
    const res: Avoidance[] = []
    const mobSpawnerCoeff = settings.mobSpawnerAvoidanceCoefficient.value
    const mobCoeff = settings.mobAvoidanceCoefficient.value
    if (mobSpawnerCoeff !== 1.0) {
      const feet = ctx.playerFeet()
      ctx.worldData().getCachedWorld()
        .getLocationsOf('mob_spawner', 1, feet.x, feet.z, 2)
        .forEach(mobspawner => res.push(new Avoidance(mobspawner, mobSpawnerCoeff, settings.mobSpawnerAvoidanceRadius.value)))
    }
    if (mobCoeff !== 1.0) {
      for (const entity of ctx.entitiesStream()) {
        if (!isMobLike(entity)) {
          continue
        }
        // Upstream additionally excludes spiders when the player's light level >= 0.5, zombified
        // piglins unless lastHurtByMob != null, and endermen unless isCreepy(). That state is not
        // exposed by EntityLike/PlayerLike, so these mobs stay avoided (see header).
        res.push(new Avoidance(entity.blockPosition(), mobCoeff, settings.mobAvoidanceRadius.value))
      }
    }
    return res
  }

  applySpherical (map: Map<bigint, number>): void {
    for (let x = -this.radius; x <= this.radius; x++) {
      for (let y = -this.radius; y <= this.radius; y++) {
        for (let z = -this.radius; z <= this.radius; z++) {
          if (x * x + y * y + z * z <= this.radiusSq) {
            const hash = BetterBlockPos.longHash(this.centerX + x, this.centerY + y, this.centerZ + z)
            map.set(hash, (map.get(hash) ?? 1.0) * this.coefficientValue)
          }
        }
      }
    }
  }
}
