// Adapter: IPlayerContext implementation over a mineflayer bot.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { BlockPos } from '../api/utils/BlockPos'
import { Rotation } from '../api/utils/Rotation'
import { AABB } from '../api/utils/AABB'
import { RayTraceUtils } from '../utils/RayTraceUtils'
import { IPlayerContext } from '../api/utils/IPlayerContext'
import { MineflayerPlayer } from './player'
import { MineflayerPlayerController } from './MineflayerPlayerController'
import { MineflayerWorldView } from './MineflayerWorldView'
import type { IBaritone } from '../api/IBaritone'
import type { IPlayerController } from '../api/utils/IPlayerController'
import type { PlayerLike } from '../api/utils/PlayerLike'
import type { WorldLike } from '../api/utils/WorldLike'
import type { EntityLike } from '../api/utils/EntityLike'
import type { HitResult } from '../api/utils/HitResult'
import type { IWorldData } from '../api/cache/IWorldData'
import type { Settings } from '../api/Settings'
import type { WorldBorderLike } from '../api/utils/WorldBorderLike'
import type { IAimProcessor } from '../api/behavior/look/IAimProcessor'

const ENTITY_DEFAULT_WIDTH = 0.6
const ENTITY_DEFAULT_HEIGHT = 1.8
const ENTITY_DEFAULT_EYE_HEIGHT = 1.62

class MineflayerEntity implements EntityLike {
  private readonly entity: Record<string, any>
  private readonly metadataKeys: readonly string[] | undefined

  constructor (entity: Record<string, any>, metadataKeys?: readonly string[]) {
    this.entity = entity
    this.metadataKeys = metadataKeys
  }

  getId (): number {
    return typeof this.entity.id === 'number' ? this.entity.id : -1
  }

  getTickCount (): number | null {
    return typeof this.entity.tickCount === 'number' ? this.entity.tickCount : null
  }

  getAttachedToTargetId (): number | null {
    const keys = this.metadataKeys
    if (keys === undefined) {
      return null
    }
    const index = keys.indexOf('attached_to_target')
    if (index < 0) {
      return null
    }
    const metadata = this.entity.metadata
    if (metadata === null || metadata === undefined) {
      return null
    }
    const raw = Array.isArray(metadata) ? metadata[index] : metadata[index]
    if (typeof raw !== 'number' || raw === 0) {
      return null
    }
    return raw - 1
  }

  get position (): Vec3 {
    return this.entity.position ?? new Vec3(0, 0, 0)
  }

  getX (): number { return this.position.x }

  getY (): number { return this.position.y }

  getZ (): number { return this.position.z }

  blockPosition (): BlockPos {
    return BlockPos.fromVec3(this.position)
  }

  getEyePosition (_partialTicks?: number): Vec3 {
    return this.position.offset(0, this.getEyeHeight(), 0)
  }

  getEyeHeight (pose?: string): number {
    if (pose === 'crouching') return 1.27
    if (pose === 'swimming') return 0.4
    return this.entity.eyeHeight ?? ENTITY_DEFAULT_EYE_HEIGHT
  }

  getBoundingBox (): AABB {
    const width = this.entity.width ?? ENTITY_DEFAULT_WIDTH
    const height = this.entity.height ?? ENTITY_DEFAULT_HEIGHT
    const p = this.position
    return new AABB(p.x - width / 2, p.y, p.z - width / 2, p.x + width / 2, p.y + height, p.z + width / 2)
  }

  getName (): string {
    return this.entity.username ?? this.entity.name ?? ''
  }

  isSneaking (): boolean {
    return this.entity.crouching === true || this.entity.isSneaking === true
  }
}

export interface MineflayerPlayerContextOptions {
  getWorldBorder?: () => WorldBorderLike
}

export class MineflayerPlayerContext extends IPlayerContext {
  private readonly baritone: IBaritone
  private readonly bot: Bot
  private readonly playerImpl: MineflayerPlayer
  private readonly worldImpl: MineflayerWorldView
  private readonly controllerImpl: MineflayerPlayerController

  constructor (baritone: IBaritone, bot: Bot, options: MineflayerPlayerContextOptions = {}) {
    super()
    this.baritone = baritone
    this.bot = bot
    this.playerImpl = new MineflayerPlayer(bot)
    this.worldImpl = new MineflayerWorldView(bot, {
      getWorldBorder: options.getWorldBorder,
      onDisconnect: () => {
        const quit = (bot as unknown as { quit?: (reason?: string) => void }).quit
        quit?.call(bot)
      }
    })
    this.controllerImpl = new MineflayerPlayerController(bot, {
      world: () => this.worldImpl,
      player: () => this.playerImpl,
      settings: () => baritone.settings()
    })
  }

  player (): PlayerLike {
    return this.playerImpl
  }

  playerController (): IPlayerController {
    return this.controllerImpl
  }

  world (): WorldLike {
    return this.worldImpl
  }

  worldData (): IWorldData {
    const data = this.baritone.getWorldProvider().getCurrentWorld()
    if (data === null) {
      throw new Error('No world data loaded (WorldProvider.initWorld not called yet)')
    }
    return data
  }

  objectMouseOver (): HitResult | null {
    return RayTraceUtils.rayTraceTowards(this, this.playerRotations(), this.playerController().getBlockReachDistance())
  }

  viewerPos (): BetterBlockPos {
    return this.playerFeet()
  }

  entities (): Iterable<EntityLike> {
    const entities = (this.bot as unknown as { entities?: Record<string, Record<string, any>> }).entities ?? {}
    const registry = (this.bot as unknown as {
      registry?: { entitiesByName?: Record<string, { metadataKeys?: string[] }> }
    }).registry
    const result: EntityLike[] = []
    for (const entity of Object.values(entities)) {
      if (entity.position !== undefined) {
        const metadataKeys = typeof entity.name === 'string'
          ? registry?.entitiesByName?.[entity.name]?.metadataKeys
          : undefined
        result.push(new MineflayerEntity(entity, metadataKeys))
      }
    }
    return result
  }

  currentServerIp (): string | null {
    const options = (this.bot as unknown as { options?: { host?: unknown; port?: unknown } }).options
    if (options === undefined || typeof options.host !== 'string') {
      return null
    }
    return typeof options.port === 'number' ? `${options.host}:${options.port}` : options.host
  }

  settings (): Settings {
    return this.baritone.settings()
  }

  aimProcessor (): IAimProcessor {
    return this.baritone.getLookBehavior().getAimProcessor()
  }

  override playerRotations (): Rotation {
    const lookBehavior = this.baritone.getLookBehavior() as unknown as { getEffectiveRotation?: () => Rotation | null }
    const effective = typeof lookBehavior.getEffectiveRotation === 'function' ? lookBehavior.getEffectiveRotation() : null
    return effective ?? super.playerRotations()
  }
}
