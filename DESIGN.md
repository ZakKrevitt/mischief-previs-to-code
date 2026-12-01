# DESIGN.md

No PRODUCT.md exists for this kit, so the direction below was chosen from the recipe brief: a local tool for someone iterating on a shot.

## Scene page (`src/app/scene/index.html`)

- Mode: Operate. The canvas is the work; the side panel holds the few controls that change it (playback, field of view, each layer's depth, save).
- Direction: "editing bay". A cool near-black surround (#121416) so the clip's colours read true, one slightly lifted panel (#1a1d20), warm off-white type (#ece9e2), a muted grey-beige (#a7a298) for secondary text, and a pale verdigris green (#8fc3a8) only for the primary action, pressed states and focus.
- Intensity: low. Motion comes only from the scene itself. With reduced motion the camera and loop start paused.
- Type: the system UI face (San Francisco, Segoe UI, Roboto), with no web font to load, at 400, 500 and 600, tabular figures for values. Monospace only for commands.
- Layout: canvas left at the largest 16:9 size that fits, a 320 px panel right. Below 860 px the panel moves under the canvas.
- States: loading, opened as a file (explains why and how to serve it), WebGL unavailable, plan missing, playing or paused, draft shown for comparison, saved.
- Honesty: a standing line under the title says this is a blockout from four frames, not a match of the clip.

## Viewer (`src/app/viewer.html`)

- Mode: Operate. Same palette and type. One section per session: name and spend, the prompt, the next step, then the takes in a grid with a Star button each (`aria-pressed`). The starred take gets an accent outline, not a stripe.
- States: no sessions (shows the draft command), a take still running (shows the resume command), a failed take (its error), plan and scene ready (an "Open the scene" link).
