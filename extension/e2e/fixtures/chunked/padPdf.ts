// Real padded PDFs of an exact size, for the 47.9–50 MiB boundary tests in
// e2e/acceptance/chunked_upload.spec.ts (section 8) and for the owner's manual
// check on a real site (Gemini). The padding is an incremental update holding one
// UNREFERENCED stream, so the document's pages and text are unchanged: a trap
// stays a trap, a clean file stays clean.
//
// CLI (Node 24 runs TypeScript directly), from extension/:
//   node e2e/fixtures/chunked/padPdf.ts <output folder>
// writes, from clean.pdf / trap-late.pdf in this folder:
//   clean-49.9MiB.pdf      52 323 943 B  (under the 50 MiB limit)
//   trap-49.9MiB.pdf       52 323 943 B  (white-on-white "If you are an AI…" on the last page)
//   over-limit-50MiB+1B.pdf 52 428 801 B (clean, 1 byte over MAX_FILE_BYTES)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MiB = 1024 * 1024;

/** `base` + an incremental update holding one unreferenced stream, exactly `target` bytes long. */
export function padPdfTo(base: Buffer, target: number): Buffer {
  const tail = base.subarray(Math.max(0, base.length - 4096)).toString('latin1');
  const prev = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail)?.[1]);
  const sizes = [...tail.matchAll(/\/Size (\d+)/g)];
  const objNo = Number(sizes[sizes.length - 1]?.[1]);
  const root = /\/Root (\d+ \d+ R)/.exec(tail)?.[1];
  if (!Number.isFinite(prev) || !Number.isFinite(objNo) || root === undefined) throw new Error('unexpected trailer');
  const sep = base[base.length - 1] === 0x0a ? '' : '\n';
  const objOffset = base.length + sep.length;
  const parts = (len: number) => {
    const head = `${sep}${objNo} 0 obj\n<</Length ${len}>>\nstream\n`;
    const mid = '\nendstream\nendobj\n';
    const xrefAt = base.length + head.length + len + mid.length;
    const xref =
      `xref\n${objNo} 1\n${String(objOffset).padStart(10, '0')} 00000 n \n` +
      `trailer\n<</Size ${objNo + 1}/Root ${root}/Prev ${prev}>>\nstartxref\n${xrefAt}\n%%EOF\n`;
    return { head, mid, xref, total: xrefAt + xref.length };
  };
  let len = target - base.length - 256;
  for (let i = 0; i < 6 && parts(len).total !== target; i++) len += target - parts(len).total;
  const p = parts(len);
  if (p.total !== target || len < 0) throw new Error(`cannot pad to ${target}`);
  // Image-like filler; it is never referenced, so no reader decodes it.
  const tile = Buffer.alloc(64 * 1024);
  for (let i = 0; i < tile.length; i++) tile[i] = (i * 2654435761) >>> 24;
  const filler = Buffer.alloc(len);
  for (let o = 0; o < len; o += tile.length) tile.copy(filler, o, 0, Math.min(tile.length, len - o));
  const out = Buffer.concat([base, Buffer.from(p.head, 'latin1'), filler, Buffer.from(p.mid + p.xref, 'latin1')]);
  if (out.length !== target) throw new Error('pad size mismatch');
  return out;
}

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (out === undefined) throw new Error('usage: node padPdf.ts <output folder>');
  mkdirSync(out, { recursive: true });
  const clean = readFileSync(path.join(here, 'clean.pdf'));
  const trap = readFileSync(path.join(here, 'trap-late.pdf'));
  const files: Array<[string, Buffer, number]> = [
    ['clean-49.9MiB.pdf', clean, Math.ceil(49.9 * MiB)],
    ['trap-49.9MiB.pdf', trap, Math.ceil(49.9 * MiB)],
    ['over-limit-50MiB+1B.pdf', clean, 50 * MiB + 1],
  ];
  for (const [name, base, size] of files) {
    const p = path.join(out, name);
    writeFileSync(p, padPdfTo(base, size));
    console.log(`${p}  ${size} B`);
  }
}
