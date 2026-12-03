// Offline tests for the kit: fetch is a fake OpenRouter, so nothing is billed.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "previs-"));
process.env.MISCHIEF_RUNS_DIR = join(tmp, "runs");

// Imported after MISCHIEF_RUNS_DIR is set, so sessions land in the temp folder.
const sessions = await import("../src/app/session.ts");
const commands = await import("../src/app/commands.ts");
const planMod = await import("../src/app/plan.ts");
const vision = await import("../src/app/vision.ts");
const layout = await import("../src/app/scene/layout.js");
const viewer = await import("../src/app/viewer.ts");

const realFetch = globalThis.fetch;
const fast = { apiKey: "test-key", pollIntervalMs: 1, timeoutMs: 2_000, retryBaseMs: 1 };
const quiet = () => {};
const IMAGE = join(tmp, "relic.png");
let CLIP = new Uint8Array([0, 0, 0, 0x18]);
let hasFfmpeg = false;

before(() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    hasFfmpeg = true;
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=832x480:rate=16", "-t", "3.06", "-pix_fmt", "yuv420p", join(tmp, "c.mp4")]);
    CLIP = new Uint8Array(readFileSync(join(tmp, "c.mp4")));
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:size=1280x720", "-frames:v", "1", IMAGE]);
  } catch {
    writeFileSync(IMAGE, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]));
  }
});

const GOOD_PLAN = {
  camera: { fov: 40, move: "slow push in", path: [{ t: 0, position: [0, 0, 0], lookAt: [0, 0, -10] }, { t: 1, position: [0, 0, -1.2], lookAt: [0, 0, -11.2] }] },
  layers: [
    { name: "sky and temple", role: "background", depth: 40, rect: { x: 0, y: 0, w: 1, h: 1 }, texture: "loop", shape: "plane" },
    { name: "stone lion", role: "subject", depth: 8, rect: { x: 0.35, y: 0.3, w: 0.3, h: 0.55 }, texture: "loop", shape: "box" },
  ],
  notes: "Depth of the lion is a guess.",
};

interface Call { method: string; url: string; body?: any }

function fake(opts: { submitStatus?: number; pollFail?: boolean; chatStatus?: number; chatReply?: string; chatCost?: number | null; models?: any[] } = {}) {
  const calls: Call[] = [];
  let next = 0;
  globalThis.fetch = (async (input: URL | string, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
    calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/api/v1/models")) {
      return Response.json({ data: opts.models ?? [
        { id: "google/gemini-3.8-flash", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, pricing: { prompt: "0.000000825", completion: "0.000004125" } },
        { id: "some/text-only", architecture: { input_modalities: ["text"], output_modalities: ["text"] }, pricing: { prompt: "0.000001", completion: "0.000002" } },
      ] });
    }
    if (url.endsWith("/api/v1/chat/completions")) {
      if (opts.chatStatus) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: opts.chatStatus });
      const cost = opts.chatCost === undefined ? 0.0091 : opts.chatCost;
      return Response.json({ choices: [{ message: { content: opts.chatReply ?? JSON.stringify(GOOD_PLAN) } }], ...(cost !== null ? { usage: { cost } } : {}) });
    }
    if (init.method === "POST") {
      if (opts.submitStatus) return new Response(JSON.stringify({ error: { message: "bad request" } }), { status: opts.submitStatus });
      const id = `job-${++next}`;
      return Response.json({ id, polling_url: `/api/v1/videos/${id}`, status: "pending" });
    }
    if (url.includes("/content")) return new Response(CLIP as BodyInit);
    if (opts.pollFail) return new Response(JSON.stringify({ error: { message: "gone" } }), { status: 400 });
    const id = url.split("/").pop()!;
    return Response.json({ id, polling_url: `/api/v1/videos/${id}`, status: "completed", usage: { cost: 0.015 } });
  }) as typeof fetch;
  return calls;
}
const posts = (calls: Call[], path = "/api/v1/videos") => calls.filter((c) => c.method === "POST" && c.url.endsWith(path)).length;

async function drafted(name: string, takes = 3) {
  fake();
  const s = await sessions.createSession(IMAGE, name);
  await commands.draftTakes(s, { prompt: "slow push in, dust drifts", takes, duration: 3, resolution: "480p", log: quiet, client: fast });
  return s;
}

test("layout: at the starting camera, each layer covers exactly its part of the frame", () => {
  const fov = 40;
  const aspect = 16 / 9;
  const full = layout.layerTransform({ x: 0, y: 0, w: 1, h: 1 }, 10, fov, aspect);
  const h = 2 * 10 * Math.tan((fov * Math.PI) / 360);
  assert.ok(Math.abs(full.height - h) < 1e-9);
  assert.ok(Math.abs(full.width - h * aspect) < 1e-9);
  assert.deepEqual([full.x, full.y, full.z], [0, 0, -10]);
  // Top-left quarter: centred a quarter of the frame left and up from the middle.
  const q = layout.layerTransform({ x: 0, y: 0, w: 0.5, h: 0.5 }, 10, fov, aspect);
  assert.ok(Math.abs(q.x + full.width / 4) < 1e-9);
  assert.ok(Math.abs(q.y - full.height / 4) < 1e-9);
  // The same rect at twice the depth is twice the size: it projects to the same place.
  const far = layout.layerTransform({ x: 0.2, y: 0.1, w: 0.3, h: 0.4 }, 20, fov, aspect);
  const near = layout.layerTransform({ x: 0.2, y: 0.1, w: 0.3, h: 0.4 }, 10, fov, aspect);
  assert.ok(Math.abs(far.x / far.z - near.x / near.z) < 1e-9);
  const win = layout.textureWindow({ x: 0.25, y: 0.1, w: 0.5, h: 0.3 });
  assert.deepEqual(win.repeat, [0.5, 0.3]);
  assert.ok(Math.abs(win.offset[0] - 0.25) < 1e-9 && Math.abs(win.offset[1] - 0.6) < 1e-9, "texture v runs bottom up");
});

test("layout: the camera follows the keys and holds at the ends", () => {
  const path = GOOD_PLAN.camera.path as any;
  assert.deepEqual(layout.sampleCamera(path, 0).position, [0, 0, 0]);
  assert.deepEqual(layout.sampleCamera(path, 1).position, [0, 0, -1.2]);
  assert.ok(Math.abs(layout.sampleCamera(path, 0.5).position[2]! + 0.6) < 1e-9);
  assert.deepEqual(layout.sampleCamera(path, 2).position, [0, 0, -1.2]);
});

test("normalizePlan: clamps, rebases the camera to the origin, adds a backdrop, sorts far to near", () => {
  const p = planMod.normalizePlan({
    camera: { fov: 500, path: [{ t: 1, position: [1, 2, 3], lookAt: [1, 2, -7] }, { t: 0, position: [1, 2, 4], lookAt: [1, 2, -6] }] },
    layers: [
      { name: "lion", role: "hero", depth: 5, rect: { x: 0.9, y: -1, w: 3, h: 0.5 }, texture: "video" },
      { name: "nothing", depth: -3 },
      { name: "wall", role: "background", depth: 20, rect: { x: 0, y: 0, w: 0.6, h: 1 } },
    ],
  });
  assert.equal(p.camera.fov, 90);
  assert.deepEqual(p.camera.path[0], { t: 0, position: [0, 0, 0], lookAt: [0, 0, -10] });
  assert.deepEqual(p.camera.path[1]!.position, [0, 0, -1]);
  assert.deepEqual(p.layers.map((l) => l.name), ["backdrop", "wall", "lion"]);
  assert.equal(p.layers[0]!.depth, 22);
  const lion = p.layers.find((l) => l.name === "lion")!;
  assert.equal(lion.role, "other");
  assert.equal(lion.texture, "loop");
  assert.ok(lion.rect.x + lion.rect.w <= 1 && lion.rect.y === 0);
  assert.throws(() => planMod.normalizePlan({ layers: [] }), /no usable layers/);
  assert.equal(planMod.normalizePlan({ layers: [{ depth: 3 }] }).camera.path.length, 2, "no path becomes a static camera");
  assert.deepEqual(planMod.extractJson('Sure!\n```json\n{"a": 1}\n```'), { a: 1 });
  assert.throws(() => planMod.extractJson("no json here"), /did not return a JSON object/);
});

test("draftTakes makes the takes, saves each job id, and records cost", async () => {
  const s = await drafted("drafts");
  assert.equal(s.takes.length, 3);
  assert.ok(s.takes.every((t) => t.state === "completed" && t.costUsd === 0.015 && t.jobId));
  assert.equal(sessions.totals(s).draftsUsd, 0.045);
  assert.ok(existsSync(join(sessions.sessionDir("drafts"), "take-03.mp4")));
});

test("a refused take is failed and not billed; an interrupted one resumes without a new submit", async () => {
  fake({ submitStatus: 400 });
  const s = await sessions.createSession(IMAGE, "refused");
  await commands.draftTakes(s, { prompt: "x", takes: 1, duration: 3, resolution: "480p", log: quiet, client: fast });
  assert.equal(s.takes[0]!.state, "failed");
  assert.equal(s.takes[0]!.billing, "not_billed");
  assert.equal(sessions.totals(s).draftsUsd, 0);

  fake({ pollFail: true });
  const r = await sessions.createSession(IMAGE, "interrupted");
  await commands.draftTakes(r, { prompt: "x", takes: 1, duration: 3, resolution: "480p", log: quiet, client: { ...fast, timeoutMs: 30 } });
  assert.equal(r.takes[0]!.state, "submitted");
  const calls = fake();
  assert.equal(await commands.resumeTakes(r, quiet, fast), 1);
  assert.equal(posts(calls), 0);
  assert.equal(r.takes[0]!.state, "completed");
});

test("a bad key stops the batch", async () => {
  const calls = fake({ submitStatus: 401 });
  const s = await sessions.createSession(IMAGE, "badkey");
  await commands.draftTakes(s, { prompt: "x", takes: 6, duration: 3, resolution: "480p", log: quiet, client: fast });
  assert.ok(posts(calls) <= 3);
});

test("the vision model is checked first: it must exist and read images", async () => {
  fake();
  const info = await vision.checkVisionModel("google/gemini-3.8-flash", { apiKey: "k" });
  assert.equal(info.promptPrice, 0.000000825);
  assert.ok(vision.estimatePlanCostUsd(info, 4) > 0.005 && vision.estimatePlanCostUsd(info, 4) < 0.05);
  await assert.rejects(vision.checkVisionModel("some/text-only"), /does not take image input.*google\/gemini-3\.8-flash/);
  await assert.rejects(vision.checkVisionModel("nobody/nothing"), /is not on OpenRouter/);
});

test("plan and build: frames go to the vision model, the plan and its cost are saved, the scene is written", async (t) => {
  if (!hasFfmpeg) return t.skip("ffmpeg not installed");
  const s = await drafted("relic", 2);
  await assert.rejects(commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } }), /Star a take first/);
  sessions.star(s, 2);
  const calls = fake();
  const record = await commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } });
  assert.equal(record.state, "completed");
  assert.equal(record.costUsd, 0.0091);
  assert.equal(record.frames.length, 4);
  const chat = calls.find((c) => c.url.endsWith("/chat/completions"))!.body;
  assert.equal(chat.model, "google/gemini-3.8-flash");
  assert.equal(chat.response_format.type, "json_object");
  const content = chat.messages[1].content;
  assert.equal(content.filter((c: any) => c.type === "image_url").length, 4);
  assert.match(content[0].text, /slow push in, dust drifts/);
  assert.equal(sessions.totals(s).totalUsd, 0.0391);

  await assert.rejects(commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } }), /--again/);

  const out = await commands.buildScene(s, { log: quiet });
  for (const f of ["index.html", "layout.js", "plan.json", "loop.mp4", "draft.mp4", "still.png"]) assert.ok(existsSync(join(out, f)), f);
  const pj = JSON.parse(readFileSync(join(out, "plan.json"), "utf8"));
  assert.equal(pj.take, 2);
  assert.equal(pj.loopMode, "pingpong");
  assert.ok(pj.loopSeconds > 5.5 && pj.loopSeconds < 6.5, `ping-pong of a 3 s take, got ${pj.loopSeconds}`);
  assert.equal(pj.plan.layers[0].name, "sky and temple");
  assert.equal(pj.edited, false);

  // A plan saved from the page (edited: true) survives the next build.
  pj.plan.layers[1].depth = 3.5;
  writeFileSync(join(out, "plan.json"), JSON.stringify({ ...pj, edited: true }));
  await commands.buildScene(s, { log: quiet });
  const again = JSON.parse(readFileSync(join(out, "plan.json"), "utf8"));
  assert.equal(again.plan.layers[1].depth, 3.5);
  assert.equal(again.edited, true);
});

test("a failed plan call is counted as it was billed, and a failed --again keeps the earlier plan", async (t) => {
  if (!hasFfmpeg) return t.skip("ffmpeg not installed");
  const s = await drafted("planfail", 1);
  sessions.star(s, 1);
  fake({ chatStatus: 400 });
  await assert.rejects(commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } }), /400/);
  assert.equal(s.plan!.state, "failed");
  assert.equal(sessions.totals(s).planUsd, 0, "a refused call is free");

  fake({ chatStatus: 502 });
  await assert.rejects(commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } }), /may have been charged/);
  assert.ok(sessions.totals(s).planUsd > 0, "a 5xx may have been billed, so its estimate counts");

  fake();
  await commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } });
  const good = s.plan;
  fake({ chatReply: "I could not do it.", chatCost: 0.004 });
  await assert.rejects(commands.makePlan(s, { again: true, log: quiet, vision: { apiKey: "k" } }), /could not be used/);
  assert.equal(s.plan, good, "the earlier plan stays current");
  assert.equal(s.pastPlans!.at(-1)!.costUsd, 0.004, "the unusable reply's real cost is kept");
});

test("viewer: serves the scene over http, stars a take, and refuses other hosts and sites", async (t) => {
  if (!hasFfmpeg) return t.skip("ffmpeg not installed");
  const s = await drafted("viewed", 2);
  sessions.star(s, 1);
  fake();
  await commands.makePlan(s, { log: quiet, vision: { apiKey: "k" } });
  await commands.buildScene(s, { log: quiet });
  const server = createServer(viewer.handler());
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const page = await fetch(`${base}/files/viewed/scene/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type")!, /text\/html/);
    assert.match(await page.text(), /three@0\.160\.0/);
    assert.match((await fetch(`${base}/files/viewed/scene/layout.js`)).headers.get("content-type")!, /javascript/);
    const list = await (await fetch(`${base}/api/sessions`)).json();
    assert.equal(list.find((x: any) => x.name === "viewed").hasScene, true);
    const starred = await fetch(`${base}/api/sessions/viewed/star`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ take: 2 }) });
    assert.equal(starred.status, 200);
    assert.equal((await sessions.loadSession("viewed")).starred, 2);
    assert.equal((await fetch(`${base}/files/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    const foreign = await fetch(`${base}/api/sessions/viewed/star`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
    assert.equal(foreign.status, 403);
    const status = await new Promise<number>((ok) => {
      const u = new URL(`${base}/api/sessions`);
      request({ host: u.hostname, port: u.port, path: u.pathname, headers: { Host: "evil.example" } }, (res) => ok(res.statusCode!)).end();
    });
    assert.equal(status, 403);
  } finally {
    server.close();
  }
});

test("a MISCHIEF_RUNS_DIR set in .env is used by the CLI (it is read after .env loads, not at import)", async () => {
  fake();
  await sessions.createSession(IMAGE, "fromenv");
  const cwd = mkdtempSync(join(tmpdir(), "previs-env-"));
  writeFileSync(join(cwd, ".env"), `MISCHIEF_RUNS_DIR=${process.env.MISCHIEF_RUNS_DIR}\n`);
  const env = { ...process.env };
  delete env.MISCHIEF_RUNS_DIR;
  const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
  const out = spawnSync(tsx, [join(process.cwd(), "src/app/cli.ts"), "sessions"], { cwd, env, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /fromenv/);
});



test("test-run preserves an in-flight take when polling cannot answer", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "previs-resume-cli-"));
  mkdirSync(join(cwd, "samples"));
  writeFileSync(join(cwd, "samples/relic.png"), "frame");
  writeFileSync(join(cwd, "samples/relic.txt"), "push in");
  const runs = join(cwd, "runs");
  mkdirSync(join(runs, "relic"), { recursive: true });
  const session = { name: "relic", image: "frame.png", createdAt: "now", starred: null, plan: null, takes: [{ n: 1, state: "submitted", prompt: "push in", model: "tbc/mischief-1", duration: 3, resolution: "480p", jobId: "already-paid", pollingUrl: "/api/v1/videos/already-paid", estimatedCostUsd: 0.015, at: "now" }] };
  writeFileSync(join(runs, "relic/session.json"), JSON.stringify(session));
  const mock = join(cwd, "mock.mjs");
  writeFileSync(mock, 'import { appendFileSync } from "node:fs"; globalThis.fetch = async (url, init = {}) => { appendFileSync("requests.txt", `${init.method ?? "GET"} ${url}\\n`); return Response.json({ error: "temporarily unavailable" }, { status: 403 }); };');
  const out = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--import", mock, join(process.cwd(), "scripts/test-run.ts")], { cwd, env: { ...process.env, MISCHIEF_RUNS_DIR: runs, OPENROUTER_API_KEY: "test" }, encoding: "utf8", timeout: 10_000 });
  assert.equal(out.status, 1, out.stderr);
  assert.match(out.stdout, /No take finished/);
  assert.doesNotMatch(readFileSync(join(cwd, "requests.txt"), "utf8"), /POST/);
  const kept = JSON.parse(readFileSync(join(runs, "relic/session.json"), "utf8"));
  assert.equal(kept.takes.length, 1);
  assert.equal(kept.takes[0].jobId, "already-paid");
  assert.equal(kept.takes[0].state, "submitted");
});
