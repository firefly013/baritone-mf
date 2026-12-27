import { describe, expect, it } from 'vitest'
import { BlockOptionalMeta } from '../../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../../src/api/utils/BlockOptionalMetaLookup'
import { BlockState, Blocks } from '../../../src/utils/BlockState'

describe('BlockOptionalMetaLookup', () => {
  it('collects blocks and states from BlockOptionalMeta varargs', () => {
    const lookup = new BlockOptionalMetaLookup(
      new BlockOptionalMeta('stone'),
      new BlockOptionalMeta('oak_stairs[facing=east,half=top]')
    )
    expect(lookup.has(Blocks.STONE)).toBe(true)
    expect(lookup.has(Blocks.DIRT)).toBe(false)
    expect(lookup.has(BlockState.fromName('stone'))).toBe(true)
    expect(lookup.has(BlockState.fromName('oak_stairs', { facing: 'east', half: 'top' }))).toBe(true)
    expect(lookup.has(BlockState.fromName('oak_stairs', { facing: 'east', half: 'bottom' }))).toBe(false)
    expect(lookup.blocks().map(bom => bom.getBlock().name)).toEqual(['stone', 'oak_stairs'])
    expect(lookup.toString()).toBe(
      'BlockOptionalMetaLookup{[BlockOptionalMeta{block=Block{minecraft:stone},properties={}}, ' +
      'BlockOptionalMeta{block=Block{minecraft:oak_stairs},properties={facing:east,half:top}}]}'
    )
  })

  it('supports list + silk touch and block/string constructors', () => {
    const sourceWater = new BlockOptionalMeta('water[level=0]')
    const source = BlockState.fromName('water', { level: 0 })
    const flowing = BlockState.fromName('water', { level: 1 })

    for (const silkTouch of [false, true]) {
      const lookup = new BlockOptionalMetaLookup([sourceWater], silkTouch)
      expect(lookup.has(source)).toBe(true)
      expect(lookup.has(flowing)).toBe(false)
      expect(lookup.blocks()[0]!.matches(flowing)).toBe(false)
    }

    const byBlocks = new BlockOptionalMetaLookup(Blocks.STONE, Blocks.DIRT)
    expect(byBlocks.has(Blocks.STONE)).toBe(true)
    expect(byBlocks.has(Blocks.DIRT)).toBe(true)

    const byNames = new BlockOptionalMetaLookup('stone', 'dirt')
    expect(byNames.has(Blocks.DIRT)).toBe(true)

    const empty = new BlockOptionalMetaLookup()
    expect(empty.blocks()).toEqual([])
    expect(empty.has(Blocks.STONE)).toBe(false)
  })
})
