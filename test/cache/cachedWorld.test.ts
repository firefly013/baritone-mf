// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CachedWorld.java
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import { CachedWorld } from '../../src/cache/CachedWorld'
import { WorldProvider } from '../../src/cache/WorldProvider'
import { WorldData } from '../../src/cache/WorldData'
import { OVERWORLD, worldHeight } from '../../src/cache/DimensionInfo'

const AIR = BlockState.fromName('air')
const tmpDirs: string[] = []

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-world-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

function snapshotOf (chunkX: number, chunkZ: number): ChunkSnapshot {
  const height = worldHeight(OVERWORLD)
  return {
    chunkX,
    chunkZ,
    minY: OVERWORLD.minY,
    height,
    states: new Uint16Array(height * 256).fill(AIR.stateId)
  }
}

function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, block: BlockState): void {
  const relY = y - snapshot.minY
  snapshot.states[(relY * 256) + (z * 16) + x] = block.stateId
}

function findPos (positions: BlockPos[], x: number, y: number, z: number): boolean {
  return positions.some(pos => pos.x === x && pos.y === y && pos.z === z)
}

describe('CachedWorld', () => {
  it('packs queued chunks synchronously and finds tracked blocks', () => {
    const world = new CachedWorld(tempDir(), OVERWORLD)
    const chunk0 = snapshotOf(0, 0)
    setBlock(chunk0, 5, 64, 6, BlockState.fromName('chest'))
    setBlock(chunk0, 1, 64, 1, BlockState.fromName('stone'))
    const chunkNeg = snapshotOf(-1, -1)
    setBlock(chunkNeg, 2, 10, 3, BlockState.fromName('furnace'))

    world.queueForPacking(chunk0)
    world.queueForPacking(chunkNeg)

    expect(world.getCachedChunk(0, 0)).not.toBeNull()
    expect(world.isCached(5, 6)).toBe(true)
    expect(world.isCached(100, 100)).toBe(false)
    expect(world.getRegion(0, 0)).not.toBeNull()
    expect(world.getRegion(-1, -1)).not.toBeNull()

    const chests = world.getLocationsOf('chest', 64, 0, 0, 2)
    expect(chests).toEqual([new BlockPos(5, 64, 6)])
    const furnaces = world.getLocationsOf('furnace', 64, 0, 0, 4)
    expect(findPos(furnaces, -14, 10, -13)).toBe(true)
    expect(world.getLocationsOf('stone', 64, 0, 0, 2)).toEqual([])

    // Re-queueing the same chunk replaces the pending snapshot with the newest one.
    const updated = snapshotOf(0, 0)
    world.queueForPacking(updated)
    expect(world.getLocationsOf('chest', 64, 0, 0, 2)).toEqual([])
  })

  it('saves regions to disk and loads them back on demand', () => {
    const dir = tempDir()
    const world = new CachedWorld(dir, OVERWORLD)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    expect(readdirSync(dir)).toEqual(['r.0.0.bcr'])

    const reopened = new CachedWorld(dir, OVERWORLD)
    expect(reopened.getRegion(0, 0)).toBeNull()
    expect(reopened.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])
    expect(reopened.getRegion(0, 0)).not.toBeNull()
    expect(reopened.isCached(5, 6)).toBe(true)
    expect(reopened.getCachedChunk(0, 0)).not.toBeNull()
  })

  it('passes its Settings to ChunkPacker', () => {
    const settings = new Settings()
    settings.allowWalkOnMagmaBlocks.value = true
    const world = new CachedWorld(tempDir(), OVERWORLD, settings)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('magma_block'))
    setBlock(snapshot, 5, 65, 6, BlockState.fromName('stone'))
    world.queueForPacking(snapshot)
    expect(world.getRegion(0, 0)!.getBlock(5, 64, 6)!.getName()).toBe('stone')
  })

  it('does not write region files when chunkCaching is disabled', () => {
    const settings = new Settings()
    settings.chunkCaching.value = false
    const dir = tempDir()
    const world = new CachedWorld(dir, OVERWORLD, settings)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    expect(readdirSync(dir)).toEqual([])
    expect(world.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])
  })

  it('prunes regions more than 1024 blocks from the player position on save', () => {
    const settings = new Settings()
    const dir = tempDir()
    const world = new CachedWorld(dir, OVERWORLD, settings)
    world.setPositionProvider(() => new BlockPos(0, 64, 0))

    const near = snapshotOf(0, 0)
    setBlock(near, 0, 64, 0, BlockState.fromName('chest'))
    const far = snapshotOf(100, 0) // block x 1600+, region (3, 0)
    setBlock(far, 0, 64, 0, BlockState.fromName('chest'))
    world.queueForPacking(near)
    world.queueForPacking(far)
    expect(world.getRegion(3, 0)).not.toBeNull()

    world.save()
    expect(world.getRegion(0, 0)).not.toBeNull()
    expect(world.getRegion(3, 0)).toBeNull()
  })

  it('reloads all in-memory regions from disk', () => {
    const dir = tempDir()
    const world = new CachedWorld(dir, OVERWORLD)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    const onDisk = new CachedWorld(dir, OVERWORLD)
    onDisk.tryLoadFromDisk(0, 0)
    expect(onDisk.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])

    world.reloadAllFromDisk()
    expect(world.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])
  })
})

describe('WorldData and WorldProvider', () => {
  it('creates the upstream world directory layout and loads the world', () => {
    const dataDir = tempDir()
    const provider = new WorldProvider()
    expect(provider.getCurrentWorld()).toBeNull()
    const seen: unknown[] = []
    provider.ifWorldLoaded(world => { seen.push(world) })
    expect(seen).toEqual([])

    provider.initWorld({
      serverKey: 'localhost:25565',
      dimensionName: 'overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir
    })
    const world = provider.getCurrentWorld()
    expect(world).toBeInstanceOf(WorldData)
    const expectedDir = join(dataDir, 'localhost:25565', 'minecraft', 'overworld_384')
    expect(world!.directory).toBe(expectedDir)
    expect(existsSync(join(expectedDir, 'cache'))).toBe(true)
    expect(existsSync(join(expectedDir, 'waypoints'))).toBe(true)
    expect(world!.dimension).toEqual({ name: 'overworld', logicalHeight: 384, minY: -64 })
    provider.ifWorldLoaded(loaded => { seen.push(loaded) })
    expect(seen).toEqual([world])

    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world!.getCachedWorld().queueForPacking(snapshot)
    provider.closeWorld()
    expect(provider.getCurrentWorld()).toBeNull()
    expect(existsSync(join(expectedDir, 'cache', 'r.0.0.bcr'))).toBe(true)
    const callbacks = seen.length
    provider.ifWorldLoaded(() => { seen.push('unexpected') })
    expect(seen.length).toBe(callbacks)

    // Reopening the same directory reuses the cached WorldData instance.
    provider.initWorld({
      serverKey: 'localhost:25565',
      dimensionName: 'overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir
    })
    expect(provider.getCurrentWorld()).toBe(world)
    provider.closeWorld()
  })

  it('maps nether and end dimension aliases to upstream directory names', () => {
    const dataDir = tempDir()
    const provider = new WorldProvider()
    provider.initWorld({
      serverKey: 'play.example:25565',
      dimensionName: 'the_nether',
      dimensionHeight: 128,
      minY: 0,
      dataDir
    })
    expect(provider.getCurrentWorld()!.directory).toBe(
      join(dataDir, 'play.example:25565', 'minecraft', 'the_nether_128')
    )
    expect(provider.getCurrentWorld()!.dimension).toEqual({ name: 'nether', logicalHeight: 128, minY: 0 })
    provider.closeWorld()

    provider.initWorld({
      serverKey: 'play.example:25565',
      dimensionName: 'nether',
      dimensionHeight: 128,
      minY: 0,
      dataDir
    })
    expect(provider.getCurrentWorld()!.directory).toBe(
      join(dataDir, 'play.example:25565', 'minecraft', 'the_nether_128')
    )
    provider.closeWorld()

    provider.initWorld({
      serverKey: 'play.example:25565',
      dimensionName: 'minecraft:the_end',
      dimensionHeight: 256,
      minY: 0,
      dataDir
    })
    expect(provider.getCurrentWorld()!.directory).toBe(
      join(dataDir, 'play.example:25565', 'minecraft', 'the_end_256')
    )
    expect(provider.getCurrentWorld()!.dimension).toEqual({ name: 'end', logicalHeight: 256, minY: 0 })
    provider.closeWorld()
  })

  it('rejects unsupported dimension names', () => {
    const provider = new WorldProvider()
    expect(() => provider.initWorld({
      serverKey: 'host',
      dimensionName: 'minecraft:custom',
      dimensionHeight: 256,
      minY: 0,
      dataDir: tempDir()
    })).toThrow(/custom/)
  })
})
