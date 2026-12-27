// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockOptionalMetaLookup.java
// (Phase 1 subset: block/state matching; item-stack hashes arrive with InventoryBehavior.)

import { BlockState, type BlockDef } from '../../utils/BlockState'
import { BlockOptionalMeta } from './BlockOptionalMeta'

export type BlockOptionalMetaLookupEntry = BlockOptionalMeta | BlockDef | string

export class BlockOptionalMetaLookup {
  private readonly blockSet = new Set<BlockDef>()
  private readonly blockStateSet = new Set<BlockState>()
  private readonly boms: BlockOptionalMeta[]

  constructor (first?: readonly BlockOptionalMetaLookupEntry[] | BlockOptionalMetaLookupEntry, ...rest: BlockOptionalMetaLookupEntry[]) {
    let entries: readonly BlockOptionalMetaLookupEntry[]
    if (Array.isArray(first)) {
      if (rest.length > 0) {
        throw new Error('IllegalArgumentException: Expected a single list of entries or variadic entries')
      }
      entries = first as readonly BlockOptionalMetaLookupEntry[]
    } else if (first === undefined) {
      entries = rest
    } else {
      entries = [first as BlockOptionalMetaLookupEntry, ...rest]
    }

    this.boms = entries.map(entry => {
      if (typeof entry === 'string') {
        return new BlockOptionalMeta(entry)
      }
      if (entry instanceof BlockOptionalMeta) {
        return entry
      }
      return new BlockOptionalMeta(entry)
    })
    for (const bom of this.boms) {
      this.blockSet.add(bom.getBlock())
      for (const state of bom.getAllBlockStates()) {
        this.blockStateSet.add(state)
      }
    }
  }

  has (block: BlockDef): boolean
  has (state: BlockState): boolean
  has (value: BlockDef | BlockState | null): boolean {
    if (value === null) return false
    if (value instanceof BlockState) {
      return this.blockStateSet.has(value)
    }
    return this.blockSet.has(value)
  }

  blocks (): BlockOptionalMeta[] {
    return [...this.boms]
  }

  toString (): string {
    return `BlockOptionalMetaLookup{[${this.boms.map(bom => bom.toString()).join(', ')}]}`
  }
}
