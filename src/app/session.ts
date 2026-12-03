/**
 * A session is one start image and everything made from it: the mischief draft takes,
 * the starred one, the scene plan from the vision model, and the built Three.js page.
 * It lives in runs/<name>/session.json next to the files, so the CLI and the viewer share it.
 *
 * Each take moves through one explicit state:
 *   submitted  the job id is saved; the clip is not downloaded yet (resume finishes it, free)
 *   completed  the MP4 is on disk and the cost is known
 *   failed     the job failed or was refused; `billing` says whether it may still have cost money
 *
 * The plan moves through: none, then completed (with its cost) or failed. A failed plan call
 * may still have been charged, so its estimate stays in the total.
 */

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import type { ScenePlan } from "./plan.ts";

export type TakeState = "submitted" | "completed" | "failed";

export interface Take {
  n: number;
  state: TakeState;
  prompt: string;
  model: string;
  duration: number;
  resolution: string;
  seed?: number;
  jobId?: string;
  pollingUrl?: string;
  /** File name inside the session folder. */
  file?: string;
  costUsd?: number | null;
  estimatedCostUsd: number;
  wallTimeS?: number;
  error?: string;
  billing?: "not_billed" | "may_be_billed";
  at: string;
}

export interface PlanRecord {
  state: "completed" | "failed";
  model: string;
  fromTake: number;
  /** The frames sent to the model, inside the session folder. */
  frames: string[];
  plan?: ScenePlan;
  costUsd?: number | null;
  /** Used for the total when the call failed or did not report a cost. */
  estimatedCostUsd: number;
  wallTimeS?: number;
  error?: string;
  at: string;
}

export interface Session {
  name: string;
  /** The start frame, copied into the session folder. */
  image: string;
  createdAt: string;
  takes: Take[];
  starred: number | null;
  plan: PlanRecord | null;
  /** Earlier plans, kept when plan runs again, so their cost stays counted. */
  pastPlans?: PlanRecord[];
}

/** Read on each call, not at import, so a MISCHIEF_RUNS_DIR in .env (loaded by the CLI after its imports) counts. */
export const runsDir = () => process.env.MISCHIEF_RUNS_DIR ?? "runs";
export const sessionDir = (name: string) => join(runsDir(), name);

export function assertSessionName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error(`Session names are lowercase letters, digits and dashes: got "${name}".`);
}

/** A name from the image file, plus a number if that name is taken. */
export function nameFromImage(image: string): string {
  const base = basename(image, extname(image)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "session";
  let name = base;
  for (let i = 2; existsSync(sessionDir(name)); i++) name = `${base}-${i}`;
  return name;
}

export async function createSession(image: string, name = nameFromImage(image)): Promise<Session> {
  assertSessionName(name);
  const dir = sessionDir(name);
  if (existsSync(join(dir, "session.json"))) throw new Error(`Session ${name} already exists. Use --session ${name} --resume to finish takes an interrupted run left behind, or --session ${name} --prompt "..." to add takes.`);
  await mkdir(dir, { recursive: true });
  const copy = `start${extname(image).toLowerCase()}`;
  await copyFile(image, join(dir, copy));
  const session: Session = { name, image: copy, createdAt: new Date().toISOString(), takes: [], starred: null, plan: null };
  await saveSession(session);
  return session;
}

export async function loadSession(name: string): Promise<Session> {
  assertSessionName(name);
  const file = join(sessionDir(name), "session.json");
  if (!existsSync(file)) throw new Error(`No session called ${name}. Run \`npm run sessions\` to list them.`);
  return JSON.parse(await readFile(file, "utf8")) as Session;
}

let saves = 0;
const writing = new Map<string, Promise<void>>();
/** Writes through a temp file so a crash never leaves half a session.json. */
export async function saveSession(session: Session): Promise<void> {
  const file = resolve(sessionDir(session.name), "session.json");
  const tmp = `${file}.${process.pid}-${++saves}.tmp`;
  const snapshot = JSON.stringify(session, null, 2) + "\n";
  const pending = (writing.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    await writeFile(tmp, snapshot);
    await rename(tmp, file);
  });
  writing.set(file, pending);
  try { await pending; }
  finally { if (writing.get(file) === pending) writing.delete(file); }
}

export async function listSessions(): Promise<Session[]> {
  const dir = runsDir();
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  const sessions: Session[] = [];
  for (const name of names) if (existsSync(join(dir, name, "session.json"))) sessions.push(await loadSession(name));
  return sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function star(session: Session, n: number): Session {
  const take = session.takes.find((t) => t.n === n);
  if (!take) throw new Error(`Session ${session.name} has no take ${n}.`);
  if (take.state !== "completed") throw new Error(`Take ${n} is ${take.state}; only a finished take can be starred.`);
  session.starred = n;
  return session;
}

/** What a take has cost or may have cost: the real cost when done, the estimate while open or when a failure may have billed. */
export function takeSpent(t: Take): number {
  if (t.state === "completed") return t.costUsd ?? t.estimatedCostUsd;
  if (t.state === "submitted") return t.estimatedCostUsd;
  return t.billing === "may_be_billed" ? t.estimatedCostUsd : 0;
}

export function planSpent(p: PlanRecord): number {
  return p.costUsd ?? p.estimatedCostUsd;
}

export function totals(session: Session) {
  const drafts = round(session.takes.reduce((s, t) => s + takeSpent(t), 0));
  const plans = round([...(session.pastPlans ?? []), ...(session.plan ? [session.plan] : [])].reduce((s, p) => s + planSpent(p), 0));
  return { draftsUsd: drafts, planUsd: plans, totalUsd: round(drafts + plans) };
}

export const round = (usd: number) => Math.round(usd * 10_000) / 10_000;
