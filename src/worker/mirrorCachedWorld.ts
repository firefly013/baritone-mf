// Read-only cached-world mirror owned by the path worker. Rehydrates CachedChunks
// serialized by the main thread so BlockStateInterface can fall back to cached
// blocks for unloaded chunks.

import { BitSet, CachedChunk } from '../cache/CachedChunk'
import type { DimensionInfo } from '../cache/DimensionInfo'
import { BlockPos } from '../api/utils/BlockPos'
import { BlockState } from '../utils/BlockState'
import type { ICachedRegion } from '../api/cache/ICachedRegion'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { IWorldData } from '../api/cache/IWorldData'
import type { IWaypointCollection } from '../api/cache/IWaypointCollection'
import type { CacheChunkMessage } from './protocol'

export class MirrorCachedRegion implements ICachedRegion {
  private readonly chunks = new Map<string, CachedChunk>()
  private readonly x: number
  private readonly z: number
  private readonly dimension: DimensionInfo

  constructor (x: number, z: number, dimension: DimensionInfo) {
    this.x = x
    this.z = z
    this.dimension = dimension
  }

  putChunk (message: CacheChunkMessage): void {
    const overview = Array.from(message.overviewStateIds, stateId => BlockState.fromStateId(stateId))
    const specialBlockLocations = new Map<string, BlockPos[]>()
    for (const [name, coords] of message.special) {
      specialBlockLocations.set(name, coords.map(([x, y, z]) => new BlockPos(x, y, z)))
    }
    const chunk = new CachedChunk(
      message.x,
      message.z,
      message.height,
      BitSet.valueOf(message.bytes),
      overview,
      specialBlockLocations,
      message.cacheTimestamp
    )
    this.chunks.set(`${message.x},${message.z}`, chunk)
  }

  /** x and z are region-local (0..511); y is a world y coordinate (as ICachedRegion consumers pass). */
  getBlock (x: number, y: number, z: number): BlockState | null {
    const adjY = y - this.dimension.minY
    const chunkX = (this.x << 5) + (x >> 4)
    const chunkZ = (this.z << 5) + (z >> 4)
    const chunk = this.chunks.get(`${chunkX},${chunkZ}`)
    if (chunk === undefined) {
      return null
    }
    return chunk.getBlock(x & 15, adjY, z & 15, this.dimension)
  }

  getBlockPos (pos: BlockPos): BlockState | null {
    return this.getBlock(pos.x, pos.y, pos.z)
  }

  isCached (blockX: number, blockZ: number): boolean {
    const chunkX = (this.x << 5) + (blockX >> 4)
    const chunkZ = (this.z << 5) + (blockZ >> 4)
    return this.chunks.has(`${chunkX},${chunkZ}`)
  }

  getX (): number {
    return this.x
  }

  getZ (): number {
    return this.z
  }
}

export class MirrorCachedWorld implements ICachedWorld {
  private readonly regions = new Map<string, MirrorCachedRegion>()
  private readonly dimension: DimensionInfo

  constructor (dimension: DimensionInfo) {
    this.dimension = dimension
  }

  putChunk (message: CacheChunkMessage): void {
    const regionX = message.x >> 5
    const regionZ = message.z >> 5
    const key = `${regionX},${regionZ}`
    let region = this.regions.get(key)
    if (region === undefined) {
      region = new MirrorCachedRegion(regionX, regionZ, this.dimension)
      this.regions.set(key, region)
    }
    region.putChunk(message)
  }

  getRegion (regionX: number, regionZ: number): ICachedRegion | null {
    return this.regions.get(`${regionX},${regionZ}`) ?? null
  }

  isCached (blockX: number, blockZ: number): boolean {
    const region = this.regions.get(`${blockX >> 9},${blockZ >> 9}`)
    return region !== undefined && region.isCached(blockX & 511, blockZ & 511)
  }

  // The mirror is read-only on the worker thread; write-path methods are unreachable by design.
  queueForPacking (): void {
    throw new Error('MirrorCachedWorld is read-only')
  }

  getLocationsOf (): BlockPos[] {
    return []
  }

  reloadAllFromDisk (): void {}

  save (): void {}
}

class EmptyWaypointCollection implements IWaypointCollection {
  addWaypoint (): void {}
  removeWaypoint (): void {}
  getMostRecentByTag (): null { return null }
  getByTag (): Set<never> { return new Set() }
  getAllWaypoints (): Set<never> { return new Set() }
}

export function mirrorWorldData (cachedWorld: ICachedWorld): IWorldData {
  const waypoints = new EmptyWaypointCollection()
  return {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  }
}
