#!/usr/bin/env node
/*
 * Stage 1 — face descriptor compatibility check (stand-alone, read-only).
 *
 * Question it answers: can the SERVER, running the same @vladmandic/face-api
 * model as the browser, produce descriptors that are compatible with the
 * descriptors already stored in face_enrollments? If yes, a Raspberry Pi
 * terminal can upload a photo and existing employees need no re-enrolment.
 *
 * How: for each enrolment that kept its sample images (JPEG data URLs saved
 * at enrolment time next to each browser descriptor), recompute a descriptor
 * on the server from that image and compare:
 *   - drift     : server descriptor vs the browser descriptor of the SAME sample
 *   - genuine   : server descriptor vs the person's other stored samples
 *   - impostor  : server descriptor vs every OTHER person's stored samples
 * plus a simulated 1:N identification at several thresholds.
 *
 * Privacy: prints ONLY aggregate numbers. No ids, names, images or
 * descriptors are written anywhere. Input comes on stdin, so this script
 * never sees database credentials.
 *
 * Input (stdin): JSON array of { p: <opaque person key>, d: number[][], s: string[] }
 *   d = stored descriptors, s = sample image data URLs (same order as d).
 *
 * Usage:
 *   node face-compat-check.cjs --models <dir with face-api weights> [--runtime node|wasm] < data.json
 *   node face-compat-check.cjs --models <dir> --selftest     (load models, run on a blank image)
 *
 * Needs, in the folder it runs from: @vladmandic/face-api@1.7.15 and
 * @tensorflow/tfjs-node@4.22.0 (runtime node) or @tensorflow/tfjs-backend-wasm
 * + jpeg-js (runtime wasm). Not part of the API — nothing imports this file.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const MODELS = arg('--models');
const RUNTIME = arg('--runtime', 'node');
const SELFTEST = args.includes('--selftest');
if (!MODELS) { console.error('usage: --models <dir> [--runtime node|wasm] [--selftest] < data.json'); process.exit(2); }

// Same detector settings as client/src/shared/face.ts — must stay identical.
const DETECTOR = { inputSize: 320, scoreThreshold: 0.5 };
const MIN_FACE_WIDTH_RATIO = 0.18;
const THRESHOLDS = [0.4, 0.45, 0.5, 0.55, 0.6];
const MARGIN = 0.08;

const dist = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
const stats = (xs) => {
  if (!xs.length) return 'n=0';
  const v = [...xs].sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
  return `n=${v.length} min=${v[0].toFixed(3)} p50=${q(0.5).toFixed(3)} p95=${q(0.95).toFixed(3)} max=${v[v.length - 1].toFixed(3)}`;
};
const mb = (n) => `${Math.round(n / 1048576)} MB`;

async function loadRuntime() {
  if (RUNTIME === 'node') {
    const tf = require('@tensorflow/tfjs-node');
    const faceapi = require('@vladmandic/face-api/dist/face-api.node.js');
    const decode = (buf) => tf.node.decodeImage(buf, 3);
    return { tf: faceapi.tf, faceapi, decode };
  }
  const faceapi = require('@vladmandic/face-api/dist/face-api.node-wasm.js');
  const jpeg = require('jpeg-js');
  await faceapi.tf.setBackend('wasm');
  await faceapi.tf.ready();
  const decode = (buf) => {
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: false });
    return faceapi.tf.tensor3d(img.data, [img.height, img.width, 3], 'int32');
  };
  return { tf: faceapi.tf, faceapi, decode };
}

function modelHashes() {
  return fs.readdirSync(MODELS).filter(f => f.endsWith('.bin')).sort()
    .map(f => `${f} sha256=${crypto.createHash('sha256').update(fs.readFileSync(path.join(MODELS, f))).digest('hex').slice(0, 16)}…`);
}

async function main() {
  const t0 = Date.now();
  const { tf, faceapi, decode } = await loadRuntime();
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromDisk(MODELS),
    faceapi.nets.faceLandmark68TinyNet.loadFromDisk(MODELS),
    faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS),
  ]);
  const options = new faceapi.TinyFaceDetectorOptions(DETECTOR);

  console.log('== Runtime');
  console.log(`face-api ${faceapi.version} | tfjs ${tf.version_core} | backend ${tf.getBackend()} | node ${process.version}`);
  modelHashes().forEach(h => console.log(`model ${h}`));
  console.log(`models loaded in ${Date.now() - t0} ms, rss ${mb(process.memoryUsage().rss)}`);

  const describe = async (buf) => {
    const img = decode(buf);
    try {
      const t = Date.now();
      const det = await faceapi.detectAllFaces(img, options).withFaceLandmarks(true).withFaceDescriptors();
      const ms = Date.now() - t;
      if (det.length === 0) return { status: 'none', ms };
      if (det.length > 1) return { status: 'multiple', ms };
      const w = img.shape[1];
      if (det[0].detection.box.width / w < MIN_FACE_WIDTH_RATIO) return { status: 'small', ms, descriptor: Array.from(det[0].descriptor) };
      return { status: 'ok', ms, descriptor: Array.from(det[0].descriptor), size: `${img.shape[1]}x${img.shape[0]}` };
    } finally { img.dispose(); }
  };

  if (SELFTEST) {
    const t = tf.fill([480, 640, 3], 128, 'int32');
    const det = await faceapi.detectAllFaces(t, options).withFaceLandmarks(true).withFaceDescriptors();
    t.dispose();
    console.log(`selftest: blank 640x480 image → ${det.length} faces (expected 0), rss ${mb(process.memoryUsage().rss)}`);
    return;
  }

  const input = JSON.parse(fs.readFileSync(0, 'utf8') || '[]');
  const people = input.map((r, i) => ({ key: i, stored: (r.d || []).filter(x => Array.isArray(x) && x.length === 128), images: (r.s || []).filter(Boolean) }));
  console.log(`\n== Data: ${people.length} enrolments, ${people.reduce((n, p) => n + p.images.length, 0)} sample images, ${people.reduce((n, p) => n + p.stored.length, 0)} stored descriptors`);

  const drift = [], genuine = [], impostorNearest = [], times = [], storedGenuine = [];
  const status = { ok: 0, none: 0, multiple: 0, small: 0, badImage: 0, unpaired: 0 };
  const serverDescs = []; // { person, descriptor }
  let peakRss = process.memoryUsage().rss;

  for (const p of people) {
    for (let i = 0; i < p.stored.length; i++) for (let j = i + 1; j < p.stored.length; j++) storedGenuine.push(dist(p.stored[i], p.stored[j]));
    for (let i = 0; i < p.images.length; i++) {
      const m = /^data:image\/jpeg;base64,(.+)$/.exec(p.images[i]);
      if (!m) { status.badImage++; continue; }
      let r;
      try { r = await describe(Buffer.from(m[1], 'base64')); } catch { status.badImage++; continue; }
      times.push(r.ms);
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
      status[r.status]++;
      if (!r.descriptor) continue;
      if (p.images.length === p.stored.length) drift.push(dist(r.descriptor, p.stored[i])); else status.unpaired++;
      p.stored.forEach((s, j) => { if (j !== i || p.images.length !== p.stored.length) genuine.push(dist(r.descriptor, s)); });
      let nearestOther = Infinity;
      for (const o of people) if (o !== p) for (const s of o.stored) nearestOther = Math.min(nearestOther, dist(r.descriptor, s));
      if (Number.isFinite(nearestOther)) impostorNearest.push(nearestOther);
      serverDescs.push({ person: p, descriptor: r.descriptor, skip: p.images.length === p.stored.length ? i : -1 });
    }
  }

  console.log('\n== Detection on stored sample images (320 px, JPEG q0.7 copies of the enrolment frames)');
  console.log(JSON.stringify(status));
  console.log(`time per image: ${stats(times)} ms`);
  console.log(`peak rss: ${mb(peakRss)}`);

  console.log('\n== Distances (Euclidean, lower = more similar; current policy threshold default 0.5)');
  console.log(`drift    server vs browser, SAME sample     : ${stats(drift)}`);
  console.log(`genuine  server vs same person, other samples: ${stats(genuine)}`);
  console.log(`baseline browser vs browser, same person     : ${stats(storedGenuine)}`);
  console.log(`impostor server vs nearest OTHER person      : ${stats(impostorNearest)}`);

  console.log(`\n== Simulated 1:N identification, leave-one-out (margin ${MARGIN} to the second person)`);
  for (const T of THRESHOLDS) {
    const c = { correct: 0, wrong: 0, unknown: 0, ambiguous: 0 };
    for (const { person, descriptor, skip } of serverDescs) {
      const best = new Map();
      for (const o of people) o.stored.forEach((s, j) => {
        if (o === person && j === skip) return; // don't match a sample against its own stored copy
        const d = dist(descriptor, s); if (!best.has(o) || d < best.get(o)) best.set(o, d);
      });
      const ranked = [...best.entries()].sort((a, b) => a[1] - b[1]);
      if (!ranked.length || ranked[0][1] > T) { c.unknown++; continue; }
      if (ranked[1] && ranked[1][1] - ranked[0][1] < MARGIN) { c.ambiguous++; continue; }
      if (ranked[0][0] === person) c.correct++; else c.wrong++;
    }
    console.log(`T=${T.toFixed(2)} → ${JSON.stringify(c)}`);
  }
  console.log('\n(gallery = all stored browser descriptors except the one taken from the same frame)');
}

main().catch(err => { console.error('face-compat-check failed:', err && err.message ? err.message : err); process.exit(1); });
