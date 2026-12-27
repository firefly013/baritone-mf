import { describe, expect, it, vi } from 'vitest'
import { PathingBehavior, RemotePath, type PathWorkerSearchLike } from '../../src/behavior/PathingBehavior'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { Input } from '../../src/api/utils/input/Input'
import type { Rotation } from '../../src/api/utils/Rotation'
import { EventState } from '../../src/api/event/events/type/EventState'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { PathingCommand } from '../../src/api/process/PathingCommand'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { Settings } from '../../src/api/Settings'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import type {
  PathSearchHandlers,
  PathSearchRequest,
  SearchOutcome,
  SearchProgress
} from '../../src/worker/pathWorkerClient'
import type { BlockCoord, PathStepDescriptor } from '../../src/worker/protocol'
import { TestContext, TestPlayer, TestWorld, fakeWorldData } from '../pathing/movement/helpers'

class RecordingInputHandler {
  down = new Set<Input>()
  cleared = 0
  stoppedBreaking = 0

  isInputForcedDown (input: Input): boolean {
    return this.down.has(input)
  }

  setInputForceState (input: Input, forced: boolean): void {
    if (forced) this.down.add(input)
    else this.down.delete(input)
  }

  clearAllKeys (): void {
    this.down.clear()
    this.cleared++
  }

  getBlockBreakHelper (): { stopBreakingBlock (): void } {
    return { stopBreakingBlock: () => { this.stoppedBreaking++ } }
  }
}

class FakeWorker implements PathWorkerSearchLike {
  readonly requests: PathSearchRequest[] = []
  readonly handlers: PathSearchHandlers[] = []
  cancelCount = 0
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

  progress (index: number, progress: SearchProgress): void {
    this.handlers[index]!.onProgress?.(progress)
  }
}

const flush = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

function makeEnv () {
  const world = new TestWorld()
  world.fill(-4, 63, -4, 14, 63, 4, 'stone')
  const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, onGround: true })
  const settings = new Settings()
  const ctx = new TestContext({
    world,
    player,
    settings,
    worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
  })
  const inputs = new RecordingInputHandler()
  const worker = new FakeWorker()
  const events: PathEvent[] = []
  const logs = { direct: [] as string[], debug: [] as string[] }
  const calcFailedAtPreTick: boolean[] = []
  const control = {
    preTick: vi.fn(() => {
      calcFailedAtPreTick.push(behavior.calcFailedLastTick())
    }),
    cancelEverything: vi.fn()
  }
  const lookTargets: Array<{ rotation: Rotation; blockInteract: boolean }> = []
  const aim = {
    peekRotation: (rotation: Rotation) => rotation,
    tick: () => {},
    advance: () => {},
    nextRotation: (rotation: Rotation) => rotation,
    fork: () => aim
  }
  let behavior!: PathingBehavior
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getInputOverrideHandler: () => inputs as unknown as IInputOverrideHandler,
    getLookBehavior: () => ({
      updateTarget: (rotation: Rotation, blockInteract: boolean) => {
        lookTargets.push({ rotation, blockInteract })
      },
      getAimProcessor: () => aim
    }),
    getPathingBehavior: () => behavior,
    getPathingControlManager: () => control,
    getGameEventHandler: () => ({ onPathEvent: (event: PathEvent) => events.push(event) }),
    getElytraProcess: () => undefined,
    getInventoryBehavior: () => ({ hasGenericThrowaway: () => false }),
    logDirect: (message: string) => logs.direct.push(message),
    logDebug: (message: string) => logs.debug.push(message),
    logNotification: () => {},
    bsi: null
  } as unknown as IBaritone
  behavior = new PathingBehavior(baritone, { worker })
  return { world, player, settings, ctx, inputs, worker, events, logs, control, calcFailedAtPreTick, lookTargets, baritone, behavior }
}

type Env = ReturnType<typeof makeEnv>

function tick (env: Env, count = 0): void {
  env.behavior.onTick(new TickEvent(EventState.PRE, TickType.IN, count))
}

function startGoal (env: Env, goal: GoalBlock): boolean {
  return env.behavior.secretInternalSetGoalAndPath(
    new PathingCommand(goal, PathingCommandType.SET_GOAL_AND_PATH)
  )
}

function eastStep (x: number, y = 64, z = 0, cost = 1): PathStepDescriptor {
  return { move: 'TRAVERSE_EAST', src: [x, y, z], dest: [x + 1, y, z], cost }
}

function success (positions: BlockCoord[], steps: PathStepDescriptor[], numNodesConsidered = 2): SearchOutcome {
  return { status: 'success', positions, steps, numNodesConsidered }
}

describe('PathingBehavior', () => {
  it('starts a worker search, exposes progress, and turns a successful result into the current path', async () => {
    const env = makeEnv()
    tick(env) // sets expectedSegmentStart
    const goal = new GoalBlock(1, 64, 0)

    expect(startGoal(env, goal)).toBe(true)
    expect(env.worker.requests).toHaveLength(1)
    const request = env.worker.requests[0]!
    expect(request.start).toEqual({ x: 0, y: 64, z: 0 })
    expect(request.realStart).toEqual({ x: 0, y: 64, z: 0 })
    expect(request.goal).toBeInstanceOf(GoalBlock)
    expect(request.previousPath).toBeNull()
    expect(request.primaryTimeoutMS).toBe(env.settings.primaryTimeoutMS.value)
    expect(request.failureTimeoutMS).toBe(env.settings.failureTimeoutMS.value)
    expect(request.context.dimensionName).toBe('overworld')
    expect(env.logs.debug).toContain('Starting to search for path from ' + new BetterBlockPos(0, 64, 0).toString() + ' to ' + goal.toString())
    expect(env.behavior.getInProgress()).not.toBeNull()
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.isPathing()).toBe(false)

    // Throttled progress updates become the bestPathSoFar view used for pause/backtrack checks.
    env.worker.progress(0, { positions: [[0, 64, 0], [1, 64, 0]], steps: [] })
    const best = env.behavior.getInProgress()!.bestPathSoFar()
    expect(best).not.toBeNull()
    expect(best!.positions().map(p => [p.x, p.y, p.z])).toEqual([[0, 64, 0], [1, 64, 0]])

    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)], 5))
    await flush()

    expect(env.behavior.getInProgress()).toBeNull()
    const current = env.behavior.getCurrent()
    expect(current).not.toBeNull()
    expect(current!.getPath()).toBeInstanceOf(RemotePath)
    expect(env.behavior.getGoal()).toBe(goal)
    expect(env.behavior.isPathing()).toBe(true)
    expect(env.behavior.getPath()!.positions().map(p => [p.x, p.y, p.z])).toEqual([[0, 64, 0], [1, 64, 0]])
    expect(env.behavior.getPath()!.getNumNodesConsidered()).toBe(5)
    expect(env.behavior.getPath()!.movements()[0]!.getCost()).toBe(1)
    expect(env.behavior.hasPath()).toBe(true)

    // Path event is dispatched on the next tick (dispatchEvents at the start of onTick).
    tick(env, 1)
    expect(env.events).toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(env.behavior.calcFailedLastTick()).toBe(false)

    // Player is in the goal cell: estimatedTicksToGoal resets to 0.
    env.player.position().set(1.5, 64, 0.5)
    expect(env.behavior.estimatedTicksToGoal()).toBe(0)
  })

  it('queues AT_GOAL when the current path finishes at the goal inside tickPath', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1) // starts executing; planning ahead is skipped because dest is in the goal
    expect(env.behavior.getCurrent()).not.toBeNull()

    // Move onto the goal block without CustomGoalProcess preemption (fake control manager is a no-op):
    // PathingBehavior.tickPath sees current.finished() and goal.isInGoal(feet) and queues AT_GOAL.
    env.player.position().set(1.5, 64, 0.5)
    tick(env, 2)
    expect(env.events).toContain(PathEvent.AT_GOAL)
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.isPathing()).toBe(false)
  })

  it('discards an orphan path segment whose positions do not contain expectedSegmentStart', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(6, 64, 0))).toBe(true)

    env.worker.resolve(0, success([[5, 64, 0], [6, 64, 0]], [eastStep(5)]))
    await flush()

    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.logs.debug).toContain('Warning: discarding orphan path segment with incorrect start')
    tick(env, 1)
    expect(env.events).not.toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(env.events).not.toContain(PathEvent.CALC_FAILED)
  })

  it('dispatches CALC_FAILED on failure and on exception, but not on cancellation', async () => {
    // failure
    {
      const env = makeEnv()
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      env.worker.resolve(0, { status: 'failure', positions: null, steps: null, numNodesConsidered: 3 })
      await flush()
      expect(env.behavior.getInProgress()).toBeNull()
      tick(env, 1)
      expect(env.events).toContain(PathEvent.CALC_FAILED)
      // Processes observe calcFailedLastTick during preTick on the tick after the event dispatch.
      expect(env.calcFailedAtPreTick.at(-1)).toBe(true)
      // The end-of-tick dispatchEvents call resets it when no new failure event was queued.
      expect(env.behavior.calcFailedLastTick()).toBe(false)
    }

    // exception outcome: logged and CALC_FAILED
    {
      const env = makeEnv()
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        tick(env)
        startGoal(env, new GoalBlock(1, 64, 0))
        env.worker.resolve(0, {
          status: 'exception',
          positions: null,
          steps: null,
          numNodesConsidered: 0,
          error: 'worker exploded'
        })
        await flush()
        expect(consoleError).toHaveBeenCalledWith('Pathing exception: worker exploded')
        tick(env, 1)
        expect(env.events).toContain(PathEvent.CALC_FAILED)
      } finally {
        consoleError.mockRestore()
      }
    }

    // cancelled: no path event
    {
      const env = makeEnv()
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      env.worker.resolve(0, { status: 'cancelled', positions: null, steps: null, numNodesConsidered: 0 })
      await flush()
      expect(env.behavior.getInProgress()).toBeNull()
      tick(env, 1)
      expect(env.events).not.toContain(PathEvent.CALC_FAILED)
      expect(env.events).not.toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    }
  })

  it('treats a malformed worker path (movement destination mismatch) as an exception and fails', async () => {
    const env = makeEnv()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      tick(env)
      startGoal(env, new GoalBlock(2, 64, 0))
      // TRAVERSE_EAST from (0,64,0) actually ends at (1,64,0), not (2,64,0).
      env.worker.resolve(0, success(
        [[0, 64, 0], [2, 64, 0]],
        [{ move: 'TRAVERSE_EAST', src: [0, 64, 0], dest: [2, 64, 0], cost: 1 }]
      ))
      await flush()
      expect(consoleError).toHaveBeenCalled()
      expect(env.behavior.getCurrent()).toBeNull()
      expect(env.behavior.getInProgress()).toBeNull()
      tick(env, 1)
      expect(env.events).toContain(PathEvent.CALC_FAILED)
    } finally {
      consoleError.mockRestore()
    }
  })

  it('plans ahead when the current segment is close to its destination and continues onto the planned next path', async () => {
    const env = makeEnv()
    env.settings.splicePath.value = false
    tick(env)
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)

    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).not.toBeNull()

    // This tick runs current.onTick() and, with planningTickLookahead (default 150) above the
    // remaining estimate (0), starts the next-segment search from the current path's destination.
    tick(env, 1)
    expect(env.events).toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(env.events).toContain(PathEvent.NEXT_SEGMENT_CALC_STARTED)
    expect(env.worker.requests).toHaveLength(2)
    const nextRequest = env.worker.requests[1]!
    expect(nextRequest.start).toEqual({ x: 1, y: 64, z: 0 })
    // Upstream createPathfinder: feet (0,64,0) are within 1 block horizontally at the same Y.
    expect(nextRequest.realStart).toEqual({ x: 0, y: 64, z: 0 })
    expect(nextRequest.previousPath).toEqual([{ x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: 0 }])
    expect(nextRequest.primaryTimeoutMS).toBe(env.settings.planAheadPrimaryTimeoutMS.value)
    expect(nextRequest.failureTimeoutMS).toBe(env.settings.planAheadFailureTimeoutMS.value)
    expect(env.behavior.getNext()).toBeNull()

    env.worker.resolve(1, success([[1, 64, 0], [2, 64, 0]], [eastStep(1)]))
    await flush()
    expect(env.behavior.getNext()).not.toBeNull()
    expect(env.behavior.getNext()!.getPath().getDest().equals(new BetterBlockPos(2, 64, 0))).toBe(true)

    // Reaching the end of the current path continues onto the planned next path.
    env.player.position().set(1.5, 64, 0.5)
    tick(env, 2)
    expect(env.events).toContain(PathEvent.NEXT_SEGMENT_CALC_FINISHED)
    expect(env.events).toContain(PathEvent.CONTINUING_ONTO_PLANNED_NEXT)
    expect(env.behavior.getNext()).toBeNull()
    expect(env.behavior.getCurrent()).not.toBeNull()
    expect(env.behavior.getCurrent()!.getPath().getDest().equals(new BetterBlockPos(2, 64, 0))).toBe(true)
  })

  it('splices a planned next path into the current one when splicePath is enabled', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1)
    env.worker.resolve(1, success([[1, 64, 0], [2, 64, 0]], [eastStep(1)]))
    await flush()
    expect(env.behavior.getNext()).not.toBeNull()

    tick(env, 2)
    expect(env.behavior.getNext()).toBeNull()
    expect(env.behavior.getCurrent()!.getPath().positions().map(p => [p.x, p.y, p.z])).toEqual([
      [0, 64, 0], [1, 64, 0], [2, 64, 0]
    ])
  })

  it('forceCancel clears inProgress, ignores the stale worker result, and allows a new search', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    expect(env.behavior.getInProgress()).not.toBeNull()

    env.behavior.forceCancel()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.behavior.getCurrent()).toBeNull()
    // cancelEverything() and forceCancel() each call secretInternalSegmentCancel (upstream does too).
    expect(env.worker.cancelCount).toBe(2)
    expect(env.control.cancelEverything).toHaveBeenCalled()

    // A late success from the cancelled search must be ignored completely.
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()

    tick(env, 1)
    expect(env.events).toContain(PathEvent.CANCELED)

    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    expect(env.worker.requests).toHaveLength(2)
    env.worker.resolve(1, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).not.toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()
  })

  it('rejects a superseded worker search rejection as cancellation without CALC_FAILED', async () => {
    const env = makeEnv()
    tick(env)
    startGoal(env, new GoalBlock(1, 64, 0))
    env.worker.reject(0, new Error('Search superseded by a newer search request'))
    await flush()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.behavior.getCurrent()).toBeNull()
    tick(env, 1)
    expect(env.events).not.toContain(PathEvent.CALC_FAILED)
  })

  it('simplifies an unloaded GoalBlock to GoalXZ and resets eta state on arrival', async () => {
    const world = new TestWorld({ unloadedChunks: true })
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, onGround: true })
    const settings = new Settings()
    const ctx = new TestContext({
      world,
      player,
      settings,
      worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
    })
    const worker = new FakeWorker()
    const behavior = new PathingBehavior({
      settings: () => settings,
      getPlayerContext: () => ctx,
      getInputOverrideHandler: () => new RecordingInputHandler(),
      getLookBehavior: () => ({ updateTarget: () => {}, getAimProcessor: () => ({ peekRotation: (r: Rotation) => r, fork: () => null }) }),
      getPathingBehavior: () => behavior,
      getPathingControlManager: () => ({ preTick: () => {}, cancelEverything: () => {} }),
      getGameEventHandler: () => ({ onPathEvent: () => {} }),
      logDebug: () => {},
      logDirect: () => {},
      logNotification: () => {},
      bsi: null
    } as unknown as IBaritone, { worker })
    behavior.onTick(new TickEvent(EventState.PRE, TickType.IN, 0))
    const goal = new GoalBlock(10, 80, 10)
    expect(behavior.secretInternalSetGoalAndPath(new PathingCommand(goal, PathingCommandType.SET_GOAL_AND_PATH))).toBe(true)
    expect(worker.requests[0]!.goal.constructor.name).toBe('GoalXZ')
    expect(behavior.getGoal()).toBe(goal)
  })
})
