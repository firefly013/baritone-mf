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
import type { IEventBus } from './event/listener/IEventBus'
import type { Settings } from './Settings'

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
}
