// Minecraft 1.21.4 Direction stand-in: the parts the nether pathfinder uses.
export class Direction {
  static readonly DOWN = new Direction('DOWN', 0, -1, 0)
  static readonly UP = new Direction('UP', 0, 1, 0)
  static readonly NORTH = new Direction('NORTH', 0, 0, -1)
  static readonly SOUTH = new Direction('SOUTH', 0, 0, 1)
  static readonly WEST = new Direction('WEST', -1, 0, 0)
  static readonly EAST = new Direction('EAST', 1, 0, 0)

  private constructor (
    public readonly name: string,
    private readonly stepX: number,
    private readonly stepY: number,
    private readonly stepZ: number
  ) {}

  getStepX (): number {
    return this.stepX
  }

  getStepY (): number {
    return this.stepY
  }

  getStepZ (): number {
    return this.stepZ
  }

  getOpposite (): Direction {
    if (this === Direction.DOWN) return Direction.UP
    if (this === Direction.UP) return Direction.DOWN
    if (this === Direction.NORTH) return Direction.SOUTH
    if (this === Direction.SOUTH) return Direction.NORTH
    if (this === Direction.WEST) return Direction.EAST
    return Direction.WEST
  }
}
