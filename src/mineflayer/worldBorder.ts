// Vanilla 1.21.4 WorldBorder state tracked from clientbound packets.
// Implements Baritone's WorldBorderLike bounds used by BetterWorldBorder.

import type { WorldBorderLike } from '../api/utils/WorldBorderLike'

const DEFAULT_SIZE = 29999984

export interface WorldBorderPacketSource {
  _client: {
    on(event: string, listener: (packet: any) => void): void
  }
}

/**
 * Tracks the vanilla WorldBorder: center, size, and linear size lerp.
 * Packet fields are from the 1.21.4 protocol (initialize_world_border,
 * world_border_center, world_border_size, world_border_lerp_size).
 */
export class WorldBorderTracker implements WorldBorderLike {
  private centerX = 0
  private centerZ = 0
  private oldSize = DEFAULT_SIZE
  private newSize = DEFAULT_SIZE
  private lerpStart = 0
  private lerpDuration = 0
  private readonly now: () => number

  constructor (now: () => number = Date.now) {
    this.now = now
  }

  attach (bot: WorldBorderPacketSource): void {
    bot._client.on('initialize_world_border', (packet: any) => this.handleInitialize(packet))
    bot._client.on('world_border_center', (packet: any) => this.setCenter(packet.x, packet.z))
    bot._client.on('world_border_size', (packet: any) => this.setSize(packet.diameter))
    bot._client.on('world_border_lerp_size', (packet: any) => {
      this.setSizeBetween(packet.oldDiameter, packet.newDiameter, packet.speed)
    })
  }

  handleInitialize (packet: { x: number; z: number; oldDiameter: number; newDiameter: number; speed: number }): void {
    this.setCenter(packet.x, packet.z)
    this.setSize(packet.oldDiameter)
    if (packet.oldDiameter !== packet.newDiameter) {
      this.setSizeBetween(packet.oldDiameter, packet.newDiameter, packet.speed)
    }
  }

  setCenter (x: number, z: number): void {
    this.centerX = x
    this.centerZ = z
  }

  setSize (size: number): void {
    this.oldSize = size
    this.newSize = size
    this.lerpDuration = 0
  }

  setSizeBetween (oldSize: number, newSize: number, lerpTime: number): void {
    if (lerpTime <= 0) {
      this.setSize(newSize)
      return
    }
    this.oldSize = oldSize
    this.newSize = newSize
    this.lerpStart = this.now()
    this.lerpDuration = lerpTime
  }

  getSize (): number {
    if (this.lerpDuration <= 0) {
      return this.newSize
    }
    const elapsed = this.now() - this.lerpStart
    if (elapsed >= this.lerpDuration) {
      this.oldSize = this.newSize
      this.lerpDuration = 0
      return this.newSize
    }
    const t = Math.max(0, Math.min(1, elapsed / this.lerpDuration))
    return this.oldSize + (this.newSize - this.oldSize) * t
  }

  getCenterX (): number {
    return this.centerX
  }

  getCenterZ (): number {
    return this.centerZ
  }

  getMinX (): number {
    return this.centerX - this.getSize() / 2
  }

  getMaxX (): number {
    return this.centerX + this.getSize() / 2
  }

  getMinZ (): number {
    return this.centerZ - this.getSize() / 2
  }

  getMaxZ (): number {
    return this.centerZ + this.getSize() / 2
  }
}
