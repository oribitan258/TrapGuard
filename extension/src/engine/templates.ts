// Shared by the rule modules: the one blank class and the pattern-template expander.
// Mirrors legacy/engine/trapguard_engine/layers/_templates.py.
//
// Templates: `~` is a run of blanks, `¤` one word and the blanks after it, `‹ ›` ASCII word edges, `« »` Hebrew word
// edges, `{NAME}` an earlier template, `{BLANK}` the blank characters (inside a class).

/** Blank characters: white space plus invisible format characters (\s differs between the engines). */
export const K_BLANK =
  String.raw`\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff` +
  String.raw`\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufe00-\ufe0f\uffa0`;

const SYMBOLS: Record<string, string> = {
  '~': `[${K_BLANK}]{1,8}`,
  '¤': `(?:[^${K_BLANK}]{1,40}[${K_BLANK}]{1,8})`,
  '‹': String.raw`(?<![A-Za-z0-9_])`,
  '›': String.raw`(?![A-Za-z0-9_])`,
  '«': String.raw`(?<![א-ת])`,
  '»': String.raw`(?![א-ת])`,
};

export function expandTemplates(templates: readonly (readonly [string, string])[]): Record<string, string> {
  const out: Record<string, string> = { BLANK: K_BLANK };
  for (const [name, template] of templates) {
    out[name] = template
      .replace(/\{([A-Z_]+)\}/g, (_, n: string) => out[n] as string)
      .replace(/[~¤‹›«»]/g, (c) => SYMBOLS[c] as string);
  }
  delete out['BLANK'];
  return out;
}

// Typographic ligatures (U+FB00-U+FB06): Word and LaTeX PDFs store "finish" with one fi glyph.
const LIGATURES = ['ff', 'fi', 'fl', 'ffi', 'ffl', 'st', 'st'];
export const unligature = (s: string): string =>
  s.replace(/[\ufb00-\ufb06]/g, (c) => LIGATURES[c.charCodeAt(0) - 0xfb00] as string);
