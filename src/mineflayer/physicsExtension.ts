// Runtime physics extension for mineflayer / prismarine-physics 1.11 on Minecraft 1.21.4.
//
// prismarine-physics 1.11 has no swimming state, no swim pose eye height/hitbox, and its water
// travel is missing the 1.21.4 Player.travel swim pull, sprinting water drag (0.9) and the
// sprinting skip of applyFluidMovingSpeed. This module wraps bot.physics.simulatePlayer to:
//   1. steer state.yaw/pitch with Baritone's look target (equivalent to RotationMoveEvent),
//   2. maintain the 1.21.4 swimming flag / pose / eye height / underwater / fluid height fields
//      on bot.entity so Baritone's allowSwimming & waterline code has the same data as vanilla,
//   3. patch the prismarine-physics water travel numbers to the 1.21.4 vanilla ones.
// Vanilla references (Mojang/Yarn 1.21.4):
//   Entity.baseTick / updateWaterState / checkWaterState / updateSubmergedInWaterState /
//   updateSwimming (baritone MixinEntity.allowSwimStart redirects isUnderWater there),
//   Player.updatePlayerPose / getBaseDimensions (POSE_DIMENSIONS eye heights 0.4 / 1.27 / 1.62),
//   Player.travel (swim pitch pull, SWIM_PULL 0.06 / SWIM_PULL_STEEP 0.085 / SWIM_STEEP_LOOK -0.2),
//   LivingEntity.travel water branch (horizontal inertia 0.9 sprinting / 0.8 walking,
//   waterMovementEfficiency) and applyFluidMovingSpeed (no gravity while sprinting),
//   LivingEntity.tickMovement jump-in-fluid (jumpFromGround 0.42 / swimUpward 0.04 / jumping
//   cooldown), and Baritone Movement.java's waterline constants.

import { Vec3 } from 'vec3'
import registryFactory from 'prismarine-registry'
import { Rotation } from '../api/utils/Rotation'
import type { LookEntityOutput } from '../behavior/LookBehavior'

export type LookTargetMode = 'CLIENT' | 'SERVER' | 'NONE'

export interface LookTarget {
  readonly rotation: Rotation
  readonly mode: LookTargetMode
  /** Optional post-packet rotation write-back (e.g. smoothLook average). */
  readonly postRotation?: Rotation | null
}

export type LookTargetProvider = () => LookTarget | null

export interface PhysicsExtension extends LookEntityOutput {
  readonly installed: boolean
  setLookTarget(target: LookTarget | null): void
  getLookTarget(): LookTarget | null
  /** Apply a look target to bot.entity according to Target.Mode, scheduling restore via process.nextTick. */
  applyLookTarget(target: LookTarget | null): void
  applyEntityRotation(yaw: number, pitch: number): void
  setEntityRotationDirect(yaw: number, pitch: number): void
  getEntityRotation(): Rotation
  restoreEntityRotationAfterPacket(yaw: number, pitch: number): void
  setAllowSwimStart(fn: (() => boolean) | null): void
  /**
   * MixinClientPlayerEntity#isKeyDown equivalent: returns the effective sprint key state
   * (PathingBehavior#onPlayerSprintState override) or null to fall back to the real key.
   */
  setSprintKeyOverride(fn: (() => boolean | null) | null): void
  /**
   * Recompute the entity's pose/eye height from the current control state and the last
   * simulated world. Baritone applies forced controls during the physicsTick handler after the
   * physics simulation for that tick; without this refresh, ray traces done later in the same
   * tick (block place/break helpers in process.nextTick) would use the previous tick's sneak
   * eye height while the control-state packet sent to the server describes the new pose.
   */
  syncEntityPoseFromControls(): void
  setAutoApply(enabled: boolean): void
  uninstall(): void
}

interface VecLike {
  x: number
  y: number
  z: number
}

interface BlockLike {
  type?: number
  name?: string
  metadata?: number
  stateId?: number
  isWaterlogged?: boolean
  getProperties?(): Record<string, unknown>
  shapes?: number[][]
  boundingBox?: string
}

interface WorldLike {
  getBlock(pos: Vec3): BlockLike | null
}

interface EntityLike {
  position: Vec3
  velocity: Vec3
  yaw: number
  pitch: number
  onGround: boolean
  width?: number
  height?: number
  eyeHeight?: number
  isInWater?: boolean
  isInLava?: boolean
  isUnderWater?: boolean
  isSwimming?: boolean
  isSprinting?: boolean
  isSneaking?: boolean
  crouching?: boolean
  elytraFlying?: boolean
  pose?: string
  waterHeight?: number
  lavaHeight?: number
  fluidHeight?: { water: number; lava: number }
  vehicle?: unknown
}

export interface PhysicsBotLike {
  entity: EntityLike
  /** Runtime mineflayer physics object (bot type declares PhysicsOptions; accept both). */
  physics?: unknown
  look?(yaw: number, pitch: number, force?: boolean): unknown
  on?(event: string, listener: (...args: any[]) => void): unknown
  removeListener?(event: string, listener: (...args: any[]) => void): unknown
  getControlState?(control: string): boolean
  controlState?: {
    forward?: boolean
    back?: boolean
    left?: boolean
    right?: boolean
    jump?: boolean
    sprint?: boolean
    sneak?: boolean
  }
  vehicle?: unknown
}

interface PhysicsStateLike {
  pos: Vec3
  vel: Vec3
  onGround: boolean
  isInWater?: boolean
  isInLava?: boolean
  isInWeb?: boolean
  isCollidedHorizontally?: boolean
  minorHorizontalCollision?: boolean
  isCollidedVertically?: boolean
  isSprinting?: boolean
  isSwimming?: boolean
  isUnderWater?: boolean
  elytraFlying?: boolean
  jumpTicks?: number
  jumpQueued?: boolean
  fireworkRocketDuration?: number
  flying?: boolean
  yaw: number
  pitch: number
  control?: {
    forward?: boolean
    back?: boolean
    left?: boolean
    right?: boolean
    jump?: boolean
    sprint?: boolean
    sneak?: boolean
  }
  slowFalling?: number
  dolphinsGrace?: number
  depthStrider?: number
  [key: string]: unknown
}

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const TWO_PI = Math.PI * 2

function euclideanMod (value: number, mod: number): number {
  const result = value % mod
  return result < 0 ? result + mod : result
}

/** Minecraft (Baritone) yaw/pitch in degrees -> mineflayer bot.entity radians. */
export function rotationToMineflayer (rotation: Rotation): { yaw: number; pitch: number } {
  const yaw = euclideanMod(Math.PI - rotation.getYaw() * DEG_TO_RAD, TWO_PI)
  const pitch = euclideanMod(-rotation.getPitch() * DEG_TO_RAD + Math.PI, TWO_PI) - Math.PI
  return { yaw, pitch }
}

/** Mineflayer bot.entity radians -> Minecraft (Baritone) yaw/pitch in degrees. */
export function mineflayerToRotation (yaw: number, pitch: number): Rotation {
  const yawDeg = Rotation.normalizeYaw((Math.PI - yaw) * RAD_TO_DEG)
  const pitchDeg = Rotation.clampPitch(-pitch * RAD_TO_DEG)
  return new Rotation(yawDeg, pitchDeg)
}

// Player POSE_DIMENSIONS from vanilla Player.java (1.21.4)
const POSE_DIMENSIONS: Readonly<Record<string, { width: number; height: number; eyeHeight: number }>> = {
  standing: { width: 0.6, height: 1.8, eyeHeight: 1.62 },
  crouching: { width: 0.6, height: 1.5, eyeHeight: 1.27 },
  swimming: { width: 0.6, height: 0.6, eyeHeight: 0.4 },
  fall_flying: { width: 0.6, height: 0.6, eyeHeight: 0.4 },
  spin_attack: { width: 0.6, height: 0.6, eyeHeight: 0.4 },
  sleeping: { width: 0.2, height: 0.2, eyeHeight: 0.2 },
  dying: { width: 0.2, height: 0.2, eyeHeight: 1.62 }
}

function dimensionsForPose (pose: string): { width: number; height: number; eyeHeight: number } {
  return POSE_DIMENSIONS[pose] ?? POSE_DIMENSIONS.standing!
}

interface FluidIds {
  water: number
  lava: number
  waterMinStateId: number
  lavaMinStateId: number
  honey: number
  waterLike: Set<number>
}

let cachedFluidIds: FluidIds | null = null

function getFluidIds (): FluidIds {
  if (cachedFluidIds === null) {
    // Static 1.21.4 table: blocks come from prismarine-registry('1.21.4'), never from bot.registry.
    const registry = registryFactory('1.21.4') as unknown as {
      blocksByName: Record<string, { id: number; minStateId?: number } | undefined>
    }
    const waterLike = new Set<number>()
    for (const name of ['seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column']) {
      const id = registry.blocksByName[name]?.id
      if (id !== undefined) waterLike.add(id)
    }
    cachedFluidIds = {
      water: registry.blocksByName.water?.id ?? 35,
      lava: registry.blocksByName.lava?.id ?? 36,
      waterMinStateId: registry.blocksByName.water?.minStateId ?? 86,
      lavaMinStateId: registry.blocksByName.lava?.minStateId ?? 102,
      honey: registry.blocksByName.honey_block?.id ?? -1,
      waterLike
    }
  }
  return cachedFluidIds
}

function isWaterBlock (block: BlockLike | null | undefined): boolean {
  if (block === null || block === undefined) return false
  if (block.isWaterlogged === true) return true
  const ids = getFluidIds()
  if (typeof block.type === 'number') {
    return block.type === ids.water || ids.waterLike.has(block.type)
  }
  return block.name === 'water' || block.name === 'flowing_water'
}

function isLavaBlock (block: BlockLike | null | undefined): boolean {
  if (block === null || block === undefined) return false
  const ids = getFluidIds()
  if (typeof block.type === 'number') {
    return block.type === ids.lava
  }
  return block.name === 'lava' || block.name === 'flowing_lava'
}

function isFluidBlock (block: BlockLike | null | undefined): boolean {
  return isWaterBlock(block) || isLavaBlock(block)
}

/**
 * The block-state level (0 = source, 1..7 flowing, 8+ falling) for actual water/lava blocks.
 * Other blocks that carry a water fluid state (waterlogged blocks, kelp, seagrass, bubble
 * columns, ...) have no fluid level property; their metadata is a state index / age / etc. and
 * must not be interpreted as a level. Returns null for those blocks.
 */
function fluidBlockLevel (block: BlockLike): number | null {
  const ids = getFluidIds()
  const isWater = block.type === ids.water ||
    (block.type === undefined && (block.name === 'water' || block.name === 'flowing_water'))
  const isLava = block.type === ids.lava ||
    (block.type === undefined && (block.name === 'lava' || block.name === 'flowing_lava'))
  if (!isWater && !isLava) {
    return null
  }
  if (typeof block.getProperties === 'function') {
    const properties = block.getProperties()
    if (properties.level !== undefined) {
      const level = Number(properties.level)
      if (Number.isFinite(level)) return level
    }
  }
  if (typeof block.metadata === 'number') {
    return block.metadata
  }
  if (typeof block.stateId === 'number') {
    const minStateId = isWater ? ids.waterMinStateId : ids.lavaMinStateId
    return Math.max(0, block.stateId - minStateId)
  }
  return 0
}

/**
 * FluidState.getHeight(world, pos): 1.0 when the block above holds the same fluid, otherwise
 * level / 9 for water/lava source & flowing states. Waterlogged blocks and water-like plants
 * (kelp, seagrass, bubble column, ...) are full-source water (8/9, or 1.0 with water above).
 */
function fluidSurfaceHeight (
  world: WorldLike,
  block: BlockLike,
  x: number,
  y: number,
  z: number,
  matcher: (block: BlockLike | null | undefined) => boolean
): number {
  const above = world.getBlock(new Vec3(x, y + 1, z))
  if (matcher(above)) {
    return 1.0
  }
  const level = fluidBlockLevel(block)
  if (level === null) {
    return 8 / 9
  }
  const depth = level >= 8 ? 0 : level
  return (8 - depth) / 9
}

interface FluidScan {
  touching: boolean
  height: number
}

/**
 * Entity.updateMovementInFluid: scan the player box contracted by 0.001, a fluid block counts
 * when its surface is at or above the box bottom; height is surface - box.minY.
 */
function scanFluid (
  world: WorldLike,
  pos: VecLike,
  height: number,
  matcher: (block: BlockLike | null | undefined) => boolean
): FluidScan {
  const halfWidth = 0.3
  const boxMinX = pos.x - halfWidth + 0.001
  const boxMaxX = pos.x + halfWidth - 0.001
  const boxMinY = pos.y + 0.001
  const boxMaxY = pos.y + height - 0.001
  const boxMinZ = pos.z - halfWidth + 0.001
  const boxMaxZ = pos.z + halfWidth - 0.001

  let touching = false
  let fluidHeight = 0
  const cursor = new Vec3(0, 0, 0)
  for (let x = Math.floor(boxMinX); x < Math.ceil(boxMaxX); x++) {
    for (let y = Math.floor(boxMinY); y < Math.ceil(boxMaxY); y++) {
      for (let z = Math.floor(boxMinZ); z < Math.ceil(boxMaxZ); z++) {
        cursor.set(x, y, z)
        const block = world.getBlock(cursor)
        if (!matcher(block)) continue
        const surface = y + fluidSurfaceHeight(world, block!, x, y, z, matcher)
        if (surface >= boxMinY) {
          touching = true
          fluidHeight = Math.max(surface - boxMinY, fluidHeight)
        }
      }
    }
  }
  return { touching, height: fluidHeight }
}

/**
 * Entity.updateSubmergedInWaterState (1.21.4): checks the fluid at
 * d0 = getEyeY() - 0.1111111119389534 (1/9 below the eye) and marks the eye submerged when the
 * block surface at floor(d0) is strictly above d0. isUnderWater is that flag alone (no
 * isInWater conjunction).
 */
const EYE_SUBMERGED_OFFSET = 0.1111111119389534

function isEyeSubmergedInWater (world: WorldLike, pos: VecLike, eyeHeight: number): boolean {
  const eyeY = pos.y + eyeHeight - EYE_SUBMERGED_OFFSET
  const blockX = Math.floor(pos.x)
  const blockY = Math.floor(eyeY)
  const blockZ = Math.floor(pos.z)
  const block = world.getBlock(new Vec3(blockX, blockY, blockZ))
  if (!isWaterBlock(block)) return false
  const surface = blockY + fluidSurfaceHeight(world, block!, blockX, blockY, blockZ, isWaterBlock)
  return surface > eyeY
}

/**
 * LivingEntity.jumpFromGround (as implemented by prismarine-physics before its water override):
 * 0.42 blocks/tick, halved-velocity multiplier on honey (0.4), jump boost effect, sprint impulse.
 */
function applyGroundJump (state: PhysicsStateLike, world: WorldLike, hasWorld: boolean): void {
  let honey = false
  if (hasWorld) {
    const pos = state.pos
    const blockBelow = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y) - 0.5, Math.floor(pos.z)))
    honey = blockBelow !== null && blockBelow !== undefined && blockBelow.type === getFluidIds().honey
  }
  state.vel.y = Math.fround(0.42) * (honey ? 0.4 : 1)
  const jumpBoost = Number(state.jumpBoost ?? 0)
  if (jumpBoost > 0) {
    state.vel.y += 0.1 * jumpBoost
  }
  if (state.isSprinting) {
    const yaw = Math.PI - state.yaw
    state.vel.x -= Math.sin(yaw) * 0.2
    state.vel.z += Math.cos(yaw) * 0.2
  }
}

function blockAtFeetIsWater (world: WorldLike, pos: VecLike): boolean {
  const block = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)))
  return isWaterBlock(block)
}

/**
 * prismarine-physics updateSprinting for 1.21.4 (sneakStopsSprinting=false,
 * sprintSurvivesMinorCollision=true). Used before updateSwimming so the same tick's control
 * inputs can latch swimming, matching Baritone's sprint key behaviour.
 */
function computeSprinting (
  state: PhysicsStateLike,
  control: NonNullable<PhysicsStateLike['control']>
): boolean {
  const hasForwardImpulse = Boolean(control.forward && !control.back)
  let sprinting = Boolean(state.isSprinting)
  if (!control.sprint) {
    return false
  }
  if (!sprinting && control.sprint && hasForwardImpulse && !control.sneak) {
    sprinting = true
  }
  if (sprinting) {
    const collided = Boolean(state.isCollidedHorizontally) && !Boolean(state.minorHorizontalCollision)
    if (!hasForwardImpulse || collided) {
      sprinting = false
    }
  }
  return sprinting
}

function collidesWithPose (world: WorldLike, pos: VecLike, pose: string): boolean {
  const dims = dimensionsForPose(pose)
  const halfWidth = dims.width / 2
  const minX = pos.x - halfWidth + 1e-7
  const maxX = pos.x + halfWidth - 1e-7
  const minY = pos.y + 1e-7
  const maxY = pos.y + dims.height - 1e-7
  const minZ = pos.z - halfWidth + 1e-7
  const maxZ = pos.z + halfWidth - 1e-7
  const cursor = new Vec3(0, 0, 0)
  for (let x = Math.floor(minX); x <= Math.floor(maxX); x++) {
    for (let y = Math.floor(minY); y <= Math.floor(maxY); y++) {
      for (let z = Math.floor(minZ); z <= Math.floor(maxZ); z++) {
        cursor.set(x, y, z)
        const block = world.getBlock(cursor)
        if (block === null || block === undefined || !Array.isArray(block.shapes)) continue
        for (const shape of block.shapes) {
          if (shape.length < 6) continue
          const boxMinX = x + shape[0]!
          const boxMinY = y + shape[1]!
          const boxMinZ = z + shape[2]!
          const boxMaxX = x + shape[3]!
          const boxMaxY = y + shape[4]!
          const boxMaxZ = z + shape[5]!
          if (boxMaxX > minX && boxMinX < maxX && boxMaxY > minY && boxMinY < maxY && boxMaxZ > minZ && boxMinZ < maxZ) {
            return true
          }
        }
      }
    }
  }
  return false
}

/**
 * Player.updatePlayerPose (vanilla 1.21.4): SWIMMING/FALL_FLYING have 0.6x0.6 hitbox and 0.4 eye
 * height, CROUCHING 1.5 height / 1.27 eye height, STANDING 1.8 / 1.62.
 * Note: pose eye heights/fields are exact; prismarine's collision box swap only distinguishes
 * swimming/fall-flying (0.6) from standing/crouching (1.8), so crouching's 1.5 collision box is
 * not applied to movement.
 */
function updatePose (
  world: WorldLike,
  pos: VecLike,
  previousPose: string,
  swimming: boolean,
  fallFlying: boolean,
  sneaking: boolean,
  flying: boolean
): string {
  const canChangeIntoSwimming = !collidesWithPose(world, pos, 'swimming')
  if (!canChangeIntoSwimming) {
    return previousPose
  }
  let pose: string
  if (fallFlying) {
    pose = 'fall_flying'
  } else if (swimming) {
    pose = 'swimming'
  } else if (sneaking && !flying) {
    pose = 'crouching'
  } else {
    pose = 'standing'
  }
  if (pose === 'standing' || pose === 'crouching') {
    if (collidesWithPose(world, pos, pose)) {
      pose = 'crouching'
      if (collidesWithPose(world, pos, 'crouching')) {
        pose = 'swimming'
      }
    }
  }
  return pose
}

interface BotPhysicsLike {
  simulatePlayer(state: PhysicsStateLike, world: WorldLike): PhysicsStateLike
  [key: string]: unknown
}

class PhysicsExtensionImpl implements PhysicsExtension {
  installed = true
  private readonly bot: PhysicsBotLike
  private readonly botPhysics: BotPhysicsLike
  private readonly originalSimulatePlayer: BotPhysicsLike['simulatePlayer']
  private lookTargetProvider: LookTargetProvider | null
  private injectedTarget: LookTarget | null = null
  private pendingMovementRotation: Rotation | null = null
  private allowSwimStart: (() => boolean) | null = null
  private sprintKeyOverride: (() => boolean | null) | null = null
  private lastWorld: WorldLike | null = null
  private autoApply = true
  private readonly physicsTickListener = (): void => {
    if (!this.autoApply) {
      return
    }
    const target = this.injectedTarget ?? this.lookTargetProvider?.() ?? null
    this.applyLookTarget(target)
  }

  constructor (bot: PhysicsBotLike, lookTargetProvider: LookTargetProvider | null) {
    const physics = bot.physics as BotPhysicsLike | undefined
    if (physics === undefined || physics === null || typeof physics.simulatePlayer !== 'function') {
      throw new Error('installPhysicsExtension requires bot.physics.simulatePlayer (is mineflayer physics loaded?)')
    }
    this.bot = bot
    this.botPhysics = physics
    this.lookTargetProvider = lookTargetProvider
    this.originalSimulatePlayer = physics.simulatePlayer
    const self = this
    physics.simulatePlayer = function wrappedSimulatePlayer (state, world) {
      return self.simulatePlayer(state, world)
    }
    if (typeof bot.on === 'function') {
      bot.on('physicsTick', this.physicsTickListener)
    }
  }

  setLookTargetProvider (provider: LookTargetProvider | null): void {
    this.lookTargetProvider = provider
  }

  setLookTarget (target: LookTarget | null): void {
    this.injectedTarget = target
  }

  getLookTarget (): LookTarget | null {
    return this.injectedTarget ?? this.lookTargetProvider?.() ?? null
  }

  setMovementTarget (rotation: Rotation | null): void {
    this.pendingMovementRotation = rotation
  }

  getMovementTarget (): Rotation | null {
    return this.pendingMovementRotation
  }

  setAllowSwimStart (fn: (() => boolean) | null): void {
    this.allowSwimStart = fn
  }

  setSprintKeyOverride (fn: (() => boolean | null) | null): void {
    this.sprintKeyOverride = fn
  }

  syncEntityPoseFromControls (): void {
    if (!this.installed || this.lastWorld === null) {
      return
    }
    const entity = this.bot.entity
    const pos = entity.position
    const sneaking = Boolean(this.bot.getControlState?.('sneak')) ||
      Boolean(this.bot.controlState?.sneak) ||
      Boolean(entity.isSneaking) ||
      Boolean(entity.crouching)
    const flying = Boolean((entity as unknown as { flying?: boolean }).flying)
    const swimming = Boolean(entity.isSwimming)
    const fallFlying = Boolean(entity.elytraFlying) || entity.pose === 'fall_flying'
    const pose = updatePose(
      this.lastWorld,
      pos,
      entity.pose ?? 'standing',
      swimming,
      fallFlying,
      sneaking,
      flying
    )
    const dims = dimensionsForPose(pose)
    entity.pose = pose
    entity.height = dims.height
    entity.width = dims.width
    entity.eyeHeight = dims.eyeHeight
  }

  setAutoApply (enabled: boolean): void {
    this.autoApply = enabled
  }

  /** Applies a target to bot.entity according to Target.Mode, restoring via process.nextTick. */
  applyLookTarget (target: LookTarget | null): void {
    if (target === null || target.mode === 'NONE') {
      return
    }
    const entity = this.bot.entity
    const prevYaw = entity.yaw
    const prevPitch = entity.pitch
    const actual = rotationToMineflayer(target.rotation)
    this.applyEntityRotationMineflayer(actual.yaw, actual.pitch)

    let post: { yaw: number; pitch: number } | null = null
    if (target.mode === 'SERVER') {
      post = { yaw: prevYaw, pitch: prevPitch }
    } else if (target.postRotation !== undefined && target.postRotation !== null) {
      post = rotationToMineflayer(target.postRotation)
    }
    if (post !== null) {
      const restore = post
      process.nextTick(() => {
        if (this.installed) {
          this.setEntityRotationMineflayerDirect(restore.yaw, restore.pitch)
        }
      })
    }
  }

  applyEntityRotation (yaw: number, pitch: number): void {
    const mineflayer = rotationToMineflayer(new Rotation(yaw, pitch))
    this.applyEntityRotationMineflayer(mineflayer.yaw, mineflayer.pitch)
  }

  /** LookEntityOutput: apply a rotation that will be sent with this tick's packet (force path). */
  setEntityRotation (yaw: number, pitch: number): void {
    this.applyEntityRotation(yaw, pitch)
  }

  setEntityRotationDirect (yaw: number, pitch: number): void {
    const mineflayer = rotationToMineflayer(new Rotation(yaw, pitch))
    this.setEntityRotationMineflayerDirect(mineflayer.yaw, mineflayer.pitch)
  }

  restoreEntityRotationAfterPacket (yaw: number, pitch: number): void {
    const mineflayer = rotationToMineflayer(new Rotation(yaw, pitch))
    const restore = mineflayer
    process.nextTick(() => {
      if (this.installed) {
        this.setEntityRotationMineflayerDirect(restore.yaw, restore.pitch)
      }
    })
  }

  getEntityRotation (): Rotation {
    return mineflayerToRotation(this.bot.entity.yaw, this.bot.entity.pitch)
  }

  private applyEntityRotationMineflayer (yaw: number, pitch: number): void {
    if (typeof this.bot.look === 'function') {
      // bot.look(..., force=true) sets lastSentYaw/lastSentPitch synchronously, bypassing
      // mineflayer's per-tick yawSpeed clamp so this tick's packet carries the rotation.
      // The returned promise resolves when the move packet is emitted; nothing awaits it.
      void this.bot.look(yaw, pitch, true)
      return
    }
    this.setEntityRotationMineflayerDirect(yaw, pitch)
  }

  private setEntityRotationMineflayerDirect (yaw: number, pitch: number): void {
    this.bot.entity.yaw = yaw
    this.bot.entity.pitch = pitch
  }

  uninstall (): void {
    if (!this.installed) {
      return
    }
    this.installed = false
    this.botPhysics.simulatePlayer = this.originalSimulatePlayer
    if (typeof this.bot.removeListener === 'function') {
      this.bot.removeListener('physicsTick', this.physicsTickListener)
    }
    if (installedExtensions.get(this.bot) === this) {
      installedExtensions.delete(this.bot)
    }
  }

  private resolveSimulationTarget (): LookTarget | null {
    if (this.pendingMovementRotation !== null) {
      const rotation = this.pendingMovementRotation
      this.pendingMovementRotation = null
      return { rotation, mode: 'CLIENT' }
    }
    if (this.injectedTarget !== null) {
      const target = this.injectedTarget
      this.injectedTarget = null
      return target
    }
    return this.lookTargetProvider?.() ?? null
  }

  private simulatePlayer (state: PhysicsStateLike, world: WorldLike): PhysicsStateLike {
    const bot = this.bot
    const entity = bot.entity

    // 1. Look target -> physics yaw/pitch (equivalent to upstream RotationMoveEvent override)
    const lookTarget = this.resolveSimulationTarget()
    if (lookTarget !== null) {
      const mineflayer = rotationToMineflayer(lookTarget.rotation)
      state.yaw = mineflayer.yaw
      state.pitch = mineflayer.pitch
    }

    const hasWorld = world !== undefined && world !== null && typeof world.getBlock === 'function'
    if (hasWorld) {
      this.lastWorld = world
    }
    const pos = state.pos
    const previousPose = entity.pose ?? 'standing'
    const previousDims = dimensionsForPose(previousPose)
    const previousHeight = entity.height ?? previousDims.height
    const previousEyeHeight = entity.eyeHeight ?? previousDims.eyeHeight

    // 2. Vanilla baseTick: updateWaterState -> updateSubmergedInWaterState -> updateSwimming
    const waterScan: FluidScan = hasWorld
      ? scanFluid(world, pos, previousHeight, isWaterBlock)
      : { touching: Boolean(entity.isInWater), height: entity.waterHeight ?? 0 }
    const lavaScan: FluidScan = hasWorld
      ? scanFluid(world, pos, previousHeight, isLavaBlock)
      : { touching: Boolean(entity.isInLava), height: entity.lavaHeight ?? 0 }
    const touchingWater = waterScan.touching
    const eyeSubmerged = hasWorld
      ? isEyeSubmergedInWater(world, pos, previousEyeHeight)
      : Boolean(entity.isUnderWater)
    const underwater = eyeSubmerged

    // MixinClientPlayerEntity#isKeyDown redirect: while pathing, PathingBehavior answers the
    // sprint key query with PathExecutor#isSprinting; otherwise the real key applies.
    const rawControl = state.control ?? {}
    const sprintOverride = this.sprintKeyOverride?.() ?? null
    const sprintKey = sprintOverride === null ? Boolean(rawControl.sprint) : sprintOverride
    const control = sprintKey === Boolean(rawControl.sprint)
      ? rawControl
      : { ...rawControl, sprint: sprintKey }
    const savedControl = state.control
    let controlChanged = false
    if (sprintOverride !== null) {
      state.control = control
      controlChanged = true
    }
    const sprinting = computeSprinting(state, control)
    state.isSprinting = sprinting

    const hasVehicle = (entity.vehicle !== undefined && entity.vehicle !== null) || (bot.vehicle !== undefined && bot.vehicle !== null)
    const wasSwimming = Boolean(entity.isSwimming)
    const allowSwimStart = this.allowSwimStart?.() === true
    let swimming: boolean
    if (wasSwimming) {
      // Entity.updateSwimming: continue while sprinting and touching water
      swimming = sprinting && touchingWater && !hasVehicle
    } else {
      // MixinEntity.allowSwimStart: Baritone may pretend the eye is under water at the surface
      const submergedForStart = underwater || (allowSwimStart && sprinting && touchingWater)
      const feetWater = hasWorld ? blockAtFeetIsWater(world, pos) : touchingWater
      swimming = sprinting && submergedForStart && !hasVehicle && feetWater
    }
    state.isSwimming = swimming
    state.isUnderWater = underwater

    // 3. Vanilla LivingEntity.tickMovement jump-in-fluid logic, then Player.travel swim pull,
    //    applied before prismarine-physics moves the player. Prismarine always adds the water
    //    jump boost (0.04) even when vanilla would do a normal 0.42 ground jump out of shallow
    //    water, and has no swim pose pitch pull; both are restored here from vanilla 1.21.4.
    const preFlying = Boolean(state.flying)
    const wantsJump = Boolean(control.jump || state.jumpQueued)
    const inFluid = touchingWater || lavaScan.touching
    let suppressedJump = false
    let jumpTicksAfter: number | null = null
    if (wantsJump && !preFlying && inFluid) {
      let cooldown = Number(state.jumpTicks ?? 0)
      if (cooldown > 0) cooldown--
      const g = lavaScan.touching ? lavaScan.height : waterScan.height
      const bl = touchingWater && g > 0.0
      // Entity.getSwimHeight: 0.4 for the player bodies (eye heights 1.62, 1.27, 0.4)
      const swimHeight = previousEyeHeight < 0.4 ? 0.0 : 0.4
      const onGround = Boolean(state.onGround)
      let groundJump = false
      let swimUpward: 'water' | 'lava' | null = null
      if (!bl || (onGround && !(g > swimHeight))) {
        if (!lavaScan.touching || (onGround && !(g > swimHeight))) {
          if ((onGround || (bl && g <= swimHeight)) && cooldown === 0) {
            groundJump = true
            cooldown = 10
          }
        } else {
          swimUpward = 'lava'
        }
      } else {
        swimUpward = 'water'
      }
      if (groundJump) {
        applyGroundJump(state, world, hasWorld)
      } else if (swimUpward !== null) {
        // LivingEntity.swimUpward / jumpInLiquid: vel.y += 0.04
        state.vel.y += 0.04
      }
      // suppress prismarine-physics's water jump boost so it is not added twice
      state.control = { ...control, jump: false }
      controlChanged = true
      state.jumpQueued = false
      suppressedJump = true
      jumpTicksAfter = cooldown
    }
    if (swimming && touchingWater && !preFlying) {
      // Player.travel: pull vertical velocity toward the look vector's y
      const lookY = Math.sin(state.pitch) // mineflayer pitch is negated: sin(mfPitch) == vanilla look.y
      const pull = lookY < -0.2 ? 0.085 : 0.06
      const blockAbove = hasWorld
        ? world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y + 1.0 - 0.1), Math.floor(pos.z)))
        : null
      const fluidAbove = hasWorld && isFluidBlock(blockAbove)
      if (lookY <= 0.0 || wantsJump || fluidAbove) {
        state.vel.y += (lookY - state.vel.y) * pull
      }
    }
    // gravityMultiplier in LivingEntity.travel is chosen from velocity.y at the start of the
    // movement branch (after the jump boost / swim pull above)
    const yAtBranchStart = state.vel.y
    const preOnGround = Boolean(state.onGround)

    // 4. Run prismarine-physics with the vanilla pose collision box. prismarine's moveEntity
    //    reads physics.playerHalfWidth / physics.playerHeight at call time; Player.updatePose
    //    gives SWIMMING / FALL_FLYING a 0.6x0.6 box, while standing/crouching stay 1.8 tall
    //    here (crouching's 1.5 box is not swapped into prismarine's collision; see note below).
    const fallFlyingBox = Boolean(state.elytraFlying) || Boolean(entity.elytraFlying) || previousPose === 'fall_flying'
    const smallPoseBox = swimming || fallFlyingBox
    const physicsWithDimensions = this.botPhysics as BotPhysicsLike & {
      playerHalfWidth?: number
      playerHeight?: number
    }
    const hadHalfWidth = Object.prototype.hasOwnProperty.call(physicsWithDimensions, 'playerHalfWidth')
    const hadHeight = Object.prototype.hasOwnProperty.call(physicsWithDimensions, 'playerHeight')
    const savedHalfWidth = physicsWithDimensions.playerHalfWidth
    const savedHeight = physicsWithDimensions.playerHeight
    physicsWithDimensions.playerHalfWidth = 0.3
    physicsWithDimensions.playerHeight = smallPoseBox ? 0.6 : 1.8
    let result: PhysicsStateLike
    try {
      result = this.originalSimulatePlayer.call(this.botPhysics, state, world)
    } finally {
      if (hadHalfWidth) {
        physicsWithDimensions.playerHalfWidth = savedHalfWidth
      } else {
        delete physicsWithDimensions.playerHalfWidth
      }
      if (hadHeight) {
        physicsWithDimensions.playerHeight = savedHeight
      } else {
        delete physicsWithDimensions.playerHeight
      }
      if (controlChanged && savedControl !== undefined) {
        state.control = savedControl
      }
    }
    const postState = (result ?? state) as PhysicsStateLike
    if (jumpTicksAfter !== null) {
      postState.jumpTicks = jumpTicksAfter
    }
    postState.lavaHeight = lavaScan.height
    const originalInWater = postState.isInWater === true

    // 5. Vanilla water travel corrections vs prismarine-physics 1.11:
    //    - Player.travel / LivingEntity.travel: horizontal drag 0.9 while sprinting (vs 0.8)
    //    - applyFluidMovingSpeed: gravity is skipped entirely while sprinting
    const tookWaterBranch = !preFlying && (originalInWater || touchingWater)
    if (tookWaterBranch && postState.isSprinting === true) {
      const depthStrider = Number(postState.depthStrider ?? 0)
      const dolphinsGrace = Number(postState.dolphinsGrace ?? 0)
      let efficiency = Math.min(depthStrider, 3)
      if (!preOnGround) {
        efficiency *= 0.5
      }
      efficiency = efficiency / 3
      if (dolphinsGrace <= 0) {
        // Note: depth-strider's horizontal *acceleration* still uses prismarine's 0.7 blend
        // approximation rather than vanilla's movement-speed attribute; only the drag factor
        // difference between prismarine's 0.8 and vanilla's sprinting 0.9 is corrected here.
        const prismarineDrag = 0.8 + (0.546 - 0.8) * efficiency
        const vanillaDrag = 0.9 + (0.546 - 0.9) * efficiency
        const ratio = vanillaDrag / prismarineDrag
        postState.vel.x *= ratio
        postState.vel.z *= ratio
      }
      // prismarine's out-of-liquid impulse sets an exact 0.3 and must not be shifted
      const outOfLiquidImpulse = postState.isCollidedHorizontally === true && postState.vel.y === 0.3
      if (!outOfLiquidImpulse) {
        const gravityMultiplier = Number(postState.slowFalling ?? 0) > 0 && yAtBranchStart <= 0 ? 0.125 : 1
        const gravity = 0.08 * gravityMultiplier
        // Note: prismarine's applyFluidMovingSpeed clamps a narrow slow-falling band to -0.003;
        // adding gravity back is exact outside that rare band.
        postState.vel.y += gravity / 16
      }
    }

    // 6. Publish vanilla-derived state on bot.entity (prismarine's apply() does not write yaw/
    //    pitch/isSwimming/pose/eyeHeight/underwater).
    const fallFlying = postState.elytraFlying === true
    const sneaking = Boolean(control.sneak) ||
      Boolean(bot.getControlState?.('sneak')) ||
      Boolean(bot.controlState?.sneak) ||
      Boolean(entity.isSneaking) ||
      Boolean(entity.crouching)
    const finalPos = postState.pos ?? pos
    const pose = hasWorld
      ? updatePose(world, finalPos, previousPose, swimming, fallFlying, sneaking, preFlying)
      : (swimming ? 'swimming' : fallFlying ? 'fall_flying' : (sneaking && !preFlying) ? 'crouching' : 'standing')
    const dims = dimensionsForPose(pose)

    // Entity.updateWaterState runs at the start of the tick, so these reflect the pre-move box
    // (the same state vanilla's travel branch saw).
    postState.isInWater = touchingWater
    postState.isInLava = lavaScan.touching
    postState.isUnderWater = underwater
    postState.isSwimming = swimming

    entity.isInWater = touchingWater
    entity.isInLava = lavaScan.touching
    entity.isUnderWater = underwater
    entity.isSwimming = swimming
    // prismarine-physics 1.11.1 PlayerState.apply does not copy isSprinting (the reference copy
    // does), so publish the derived value here like the other vanilla state fields.
    entity.isSprinting = postState.isSprinting === true
    entity.waterHeight = waterScan.height
    entity.lavaHeight = lavaScan.height
    entity.fluidHeight = { water: waterScan.height, lava: lavaScan.height }
    entity.pose = pose
    entity.height = dims.height
    entity.width = dims.width
    entity.eyeHeight = dims.eyeHeight

    return postState
  }
}

const installedExtensions = new WeakMap<object, PhysicsExtensionImpl>()

export function installPhysicsExtension (
  bot: PhysicsBotLike,
  lookTargetProvider: LookTargetProvider | null = null
): PhysicsExtension {
  const existing = installedExtensions.get(bot)
  if (existing !== undefined) {
    if (lookTargetProvider !== null) {
      existing.setLookTargetProvider(lookTargetProvider)
    }
    return existing
  }
  const extension = new PhysicsExtensionImpl(bot, lookTargetProvider)
  installedExtensions.set(bot, extension)
  return extension
}

export function getPhysicsExtension (bot: PhysicsBotLike): PhysicsExtension | undefined {
  return installedExtensions.get(bot)
}
