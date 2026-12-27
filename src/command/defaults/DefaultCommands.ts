// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/DefaultCommands.java
// (Phase 1 subset plus the Phase 2 selection/waypoint/utility commands whose modules exist here.)

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { ICommand } from '../../api/command/ICommand'
import { AxisCommand } from './AxisCommand'
import { CommandAlias } from './CommandAlias'
import { ETACommand } from './ETACommand'
import { ExecutionControlCommands } from './ExecutionControlCommands'
import { ForceCancelCommand } from './ForceCancelCommand'
import { GcCommand } from './GcCommand'
import { GoalCommand } from './GoalCommand'
import { GotoCommand } from './GotoCommand'
import { HelpCommand } from './HelpCommand'
import { InvertCommand } from './InvertCommand'
import { PathCommand } from './PathCommand'
import { ProcCommand } from './ProcCommand'
import { ReloadAllCommand } from './ReloadAllCommand'
import { RenderCommand } from './RenderCommand'
import { RepackCommand } from './RepackCommand'
import { SaveAllCommand } from './SaveAllCommand'
import { SelCommand } from './SelCommand'
import { SetCommand } from './SetCommand'
import { VersionCommand } from './VersionCommand'
import { WaypointsCommand } from './WaypointsCommand'

export class DefaultCommands {
  private constructor () {}

  static createAll (baritone: IBaritoneCommandHost): ICommand[] {
    const commands: ICommand[] = [
      new HelpCommand(baritone),
      new SetCommand(baritone),
      new CommandAlias(
        baritone,
        ['modified', 'mod', 'baritone', 'modifiedsettings'],
        'List modified settings',
        'set modified'
      ),
      new CommandAlias(baritone, 'reset', 'Reset all settings or just one', 'set reset'),
      new GoalCommand(baritone),
      new GotoCommand(baritone),
      new PathCommand(baritone),
      new ProcCommand(baritone),
      new ETACommand(baritone),
      new VersionCommand(baritone),
      new ForceCancelCommand(baritone)
    ]
    const prc = new ExecutionControlCommands(baritone)
    commands.push(prc.pauseCommand, prc.resumeCommand, prc.pausedCommand, prc.cancelCommand)
    // Phase 2 selection/waypoint/utility commands (upstream relative order).
    commands.push(
      new RepackCommand(baritone),
      new AxisCommand(baritone),
      new GcCommand(baritone),
      new InvertCommand(baritone),
      new RenderCommand(baritone),
      new ReloadAllCommand(baritone),
      new SaveAllCommand(baritone),
      new WaypointsCommand(baritone),
      new CommandAlias(baritone, 'sethome', 'Sets your home waypoint', 'waypoints save home'),
      new CommandAlias(baritone, 'home', 'Path to your home waypoint', 'waypoints goto home'),
      new SelCommand(baritone)
    )
    return commands
  }
}
