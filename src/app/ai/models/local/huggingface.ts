import * as v from 'valibot'

const HUB = 'https://huggingface.co'
const SEARCH_LIMIT = 20
const DEADLINE_MS = 15_000

/** What a model is stored as: GGUF runs on llama.cpp, MLX on Apple silicon through `mlx-lm`. */
export type ModelFormat = 'gguf' | 'mlx'

/** A repository of GGUF or MLX models, as search lists it. */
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

/** Repositories of GGUF (or MLX) models matching the words, the most downloaded first. */
export async function searchHub(
  query: string,
  options: HubOptions,
  format: ModelFormat = 'gguf'
): Promise<HubModel[]> {
  const words = query.trim()
  if (!words) return []
  const url =
    `${HUB}/api/models?search=${encodeURIComponent(words)}&filter=${format}&sort=downloads&direction=-1` +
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
  /**
   * An MLX model is a folder of files, all needed: these, the weights last, so the model shows up
   * only once they are all there. Its one `files` entry stands for the whole and holds its size.
   */
  bundle?: HubFile[]
}

/** The files of an MLX repository that make it run: weights, tokenizer, config and templates. */
const isMLXFile = (name: string): boolean =>
  !name.includes('/') &&
  !name.startsWith('.') &&
  name.toLowerCase() !== 'readme.md' &&
  /\.(safetensors|json|txt|model|jinja|tiktoken)$/i.test(name)

/** The model files of a repository, smallest first, which suits the computers that have little memory. */
export async function listHubRepo(
  repo: string,
  options: HubOptions,
  format: ModelFormat = 'gguf'
): Promise<HubRepoFiles> {
  const tree = v.parse(treeSchema, await getJSON(`${HUB}/api/models/${repo}/tree/main`, options))
  if (format === 'mlx') {
    const bundle = tree
      .filter((entry) => entry.type === 'file' && isMLXFile(entry.path))
      .map((entry) => ({ name: entry.path, bytes: entry.size }))
      // Weights come last: before them the folder is not yet a model, and no one can start it.
      .toSorted(
        (a, b) =>
          Number(a.name.endsWith('.safetensors')) - Number(b.name.endsWith('.safetensors')) ||
          a.bytes - b.bytes
      )
    const hasWeights = bundle.some((file) => file.name.endsWith('.safetensors'))
    const hasConfig = bundle.some((file) => file.name === 'config.json')
    if (!hasWeights || !hasConfig) return { files: [], projector: null }
    const total = bundle.reduce((sum, file) => sum + file.bytes, 0)
    return {
      files: [{ name: repo.split('/').at(-1) ?? repo, bytes: total }],
      projector: null,
      bundle
    }
  }
  const named = tree
    .filter((entry) => entry.type === 'file' && isGGUF(entry.path) && !isSplit(entry.path))
    .map((entry) => ({ name: entry.path, bytes: entry.size }))
    .toSorted((a, b) => a.bytes - b.bytes)
  return {
    files: named.filter((file) => !isProjector(file.name)),
    projector: named.find((file) => isProjector(file.name)) ?? null
  }
}
