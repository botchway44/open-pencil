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

/** A vision projector is no model of its own, and a model split in parts needs all of them. */
function isChatFile(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    lower.endsWith('.gguf') && !lower.includes('mmproj') && !/-\d{5}-of-\d{5}\.gguf$/.test(lower)
  )
}

/** The model files of a repository, smallest first, which suits the computers that have little memory. */
export async function listHubFiles(repo: string, options: HubOptions): Promise<HubFile[]> {
  const tree = v.parse(treeSchema, await getJSON(`${HUB}/api/models/${repo}/tree/main`, options))
  return tree
    .filter((entry) => entry.type === 'file' && isChatFile(entry.path))
    .map((entry) => ({ name: entry.path, bytes: entry.size }))
    .toSorted((a, b) => a.bytes - b.bytes)
}
