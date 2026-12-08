/**
 * Company logos for payslip PDFs.
 *
 * In HTML the browser loads the logo from its URL. A PDF is drawn on the server, so the
 * image has to be fetched here first. The URL is set by an org admin, so the fetch is
 * treated as untrusted:
 *
 *  - http(s) only, through utils/ssrfGuard, so it cannot reach localhost, private
 *    ranges or cloud metadata. Redirects are followed by hand (at most 3), and each
 *    hop is re-checked.
 *  - 5-second timeout and a 2 MB cap, so a slow or huge file can't hold up payroll.
 *  - The bytes must be PNG or JPEG, the only formats PDFKit draws. SVG, WebP and
 *    anything else are skipped and the PDF prints without the logo.
 *  - `data:image/png|jpeg;base64,…` URLs work too, with no network call.
 *
 * Any failure means "no logo", never a failed payslip. Results are cached
 * briefly, so a bulk run fetches each logo once.
 */
import { assertPublicHttpUrl } from './ssrfGuard';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 5000;
const OK_TTL = 10 * 60_000;
const FAIL_TTL = 2 * 60_000;
const MAX_ENTRIES = 100;

const cache = new Map<string, { buf: Buffer | null; at: number }>();

const isPng = (b: Buffer) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const drawable = (b: Buffer | null) => (b && (isPng(b) || isJpeg(b)) ? b : null);

async function readCapped(res: Response): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_BYTES) return null;
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function fetchLogo(rawUrl: string): Promise<Buffer | null> {
  const data = rawUrl.match(/^data:image\/(?:png|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (data) {
    if (data[1].length > MAX_BYTES * 1.4) return null;
    return drawable(Buffer.from(data[1], 'base64'));
  }
  let url = rawUrl;
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublicHttpUrl(url);
    const res = await fetch(url, { redirect: 'manual', signal: deadline, headers: { Accept: 'image/png,image/jpeg;q=0.9,*/*;q=0.1' } });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return null;
      url = new URL(next, url).toString();
      continue;
    }
    if (!res.ok) return null;
    return drawable(await readCapped(res));
  }
  return null;
}

/** The logo as PNG/JPEG bytes, or null when it can't (or mustn't) be drawn. */
export async function loadLogo(url: string | null | undefined): Promise<Buffer | null> {
  if (!url) return null;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < (hit.buf ? OK_TTL : FAIL_TTL)) return hit.buf;
  let buf: Buffer | null = null;
  // One overall deadline, which also covers the DNS lookup done by the SSRF guard.
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), TIMEOUT_MS + 500); });
  try { buf = await Promise.race([fetchLogo(url), deadline]); } catch { buf = null; } finally { clearTimeout(timer); }
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(url, { buf, at: Date.now() });
  return buf;
}

/** Fills in `company.logoImage` on each document (each distinct URL fetched once). */
export async function attachLogos(docs: { company: { logoUrl: string | null; logoImage?: Buffer | null } }[]): Promise<void> {
  const urls = [...new Set(docs.map(d => d.company.logoUrl).filter((u): u is string => !!u))];
  const got = new Map(await Promise.all(urls.map(async u => [u, await loadLogo(u)] as const)));
  for (const d of docs) d.company.logoImage = d.company.logoUrl ? got.get(d.company.logoUrl) ?? null : null;
}

/**
 * Draws the logo inside the given box, keeping its proportions. Returns the
 * width actually used (0 when nothing was drawn), so the caller can move text
 * aside.
 */
export function drawLogo(pdf: PDFKit.PDFDocument, buf: Buffer | null | undefined, x: number, y: number, w: number, h: number, align: 'left' | 'center' | 'right' = 'left'): number {
  if (!buf) return 0;
  try {
    const img = (pdf as any).openImage(buf);
    const scale = Math.min(w / img.width, h / img.height, 1.5);
    const dw = img.width * scale, dh = img.height * scale;
    const dx = align === 'right' ? x + w - dw : align === 'center' ? x + (w - dw) / 2 : x;
    pdf.image(img, dx, y + (h - dh) / 2, { width: dw, height: dh });
    return dw;
  } catch {
    return 0;
  }
}
