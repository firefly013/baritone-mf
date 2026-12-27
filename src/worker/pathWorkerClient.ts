// Main-thread client for the path worker, mirroring the packer client pattern.
//
// One search is active at a time: calling search() while a previous promise is pending
// cancels that search through its shared flag and rejects the previous promise with a
// "superseded" error, then posts the new request. Cancellation of a running search goes
// through the per-request SharedArrayBuffer flag (the worker polls it inside the A* loop
// with Atomics.load); world updates posted during a search are processed by the worker
// only after the search returns (snapshot semantics).
//
// World scans run on a dedicated scan worker thread (same worker entry, lazy-created on the first
// scan with replayed world/cache state) so a long synchronous A* search in the path worker can
// never block or delay a scan.

import { Worker } from 'node:worker_threads'
import { resolveWorkerEntry } from './resolve'
import { BlockPos } from '../api/utils/BlockPos'
import type { Goal } from '../api/pathing/goals/Goal'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import { serializeScanFilter } from './scanFilter'
import type {
  AvoidanceSnapshot,
  BlockCoord,
  CalculationContextSnapshot,
  CacheChunkMessage,
  PathStepDescriptor,
  PathWorkerInitData,
  ScanFilterEntry,
  ScanRequestMessage,
  SearchRequestMessage,
  WorkerToMainMessage
} from './protocol'

export interface PathWorkerLike {
  postMessage(value: unknown): void
  on(event: 'message', listener: (value: unknown) => void): this | unknown
  on(event: 'error', listener: (err: Error) => void): this | unknown
  on(event: 'exit', listener: (code: number) => void): this | unknown
  terminate(): Promise<number> | unknown
}

export interface PathWorkerClientInit {
  minY: number
  height: number
  dimension: DimensionInfo
  workerSetupModule?: string
  createWorker?: (data: PathWorkerInitData) => PathWorkerLike
  /** Injectable worker factory for the dedicated scan thread (defaults to pathWorker entry). */
  createScanWorker?: (data: PathWorkerInitData) => PathWorkerLike
}

export interface PathSearchRequest {
  start: { x: number; y: number; z: number }
  /** Upstream createPathfinder realStart (player feet within 1 block at start Y); defaults to start. */
  realStart?: { x: number; y: number; z: number }
  goal: Goal
  context: CalculationContextSnapshot
  previousPath: { x: number; y: number; z: number }[] | null
  primaryTimeoutMS: number
  failureTimeoutMS: number
  /** Main-thread avoidance inputs for Favoring (spawners + entities). */
  avoidance?: AvoidanceSnapshot
}

export interface ScanPositionLike {
  x: number
  y: number
  z: number
}

/** Main-thread world scan request (filter may be a lookup or its serialized descriptor). */
export interface PathScanRequest {
  filter: BlockOptionalMetaLookup | readonly ScanFilterEntry[]
  max: number
  alreadyKnown: readonly ScanPositionLike[]
  blacklist: readonly ScanPositionLike[]
  dropped: readonly ScanPositionLike[]
  context: CalculationContextSnapshot
  /** Constant breakCostMultiplierAt override (GetToBlockCalculationContext = 1). */
  breakCostMultiplier?: number
}

export interface PathScanOutcome {
  locations: BlockPos[]
  /** Dropped positions still valid after upstream prune mutation. */
  dropped: BlockPos[]
}

export interface SearchProgress {
  positions: BlockCoord[]
  steps: PathStepDescriptor[]
}

export interface PathSearchHandlers {
  onProgress?: (progress: SearchProgress) => void
}

export interface SearchOutcome {
  status: 'success' | 'failure' | 'cancelled' | 'exception'
  positions: BlockCoord[] | null
  steps: PathStepDescriptor[] | null
  numNodesConsidered: number
  error?: string
}

interface ActiveSearch {
  id: number
  cancelFlag: Int32Array
  onProgress?: (progress: SearchProgress) => void
  resolve: (outcome: SearchOutcome) => void
  reject: (error: Error) => void
}

function defaultCreateWorker (data: PathWorkerInitData): PathWorkerLike {
  return new Worker(resolveWorkerEntry('pathWorker'), {
    workerData: data
  }) as unknown as PathWorkerLike
}

interface ReplayChunk {
  chunkX: number
  chunkZ: number
  minY: number
  height: number
  states: Uint16Array
  copied: boolean
}

function toCoord (pos: ScanPositionLike): BlockCoord {
  return [pos.x, pos.y, pos.z]
}

export class PathWorkerClient {
  private readonly minY: number
  private readonly height: number
  private readonly dimension: DimensionInfo
  private readonly workerSetupModule: string | undefined
  private readonly createWorker: (data: PathWorkerInitData) => PathWorkerLike
  private readonly createScanWorker: (data: PathWorkerInitData) => PathWorkerLike
  private worker: PathWorkerLike | null = null
  private scanWorker: PathWorkerLike | null = null
  private nextId = 1
  private nextScanId = 1
  private active: ActiveSearch | null = null
  private readonly pendingScans = new Map<number, {
    resolve: (outcome: PathScanOutcome) => void
    reject: (error: Error) => void
  }>()
  /** Replay state for the lazily created scan worker (kept in sync with world updates). */
  private readonly replayChunks = new Map<string, ReplayChunk>()
  private readonly replayCacheChunks = new Map<string, CacheChunkMessage>()

  constructor (init: PathWorkerClientInit) {
    this.minY = init.minY
    this.height = init.height
    this.dimension = init.dimension
    this.workerSetupModule = init.workerSetupModule
    this.createWorker = init.createWorker ?? defaultCreateWorker
    this.createScanWorker = init.createScanWorker ?? init.createWorker ?? defaultCreateWorker
  }

  private initData (): PathWorkerInitData {
    return {
      minY: this.minY,
      height: this.height,
      dimension: this.dimension,
      ...(this.workerSetupModule === undefined ? {} : { workerSetupModule: this.workerSetupModule })
    }
  }

  private ensureWorker (): PathWorkerLike {
    if (this.worker !== null) {
      return this.worker
    }
    const data = this.initData()
    const worker = this.createWorker(data)
    worker.on('message', (raw: unknown) => {
      this.handleMessage(raw as WorkerToMainMessage)
    })
    worker.on('error', (error: Error) => {
      if (this.worker === worker) {
        this.worker = null
        this.failActive(error)
      }
    })
    worker.on('exit', (code: number) => {
      if (this.worker === worker) {
        this.worker = null
        if (this.active !== null) {
          this.failActive(new Error(`path worker exited with code ${code}`))
        }
      }
    })
    this.worker = worker
    return worker
  }

  private handleMessage (message: WorkerToMainMessage): void {
    if (message.type !== 'progress' && message.type !== 'result') {
      return
    }
    const active = this.active
    if (active === null || message.id !== active.id) {
      return
    }
    if (message.type === 'progress') {
      active.onProgress?.({ positions: message.positions, steps: message.steps })
      return
    }
    this.active = null
    const outcome: SearchOutcome = {
      status: message.status,
      positions: message.positions,
      steps: message.steps,
      numNodesConsidered: message.numNodesConsidered,
      ...(message.error === undefined ? {} : { error: message.error })
    }
    active.resolve(outcome)
  }

  private handleScanMessage (message: WorkerToMainMessage): void {
    if (message.type !== 'scanResult' && message.type !== 'scanError') {
      return
    }
    const entry = this.pendingScans.get(message.id)
    if (entry === undefined) {
      return
    }
    this.pendingScans.delete(message.id)
    if (message.type === 'scanError') {
      entry.reject(new Error(message.error))
      return
    }
    entry.resolve({
      locations: message.locations.map(([x, y, z]) => new BlockPos(x, y, z)),
      dropped: message.dropped.map(([x, y, z]) => new BlockPos(x, y, z))
    })
  }

  private failPendingScans (error: Error): void {
    for (const entry of this.pendingScans.values()) {
      entry.reject(error)
    }
    this.pendingScans.clear()
  }

  private ensureScanWorker (): PathWorkerLike {
    if (this.scanWorker !== null) {
      return this.scanWorker
    }
    const worker = this.createScanWorker(this.initData())
    worker.on('message', (raw: unknown) => {
      this.handleScanMessage(raw as WorkerToMainMessage)
    })
    worker.on('error', (error: Error) => {
      if (this.scanWorker === worker) {
        this.scanWorker = null
        this.failPendingScans(error)
      }
    })
    worker.on('exit', (code: number) => {
      if (this.scanWorker === worker) {
        this.scanWorker = null
        if (this.pendingScans.size > 0) {
          this.failPendingScans(new Error(`scan worker exited with code ${code}`))
        }
      }
    })
    this.scanWorker = worker
    // Replay the current world mirror so a lazily created scan worker matches the path worker.
    for (const chunk of this.replayChunks.values()) {
      worker.postMessage({
        type: 'chunkLoad',
        chunkX: chunk.chunkX,
        chunkZ: chunk.chunkZ,
        minY: chunk.minY,
        height: chunk.height,
        states: chunk.states
      })
    }
    for (const cacheChunk of this.replayCacheChunks.values()) {
      worker.postMessage(cacheChunk)
    }
    return worker
  }

  private failActive (error: Error): void {
    const active = this.active
    if (active === null) {
      return
    }
    this.active = null
    active.reject(error)
  }

  chunkLoad (snapshot: ChunkSnapshot): void {
    const message = {
      type: 'chunkLoad' as const,
      chunkX: snapshot.chunkX,
      chunkZ: snapshot.chunkZ,
      minY: snapshot.minY,
      height: snapshot.height,
      states: snapshot.states
    }
    this.ensureWorker().postMessage(message)
    const key = `${snapshot.chunkX},${snapshot.chunkZ}`
    this.replayChunks.set(key, {
      chunkX: snapshot.chunkX,
      chunkZ: snapshot.chunkZ,
      minY: snapshot.minY,
      height: snapshot.height,
      states: snapshot.states,
      copied: false
    })
    this.scanWorker?.postMessage(message)
  }

  chunkUnload (chunkX: number, chunkZ: number): void {
    const message = { type: 'chunkUnload' as const, chunkX, chunkZ }
    this.ensureWorker().postMessage(message)
    this.replayChunks.delete(`${chunkX},${chunkZ}`)
    this.scanWorker?.postMessage(message)
  }

  blockUpdate (x: number, y: number, z: number, stateId: number): void {
    const message = { type: 'blockUpdate' as const, x, y, z, stateId }
    this.ensureWorker().postMessage(message)
    const chunk = this.replayChunks.get(`${x >> 4},${z >> 4}`)
    if (chunk !== undefined) {
      const ly = y - chunk.minY
      if (ly >= 0 && ly < chunk.height) {
        if (!chunk.copied) {
          chunk.states = new Uint16Array(chunk.states)
          chunk.copied = true
        }
        chunk.states[(ly * 256) + ((z & 15) * 16) + (x & 15)] = stateId
      }
    }
    this.scanWorker?.postMessage(message)
  }

  cacheChunk (message: CacheChunkMessage): void {
    this.ensureWorker().postMessage(message)
    this.replayCacheChunks.set(`${message.x},${message.z}`, message)
    this.scanWorker?.postMessage(message)
  }

  /**
   * Run a world scan on the dedicated scan worker thread. Nothing is sent to the A* worker, so a
   * long synchronous path search cannot block or delay the scan.
   */
  async scan (request: PathScanRequest): Promise<PathScanOutcome> {
    const filter: ScanFilterEntry[] = Array.isArray(request.filter)
      ? request.filter.map(entry => ({ block: entry.block, stateIds: [...entry.stateIds] }))
      : serializeScanFilter(request.filter as BlockOptionalMetaLookup)
    const worker = this.ensureScanWorker()
    const id = this.nextScanId++
    const message: ScanRequestMessage = {
      type: 'scan',
      id,
      filter,
      max: request.max,
      alreadyKnown: request.alreadyKnown.map(toCoord),
      blacklist: request.blacklist.map(toCoord),
      dropped: request.dropped.map(toCoord),
      context: request.context,
      dimension: this.dimension,
      ...(request.breakCostMultiplier === undefined
        ? {}
        : { breakCostMultiplier: request.breakCostMultiplier })
    }
    return await new Promise<PathScanOutcome>((resolve, reject) => {
      this.pendingScans.set(id, { resolve, reject })
      try {
        worker.postMessage(message)
      } catch (err) {
        this.pendingScans.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async search (request: PathSearchRequest, handlers: PathSearchHandlers = {}): Promise<SearchOutcome> {
    // Serialize before touching any pending search so a bad goal doesn't disturb it.
    const goalJSON = request.goal.toJSON()
    const worker = this.ensureWorker()

    const previous = this.active
    if (previous !== null) {
      this.active = null
      Atomics.store(previous.cancelFlag, 0, 1)
      previous.reject(new Error('Search superseded by a newer search request'))
    }

    const id = this.nextId++
    const cancelBuffer = new SharedArrayBuffer(4)
    const cancelFlag = new Int32Array(cancelBuffer)
    return await new Promise<SearchOutcome>((resolve, reject) => {
      const active: ActiveSearch = { id, cancelFlag, resolve, reject }
      if (handlers.onProgress !== undefined) {
        active.onProgress = handlers.onProgress
      }
      this.active = active
      const message: SearchRequestMessage = {
        type: 'search',
        id,
        start: [request.start.x, request.start.y, request.start.z],
        ...(request.realStart === undefined
          ? {}
          : { realStart: [request.realStart.x, request.realStart.y, request.realStart.z] as BlockCoord }),
        goal: goalJSON,
        context: request.context,
        previousPath: request.previousPath === null
          ? null
          : request.previousPath.map(p => [p.x, p.y, p.z]),
        primaryTimeoutMS: request.primaryTimeoutMS,
        failureTimeoutMS: request.failureTimeoutMS,
        dimension: this.dimension,
        ...(request.avoidance === undefined ? {} : { avoidance: request.avoidance }),
        cancelBuffer
      }
      try {
        worker.postMessage(message)
      } catch (err) {
        if (this.active !== null && this.active.id === id) {
          this.active = null
        }
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /** Cancel the active search by setting its shared flag (no-op when nothing is active). */
  cancel (): void {
    const active = this.active
    if (active !== null) {
      Atomics.store(active.cancelFlag, 0, 1)
    }
  }

  async terminate (): Promise<void> {
    const worker = this.worker
    const scanWorker = this.scanWorker
    this.worker = null
    this.scanWorker = null
    this.failActive(new Error('path worker client terminated'))
    this.failPendingScans(new Error('path worker client terminated'))
    this.replayChunks.clear()
    this.replayCacheChunks.clear()
    if (worker !== null) {
      await worker.terminate()
    }
    if (scanWorker !== null) {
      await scanWorker.terminate()
    }
  }
}
