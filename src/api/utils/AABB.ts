// Minimal TS replacement for Minecraft's net.minecraft.world.phys.AABB.

import { Vec3 } from 'vec3'

export class AABB {
  constructor (
    readonly minX: number,
    readonly minY: number,
    readonly minZ: number,
    readonly maxX: number,
    readonly maxY: number,
    readonly maxZ: number
  ) {}

  intersects (other: AABB): boolean {
    return this.minX < other.maxX && this.maxX > other.minX &&
      this.minY < other.maxY && this.maxY > other.minY &&
      this.minZ < other.maxZ && this.maxZ > other.minZ
  }

  contains (x: number, y: number, z: number): boolean {
    return x >= this.minX && x <= this.maxX && y >= this.minY && y <= this.maxY && z >= this.minZ && z <= this.maxZ
  }

  getCenter (): Vec3 {
    return new Vec3(
      (this.minX + this.maxX) / 2,
      (this.minY + this.maxY) / 2,
      (this.minZ + this.maxZ) / 2
    )
  }
}
