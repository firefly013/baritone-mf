// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/DefaultCommands.java
// (Phase 1 subset: commands whose processes/behaviors exist in Phase 1.)

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { ICommand } from '../../api/command/ICommand'
import { BlacklistCommand } from './BlacklistCommand'
import { ClickCommand } from './ClickCommand'
import { ComeCommand } from './ComeCommand'
import { CommandAlias } from './CommandAlias'
import { ETACommand } from './ETACommand'
import { ExecutionControlCommands } from './ExecutionControlCommands'
import { ExploreCommand } from './ExploreCommand'
import { ExploreFilterCommand } from './ExploreFilterCommand'
import { FarmCommand } from './FarmCommand'
import { FindCommand } from './FindCommand'
import { FollowCommand } from './FollowCommand'
import { ForceCancelCommand } from './ForceCancelCommand'
import { GoalCommand } from './GoalCommand'
import { GotoCommand } from './GotoCommand'
import { HelpCommand } from './HelpCommand'
import { MineCommand } from './MineCommand'
import { PathCommand } from './PathCommand'
import { PickupCommand } from './PickupCommand'
import { ProcCommand } from './ProcCommand'
import { SetCommand } from './SetCommand'
import { ThisWayCommand } from './ThisWayCommand'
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
      new ForceCancelCommand(baritone),
      new MineCommand(baritone),
      new ExploreCommand(baritone),
      new FollowCommand(baritone),
      new FarmCommand(baritone),
      new ComeCommand(baritone),
      new ThisWayCommand(baritone),
      new FindCommand(baritone),
      new PickupCommand(baritone),
      new ClickCommand(baritone),
      new ExploreFilterCommand(baritone),
      new BlacklistCommand(baritone)
    ]
    const prc = new ExecutionControlCommands(baritone)
    commands.push(prc.pauseCommand, prc.resumeCommand, prc.pausedCommand, prc.cancelCommand)
    return commands
  }
}
