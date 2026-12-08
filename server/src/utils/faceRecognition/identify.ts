/**
 * 1:N identification for attendance terminals — pure functions, no I/O.
 *
 * The web flow compares a live face with ONE person (the logged-in user).
 * A terminal must work out WHO it is among everyone enrolled in the org,
 * which is riskier, so on top of the usual distance threshold:
 *   - margin: the best person must beat the next-best *other* person by
 *     MARGIN, otherwise the answer is "ambiguous — try again", never a guess;
 *   - multi-frame (liveness, approved design): the terminal sends 2–3 frames
 *     ~300 ms apart; at least MIN_AGREEING_FRAMES must identify the SAME
 *     person and no frame may identify someone else;
 *   - static check: frames that are practically identical (a photo on a
 *     stand) are rejected. This stops static photos only — not videos or
 *     masks. Supervised terminal placement is the other half of the design.
 * Thresholds come from the Stage 1 measurements on production enrolments.
 */
import type { FrameResult } from './runtime';

export const DESCRIPTOR_LENGTH = 128;
/** Upper bound for terminal matches; the org's own face_match_threshold applies if stricter. */
export const TERMINAL_MAX_THRESHOLD = Number(process.env.FACE_TERMINAL_THRESHOLD) || 0.45;
export const MARGIN = Number(process.env.FACE_TERMINAL_MARGIN) || 0.08;
export const MIN_AGREEING_FRAMES = 2;
/** Frames this alike (descriptor distance) AND this still (box movement, fraction of frame) count as a static image. */
const STATIC_MAX_DESCRIPTOR_DELTA = 0.012;
const STATIC_MAX_BOX_DELTA = 0.004;

export interface GalleryPerson {
  userId: string;
  name: string;
  employeeCode: string | null;
  descriptors: number[][];
}

export type IdentifyOutcome =
  | { result: 'MATCH'; person: GalleryPerson; distance: number; second: number | null; agreeingFrames: number }
  | { result: 'UNKNOWN_FACE'; distance: number | null; second: number | null }
  | { result: 'AMBIGUOUS_MATCH'; distance: number | null; second: number | null }
  | { result: 'STATIC_IMAGE' }
  | { result: 'NO_FACE' | 'MULTIPLE_FACES' | 'FACE_TOO_SMALL' | 'BAD_IMAGE' | 'TOO_DARK' | 'TOO_BRIGHT' | 'NOT_ENOUGH_FRAMES' };

export function euclidean(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < DESCRIPTOR_LENGTH; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

export function effectiveThreshold(orgThreshold: number | null | undefined): number {
  const org = typeof orgThreshold === 'number' && orgThreshold > 0 ? orgThreshold : TERMINAL_MAX_THRESHOLD;
  return Math.min(org, TERMINAL_MAX_THRESHOLD);
}

/** Ranks gallery people by their closest enrolled sample to one live descriptor. */
export function rankPeople(live: number[], gallery: GalleryPerson[]): { person: GalleryPerson; distance: number }[] {
  const ranked: { person: GalleryPerson; distance: number }[] = [];
  for (const p of gallery) {
    let best = Infinity;
    for (const s of p.descriptors) if (Array.isArray(s) && s.length === DESCRIPTOR_LENGTH) best = Math.min(best, euclidean(live, s));
    if (Number.isFinite(best)) ranked.push({ person: p, distance: best });
  }
  return ranked.sort((a, b) => a.distance - b.distance);
}

type FrameVerdict =
  | { kind: 'match'; person: GalleryPerson; distance: number; second: number | null }
  | { kind: 'ambiguous'; distance: number; second: number | null }
  | { kind: 'unknown'; distance: number | null; second: number | null };

export function judgeFrame(live: number[], gallery: GalleryPerson[], threshold: number, margin = MARGIN): FrameVerdict {
  const ranked = rankPeople(live, gallery);
  if (!ranked.length) return { kind: 'unknown', distance: null, second: null };
  const [best, next] = ranked;
  const second = next ? next.distance : null;
  if (best.distance > threshold) return { kind: 'unknown', distance: best.distance, second };
  if (second !== null && second - best.distance < margin) return { kind: 'ambiguous', distance: best.distance, second };
  return { kind: 'match', person: best.person, distance: best.distance, second };
}

const FRAME_STATUS_RESULT: Record<string, IdentifyOutcome['result']> = {
  none: 'NO_FACE', multiple: 'MULTIPLE_FACES', small: 'FACE_TOO_SMALL', bad_image: 'BAD_IMAGE',
  too_dark: 'TOO_DARK', too_bright: 'TOO_BRIGHT',
};

/** True when every usable frame is practically the same picture. */
export function looksStatic(frames: FrameResult[]): boolean {
  const ok = frames.filter(f => f.status === 'ok' && f.descriptor && f.box);
  if (ok.length < 2) return false;
  for (let i = 0; i < ok.length; i++) for (let j = i + 1; j < ok.length; j++) {
    const a = ok[i], b = ok[j];
    const dDesc = euclidean(a.descriptor!, b.descriptor!);
    const dBox = Math.max(Math.abs(a.box!.x - b.box!.x), Math.abs(a.box!.y - b.box!.y), Math.abs(a.box!.width - b.box!.width));
    if (dDesc > STATIC_MAX_DESCRIPTOR_DELTA || dBox > STATIC_MAX_BOX_DELTA) return false;
  }
  return true;
}

/**
 * Combines per-frame results into one decision.
 * Any frame with several faces → MULTIPLE_FACES (someone is standing behind).
 * Fewer than MIN_AGREEING_FRAMES usable frames → the most telling frame problem.
 */
export function identify(frames: FrameResult[], gallery: GalleryPerson[], threshold: number, minFrames = MIN_AGREEING_FRAMES): IdentifyOutcome {
  if (frames.some(f => f.status === 'multiple')) return { result: 'MULTIPLE_FACES' };
  const usable = frames.filter(f => f.status === 'ok' && f.descriptor);
  if (usable.length < minFrames) {
    if (frames.length < minFrames) return { result: 'NOT_ENOUGH_FRAMES' };
    const firstProblem = frames.find(f => f.status !== 'ok');
    return { result: (firstProblem && FRAME_STATUS_RESULT[firstProblem.status]) || 'NO_FACE' } as IdentifyOutcome;
  }
  if (looksStatic(usable)) return { result: 'STATIC_IMAGE' };

  const verdicts = usable.map(f => judgeFrame(f.descriptor!, gallery, threshold));
  const matches = verdicts.filter((v): v is Extract<FrameVerdict, { kind: 'match' }> => v.kind === 'match');
  const people = new Set(matches.map(m => m.person.userId));
  const bestDistance = Math.min(...verdicts.map(v => v.distance ?? Infinity));
  const bestSecond = verdicts.map(v => v.second).filter((s): s is number => s !== null);
  const d = Number.isFinite(bestDistance) ? bestDistance : null;
  const s = bestSecond.length ? Math.min(...bestSecond) : null;

  if (people.size > 1) return { result: 'AMBIGUOUS_MATCH', distance: d, second: s };
  if (matches.length >= minFrames) {
    const m = matches.reduce((a, b) => (b.distance < a.distance ? b : a));
    return { result: 'MATCH', person: m.person, distance: m.distance, second: m.second, agreeingFrames: matches.length };
  }
  if (verdicts.some(v => v.kind === 'ambiguous') || matches.length > 0) return { result: 'AMBIGUOUS_MATCH', distance: d, second: s };
  return { result: 'UNKNOWN_FACE', distance: d, second: s };
}
