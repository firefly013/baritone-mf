import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../src/api/Settings'
import { PlayerUpdateEvent } from '../../src/api/event/events/PlayerUpdateEvent'
import type { TickEvent } from '../../src/api/event/events/TickEvent'
import { installTickDriver } from '../../src/mineflayer/tickDriver'
import { getPhysicsExtension } from '../../src/mineflayer/physicsExtension'
import type { LookEntityOutput } from '../../src/behavior/LookBehavior'

const tick = () => new Promise<void>(resolve => process.nextTick(resolve))

function createFakeWorld () {
  return {
    getBlock (pos: Vec3) {
      const y = Math.floor(pos.y)
      const water = y >= 60 && y <= 64
      return {
        type: water ? 35 : 0,
        metadata: 0,
        name: water ? 'water' : 'air',
        isWaterlogged: false,
        shapes: [],
        boundingBox: 'empty'
      }
    }
  }
}

function makeSimState (bot: any) {
  return {
    pos: bot.entity.position.clone(),
    vel: new Vec3(0, 0, 0),
    onGround: false,
    isInWater: false,
    isInLava: false,
    isSprinting: false,
    elytraFlying: false,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    flying: false,
    yaw: bot.entity.yaw,
    pitch: bot.entity.pitch,
    control: { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false },
    slowFalling: 0,
    dolphinsGrace: 0,
    depthStrider: 0
  }
}

function createHarness () {
  const events: string[] = []
  const settings = new Settings()
  settings.allowSwimming.value = true

  const listeners: Array<{ onTick?(e: TickEvent): void; onPlayerUpdate?(e: PlayerUpdateEvent): void }> = []
  const gameEventHandler = {
    registerEventListener (l: { onTick?(e: TickEvent): void; onPlayerUpdate?(e: PlayerUpdateEvent): void }) {
      listeners.push(l)
    },
    onTick (e: TickEvent): void {
      events.push('dispatch')
      for (const l of [...listeners]) {
        l.onTick?.(e)
      }
    },
    onPlayerUpdate (e: PlayerUpdateEvent): void {
      events.push(`playerUpdate:${e.getState()}`)
      for (const l of [...listeners]) {
        l.onPlayerUpdate?.(e)
      }
    }
  }

  let pathing = true
  let attachedExtension: LookEntityOutput | null = null
  const lookBehavior = {
    onTick (_e: TickEvent): void { events.push('look.onTick') },
    onPlayerUpdate (e: PlayerUpdateEvent): void { events.push(`look.onPlayerUpdate:${e.getState()}`) },
    attachPhysicsExtension (output: LookEntityOutput | null): void { attachedExtension = output }
  }
  const inputOverrideHandler = {
    onTick (_e: TickEvent): void { events.push('input.onTick') }
  }

  const controlManager = {
    registerProcess: vi.fn(),
    mostRecentInControl: () => null,
    mostRecentCommand: () => null,
    preTick (): void { events.push('preTick') },
    postTick (): void { events.push('postTick') }
  }
  const originalPreTick = controlManager.preTick

  const pathingBehavior = {
    isPathing: () => pathing,
    onTick (_e: TickEvent): void {
      events.push('pathing.onTick')
      // Upstream PathingBehavior.onTick calls preTick itself; tickDriver must not run it twice.
      controlManager.preTick()
    }
  }

  const baritone = {
    bsi: 'present' as unknown,
    getGameEventHandler: () => gameEventHandler,
    getPlayerContext: () => ({}) as any,
    getPathingBehavior: () => pathingBehavior,
    getLookBehavior: () => lookBehavior,
    getInputOverrideHandler: () => inputOverrideHandler,
    getPathingControlManager: () => controlManager,
    settings: () => settings
  }

  listeners.push(lookBehavior, pathingBehavior, inputOverrideHandler)

  const bot = new EventEmitter() as any
  bot.entity = {
    position: new Vec3(0.5, 64 + 8 / 9 - 0.15, 0.5),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    onGround: false,
    isSwimming: false,
    isUnderWater: false,
    isInWater: false,
    height: 1.8,
    eyeHeight: 1.62,
    pose: 'standing'
  }
  bot.physics = { simulatePlayer: vi.fn((state: any) => state) }
  bot.look = vi.fn()
  return {
    events,
    settings,
    gameEventHandler,
    lookBehavior,
    inputOverrideHandler,
    controlManager,
    originalPreTick,
    pathingBehavior,
    baritone,
    bot,
    getAttachedExtension: () => attachedExtension,
    setPathing: (value: boolean) => { pathing = value }
  }
}

describe('installTickDriver', () => {
  it('drives TickEvent IN -> preTick -> PathingBehavior.onTick -> behaviors -> postTick -> PlayerUpdate PRE/POST', async () => {
    const h = createHarness()
    const handle = installTickDriver(h.baritone as any, h.bot)

    h.bot.emit('physicsTick')
    expect(h.events).toEqual([
      'preTick',
      'dispatch',
      'look.onTick',
      'pathing.onTick',
      'input.onTick',
      'postTick',
      'playerUpdate:PRE',
      'look.onPlayerUpdate:PRE'
    ])
    // POST is deferred until after mineflayer's updatePosition has sent this tick's packet
    expect(h.events.some(e => e === 'playerUpdate:POST')).toBe(false)
    await tick()
    expect(h.events.slice(-2)).toEqual(['playerUpdate:POST', 'look.onPlayerUpdate:POST'])
    // end-of-tick cleanup clears the BlockStateInterface
    expect(h.baritone.bsi).toBeNull()
    handle.uninstall()
  })

  it('wires LookBehavior and the swim-start override into the physics extension', () => {
    const h = createHarness()
    const handle = installTickDriver(h.baritone as any, h.bot)

    const ext = getPhysicsExtension(h.bot)
    expect(ext).toBeDefined()
    expect(h.getAttachedExtension()).toBe(ext)
    expect(h.bot.physics.simulatePlayer).not.toBe(undefined)

    // MixinEntity.allowSwimStart equivalent: pathing + allowSwimming lets a surface swimmer latch
    const state = makeSimState(h.bot)
    h.bot.physics.simulatePlayer(state, createFakeWorld())
    expect(h.bot.entity.isSwimming).toBe(true)
    expect(h.bot.entity.pose).toBe('swimming')

    h.setPathing(false)
    handle.uninstall()
  })

  it('is idempotent and restores the control manager methods on uninstall', () => {
    const h = createHarness()
    const handle1 = installTickDriver(h.baritone as any, h.bot)
    const handle2 = installTickDriver(h.baritone as any, h.bot)
    expect(handle2).toBe(handle1)

    h.bot.emit('physicsTick')
    expect(h.events.filter(e => e === 'preTick')).toEqual(['preTick'])
    expect(h.events.filter(e => e === 'postTick')).toEqual(['postTick'])

    handle1.uninstall()
    expect(h.controlManager.preTick).toBe(h.originalPreTick)
  })
})
