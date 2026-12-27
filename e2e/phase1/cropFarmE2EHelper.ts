import { Vec3 } from 'vec3'
import type { ServerHarness } from '../harness/server'
import { clearArena, FLOOR_Y, STAND_Y } from './terrain'

export interface WheatCropFarmArena {
  start: Vec3
  /** Mature wheat[age=7] on farmland at (2, 99, 1); crop cell y = STAND_Y. */
  matureCrop: Vec3
  /** Immature wheat[age=0] on farmland at (1, 99, 1); crop cell y = STAND_Y. */
  immatureCrop: Vec3
  matureFarmland: Vec3
  immatureFarmland: Vec3
}

/**
 * Two-cell wheat patch on the usual stone arena floor: mature wheat on one farmland cell and
 * immature wheat on the other, with wheat seeds and a single bone meal in the inventory.
 * Random ticks are disabled so crop ages only change through the bot's bone meal click (the
 * caller restores randomTickSpeed in finally), and one bone meal always leaves wheat immature
 * (vanilla bonemeal growth is +2..5 age).
 */
export function wheatCropFarmArena(server: ServerHarness, player: string): WheatCropFarmArena {
  const arena = clearArena(server, player)
  server.sendCommand('kill @e[type=!player]')
  server.sendCommand('gamerule randomTickSpeed 0')

  const immatureFarmland = new Vec3(1, FLOOR_Y, 1)
  const matureFarmland = new Vec3(2, FLOOR_Y, 1)
  const immatureCrop = new Vec3(1, STAND_Y, 1)
  const matureCrop = new Vec3(2, STAND_Y, 1)

  for (const farmland of [matureFarmland, immatureFarmland]) {
    server.sendCommand(`setblock ${farmland.x} ${FLOOR_Y - 1} ${farmland.z} stone`)
    server.sendCommand(`setblock ${farmland.x} ${farmland.y} ${farmland.z} farmland[moisture=7]`)
  }
  server.sendCommand(`setblock ${matureCrop.x} ${matureCrop.y} ${matureCrop.z} wheat[age=7]`)
  server.sendCommand(`setblock ${immatureCrop.x} ${immatureCrop.y} ${immatureCrop.z} wheat[age=0]`)
  server.sendCommand(`give ${player} wheat_seeds 8`)
  server.sendCommand(`give ${player} bone_meal 1`)

  return { start: arena.start, matureCrop, immatureCrop, matureFarmland, immatureFarmland }
}
