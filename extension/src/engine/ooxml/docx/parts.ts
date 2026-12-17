// Which parts of a DOCX package to read (step 5 review). Mirrors layers/_docx_parts.py.
//
// Word finds the header, footer, notes, theme, styles and settings parts through
// the relationships of the main document (`word/_rels/document.xml.rels`), and
// OPC part names are case-insensitive. So do we: a renamed header is still read,
// and an unreferenced junk part is not. Without a readable relationships part we
// fall back to Word's usual file names (case-insensitive).
import { attr, parseXml } from '../xml';

export type PartKind = 'header' | 'footer' | 'footnotes' | 'endnotes' | 'theme' | 'styles' | 'settings';

const KINDS: readonly PartKind[] = ['header', 'footer', 'footnotes', 'endnotes', 'theme', 'styles', 'settings'];

const FALLBACK: Record<PartKind, RegExp> = {
  header: /^word\/header[0-9]{0,6}\.xml$/i,
  footer: /^word\/footer[0-9]{0,6}\.xml$/i,
  footnotes: /^word\/footnotes\.xml$/i,
  endnotes: /^word\/endnotes\.xml$/i,
  theme: /^word\/theme\/theme[0-9]{0,6}\.xml$/i,
  styles: /^word\/styles\.xml$/i,
  settings: /^word\/settings\.xml$/i,
};

/** Resolve a relationship target against `word/`, as a package path without a leading slash. */
function resolveTarget(target: string): string | null {
  const raw = target.startsWith('/') ? target.slice(1) : `word/${target}`;
  const out: string[] = [];
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.length > 0 ? out.join('/') : null;
}

const byName = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** Package entry names of each kind, sorted case-insensitively, without repeats. */
export function docxParts(relsXml: string | null, names: readonly string[]): Record<PartKind, string[]> {
  const out: Record<PartKind, string[]> = {
    header: [],
    footer: [],
    footnotes: [],
    endnotes: [],
    theme: [],
    styles: [],
    settings: [],
  };
  const lower = new Map<string, string>();
  for (const n of [...names].sort()) if (!lower.has(n.toLowerCase())) lower.set(n.toLowerCase(), n);

  let rels: { type: string; target: string }[] | null = null;
  if (relsXml !== null) {
    try {
      const root = parseXml(relsXml).find((n) => n.name === 'Relationships');
      if (root !== undefined) {
        rels = root.children
          .filter((c) => c.name === 'Relationship' && attr(c, 'TargetMode') !== 'External')
          .map((c) => ({ type: attr(c, 'Type') ?? '', target: attr(c, 'Target') ?? '' }));
      }
    } catch {
      rels = null;
    }
  }
  if (rels === null) {
    for (const kind of KINDS) out[kind] = names.filter((n) => FALLBACK[kind].test(n)).sort(byName);
    return out;
  }
  for (const kind of KINDS) {
    const found = new Set<string>();
    for (const r of rels) {
      if (!r.type.endsWith(`/${kind}`)) continue;
      const path = resolveTarget(r.target);
      const name = path !== null ? lower.get(path.toLowerCase()) : undefined;
      if (name !== undefined) found.add(name);
    }
    out[kind] = [...found].sort(byName);
  }
  return out;
}

export const ROOT_TAG: Record<'header' | 'footer' | 'footnotes' | 'endnotes', string> = {
  header: 'w:hdr',
  footer: 'w:ftr',
  footnotes: 'w:footnotes',
  endnotes: 'w:endnotes',
};
