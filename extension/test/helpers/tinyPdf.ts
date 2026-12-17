// A one-page PDF (600 × 800 pt, Helvetica as /F1) from raw page content, for tests that need exact operators.
export function tinyPdf(content: string, form?: { matrix: string; content: string }): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const xobj = form ? ' /XObject << /Fm1 6 0 R >>' : '';
  objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >>${xobj} >> >>`);
  objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  if (form) {
    objs.push(
      `<< /Type /XObject /Subtype /Form /BBox [0 0 600 800] /Matrix [${form.matrix}] /Resources << /Font << /F1 5 0 R >> >> /Length ${form.content.length} >>\nstream\n${form.content}\nendstream`,
    );
  }
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
