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
  isSneaking?(): boolean
  getWidth?(): number
  getHeight?(): number
  /** Vanilla Entity#getId. */
  getId?(): number
  /** Vanilla Entity#tickCount when the adapter tracks it. */
  getTickCount?(): number | null
  /**
   * For firework rocket entities: the entity id this rocket is attached to (vanilla
   * FireworkRocketEntity#getBoostedEntity), or null when not attached.
   */
  getAttachedToTargetId?(): number | null
}
