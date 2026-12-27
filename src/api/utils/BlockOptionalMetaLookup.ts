// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockOptionalMetaLookup.java
// (Adapted to the existing BlockOptionalMeta API: block/state selectors are complete; item-stack
// drop hashes are read from an optional BOM stackHashes() method when present.)

import type { BlockDef, BlockState } from '../../utils/BlockState'
import { BlockOptionalMeta } from './BlockOptionalMeta'
import type { ItemLike } from './PlayerLike'

function isBlockOptionalMeta (value: unknown): value is BlockOptionalMeta {
  return value instanceof BlockOptionalMeta
}

function isBlockDef (value: unknown): value is BlockDef {
  return typeof value === 'object' && value !== null &&
    !(value instanceof BlockOptionalMeta) &&
    typeof (value as BlockDef).id === 'number' &&
    typeof (value as BlockDef).name === 'string' &&
    !('isEmpty' in value)
}

function isItemLike (value: unknown): value is ItemLike {
  return typeof value === 'object' && value !== null &&
    (typeof (value as ItemLike).isEmpty === 'function' || typeof (value as ItemLike).type === 'number')
}

interface StackHashCapable {
  stackHashes?: () => Iterable<number>
}

interface BaritoneHashCapable {
  getBaritoneHash?: () => number
}

export class BlockOptionalMetaLookup {
  private readonly blockSet: ReadonlySet<BlockDef>
  private readonly blockStateSet: ReadonlySet<BlockState>
  private readonly stackHashes: ReadonlySet<number>
  private readonly boms: readonly BlockOptionalMeta[]

  constructor (...boms: BlockOptionalMeta[])
  constructor (boms: readonly BlockOptionalMeta[], considerSilkTouch?: boolean | null)
  constructor (...blocks: BlockDef[])
  constructor (blocks: readonly BlockDef[])
  constructor (...blockNames: string[])
  constructor (blockNames: readonly string[])
  constructor (...args: unknown[]) {
    let boms: BlockOptionalMeta[] = []
    if (args.length === 0) {
      boms = []
    } else if (
      args.length === 2 &&
      Array.isArray(args[0]) &&
      (args[1] === undefined || args[1] === null || typeof args[1] === 'boolean')
    ) {
      // Upstream rebuilds each selector with silk-touch-aware drop hashes. The phase-1
      // BlockOptionalMeta subset has no copy constructor; stackHashes() (when supplied by
      // Phase 2A) carries the drop hashes instead.
      boms = (args[0] as unknown[]).map(value => {
        if (!isBlockOptionalMeta(value)) {
          throw new Error('Expected BlockOptionalMeta')
        }
        return value
      })
    } else {
      const values = args.length === 1 && Array.isArray(args[0])
        ? (args[0] as unknown[])
        : args
      if (values.every(isBlockOptionalMeta)) {
        boms = [...values]
      } else if (values.every(isBlockDef)) {
        boms = values.map(block => new BlockOptionalMeta(block))
      } else if (values.every(value => typeof value === 'string')) {
        boms = values.map(name => new BlockOptionalMeta(name))
      } else {
        throw new Error('Unsupported BlockOptionalMetaLookup constructor arguments')
      }
    }

    const blocks = new Set<BlockDef>()
    const blockStates = new Set<BlockState>()
    const stackHashes = new Set<number>()
    for (const bom of boms) {
      blocks.add(bom.getBlock())
      for (const state of bom.getAllBlockStates()) {
        blockStates.add(state)
      }
      const stackHashProvider = bom as unknown as StackHashCapable
      if (typeof stackHashProvider.stackHashes === 'function') {
        for (const hash of stackHashProvider.stackHashes.call(bom)) {
          stackHashes.add(hash)
        }
      }
    }
    this.boms = Object.freeze([...boms])
    this.blockSet = blocks
    this.blockStateSet = blockStates
    this.stackHashes = stackHashes
  }

  has (block: BlockDef): boolean
  has (state: BlockState): boolean
  has (stack: ItemLike): boolean
  has (value: BlockDef | BlockState | ItemLike): boolean {
    if (isItemLike(value)) {
      const hashProvider = value as unknown as BaritoneHashCapable
      if (typeof hashProvider.getBaritoneHash === 'function') {
        const hash = hashProvider.getBaritoneHash.call(value) - (value.getDamageValue?.() ?? 0)
        if (this.stackHashes.has(hash)) {
          return true
        }
      }
      return false
    }
    if (isBlockDef(value)) {
      return this.blockSet.has(value)
    }
    return this.blockStateSet.has(value)
  }

  blocks (): BlockOptionalMeta[] {
    return [...this.boms]
  }

  toString (): string {
    return `BlockOptionalMetaLookup{[${this.boms.map(bom => bom.toString()).join(', ')}]}`
  }
}
