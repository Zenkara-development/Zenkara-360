/**
 * Worker-thread entry for the face pipeline (see runtime.ts). One job at a
 * time: { id, frames: Uint8Array[], thumbnailIndex? } → per-frame results.
 * Never logs images or descriptors.
 */
import { parentPort } from 'worker_threads';
import { analyzeFrame, makeThumbnail, getRuntime, runtimeInfo } from './runtime';

interface Job { id: number; type: 'analyze' | 'warmup'; frames?: Uint8Array[] }
interface ThumbJob { id: number; type: 'thumbnail'; frame: Uint8Array }

if (!parentPort) throw new Error('faceRecognition/worker must run as a worker thread');
const port = parentPort;

port.on('message', async (job: Job | ThumbJob) => {
  try {
    if (job.type === 'warmup') {
      await getRuntime();
      port.postMessage({ id: job.id, ok: true, info: await runtimeInfo() });
      return;
    }
    if (job.type === 'thumbnail') {
      port.postMessage({ id: job.id, ok: true, thumbnail: await makeThumbnail(Buffer.from((job as ThumbJob).frame)) });
      return;
    }
    const results = [];
    for (const f of (job as Job).frames || []) results.push(await analyzeFrame(Buffer.from(f)));
    port.postMessage({ id: job.id, ok: true, results });
  } catch (err: any) {
    port.postMessage({ id: job.id, ok: false, error: String(err?.message || err) });
  }
});
