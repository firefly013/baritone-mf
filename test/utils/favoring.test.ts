import { describe, expect, it } from 'vitest'
import { Favoring } from '../../src/utils/pathing/Favoring'
import { MutableMoveResult } from '../../src/utils/pathing/MutableMoveResult'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { IPath } from '../../src/api/pathing/calc/IPath'
import type { IMovement } from '../../src/api/pathing/movement/IMovement'
import { COST_INF } from '../../src/api/pathing/movement/ActionCosts'

class FakePath extends IPath {
  constructor (private readonly pos: BetterBlockPos[]) {
    super()
  }

  movements (): IMovement[] {
    return []
  }

  positions (): BetterBlockPos[] {
    return this.pos
  }

  getGoal (): never {
    throw new Error('unused')
  }

  getNumNodesConsidered (): number {
    return 0
  }
}

describe('Favoring', () => {
  it('gives every previous path position the backtrack coefficient', () => {
    const positions = [new BetterBlockPos(1, 2, 3), new BetterBlockPos(4, 5, 6)]
    const favoring = new Favoring(new FakePath(positions), { backtrackCostFavoringCoefficient: 0.5 })
    expect(favoring.isEmpty()).toBe(false)
    expect(favoring.calculate(BetterBlockPos.longHash(positions[0]!))).toBe(0.5)
    expect(favoring.calculate(BetterBlockPos.longHash(positions[1]!))).toBe(0.5)
    expect(favoring.calculate(BetterBlockPos.longHash(0, 0, 0))).toBe(1.0)
  })

  it('is empty when the coefficient is 1', () => {
    const previous = new FakePath([new BetterBlockPos(1, 2, 3)])
    const favoring = new Favoring(previous, { backtrackCostFavoringCoefficient: 1 })
    expect(favoring.isEmpty()).toBe(true)
    expect(favoring.calculate(BetterBlockPos.longHash(1, 2, 3))).toBe(1.0)
  })

  it('is empty when there is no previous path', () => {
    const favoring = new Favoring(null, { backtrackCostFavoringCoefficient: 0.25 })
    expect(favoring.isEmpty()).toBe(true)
    expect(favoring.calculate(BetterBlockPos.longHash(0, 0, 0))).toBe(1.0)
  })

  it('uses defaultReturnValue 1.0 for missing keys', () => {
    const favoring = new Favoring(new FakePath([new BetterBlockPos(7, 8, 9)]), { backtrackCostFavoringCoefficient: 2 })
    expect(favoring.calculate(BetterBlockPos.longHash(7, 8, 9))).toBe(2)
    expect(favoring.calculate(BetterBlockPos.longHash(9, 8, 7))).toBe(1.0)
  })
})

describe('MutableMoveResult', () => {
  it('starts reset with zeros and COST_INF', () => {
    const result = new MutableMoveResult()
    expect(result.x).toBe(0)
    expect(result.y).toBe(0)
    expect(result.z).toBe(0)
    expect(result.cost).toBe(COST_INF)
  })

  it('resets mutated fields back to the initial values', () => {
    const result = new MutableMoveResult()
    result.x = 10
    result.y = -20
    result.z = 30
    result.cost = 1.5
    result.reset()
    expect(result.x).toBe(0)
    expect(result.y).toBe(0)
    expect(result.z).toBe(0)
    expect(result.cost).toBe(COST_INF)
  })
})
