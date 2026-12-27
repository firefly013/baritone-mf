// Packer worker: packs chunk snapshots into 2-bit CachedChunks off the main thread.

import { parentPort, workerData } from 'node:worker_threads'
import { ChunkPacker } from '../cache/ChunkPacker'
import { chunkToCacheMessage } from './cacheSerialize'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { CacheChunkMessage, PackRequestMessage } from './protocol'

export function handlePackRequest (message: PackRequestMessage, dimension: DimensionInfo): CacheChunkMessage {
  const chunk = ChunkPacker.packChunk(message.snapshot, dimension)
  return chunkToCacheMessage(chunk)
}

const port = parentPort
if (port !== null) {
  const dimension = (workerData as { dimension: DimensionInfo }).dimension
  port.on('message', (message: PackRequestMessage) => {
    if (message.type !== 'pack') {
      return
    }
    try {
      const packed = handlePackRequest(message, dimension)
      port.postMessage({ type: 'packed', id: message.id, message: packed })
    } catch (err) {
      port.postMessage({
        type: 'packError',
        id: message.id,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
}
