// Ported from Baritone (LGPL-3.0): src/main/java/baritone/Baritone.java
//
// Per-bot Baritone instance (upstream Baritone is a JVM-wide singleton; this port keeps
// Settings, workers, behaviors and world cache per bot). The mineflayer plugin
// (src/mineflayer/plugin.ts) constructs this, installs the tick driver and wires bot events.

import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import type { Bot } from 'mineflayer'
import type { IBaritone } from '../api/IBaritone'
import type { IBaritoneCommandHost } from '../api/command/IBaritoneCommandHost'
import type { ICommand } from '../api/command/ICommand'
import { ChatFormatting } from '../api/command/ChatFormatting'
import { Settings } from '../api/Settings'
import { SETTINGS_DEFAULT_NAME, SettingsUtil } from '../api/utils/SettingsUtil'
import { withGoalSettings } from '../api/pathing/goals/Goal'
import type { BlockStateInterface } from '../utils/BlockStateInterface'
import { GameEventHandler } from '../event/GameEventHandler'
import { LookBehavior } from '../behavior/LookBehavior'
import { PathingBehavior } from '../behavior/PathingBehavior'
import { InventoryBehavior } from '../behavior/InventoryBehavior'
import { WaypointBehavior } from '../behavior/WaypointBehavior'
import { InputOverrideHandler } from '../utils/InputOverrideHandler'
import { PathingControlManager } from '../utils/PathingControlManager'
import { CustomGoalProcess } from '../process/CustomGoalProcess'
import { CommandManager } from '../command/manager/CommandManager'
import { WorldProvider, type InitWorldOptions } from '../cache/WorldProvider'
import { parseDimensionName, worldHeight, type DimensionInfo } from '../cache/DimensionInfo'
import { MineflayerPlayerContext } from '../mineflayer/MineflayerPlayerContext'
import { WorldBorderTracker, type WorldBorderPacketSource } from '../mineflayer/worldBorder'
import { resolveOptions, type BaritonePluginOptions, type ResolvedBaritonePluginOptions } from '../mineflayer/options'
import { BaritoneLogger } from '../mineflayer/logger'
import { PathWorkerClient } from '../worker/pathWorkerClient'
import { PackerClient } from '../worker/packerClient'
import { chunkToCacheMessage } from '../worker/cacheSerialize'
import type { ChunkSnapshot } from '../utils/WorldView'

/**
 * CommandManager wrapper that binds the bot's per-instance goal settings around every command
 * entry point (commands like `goto` log goals whose censoring reads the ambient goal settings).
 */
class GoalSettingsCommandManager extends CommandManager {
  private readonly goalSettings: Settings

  constructor (host: IBaritoneCommandHost, settings: Settings) {
    super(host)
    this.goalSettings = settings
  }

  override execute (input: string): ICommand | null {
    return withGoalSettings(this.goalSettings, () => super.execute(input))
  }

  override executeArgs (args: readonly string[]): ICommand | null {
    return withGoalSettings(this.goalSettings, () => super.executeArgs(args))
  }

  override tabComplete (prefix: string): string[] {
    return withGoalSettings(this.goalSettings, () => super.tabComplete(prefix))
  }
}

export class Baritone extends EventEmitter implements IBaritone, IBaritoneCommandHost {
  readonly bot: Bot
  readonly options: ResolvedBaritonePluginOptions
  readonly logger: BaritoneLogger
  readonly settingsInstance: Settings

  /** Main-thread BlockStateInterface refreshed at TickEvent IN; null outside a tick. */
  bsi: BlockStateInterface | null = null

  readonly worldBorder: WorldBorderTracker
  readonly playerContext: MineflayerPlayerContext
  readonly gameEventHandler: GameEventHandler

  readonly lookBehavior: LookBehavior
  readonly pathingBehavior: PathingBehavior
  readonly inventoryBehavior: InventoryBehavior
  readonly inputOverrideHandler: InputOverrideHandler
  readonly waypointBehavior: WaypointBehavior

  readonly pathingControlManager: PathingControlManager
  readonly customGoalProcess: CustomGoalProcess

  readonly worldProvider: WorldProvider
  readonly commandManager: CommandManager

  /** Path calculation worker for the current dimension; replaced on world/dimension change. */
  pathWorker: PathWorkerClient | null = null
  /** Packer worker client for the current dimension (Phase 1 packing stays synchronous in CachedWorld). */
  packerClient: PackerClient | null = null

  private readonly shutdownHooks: Array<() => void> = []
  private readonly unsubscribeLog: () => void
  private isShutdown = false

  constructor (bot: Bot, options: BaritonePluginOptions = {}) {
    super()
    this.bot = bot
    this.options = resolveOptions(options)
    this.settingsInstance = new Settings()
    this.logger = new BaritoneLogger(this.options.logger)
    this.unsubscribeLog = this.logger.onLog(record => {
      this.emit('log', record)
    })

    // Load settings before behaviors/commands read them (upstream BaritoneAPI static init).
    SettingsUtil.readAndApply(this.settingsInstance, this.settingsFile(), msg => this.logDirect(msg))

    this.worldBorder = new WorldBorderTracker()
    this.worldBorder.attach(bot as unknown as WorldBorderPacketSource)

    // Defined before behaviors try and get it, or else it will be null and the builds will fail.
    this.gameEventHandler = new GameEventHandler(this)
    this.playerContext = new MineflayerPlayerContext(this, bot, {
      getWorldBorder: () => this.worldBorder
    })

    this.worldProvider = new WorldProvider(this.settingsInstance)

    // Behaviors in upstream registration order: Look -> Pathing -> Inventory -> InputOverride -> Waypoint.
    this.lookBehavior = new LookBehavior(this)
    this.pathingBehavior = new PathingBehavior(this)
    this.inventoryBehavior = new InventoryBehavior(this)
    this.inputOverrideHandler = new InputOverrideHandler(this)
    this.waypointBehavior = new WaypointBehavior(this)
    this.gameEventHandler.registerEventListener(this.lookBehavior)
    this.gameEventHandler.registerEventListener(this.pathingBehavior)
    this.gameEventHandler.registerEventListener(this.inventoryBehavior)
    this.gameEventHandler.registerEventListener(this.inputOverrideHandler)
    this.gameEventHandler.registerEventListener(this.waypointBehavior)

    this.pathingControlManager = new PathingControlManager(this)
    this.customGoalProcess = new CustomGoalProcess(this)
    this.pathingControlManager.registerProcess(this.customGoalProcess)

    this.commandManager = new GoalSettingsCommandManager(this, this.settingsInstance)

    ;(bot as unknown as { baritone?: Baritone }).baritone = this
  }

  // ---- IBaritone ----

  getPathingBehavior (): PathingBehavior {
    return this.pathingBehavior
  }

  getLookBehavior (): LookBehavior {
    return this.lookBehavior
  }

  getCustomGoalProcess (): CustomGoalProcess {
    return this.customGoalProcess
  }

  getWorldProvider (): WorldProvider {
    return this.worldProvider
  }

  getPathingControlManager (): PathingControlManager {
    return this.pathingControlManager
  }

  getInputOverrideHandler (): InputOverrideHandler {
    return this.inputOverrideHandler
  }

  getPlayerContext (): MineflayerPlayerContext {
    return this.playerContext
  }

  getGameEventHandler (): GameEventHandler {
    return this.gameEventHandler
  }

  getCommandManager (): CommandManager {
    return this.commandManager
  }

  getInventoryBehavior (): InventoryBehavior {
    return this.inventoryBehavior
  }

  getWaypointBehavior (): WaypointBehavior {
    return this.waypointBehavior
  }

  settings (): Settings {
    return this.settingsInstance
  }

  // ---- IBaritoneCommandHost ----

  settingsFile (name: string = SETTINGS_DEFAULT_NAME): string {
    return join(this.options.dataDir, name)
  }

  saveSettings (): void {
    SettingsUtil.save(this.settingsInstance, this.settingsFile(), msg => this.logDirect(msg, ChatFormatting.GRAY))
  }

  logDirect (message: string, _color?: ChatFormatting): void {
    this.logger.direct(message)
  }

  logNotification (message: string, error: boolean = false): void {
    this.logger.notification(message, error)
  }

  logDebug (message: string): void {
    if (!this.settingsInstance.chatDebug.value) {
      return
    }
    this.logDirect(message)
  }

  /** Convenience entry point wrapping command execution with the bot's goal settings binding. */
  executeCommand (text: string): ICommand | null {
    return withGoalSettings(this.settingsInstance, () => this.commandManager.execute(text))
  }

  // ---- workers & world lifecycle ----

  /**
   * Called from wireBotEvents' onWorldChanged hook after GameEventHandler.onWorldEvent POST
   * closed the old world cache and initialized the new one.
   */
  handleWorldChanged (descriptor: InitWorldOptions): void {
    const { name } = parseDimensionName(descriptor.dimensionName)
    const dimension: DimensionInfo = {
      name,
      logicalHeight: descriptor.dimensionHeight,
      minY: descriptor.minY
    }
    const hadWorker = this.pathWorker !== null
    if (hadWorker) {
      // Dimension/world change: upstream ticks TickEvent OUT with no world, cancelling all pathing.
      this.pathingBehavior.forceCancel()
    }
    const oldPathWorker = this.pathWorker
    const oldPackerClient = this.packerClient
    this.pathWorker = new PathWorkerClient({
      minY: descriptor.minY,
      height: worldHeight(dimension),
      dimension,
      ...(this.options.workerSetupModule === undefined ? {} : { workerSetupModule: this.options.workerSetupModule })
    })
    this.packerClient = new PackerClient(dimension, undefined, this.settingsInstance)
    this.worldProvider.getCurrentWorld()?.cache.setPositionProvider(() => this.playerContext.playerFeet())
    if (oldPathWorker !== null) {
      void oldPathWorker.terminate().catch(error => {
        console.error('Baritone: failed to terminate old path worker: ' + String(error))
      })
    }
    if (oldPackerClient !== null) {
      void oldPackerClient.terminate().catch(error => {
        console.error('Baritone: failed to terminate old packer worker: ' + String(error))
      })
    }
  }

  /**
   * Called after the chunkColumnLoad ChunkEvent has been queued for packing: mirror the loaded
   * column and the freshly packed 2-bit cached chunk into the path worker.
   */
  handleChunkColumnLoad (snapshot: ChunkSnapshot | null, chunkX: number, chunkZ: number): void {
    const worker = this.pathWorker
    if (worker === null) {
      return
    }
    if (snapshot !== null) {
      worker.chunkLoad(snapshot)
    }
    const world = this.worldProvider.getCurrentWorld()
    if (world === null) {
      return
    }
    const cached = world.cache.getCachedChunk(chunkX, chunkZ)
    if (cached !== null) {
      worker.cacheChunk(chunkToCacheMessage(cached))
    }
  }

  handleChunkColumnUnload (chunkX: number, chunkZ: number): void {
    this.pathWorker?.chunkUnload(chunkX, chunkZ)
  }

  handleBlockUpdate (x: number, y: number, z: number, stateId: number): void {
    this.pathWorker?.blockUpdate(x, y, z, stateId)
  }

  // ---- lifecycle ----

  /** Registers a cleanup hook run by shutdown() (used by the plugin for its bot wiring). */
  onShutdown (handler: () => void): void {
    this.shutdownHooks.push(handler)
  }

  shutdown (): void {
    if (this.isShutdown) {
      return
    }
    this.isShutdown = true
    for (const hook of this.shutdownHooks.splice(0)) {
      hook()
    }
    try {
      this.pathingBehavior.forceCancel()
    } catch (error) {
      console.error('Baritone shutdown: failed to cancel pathing: ' + String(error))
    }
    const pathWorker = this.pathWorker
    const packerClient = this.packerClient
    this.pathWorker = null
    this.packerClient = null
    if (pathWorker !== null) {
      void pathWorker.terminate().catch(error => {
        console.error('Baritone shutdown: failed to terminate path worker: ' + String(error))
      })
    }
    if (packerClient !== null) {
      void packerClient.terminate().catch(error => {
        console.error('Baritone shutdown: failed to terminate packer worker: ' + String(error))
      })
    }
    this.worldProvider.closeWorld()
    this.unsubscribeLog()
    const target = this.bot as unknown as { baritone?: Baritone }
    if (target.baritone === this) {
      delete target.baritone
    }
  }
}
