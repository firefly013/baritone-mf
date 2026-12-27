import { describe, expect, it, vi } from 'vitest'
import {
  GameEventHandler,
  type IBaritoneLike,
  type IWorldData,
  type LevelLike,
  type WorldProviderLike
} from '../../src/event/GameEventHandler'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Pair } from '../../src/api/utils/Pair'
import { EventState } from '../../src/api/event/events/type/EventState'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { PlayerUpdateEvent } from '../../src/api/event/events/PlayerUpdateEvent'
import { ChunkEvent } from '../../src/api/event/events/ChunkEvent'
import { BlockChangeEvent, type BlockStateLike } from '../../src/api/event/events/BlockChangeEvent'
import { WorldEvent } from '../../src/api/event/events/WorldEvent'
import { ChatEvent } from '../../src/api/event/events/ChatEvent'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { BlockInteractEvent } from '../../src/api/event/events/BlockInteractEvent'
import { RotationMoveEvent } from '../../src/api/event/events/RotationMoveEvent'
import { SprintStateEvent } from '../../src/api/event/events/SprintStateEvent'
import { PacketEvent } from '../../src/api/event/events/PacketEvent'
import { AbstractGameEventListener } from '../../src/api/event/listener/AbstractGameEventListener'
import { Rotation } from '../../src/api/utils/Rotation'

function makeBlockState(name: string): BlockStateLike {
  return { getBlock: () => ({ id: 1, name }) }
}

function makeHost(
  options: { chunkLoaded?: boolean; worldLoaded?: boolean; repackOnAnyBlockChange?: boolean } = {}
) {
  const calls: string[] = []
  const chunkSourceArgs: Array<[number, number, null, false]> = []
  const queued: unknown[] = []
  const initWorldArgs: unknown[] = []
  const chunk = { name: 'chunk' }
  const loadedChunk = { name: 'loadedChunk' }
  const world: LevelLike = {
    getChunkSource: () => ({
      getChunk: (x, z, unused, load) => {
        chunkSourceArgs.push([x, z, unused, load])
        return options.chunkLoaded === false ? null : loadedChunk
      }
    }),
    getChunk: (x, z) => {
      calls.push(`getChunk(${x},${z})`)
      return chunk
    }
  }
  const worldData: IWorldData = {
    getCachedWorld: () => ({
      queueForPacking: (queuedChunk: unknown) => {
        queued.push(queuedChunk)
      }
    })
  }
  const provider: WorldProviderLike = {
    ifWorldLoaded: (callback) => {
      if (options.worldLoaded !== false) {
        callback(worldData)
      }
    },
    closeWorld: () => {
      calls.push('closeWorld')
    },
    initWorld: (worldArg) => {
      calls.push('initWorld')
      initWorldArgs.push(worldArg)
    }
  }
  const settings = {
    repackOnAnyBlockChange: { value: options.repackOnAnyBlockChange ?? true }
  }
  const baritone: IBaritoneLike = {
    bsi: 'initial',
    getPlayerContext: () => ({ world: () => world }),
    getWorldProvider: () => provider,
    settings: () => settings
  }
  return { baritone, calls, chunkSourceArgs, queued, initWorldArgs, chunk, world, settings }
}

function collectAllEvents(handler: GameEventHandler): void {
  handler.onTick(new TickEvent(EventState.PRE, TickType.IN, 0))
  handler.onPostTick(new TickEvent(EventState.POST, TickType.OUT, 0))
  handler.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
  handler.onSendChatMessage(new ChatEvent('hello'))
  handler.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.LOAD, 0, 0))
  handler.onBlockChange(new BlockChangeEvent({ x: 0, z: 0 }, []))
  handler.onWorldEvent(new WorldEvent(null, EventState.PRE))
  handler.onSendPacket(new PacketEvent({}, EventState.PRE, {}))
  handler.onReceivePacket(new PacketEvent({}, EventState.POST, {}))
  handler.onPlayerRotationMove(new RotationMoveEvent(RotationMoveEvent.Type.MOTION_UPDATE, 0, 0))
  handler.onPlayerSprintState(new SprintStateEvent())
  handler.onBlockInteract(new BlockInteractEvent(new BlockPos(0, 0, 0), BlockInteractEvent.Type.USE))
  handler.onPlayerDeath()
  handler.onPathEvent(PathEvent.AT_GOAL)
}

describe('GameEventHandler', () => {
  it('invokes listeners in registration order', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const order: string[] = []
    handler.registerEventListener({ onPathEvent: () => order.push('first') })
    handler.registerEventListener({ onPathEvent: () => order.push('second') })
    handler.registerEventListener({ onPathEvent: () => order.push('third') })

    handler.onPathEvent(PathEvent.CALC_STARTED)

    expect(order).toEqual(['first', 'second', 'third'])
  })

  it('dispatches tick IN and OUT to all listeners', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const seen: Array<{ listener: string; state: EventState; type: TickType; count: number }> = []
    handler.registerEventListener({
      onTick: (event) =>
        seen.push({ listener: 'a', state: event.getState(), type: event.getType(), count: event.getCount() })
    })
    handler.registerEventListener({
      onTick: (event) =>
        seen.push({ listener: 'b', state: event.getState(), type: event.getType(), count: event.getCount() })
    })

    const next = TickEvent.createNextProvider()
    handler.onTick(next(EventState.PRE, TickType.IN))
    handler.onTick(next(EventState.POST, TickType.OUT))

    expect(seen).toEqual([
      { listener: 'a', state: EventState.PRE, type: TickType.IN, count: 0 },
      { listener: 'b', state: EventState.PRE, type: TickType.IN, count: 0 },
      { listener: 'a', state: EventState.POST, type: TickType.OUT, count: 0 },
      { listener: 'b', state: EventState.POST, type: TickType.OUT, count: 0 }
    ])
  })

  it('clears baritone.bsi on TickEvent OUT', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    baritone.bsi = {}
    handler.onTick(new TickEvent(EventState.POST, TickType.OUT, 1))
    expect(baritone.bsi).toBeNull()
  })

  it('AbstractGameEventListener defaults are no-ops and do not throw', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onTick = vi.fn()
    class PartialListener extends AbstractGameEventListener {
      override onTick(event: TickEvent): void {
        onTick(event)
      }
    }
    handler.registerEventListener(new PartialListener())

    expect(() => collectAllEvents(handler)).not.toThrow()
    expect(onTick).toHaveBeenCalledTimes(1)
  })

  it('accepts partial listener objects with only some callbacks', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onBlockInteract = vi.fn()
    handler.registerEventListener({ onBlockInteract })

    expect(() => collectAllEvents(handler)).not.toThrow()
    expect(onBlockInteract).toHaveBeenCalledTimes(1)
  })

  it('queues populated chunks for packing on ChunkEvent', () => {
    const { baritone, queued, chunkSourceArgs, chunk, calls } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onChunkEvent = vi.fn()
    handler.registerEventListener({ onChunkEvent })

    handler.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.POPULATE_FULL, 3, -4))

    expect(queued).toEqual([chunk])
    expect(calls).toEqual(['getChunk(3,-4)'])
    expect(chunkSourceArgs).toEqual([])
    expect(onChunkEvent).toHaveBeenCalledTimes(1)
    expect(onChunkEvent.mock.calls[0]?.[0]).toBeInstanceOf(ChunkEvent)
  })

  it('queues chunks being unloaded when they are still loaded (pre-unload)', () => {
    const { baritone, queued, chunkSourceArgs, chunk } = makeHost({ chunkLoaded: true })
    const handler = new GameEventHandler(baritone)

    handler.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.UNLOAD, 1, -2))

    expect(chunkSourceArgs).toEqual([[1, -2, null, false]])
    expect(queued).toEqual([chunk])
  })

  it('does not queue unloaded chunks that are not loaded and does not queue pre-load events', () => {
    const notLoaded = makeHost({ chunkLoaded: false })
    const handlerA = new GameEventHandler(notLoaded.baritone)
    handlerA.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.UNLOAD, 1, 2))
    expect(notLoaded.queued).toEqual([])

    const preLoad = makeHost()
    const handlerB = new GameEventHandler(preLoad.baritone)
    handlerB.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.POPULATE_FULL, 1, 2))
    handlerB.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.UNLOAD, 1, 2))
    expect(preLoad.queued).toEqual([])
  })

  it('does not queue chunks when no world is loaded until the chunk event listener still runs', () => {
    const { baritone, queued, calls } = makeHost({ worldLoaded: false })
    const handler = new GameEventHandler(baritone)
    const onChunkEvent = vi.fn()
    handler.registerEventListener({ onChunkEvent })

    handler.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.POPULATE_PARTIAL, 7, 8))

    expect(queued).toEqual([])
    expect(calls).toEqual([])
    expect(onChunkEvent).toHaveBeenCalledTimes(1)
  })

  it('repacks the chunk when a tracked block changes and repackOnAnyBlockChange is enabled', () => {
    const { baritone, queued, chunk, calls } = makeHost()
    const handler = new GameEventHandler(baritone)
    const blocks = [new Pair(new BlockPos(1, 2, 3), makeBlockState('chest'))]

    handler.onBlockChange(new BlockChangeEvent({ x: 5, z: 6 }, blocks))

    expect(queued).toEqual([chunk])
    expect(calls).toEqual(['getChunk(5,6)'])
  })

  it('does not repack on untracked block changes or when repackOnAnyBlockChange is disabled', () => {
    const untracked = makeHost()
    const handlerA = new GameEventHandler(untracked.baritone)
    handlerA.onBlockChange(
      new BlockChangeEvent({ x: 5, z: 6 }, [new Pair(new BlockPos(1, 2, 3), makeBlockState('stone'))])
    )
    expect(untracked.queued).toEqual([])
    expect(untracked.calls).toEqual([])

    const disabled = makeHost({ repackOnAnyBlockChange: false })
    const handlerB = new GameEventHandler(disabled.baritone)
    handlerB.onBlockChange(
      new BlockChangeEvent({ x: 5, z: 6 }, [new Pair(new BlockPos(1, 2, 3), makeBlockState('chest'))])
    )
    expect(disabled.queued).toEqual([])
    expect(disabled.calls).toEqual([])
  })

  it('still notifies block change listeners even when no repack happens', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onBlockChange = vi.fn()
    handler.registerEventListener({ onBlockChange })

    handler.onBlockChange(new BlockChangeEvent({ x: 0, z: 0 }, []))

    expect(onBlockChange).toHaveBeenCalledTimes(1)
  })

  it('closes and initializes world cache on WorldEvent POST', () => {
    const { baritone, calls, initWorldArgs } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onWorldEvent = vi.fn()
    handler.registerEventListener({ onWorldEvent })
    const world = { name: 'new-world' }

    handler.onWorldEvent(new WorldEvent(world, EventState.POST))

    expect(calls).toEqual(['closeWorld', 'initWorld'])
    expect(initWorldArgs).toEqual([world])
    expect(onWorldEvent).toHaveBeenCalledTimes(1)
  })

  it('closes but does not initialize world cache on WorldEvent POST with null world', () => {
    const { baritone, calls, initWorldArgs } = makeHost()
    const handler = new GameEventHandler(baritone)

    handler.onWorldEvent(new WorldEvent(null, EventState.POST))

    expect(calls).toEqual(['closeWorld'])
    expect(initWorldArgs).toEqual([])
  })

  it('does not touch world cache on WorldEvent PRE', () => {
    const { baritone, calls } = makeHost()
    const handler = new GameEventHandler(baritone)

    handler.onWorldEvent(new WorldEvent({ name: 'world' }, EventState.PRE))

    expect(calls).toEqual([])
  })

  it('dispatches remaining event types to listeners', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const seen: string[] = []
    handler.registerEventListener({
      onPostTick: () => seen.push('postTick'),
      onPlayerUpdate: () => seen.push('playerUpdate'),
      onSendChatMessage: () => seen.push('chat'),
      onSendPacket: () => seen.push('sendPacket'),
      onReceivePacket: () => seen.push('receivePacket'),
      onPlayerDeath: () => seen.push('death'),
      onPlayerRotationMove: () => seen.push('rotationMove'),
      onPlayerSprintState: () => seen.push('sprintState'),
      onBlockInteract: () => seen.push('blockInteract'),
      onPathEvent: (event) => seen.push(`path:${event}`)
    })

    collectAllEvents(handler)

    expect(seen).toEqual([
      'postTick',
      'playerUpdate',
      'chat',
      'sendPacket',
      'receivePacket',
      'rotationMove',
      'sprintState',
      'blockInteract',
      'death',
      `path:${PathEvent.AT_GOAL}`
    ])
  })

  it('has all upstream PathEvent values', () => {
    expect(Object.values(PathEvent)).toEqual([
      'CALC_STARTED',
      'CALC_FINISHED_NOW_EXECUTING',
      'CALC_FAILED',
      'NEXT_SEGMENT_CALC_STARTED',
      'NEXT_SEGMENT_CALC_FINISHED',
      'CONTINUING_ONTO_PLANNED_NEXT',
      'SPLICING_ONTO_NEXT_EARLY',
      'AT_GOAL',
      'PATH_FINISHED_NEXT_STILL_CALCULATING',
      'NEXT_CALC_FAILED',
      'DISCARD_NEXT',
      'CANCELED'
    ])
  })
})

describe('Event types', () => {
  it('ChatEvent is cancellable and exposes its message', () => {
    const event = new ChatEvent('hello')
    expect(event.getMessage()).toBe('hello')
    expect(event.isCancelled()).toBe(false)
    event.cancel()
    expect(event.isCancelled()).toBe(true)
  })

  it('RotationMoveEvent exposes its original rotation and mutable yaw/pitch', () => {
    const event = new RotationMoveEvent(RotationMoveEvent.Type.JUMP, 10, 20)
    expect(event.getType()).toBe(RotationMoveEvent.Type.JUMP)
    expect(event.getOriginal().equals(new Rotation(10, 20))).toBe(true)
    expect(event.getYaw()).toBe(10)
    expect(event.getPitch()).toBe(20)
    event.setYaw(30)
    event.setPitch(-5)
    expect(event.getYaw()).toBe(30)
    expect(event.getPitch()).toBe(-5)
    expect(event.getOriginal().getYaw()).toBe(10)
  })

  it('SprintStateEvent defaults to null and records a boolean state', () => {
    const event = new SprintStateEvent()
    expect(event.getState()).toBeNull()
    event.setState(true)
    expect(event.getState()).toBe(true)
  })

  it('BlockInteractEvent exposes position and type', () => {
    const pos = new BlockPos(4, 5, 6)
    const event = new BlockInteractEvent(pos, BlockInteractEvent.Type.START_BREAK)
    expect(event.getPos()).toBe(pos)
    expect(event.getType()).toBe(BlockInteractEvent.Type.START_BREAK)
  })
})
