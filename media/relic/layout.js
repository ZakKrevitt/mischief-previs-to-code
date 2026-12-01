// Shared by the generated Three.js page and the tests: plain JavaScript, no build step.
//
// The camera starts at the origin looking down -z. A layer is a plane at `depth` metres whose
// `rect` (fractions of the first frame, top-left origin) is sized so that, from the starting
// camera, it covers exactly that part of the frame. So at t = 0 the stack of planes looks like
// the start image, and parallax appears as soon as the camera moves.

/** Position and size of a layer's plane. fovDeg is the vertical field of view. */
export function layerTransform(rect, depth, fovDeg, aspect) {
  const frameH = 2 * depth * Math.tan((fovDeg * Math.PI) / 360);
  const frameW = frameH * aspect;
  return {
    width: rect.w * frameW,
    height: rect.h * frameH,
    x: (rect.x + rect.w / 2 - 0.5) * frameW,
    y: (0.5 - (rect.y + rect.h / 2)) * frameH,
    z: -depth,
  };
}

/** Texture repeat and offset that show only `rect` of the frame (three.js UVs start bottom-left). */
export function textureWindow(rect) {
  return { repeat: [rect.w, rect.h], offset: [rect.x, 1 - rect.y - rect.h] };
}

const lerp = (a, b, k) => a + (b - a) * k;
const ease = (k) => k * k * (3 - 2 * k);

/** Camera position and look-at point at time t (0 to 1) along the planned keys, eased between keys. */
export function sampleCamera(path, t) {
  const keys = path;
  if (t <= keys[0].t) return { position: keys[0].position.slice(), lookAt: keys[0].lookAt.slice() };
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (t <= b.t) {
      const k = ease(b.t === a.t ? 1 : (t - a.t) / (b.t - a.t));
      return {
        position: a.position.map((v, j) => lerp(v, b.position[j], k)),
        lookAt: a.lookAt.map((v, j) => lerp(v, b.lookAt[j], k)),
      };
    }
  }
  const last = keys[keys.length - 1];
  return { position: last.position.slice(), lookAt: last.lookAt.slice() };
}
