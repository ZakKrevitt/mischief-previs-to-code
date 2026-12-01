/**
 * mischief-previs-to-code CLI.
 *
 *   npm run draft -- <image> --prompt "..." [--takes 3] [--duration 3] [--resolution 480p] [--name relic]
 *   npm run draft -- --session <name> --prompt "..."     more takes on an existing session
 *   npm run draft -- --session <name> --resume           finish takes an interrupted run left behind (free)
 *   npm run star -- <session> <take>                     or press Star in the viewer
 *   npm run plan -- <session> [--model google/gemini-3.8-flash] [--frames 4] [--again]
 *   npm run build -- <session> [--loop pingpong|crossfade]
 *   npm run sessions
 *   npm run view                                         http://localhost:4173: takes, star, and the built scene
 */

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { DURATIONS, RESOLUTIONS, type Duration, type Resolution } from "../mischief.ts";
import { buildScene, draftTakes, makePlan, resumeTakes } from "./commands.ts";
import { LOOP_MODES, hasFfmpeg, type LoopMode } from "./media.ts";
import { createSession, listSessions, loadSession, saveSession, star, totals } from "./session.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const log = (line: string) => console.log(line);
const money = (n: number) => `$${n.toFixed(4)}`;

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      prompt: { type: "string" },
      takes: { type: "string", default: "3" },
      duration: { type: "string", default: "3" },
      resolution: { type: "string", default: "480p" },
      session: { type: "string" },
      name: { type: "string" },
      resume: { type: "boolean", default: false },
      model: { type: "string" },
      frames: { type: "string", default: "4" },
      again: { type: "boolean", default: false },
      loop: { type: "string", default: "pingpong" },
    },
  });

  switch (command) {
    case "draft": {
      const session = values.session ? await loadSession(values.session) : await newSession(positionals[0], values.name);
      if (values.resume) {
        const n = await resumeTakes(session, log);
        log(n ? `Resumed ${n} take${n === 1 ? "" : "s"}.` : "Nothing to resume.");
        return;
      }
      const duration = Number(values.duration) as Duration;
      const resolution = values.resolution as Resolution;
      if (!DURATIONS.includes(duration)) throw new Error("--duration must be 3 or 5.");
      if (!RESOLUTIONS.includes(resolution)) throw new Error("--resolution must be 480p or 720p.");
      const started = Date.now();
      await draftTakes(session, { prompt: values.prompt ?? "", takes: Number(values.takes), duration, resolution, log });
      const t = totals(session);
      log(`Drafts so far ${money(t.draftsUsd)}, ${((Date.now() - started) / 1000).toFixed(1)} s. Next: npm run view, star a take, then npm run plan -- ${session.name}`);
      return;
    }
    case "star": {
      const [name, take] = positionals;
      if (!name || !take) throw new Error("Usage: npm run star -- <session> <take>");
      const session = star(await loadSession(name), Number(take));
      await saveSession(session);
      log(`Starred take ${take} of ${name}. Next: npm run plan -- ${name}`);
      return;
    }
    case "plan": {
      const session = await loadSession(need(positionals[0], "plan"));
      if (!hasFfmpeg()) throw new Error("plan needs ffmpeg to pull frames from the take. Install it (brew install ffmpeg).");
      await makePlan(session, { model: values.model, frames: Number(values.frames), again: values.again, log });
      log(`Session total ${money(totals(session).totalUsd)}. Next: npm run build -- ${session.name}`);
      return;
    }
    case "build": {
      const session = await loadSession(need(positionals[0], "build"));
      if (!LOOP_MODES.includes(values.loop as LoopMode)) throw new Error("--loop must be pingpong or crossfade.");
      if (!hasFfmpeg()) throw new Error("build needs ffmpeg to loop the take. Install it (brew install ffmpeg).");
      await buildScene(session, { loop: values.loop as LoopMode, log });
      log(`Open it: npm run view, then "Open the scene" (http://localhost:4173/files/${session.name}/scene/)`);
      return;
    }
    case "sessions": {
      const sessions = await listSessions();
      if (!sessions.length) return log("No sessions yet.");
      for (const s of sessions) {
        const t = totals(s);
        const done = s.takes.filter((x) => x.state === "completed").length;
        log(`${s.name.padEnd(24)} ${done}/${s.takes.length} takes  star ${s.starred ?? "-"}  plan ${s.plan?.state ?? "-"}  ${money(t.totalUsd)}`);
      }
      return;
    }
    default:
      throw new Error("Commands: draft, star, plan, build, sessions. See README.md.");
  }
}

async function newSession(image: string | undefined, name?: string) {
  if (!image) throw new Error('Pass a start image: npm run draft -- samples/relic.png --prompt "slow push in"');
  if (!existsSync(image)) throw new Error(`No file ${image}.`);
  return createSession(image, name);
}

function need(v: string | undefined, command: string): string {
  if (!v) throw new Error(`Usage: npm run ${command} -- <session>`);
  return v;
}

main(process.argv.slice(2)).catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
