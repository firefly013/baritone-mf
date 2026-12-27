// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockOptionalMeta.java
// (Phase 1 subset: block/state matching; item-stack drop hashes arrive with InventoryBehavior.)

import { BlockState, type BlockDef } from '../../utils/BlockState'
import { getBlockDefForName, getRegistryBlock } from '../../utils/BlockRegistry'
import { ResourceLocation } from '../../utils/ResourceLocation'

// id or id[] or id[properties] where id and properties are any text with at least one character
const PATTERN = /^(?<id>.+?)(?:\[(?<properties>.+?)?\])?$/

function javaSplit (raw: string, separator: string): string[] {
  if (raw === '') {
    return ['']
  }
  const parts = raw.split(separator)
  while (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop()
  }
  return parts
}

function propertyValueEquals (
  expected: string | number | boolean,
  actual: string | number | boolean | undefined
): boolean {
  if (typeof expected === 'boolean' || typeof actual === 'boolean') {
    return expected === actual
  }
  if (typeof expected === 'number' || typeof actual === 'number') {
    return Number(expected) === Number(actual)
  }
  return expected === actual
}

function resolveBlock (id: string): BlockDef {
  const location = ResourceLocation.tryParse(id)
  if (location === null || location.namespace !== 'minecraft') {
    throw new Error(`Invalid block name ${id}`)
  }
  try {
    return getBlockDefForName(location.path)
  } catch {
    throw new Error(`Invalid block name ${id}`)
  }
}

function parseProperties (
  block: BlockDef,
  raw: string
): Map<string, string | number | boolean> {
  const rawProperties = new Map<string, string>()
  for (const pair of javaSplit(raw, ',')) {
    const parts = javaSplit(pair, '=')
    if (parts.length !== 2) {
      throw new Error(`"${pair}" is not a valid property-value pair`)
    }
    const [rawKey, rawValue] = parts as [string, string]
    if (rawProperties.has(rawKey)) {
      throw new Error(`Multiple entries with same key: ${rawKey}`)
    }
    rawProperties.set(rawKey, rawValue)
  }
  const validated = BlockState.fromName(block.name, Object.fromEntries(rawProperties))
  const normalized = new Map<string, string | number | boolean>()
  for (const key of rawProperties.keys()) {
    const value = validated.getValue(key)
    if (value === undefined) {
      throw new Error(`"${key}" is not a valid property on ${block.name}`)
    }
    normalized.set(key, value)
  }
  return normalized
}

function statesForProperties (
  block: BlockDef,
  properties: Map<string, string | number | boolean>
): Set<BlockState> {
  const states = new Set<BlockState>()
  const registryBlock = getRegistryBlock(block.name)
  for (let stateId = registryBlock.minStateId; stateId <= registryBlock.maxStateId; stateId++) {
    const state = BlockState.fromStateId(stateId)
    let matches = true
    for (const [key, value] of properties) {
      if (!propertyValueEquals(value, state.getValue(key))) {
        matches = false
        break
      }
    }
    if (matches) {
      states.add(state)
    }
  }
  return states
}

export class BlockOptionalMeta {
  private readonly block: BlockDef
  private readonly propertiesDescription: string
  private readonly blockstates: Set<BlockState>
  private readonly stateIds: Set<number>

  constructor (block: BlockDef)
  constructor (selector: string)
  constructor (blockOrSelector: BlockDef | string) {
    if (typeof blockOrSelector === 'string') {
      const matcher = PATTERN.exec(blockOrSelector)
      if (matcher === null) {
        throw new Error('invalid block selector')
      }
      const selectorId = matcher.groups?.id ?? ''
      const rawProperties = matcher.groups?.properties
      this.block = resolveBlock(selectorId)
      const properties = rawProperties === undefined || rawProperties === ''
        ? new Map<string, string | number | boolean>()
        : parseProperties(this.block, rawProperties)
      this.propertiesDescription = rawProperties === undefined
        ? '{}'
        : `{${rawProperties.replaceAll('=', ':')}}`
      this.blockstates = statesForProperties(this.block, properties)
    } else {
      this.block = blockOrSelector
      this.propertiesDescription = '{}'
      this.blockstates = statesForProperties(this.block, new Map())
    }
    this.stateIds = new Set([...this.blockstates].map(state => state.stateId))
  }

  getBlock (): BlockDef {
    return this.block
  }

  matches (block: BlockDef): boolean
  matches (state: BlockState): boolean
  matches (value: BlockDef | BlockState): boolean {
    if (value instanceof BlockState) {
      return value.getBlock().id === this.block.id && this.stateIds.has(value.stateId)
    }
    return value.id === this.block.id
  }

  getAnyBlockState (): BlockState | null {
    const first = this.blockstates.values().next()
    return first.done ? null : first.value
  }

  getAllBlockStates (): Set<BlockState> {
    return this.blockstates
  }

  stateHashes (): ReadonlySet<number> {
    return this.stateIds
  }

  toString (): string {
    return `BlockOptionalMeta{block=Block{minecraft:${this.block.name}},properties=${this.propertiesDescription}}`
  }
}
