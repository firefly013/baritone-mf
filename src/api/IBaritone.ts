// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/IBaritone.java
//
// Phase 1 subset: process getters for processes added in Phase 2+, getSelectionManager(),
// getCommandManager() and openClick() are added when those modules land.

import type { IPathingBehavior } from './behavior/IPathingBehavior'
import type { ILookBehavior } from './behavior/ILookBehavior'
import type { IInputOverrideHandler } from './utils/IInputOverrideHandler'
import type { IPlayerContext } from './utils/IPlayerContext'
import type { IWorldProvider } from './cache/IWorldProvider'
import type { IPathingControlManager } from './pathing/calc/IPathingControlManager'
import type { ICustomGoalProcess } from './process/ICustomGoalProcess'
import type { IFollowProcess } from './process/IFollowProcess'
import type { IFarmProcess } from './process/IFarmProcess'
import type { IExploreProcess } from './process/IExploreProcess'
import type { IEventBus } from './event/listener/IEventBus'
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
  /** Per-bot settings (upstream's static Baritone.settings()). */
  settings(): Settings
  /** Logging hooks replacing upstream Helper's static chat/console logging. */
  logDirect(message: string): void
  logNotification(message: string, error?: boolean): void
  logDebug(message: string): void
  /** Phase 4 adds the full IElytraProcess; the CustomGoalProcess hook is optional until then. */
  getElytraProcess?(): { isActive(): boolean; pathTo(goal: Goal | null): void }
  /** InventoryBehavior is not yet wired into the concrete Baritone (Phase 1); optional like getElytraProcess. */
  getInventoryBehavior?(): {
    hasGenericThrowaway(): boolean
    throwaway(select: boolean, desired: (stack: ItemLike) => boolean): boolean
  }
  getFollowProcess(): IFollowProcess
  getFarmProcess(): IFarmProcess
  getExploreProcess(): IExploreProcess
}
