import { Vec3 } from 'vec3'
import { describe, expect, it } from 'vitest'
import { BlockPlaceContext, blockForBlockItem, getStateForPlacement } from '../../src/utils/BlockPlacement'
import { BlockState } from '../../src/utils/BlockState'
import { registry } from '../../src/utils/BlockRegistry'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { item, TestPlayer, TestWorld } from '../pathing/movement/helpers'

const TARGET = new BetterBlockPos(0, 64, 0)

interface PlaceOptions {
  yaw?: number
  /** Offset from the vertical centre of a horizontal clicked face (in blocks). */
  clickYOffset?: number
  /** Skip making the clicked block solid (for air-click replacement tests). */
  airClick?: boolean
}

/**
 * Builds a BlockPlaceContext placing the item at TARGET through `face`. Unless `airClick`,
 * the clicked block on the opposite side is solid stone so replaceClicked is false (matching
 * a real in-world placement).
 */
function place (
  nameOrItem: string,
  world: TestWorld,
  face: Direction,
  opts: PlaceOptions = {}
): { state: BlockState | null, context: BlockPlaceContext } {
  const hitBlockPos = TARGET.relative(face.getOpposite())
  if (opts.airClick === true) {
    world.set(hitBlockPos.x, hitBlockPos.y, hitBlockPos.z, 'air')
  } else {
    world.set(hitBlockPos.x, hitBlockPos.y, hitBlockPos.z, 'stone')
  }
  const clickLocation = new Vec3(
    hitBlockPos.x + 0.5 + face.getStepX() * 0.5,
    hitBlockPos.y + 0.5 + face.getStepY() * 0.5 + (opts.clickYOffset ?? 0),
    hitBlockPos.z + 0.5 + face.getStepZ() * 0.5
  )
  const player = new TestPlayer({ pos: { x: 0.5, y: 65, z: 0.5 }, yaw: opts.yaw ?? 0, pitch: 0 })
  const hit = new BlockHitResult(clickLocation, face, hitBlockPos, false)
  const context = new BlockPlaceContext(world, player, 'main_hand', item(nameOrItem), hit)
  const block = blockForBlockItem(nameOrItem)
  if (block === null) throw new Error(`${nameOrItem} is not a BlockItem`)
  return { state: getStateForPlacement(block, context), context }
}

function solidFloorWorld (): TestWorld {
  const world = new TestWorld()
  world.set(0, 63, 0, 'stone')
  return world
}

describe('BlockPlacement trapdoors (TrapDoorBlock#getStateForPlacement)', () => {
  it('handles solid vertical clicked faces without throwing', () => {
    // Clicking the top of a solid block places above it (replaceClicked=false, face UP).
    const upWorld = new TestWorld()
    const up = place('oak_trapdoor', upWorld, Direction.UP)
    expect(up.context.replacingClickedOnBlock()).toBe(false)
    expect(up.state?.getValue('facing')).toBe('north')
    expect(up.state?.getValue('half')).toBe('bottom')
    expect(up.state?.getValue('open')).toBe(false)
    expect(up.state?.getValue('powered')).toBe(false)

    // Clicking the underside of a solid block places below it (replaceClicked=false, face DOWN).
    const downWorld = new TestWorld()
    const down = place('oak_trapdoor', downWorld, Direction.DOWN)
    expect(down.context.replacingClickedOnBlock()).toBe(false)
    expect(down.state?.getValue('facing')).toBe('north')
    expect(down.state?.getValue('half')).toBe('top')
  })

  it('uses the clicked horizontal face for facing and click height for half', () => {
    const lowWorld = new TestWorld()
    const low = place('oak_trapdoor', lowWorld, Direction.NORTH, { clickYOffset: -0.2 })
    expect(low.context.replacingClickedOnBlock()).toBe(false)
    expect(low.state?.getValue('facing')).toBe('north')
    expect(low.state?.getValue('half')).toBe('bottom')

    const highWorld = new TestWorld()
    const high = place('oak_trapdoor', highWorld, Direction.NORTH, { clickYOffset: 0.3 })
    expect(high.context.replacingClickedOnBlock()).toBe(false)
    expect(high.state?.getValue('facing')).toBe('north')
    expect(high.state?.getValue('half')).toBe('top')

    const eastWorld = new TestWorld()
    const east = place('oak_trapdoor', eastWorld, Direction.EAST, { clickYOffset: 0.3 })
    expect(east.state?.getValue('facing')).toBe('east')
    expect(east.state?.getValue('half')).toBe('top')
  })

  it('uses the horizontal opposite when replacing the clicked block', () => {
    const world = new TestWorld()
    const { state, context } = place('oak_trapdoor', world, Direction.UP, { airClick: true })
    expect(context.replacingClickedOnBlock()).toBe(true)
    expect(state?.getValue('facing')).toBe('north')
    expect(state?.getValue('half')).toBe('bottom')
  })
})

describe('BlockPlacement fence and pane connections', () => {
  it('connects all wooden fences to each other but not to nether_brick_fence', () => {
    const world = solidFloorWorld()
    world.set(1, 64, 0, 'birch_fence')
    expect(place('oak_fence', world, Direction.UP).state?.getValue('east')).toBe(true)

    const nether = solidFloorWorld()
    nether.set(1, 64, 0, 'nether_brick_fence')
    expect(place('oak_fence', nether, Direction.UP).state?.getValue('east')).toBe(false)

    const sameNether = solidFloorWorld()
    sameNether.set(1, 64, 0, 'nether_brick_fence')
    expect(place('nether_brick_fence', sameNether, Direction.UP).state?.getValue('east')).toBe(true)
  })

  it('fence gate connection checks the gate facing axis', () => {
    const connecting = solidFloorWorld()
    connecting.set(1, 64, 0, BlockState.fromName('oak_fence_gate', { facing: 'north' }))
    expect(place('oak_fence', connecting, Direction.UP).state?.getValue('east')).toBe(true)

    const perpendicular = solidFloorWorld()
    perpendicular.set(1, 64, 0, BlockState.fromName('oak_fence_gate', { facing: 'east' }))
    expect(place('oak_fence', perpendicular, Direction.UP).state?.getValue('east')).toBe(false)
  })

  it('excludes Block#isExceptionForConnection blocks from sturdy fence connections', () => {
    for (const [block, prop] of [
      ['pumpkin', 'east'],
      ['jack_o_lantern', 'east'],
      ['melon', 'east'],
      ['carved_pumpkin', 'east'],
      ['white_shulker_box', 'east'],
      ['oak_leaves', 'east']
    ] as const) {
      const world = solidFloorWorld()
      world.set(1, 64, 0, block)
      expect(place('oak_fence', world, Direction.UP).state?.getValue(prop), block).toBe(false)
    }
    const stone = solidFloorWorld()
    stone.set(1, 64, 0, 'stone')
    expect(place('oak_fence', stone, Direction.UP).state?.getValue('east')).toBe(true)
  })

  it('connects all glass panes and iron bars to each other and to walls/sturdy faces', () => {
    const mixed = solidFloorWorld()
    mixed.set(1, 64, 0, 'red_stained_glass_pane')
    expect(place('glass_pane', mixed, Direction.UP).state?.getValue('east')).toBe(true)

    const bars = solidFloorWorld()
    bars.set(1, 64, 0, 'iron_bars')
    expect(place('glass_pane', bars, Direction.UP).state?.getValue('east')).toBe(true)

    const pane = solidFloorWorld()
    pane.set(1, 64, 0, 'blue_stained_glass_pane')
    expect(place('iron_bars', pane, Direction.UP).state?.getValue('east')).toBe(true)

    const wall = solidFloorWorld()
    wall.set(1, 64, 0, 'cobblestone_wall')
    expect(place('glass_pane', wall, Direction.UP).state?.getValue('east')).toBe(true)

    const stone = solidFloorWorld()
    stone.set(1, 64, 0, 'stone')
    expect(place('glass_pane', stone, Direction.UP).state?.getValue('east')).toBe(true)

    const pumpkin = solidFloorWorld()
    pumpkin.set(1, 64, 0, 'pumpkin')
    expect(place('glass_pane', pumpkin, Direction.UP).state?.getValue('east')).toBe(false)

    const leaves = solidFloorWorld()
    leaves.set(1, 64, 0, 'oak_leaves')
    expect(place('glass_pane', leaves, Direction.UP).state?.getValue('east')).toBe(false)

    const box = solidFloorWorld()
    box.set(1, 64, 0, 'shulker_box')
    expect(place('glass_pane', box, Direction.UP).state?.getValue('east')).toBe(false)
  })
})

describe('BlockPlacement waterlogging', () => {
  it('marks waterlogged blocks in flowing water (fluid type WATER, level 1)', () => {
    const slabWorld = solidFloorWorld()
    slabWorld.set(0, 64, 0, BlockState.fromName('water', { level: 1 }))
    const slab = place('oak_slab', slabWorld, Direction.UP)
    expect(slab.state?.getValue('waterlogged')).toBe(true)

    const fenceWorld = solidFloorWorld()
    fenceWorld.set(0, 64, 0, BlockState.fromName('water', { level: 3 }))
    const fence = place('oak_fence', fenceWorld, Direction.UP)
    expect(fence.state?.getValue('waterlogged')).toBe(true)
  })
})

describe('BlockPlacement rails', () => {
  it('sets shape from horizontal facing and waterlogged from fluid type WATER', () => {
    const ns = place('rail', solidFloorWorld(), Direction.UP, { yaw: 0 })
    expect(ns.state?.getValue('shape')).toBe('north_south')
    expect(ns.state?.getValue('waterlogged')).toBe(false)

    const north = place('rail', solidFloorWorld(), Direction.UP, { yaw: 180 })
    expect(north.state?.getValue('shape')).toBe('north_south')

    const ew = place('rail', solidFloorWorld(), Direction.UP, { yaw: 90 })
    expect(ew.state?.getValue('shape')).toBe('east_west')

    const ewOpposite = place('rail', solidFloorWorld(), Direction.UP, { yaw: 270 })
    expect(ewOpposite.state?.getValue('shape')).toBe('east_west')

    const wetWorld = solidFloorWorld()
    wetWorld.set(0, 64, 0, BlockState.fromName('water', { level: 2 }))
    const wet = place('rail', wetWorld, Direction.UP, { yaw: 90 })
    expect(wet.state?.getValue('shape')).toBe('east_west')
    expect(wet.state?.getValue('waterlogged')).toBe(true)
  })
})

describe('BlockPlacement tripwire', () => {
  it('predicts hook/string connections and default attached/disarmed/powered flags', () => {
    const world = solidFloorWorld()
    world.set(0, 64, -1, BlockState.fromName('tripwire_hook', { facing: 'south' }))
    world.set(1, 64, 0, BlockState.fromName('tripwire_hook', { facing: 'west' }))
    world.set(0, 64, 1, BlockState.fromName('tripwire'))
    world.set(-1, 64, 0, BlockState.fromName('tripwire_hook', { facing: 'north' }))
    const { state } = place('tripwire', world, Direction.UP)
    expect(state?.getValue('north')).toBe(true)
    expect(state?.getValue('east')).toBe(true)
    expect(state?.getValue('south')).toBe(true)
    expect(state?.getValue('west')).toBe(false)
    expect(state?.getValue('attached')).toBe(false)
    expect(state?.getValue('disarmed')).toBe(false)
    expect(state?.getValue('powered')).toBe(false)
  })
})

describe('BlockPlacement redstone wire', () => {
  it('predicts vanilla cross/straight connection fallbacks and power 0', () => {
    const isolated = place('redstone', solidFloorWorld(), Direction.UP).state
    expect(isolated?.getValue('north')).toBe('side')
    expect(isolated?.getValue('east')).toBe('side')
    expect(isolated?.getValue('south')).toBe('side')
    expect(isolated?.getValue('west')).toBe('side')
    expect(Number(isolated?.getValue('power'))).toBe(0)

    const northWire = solidFloorWorld()
    northWire.set(0, 64, -1, 'redstone_wire')
    const northState = place('redstone', northWire, Direction.UP).state
    expect(northState?.getValue('north')).toBe('side')
    expect(northState?.getValue('south')).toBe('side')
    expect(northState?.getValue('east')).toBe('none')
    expect(northState?.getValue('west')).toBe('none')
    expect(Number(northState?.getValue('power'))).toBe(0)

    const eastWire = solidFloorWorld()
    eastWire.set(1, 64, 0, 'redstone_wire')
    const eastState = place('redstone', eastWire, Direction.UP).state
    expect(eastState?.getValue('east')).toBe('side')
    expect(eastState?.getValue('west')).toBe('side')
    expect(eastState?.getValue('north')).toBe('none')
    expect(eastState?.getValue('south')).toBe('none')
  })

  it('connects to signal sources, repeaters along facing, and observers facing the wire', () => {
    const lever = solidFloorWorld()
    lever.set(1, 64, 0, 'lever')
    const leverState = place('redstone', lever, Direction.UP).state
    expect(leverState?.getValue('east')).toBe('side')
    expect(leverState?.getValue('west')).toBe('side')
    expect(leverState?.getValue('north')).toBe('none')
    expect(leverState?.getValue('south')).toBe('none')

    const repeaterFacing = solidFloorWorld()
    repeaterFacing.set(0, 64, -1, BlockState.fromName('repeater', { facing: 'north' }))
    const repeaterFacingState = place('redstone', repeaterFacing, Direction.UP).state
    expect(repeaterFacingState?.getValue('north')).toBe('side')
    expect(repeaterFacingState?.getValue('south')).toBe('side')

    const repeaterPerpendicular = solidFloorWorld()
    repeaterPerpendicular.set(0, 64, -1, BlockState.fromName('repeater', { facing: 'east' }))
    repeaterPerpendicular.set(1, 64, 0, 'redstone_wire')
    const perpendicularState = place('redstone', repeaterPerpendicular, Direction.UP).state
    expect(perpendicularState?.getValue('north')).toBe('none')
    expect(perpendicularState?.getValue('east')).toBe('side')
    expect(perpendicularState?.getValue('west')).toBe('side')

    const observerFacing = solidFloorWorld()
    observerFacing.set(0, 64, -1, BlockState.fromName('observer', { facing: 'north' }))
    const observerState = place('redstone', observerFacing, Direction.UP).state
    expect(observerState?.getValue('north')).toBe('side')
    expect(observerState?.getValue('south')).toBe('side')
  })

  it('predicts upward, downward, and conductor-blocked connections', () => {
    const upWorld = solidFloorWorld()
    upWorld.set(1, 64, 0, 'stone')
    upWorld.set(1, 65, 0, 'redstone_wire')
    const upState = place('redstone', upWorld, Direction.UP).state
    expect(upState?.getValue('east')).toBe('up')

    const downWorld = solidFloorWorld()
    downWorld.set(1, 64, 0, 'air')
    downWorld.set(1, 63, 0, 'redstone_wire')
    const downState = place('redstone', downWorld, Direction.UP).state
    expect(downState?.getValue('east')).toBe('side')

    const blockedUp = solidFloorWorld()
    blockedUp.set(0, 65, 0, 'stone')
    blockedUp.set(1, 64, 0, 'stone')
    blockedUp.set(1, 65, 0, 'redstone_wire')
    blockedUp.set(0, 64, 1, 'redstone_wire')
    const blockedState = place('redstone', blockedUp, Direction.UP).state
    expect(blockedState?.getValue('east')).toBe('none')
  })

  it('respects vanilla isRedstoneConductor overrides for soul_sand, mud, trial_spawner and vault', () => {
    for (const conductor of ['soul_sand', 'mud']) {
      const world = solidFloorWorld()
      // a connected north wire avoids the isolated-wire cross fallback that fills every side
      world.set(0, 64, -1, 'redstone_wire')
      world.set(1, 64, 0, conductor)
      world.set(1, 63, 0, 'redstone_wire')
      const placed = place('redstone', world, Direction.UP).state
      expect(placed?.getValue('north')).toBe('side')
      expect(placed?.getValue('east')).toBe('none')
    }
    for (const nonConductor of ['trial_spawner', 'vault']) {
      const world = solidFloorWorld()
      world.set(0, 64, -1, 'redstone_wire')
      world.set(1, 64, 0, nonConductor)
      world.set(1, 63, 0, 'redstone_wire')
      const placed = place('redstone', world, Direction.UP).state
      expect(placed?.getValue('north')).toBe('side')
      expect(placed?.getValue('east')).toBe('side')
    }
  })
})

describe('BlockPlacement BlockItem probe', () => {
  it('does not throw for any of the 955 registered BlockItems on any solid clicked face', () => {
    const registryData = registry as unknown as { itemsArray: { name: string }[] }
    const blockItems = registryData.itemsArray
      .map(entry => entry.name)
      .filter(name => blockForBlockItem(name) !== null)
    expect(blockItems).toHaveLength(955)

    const world = new TestWorld()
    const player = new TestPlayer({ pos: { x: 0.5, y: 65, z: 0.5 }, yaw: 0, pitch: 0 })
    for (const direction of Direction.values()) {
      const pos = TARGET.relative(direction)
      world.set(pos.x, pos.y, pos.z, 'stone')
    }
    for (const name of blockItems) {
      const block = blockForBlockItem(name)!
      for (const face of Direction.values()) {
        const hitBlockPos = TARGET.relative(face.getOpposite())
        const hit = new BlockHitResult(
          new Vec3(
            hitBlockPos.x + 0.5 + face.getStepX() * 0.5,
            hitBlockPos.y + 0.5 + face.getStepY() * 0.5,
            hitBlockPos.z + 0.5 + face.getStepZ() * 0.5
          ),
          face,
          hitBlockPos,
          false
        )
        const context = new BlockPlaceContext(world, player, 'main_hand', item(name), hit)
        expect(context.replacingClickedOnBlock(), `${name} ${face.name}`).toBe(false)
        const state = getStateForPlacement(block, context)
        if (state !== null) {
          expect(state.toString().startsWith('Block{minecraft:'), `${name} ${face.name}`).toBe(true)
        }
      }
    }
  })
})
