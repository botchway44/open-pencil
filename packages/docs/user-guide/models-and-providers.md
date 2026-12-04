---
title: Models and Providers
description: Which AI providers the chat works with, what works in the browser and in the desktop app, and what to do when a provider can't be reached.
---

<script setup>
import ModelProviders from '#docs/theme/components/ModelProviders.vue'
</script>

# Models and Providers

The [AI chat](./ai-chat) uses a model you connect: a [coding agent](./coding-agents) you already have, an API key from a provider, your [OpenPencil Cloud](/cloud/ai) account, or your own server. With an API key or your own server, requests go straight from the app to the provider, and a coding agent uses its own connection. OpenPencil Cloud's AI goes through Cloud's own service, which forwards each request to the model provider it uses.

Add a model from **Settings → Models**, or let guided setup do it. On a fresh install, signing in to OpenPencil Cloud with a plan that includes AI sets it up by itself; a model you already set up stays as it is.

Guided setup also gives each kind of work the model the provider recommends for it, unless what you have already assigned still works: **Design** runs the chat, **Plan** (which guided setup leaves off, since it costs a request of its own) writes a plan for each request before Design starts, **Review** critiques designs from screenshots, **Fast tasks** does quick work such as naming chats, and **Vision** reads images. Vision is set up only when you say you want to work with images. A provider whose main model reads no images, such as DeepSeek or Z.ai, reviews designs, and reads images when you ask for that, with one of its models that does, where it has one. You can change any of them under **Assignments** in **Settings → Models**.

## Providers

<ModelProviders />

**OpenAI-compatible** fits most other services and local servers, with a switch between the Completions and Responses APIs. **Anthropic-compatible** fits services that speak Anthropic's Messages API. Choose the server (Ollama, LM Studio, MLX, llama.cpp, or Other for any address), then the model. The key is optional: add one only if your server asks for it.

**Ollama**, LM Studio, MLX (`mlx_lm.server`, usually `http://localhost:8080/v1`), vLLM and llama.cpp's server are all OpenAI-compatible. For Ollama, choose **OpenAI-compatible** and **Ollama** as the server. The API key is optional, so leave it empty unless your server asks for one. Once the server is chosen, OpenPencil asks the server which models it has and lists them under **Model**, so you pick one instead of typing its tag. If the server can't be read (it isn't running, or the browser isn't allowed to reach it), choose **Custom model** and type the name yourself, or retry. Once a model is chosen, OpenPencil checks that it can call tools: Ollama is asked what the model supports, and any other server is sent a small request with a tool in it to see whether the model uses it. The result shows under the model's capabilities, and **Tool calling** is set to match. A model that can't call tools can't edit the design, so it can't be the **Design agent** (it can still be used for **Plan**). If the check can't tell, because the server didn't answer, the switch stays as you left it. A small local model works well as the **Design agent** with a bigger one assigned to **Plan** (see [AI Chat](./ai-chat)).

With **OpenRouter** you can also sign in instead of pasting a key. **ChatGPT** uses your ChatGPT plan instead of an API key, and its replies count toward the plan's limits. See [AI Chat](./ai-chat#supported-providers) for how its sign-in works.

## In the browser and in the desktop app

The desktop app can reach any provider, and keeps keys in your system's credential store. It also offers what the browser can't: coding agents and signing in with ChatGPT.

The web app sends requests from the browser, so the provider has to allow that (CORS). The built-in providers do; for your own server or another service, check before relying on it.

When the web app shows **"Could not reach this endpoint from the browser"**, the request never got an answer the browser would accept. Either the provider doesn't allow browser requests, or it does but leaves the permission off its error responses, so a wrong key or model name looks the same. Try the same settings in the desktop app: if they work there, the provider blocks the browser. [Testing a Model Provider](/development/testing-model-providers) shows how to check a provider yourself.

## Choosing a model

The chat works by calling tools, so a model has to support **tool calling**, and stream it reliably; models differ here even on the same provider. Add **vision** to let the chat look at images and check its own work.

Reasoning models can spend their whole output budget thinking. If a model stops without doing anything, raise its **Max output tokens**, or lower its **Thinking level**.

Each step of a reply sends the conversation and the tool descriptions again, so long replies use many input tokens. **Maximum steps per message** in **Settings → Models → Chat** caps that; see [Step limit](./ai-chat#step-limit).

## Keys and security

In the browser, keys are kept in encrypted browser storage so you don't enter them again; Settings can keep them for the session only instead. The desktop app uses your system's credential store. A key stored in the browser can still be used by scripts running on the page, so prefer scoped keys with spending limits where the provider offers them.

### Models on this computer

OpenPencil can run a model file from your own disk, with no server to set up. It reads the models in LM Studio's folder, `~/.lmstudio/models`, which Yogurt, LM Studio and llama.cpp share, so a model downloaded by one app is not downloaded again for another. The folder is made if it isn't there.

1. Install llama.cpp, which runs the model: in Terminal, `brew install llama.cpp`.
2. Add a model, choose **OpenAI-compatible**, then choose **llama.cpp** as the server. The models in the folder are listed under **Model**, and the first is picked for you.
3. OpenPencil starts llama.cpp on the model you picked, checks that it can call tools, and stops it when you quit.

**On a Mac with Apple silicon**, MLX models run too, often faster. Install the runtime once, `uv tool install mlx-lm` in Terminal, and the MLX models in the same folder (each a folder of files, as LM Studio stores them) are listed beside the others, marked **MLX**. Everything else works the same: OpenPencil starts the model when you use it and stops it when you quit. Under **Find models online**, choose **MLX** to search for them. An MLX model downloads as a whole, all its files as one progress bar, and shows in the list only once every file is there. An MLX model that reads images (a vision model) needs one more install, `uv tool install mlx-vlm`; OpenPencil then runs it on that and checks that it accepts a picture, which sets **Image input**. A vision model is listed only once `mlx-vlm` is installed.

To get a model you don't have, choose **Find models online** under **Model**. Search for a name such as `gemma` or `qwen`, pick a result, then pick a size (a smaller file needs less memory) and download it. It goes into the shared folder with a progress bar, then is selected. A model that reads images (a vision model) comes with its vision file, which llama.cpp is given automatically, and **Image input** is set from what llama.cpp reports. A file already in the folder is not downloaded again, and a download that stopped carries on where it left off. Searching and downloading most models needs no account. A few are **gated**: their publisher asks you to accept a license on Hugging Face first. For those, accept the license on the model's Hugging Face page, make a token at huggingface.co/settings/tokens, and paste it into **Hugging Face token** (it appears once you pick a gated model, and is kept like your other keys).

A model that can't call tools can't edit the design (see above), and a heavily compressed model is more likely to fail the check. It can still be used for **Plan**. The first start of a large model takes a while, since the whole file is read into memory.
