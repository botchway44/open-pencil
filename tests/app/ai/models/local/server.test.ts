import { afterEach, describe, expect, test } from "bun:test";

import { llamaCppMissing, localListNotice } from "@/app/ai/models/local/notice";
import {
  isLocalServerURL,
  listLocalModels,
  LOCAL_SERVER_URL,
  localModelOptions,
  LocalServerError,
  startLocalServer,
} from "@/app/ai/models/local/server";

import { clearTauriMocks, mockTauriIPC } from "#tests/helpers/tauri/mocks";

afterEach(clearTauriMocks);

const folder = (
  models: { id: string; name: string; bytes: number }[],
  serverInstalled = true,
) => ({
  root: "/Users/me/.lmstudio/models",
  serverInstalled,
  models,
});
/** What the desktop app answers when a command refuses: a plain string. */
const refuse = (reason: string) =>
  new Promise<never>((_resolve, reject) => {
    reject(reason);
  });

describe("isLocalServerURL", () => {
  test("is the app’s own server only, with or without a trailing slash", () => {
    expect(isLocalServerURL(LOCAL_SERVER_URL)).toBe(true);
    expect(isLocalServerURL(`${LOCAL_SERVER_URL}/`)).toBe(true);
    expect(isLocalServerURL("http://localhost:11434/v1")).toBe(false);
    expect(isLocalServerURL("http://127.0.0.1:8080/v1")).toBe(false);
  });
});

describe("local models", () => {
  test("lists the models in the shared folder, sized for choosing", async () => {
    await mockTauriIPC((command) => {
      expect(command).toBe("local_models_list");
      return folder([
        {
          id: "google/gemma/gemma-q4.gguf",
          name: "gemma-q4",
          bytes: 14_439_363_584,
        },
      ]);
    });
    expect(await localModelOptions()).toEqual([
      { id: "google/gemma/gemma-q4.gguf", name: "gemma-q4 · 14.4 GB" },
    ]);
  });

  test("lists an MLX model, marked, when mlx-lm is installed, and hides it when it is not", async () => {
    const models = [
      {
        id: "mlx-community/Qwen-4bit",
        name: "Qwen-4bit",
        bytes: 868_000_000,
        kind: "mlx",
      },
      {
        id: "google/gemma/gemma-q4.gguf",
        name: "gemma-q4",
        bytes: 2_000_000_000,
        kind: "gguf",
      },
    ];
    await mockTauriIPC(() => ({
      ...folder(models, false),
      mlxInstalled: true,
    }));
    expect(await localModelOptions()).toEqual([
      { id: "mlx-community/Qwen-4bit", name: "Qwen-4bit · MLX · 0.9 GB" },
    ]);
    await mockTauriIPC(() => ({
      ...folder(models, true),
      mlxInstalled: false,
    }));
    expect((await localModelOptions()).map((option) => option.id)).toEqual([
      "google/gemma/gemma-q4.gguf",
    ]);
  });

  test("lists an MLX model that reads images only when mlx-vlm is installed", async () => {
    const models = [
      {
        id: "mlx-community/Qwen-VL-4bit",
        name: "Qwen-VL-4bit",
        bytes: 3_000_000_000,
        kind: "mlx",
        vision: true,
      },
      {
        id: "mlx-community/Qwen-4bit",
        name: "Qwen-4bit",
        bytes: 1_000_000_000,
        kind: "mlx",
        vision: false,
      },
    ];
    await mockTauriIPC(() => ({
      ...folder(models, false),
      mlxInstalled: true,
      mlxVisionInstalled: false,
    }));
    expect((await localModelOptions()).map((option) => option.id)).toEqual([
      "mlx-community/Qwen-4bit",
    ]);
    await mockTauriIPC(() => ({
      ...folder(models, false),
      mlxInstalled: false,
      mlxVisionInstalled: true,
    }));
    expect((await localModelOptions()).map((option) => option.id)).toEqual([
      "mlx-community/Qwen-VL-4bit",
    ]);
  });

  test("says llama.cpp is missing before anything else when it is not installed", async () => {
    await mockTauriIPC(() =>
      folder([{ id: "a/b/c.gguf", name: "c", bytes: 1 }], false),
    );
    await expect(localModelOptions()).rejects.toMatchObject({
      reason: "missing-server",
    });
  });

  test("says there are no models when the folder is empty", async () => {
    await mockTauriIPC(() => folder([]));
    await expect(localModelOptions()).rejects.toMatchObject({
      reason: "no-such-model",
    });
  });

  test("rejects an answer that is not the list it expects", async () => {
    await mockTauriIPC(() => ({ models: "none" }));
    await expect(listLocalModels()).rejects.toBeInstanceOf(LocalServerError);
  });

  test("is unavailable outside the desktop app", async () => {
    await expect(listLocalModels()).rejects.toMatchObject({
      reason: "unavailable",
    });
    await expect(startLocalServer("a/b/c.gguf")).rejects.toMatchObject({
      reason: "unavailable",
    });
  });
});

describe("startLocalServer", () => {
  test("asks the desktop app to start the model it is given", async () => {
    const seen: unknown[] = [];
    await mockTauriIPC((command, args) => {
      seen.push(command, args);
    });
    await startLocalServer("google/gemma/gemma-q4.gguf");
    expect(seen).toEqual([
      "local_server_start",
      { model: "google/gemma/gemma-q4.gguf" },
    ]);
  });

  test("passes on why it could not start, and calls anything else unavailable", async () => {
    for (const reason of [
      "missing-server",
      "exited",
      "timeout",
      "no-such-model",
      "disabled",
    ]) {
      await mockTauriIPC(() => refuse(reason));
      await expect(startLocalServer("a/b/c.gguf")).rejects.toMatchObject({
        reason,
      });
    }
    await mockTauriIPC(() => refuse("something else entirely"));
    await expect(startLocalServer("a/b/c.gguf")).rejects.toMatchObject({
      reason: "unavailable",
    });
  });
});

describe("notices", () => {
  const labels = {
    localServerMissing: ({
      program,
      command,
    }: {
      program: string;
      command: string;
    }) => `${program}|${command}`,
    localServerFailed: "failed",
    localModelsNone: ({
      format,
      folder,
      apps,
    }: {
      format: string;
      folder: string;
      apps: string;
    }) => `${format}|${folder}|${apps}`,
  };

  test("say how to get the server, and where models go", () => {
    const missing =
      "llama.cpp / mlx-lm / mlx-vlm|brew install llama.cpp   or   uv tool install mlx-lm   or   uv tool install mlx-vlm";
    expect(llamaCppMissing(labels)).toBe(missing);
    expect(localListNotice("missing-server", labels)).toBe(missing);
    expect(localListNotice("no-such-model", labels)).toBe(
      "GGUF / MLX|~/.lmstudio/models|Yogurt, LM Studio",
    );
    expect(localListNotice("exited", labels)).toBe("failed");
  });
});
