// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/ChunkGeneratorTest.java
import { describe, expect, it } from 'vitest'
import { ChunkGeneratorHell } from '../../../../src/process/elytra/pathfinder/ChunkGeneratorHell'
import * as Oracle from './oracle'

describe('ChunkGeneratorHell', () => {
  it('everyChunkMatchesTheNativeGeneratorBitForBit', () => {
    const expected = Oracle.chunkHashes()
    expect(expected.length).toBe(25 * 25)
    const generator = ChunkGeneratorHell.fromSeed(Oracle.SEED)
    let wrong = 0
    for (const line of expected) {
      const x = Number.parseInt(line[0]!, 10)
      const z = Number.parseInt(line[1]!, 10)
      const hash = BigInt('0x' + line[2]!)
      if (Oracle.fnv1a(generator.generateChunk(x, z).toBytes()) !== hash) wrong++
    }
    expect(wrong, 'chunks that differ from the native generator').toBe(0)
  })

  it('generationIsDeterministic', () => {
    const a = ChunkGeneratorHell.fromSeed(Oracle.SEED)
    const b = ChunkGeneratorHell.fromSeed(Oracle.SEED)
    expect(Oracle.fnv1a(a.generateChunk(100, -7).toBytes())).toBe(Oracle.fnv1a(b.generateChunk(100, -7).toBytes()))
  })
})
