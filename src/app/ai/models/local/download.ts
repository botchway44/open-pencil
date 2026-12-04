import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

import { isTauri } from '@/app/tauri/env'

/** Why a model could not be downloaded, as the desktop app reports it. */
export const DOWNLOAD_FAILURES = [
  'invalid',
  'busy',
  'cancelled',
  'gated',
  'not-found',
  'network',
  'disk',
  'unavailable'
] as const
export type LocalModelDownloadFailure = (typeof DOWNLOAD_FAILURES)[number]

export class LocalModelDownloadError extends Error {
  override readonly name = 'LocalModelDownloadError'

  constructor(readonly reason: LocalModelDownloadFailure) {
    super(`The model could not be downloaded: ${reason}`)
  }
}

export interface DownloadProgress {
  received: number
  /** 0 when the size is not known. */
  total: number
}

interface ProgressEvent extends DownloadProgress {
  id: string
}

function failureOf(error: unknown): LocalModelDownloadFailure {
  const text = typeof error === 'string' ? error : ''
  return DOWNLOAD_FAILURES.find((reason) => reason === text) ?? 'unavailable'
}

/** The id the models folder gives a repository's file, which is also how progress names it. */
export function downloadedModelID(repo: string, file: string): string {
  return `${repo}/${file.split('/').at(-1) ?? file}`
}

/**
 * Downloads a model into the shared models folder, reporting how far it has come, and answers with
 * the model's id. A model already in the folder is not downloaded again.
 */
export async function downloadLocalModel(
  repo: string,
  file: string,
  options: { token?: string; onProgress: (progress: DownloadProgress) => void }
): Promise<string> {
  if (!isTauri()) throw new LocalModelDownloadError('unavailable')
  const id = downloadedModelID(repo, file)
  const stop = await listen<ProgressEvent>('local-model-download', ({ payload }) => {
    if (payload.id === id) options.onProgress({ received: payload.received, total: payload.total })
  })
  try {
    return await invoke<string>('local_model_download', {
      repo,
      file,
      token: options.token?.trim() || null
    })
  } catch (error) {
    throw new LocalModelDownloadError(failureOf(error))
  } finally {
    stop()
  }
}

/** Stops a download that is running; what came stays, so downloading it again carries on. */
export async function cancelLocalModelDownload(repo: string, file: string): Promise<void> {
  if (!isTauri()) return
  await invoke('local_model_download_cancel', { repo, file }).catch(() => undefined)
}
