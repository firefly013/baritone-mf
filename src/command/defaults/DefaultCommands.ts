// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/DefaultCommands.java
// (Phase 1 subset: commands whose processes/behaviors exist in Phase 1.)

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { ICommand } from '../../api/command/ICommand'
import { CommandAlias } from './CommandAlias'
import { ElytraCommand } from './ElytraCommand'
import { ETACommand } from './ETACommand'
import { ExecutionControlCommands } from './ExecutionControlCommands'
import { ForceCancelCommand } from './ForceCancelCommand'
import { GoalCommand } from './GoalCommand'
import { GotoCommand } from './GotoCommand'
import { HelpCommand } from './HelpCommand'
import { PathCommand } from './PathCommand'
import { ProcCommand } from './ProcCommand'
import { SetCommand } from './SetCommand'
import { VersionCommand } from './VersionCommand'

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
    commands.push(new ElytraCommand(baritone))
    return commands
  }
}
