// Worker-side world scan handler shared by the path worker runtime's scan role.
//
// Runs the same MineProcess.searchWorld/FasterWorldScanner code as the main-thread fallback,
// but against the worker's WorldMirror (loaded chunks) and MirrorCachedWorld (2-bit cached
// world), reconstructing a CalculationContext from the main-thread snapshot. The scan worker is
// a separate thread from the A* path worker (see PathWorkerClient), so a long synchronous
// search can never delay or block a scan.

import { BlockPos } from '../api/utils/BlockPos'
import { blockByName } from '../utils/Blocks'
import { MineProcess, type MineScanFilter } from '../process/MineProcess'
import { mirrorWorldData } from './mirrorCachedWorld'
import { createCalculationContext } from './workerContext'
import type { BlockDef, BlockState } from '../utils/BlockState'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { IWorldData } from '../api/cache/IWorldData'
import type {
  BlockCoord,
  ScanErrorMessage,
  ScanFilterEntry,
  ScanRequestMessage,
  ScanResultMessage
} from './protocol'
import type { PathWorkerState } from './workerContext'

interface FilterBlockLike {
  getBlock(): BlockDef
}

class DescriptorScanFilter implements MineScanFilter {
  private readonly entries: { block: BlockDef; getBlock(): BlockDef }[]
  private readonly stateIds: ReadonlySet<number>

  constructor (entries: readonly ScanFilterEntry[]) {
    const stateIds = new Set<number>()
    this.entries = entries.map(entry => {
      const block = blockByName(entry.block)
      const filterBlock = { block, getBlock: () => block }
      for (const stateId of entry.stateIds) {
        stateIds.add(stateId)
      }
      return filterBlock
    })
    this.stateIds = stateIds
  }

  blocks (): FilterBlockLike[] {
    return this.entries
  }

  has (state: BlockState): boolean {
    return this.stateIds.has(state.stateId)
  }

  hasStateId (stateId: number): boolean {
    return this.stateIds.has(stateId)
  }
}

function toBlockPos ([x, y, z]: BlockCoord): BlockPos {
  return new BlockPos(x, y, z)
}

function toBlockCoord (pos: { x: number; y: number; z: number }): BlockCoord {
  return [pos.x, pos.y, pos.z]
}

function scanWorldData (state: PathWorkerState, dimension: DimensionInfo): IWorldData & { dimension: DimensionInfo } {
  const base = mirrorWorldData(state.cachedWorld)
  return {
    getCachedWorld: () => state.cachedWorld,
    getWaypoints: () => base.getWaypoints(),
    dimension
  }
}

export function handleScanRequest (
  message: ScanRequestMessage,
  state: PathWorkerState
): ScanResultMessage | ScanErrorMessage {
  try {
    const { context } = createCalculationContext({
      context: message.context,
      dimension: message.dimension,
      worldData: scanWorldData(state, message.dimension)
    }, state)
    if (message.breakCostMultiplier !== undefined) {
      const multiplier = message.breakCostMultiplier
      context.breakCostMultiplierAt = () => multiplier
    }
    const filter = new DescriptorScanFilter(message.filter)
    const alreadyKnown = message.alreadyKnown.map(toBlockPos)
    const blacklist = message.blacklist.map(toBlockPos)
    const dropped = message.dropped.map(toBlockPos)
    const locations = MineProcess.searchWorld(
      context,
      filter,
      message.max,
      alreadyKnown,
      blacklist,
      dropped
    )
    return {
      type: 'scanResult',
      id: message.id,
      locations: locations.map(toBlockCoord),
      dropped: dropped.map(toBlockCoord)
    }
  } catch (error) {
    return {
      type: 'scanError',
      id: message.id,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

