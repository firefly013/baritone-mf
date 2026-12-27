// Main-thread client for the path worker, mirroring the packer client pattern.
//
// One search is active at a time: calling search() while a previous promise is pending
// cancels that search through its shared flag and rejects the previous promise with a
// "superseded" error, then posts the new request. Cancellation of a running search goes
// through the per-request SharedArrayBuffer flag (the worker polls it inside the A* loop
// with Atomics.load); world updates posted during a search are processed by the worker
// only after the search returns (snapshot semantics).

import { Worker } from 'node:worker_threads'
import { resolveWorkerEntry } from './resolve'
import type { Goal } from '../api/pathing/goals/Goal'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'
import type {
  AvoidanceSnapshot,
  BlockCoord,
  CalculationContextSnapshot,
  CacheChunkMessage,
  PathStepDescriptor,
  PathWorkerInitData,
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

export class PathWorkerClient {
  private readonly minY: number
  private readonly height: number
  private readonly dimension: DimensionInfo
  private readonly workerSetupModule: string | undefined
  private readonly createWorker: (data: PathWorkerInitData) => PathWorkerLike
  private worker: PathWorkerLike | null = null
  private nextId = 1
  private active: ActiveSearch | null = null

  constructor (init: PathWorkerClientInit) {
    this.minY = init.minY
    this.height = init.height
    this.dimension = init.dimension
    this.workerSetupModule = init.workerSetupModule
    this.createWorker = init.createWorker ?? defaultCreateWorker
  }

  private ensureWorker (): PathWorkerLike {
    if (this.worker !== null) {
      return this.worker
    }
    const data: PathWorkerInitData = {
      minY: this.minY,
      height: this.height,
      dimension: this.dimension,
      ...(this.workerSetupModule === undefined ? {} : { workerSetupModule: this.workerSetupModule })
    }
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

  private failActive (error: Error): void {
    const active = this.active
    if (active === null) {
      return
    }
    this.active = null
    active.reject(error)
  }

  chunkLoad (snapshot: ChunkSnapshot): void {
    this.ensureWorker().postMessage({
      type: 'chunkLoad',
      chunkX: snapshot.chunkX,
      chunkZ: snapshot.chunkZ,
      minY: snapshot.minY,
      height: snapshot.height,
      states: snapshot.states
    })
  }

  chunkUnload (chunkX: number, chunkZ: number): void {
    this.ensureWorker().postMessage({ type: 'chunkUnload', chunkX, chunkZ })
  }

  blockUpdate (x: number, y: number, z: number, stateId: number): void {
    this.ensureWorker().postMessage({ type: 'blockUpdate', x, y, z, stateId })
  }

  cacheChunk (message: CacheChunkMessage): void {
    this.ensureWorker().postMessage(message)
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
    this.worker = null
    this.failActive(new Error('path worker client terminated'))
    if (worker !== null) {
      await worker.terminate()
    }
  }
}
