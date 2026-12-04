import type { LocalnessClient } from '../client'
import { LocalnessError } from '../errors'

export interface LocalOnlyInfo {
  /** False on a server without the feature; nothing to adopt there. */
  supported: boolean
  adoptedAt: string | null
  keys: string[]
}

export async function fetchLocalOnly(
  client: LocalnessClient,
): Promise<LocalOnlyInfo> {
  try {
    return { supported: true, ...(await client.localOnly()) }
  } catch (error) {
    if (error instanceof LocalnessError && error.code === 'not-found') {
      return { supported: false, adoptedAt: null, keys: [] }
    }
    throw error
  }
}
