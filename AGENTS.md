# AGENTS.md

Notes for coding agents working in this repo or copying the previs flow into another project.

## What this repo is

A small CLI and local viewer: one start image and a motion prompt in, 3 mischief draft takes out; the user stars one, a vision model reads 4 frames of it into a JSON scene plan, and the build writes a plain Three.js page where each layer is a plane textured with a loop of the take.

- `src/mischief.ts`: the shared client, byte-identical to mischief-template. Do not edit it here; change the template and copy it out.
- `src/app/commands.ts`: `draftTakes`, `resumeTakes`, `makePlan`, `buildScene`. Read this first.
- `src/app/session.ts`: `runs/<name>/session.json`, each take's state (`submitted`, `completed`, `failed`) and every plan record.
- `src/app/vision.ts`: the model check and the chat completions call. `src/app/plan.ts`: the instructions, the plan types and `normalizePlan`.
- `src/app/scene/`: `index.html` (the page) and `layout.js` (pure maths, unit tested). The build copies both next to `plan.json` and the loop.
- `src/app/viewer.ts` and `viewer.html`: the local viewer on port 4173, localhost only.

## What one run costs

| What | Settings | Cost |
| --- | --- | --- |
| One draft take | 3 s at 480p | $0.015 |
| Three draft takes | 3 s at 480p | $0.045 |
| One draft take | 5 s at 720p | $0.05 |
| One plan | google/gemini-3.8-flash, 4 frames at 832x480 | about $0.01 |
| The sample start image | google/gemini-3-pro-image, 16:9 | about $0.14 |
| A build | ffmpeg and file copies | $0 |

Video prices from OpenRouter on 2026-12-01. The plan step prints an estimate from the model's per-token prices in `GET /api/v1/models` before it calls, then the real `usage.cost`. Every paid step prints its cost and wall time and the session's total (drafts, plan, all).

## Rules for this kit

- Save each take's job id in `session.json` before polling. `--resume` polls and downloads saved jobs and never submits.
- Never resubmit a failed take automatically. A new take is a new paid submit the user asked for.
- A bad key, no credit or a rate limit stops the batch (`createBatchGuard`) instead of failing every remaining take.
- `plan` refuses to run twice unless `--again`, because each run is a paid call. A failed `--again` keeps the earlier completed plan as the current one; both stay in `pastPlans` so the session total counts every call. An unusable reply is still billed: keep its real cost.
- A refused plan call (4xx) is free; a 5xx or a timeout may have been billed, so count its estimate.
- Check the vision model id in `GET /api/v1/models` before calling it: it must take image input and give text output.
- `normalizePlan` is the trust boundary for the model's JSON. It clamps the field of view (15 to 90) and depths (0.5 to 1000), rebases the camera path to start at the origin looking down -z, fills missing `t` values, keeps at most 8 layers sorted far to near, and adds a full-frame backdrop if nothing covers the frame. Keep the page simple by keeping this strict.
- `layerTransform` sizes each plane to fill exactly its `rect` of the frustum at its depth, from the starting camera. That is why the layers line up into the original frame at t = 0. Do not change it without changing its test.
- A `plan.json` with `"edited": true` in the scene folder wins over the stored plan on the next build.
- The page must be served over http. Opened as `file://`, WebGL refuses the video as a cross-origin texture. The page detects this and says so.
- Tests: `npm test` (offline, fetch is faked; the ffmpeg tests run when ffmpeg is installed) and `npm run typecheck`.

## The model

| Fact | Value | Source |
| --- | --- | --- |
| Model id | `tbc/mischief-1` (canonical `tbc/mischief-1-20261023`) | `GET /api/v1/videos/models` |
| Provider | Ambient | `GET /api/v1/models/tbc/mischief-1/endpoints` |
| Input | One image as `first_frame` and a text prompt. Both are required | models API, probe |
| Image formats | `data:` URLs and public https URLs both work | probe |
| Input shape | Any. Non-16:9 images (portrait, square) are center-cropped to 16:9, no bars | probe |
| Output shape | 16:9 only. `480p` is 832x480 (the metadata says 854x480), `720p` is 1280x720. H.264, 16 fps | probe |
| Duration | 3 or 5 seconds, which come back as 3.06 s or 5.06 s of video | models API, probe |
| Defaults | 3 s at 480p when `duration` and `resolution` are omitted | probe |
| Audio | None | models API |
| Seed | Accepted, but not deterministic: the same seed and inputs gave different clips | probe |
| Passthrough options | None | models API: `allowed_passthrough_parameters: []` |
| Price | 0.5 cents per output second at 480p, 1 cent at 720p | models API `pricing_skus` |
| Cost reporting | `usage.cost` is on the completed job and matches the price table | probe |
| Wall time | 16 to 27 s per clip, submit to download | probe |
| Output lifetime | Download URLs expire after 24 hours | probe |

So a 5 second clip costs $0.025 at 480p and $0.05 at 720p. A 3 second 480p draft costs $0.015. For a final take, `bytedance/seedance-2.0` costs about $0.76 for 5 s at 720p (OpenRouter, 2026-12-01).

What returns a 400 at submit, at no cost: a duration other than 3 or 5, any aspect ratio other than 16:9, a resolution other than 480p or 720p, a missing image, a missing prompt, and a `last_frame` image.

The completed job has these keys: `id`, `generation_id`, `polling_url`, `status`, `unsigned_urls`, `urls`, `usage`, `expires_at`. Statuses seen while polling: `pending`, `pending` with `queued_at_provider`, `in_progress` with `finalizing`, then `completed` (`generating` and `progress` were not seen). Two runs with seed 42 and the same inputs gave different files (PSNR 19 dB between them).

The probe ran on 2026-11-30 in [mischief-template](https://github.com/ZakKrevitt/mischief-template), which ships `npm run probe`. Run that command from the template repository when OpenRouter changes the model; this kit does not ship the probe.

## The API flow

The video API is async. Three calls:

```text
POST /api/v1/videos                         -> { id, polling_url, status: "pending" }
GET  <polling_url>   (repeat every ~5 s)    -> status: pending -> in_progress -> completed
GET  /api/v1/videos/{id}/content?index=0    -> MP4 bytes
```

Request body the client sends:

```json
{
  "model": "tbc/mischief-1",
  "prompt": "Slow push in, steam rising from the cup",
  "duration": 5,
  "resolution": "480p",
  "aspect_ratio": "16:9",
  "seed": 7,
  "frame_images": [
    { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,..." }, "frame_type": "first_frame" }
  ]
}
```

Job fields worth knowing: `status_detail` (`submitting`, `queued_at_provider`, `generating`, `finalizing`), `progress` (0 to 100, only some providers), `unsigned_urls` (need the API key; absolute, and OpenRouter says they and `polling_url` can point at a regional host, so use them as returned), `urls` (signed, no key needed, valid until `expires_at`: treat them like secrets), `usage.cost` in USD once completed. Terminal states are `completed`, `failed`, `cancelled` and `expired`.

## Rules for code that calls mischief

- Every submit is a paid generation. Never retry a submit automatically. Retry only polls and downloads, and only on 429, 5xx or a network error (the client does this: polls keep going through an outage until the timeout, downloads retry six times with backoff).
- Store `job.id` as soon as `submit()` returns (or take it from the error). After a poll or download error, `resumableJob(err)` returns the job: finish it with `resume(job)`, which never submits again. Only a clip with no job, or one that ended `failed`, `cancelled` or `expired`, needs a new submit.
- Stop a batch at the first error where `shouldStopBatch(err)` is true: a missing or bad key (401), no credits (402) or no access (403). Every later submit would fail the same way.
- In a batch, use `createBatchGuard()`: call `guard.succeeded()` after each clip, and stop the batch when `guard.failed(err)` returns true. It stops on any `shouldStopBatch` error; after 3 submits in a row that failed with a 5xx, a network error or a 429 (an outage or a rate-limit storm); and after 5 submit failures in the batch that may have been billed (5xx or network), so an on-and-off outage stops too. Other free failures (a 400, or a job that ended `failed`) neither count nor reset the run. With 3 clips in flight, expect up to 5 failed submits before the stop takes effect.
- Validate duration and resolution before submitting (`validateRequest`). The API would reject them anyway, but a local error is clearer.
- Show cost and wall time for every run. Use `usage.cost` when present, the price table otherwise.
- Run batches with `mapWithConcurrency(items, 3, fn)`: at most 3 clips in flight.
- When a clip fails, check `resumableJob(err)` first. If it returns a job, call `resume(job)` instead of submitting again; resuming never pays twice.
- `billingOutcome(err)` follows OpenRouter's billing rules: a 4xx on submit, an error before submit, or a job that ended `failed`, `cancelled` or `expired` is `not_billed`. A 5xx or network error on submit (the job may have started), a poll timeout or error, or a download error after completion is `may_be_billed`. Use it to count failed clips in the run's cost total and to word error messages. A failed job can still be charged in rare cases (moderation), so check https://openrouter.ai/activity before assuming a retry is free.
- The key comes from `OPENROUTER_API_KEY` in `.env`. The client sends it only to openrouter.ai and its https subdomains (regional hosts), never to signed storage URLs. If a host refuses it, polls fall back to `/api/v1/videos/{id}` and downloads to `/api/v1/videos/{id}/content`, then the signed `urls[0]`.
- Always send a prompt. The client refuses a request without one, because the API returns 400.
- Do not promise reproducible clips from a seed. To keep a take, keep the MP4.
- Download within 24 hours of completion, or keep the bytes yourself.
- Any image shape works as input, but mischief center-crops it to 16:9, so frame the subject in the middle. For a vertical or square result, generate 16:9 and crop afterwards with ffmpeg; mischief cannot output portrait.
- No start image yet? Make a still with a cheap image model first, then animate it.


## What broke or surprised

- The prompt is required, although the docs describe it as optional for image-input models.
- 480p is 832x480, not the 854x480 listed in `supported_sizes`.
- The seed does not make clips repeatable.
- OpenRouter's general model list (`/api/v1/models`) shows mischief pricing as 0. The real prices are only in `/api/v1/videos/models` under `pricing_skus`.
