// Minimal TS replacement for the subset of Minecraft's Entity used by Baritone.

import type { Vec3 } from 'vec3'
import type { BlockPos } from './BlockPos'
import type { AABB } from './AABB'
import type { ItemLike } from './PlayerLike'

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
  /** Upstream ItemEntity#getItem(): the dropped stack for item entities, null otherwise. */
  getItem?(): ItemLike | null
}
