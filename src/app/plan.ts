/**
 * The scene plan: what the vision model is asked for, and the checks that turn its answer
 * into something the page can always build. Models return odd numbers sometimes, so every
 * field is clamped or defaulted rather than trusted.
 */

import type { CameraKey, Rect } from "./scene/layout.js";

export type Role = "background" | "subject" | "foreground" | "other";
export const ROLES: readonly Role[] = ["background", "subject", "foreground", "other"];

export interface Layer {
  name: string;
  role: Role;
  /** Metres from the starting camera. */
  depth: number;
  /** The part of the first frame this layer shows: fractions, top-left origin. */
  rect: Rect;
  /** "loop": the mischief loop as a moving texture. "still": the start image. */
  texture: "loop" | "still";
  shape: "plane" | "box";
}

export interface ScenePlan {
  camera: { fov: number; move: string; path: CameraKey[] };
  layers: Layer[];
  notes: string;
}

export const PLAN_INSTRUCTIONS = `You are a previs artist rebuilding a short shot as a simple 3D blockout for Three.js.
You get frames from a 16:9 clip, in order, evenly spaced from its start to its end, and the motion prompt that made it.
Return only a JSON object with this shape:
{
  "camera": {
    "fov": vertical field of view in degrees (20 to 70),
    "move": a few words naming the camera move (for example "slow push in", "pan left", "static"),
    "path": 2 to 6 keys [{ "t": 0 to 1, "position": [x, y, z], "lookAt": [x, y, z] }]
  },
  "layers": 2 to 6 items [{
    "name": a short name,
    "role": "background" | "subject" | "foreground" | "other",
    "depth": distance from the starting camera in metres,
    "rect": { "x", "y", "w", "h" } the part of the FIRST frame the layer covers, as fractions with (0, 0) at the top left,
    "texture": "loop" for parts that move in the clip, "still" for parts that do not,
    "shape": "plane", or "box" for a solid object the camera passes close to
  }],
  "notes": one or two sentences on what you were unsure of
}
Units are metres. The camera starts at [0, 0, 0] looking down -z (lookAt [0, 0, -10]); the first key must be that.
Judge the move from how the frames change: a push in moves the camera toward -z; a pan turns lookAt; a truck moves x.
Keep the moves as small as the clip's. Order does not matter. Always include one background layer that covers the whole frame.`;

export function planUserText(prompt: string, frames: number): string {
  return `The motion prompt was: "${prompt}". Here are ${frames} frames, first to last.`;
}

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const vec = (v: unknown, fallback: [number, number, number]): [number, number, number] =>
  Array.isArray(v) && v.length === 3 ? (v.map((x, i) => clamp(num(x, fallback[i]!), -100, 100)) as [number, number, number]) : fallback;

/** Pulls the first JSON object out of a reply, even inside a code fence or with text around it. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The vision model did not return a JSON object.");
  return JSON.parse(body.slice(start, end + 1));
}

/** Turns whatever the model returned into a plan the page can build. Throws only when there is nothing usable. */
export function normalizePlan(raw: unknown): ScenePlan {
  if (!raw || typeof raw !== "object") throw new Error("The plan is not an object.");
  const r = raw as Record<string, any>;
  const fov = clamp(num(r.camera?.fov, 40), 15, 90);
  const move = typeof r.camera?.move === "string" ? r.camera.move.slice(0, 80) : "";

  let path: CameraKey[] = Array.isArray(r.camera?.path)
    ? r.camera.path.slice(0, 8).map((k: any, i: number, all: any[]) => ({
        t: clamp(num(k?.t, all.length > 1 ? i / (all.length - 1) : 0), 0, 1),
        position: vec(k?.position, [0, 0, 0]),
        lookAt: vec(k?.lookAt, [0, 0, -10]),
      }))
    : [];
  path.sort((a, b) => a.t - b.t);
  if (path.length === 0) path = [{ t: 0, position: [0, 0, 0], lookAt: [0, 0, -10] }];
  // The layers are sized for a camera at the origin looking down -z, so move the whole path to start there.
  const [ox, oy, oz] = path[0]!.position;
  const [lx, ly, lz] = path[0]!.lookAt;
  path = path.map((k) => ({
    t: k.t,
    position: [k.position[0] - ox, k.position[1] - oy, k.position[2] - oz],
    lookAt: [k.lookAt[0] - lx, k.lookAt[1] - ly, k.lookAt[2] - lz - 10],
  }));
  path[0]!.t = 0;
  if (path.length === 1) path.push({ t: 1, position: [0, 0, 0], lookAt: [0, 0, -10] });
  path[path.length - 1]!.t = 1;

  const layers: Layer[] = (Array.isArray(r.layers) ? r.layers : []).slice(0, 8).flatMap((l: any, i: number) => {
    const x = clamp(num(l?.rect?.x, 0), 0, 0.98);
    const y = clamp(num(l?.rect?.y, 0), 0, 0.98);
    const w = clamp(num(l?.rect?.w, 1), 0.02, 1 - x);
    const h = clamp(num(l?.rect?.h, 1), 0.02, 1 - y);
    const depth = num(l?.depth, NaN);
    if (!Number.isFinite(depth) || depth <= 0) return [];
    return [{
      name: typeof l?.name === "string" && l.name.trim() ? l.name.trim().slice(0, 40) : `layer ${i + 1}`,
      role: ROLES.includes(l?.role) ? l.role : "other",
      depth: clamp(depth, 0.5, 1000),
      rect: { x, y, w, h },
      texture: l?.texture === "still" ? "still" : "loop",
      shape: l?.shape === "box" ? "box" : "plane",
    } satisfies Layer];
  });
  if (layers.length === 0) throw new Error("The plan has no usable layers.");

  // Something must fill the frame behind everything, or the edges show black as the camera moves.
  const far = Math.max(...layers.map((l) => l.depth));
  const covers = layers.some((l) => l.rect.w >= 0.99 && l.rect.h >= 0.99 && l.depth >= far);
  if (!covers) layers.push({ name: "backdrop", role: "background", depth: round(far * 1.1), rect: { x: 0, y: 0, w: 1, h: 1 }, texture: "loop", shape: "plane" });
  // Far to near, so the page adds them back to front.
  layers.sort((a, b) => b.depth - a.depth);
  return { camera: { fov, move, path }, layers, notes: typeof r.notes === "string" ? r.notes.slice(0, 500) : "" };
}

const round = (n: number) => Math.round(n * 100) / 100;
