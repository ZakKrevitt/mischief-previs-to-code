/**
 * The vision call: frames from the starred take plus the motion prompt go to a chat model
 * on OpenRouter that can read images, and a JSON scene plan comes back.
 *
 * Before calling, the model id is checked against GET /api/v1/models: it must exist and take
 * image input. That list also gives the per-token price used for the estimate.
 * The call is never retried automatically: like a video submit, it is paid.
 */

import { readFile } from "node:fs/promises";
import { OPENROUTER_BASE_URL, sniffMime } from "../mischief.ts";
import { PLAN_INSTRUCTIONS, extractJson, normalizePlan, planUserText, type ScenePlan } from "./plan.ts";

export const DEFAULT_VISION_MODEL = "google/gemini-3.8-flash";

export interface VisionOptions {
  apiKey?: string;
  baseUrl?: string;
  signal?: AbortSignal;
}

export interface ModelInfo {
  id: string;
  /** USD per token. */
  promptPrice: number;
  completionPrice: number;
  imagePrice: number;
}

export class VisionError extends Error {
  constructor(message: string, readonly status?: number, readonly mayBeBilled = false) {
    super(message);
    this.name = "VisionError";
  }
}

function key(opts: VisionOptions): string {
  const k = opts.apiKey ?? process.env.OPENROUTER_API_KEY;
  if (!k) throw new VisionError("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key.");
  return k;
}

/** Checks the model exists on OpenRouter and reads images. Free. */
export async function checkVisionModel(model: string, opts: VisionOptions = {}): Promise<ModelInfo> {
  const res = await fetch(new URL("/api/v1/models", opts.baseUrl ?? OPENROUTER_BASE_URL), { signal: opts.signal });
  if (!res.ok) throw new VisionError(`Could not list models: OpenRouter ${res.status}.`, res.status);
  const list = ((await res.json()) as { data?: any[] }).data ?? [];
  const found = list.find((m) => m.id === model);
  const readsImages = (m: any) => (m?.architecture?.input_modalities ?? []).includes("image") && (m?.architecture?.output_modalities ?? ["text"]).includes("text");
  if (!found || !readsImages(found)) {
    const some = list.filter(readsImages).map((m) => m.id).filter((id: string) => !id.includes(":")).slice(0, 8);
    const why = found ? "does not take image input" : "is not on OpenRouter";
    throw new VisionError(`${model} ${why}. Pass --model with one that reads images, for example: ${some.join(", ")}.`);
  }
  const p = (v: unknown) => Number(v ?? 0) || 0;
  return { id: model, promptPrice: p(found.pricing?.prompt), completionPrice: p(found.pricing?.completion), imagePrice: p(found.pricing?.image) };
}

/** A rough estimate: about 1,300 tokens per 832x480 frame, 1,000 for the instructions, 1,500 for the reply. */
export function estimatePlanCostUsd(info: ModelInfo, frames: number): number {
  const usd = (frames * 1300 + 1000) * info.promptPrice + frames * info.imagePrice + 1500 * info.completionPrice;
  return Math.round(usd * 10_000) / 10_000;
}

export interface PlanResult {
  plan: ScenePlan;
  costUsd: number | null;
  wallTimeMs: number;
  raw: string;
}

/** One paid call. Throws VisionError; mayBeBilled says whether it can have cost money. */
export async function requestPlan(model: string, prompt: string, framePaths: string[], opts: VisionOptions = {}): Promise<PlanResult> {
  const apiKey = key(opts);
  const images = await Promise.all(framePaths.map(async (f) => {
    const bytes = await readFile(f);
    return { type: "image_url", image_url: { url: `data:${sniffMime(bytes)};base64,${bytes.toString("base64")}` } };
  }));
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(new URL("/api/v1/chat/completions", opts.baseUrl ?? OPENROUTER_BASE_URL), {
      method: "POST",
      signal: opts.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "mischief-previs-to-code" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: PLAN_INSTRUCTIONS },
          { role: "user", content: [{ type: "text", text: planUserText(prompt, framePaths.length) }, ...images] },
        ],
        response_format: { type: "json_object" },
        temperature: 0.2,
        usage: { include: true },
      }),
    });
  } catch (err) {
    throw new VisionError(`The plan request failed (${(err as Error).message}). It may have been charged: check https://openrouter.ai/activity before trying again.`, undefined, true);
  }
  const text = await res.text();
  if (!res.ok) {
    const billed = res.status >= 500;
    throw new VisionError(`OpenRouter ${res.status} on the plan call: ${text.slice(0, 300)}${billed ? " It may have been charged: check https://openrouter.ai/activity." : ""}`, res.status, billed);
  }
  const body = JSON.parse(text) as { choices?: { message?: { content?: string } }[]; usage?: { cost?: number }; error?: { message?: string } };
  const costUsd = typeof body.usage?.cost === "number" ? body.usage.cost : null;
  if (body.error) throw new VisionError(`The plan call failed: ${body.error.message}`, undefined, true);
  const content = body.choices?.[0]?.message?.content ?? "";
  let plan: ScenePlan;
  try {
    plan = normalizePlan(extractJson(content));
  } catch (err) {
    // The call worked and was billed; only the answer is unusable.
    const e = new VisionError(`The vision model's plan could not be used: ${(err as Error).message}`, 200, true);
    (e as VisionError & { costUsd?: number | null }).costUsd = costUsd;
    throw e;
  }
  return { plan, costUsd, wallTimeMs: Date.now() - started, raw: content };
}
