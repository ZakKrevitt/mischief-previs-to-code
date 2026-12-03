/**
 * The demo, end to end on the sample image: one 3 s 480p take ($0.015), starred, planned by
 * the vision model (about a cent), and built into a Three.js scene.
 *
 *   npm run make-still -- samples/relic     once, about $0.14: makes samples/relic.png from relic.still.txt
 *   npm run test-run                         about $0.03 in all
 *   npm run test-run -- --takes 3            the full flow: 3 takes, then star the best in the viewer and run plan and build yourself
 *
 * It writes runs/relic/ (git ignored), then copies the scene's still, loop and plan into
 * media/ with a GIF of the take for the README.
 */

import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildScene, draftTakes, makePlan, resumeTakes } from "../src/app/commands.ts";
import { makeGif } from "../src/app/media.ts";
import { createSession, loadSession, saveSession, sessionDir, star, totals } from "../src/app/session.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
const { values } = parseArgs({ options: { takes: { type: "string", default: "1" } } });
const log = (l: string) => console.log(l);

if (!existsSync("samples/relic.png")) {
  console.log("samples/relic.png is not there yet. Make it first (one paid image call, about $0.14):");
  console.log("  npm run make-still -- samples/relic");
  process.exit(1);
}
const prompt = (await readFile("samples/relic.txt", "utf8")).trim();
const started = Date.now();

// Rerunning picks the session up where it stopped, so nothing is paid for twice.
const session = existsSync(join(sessionDir("relic"), "session.json")) ? await loadSession("relic") : await createSession("samples/relic.png", "relic");
await resumeTakes(session, log);
if (!session.takes.some((t) => t.state === "completed" || t.state === "submitted")) {
  await draftTakes(session, { prompt, takes: Number(values.takes), duration: 3, resolution: "480p", log });
}
const done = session.takes.filter((t) => t.state === "completed");
if (!done.length) {
  console.log("No take finished. Run npm run test-run again to resume (no new charge for submitted takes).");
  process.exit(1);
}
if (done.length > 1 && session.starred === null) {
  console.log(`${done.length} takes are ready. Star one in the viewer (npm run view), then run npm run plan -- relic and npm run build -- relic.`);
  process.exit(0);
}
if (session.starred === null) {
  star(session, done[0]!.n);
  await saveSession(session);
}
if (session.plan?.state !== "completed") await makePlan(session, { log });
const out = await buildScene(session, { log });

await mkdir("media/relic", { recursive: true });
for (const f of ["index.html", "layout.js", "loop.mp4", "draft.mp4"]) await cp(join(out, f), join("media/relic", f));
// The committed copy keeps the still as a small JPEG (samples/relic.png is the full-size original).
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", join(out, "still.png"), "-q:v", "3", "media/relic/still.jpg"]);
const plan = JSON.parse(await readFile(join(out, "plan.json"), "utf8"));
await writeFile("media/relic/plan.json", JSON.stringify({ ...plan, still: "still.jpg" }, null, 2) + "\n");
const gif = makeGif(join(out, "draft.mp4"), "media/relic-take.gif", 3 * 1024 * 1024);
const t = totals(session);
console.log(`\nDrafts $${t.draftsUsd}, plan $${t.planUsd}, total $${t.totalUsd}, ${((Date.now() - started) / 1000).toFixed(1)} s.`);
console.log(`media/relic/ holds a copy of the scene (open it with npx serve media/relic), media/relic-take.gif is ${(gif.bytes / 1e6).toFixed(1)} MB.`);
