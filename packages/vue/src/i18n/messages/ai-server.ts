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
  ),
  findModels: 'Find models online',
  findModelsHint: params(
    'Search {service} for models to run on this computer. They are saved in the shared models folder, so other apps can use them too.'
  ),
  findModelsPlaceholder: params('Search, for example {examples}'),
  findModelsSearch: 'Search',
  findModelsSearching: 'Searching…',
  findModelsNone: 'No models found. Try other words.',
  findModelsFailed: params('Couldn’t reach {service}. Check your connection and try again.'),
  findModelsGated: 'Needs an account',
  findModelsDownloads: params('{count} downloads'),
  findModelsFiles: 'Choose a size. A smaller file needs less memory.',
  findModelsFilesFailed: 'Couldn’t read this model’s files. Try again.',
  findModelsBack: 'All results',
  findModelsDownload: 'Download',
  findModelsDownloading: params('Downloading… {done} of {total}'),
  findModelsDownloaded: 'Downloaded and selected',
  downloadGated: params(
    'This model needs a {service} account that accepted its license. Add a token below and try again.'
  ),
  downloadFailed: 'The download didn’t finish. Try again to carry on where it stopped.',
  downloadDisk: 'Couldn’t save the file. Check that the disk has room.',
  huggingFaceToken: params('{service} token'),
  huggingFaceTokenHint: params('Optional. Only for models that need a {service} account.')
} as const
