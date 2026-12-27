// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/SubstituteSchematic.java

import { BlockState, Blocks, type BlockDef } from '../../utils/BlockState'
import { AbstractSchematic } from './AbstractSchematic'
import type { ISchematic } from './ISchematic'

function sameBlock (a: BlockDef, b: BlockDef): boolean {
  return a.id === b.id && a.name === b.name
}

export class SubstituteSchematic extends AbstractSchematic {
  private readonly schematic: ISchematic
  private readonly substitutions: ReadonlyMap<BlockDef, readonly BlockDef[]>
  private readonly blockStateCache = new Map<BlockState, Map<BlockDef, BlockState>>()

  constructor (
    schematic: ISchematic,
    substitutions: ReadonlyMap<BlockDef, readonly BlockDef[]>
  ) {
    super(schematic.widthX(), schematic.heightY(), schematic.lengthZ())
    this.schematic = schematic
    this.substitutions = substitutions
  }

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    return this.schematic.inSchematic(x, y, z, currentState)
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    const desired = this.schematic.desiredState(x, y, z, current, approxPlaceable)
    const desiredBlock = desired.getBlock()
    const substitutes = this.lookupSubstitutes(desiredBlock)
    if (substitutes === null) {
      return desired
    }
    const currentBlock = current === null ? null : current.getBlock()
    if (
      currentBlock !== null &&
      current !== null &&
      !current.isAir() &&
      substitutes.some(substitute => sameBlock(substitute, currentBlock))
    ) {
      // don't preserve air, it's almost always there and almost never wanted
      return this.withBlock(desired, currentBlock)
    }
    for (const substitute of substitutes) {
      if (BlockState.fromName(substitute.name).isAir()) {
        return current !== null && current.isAir() ? current : BlockState.fromName(Blocks.AIR.name)
      }
      for (const placeable of approxPlaceable) {
        if (sameBlock(substitute, placeable.getBlock())) {
          return this.withBlock(desired, placeable.getBlock())
        }
      }
    }
    const first = substitutes[0]
    if (first === undefined) {
      throw new Error('IndexOutOfBoundsException: substitutions list is empty')
    }
    return BlockState.fromName(first.name)
  }

  private lookupSubstitutes (block: BlockDef): readonly BlockDef[] | null {
    for (const [key, value] of this.substitutions) {
      if (sameBlock(key, block)) {
        return value
      }
    }
    return null
  }

  private withBlock (state: BlockState, block: BlockDef): BlockState {
    const cached = this.blockStateCache.get(state)?.get(block)
    if (cached !== undefined) {
      return cached
    }
    const copied: Record<string, string | number | boolean> = {}
    for (const [property, value] of Object.entries(state.getProperties())) {
      try {
        BlockState.fromName(block.name, { ...copied, [property]: value })
        copied[property] = value
      } catch {
        // Upstream catches IllegalArgumentException: the property does not exist
        // (or does not accept this value) on the target block.
      }
    }
    const newState = BlockState.fromName(block.name, copied)
    let byBlock = this.blockStateCache.get(state)
    if (byBlock === undefined) {
      byBlock = new Map()
      this.blockStateCache.set(state, byBlock)
    }
    byBlock.set(block, newState)
    return newState
  }
}
