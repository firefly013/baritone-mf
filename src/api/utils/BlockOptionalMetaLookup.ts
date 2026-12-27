// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockOptionalMetaLookup.java
//
// TS adaptations:
// - Constructors mirror the Java overloads (varargs, list + considerSilkTouch, blocks, selectors).
// - BlockOptionalMeta in this port carries block/state sets but not item-stack drop hashes yet
//   (Phase 1 subset), so considerSilkTouch preserves the selected block states and has no stack
//   hash effect. has(ItemStack) arrives with InventoryBehavior.
// - has(bom, state) and matches(state) are convenience forms for this port; has(Block) and
//   has(BlockState) follow upstream.

import { BlockOptionalMeta } from './BlockOptionalMeta'
import { BlockState, type BlockDef } from '../../utils/BlockState'

type LookupInput = BlockOptionalMeta | BlockDef | string

function toBlockOptionalMeta (input: LookupInput): BlockOptionalMeta {
  if (input instanceof BlockOptionalMeta) {
    return input
  }
  if (typeof input === 'string') {
    return new BlockOptionalMeta(input)
  }
  return new BlockOptionalMeta(input)
}

export class BlockOptionalMetaLookup {
  private readonly boms: BlockOptionalMeta[]
  private readonly blockSet: Set<BlockDef>
  private readonly blockStateSet: Set<BlockState>

  constructor ()
  constructor (boms: readonly LookupInput[], considerSilkTouch?: boolean)
  constructor (...boms: BlockOptionalMeta[])
  constructor (...blocks: BlockDef[])
  constructor (...selectors: string[])
  constructor (...args: unknown[]) {
    let inputs: LookupInput[]
    if (args.length > 0 && Array.isArray(args[0])) {
      // List overload (optionally with considerSilkTouch); see header for silk-touch note.
      inputs = args[0] as LookupInput[]
    } else {
      inputs = args.filter((arg): arg is LookupInput =>
        typeof arg === 'string' ||
        arg instanceof BlockOptionalMeta ||
        (typeof arg === 'object' && arg !== null && 'id' in arg && 'name' in arg)
      )
    }
    this.boms = inputs.map(toBlockOptionalMeta)
    const blocks = new Set<BlockDef>()
    const blockStates = new Set<BlockState>()
    for (const bom of this.boms) {
      blocks.add(bom.getBlock())
      for (const state of bom.getAllBlockStates()) {
        blockStates.add(state)
      }
    }
    this.blockSet = blocks
    this.blockStateSet = blockStates
  }

  has (block: BlockDef): boolean
  has (state: BlockState): boolean
  has (bom: BlockOptionalMeta, state: BlockState): boolean
  has (first: BlockDef | BlockState | BlockOptionalMeta, state?: BlockState): boolean {
    if (first instanceof BlockOptionalMeta) {
      if (state === undefined) {
        return this.boms.includes(first)
      }
      return this.boms.includes(first) && first.matches(state)
    }
    if (first instanceof BlockState) {
      return this.blockStateSet.has(first)
    }
    return this.blockSet.has(first)
  }

  matches (state: BlockState): boolean {
    return this.blockStateSet.has(state)
  }

  blocks (): BlockOptionalMeta[] {
    return [...this.boms]
  }

  toString (): string {
    return `BlockOptionalMetaLookup{[${this.boms.map(bom => bom.toString()).join(', ')}]}`
  }
}
