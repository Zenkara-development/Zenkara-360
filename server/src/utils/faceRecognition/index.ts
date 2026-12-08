/**
 * Main-thread client for the face worker (worker.ts). Starts the worker on
 * first use, runs one job at a time, times jobs out, and replaces a crashed
 * or hung worker. Used only by the attendance-terminal endpoints — the
 * existing browser face flow does not touch any of this.
 */
import path from 'path';
import { Worker } from 'worker_threads';
import type { FrameResult } from './runtime';

export type { FrameResult, FrameStatus } from './runtime';

const JOB_TIMEOUT_MS = Number(process.env.FACE_JOB_TIMEOUT_MS) || 30_000;
const MAX_QUEUE = Number(process.env.FACE_MAX_QUEUE) || 20;

export class FaceEngineBusyError extends Error { constructor() { super('Face recognition is busy — try again in a moment.'); } }
export class FaceEngineUnavailableError extends Error {}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();
let state: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let lastError: string | null = null;
let info: { mode: string; faceApi: string; tfjs: string; backend: string } | null = null;

function spawn(): Worker {
  const isTs = __filename.endsWith('.ts');
  const file = path.join(__dirname, isTs ? 'worker.ts' : 'worker.js');
  // Dev (ts-node-dev) runs TypeScript directly; the worker needs ts-node too.
  const w = new Worker(file, isTs ? { execArgv: ['--require', 'ts-node/register/transpile-only'] } : {});
  w.on('message', (msg: { id: number; ok: boolean; error?: string; [k: string]: any }) => {
    const p = pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg); else p.reject(new FaceEngineUnavailableError(msg.error || 'Face engine error'));
  });
  const fail = (err: Error) => {
    console.error('[face] worker stopped:', err.message);
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new FaceEngineUnavailableError('Face engine restarted — try again.')); }
    pending.clear();
    if (worker === w) { worker = null; state = 'idle'; }
  };
  w.on('error', fail);
  w.on('exit', code => { if (code !== 0) fail(new Error(`exit code ${code}`)); else if (worker === w) { worker = null; state = 'idle'; } });
  w.unref(); // never keep the process alive on shutdown
  return w;
}

function run<T>(payload: Record<string, unknown>, transfer: ArrayBuffer[] = []): Promise<T> {
  if (pending.size >= MAX_QUEUE) return Promise.reject(new FaceEngineBusyError());
  if (!worker) worker = spawn();
  const w = worker;
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new FaceEngineUnavailableError('Face recognition timed out.'));
      // A hung worker would block every later job: replace it.
      if (worker === w) { worker = null; state = 'idle'; w.terminate().catch(() => {}); }
    }, JOB_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    w.postMessage({ id, ...payload }, transfer);
  });
}

/** Loads the models (first call only). Safe to call repeatedly. */
export async function warmUpFaceEngine() {
  if (state === 'ready' && worker) return info;
  state = 'loading';
  try {
    const res = await run<{ info: typeof info }>({ type: 'warmup' });
    info = res.info; state = 'ready'; lastError = null;
    console.log(`[face] engine ready: face-api ${info?.faceApi}, tfjs ${info?.tfjs}, backend ${info?.backend}`);
    return info;
  } catch (err: any) {
    state = 'error'; lastError = String(err?.message || err);
    throw err;
  }
}

export function faceEngineStatus() {
  return { state, info, lastError };
}

/** Runs the browser-identical pipeline on each JPEG frame. */
export async function analyzeFrames(frames: Buffer[]): Promise<FrameResult[]> {
  await warmUpFaceEngine();
  const copies = frames.map(f => new Uint8Array(f)); // own copies, so they can be transferred
  const res = await run<{ results: FrameResult[] }>({ type: 'analyze', frames: copies }, copies.map(c => c.buffer as ArrayBuffer));
  return res.results;
}

export async function makeEvidenceThumbnail(frame: Buffer): Promise<string | null> {
  const copy = new Uint8Array(frame);
  const res = await run<{ thumbnail: string | null }>({ type: 'thumbnail', frame: copy }, [copy.buffer as ArrayBuffer]);
  return res.thumbnail;
}
