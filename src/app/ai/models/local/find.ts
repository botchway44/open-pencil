import { reactive, ref } from 'vue'

import {
  cancelLocalModelDownload,
  downloadedModelID,
  downloadLocalModel,
  LocalModelDownloadError,
  type DownloadProgress,
  type LocalModelDownloadFailure
} from '@/app/ai/models/local/download'
import {
  listHubRepo,
  searchHub,
  type HubFile,
  type HubModel,
  type HubRepoFiles
} from '@/app/ai/models/local/huggingface'
import { resolveHuggingFaceToken } from '@/app/settings/credentials/media'
import { isTauri } from '@/app/tauri/env'
import { tauriFetch } from '@/app/tauri/http'

export type FinderState = 'idle' | 'loading' | 'ready' | 'failed'

export interface FileDownload {
  state: 'downloading' | 'done' | 'failed'
  received: number
  total: number
  reason?: LocalModelDownloadFailure
}

/** Where the finder reads Hugging Face and downloads from, which tests replace. */
export interface FinderSource {
  search: (query: string, signal: AbortSignal) => Promise<HubModel[]>
  files: (repo: string, signal: AbortSignal) => Promise<HubRepoFiles>
  download: (
    repo: string,
    file: string,
    onProgress: (progress: DownloadProgress) => void
  ) => Promise<string>
  cancel: (repo: string, file: string) => Promise<void>
}

async function hub(signal: AbortSignal) {
  return {
    fetch: isTauri() ? tauriFetch : globalThis.fetch.bind(globalThis),
    signal,
    token: (await resolveHuggingFaceToken()) ?? undefined
  }
}

export const HUGGING_FACE_SOURCE: FinderSource = {
  search: async (query, signal) => searchHub(query, await hub(signal)),
  files: async (repo, signal) => listHubRepo(repo, await hub(signal)),
  download: async (repo, file, onProgress) =>
    downloadLocalModel(repo, file, {
      token: (await resolveHuggingFaceToken()) ?? undefined,
      onProgress
    }),
  cancel: cancelLocalModelDownload
}

/**
 * Searching Hugging Face for a model to run on this computer and downloading one of its files into
 * the shared models folder. A file already in the folder is not downloaded again; the models folder
 * answers at once. `downloaded` hears the id of each model that is in the folder, so it can be used.
 */
export function useModelFinder(
  downloaded: (id: string) => void,
  source: FinderSource = HUGGING_FACE_SOURCE
) {
  const query = ref('')
  const results = ref<HubModel[]>([])
  const searchState = ref<FinderState>('idle')
  const chosen = ref<HubModel | null>(null)
  const files = ref<HubFile[]>([])
  /** Fetched with a model, so the model can read images. */
  const projector = ref<HubFile | null>(null)
  const filesState = ref<FinderState>('idle')
  const downloads = reactive<Record<string, FileDownload>>({})
  let reading = 0
  let request: AbortController | null = null

  async function search(): Promise<void> {
    const mine = ++reading
    request?.abort()
    const controller = (request = new AbortController())
    chosen.value = null
    files.value = []
    projector.value = null
    filesState.value = 'idle'
    if (!query.value.trim()) {
      results.value = []
      searchState.value = 'idle'
      return
    }
    searchState.value = 'loading'
    try {
      const found = await source.search(query.value, controller.signal)
      if (mine !== reading) return
      results.value = found
      searchState.value = 'ready'
    } catch {
      if (mine !== reading) return
      results.value = []
      searchState.value = 'failed'
    }
  }

  async function choose(model: HubModel | null): Promise<void> {
    const mine = ++reading
    request?.abort()
    const controller = (request = new AbortController())
    chosen.value = model
    files.value = []
    projector.value = null
    if (!model) {
      filesState.value = 'idle'
      return
    }
    filesState.value = 'loading'
    try {
      const listed = await source.files(model.id, controller.signal)
      if (mine !== reading) return
      files.value = listed.files
      projector.value = listed.projector
      filesState.value = 'ready'
    } catch {
      if (mine !== reading) return
      filesState.value = 'failed'
    }
  }

  const stopped = new Set<string>()

  /** Stops a download that is running and puts the file back as it was before it started. */
  async function cancel(repo: string, file: HubFile): Promise<void> {
    const id = downloadedModelID(repo, file.name)
    if (downloads[id]?.state !== 'downloading') return
    stopped.add(id)
    await source.cancel(repo, file.name)
    if (projector.value) await source.cancel(repo, projector.value.name)
  }

  async function download(repo: string, file: HubFile): Promise<void> {
    const id = downloadedModelID(repo, file.name)
    if (downloads[id]?.state === 'downloading') return
    stopped.delete(id)
    downloads[id] = { state: 'downloading', received: 0, total: file.bytes }
    try {
      const modelID = await source.download(repo, file.name, ({ received, total }) => {
        downloads[id] = { state: 'downloading', received, total: total || file.bytes }
      })
      // A model that reads images is no use without its projector, so it comes too.
      if (stopped.has(id)) throw new LocalModelDownloadError('cancelled')
      if (projector.value) await source.download(repo, projector.value.name, () => undefined)
      downloads[id] = { state: 'done', received: file.bytes, total: file.bytes }
      downloaded(modelID)
    } catch (error) {
      if (stopped.has(id) || (error instanceof LocalModelDownloadError && error.reason === 'cancelled')) {
        // Stopped on purpose: the file is offered again, not reported as a failure.
        Reflect.deleteProperty(downloads, id)
        return
      }
      downloads[id] = {
        state: 'failed',
        received: 0,
        total: file.bytes,
        reason: error instanceof LocalModelDownloadError ? error.reason : 'network'
      }
    }
  }

  return {
    query,
    results,
    searchState,
    chosen,
    files,
    filesState,
    downloads,
    cancel,
    search,
    choose,
    download
  }
}
