// Minimal mineflayer-shaped fake bot for plugin / Baritone integration tests (no network).

import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { vi } from 'vitest'
import { BlockState } from '../../src/utils/BlockState'
import type { Bot } from 'mineflayer'
import type { CacheChunkMessage } from '../../src/worker/protocol'
import type {
  PathSearchHandlers,
  PathSearchRequest,
  SearchOutcome
} from '../../src/worker/pathWorkerClient'
import type { ChunkSnapshot } from '../../src/utils/WorldView'

const STONE_ID = BlockState.fromName('stone').stateId
const AIR_ID = BlockState.fromName('air').stateId

export interface FakeBotOptions {
  floorY?: number
  dimension?: string
  minY?: number
  height?: number
  host?: string
  port?: number
}

export type FakeBot = EventEmitter & Record<string, any> & { baritone?: unknown }

export function createFakeBot (options: FakeBotOptions = {}): FakeBot {
  const floorY = options.floorY ?? 99
  const minY = options.minY ?? -64
  const height = options.height ?? 384
  const dimension = options.dimension ?? 'overworld'
  const bot = new EventEmitter() as FakeBot
  bot._client = { on: () => {}, write: () => {}, ended: false }
  bot.options = { host: options.host ?? '127.0.0.1', port: options.port ?? 25565 }
  bot.game = { minY, height, dimension, gameMode: 'survival' }
  bot.entity = {
    position: new Vec3(0.5, floorY + 1, 0.5),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    onGround: true,
    height: 1.8,
    eyeHeight: 1.62,
    width: 0.6,
    isSwimming: false,
    isUnderWater: false,
    isInWater: false,
    isInLava: false,
    effects: {},
    attributes: {},
    isSprinting: false,
    isCollidedHorizontally: false,
    pose: 'standing'
  }
  const floorAt = (x: number, y: number, z: number): boolean =>
    y === floorY && Math.abs(Math.floor(x)) <= 16 && Math.abs(Math.floor(z)) <= 16
  bot.world = {
    getColumn: (cx: number, cz: number) => {
      if (Math.abs(cx) > 1 || Math.abs(cz) > 1) {
        return null
      }
      return {
        minY,
        worldHeight: height,
        getBlockStateId: (pos: Vec3) => (floorAt(pos.x, pos.y, pos.z) ? STONE_ID : AIR_ID)
      }
    }
  }
  bot.blockAt = (pos: Vec3) => ({
    stateId: floorAt(pos.x, pos.y, pos.z) ? STONE_ID : AIR_ID
  })
  bot.registry = { effectsByName: {} }
  bot.inventory = { slots: new Array(46).fill(null) }
  bot.quickBarSlot = 0
  bot.food = 20
  bot.oxygenLevel = 20
  bot.controlState = {}
  bot.setControlState = (control: string, state: boolean): void => {
    bot.controlState[control] = state
  }
  bot.getControlState = (control: string): boolean => bot.controlState[control] === true
  bot.look = vi.fn()
  bot.swingArm = (): void => {}
  bot.setQuickBarSlot = (slot: number): void => {
    bot.quickBarSlot = slot
  }
  bot.physics = { simulatePlayer: (state: unknown): unknown => state }
  return bot
}

export function asBot (fake: FakeBot): Bot {
  return fake as unknown as Bot
}

/** Fake path worker client accepted where Baritone.pathWorker (PathWorkerClient) is assigned. */
export class FakePathWorker {
  readonly requests: PathSearchRequest[] = []
  readonly handlers: PathSearchHandlers[] = []
  readonly chunks: ChunkSnapshot[] = []
  readonly unloaded: Array<[number, number]> = []
  readonly blockUpdates: Array<[number, number, number, number]> = []
  readonly cacheChunks: CacheChunkMessage[] = []
  cancelCount = 0
  terminated = 0
  private readonly pending: Array<{ resolve: (o: SearchOutcome) => void; reject: (e: Error) => void }> = []

  search (request: PathSearchRequest, handlers: PathSearchHandlers = {}): Promise<SearchOutcome> {
    this.requests.push(request)
    this.handlers.push(handlers)
    return new Promise<SearchOutcome>((resolve, reject) => {
      this.pending.push({ resolve, reject })
    })
  }

  cancel (): void {
    this.cancelCount++
  }

  resolve (index: number, outcome: SearchOutcome): void {
    this.pending[index]!.resolve(outcome)
  }

  reject (index: number, error: Error): void {
    this.pending[index]!.reject(error)
  }

  chunkLoad (snapshot: ChunkSnapshot): void {
    this.chunks.push(snapshot)
  }

  chunkUnload (chunkX: number, chunkZ: number): void {
    this.unloaded.push([chunkX, chunkZ])
  }

  blockUpdate (x: number, y: number, z: number, stateId: number): void {
    this.blockUpdates.push([x, y, z, stateId])
  }

  cacheChunk (message: CacheChunkMessage): void {
    this.cacheChunks.push(message)
  }

  async terminate (): Promise<void> {
    this.terminated++
  }
}
