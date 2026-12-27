// TypeScript port host contract for the command system.
//
// Upstream commands call methods on IBaritone and extend Helper for logging/settings. In this
// headless port there is no global Minecraft/BaritoneAPI instance, so the command layer consumes
// this narrower, per-Baritone host shape instead. Task 18's Baritone implements it.
// Upstream process getters, openClick and gameDirectory belong to later phases; they are optional
// hooks until those modules land.

import type { IBaritone } from '../IBaritone'
import type { IPlayerContext } from '../utils/IPlayerContext'
import type { ICommandManager } from './ICommandManager'
import type { ChatFormatting } from './ChatFormatting'
import type {
  HostExploreProcess,
  HostFarmProcess,
  HostFollowProcess,
  HostGetToBlockProcess,
  HostMineProcess
} from './HostProcesses'

export interface IBaritoneCommandHost extends IBaritone {
  getCommandManager(): ICommandManager

  /** Mirrors Helper.logDirect(String, ChatFormatting) after the multiline split. */
  logDirect(message: string, color?: ChatFormatting): void

  /** Mirrors Helper.logNotification(String, boolean). */
  logNotification(message: string, error?: boolean): void

  /** Resolves `<dataDir>/<name>` for settings load/save (default: SETTINGS_DEFAULT_NAME). */
  settingsFile(name?: string): string

  /** Persists the current settings to the default settings file via SettingsUtil.save. */
  saveSettings(): void

  /** Phase 2 hook: upstream IBaritone.getGetToBlockProcess(). */
  getGetToBlockProcess?(): HostGetToBlockProcess | undefined

  /** Phase 2 hook: upstream IBaritone.getMineProcess(). */
  getMineProcess?(): HostMineProcess | undefined

  /** Phase 2 hook: upstream IBaritone.getFollowProcess(). */
  getFollowProcess?(): HostFollowProcess | undefined

  /** Phase 2 hook: upstream IBaritone.getFarmProcess(). */
  getFarmProcess?(): HostFarmProcess | undefined

  /** Phase 2 hook: upstream IBaritone.getExploreProcess(). */
  getExploreProcess?(): HostExploreProcess | undefined

  /** Phase 2 hook: upstream IBaritone.openClick() used by `click`. */
  openClick?(): void

  /** Phase 2 hook: upstream Minecraft.gameDirectory used by `explorefilter`. */
  getGameDirectory?(): string | undefined

  /** Phase 3 hook: upstream IBaritone.getBuilderProcess() used by the pause/resume commands. */
  getBuilderProcess?(): { isPaused(): boolean, resume(): void } | undefined

  /** Phase 2 hook: upstream BaritoneAPI.getProvider().getWorldScanner() used by `path` and `mine`. */
  getWorldScanner?(): { repack(ctx: IPlayerContext): number } | undefined
}
