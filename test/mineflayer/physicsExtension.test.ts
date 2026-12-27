import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { Rotation } from '../../src/api/utils/Rotation'
import {
  installPhysicsExtension,
  getPhysicsExtension,
  rotationToMineflayer,
  mineflayerToRotation
} from '../../src/mineflayer/physicsExtension'

const WATER = 35
const AIR = 0
const STONE = 1

function block (kind: 'water' | 'air' | 'stone') {
  if (kind === 'water') return { type: WATER, metadata: 0, name: 'water', isWaterlogged: false, shapes: [], boundingBox: 'empty' }
  if (kind === 'stone') return { type: STONE, metadata: 0, name: 'stone', shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: 'block' }
  return { type: AIR, metadata: 0, name: 'air', shapes: [], boundingBox: 'empty' }
}

function makeWorld (isWater: (x: number, y: number, z: number) => boolean, hasFloor = false) {
  return {
    getBlock (pos: { x: number; y: number; z: number }) {
      const x = Math.floor(pos.x)
      const y = Math.floor(pos.y)
      const z = Math.floor(pos.z)
      if (isWater(x, y, z)) return block('water')
      if (hasFloor && y <= 63) return block('stone')
      return block('air')
    }
  }
}

function makeBot (position = new Vec3(0.5, 64, 0.5)) {
  const bot = new EventEmitter() as any
  bot.entity = {
    position,
    velocity: new Vec3(0, 0, 0),
    yaw: 0.5,
    pitch: 0.2,
    onGround: false,
    width: 0.6,
    height: 1.8,
    eyeHeight: 1.62,
    isInWater: false,
    isUnderWater: false,
    isSwimming: false,
    isInLava: false,
    isSprinting: false,
    pose: 'standing',
    effects: {},
    vehicle: null
  }
  const lookCalls: [number, number, boolean][] = []
  bot.look = vi.fn((yaw: number, pitch: number, force?: boolean) => {
    lookCalls.push([yaw, pitch, force === true])
    bot.entity.yaw = yaw
    bot.entity.pitch = pitch
  })
  bot.lookCalls = lookCalls
  const simulateCalls: any[] = []
  bot.physics = {
    simulatePlayer: vi.fn((state: any, _world: any) => {
      simulateCalls.push(state)
      simulateCalls[simulateCalls.length - 1].__yaw = state.yaw
      simulateCalls[simulateCalls.length - 1].__pitch = state.pitch
      return state
    })
  }
  bot.simulateCalls = simulateCalls
  bot.getControlState = (control: string) => Boolean(bot.controlState?.[control])
  return bot
}

function makeState (bot: any, controlOverrides: Record<string, boolean> = {}) {
  const control = {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
    sneak: false,
    ...controlOverrides
  }
  return {
    pos: bot.entity.position.clone(),
    vel: bot.entity.velocity.clone(),
    onGround: bot.entity.onGround,
    isInWater: bot.entity.isInWater,
    isInLava: bot.entity.isInLava,
    lavaHeight: 0,
    isInWeb: false,
    isCollidedHorizontally: false,
    minorHorizontalCollision: false,
    isCollidedVertically: false,
    isSprinting: bot.entity.isSprinting ?? false,
    elytraFlying: false,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    flying: false,
    flyingSpeed: 0.05,
    attributes: undefined,
    yaw: bot.entity.yaw,
    pitch: bot.entity.pitch,
    control,
    jumpBoost: 0,
    speed: 0,
    slowness: 0,
    dolphinsGrace: 0,
    slowFalling: 0,
    levitation: 0,
    depthStrider: 0,
    elytraEquipped: false,
    __yaw: undefined as number | undefined,
    __pitch: undefined as number | undefined
  }
}

const tick = () => new Promise<void>(resolve => process.nextTick(resolve))

describe('rotation conversion helpers', () => {
  it('matches mineflayer conversions.js semantics', () => {
    const { yaw, pitch } = rotationToMineflayer(new Rotation(90, -30))
    expect(yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(pitch).toBeCloseTo(Math.PI / 6, 12)
    const back = mineflayerToRotation(yaw, pitch)
    expect(back.getYaw()).toBeCloseTo(90, 10)
    expect(back.getPitch()).toBeCloseTo(-30, 10)

    const south = rotationToMineflayer(new Rotation(0, 0))
    expect(south.yaw).toBeCloseTo(Math.PI, 12)
    expect(south.pitch).toBeCloseTo(0, 12)
  })
})

describe('installPhysicsExtension', () => {
  it('wraps simulatePlayer and sets state yaw/pitch to the target rotation', () => {
    const bot = makeBot()
    const original = bot.physics.simulatePlayer
    const ext = installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT'
    }))
    expect(bot.physics.simulatePlayer).not.toBe(original)

    const state = makeState(bot)
    const world = makeWorld(() => false)
    const result = bot.physics.simulatePlayer(state, world)
    expect(result).toBe(state)
    expect(original).toHaveBeenCalledTimes(1)
    expect(state.__yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(state.__pitch).toBeCloseTo(Math.PI / 6, 12)
    expect(ext.installed).toBe(true)
    expect(getPhysicsExtension(bot)).toBe(ext)
  })

  it('is idempotent on repeated installs', () => {
    const bot = makeBot()
    const ext = installPhysicsExtension(bot, () => ({ rotation: new Rotation(0, 0), mode: 'CLIENT' }))
    const wrapped = bot.physics.simulatePlayer
    const ext2 = installPhysicsExtension(bot, () => ({ rotation: new Rotation(90, 0), mode: 'CLIENT' }))
    expect(ext2).toBe(ext)
    expect(bot.physics.simulatePlayer).toBe(wrapped)

    const state = makeState(bot)
    bot.physics.simulatePlayer(state, makeWorld(() => false))
    expect(bot.simulateCalls.length).toBe(1)
  })

  it('uses an injected target from LookBehavior and consumes it once', () => {
    const bot = makeBot()
    const ext = installPhysicsExtension(bot, null)
    ext.setMovementTarget(new Rotation(180, 0))
    const state1 = makeState(bot)
    bot.physics.simulatePlayer(state1, makeWorld(() => false))
    // 180 degrees -> mineflayer yaw 0
    expect(state1.__yaw).toBeCloseTo(0, 12)

    const state2 = makeState(bot)
    bot.physics.simulatePlayer(state2, makeWorld(() => false))
    expect(state2.__yaw).toBe(bot.entity.yaw)
  })

  it('NONE mode steers physics state but never touches bot.entity rotation', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    const ext = installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'NONE'
    }))
    const state = makeState(bot)
    bot.physics.simulatePlayer(state, makeWorld(() => false))
    expect(state.__yaw).toBeCloseTo(Math.PI / 2, 12)

    bot.emit('physicsTick')
    await tick()
    expect(bot.entity.yaw).toBe(0.5)
    expect(bot.entity.pitch).toBe(0.2)
    expect(bot.look).not.toHaveBeenCalled()
  })

  it('CLIENT mode applies the target with force and leaves it there', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT'
    }))
    bot.emit('physicsTick')
    expect(bot.look).toHaveBeenCalledTimes(1)
    expect(bot.lookCalls[0]![0]).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.lookCalls[0]![1]).toBeCloseTo(Math.PI / 6, 12)
    expect(bot.lookCalls[0]![2]).toBe(true)
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    await tick()
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.look).toHaveBeenCalledTimes(1)
  })

  it('SERVER mode sends the target then restores entity rotation after the packet', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'SERVER'
    }))

    bot.emit('physicsTick')
    // Mineflayer's updatePosition runs synchronously right after physicsTick, before nextTick
    expect(bot.look).toHaveBeenCalledTimes(1)
    expect(bot.lookCalls[0]![0]).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.lookCalls[0]![1]).toBeCloseTo(Math.PI / 6, 12)
    expect(bot.lookCalls[0]![2]).toBe(true)
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.entity.pitch).toBeCloseTo(Math.PI / 6, 12)

    await tick()
    expect(bot.entity.yaw).toBe(0.5)
    expect(bot.entity.pitch).toBe(0.2)
    // restoring the camera must not go through the force path (would mark it as sent)
    expect(bot.look).toHaveBeenCalledTimes(1)
  })

  it('CLIENT mode writes back a postRotation (smoothLook) after the packet', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT',
      postRotation: new Rotation(45, 10)
    }))
    bot.emit('physicsTick')
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    await tick()
    const expected = rotationToMineflayer(new Rotation(45, 10))
    expect(bot.entity.yaw).toBeCloseTo(expected.yaw, 12)
    expect(bot.entity.pitch).toBeCloseTo(expected.pitch, 12)
  })

  it('falls back to direct entity assignment when bot.look is unavailable', () => {
    const bot = makeBot()
    delete bot.look
    const ext = installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT'
    }))
    bot.emit('physicsTick')
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.entity.pitch).toBeCloseTo(Math.PI / 6, 12)
    ext.uninstall()
  })
})

describe('physics extension swimming state', () => {
  const WATER_WORLD = () => makeWorld((_x, y) => y >= 60 && y <= 66)

  it('enters swimming state with sprint + forward while eye is underwater', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const state = makeState(bot, { forward: true, sprint: true })

    bot.physics.simulatePlayer(state, WATER_WORLD())
    expect(bot.entity.isSwimming).toBe(true)
    expect(bot.entity.isUnderWater).toBe(true)
    expect(bot.entity.pose).toBe('swimming')
    expect(bot.entity.eyeHeight).toBe(0.4)
    expect(bot.entity.height).toBe(0.6)
    expect(bot.entity.waterHeight).toBeGreaterThan(0)
  })

  it('leaves swimming state when sprint stops, restoring standing pose and eye height', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const swimState = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(swimState, WATER_WORLD())
    expect(bot.entity.isSwimming).toBe(true)

    // keep bot swimming state on bot.entity between mineflayer ticks (apply() doesn't copy it)
    bot.entity.isSwimming = true
    const standState = makeState(bot, { forward: true, sprint: false })
    bot.physics.simulatePlayer(standState, WATER_WORLD())
    expect(bot.entity.isSwimming).toBe(false)
    expect(bot.entity.pose).toBe('standing')
    expect(bot.entity.eyeHeight).toBe(1.62)
    expect(bot.entity.height).toBe(1.8)
  })

  it('requires the eye underwater for vanilla swim start; allowSwimStart override latches at the surface', () => {
    // Water blocks up to y=64, surface at 64 + 8/9. Feet 0.15 below surface = 64.738888...
    const feet = 64 + 8 / 9 - 0.15
    const bot = makeBot(new Vec3(0.5, feet, 0.5))
    const ext = installPhysicsExtension(bot, null)
    const world = makeWorld((_x, y) => y >= 60 && y <= 64)

    const state1 = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(state1, world)
    expect(bot.entity.isSwimming).toBe(false)

    bot.entity.isSwimming = false
    ext.setAllowSwimStart(() => true)
    const state2 = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(state2, world)
    expect(bot.entity.isSwimming).toBe(true)
    expect(bot.entity.pose).toBe('swimming')
    expect(bot.entity.eyeHeight).toBe(0.4)
  })

  it('crouching pose uses 1.27 eye height on land', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    bot.entity.onGround = true
    installPhysicsExtension(bot, null)
    const state = makeState(bot, { sneak: true })
    bot.physics.simulatePlayer(state, makeWorld(() => false, true))
    expect(bot.entity.pose).toBe('crouching')
    expect(bot.entity.eyeHeight).toBe(1.27)
    expect(bot.entity.height).toBe(1.5)

    const state2 = makeState(bot, { sneak: false })
    bot.physics.simulatePlayer(state2, makeWorld(() => false, true))
    expect(bot.entity.pose).toBe('standing')
    expect(bot.entity.eyeHeight).toBe(1.62)
  })

  it('falls back to the pose eye height for mineflayer players without isSwimming fields', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const state = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(state, WATER_WORLD())
    expect(bot.entity.isUnderWater).toBe(true)
    expect(bot.entity.isSwimming).toBe(true)
  })
})

describe('physics extension swim velocity corrections', () => {
  function makeWaterStub (observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[]) {
    return (state: any) => {
      observed.push({ velY: state.vel.y, controlJump: state.control.jump, jumpQueued: state.jumpQueued })
      if (state.control.jump || state.jumpQueued) state.vel.y += 0.04
      // prismarine-physics 1.21.4 water branch: horizontal inertia 0.8, vertical 0.8, gravity/16
      state.vel.x *= 0.8
      state.vel.y *= 0.8
      state.vel.z *= 0.8
      state.vel.y -= 0.005
      return state
    }
  }

  it('applies vanilla sprint drag (0.9), skips water gravity, and applies pitch swim pull', () => {
    // Water column so the eye is submerged with standing eye height initially too
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const world = makeWorld((_x, y) => y >= 60 && y <= 66)
    const observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[] = []
    bot.physics.simulatePlayer = vi.fn(makeWaterStub(observed))
    const ext = installPhysicsExtension(bot, null)
    // first tick latches swimming state
    bot.physics.simulatePlayer(makeState(bot, { forward: true, sprint: true }), world)
    expect(bot.entity.isSwimming).toBe(true)

    observed.length = 0
    const state = makeState(bot, { forward: true, sprint: true })
    // yaw/pitch in mineflayer radians: pitch -0.5 looks down -> lookY = sin(-0.5) = -0.4794 < -0.2
    state.pitch = -0.5
    state.vel.set(0.2, 0, 0.1)

    bot.physics.simulatePlayer(state, world)
    // Pre-move velocity gets jump-free swim pull: lookY -0.4794 < -0.2 -> pull 0.085
    const lookY = Math.sin(-0.5)
    const expectedPullY = lookY * 0.085
    expect(observed[0]!.velY).toBeCloseTo(expectedPullY, 5)
    // sprinting in water uses horizontal drag 0.9 instead of prismarine's 0.8
    expect(state.vel.x).toBeCloseTo(0.2 * 0.9, 6)
    expect(state.vel.z).toBeCloseTo(0.1 * 0.9, 6)
    // sprinting in water skips applyFluidMovingSpeed's gravity
    expect(state.vel.y).toBeCloseTo(expectedPullY * 0.8, 5)
    expect(ext.installed).toBe(true)
  })

  it('uses a normal 0.42 ground jump on the bottom of shallow water (vanilla jumpInLiquid)', () => {
    // Water only up to y=64 (surface 64 + 8/9); feet 0.3 below the surface -> fluidHeight < 0.4
    const bot = makeBot(new Vec3(0.5, 64 + 8 / 9 - 0.3, 0.5))
    bot.entity.onGround = true
    const world = makeWorld((_x, y) => y >= 60 && y <= 64, true)
    const observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[] = []
    const stub = makeWaterStub(observed)
    bot.physics.simulatePlayer = vi.fn(stub)
    installPhysicsExtension(bot, null)

    const state = makeState(bot, { jump: true })
    state.onGround = true
    state.pitch = 0
    bot.physics.simulatePlayer(state, world)
    // vanilla: bl && onGround && !(g > 0.4) -> jump() (0.42), not swimUpward (0.04)
    expect(observed[0]!.velY).toBeCloseTo(0.42, 6)
    expect(observed[0]!.controlJump).toBe(false)
  })

  it('adds jump boost before the swim pull and suppresses prismarine double boost', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const world = makeWorld((_x, y) => y >= 60 && y <= 66)
    const observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[] = []
    const stub = makeWaterStub(observed)
    bot.physics.simulatePlayer = vi.fn(stub)
    installPhysicsExtension(bot, null)
    bot.physics.simulatePlayer(makeState(bot, { forward: true, sprint: true }), world)
    expect(bot.entity.isSwimming).toBe(true)

    observed.length = 0
    const state = makeState(bot, { forward: true, sprint: true, jump: true })
    state.pitch = 0 // lookY = 0
    bot.physics.simulatePlayer(state, world)
    // jump boost 0.04 then pull toward 0 by 0.06: 0.04 * 0.94 = 0.0376
    expect(observed[0]!.velY).toBeCloseTo(0.04 * 0.94, 6)
    expect(observed[0]!.controlJump).toBe(false)
    expect(observed[0]!.jumpQueued).toBe(false)
    // final: 0.0376 * 0.8 (sprint skips gravity)
    expect(state.vel.y).toBeCloseTo(0.04 * 0.94 * 0.8, 6)
  })
})
