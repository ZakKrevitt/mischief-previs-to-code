# The relic sample

`relic.still.txt` is the prompt for the start image (`npm run make-still -- samples/relic`, google/gemini-3-pro-image, 16:9). It asks for three clear layers, a stone beast in front, a temple gate in the middle and mountains behind, because the vision model rebuilds a scene best when the planes are easy to tell apart.

`relic.txt` is the motion prompt for the draft takes. A slow push with a slight sideways drift shows parallax between the layers, which is what the plan step needs to judge depth.

Both are plain text written for this kit. No reference images went into them.
