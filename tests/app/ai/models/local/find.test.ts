import { describe, expect, test } from 'bun:test'

import { LocalModelDownloadError } from '@/app/ai/models/local/download'
import { useModelFinder, type FinderSource } from '@/app/ai/models/local/find'

const model = { id: 'unsloth/small-GGUF', downloads: 5, gated: false }
const file = { name: 'small-Q4.gguf', bytes: 100 }

function source(overrides: Partial<FinderSource> = {}): FinderSource {
  return {
    search: async () => [model],
    files: async () => [file],
    download: async (repo, name) => `${repo}/${name}`,
    ...overrides
  }
}

describe('the model finder', () => {
  test('searches, then lists a result’s files only after it is chosen', async () => {
    const listed: string[] = []
    const finder = useModelFinder(
      () => undefined,
      source({
        files: async (repo) => {
          listed.push(repo)
          return [file]
        }
      })
    )
    finder.query.value = 'small'
    await finder.search()
    expect(finder.results.value).toEqual([model])
    expect(listed).toEqual([])
    await finder.choose(model)
    expect(listed).toEqual(['unsloth/small-GGUF'])
    expect(finder.files.value).toEqual([file])
    expect(finder.filesState.value).toBe('ready')
  })

  test('says so when the search fails, and clears the list', async () => {
    const finder = useModelFinder(
      () => undefined,
      source({
        search: async () => {
          throw new Error('offline')
        }
      })
    )
    finder.query.value = 'small'
    await finder.search()
    expect(finder.searchState.value).toBe('failed')
    expect(finder.results.value).toEqual([])
  })

  test('an empty search shows nothing and asks nothing', async () => {
    let asked = 0
    const finder = useModelFinder(
      () => undefined,
      source({
        search: async () => {
          asked++
          return []
        }
      })
    )
    finder.query.value = '  '
    await finder.search()
    expect(asked).toBe(0)
    expect(finder.searchState.value).toBe('idle')
  })

  test('reports progress, then hands the downloaded model on', async () => {
    const got: string[] = []
    const finder = useModelFinder(
      (id) => got.push(id),
      source({
        download: async (repo, name, onProgress) => {
          onProgress({ received: 40, total: 100 })
          return `${repo}/${name}`
        }
      })
    )
    const id = 'unsloth/small-GGUF/small-Q4.gguf'
    const done = finder.download('unsloth/small-GGUF', file)
    expect(finder.downloads[id]?.state).toBe('downloading')
    await done
    expect(finder.downloads[id]).toEqual({ state: 'done', received: 100, total: 100 })
    expect(got).toEqual([id])
  })

  test('keeps why a download failed, and does not hand the model on', async () => {
    const got: string[] = []
    const finder = useModelFinder(
      (id) => got.push(id),
      source({
        download: async () => {
          throw new LocalModelDownloadError('gated')
        }
      })
    )
    await finder.download('unsloth/small-GGUF', file)
    expect(finder.downloads['unsloth/small-GGUF/small-Q4.gguf']?.reason).toBe('gated')
    expect(got).toEqual([])
  })

  test('does not start a file twice while it downloads', async () => {
    let started = 0
    const finder = useModelFinder(
      () => undefined,
      source({
        download: async (repo, name) => {
          started++
          await Promise.resolve()
          return `${repo}/${name}`
        }
      })
    )
    await Promise.all([
      finder.download('unsloth/small-GGUF', file),
      finder.download('unsloth/small-GGUF', file)
    ])
    expect(started).toBe(1)
  })
})
