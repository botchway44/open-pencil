<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { useMessages } from '@open-pencil/vue/i18n'

import { downloadedModelID, type LocalModelDownloadFailure } from '@/app/ai/models/local/download'
import { useModelFinder } from '@/app/ai/models/local/find'
import type { HubFile } from '@/app/ai/models/local/huggingface'
import {
  huggingFaceTokenStatus,
  refreshMediaCredentials,
  setHuggingFaceToken
} from '@/app/settings/credentials/media'
import ProviderSettingsInput from '@/components/settings/provider/ProviderSettingsInput.vue'
import ProviderSettingsKeyField from '@/components/settings/provider/ProviderSettingsKeyField.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppBadge from '@/components/ui/feedback/AppBadge.vue'
import AppProgress from '@/components/ui/feedback/AppProgress.vue'

/**
 * Finding a model online and downloading it into the shared models folder: a search, then the
 * sizes of the model chosen, then the download. A model that is already in the folder is not
 * downloaded again, and the one downloaded is handed on so the form can use it.
 */
const emit = defineEmits<{ downloaded: [id: string] }>()
const ai = useMessages('ai')
const common = useMessages('common')
const credentials = useMessages('credentials')

/** Named in the texts as values, so no translation puts a Latin name between other scripts. */
const SERVICE = 'Hugging Face'
const EXAMPLES = 'gemma, qwen, llama'
const TOKENS_URL = 'https://huggingface.co/settings/tokens'

const open = ref(false)
const tokenInput = ref('')
const finder = useModelFinder((id) => emit('downloaded', id))
const { query, format, results, searchState, chosen, files, filesState, downloads } = finder

/** MLX runs on Apple silicon only, so only a Mac is offered the choice. */
const offersMLX = typeof navigator !== 'undefined' && navigator.userAgent.includes('Macintosh')
const FORMATS = ['gguf', 'mlx'] as const

function chooseFormat(next: (typeof FORMATS)[number]): void {
  if (format.value === next) return
  format.value = next
  if (query.value.trim()) void finder.search()
}

onMounted(() => void refreshMediaCredentials())

const tokenSaved = computed(() => huggingFaceTokenStatus.value === 'configured')
const gatedFailure = computed(() =>
  Object.values(downloads).some((download) => download.reason === 'gated')
)
const needsToken = computed(() => Boolean(chosen.value?.gated) || gatedFailure.value)

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`
const count = (value: number): string => new Intl.NumberFormat().format(value)

function stateOf(file: HubFile) {
  return chosen.value ? downloads[downloadedModelID(chosen.value.id, file.name)] : undefined
}

function failureText(reason: LocalModelDownloadFailure | undefined): string {
  if (reason === 'gated') return ai.value.downloadGated({ service: SERVICE })
  return reason === 'disk' ? ai.value.downloadDisk : ai.value.downloadFailed
}

async function saveToken(): Promise<void> {
  await setHuggingFaceToken(tokenInput.value)
  tokenInput.value = ''
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <AppButton
      variant="outline"
      size="sm"
      class="self-start"
      :aria-expanded="open"
      data-test-id="model-finder-toggle"
      @click="open = !open"
    >
      {{ ai.findModels }}
    </AppButton>

    <div
      v-if="open"
      class="flex flex-col gap-3 rounded border border-border p-3"
      data-test-id="model-finder"
    >
      <template v-if="!chosen">
        <p class="text-xs text-muted">{{ ai.findModelsHint({ service: SERVICE }) }}</p>
        <div v-if="offersMLX" class="flex gap-1" role="group" aria-label="GGUF or MLX">
          <AppButton
            v-for="option in FORMATS"
            :key="option"
            :variant="format === option ? 'solid' : 'outline'"
            size="xs"
            :aria-pressed="format === option"
            :data-test-id="`model-finder-format-${option}`"
            @click="chooseFormat(option)"
          >
            {{ option === 'gguf' ? 'GGUF' : 'MLX' }}
          </AppButton>
        </div>
        <form class="flex gap-2" @submit.prevent="finder.search()">
          <ProviderSettingsInput
            v-model="query"
            class="min-w-0 flex-1"
            :aria-label="ai.findModels"
            :placeholder="ai.findModelsPlaceholder({ examples: EXAMPLES })"
          />
          <AppButton type="submit" variant="outline" size="sm">{{ ai.findModelsSearch }}</AppButton>
        </form>

        <p v-if="searchState === 'loading'" class="text-xs text-muted">
          {{ ai.findModelsSearching }}
        </p>
        <div v-else-if="searchState === 'failed'" class="flex flex-col items-start gap-2">
          <p class="text-xs text-muted">{{ ai.findModelsFailed({ service: SERVICE }) }}</p>
          <AppButton variant="outline" size="xs" @click="finder.search()">
            {{ ai.retryRequest }}
          </AppButton>
        </div>
        <p v-else-if="searchState === 'ready' && results.length === 0" class="text-xs text-muted">
          {{ ai.findModelsNone }}
        </p>
        <ul v-else-if="results.length" class="flex flex-col gap-1">
          <li v-for="model in results" :key="model.id">
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-start hover:bg-hover"
              @click="finder.choose(model)"
            >
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm">{{ model.id }}</span>
                <span class="text-2xs text-muted">
                  {{ ai.findModelsDownloads({ count: count(model.downloads) }) }}
                </span>
              </span>
              <AppBadge v-if="model.gated">{{ ai.findModelsGated }}</AppBadge>
            </button>
          </li>
        </ul>
      </template>

      <template v-else>
        <div class="flex items-center justify-between gap-2">
          <span class="min-w-0 truncate text-sm">{{ chosen.id }}</span>
          <AppButton variant="ghost" size="xs" @click="finder.choose(null)">
            {{ ai.findModelsBack }}
          </AppButton>
        </div>
        <p v-if="filesState === 'loading'" class="text-xs text-muted">
          {{ ai.findModelsSearching }}
        </p>
        <div v-else-if="filesState === 'failed'" class="flex flex-col items-start gap-2">
          <p class="text-xs text-muted">{{ ai.findModelsFilesFailed }}</p>
          <AppButton variant="outline" size="xs" @click="finder.choose(chosen)">
            {{ ai.retryRequest }}
          </AppButton>
        </div>
        <template v-else>
          <p class="text-xs text-muted">{{ ai.findModelsFiles }}</p>
          <ul class="flex flex-col gap-2">
            <li v-for="file in files" :key="file.name" class="flex flex-col gap-1">
              <div class="flex items-center justify-between gap-2">
                <span class="flex min-w-0 flex-col">
                  <span class="truncate text-sm">{{ file.name }}</span>
                  <span class="text-2xs text-muted">{{ gigabytes(file.bytes) }}</span>
                </span>
                <span v-if="stateOf(file)?.state === 'done'" class="shrink-0 text-xs text-muted">
                  {{ ai.findModelsDownloaded }}
                </span>
                <AppButton
                  v-else-if="stateOf(file)?.state === 'downloading'"
                  variant="outline"
                  size="xs"
                  @click="finder.cancel(chosen.id, file)"
                >
                  {{ common.cancel }}
                </AppButton>
                <AppButton
                  v-else
                  variant="outline"
                  size="xs"
                  @click="finder.download(chosen.id, file)"
                >
                  {{ stateOf(file)?.state === 'failed' ? ai.retryRequest : ai.findModelsDownload }}
                </AppButton>
              </div>
              <AppProgress
                v-if="stateOf(file)?.state === 'downloading'"
                :amount="{ value: stateOf(file)?.received, max: stateOf(file)?.total }"
                :label="
                  ai.findModelsDownloading({
                    done: gigabytes(stateOf(file)?.received ?? 0),
                    total: gigabytes(stateOf(file)?.total ?? file.bytes)
                  })
                "
              />
              <p v-if="stateOf(file)?.state === 'failed'" class="text-xs text-error">
                {{ failureText(stateOf(file)?.reason) }}
              </p>
            </li>
          </ul>
          <ProviderSettingsKeyField
            v-if="needsToken"
            v-model="tokenInput"
            :label="ai.huggingFaceToken({ service: SERVICE })"
            :saved="tokenSaved"
            :hint="ai.huggingFaceTokenHint({ service: SERVICE })"
            :placeholder="tokenSaved ? credentials.savedReplace : 'hf_…'"
            :key-u-r-l="TOKENS_URL"
            :key-u-r-l-label="credentials.getAPIKey"
            kind="api"
            @change="saveToken"
            @clear="setHuggingFaceToken('')"
          />
        </template>
      </template>
    </div>
  </div>
</template>
