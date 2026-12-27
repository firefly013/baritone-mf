// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CachedWorld.java

import { mkdirSync } from 'node:fs'
import { BlockPos } from '../api/utils/BlockPos'
import { Settings } from '../api/Settings'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { ChunkSnapshot } from '../utils/WorldView'
import { CachedChunk } from './CachedChunk'
import { CachedRegion } from './CachedRegion'
import { ChunkPacker } from './ChunkPacker'
import type { DimensionInfo } from './DimensionInfo'

function chunkKey (chunkX: number, chunkZ: number): bigint {
  return BigInt.asUintN(64, (BigInt(chunkX >>> 0) << 32n) | BigInt(chunkZ >>> 0))
}

/**
 * @author Brady
 * @since 8/4/2018
 */
export class CachedWorld implements ICachedWorld {
  /**
   * The maximum number of regions in any direction from (0,0)
   */
  private static readonly REGION_MAX = Math.floor(30_000_000 / 512) + 1

  /** A map of all of the cached regions. */
  private readonly cachedRegions = new Map<bigint, CachedRegion>()

  /** Regions with a background load already on the way, see tryLoadFromDiskAsync */
  private readonly pendingLoads = new Set<bigint>()

  /** The directory that the cached region files are saved to */
  private readonly directory: string

  /** Queue of chunk keys to pack; every element is also a key in toPackMap. */
  private readonly toPackQueue: bigint[] = []

  /** All chunk snapshots pending packing; updated in place if a newer snapshot arrives. */
  private readonly toPackMap = new Map<bigint, ChunkSnapshot>()

  private readonly dimension: DimensionInfo

  private readonly settings: Settings

  /** Optional provider for the player's position used by prune(); upstream reads it from BaritoneAPI. */
  private positionProvider: (() => BlockPos | null) | null = null

  /**
   * Called whenever a chunk is cached (fresh pack, tracked-block repack, repack command) or a
   * region is loaded from disk. Baritone forwards these CachedChunks to the path worker mirror.
   */
  private chunkListener: ((chunk: CachedChunk) => void) | null = null

  constructor (directory: string, dimension: DimensionInfo, settings?: Settings) {
    try {
      mkdirSync(directory, { recursive: true })
    } catch {
      // upstream ignores directory creation failure here; later saves surface the real error
    }
    this.directory = directory
    this.dimension = dimension
    this.settings = settings ?? new Settings()
  }

  /**
   * Lets the owner of this world supply the player position used by guessPosition()
   * (upstream scans BaritoneAPI.getProvider().getAllBaritones() for it).
   */
  setPositionProvider (provider: (() => BlockPos | null) | null): void {
    this.positionProvider = provider
  }

  /** Register a listener for newly packed or disk-loaded chunks (null to clear). */
  setChunkListener (listener: ((chunk: CachedChunk) => void) | null): void {
    this.chunkListener = listener
  }

  queueForPacking (chunk: ChunkSnapshot): void {
    const key = chunkKey(chunk.chunkX, chunk.chunkZ)
    if (!this.toPackMap.has(key)) {
      this.toPackQueue.push(key)
    }
    this.toPackMap.set(key, chunk)
    this.runPacker()
  }

  /**
   * Drains the packing queue synchronously. Upstream runs this on a PackerThread;
   * until the worker integration lands, queueForPacking() runs it on the caller.
   */
  runPacker (): void {
    while (this.toPackQueue.length > 0) {
      const key = this.toPackQueue.shift()!
      const chunk = this.toPackMap.get(key)
      this.toPackMap.delete(key)
      if (chunk === undefined) {
        continue
      }
      if (this.toPackQueue.length > this.settings.chunkPackerQueueMaxSize.value) {
        continue
      }
      try {
        const cached = ChunkPacker.packChunk(chunk, this.dimension, this.settings)
        this.updateCachedChunk(cached)
      } catch (error) {
        // in the case of an exception, keep consuming from the queue so as not to leak memory
        console.error(`Failed to pack chunk (${chunk.chunkX},${chunk.chunkZ}): ${String(error)}`)
      }
    }
  }

  isCached (blockX: number, blockZ: number): boolean {
    const region = this.getRegion(blockX >> 9, blockZ >> 9)
    if (region === null) {
      return false
    }
    return region.isCached(blockX & 511, blockZ & 511)
  }

  regionLoaded (blockX: number, blockZ: number): boolean {
    return this.getRegion(blockX >> 9, blockZ >> 9) !== null
  }

  getLocationsOf (
    block: string,
    maximum: number,
    centerX: number,
    centerZ: number,
    maxRegionDistanceSq: number
  ): BlockPos[] {
    const res: BlockPos[] = []
    const centerRegionX = centerX >> 9
    const centerRegionZ = centerZ >> 9

    let searchRadius = 0
    while (searchRadius <= maxRegionDistanceSq) {
      for (let xoff = -searchRadius; xoff <= searchRadius; xoff++) {
        for (let zoff = -searchRadius; zoff <= searchRadius; zoff++) {
          const distance = xoff * xoff + zoff * zoff
          if (distance !== searchRadius) {
            continue
          }
          const regionX = xoff + centerRegionX
          const regionZ = zoff + centerRegionZ
          const region = this.getOrCreateRegion(regionX, regionZ)
          res.push(...region.getLocationsOf(block))
        }
      }
      if (res.length >= maximum) {
        return res
      }
      searchRadius++
    }
    return res
  }

  /** Stores a packed chunk in its region (used by the main thread when a pack result arrives). */
  updateCachedChunk (chunk: CachedChunk): void {
    const region = this.getOrCreateRegion(chunk.x >> 5, chunk.z >> 5)
    region.updateCachedChunk(chunk.x & 31, chunk.z & 31, chunk)
    this.chunkListener?.(chunk)
  }

  /** All cached chunks currently in memory (used to seed a freshly created worker mirror). */
  getAllCachedChunks (): CachedChunk[] {
    const res: CachedChunk[] = []
    for (const region of this.allRegions()) {
      res.push(...region.allChunks())
    }
    return res
  }

  getCachedChunk (chunkX: number, chunkZ: number): CachedChunk | null {
    const region = this.getRegion(chunkX >> 5, chunkZ >> 5)
    if (region === null) {
      return null
    }
    return region.getChunk(chunkX, chunkZ)
  }

  save (): void {
    if (!this.settings.chunkCaching.value) {
      // even if we aren't saving to disk, still delete expired old chunks from RAM
      for (const region of this.allRegions()) {
        region.removeExpired()
      }
      this.prune()
      return
    }
    for (const region of this.allRegions()) {
      region.save(this.directory)
    }
    this.prune()
  }

  /**
   * Delete regions that are too far from the player
   */
  private prune (): void {
    if (!this.settings.pruneRegionsFromRAM.value) {
      return
    }
    const pruneCenter = this.guessPosition()
    for (const region of this.allRegions()) {
      // doubles, not ints: past ~46k blocks away distX * distX overflowed, so far away regions could stay in ram forever
      const distX = ((region.getX() << 9) + 256) - pruneCenter.x
      const distZ = ((region.getZ() << 9) + 256) - pruneCenter.z
      const dist = Math.sqrt(distX * distX + distZ * distZ)
      if (dist > 1024) {
        this.cachedRegions.delete(this.getRegionID(region.getX(), region.getZ()))
      }
    }
  }

  /**
   * If we are still in this world and dimension, return player feet, otherwise return most recently modified chunk
   */
  private guessPosition (): BlockPos {
    if (this.positionProvider !== null) {
      const pos = this.positionProvider()
      if (pos !== null) {
        return pos
      }
    }
    let mostRecentlyModified: CachedChunk | null = null
    for (const region of this.allRegions()) {
      const chunk = region.mostRecentlyModified()
      if (chunk === null) {
        continue
      }
      if (mostRecentlyModified === null || mostRecentlyModified.cacheTimestamp < chunk.cacheTimestamp) {
        mostRecentlyModified = chunk
      }
    }
    if (mostRecentlyModified === null) {
      return new BlockPos(0, 0, 0)
    }
    return new BlockPos((mostRecentlyModified.x << 4) + 8, 0, (mostRecentlyModified.z << 4) + 8)
  }

  private allRegions (): CachedRegion[] {
    return [...this.cachedRegions.values()]
  }

  reloadAllFromDisk (): void {
    for (const region of this.allRegions()) {
      region.load(this.directory)
      if (this.chunkListener !== null) {
        for (const chunk of region.allChunks()) {
          this.chunkListener(chunk)
        }
      }
    }
  }

  getRegion (regionX: number, regionZ: number): CachedRegion | null {
    return this.cachedRegions.get(this.getRegionID(regionX, regionZ)) ?? null
  }

  /**
   * Returns the region at the specified region coordinates. If a
   * region is not found, then a new one is created and loaded from disk.
   */
  private getOrCreateRegion (regionX: number, regionZ: number): CachedRegion {
    const existing = this.getRegion(regionX, regionZ)
    if (existing !== null) {
      return existing
    }
    const newRegion = new CachedRegion(regionX, regionZ, this.dimension, this.settings)
    newRegion.load(this.directory)
    const id = this.getRegionID(regionX, regionZ)
    // another synchronous caller cannot interleave here while load() is on the stack,
    // but keep the re-check for exact upstream parity.
    const raced = this.getRegion(regionX, regionZ)
    if (raced !== null) {
      return raced
    }
    this.cachedRegions.set(id, newRegion)
    if (this.chunkListener !== null) {
      for (const chunk of newRegion.allChunks()) {
        this.chunkListener(chunk)
      }
    }
    return newRegion
  }

  tryLoadFromDisk (regionX: number, regionZ: number): void {
    this.getOrCreateRegion(regionX, regionZ)
  }

  // ExploreProcess asks about every chunk it's considering every tick, and each one in a region that isn't loaded
  // yet used to get its own executor task. one per region is plenty.
  tryLoadFromDiskAsync (regionX: number, regionZ: number): void {
    const id = this.getRegionID(regionX, regionZ)
    if (this.pendingLoads.has(id)) {
      return
    }
    this.pendingLoads.add(id)
    queueMicrotask(() => {
      try {
        this.getOrCreateRegion(regionX, regionZ)
      } finally {
        this.pendingLoads.delete(id)
      }
    })
  }

  /**
   * Returns the region ID based on the region coordinates. 0 will be
   * returned if the specified region coordinates are out of bounds.
   */
  private getRegionID (regionX: number, regionZ: number): bigint {
    if (!this.isRegionInWorld(regionX, regionZ)) {
      return 0n
    }
    return BigInt.asIntN(
      64,
      (BigInt(regionX >>> 0) & 0xffffffffn) | ((BigInt(regionZ >>> 0) & 0xffffffffn) << 32n)
    )
  }

  private isRegionInWorld (regionX: number, regionZ: number): boolean {
    return regionX <= CachedWorld.REGION_MAX &&
      regionX >= -CachedWorld.REGION_MAX &&
      regionZ <= CachedWorld.REGION_MAX &&
      regionZ >= -CachedWorld.REGION_MAX
  }
}
