/**
 * Server-side face pipeline for attendance terminals (Raspberry Pi kiosks).
 *
 * COMPATIBILITY IS THE WHOLE POINT OF THIS FILE. Employees enrolled in the
 * browser (client/src/shared/face.ts) and their descriptors live in
 * face_enrollments. A terminal uploads a photo instead, so the server must
 * produce descriptors in the SAME embedding space, which means:
 *   - the same library and version:  @vladmandic/face-api 1.7.15
 *   - the same three weight files:   client/public/models/face (hash-checked)
 *   - the same pipeline:             TinyFaceDetector(inputSize 320,
 *     scoreThreshold 0.5) → 68 *tiny* landmarks → faceRecognitionNet → 128 floats
 * Verified on production data in Stage 1 (scripts/face-compat-check.cjs):
 * server-vs-browser genuine distances match browser-vs-browser ones.
 *
 * Two interchangeable TensorFlow runtimes:
 *   - "node": @tensorflow/tfjs-node (native, fast). Installed in its own folder
 *     (server/face-runtime, FACE_RUNTIME_DIR) so the heavy native binary never
 *     touches the app's shared node_modules. Used in production.
 *   - "wasm": @tensorflow/tfjs-backend-wasm (pure wasm). Used when
 *     FACE_RUNTIME_DIR isn't set — local development on Windows, where
 *     tfjs-node has no prebuilt binary.
 *
 * This module only ever runs inside the worker thread (worker.ts), so a
 * 100–200 ms inference never blocks the API's event loop.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';

/* Must stay identical to client/src/shared/face.ts. */
export const DETECTOR_INPUT_SIZE = 320;
export const DETECTOR_SCORE_THRESHOLD = 0.5;
export const DESCRIPTOR_LENGTH = 128;

/** SHA-256 of the weight files the enrolments were made with. A mismatch
 *  means descriptors would no longer be comparable, so the engine refuses to start. */
export const EXPECTED_MODEL_SHA256: Record<string, string> = {
  'tiny_face_detector_model.bin':   'b7503ce7df31039b1c43316a9b865cab6a70dd748cc602d3fa28b551503c3871',
  'face_landmark_68_tiny_model.bin': 'b98e9f2f7da76f8a6dda9741a36ed485b224b889d552de2b2c1bb16217f67bfc',
  'face_recognition_model.bin':     'b413e420d6840b2775fba32008db6f3cddb07d485967fb42cfcf379c16a8c589',
};

export const MIN_IMAGE_W = 320, MIN_IMAGE_H = 240, MAX_IMAGE_W = 1920, MAX_IMAGE_H = 1080;
/** Face must span at least this share of the frame width (browser uses 0.18 on a selfie; a kiosk stands further back). */
export const MIN_FACE_WIDTH_RATIO = 0.15;
const MIN_BRIGHTNESS = 40, MAX_BRIGHTNESS = 225;
const THUMB_WIDTH = 320;
/** Evidence thumbnails are stored as data URLs; keep under SelfieSchema's 60k-char cap. */
const MAX_THUMB_CHARS = 58_000;

export type FrameStatus = 'ok' | 'none' | 'multiple' | 'small' | 'bad_image' | 'too_dark' | 'too_bright';

export interface FrameResult {
  status: FrameStatus;
  descriptor?: number[];
  /** Face box as fractions of the frame (0–1). */
  box?: { x: number; y: number; width: number; height: number };
  score?: number;
  width?: number;
  height?: number;
  brightness?: number;
  ms: number;
}

interface Runtime {
  mode: 'node' | 'wasm';
  faceapi: any;
  tf: any;
  jpeg: any;
  decode: (buf: Buffer) => any; // tf.Tensor3D (int32, RGB)
}

let runtimePromise: Promise<Runtime> | null = null;

function resolveModelsDir(): string {
  const candidates = [
    process.env.FACE_MODELS_DIR,
    // __dirname is server/src/utils/faceRecognition (dev) or server/dist/utils/faceRecognition (prod)
    path.resolve(__dirname, '../../../../client/dist/models/face'),
    path.resolve(__dirname, '../../../../client/public/models/face'),
  ].filter(Boolean) as string[];
  for (const dir of candidates) {
    if (Object.keys(EXPECTED_MODEL_SHA256).every(f => fs.existsSync(path.join(dir, f)))) return dir;
  }
  throw new Error(`Face model files not found (looked in: ${candidates.join(', ')}). Set FACE_MODELS_DIR.`);
}

function verifyModelHashes(dir: string) {
  for (const [file, expected] of Object.entries(EXPECTED_MODEL_SHA256)) {
    const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex');
    if (actual !== expected) {
      throw new Error(`Face model ${file} does not match the model existing enrolments were made with — refusing to start (descriptors would not be comparable).`);
    }
  }
}

async function loadRuntime(): Promise<Runtime> {
  const runtimeDir = process.env.FACE_RUNTIME_DIR;
  const wantNode = (process.env.FACE_RUNTIME || (runtimeDir ? 'node' : 'wasm')) === 'node';
  const req: NodeRequire = runtimeDir ? createRequire(path.join(path.resolve(runtimeDir), 'package.json')) : require;
  let rt: Runtime;

  if (wantNode) {
    req('@tensorflow/tfjs-node'); // registers the native "tensorflow" backend
    const faceapi = req('@vladmandic/face-api/dist/face-api.node.js');
    const tf = faceapi.tf;
    rt = { mode: 'node', faceapi, tf, jpeg: req('jpeg-js'), decode: (buf) => tf.node.decodeImage(buf, 3, 'int32', false) };
  } else {
    const faceapi = req('@vladmandic/face-api/dist/face-api.node-wasm.js');
    const tf = faceapi.tf;
    await tf.setBackend('wasm');
    await tf.ready();
    const jpeg = req('jpeg-js');
    rt = {
      mode: 'wasm', faceapi, tf, jpeg,
      decode: (buf) => {
        const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 64 });
        return tf.tensor3d(img.data, [img.height, img.width, 3], 'int32');
      },
    };
  }

  const modelsDir = resolveModelsDir();
  verifyModelHashes(modelsDir);
  await Promise.all([
    rt.faceapi.nets.tinyFaceDetector.loadFromDisk(modelsDir),
    rt.faceapi.nets.faceLandmark68TinyNet.loadFromDisk(modelsDir),
    rt.faceapi.nets.faceRecognitionNet.loadFromDisk(modelsDir),
  ]);
  return rt;
}

export function getRuntime(): Promise<Runtime> {
  if (!runtimePromise) runtimePromise = loadRuntime().catch(err => { runtimePromise = null; throw err; });
  return runtimePromise;
}

export async function runtimeInfo() {
  const rt = await getRuntime();
  return { mode: rt.mode, faceApi: rt.faceapi.version as string, tfjs: rt.tf.version_core as string, backend: rt.tf.getBackend() as string };
}

/** Reads width/height from a JPEG's SOF marker without decoding it. */
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** Detect exactly one face and compute its descriptor — the browser pipeline, server-side. */
export async function analyzeFrame(buf: Buffer): Promise<FrameResult> {
  const t0 = Date.now();
  const size = jpegSize(buf);
  if (!size || size.width < MIN_IMAGE_W || size.height < MIN_IMAGE_H || size.width > MAX_IMAGE_W || size.height > MAX_IMAGE_H) {
    return { status: 'bad_image', ms: Date.now() - t0 };
  }
  const rt = await getRuntime();
  const { faceapi, tf } = rt;
  let img: any;
  try { img = rt.decode(buf); } catch { return { status: 'bad_image', ms: Date.now() - t0 }; }
  try {
    const [h, w] = img.shape;
    const brightness = tf.tidy(() => img.mean().dataSync()[0]) as number;
    if (brightness < MIN_BRIGHTNESS) return { status: 'too_dark', brightness, width: w, height: h, ms: Date.now() - t0 };
    if (brightness > MAX_BRIGHTNESS) return { status: 'too_bright', brightness, width: w, height: h, ms: Date.now() - t0 };

    const options = new faceapi.TinyFaceDetectorOptions({ inputSize: DETECTOR_INPUT_SIZE, scoreThreshold: DETECTOR_SCORE_THRESHOLD });
    const detections = await faceapi.detectAllFaces(img, options).withFaceLandmarks(true).withFaceDescriptors();
    const base = { width: w, height: h, brightness };
    if (detections.length === 0) return { status: 'none', ...base, ms: Date.now() - t0 };
    if (detections.length > 1) return { status: 'multiple', ...base, ms: Date.now() - t0 };
    const d = detections[0];
    const b = d.detection.box;
    const box = { x: b.x / w, y: b.y / h, width: b.width / w, height: b.height / h };
    if (box.width < MIN_FACE_WIDTH_RATIO) return { status: 'small', box, ...base, ms: Date.now() - t0 };
    const descriptor = Array.from(d.descriptor as Float32Array);
    if (descriptor.length !== DESCRIPTOR_LENGTH) return { status: 'bad_image', ...base, ms: Date.now() - t0 };
    return { status: 'ok', descriptor, box, score: d.detection.score, ...base, ms: Date.now() - t0 };
  } finally {
    img.dispose();
  }
}

/** Small JPEG data URL of a frame, for the attendance record's evidence selfie (only when the org keeps selfies). */
export async function makeThumbnail(buf: Buffer): Promise<string | null> {
  const rt = await getRuntime();
  const { tf, jpeg } = rt;
  let img: any;
  try { img = rt.decode(buf); } catch { return null; }
  try {
    const [h, w] = img.shape;
    const tw = Math.min(THUMB_WIDTH, w);
    const th = Math.round(h * (tw / w));
    const rgba: Uint8Array = tf.tidy(() => {
      const small = tf.image.resizeBilinear(img, [th, tw]).clipByValue(0, 255).toInt();
      const alpha = tf.fill([th, tw, 1], 255, 'int32');
      return new Uint8Array(tf.concat([small, alpha], 2).dataSync());
    });
    for (const quality of [70, 55, 40]) {
      const out = jpeg.encode({ data: rgba, width: tw, height: th }, quality);
      const url = `data:image/jpeg;base64,${Buffer.from(out.data).toString('base64')}`;
      if (url.length <= MAX_THUMB_CHARS) return url;
    }
    return null;
  } finally {
    img.dispose();
  }
}
