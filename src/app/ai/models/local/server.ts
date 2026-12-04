import { invoke } from "@tauri-apps/api/core";
import * as v from "valibot";

import type { ModelOption } from "@open-pencil/core/constants";

import { isTauri } from "@/app/tauri/env";

/** Where the desktop app's own llama.cpp server listens; models in LM Studio's folder run behind it. */
export const LOCAL_SERVER_URL = "http://127.0.0.1:8421/v1";

/** Why a model on this computer could not be started, as the desktop app reports it. */
export type LocalServerFailure =
  | "disabled"
  | "no-such-model"
  | "missing-server"
  | "exited"
  | "timeout"
  | "unavailable";

const FAILURES: readonly LocalServerFailure[] = [
  "disabled",
  "no-such-model",
  "missing-server",
  "exited",
  "timeout",
];

export class LocalServerError extends Error {
  override readonly name = "LocalServerError";

  constructor(readonly reason: LocalServerFailure) {
    super(`The local model server could not start: ${reason}`);
  }
}

/** Whether a base URL is the desktop app's own local server rather than one the person runs. */
export function isLocalServerURL(baseURL: string): boolean {
  return baseURL.trim().replace(/\/+$/, "") === LOCAL_SERVER_URL;
}

const listSchema = v.object({
  root: v.string(),
  serverInstalled: v.boolean(),
  /** Whether `mlx_lm.server` is installed, which runs the MLX models. */
  mlxInstalled: v.optional(v.boolean(), false),
  /** Whether `mlx_vlm.server` is installed, which runs the MLX models that read images. */
  mlxVisionInstalled: v.optional(v.boolean(), false),
  models: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      bytes: v.number(),
      /** A GGUF file runs on llama.cpp, an MLX folder on `mlx_lm.server`. */
      kind: v.optional(v.picklist(["gguf", "mlx"]), "gguf"),
      /** An MLX model that reads images, which only the vision server runs. */
      vision: v.optional(v.boolean(), false),
    }),
  ),
});

export type LocalModels = v.InferOutput<typeof listSchema>;

function failureOf(error: unknown): LocalServerFailure {
  const text = typeof error === "string" ? error : "";
  return FAILURES.find((reason) => reason === text) ?? "unavailable";
}

/** The models in the shared models folder and whether the llama.cpp server is installed. */
export async function listLocalModels(): Promise<LocalModels> {
  if (!isTauri()) throw new LocalServerError("unavailable");
  try {
    return v.parse(listSchema, await invoke<unknown>("local_models_list"));
  } catch (error) {
    throw new LocalServerError(failureOf(error));
  }
}

/**
 * The models as the picker lists them, each named by its path in the folder and sized for choosing.
 * Only the models a server here can run are listed: GGUF ones need llama.cpp, MLX ones `mlx-lm`, and MLX ones that read images `mlx-vlm`.
 */
export async function localModelOptions(): Promise<ModelOption[]> {
  const { models, serverInstalled, mlxInstalled, mlxVisionInstalled } =
    await listLocalModels();
  if (!serverInstalled && !mlxInstalled && !mlxVisionInstalled) {
    throw new LocalServerError("missing-server");
  }
  const runnable = models.filter((model) => {
    if (model.kind === "gguf") return serverInstalled;
    return model.vision ? mlxVisionInstalled : mlxInstalled;
  });
  if (runnable.length === 0) throw new LocalServerError("no-such-model");
  return runnable.map((model) => ({
    id: model.id,
    name: `${model.name}${model.kind === "mlx" ? " · MLX" : ""} · ${(model.bytes / 1e9).toFixed(1)} GB`,
  }));
}

/** Starts the local server on a model, answering once it can take requests (a large model takes a while). */
export async function startLocalServer(model: string): Promise<void> {
  if (!isTauri()) throw new LocalServerError("unavailable");
  try {
    await invoke("local_server_start", { model });
  } catch (error) {
    throw new LocalServerError(failureOf(error));
  }
}

export async function stopLocalServer(): Promise<void> {
  if (isTauri()) await invoke("local_server_stop");
}
