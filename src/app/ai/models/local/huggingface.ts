import * as v from 'valibot'

const HUB = 'https://huggingface.co'
const SEARCH_LIMIT = 20
const DEADLINE_MS = 15_000

/** A repository of GGUF models, as search lists it. */
export interface HubModel {
  id: string
  downloads: number
  /** Downloading needs a Hugging Face account that accepted the model's license. */
  gated: boolean
}

/** One model file of a repository, a size of the model (its quantization). */
export interface HubFile {
  name: string
  bytes: number
}

export interface HubOptions {
  fetch: typeof fetch
  signal?: AbortSignal
  /** A Hugging Face token, sent only to Hugging Face, for a model that is gated. */
  token?: string
}

const searchSchema = v.array(
  v.object({
    id: v.string(),
    downloads: v.optional(v.number(), 0),
    gated: v.optional(v.union([v.boolean(), v.string()]), false)
  })
)

const treeSchema = v.array(
  v.object({
    type: v.string(),
    path: v.string(),
    size: v.optional(v.number(), 0)
  })
)

async function getJSON(
  url: string,
  { fetch: request, signal, token }: HubOptions
): Promise<unknown> {
  const deadline = AbortSignal.timeout(DEADLINE_MS)
  const response = await request(url, {
    headers: token?.trim() ? { Authorization: `Bearer ${token.trim()}` } : undefined,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  })
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status}`)
  return response.json()
}

/** Repositories of GGUF models matching the words, the most downloaded first. */
export async function searchHub(query: string, options: HubOptions): Promise<HubModel[]> {
  const words = query.trim()
  if (!words) return []
  const url =
    `${HUB}/api/models?search=${encodeURIComponent(words)}&filter=gguf&sort=downloads&direction=-1` +
    `&limit=${SEARCH_LIMIT}&expand[]=gated&expand[]=downloads`
  return v
    .parse(searchSchema, await getJSON(url, options))
    .map((model) => ({ id: model.id, downloads: model.downloads, gated: Boolean(model.gated) }))
}

const isGGUF = (name: string): boolean => name.toLowerCase().endsWith('.gguf')
const isProjector = (name: string): boolean => name.toLowerCase().includes('mmproj')

/** A model split in parts needs all of them, which the finder does not fetch. */
const isSplit = (name: string): boolean => /-\d{5}-of-\d{5}\.gguf$/i.test(name)

/** What a repository offers: the model files, and the vision projector that lets one read images. */
export interface HubRepoFiles {
  files: HubFile[]
  /** The smallest projector, present only for a model that can read images. */
  projector: HubFile | null
}

/** The model files of a repository, smallest first, which suits the computers that have little memory. */
export async function listHubRepo(repo: string, options: HubOptions): Promise<HubRepoFiles> {
  const tree = v.parse(treeSchema, await getJSON(`${HUB}/api/models/${repo}/tree/main`, options))
  const named = tree
    .filter((entry) => entry.type === 'file' && isGGUF(entry.path) && !isSplit(entry.path))
    .map((entry) => ({ name: entry.path, bytes: entry.size }))
    .toSorted((a, b) => a.bytes - b.bytes)
  return {
    files: named.filter((file) => !isProjector(file.name)),
    projector: named.find((file) => isProjector(file.name)) ?? null
  }
}
