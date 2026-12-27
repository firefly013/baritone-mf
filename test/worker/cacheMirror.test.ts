import { describe, expect, it } from 'vitest'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { chunkToCacheMessage } from '../../src/worker/cacheSerialize'
import { MirrorCachedWorld, mirrorWorldData } from '../../src/worker/mirrorCachedWorld'
import { BlockStateInterface } from '../../src/utils/BlockStateInterface'
import { BlockState } from '../../src/utils/BlockState'
import type { DimensionInfo } from '../../src/cache/DimensionInfo'
import type { ChunkSnapshot, LoadedChunkSource } from '../../src/utils/WorldView'

const dim: DimensionInfo = { name: 'overworld', logicalHeight: 384, minY: -64 }

function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, name: string): void {
  const index = ((y - snapshot.minY) * 256) + (z * 16) + x
  snapshot.states[index] = BlockState.fromName(name).stateId
}

describe('worker cache mirror', () => {
  it('rehydrates cached chunks from CacheChunkMessage and serves them through BlockStateInterface', () => {
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: -64,
      height: 384,
      states: new Uint16Array(256 * 384)
    }
    setBlock(snapshot, 5, 64, 5, 'stone')
    setBlock(snapshot, 6, 64, 6, 'water')
    setBlock(snapshot, 1, 64, 1, 'chest')

    const packed = ChunkPacker.packChunk(snapshot, dim)
    const message = chunkToCacheMessage(packed)
    expect(message.x).toBe(0)
    expect(message.z).toBe(0)
    expect(message.overviewStateIds.length).toBe(256)

    const mirror = new MirrorCachedWorld(dim)
    mirror.putChunk(message)

    const emptyLoaded: LoadedChunkSource = {
      minY: -64,
      height: 384,
      getState: () => null,
      hasChunk: () => false
    }
    const bsi = new BlockStateInterface(emptyLoaded, mirrorWorldData(mirror))
    expect(bsi.get0(5, 64, 5).getBlock().name).toBe('stone')
    expect(bsi.get0(6, 64, 6).getBlock().name).toBe('water')
    expect(bsi.get0(1, 64, 1).getBlock().name).toBe('chest')
    expect(bsi.worldContainsLoadedChunk(5, 5)).toBe(false)
    expect(bsi.isLoaded(5, 5)).toBe(true)
    expect(bsi.isLoaded(500, 500)).toBe(false)
  })
})
