import type { LocalServerFailure } from '@/app/ai/models/local/server'

/** The texts the local-model notices are made of: the program and command are passed in, never translated. */
export interface LocalServerLabels {
  localServerMissing: (values: { program: string; command: string }) => string
  localServerFailed: string
  localModelsNone: (values: { format: string; folder: string; apps: string }) => string
}

/** llama.cpp or MLX runs the models; Homebrew and `uv` are how they are installed on a Mac. */
export function llamaCppMissing(labels: Pick<LocalServerLabels, 'localServerMissing'>): string {
  return labels.localServerMissing({
    program: 'llama.cpp / mlx-lm / mlx-vlm',
    command: 'brew install llama.cpp   or   uv tool install mlx-lm   or   uv tool install mlx-vlm'
  })
}

/** Why the models on this computer could not be listed. */
export function localListNotice(reason: LocalServerFailure, labels: LocalServerLabels): string {
  if (reason === 'missing-server') return llamaCppMissing(labels)
  return reason === 'no-such-model'
    ? labels.localModelsNone({
        format: 'GGUF / MLX',
        folder: '~/.lmstudio/models',
        apps: 'Yogurt, LM Studio'
      })
    : labels.localServerFailed
}
