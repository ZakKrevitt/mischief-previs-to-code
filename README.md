# mischief-previs-to-code

Draft a shot with [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) on OpenRouter, star the take you like, and have a vision model rebuild it as a Three.js blockout. Each layer of the scene is a plane (or a box) at its own depth, textured with a seamless loop of the take, and the camera follows the move the model read from the clip. The page is plain HTML with no build step, so you can open it, nudge the depths and keep going in code.

The result is a blockout to iterate on, not a match of the clip. Depth from four frames is a guess, and the page says so.

![The draft take of the sample relic shot](media/relic-take.gif)

![The scene page rebuilding that take as three layers](media/relic-scene.jpg)

The sample, made in one run: the start image (`samples/relic.png`, about $0.14), one 3 s 480p take ($0.015) and the plan from `google/gemini-3.8-flash` ($0.0068), $0.16 in all. The model split the shot into three layers (mountains and sky at 65 m, the temple gate at 7.5 m, the winged lion as a box at 3.6 m) and read the move as "push in and truck right". The second picture is the scene page partway through that move: the near layers have shifted against the far ones, and the seams show where the layers were cut. That is the blockout to refine, not a finished shot. The built page is in `media/relic/` (`npx serve media/relic`).

A full run is 3 takes at 3 s 480p ($0.045) plus one vision call (about a cent): under $0.06.

## Copy for AI

```text
Build a "previs to code" tool in this project using tbc/mischief-1 on OpenRouter.
Use https://github.com/ZakKrevitt/mischief-previs-to-code as the reference implementation,
especially src/mischief.ts (copy it in as-is), src/app/commands.ts, src/app/plan.ts,
src/app/scene/ and AGENTS.md.
Flow: the user gives one 16:9 start image and a motion prompt. Make 3 draft takes with
mischief (3 s, 480p) and let the user star one. Extract 4 frames from the starred take with
ffmpeg and send them with the prompt to a vision chat model on OpenRouter, asking for a JSON
scene plan: camera position and path, a few planes or boxes for the main layers (foreground,
subject, background) with their depth, and which layer gets which texture. Then generate a
Three.js page from that plan: each layer is a plane with a VideoTexture from a mischief loop
(or the still), the camera follows the planned path, and the scene is a plain HTML page with
no build step, served by a static server (for example npx serve): opened as a file:// page,
the browser treats the videos as cross-origin and WebGL refuses the textures. Say so in the
README. The result is a blockout to iterate on, not a match of the clip: say so in
the UI.
mischief limits: image to video only, every clip needs a start image AND a prompt. Output is
16:9 only (other shapes are center-cropped), 3 or 5 s, 480p (832x480) or 720p (1280x720),
16 fps, no audio, and it does not accept a last_frame. A seed is accepted but not repeatable.
The API is async: POST /api/v1/videos, poll the returned polling_url until status is completed,
then download /api/v1/videos/{id}/content?index=0 within 24 hours.
Loops for textures: mischief cannot end on its first frame, so make loops by ping-pong
(the clip, then the clip reversed) or by crossfading the last 0.5 s into the first with ffmpeg.
Read the key from OPENROUTER_API_KEY in .env and never hardcode it. Check the vision model id
in GET /api/v1/models before using it. Show the cost and wall time of every call and the total.
Save each job id as soon as it is submitted. Never retry a submit automatically: each submit
is a paid generation.```

## Quickstart

Needs Node 20.12 or newer and ffmpeg.

```bash
git clone https://github.com/ZakKrevitt/mischief-previs-to-code && cd mischief-previs-to-code
npm install
cp .env.example .env                       # then paste your key from openrouter.ai/settings/keys
npm run draft -- samples/relic.png --prompt "$(cat samples/relic.txt)" --name relic   # 3 takes, $0.045
npm run view                               # http://localhost:4173: watch the takes, press Star
npm run plan -- relic                      # the vision call, about a cent
npm run build -- relic                     # writes runs/relic/scene/, free
```

`samples/relic.png` is committed, so the draft starts from it with no image call. `npm run make-still -- samples/<name>` makes a new start image from `samples/<name>.still.txt` (about $0.14) and skips a file that exists.

Then open the scene from the viewer ("Open the scene"), or serve the folder yourself with `npx serve runs/relic/scene`.

`npm run test-run` does the whole flow with one take ($0.015 plus the vision call) and copies the scene into `media/relic/`.

### Open it over http, not as a file

Opened as a `file://` page, the browser treats the loop video as cross-origin and WebGL refuses it as a texture, so the planes stay black. Use `npm run view` or any static server (`npx serve runs/relic/scene`). The page shows a message when it is opened as a file.

## The steps

| Command | What it does | Cost |
| --- | --- | --- |
| `npm run draft -- <image> --prompt "..."` | Makes takes of one shot (default 3, 3 s, 480p) and saves them in `runs/<name>/` | $0.015 a take at 3 s 480p |
| `npm run draft -- --session <name> --resume` | Finishes takes an interrupted run left behind | free |
| `npm run star -- <session> <take>` | Stars a take (or press Star in the viewer) | free |
| `npm run plan -- <session>` | Pulls 4 frames from the starred take and asks a vision model for a JSON scene plan | about a cent |
| `npm run plan -- <session> --again` | Pays for a new plan; a failed one keeps the old plan | about a cent |
| `npm run build -- <session>` | Loops the take with ffmpeg and writes the Three.js page | free |
| `npm run sessions` | Lists sessions with their takes, star, plan and spend | free |
| `npm run view` | The local viewer on http://localhost:4173 | free |
| `npm run make-still -- samples/<name>` | Makes a 16:9 image from `samples/<name>.still.txt`, and skips one that exists | about $0.14 |

Every paid step prints its real cost (OpenRouter's `usage.cost`) and wall time, and the session's running total.

The vision model defaults to `google/gemini-3.8-flash`. Pass `--model <id>` to use another; the plan step first checks the id in `GET /api/v1/models` and stops if it is missing or cannot read images.

## The scene page

`runs/<name>/scene/` holds `index.html`, `layout.js`, `plan.json`, `loop.mp4` (the take as a ping-pong loop, or `--loop crossfade`), `draft.mp4` and the start still.

- Each layer shows its part of the first frame, cut from the loop, at its planned depth. From the starting camera the layers line up into the original frame; as the camera moves they separate, which is the parallax the blockout is for.
- A depth slider for each layer and one for the field of view. Pause, "Show the draft" (the take on top, to compare) and Reset.
- "Save plan.json" downloads the plan with your changes. Put it back in `runs/<name>/scene/` and the next build keeps it (it is marked `"edited": true`).
- Motion follows the system's reduced-motion setting: the camera holds still and the loop pauses until you press Play.

The page loads Three.js 0.160.0 from jsDelivr through an import map. Copy the folder anywhere with a static server; nothing else is needed.

## Files

- `src/mischief.ts`: the shared mischief client, byte-identical to [mischief-template](https://github.com/ZakKrevitt/mischief-template).
- `src/app/commands.ts`: draft, plan and build. Read this first.
- `src/app/session.ts`: a session's takes, star, plans and spend, in `runs/<name>/session.json`.
- `src/app/vision.ts` and `src/app/plan.ts`: the vision call, the plan's JSON shape and the clean-up of what the model returns.
- `src/app/scene/`: the page template and `layout.js`, the maths that puts each layer where it covers its part of the frame.
- `src/app/viewer.ts`: the local viewer. It only answers on localhost.

## Tests

`npm test` runs offline against a fake OpenRouter, so it costs nothing. `npm run typecheck` checks the types. The ffmpeg tests run when ffmpeg is installed.

## License

MIT
