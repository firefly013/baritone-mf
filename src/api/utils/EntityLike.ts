// Minimal TS replacement for the subset of Minecraft's Entity used by Baritone.

import type { Vec3 } from 'vec3'
import type { BlockPos } from './BlockPos'
import type { AABB } from './AABB'

export interface EntityLike {
  readonly position: Vec3
  getX(): number
  getY(): number
  getZ(): number
  blockPosition(): BlockPos
  getEyePosition(partialTicks?: number): Vec3
  getEyeHeight(pose?: string): number
  getBoundingBox(): AABB
  getName(): string
  /** Registry id of this entity's type (vanilla EntityType key), e.g. "minecraft:zombie". */
  getType?(): string
  /** Mirrors `entity instanceof LivingEntity` (players and mobs). */
  isLiving?(): boolean
  isSneaking?(): boolean
  getWidth?(): number
  getHeight?(): number
}
