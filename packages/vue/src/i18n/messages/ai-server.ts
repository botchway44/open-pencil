import { params } from '@nanostores/i18n'

/** What the model settings say about models on a server, and about the models on this computer. */
export const aiServerMessageDefaults = {
  serverModelsLoading: 'Reading the models on this server…',
  serverModelsFailed:
    'Couldn’t read the models on this server. Is it running? You can retry, or choose a custom model and type its name.',
  modelToolsChecking: 'Checking whether this model can call tools…',
  modelToolsSupported: 'Confirmed: this model can call tools, so it can edit the document.',
  modelToolsUnsupported:
    'This model does not call tools, so it cannot edit the document. It can still be used for Plan; the Design agent needs a model with tools.',
  modelToolsUnknown: 'Couldn’t check this model’s tool support. Is the server running?',
  localServerMissing: params('{program} isn’t installed. In Terminal, run: {command}'),
  localServerFailed:
    'The model didn’t start. Check that its file is in the models folder and that this computer has enough free memory.',
  localModelsNone: params(
    'No models in the shared models folder yet. Put a {format} model in {folder} ({apps} keep theirs there) and retry.'
  )
} as const
