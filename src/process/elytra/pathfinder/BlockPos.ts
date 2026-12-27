// Minecraft 1.21.4 BlockPos stand-in: the parts the nether pathfinder uses.
export class BlockPos {
  constructor (
    public readonly x: number,
    public readonly y: number,
    public readonly z: number
  ) {}

  getX (): number {
    return this.x
  }

  getY (): number {
    return this.y
  }

  getZ (): number {
    return this.z
  }

  equals (o: BlockPos | null | undefined): boolean {
    return o != null && this.x === o.x && this.y === o.y && this.z === o.z
  }

  toString (): string {
    return `${this.x}, ${this.y}, ${this.z}`
  }
}
