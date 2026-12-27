// TypeScript port host contract for the command system.
//
// Upstream commands call methods on IBaritone and extend Helper for logging/settings. In this
// headless port there is no global Minecraft/BaritoneAPI instance, so the command layer consumes
// this narrower, per-Baritone host shape instead. Task 18's Baritone implements it.
// Upstream getGetToBlockProcess/getBuilderProcess/WorldScanner belong to later phases; they are
// optional hooks until those modules land.

import type { IBaritone } from '../IBaritone'
import type { IPlayerContext } from '../utils/IPlayerContext'
import type { BlockOptionalMeta } from '../utils/BlockOptionalMeta'
import type { ICommandManager } from './ICommandManager'
import type { ChatFormatting } from './ChatFormatting'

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
  getGetToBlockProcess?(): { getToBlock(destination: BlockOptionalMeta): void } | undefined

  /** Phase 3 hook: upstream IBaritone.getBuilderProcess() used by the pause/resume commands. */
  getBuilderProcess?(): { isPaused(): boolean, resume(): void } | undefined

  /** Phase 2 hook: upstream BaritoneAPI.getProvider().getWorldScanner() used by `path`. */
  getWorldScanner?(): { repack(ctx: IPlayerContext): number } | undefined
}
