// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/Favoring.java
//
// Upstream has a second constructor `(IPlayerContext, IPath, CalculationContext)` which applies
// `Avoidance.create(ctx)` (mob/spawner avoidance). Avoidance depends on mob entity classes and
// the cached world (Phase 2); only the previous-path constructor is ported for Phase 1.

import type { IPath } from '../../api/pathing/calc/IPath'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'

/** Structural subset of CalculationContext used by Favoring. */
export interface FavoringContext {
  backtrackCostFavoringCoefficient: number
}

export class Favoring {
  private readonly favorings = new Map<bigint, number>()

  constructor (previous: IPath | null, context: FavoringContext) { // create one just from previous path, no mob avoidances
    const coeff = context.backtrackCostFavoringCoefficient
    if (coeff !== 1 && previous !== null) {
      for (const pos of previous.positions()) {
        this.favorings.set(BetterBlockPos.longHash(pos), coeff)
      }
    }
  }

  isEmpty (): boolean {
    return this.favorings.size === 0
  }

  calculate (hash: bigint): number {
    return this.favorings.get(hash) ?? 1.0
  }
}
