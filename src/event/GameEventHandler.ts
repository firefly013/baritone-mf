// Ported from Baritone (LGPL-3.0): src/main/java/baritone/event/GameEventHandler.java

import type { IEventBus } from '../api/event/listener/IEventBus'
import type { IGameEventListener } from '../api/event/listener/IGameEventListener'
import { EventState } from '../api/event/events/type/EventState'
import { TickEvent, TickType } from '../api/event/events/TickEvent'
import type { PlayerUpdateEvent } from '../api/event/events/PlayerUpdateEvent'
import { ChunkEvent } from '../api/event/events/ChunkEvent'
import type { BlockChangeEvent } from '../api/event/events/BlockChangeEvent'
import { WorldEvent } from '../api/event/events/WorldEvent'
import type { ChatEvent } from '../api/event/events/ChatEvent'
import type { PathEvent } from '../api/event/events/PathEvent'
import type { BlockInteractEvent } from '../api/event/events/BlockInteractEvent'
import type { RotationMoveEvent } from '../api/event/events/RotationMoveEvent'
import type { SprintStateEvent } from '../api/event/events/SprintStateEvent'
import type { PacketEvent } from '../api/event/events/PacketEvent'

// Minimal host shape used until Task 18 wires the real IBaritone. The field/method names and
// the semantics GameEventHandler relies on match the upstream Baritone / WorldProvider APIs.
// Task 18 replaces these stand-ins with the real Settings, IWorldData and WorldProvider types.

/** Minimal stand-in for src/api/Settings.ts (Task 3). */
export interface Settings {
  repackOnAnyBlockChange: { value: boolean }
}

/** Minimal stand-in for src/api/cache/IWorldData.ts (Task 5). */
export interface IWorldData {
  getCachedWorld(): {
    queueForPacking(chunk: unknown): void
  }
}

export interface WorldProviderLike {
  ifWorldLoaded(callback: (worldData: IWorldData) => void): void
  closeWorld(): void
  initWorld(world: unknown): void
}

export type ChunkLike = unknown

export interface LevelChunkSourceLike {
  getChunk(x: number, z: number, unused: null, load: false): ChunkLike | null
}

/** Minimal stand-in for the mineflayer-backed world accessed through IPlayerContext.world(). */
export interface LevelLike {
  getChunkSource(): LevelChunkSourceLike
  getChunk(x: number, z: number): ChunkLike
}

export interface PlayerContextLike {
  world(): LevelLike
}

/** Minimal stand-in for IBaritone until Task 18 replaces it with the real interface. */
export interface IBaritoneLike {
  bsi: unknown
  getPlayerContext(): PlayerContextLike
  getWorldProvider(): WorldProviderLike
  settings(): Settings
}

// Stand-in for CachedChunk.BLOCKS_TO_KEEP_TRACK_OF until Task 7 lands; Task 18 replaces this
// check with CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(block) using the real BlockDef singletons.
// Names are the lowercase registry names of the exact blocks in upstream CachedChunk.java.
const TRACKED_BLOCK_NAMES: ReadonlySet<string> = new Set([
  'ender_chest',
  'furnace',
  'chest',
  'trapped_chest',
  'end_portal',
  'end_portal_frame',
  'spawner',
  'barrier',
  'observer',
  'white_shulker_box',
  'orange_shulker_box',
  'magenta_shulker_box',
  'light_blue_shulker_box',
  'yellow_shulker_box',
  'lime_shulker_box',
  'pink_shulker_box',
  'gray_shulker_box',
  'light_gray_shulker_box',
  'cyan_shulker_box',
  'purple_shulker_box',
  'blue_shulker_box',
  'brown_shulker_box',
  'green_shulker_box',
  'red_shulker_box',
  'black_shulker_box',
  'nether_portal',
  'hopper',
  'beacon',
  'brewing_stand',
  'creeper_head',
  'creeper_wall_head',
  'dragon_head',
  'dragon_wall_head',
  'player_head',
  'player_wall_head',
  'zombie_head',
  'zombie_wall_head',
  'skeleton_skull',
  'skeleton_wall_skull',
  'wither_skeleton_skull',
  'wither_skeleton_wall_skull',
  'enchanting_table',
  'anvil',
  'white_bed',
  'orange_bed',
  'magenta_bed',
  'light_blue_bed',
  'yellow_bed',
  'lime_bed',
  'pink_bed',
  'gray_bed',
  'light_gray_bed',
  'cyan_bed',
  'purple_bed',
  'blue_bed',
  'brown_bed',
  'green_bed',
  'red_bed',
  'black_bed',
  'dragon_egg',
  'jukebox',
  'end_gateway',
  'cobweb',
  'nether_wart',
  'ladder',
  'vine'
])

/**
 * @author Brady
 * @since 7/31/2018
 */
export class GameEventHandler implements IEventBus {
  private readonly baritone: IBaritoneLike

  private readonly listeners: IGameEventListener[] = []

  constructor(baritone: IBaritoneLike) {
    this.baritone = baritone
  }

  onTick(event: TickEvent): void {
    if (event.getType() === TickType.IN) {
      // Task 18 wires the real IBaritone here:
      // try { baritone.bsi = new BlockStateInterface(baritone.getPlayerContext(), true) }
      // catch (ex) { ex.printStackTrace(); baritone.bsi = null }
    } else {
      this.baritone.bsi = null
    }
    this.dispatch((listener) => listener.onTick?.(event))
  }

  onPostTick(event: TickEvent): void {
    this.dispatch((listener) => listener.onPostTick?.(event))
  }

  onPlayerUpdate(event: PlayerUpdateEvent): void {
    this.dispatch((listener) => listener.onPlayerUpdate?.(event))
  }

  onSendChatMessage(event: ChatEvent): void {
    this.dispatch((listener) => listener.onSendChatMessage?.(event))
  }

  onChunkEvent(event: ChunkEvent): void {
    const state = event.getState()
    const type = event.getType()

    const world = this.baritone.getPlayerContext().world()

    // Whenever the server sends us to another dimension, chunks are unloaded
    // technically after the new world has been loaded, so we perform a check
    // to make sure the chunk being unloaded is already loaded.
    const isPreUnload =
      state === EventState.PRE &&
      type === ChunkEvent.Type.UNLOAD &&
      world.getChunkSource().getChunk(event.getX(), event.getZ(), null, false) !== null

    if (event.isPostPopulate() || isPreUnload) {
      this.baritone.getWorldProvider().ifWorldLoaded((worldData) => {
        const chunk = world.getChunk(event.getX(), event.getZ())
        worldData.getCachedWorld().queueForPacking(chunk)
      })
    }

    this.dispatch((listener) => listener.onChunkEvent?.(event))
  }

  onBlockChange(event: BlockChangeEvent): void {
    if (this.baritone.settings().repackOnAnyBlockChange.value) {
      const keepingTrackOf = event
        .getBlocks()
        .map((pair) => pair.second())
        .map((blockState) => blockState.getBlock())
        .some((block) => TRACKED_BLOCK_NAMES.has(block.name))

      if (keepingTrackOf) {
        this.baritone.getWorldProvider().ifWorldLoaded((worldData) => {
          const world = this.baritone.getPlayerContext().world()
          const pos = event.getChunkPos()
          worldData.getCachedWorld().queueForPacking(world.getChunk(pos.x, pos.z))
        })
      }
    }

    this.dispatch((listener) => listener.onBlockChange?.(event))
  }

  onWorldEvent(event: WorldEvent): void {
    const cache = this.baritone.getWorldProvider()

    if (event.getState() === EventState.POST) {
      cache.closeWorld()
      const world = event.getWorld()
      if (world !== null && world !== undefined) {
        cache.initWorld(world)
      }
    }

    this.dispatch((listener) => listener.onWorldEvent?.(event))
  }

  onSendPacket(event: PacketEvent): void {
    this.dispatch((listener) => listener.onSendPacket?.(event))
  }

  onReceivePacket(event: PacketEvent): void {
    this.dispatch((listener) => listener.onReceivePacket?.(event))
  }

  onPlayerRotationMove(event: RotationMoveEvent): void {
    this.dispatch((listener) => listener.onPlayerRotationMove?.(event))
  }

  onPlayerSprintState(event: SprintStateEvent): void {
    this.dispatch((listener) => listener.onPlayerSprintState?.(event))
  }

  onBlockInteract(event: BlockInteractEvent): void {
    this.dispatch((listener) => listener.onBlockInteract?.(event))
  }

  onPlayerDeath(): void {
    this.dispatch((listener) => listener.onPlayerDeath?.())
  }

  onPathEvent(event: PathEvent): void {
    this.dispatch((listener) => listener.onPathEvent?.(event))
  }

  registerEventListener(listener: IGameEventListener): void {
    this.listeners.push(listener)
  }

  // CopyOnWriteArrayList semantics: listeners registered during a dispatch do not receive
  // the event currently being dispatched.
  private dispatch(action: (listener: IGameEventListener) => void): void {
    for (const listener of this.listeners.slice()) {
      action(listener)
    }
  }
}
