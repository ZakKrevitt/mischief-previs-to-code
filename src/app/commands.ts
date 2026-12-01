/**
 * The steps, shared by the CLI and the test-run script:
 *   draftTakes()  a few mischief takes of one start image and motion prompt (cheap, fast)
 *   resumeTakes() finish takes an interrupted run left behind (free)
 *   makePlan()    frames from the starred take to a vision model, a JSON scene plan back (one paid call)
 *   buildScene()  the plan, a loop of the starred take and the still, as a Three.js page (free)
 */

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  billingOutcome,
  createBatchGuard,
  download,
  estimateCostUsd,
  mapWithConcurrency,
  poll,
  resumableJob,
  submit,
  MISCHIEF_MODEL,
  type ClientOptions,
  type Duration,
  type Resolution,
  type VideoJob,
} from "../mischief.ts";
import { extractFrames, makeLoop, probe, type LoopMode } from "./media.ts";
import { saveSession, sessionDir, totals, type PlanRecord, type Session, type Take } from "./session.ts";
import { DEFAULT_VISION_MODEL, checkVisionModel, estimatePlanCostUsd, requestPlan, VisionError, type VisionOptions } from "./vision.ts";

export type Log = (line: string) => void;
const usd = (n: number | null | undefined) => (n === null || n === undefined ? "cost unknown" : `$${n.toFixed(n < 0.1 ? 4 : 2)}`);
const pad = (n: number) => String(n).padStart(2, "0");

export interface DraftOptions {
  prompt: string;
  takes: number;
  duration: Duration;
  resolution: Resolution;
  log: Log;
  client?: ClientOptions;
}

/** Runs `takes` mischief drafts of the session's start image, 3 at a time. */
export async function draftTakes(session: Session, opts: DraftOptions): Promise<Take[]> {
  const prompt = opts.prompt.trim();
  if (!prompt) throw new Error('mischief needs a motion prompt. Pass --prompt "slow push in, dust drifting".');
  if (!Number.isInteger(opts.takes) || opts.takes < 1) throw new Error("--takes must be a whole number, 1 or more.");
  const each = estimateCostUsd(opts.duration, opts.resolution);
  opts.log(`${opts.takes} take${opts.takes === 1 ? "" : "s"} in ${MISCHIEF_MODEL}, ${opts.duration} s at ${opts.resolution}, about ${usd(each * opts.takes)}`);
  const dir = sessionDir(session.name);
  const first = Math.max(0, ...session.takes.map((t) => t.n)) + 1;
  const planned: Take[] = Array.from({ length: opts.takes }, (_, i) => ({
    n: first + i,
    state: "submitted" as const,
    prompt,
    model: MISCHIEF_MODEL,
    duration: opts.duration,
    resolution: opts.resolution,
    // Not repeatable in mischief, but a different seed per take keeps takes apart.
    seed: Math.floor(Math.random() * 2 ** 31),
    estimatedCostUsd: each,
    at: new Date().toISOString(),
  }));
  const guard = createBatchGuard();
  const skipped: Take[] = [];
  await mapWithConcurrency(planned, 3, async (take) => {
    if (guard.stopped) {
      skipped.push(take);
      return;
    }
    const started = Date.now();
    try {
      const job = await submit({ image: join(dir, session.image), prompt, duration: opts.duration, resolution: opts.resolution, seed: take.seed }, opts.client);
      // Save the job id before polling, so an interrupted run resumes instead of paying again.
      take.jobId = job.id;
      take.pollingUrl = job.polling_url;
      session.takes.push(take);
      await saveSession(session);
      guard.succeeded();
      await finishTake(session, take, job, started, opts.client);
      opts.log(`take ${take.n}: ${usd(take.costUsd ?? take.estimatedCostUsd)}, ${take.wallTimeS} s`);
    } catch (err) {
      take.billing = billingOutcome(err);
      take.error = (err as Error).message;
      if (!session.takes.includes(take)) session.takes.push(take);
      if (resumableJob(err)) {
        opts.log(`take ${take.n} is still running at OpenRouter (${take.error}). Finish it with npm run draft -- --session ${session.name} --resume`);
      } else {
        take.state = "failed";
        opts.log(`take ${take.n} failed: ${take.error}`);
      }
      await saveSession(session);
      if (guard.failed(err)) opts.log(`Stopping the batch: ${take.error}`);
    }
  });
  session.takes.sort((a, b) => a.n - b.n);
  await saveSession(session);
  if (skipped.length) opts.log(`${skipped.length} take${skipped.length === 1 ? " was" : "s were"} not submitted.`);
  return planned.filter((t) => !skipped.includes(t));
}

/** Finishes takes left "submitted" by an interrupted run. Costs nothing new. */
export async function resumeTakes(session: Session, log: Log, client?: ClientOptions): Promise<number> {
  const open = session.takes.filter((t) => t.state === "submitted" && t.jobId);
  for (const take of open) {
    try {
      await finishTake(session, take, { id: take.jobId!, polling_url: take.pollingUrl ?? `/api/v1/videos/${take.jobId}`, status: "pending" }, Date.now(), client);
      log(`take ${take.n}: resumed, ${usd(take.costUsd ?? take.estimatedCostUsd)}`);
    } catch (err) {
      take.error = (err as Error).message;
      if (!resumableJob(err)) {
        take.state = "failed";
        take.billing = billingOutcome(err);
      }
      await saveSession(session);
      log(`take ${take.n} ${take.state === "failed" ? "failed" : "is still not finished"}: ${take.error}`);
    }
  }
  return open.length;
}

async function finishTake(session: Session, take: Take, job: VideoJob, started: number, client?: ClientOptions) {
  const done = await poll(job, client);
  const video = await download(done, client);
  const file = `take-${pad(take.n)}.mp4`;
  await writeFile(join(sessionDir(session.name), file), video);
  take.state = "completed";
  take.file = file;
  take.costUsd = typeof done.usage?.cost === "number" ? done.usage.cost : null;
  take.wallTimeS = Math.round((Date.now() - started) / 100) / 10;
  delete take.pollingUrl;
  delete take.error;
  await saveSession(session);
}

export interface PlanOptions {
  model?: string;
  frames?: number;
  /** Make a new plan even when one exists (a new paid call; the old one stays counted). */
  again?: boolean;
  log: Log;
  vision?: VisionOptions;
}

/** Sends frames of the starred take to the vision model and stores the plan. One paid call. */
export async function makePlan(session: Session, opts: PlanOptions): Promise<PlanRecord> {
  if (session.plan?.state === "completed" && !opts.again) {
    throw new Error(`Session ${session.name} already has a plan (${usd(session.plan.costUsd ?? session.plan.estimatedCostUsd)}). Pass --again to pay for another, or edit runs/${session.name}/scene/plan.json by hand.`);
  }
  const n = session.starred;
  if (n === null) throw new Error(`Star a take first: npm run star -- ${session.name} <take>, or use the viewer (npm run view).`);
  const take = session.takes.find((t) => t.n === n);
  if (!take?.file) throw new Error(`Take ${n} has no clip.`);
  const model = opts.model ?? DEFAULT_VISION_MODEL;
  const count = opts.frames ?? 4;
  if (!Number.isInteger(count) || count < 2 || count > 8) throw new Error("--frames must be 2 to 8.");

  const info = await checkVisionModel(model, opts.vision);
  const estimate = estimatePlanCostUsd(info, count);
  const dir = sessionDir(session.name);
  await mkdir(join(dir, "frames"), { recursive: true });
  const frames = extractFrames(join(dir, take.file), (i) => join(dir, "frames", `take-${pad(n)}-${i + 1}.jpg`), count);
  opts.log(`Planning take ${n} with ${model}: ${count} frames, about ${usd(estimate)}.`);

  const record: PlanRecord = {
    state: "failed",
    model,
    fromTake: n,
    frames: frames.map((f) => f.slice(dir.length + 1)),
    estimatedCostUsd: estimate,
    at: new Date().toISOString(),
  };
  const previous = session.plan;
  try {
    const result = await requestPlan(model, take.prompt, frames, opts.vision);
    Object.assign(record, { state: "completed", plan: result.plan, costUsd: result.costUsd, wallTimeS: Math.round(result.wallTimeMs / 100) / 10 });
    if (previous) (session.pastPlans ??= []).push(previous);
    session.plan = record;
    await saveSession(session);
    opts.log(`Plan: ${result.plan.layers.length} layers, camera "${result.plan.camera.move}", ${usd(result.costUsd ?? estimate)}${result.costUsd === null ? " (estimated)" : ""}, ${record.wallTimeS} s.`);
    if (result.plan.notes) opts.log(`Model's notes: ${result.plan.notes}`);
    return record;
  } catch (err) {
    record.error = (err as Error).message;
    const e = err as VisionError & { costUsd?: number | null };
    // A refused call (4xx) cost nothing; anything else may have.
    if (e instanceof VisionError && !e.mayBeBilled) record.estimatedCostUsd = 0;
    if (e.costUsd !== undefined) record.costUsd = e.costUsd;
    // A failed --again keeps the earlier plan as the current one; either way every cost stays counted.
    if (previous?.state === "completed") (session.pastPlans ??= []).push(record);
    else {
      if (previous) (session.pastPlans ??= []).push(previous);
      session.plan = record;
    }
    await saveSession(session);
    throw err;
  }
}

const SCENE_SRC = fileURLToPath(new URL("./scene/", import.meta.url));

export interface BuildOptions {
  loop?: LoopMode;
  log: Log;
}

/**
 * Writes runs/<name>/scene/: index.html (Three.js, no build step), layout.js, plan.json,
 * loop.mp4 (the starred take as a seamless loop), draft.mp4 (the take as it came) and the still.
 * Free: no API calls. Serve the folder over http; browsers refuse video textures from file://.
 */
export async function buildScene(session: Session, opts: BuildOptions): Promise<string> {
  const plan = session.plan;
  if (plan?.state !== "completed" || !plan.plan) throw new Error(`Session ${session.name} has no plan yet. Run npm run plan -- ${session.name}.`);
  const take = session.takes.find((t) => t.n === plan.fromTake);
  if (!take?.file) throw new Error(`The planned take ${plan.fromTake} is missing.`);
  const dir = sessionDir(session.name);
  const out = join(dir, "scene");
  await mkdir(out, { recursive: true });
  const loop = makeLoop(join(dir, take.file), join(out, "loop.mp4"), opts.loop ?? "pingpong");
  await copyFile(join(dir, take.file), join(out, "draft.mp4"));
  const still = `still${extname(session.image).toLowerCase()}`;
  await copyFile(join(dir, session.image), join(out, still));
  const { width, height } = probe(join(out, "loop.mp4"));

  // A plan.json edited by hand (or saved from the page) wins over the stored plan.
  const planFile = join(out, "plan.json");
  let scenePlan = plan.plan;
  if (existsSync(planFile)) {
    const existing = JSON.parse(await readFile(planFile, "utf8"));
    if (existing?.edited && existing.plan) {
      scenePlan = existing.plan;
      opts.log("Keeping the hand-edited plan in scene/plan.json.");
    }
  }
  const t = totals(session);
  await writeFile(planFile, JSON.stringify({
    session: session.name,
    prompt: take.prompt,
    take: take.n,
    model: plan.model,
    still,
    loop: "loop.mp4",
    draft: "draft.mp4",
    loopSeconds: Math.round(loop.duration * 100) / 100,
    loopMode: opts.loop ?? "pingpong",
    aspect: Math.round((width / height) * 10_000) / 10_000,
    costs: { draftsUsd: t.draftsUsd, planUsd: t.planUsd, totalUsd: t.totalUsd },
    edited: scenePlan !== plan.plan,
    plan: scenePlan,
  }, null, 2) + "\n");
  await copyFile(join(SCENE_SRC, "index.html"), join(out, "index.html"));
  await copyFile(join(SCENE_SRC, "layout.js"), join(out, "layout.js"));
  opts.log(`Scene written to ${out}/. Open it over http: npm run view, then "Open the scene", or npx serve ${out}`);
  return out;
}
