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
  /**
   * Optional adapter classification adapting `entity instanceof net.minecraft.world.entity.Mob`
   * (hostile and passive mobs; excludes players, items, projectiles, vehicles and immobile
   * entities). Mineflayer adapters map the minecraft-data entity category here.
   */
  isMob?(): boolean
  isSneaking?(): boolean
  getWidth?(): number
  getHeight?(): number
}
