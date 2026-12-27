export const VERSION = '0.1.0'
export { resolveWorkerEntry } from './worker/resolve'
export type { WorkerName } from './worker/resolve'

// Plugin entry and Baritone core
export { Baritone } from './core/Baritone'
export { baritone, createBaritonePlugin, getBaritone } from './mineflayer/plugin'
export type { BaritonePluginOptions, ResolvedBaritonePluginOptions } from './mineflayer/options'
export type { LoggerListener, LoggerSink, LogLevel, LogRecord } from './mineflayer/logger'
export type { IBaritone } from './api/IBaritone'
export type { IPlayerContext } from './api/utils/IPlayerContext'

// Behaviors and event bus
export { PathingBehavior, RemotePath } from './behavior/PathingBehavior'
export type { PathWorkerSearchLike, PathingBehaviorOptions } from './behavior/PathingBehavior'
export { LookBehavior } from './behavior/LookBehavior'
export { InventoryBehavior } from './behavior/InventoryBehavior'
export { WaypointBehavior } from './behavior/WaypointBehavior'
export { CustomGoalProcess } from './process/CustomGoalProcess'
export { GameEventHandler } from './event/GameEventHandler'
export { PathEvent } from './api/event/events/PathEvent'
export { TickEvent, TickType } from './api/event/events/TickEvent'
export type { IGameEventListener } from './api/event/listener/IGameEventListener'

// Goals (all 11 + codec + per-bot settings binding)
export {
  GoalBlock,
  GoalTwoBlocks,
  GoalXZ,
  GoalYLevel,
  GoalNear,
  GoalAxis,
  GoalGetToBlock,
  GoalComposite,
  GoalInverted,
  GoalRunAway,
  GoalStrictDirection,
  registerGoalCodec,
  goalFromJSON,
  withGoalSettings,
  setGoalSettings,
  getGoalSettings
} from './api/pathing/goals'
export type { Goal, GoalJSON } from './api/pathing/goals'

// Settings
export { Settings, Setting, Color, Vec3i } from './api/Settings'
export type { SettingType, SettingOptions, SchematicRotation, SchematicMirror } from './api/Settings'
export { SettingsUtil, SETTINGS_DEFAULT_NAME } from './api/utils/SettingsUtil'

// Builder / schematic (Phase 3)
export {
  BuilderProcess,
  BuilderCalculationContext,
  Placement
} from './process/BuilderProcess'
export type { IBuilderProcess } from './api/process/IBuilderProcess'
export { SelectionSchematic } from './api/schematic/SelectionSchematic'
export type { ISchematic } from './api/schematic/ISchematic'
export {
  GoalAdjacent,
  GoalPlace,
  GoalBreak,
  GoalBreakFromAbove,
  JankyGoalComposite
} from './api/pathing/goals'
