<script setup lang="ts">
import { tv } from 'tailwind-variants'
import { computed } from 'vue'

import { useMessages } from '@open-pencil/vue/i18n'

import type { ProviderConnectionTestFailureReason } from '@/app/ai/models/connection-test'
import { llamaCppMissing } from '@/app/ai/models/local/notice'
import AppButton from '@/components/ui/button/AppButton.vue'
import statusTheme from '@/theme/feedback/status'

interface ProviderConnectionTestButtonProps {
  status: 'idle' | 'testing' | 'success' | 'error'
  reason?: ProviderConnectionTestFailureReason | null
  /** The result in place of the model messages, for services that are not models. */
  message?: string
  disabled?: boolean
}

const {
  status,
  reason,
  message,
  disabled = false
} = defineProps<ProviderConnectionTestButtonProps>()
/** The message each failure shows; a failure with none shows the unknown one. */
const REASON_MESSAGES = {
  'missing-api-key': 'connectionTestMissingAPIKey',
  'missing-sign-in': 'connectionTestMissingSignIn',
  'missing-base-url': 'connectionTestMissingBaseURL',
  'missing-model': 'connectionTestMissingModel',
  'invalid-base-url': 'connectionTestInvalidBaseURL',
  auth: 'connectionTestAuthFailed',
  'sign-in-expired': 'connectionTestSignInExpired',
  'plan-forbidden': 'connectionTestPlanForbidden',
  'insufficient-credit': 'connectionTestInsufficientCredit',
  'model-not-found': 'connectionTestModelNotFound',
  'local-server-failed': 'localServerFailed',
  'api-type': 'connectionTestAPITypeMismatch',
  'browser-network': 'connectionTestBrowserNetworkFailed',
  network: 'connectionTestNetworkFailed',
  'cloud-unavailable': 'cloudAIUnavailable',
  'cloud-credits-exhausted': 'connectionTestCloudCreditsExhausted'
} as const

function hasMessage(reason: string | null | undefined): reason is keyof typeof REASON_MESSAGES {
  return reason !== null && reason !== undefined && reason in REASON_MESSAGES
}

const emit = defineEmits<{ test: [] }>()
const ai = useMessages('ai')
const common = useMessages('common')

const resultMessage = computed(() => {
  if (status !== 'success' && status !== 'error') return null
  if (message) return message
  if (status === 'success') return ai.value.connectionTestSuccess
  if (reason === 'local-server-missing') return llamaCppMissing(ai.value)

  return hasMessage(reason)
    ? ai.value[REASON_MESSAGES[reason]]
    : ai.value.connectionTestUnknownFailed
})

const isTesting = computed(() => status === 'testing')
const resultTone = computed(() => (status === 'success' ? 'success' : 'error'))
const statusStyles = computed(() => tv(statusTheme)({ tone: resultTone.value }))
</script>

<template>
  <div class="flex flex-col gap-1">
    <AppButton
      class="self-start"
      variant="outline"
      data-test-id="provider-test-connection"
      :loading="isTesting"
      :disabled="disabled"
      @click="emit('test')"
    >
      <template #leading><icon-lucide-plug-zap class="size-3" /></template>
      {{ isTesting ? common.testingConnection : common.testConnection }}
    </AppButton>

    <p
      v-if="resultMessage"
      :data-tone="resultTone"
      :class="statusStyles.text()"
      data-test-id="provider-test-connection-result"
    >
      {{ resultMessage }}
    </p>
  </div>
</template>
