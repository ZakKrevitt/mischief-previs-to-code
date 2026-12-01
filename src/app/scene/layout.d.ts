export interface Rect { x: number; y: number; w: number; h: number }
export interface CameraKey { t: number; position: [number, number, number]; lookAt: [number, number, number] }
export function layerTransform(rect: Rect, depth: number, fovDeg: number, aspect: number): { width: number; height: number; x: number; y: number; z: number };
export function textureWindow(rect: Rect): { repeat: [number, number]; offset: [number, number] };
export function sampleCamera(path: CameraKey[], t: number): { position: number[]; lookAt: number[] };
