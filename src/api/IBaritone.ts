// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/IBaritone.java
//
// Process getters for modules that have not landed yet are added when those modules land.

import type { IPathingBehavior } from './behavior/IPathingBehavior'
import type { ISelectionManager } from './selection/ISelectionManager'
import type { ILookBehavior } from './behavior/ILookBehavior'
import type { IInputOverrideHandler } from './utils/IInputOverrideHandler'
import type { IPlayerContext } from './utils/IPlayerContext'
import type { IWorldProvider } from './cache/IWorldProvider'
import type { IPathingControlManager } from './pathing/calc/IPathingControlManager'
import type { ICustomGoalProcess } from './process/ICustomGoalProcess'
import type { IGetToBlockProcess } from './process/IGetToBlockProcess'
import type { IMineProcess } from './process/IMineProcess'
import type { IFollowProcess } from './process/IFollowProcess'
import type { IFarmProcess } from './process/IFarmProcess'
import type { IExploreProcess } from './process/IExploreProcess'
import type { IBuilderProcess } from './process/IBuilderProcess'
import type { IEventBus } from './event/listener/IEventBus'
import type { ICommandManager } from './command/ICommandManager'
import type { BlockStateInterface } from '../utils/BlockStateInterface'
import type { Settings } from './Settings'
import type { Goal } from './pathing/goals/Goal'
import type { ItemLike } from './utils/PlayerLike'

export interface IBaritone {
  getPathingBehavior(): IPathingBehavior
  getLookBehavior(): ILookBehavior
  getCustomGoalProcess(): ICustomGoalProcess
  getWorldProvider(): IWorldProvider
  getPathingControlManager(): IPathingControlManager
  getInputOverrideHandler(): IInputOverrideHandler
  getPlayerContext(): IPlayerContext
  getGameEventHandler(): IEventBus
  getCommandManager(): ICommandManager
  /** Main-thread BlockStateInterface refreshed at TickEvent IN (upstream Baritone#bsi). */
  bsi: BlockStateInterface | null
  /** Per-bot settings (upstream's static Baritone.settings()). */
  settings(): Settings
  /** Logging hooks replacing upstream Helper's static chat/console logging. */
  logDirect(message: string): void
  logNotification(message: string, error?: boolean): void
  logDebug(message: string): void
  /** Phase 4 adds the full IElytraProcess; the CustomGoalProcess hook is optional until then. */
  getElytraProcess?(): { isActive(): boolean; pathTo(goal: Goal | null): void; isSafeToCancel(): boolean }
  /** InventoryBehavior is wired by the concrete Baritone; optional on the interface like upstream. */
  getInventoryBehavior?(): {
    hasGenericThrowaway(): boolean
    throwaway(select: boolean, desired: (stack: ItemLike) => boolean): boolean
    attemptToPutOnHotbar(inMainInvy: number, disallowedHotbar: (i: number) => boolean): boolean
  }
  /** The selection manager for this Baritone instance. */
  getSelectionManager(): ISelectionManager
  getGetToBlockProcess(): IGetToBlockProcess
  /** Mine process (Phase 2). */
  getMineProcess(): IMineProcess
  getFollowProcess(): IFollowProcess
  getFarmProcess(): IFarmProcess
  getExploreProcess(): IExploreProcess
  /** Concrete Baritone exposes this like upstream (InventoryBehavior's stationary-move hook). */
  getInventoryPauserProcess?(): { stationaryForInventoryMove(): boolean }
  /**
   * BuilderProcess (Phase 3B). Optional until T18/core Baritone wires the process; once wired
   * there, the implementation should implement this method and the optional marker can be
   * removed.
   */
  getBuilderProcess?(): IBuilderProcess
}
