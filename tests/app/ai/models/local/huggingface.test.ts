import { describe, expect, test } from 'bun:test'

import { listHubRepo, searchHub } from '@/app/ai/models/local/huggingface'

function answering(body: unknown, seen: { url?: string; auth?: string | null } = {}) {
  return async (url: RequestInfo | URL, init?: RequestInit) => {
    seen.url = String(url)
    seen.auth = new Headers(init?.headers).get('authorization')
    return Response.json(body)
  }
}

describe('searching Hugging Face', () => {
  test('asks for GGUF models, the most downloaded first, and reads whether each is gated', async () => {
    const seen: { url?: string } = {}
    const found = await searchHub('gemma 4', {
      fetch: answering(
        [
          { id: 'unsloth/gemma-4-GGUF', downloads: 12, gated: false },
          { id: 'meta/llama-GGUF', downloads: 3, gated: 'manual' },
          { id: 'x/no-count-GGUF' }
        ],
        seen
      )
    })
    expect(seen.url).toContain('search=gemma%204')
    expect(seen.url).toContain('filter=gguf')
    expect(seen.url).toContain('sort=downloads')
    expect(found).toEqual([
      { id: 'unsloth/gemma-4-GGUF', downloads: 12, gated: false },
      { id: 'meta/llama-GGUF', downloads: 3, gated: true },
      { id: 'x/no-count-GGUF', downloads: 0, gated: false }
    ])
  })

  test('asks nothing for an empty search', async () => {
    const found = await searchHub('   ', {
      fetch: async () => {
        throw new Error('asked')
      }
    })
    expect(found).toEqual([])
  })

  test('sends a token only when there is one', async () => {
    const seen: { auth?: string | null } = {}
    await searchHub('a', { fetch: answering([], seen), token: ' hf_abc ' })
    expect(seen.auth).toBe('Bearer hf_abc')
    await searchHub('a', { fetch: answering([], seen) })
    expect(seen.auth).toBeNull()
  })

  test('fails when Hugging Face does', async () => {
    const down = async () => new Response('no', { status: 503 })
    await expect(searchHub('a', { fetch: down })).rejects.toThrow('503')
  })
})

describe('listing the files of a repository', () => {
  const tree = [
    { type: 'file', path: 'big-Q8_0.gguf', size: 9 },
    { type: 'file', path: 'small-Q3.gguf', size: 3 },
    { type: 'file', path: 'mmproj-F16.gguf', size: 2 },
    { type: 'file', path: 'mmproj-Q8.gguf', size: 1 },
    { type: 'file', path: 'huge-00001-of-00003.gguf', size: 50 },
    { type: 'file', path: 'README.md', size: 1 },
    { type: 'directory', path: 'folder.gguf', size: 0 }
  ]

  test('keeps whole model files, smallest first, and sets the smallest projector apart', async () => {
    const repo = await listHubRepo('o/r', { fetch: answering(tree) })
    expect(repo.files).toEqual([
      { name: 'small-Q3.gguf', bytes: 3 },
      { name: 'big-Q8_0.gguf', bytes: 9 }
    ])
    expect(repo.projector).toEqual({ name: 'mmproj-Q8.gguf', bytes: 1 })
  })

  test('a model that reads no images has no projector', async () => {
    const repo = await listHubRepo('o/r', {
      fetch: answering(tree.filter((e) => !e.path.startsWith('mmproj')))
    })
    expect(repo.projector).toBeNull()
  })
})

describe('MLX models on Hugging Face', () => {
  test('searches the MLX filter', async () => {
    const seen: { url?: string } = {}
    await searchHub('qwen', { fetch: answering([], seen) }, 'mlx')
    expect(seen.url).toContain('filter=mlx')
  })

  test('offers a repository as one model, its files fetched with the weights last', async () => {
    const tree = [
      { type: 'file', path: 'model.safetensors', size: 800 },
      { type: 'file', path: 'config.json', size: 5 },
      { type: 'file', path: 'tokenizer.json', size: 70 },
      { type: 'file', path: 'README.md', size: 9 },
      { type: 'file', path: '.gitattributes', size: 1 },
      { type: 'file', path: 'modeling_x.py', size: 40 }
    ]
    const repo = await listHubRepo('mlx-community/Qwen-4bit', { fetch: answering(tree) }, 'mlx')
    expect(repo.files).toEqual([{ name: 'Qwen-4bit', bytes: 875 }])
    expect(repo.bundle?.map((file) => file.name)).toEqual([
      'config.json',
      'tokenizer.json',
      'model.safetensors'
    ])
  })

  test('offers nothing for a repository that is not a whole MLX model', async () => {
    const tree = [{ type: 'file', path: 'config.json', size: 5 }]
    expect(await listHubRepo('o/r', { fetch: answering(tree) }, 'mlx')).toEqual({
      files: [],
      projector: null
    })
  })
})

