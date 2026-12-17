// Shading that comes from styles (step 5 review). Mirrors layers/_docx_styles.py.
//
// Only what decides the background behind a run is read: the shading of a
// paragraph style, and the shading a table style gives a cell (whole table, row
// and column bands, first/last row and column), each through its `w:basedOn`
// chain. Text colour from styles is NOT read (known limit, recorded).
import { attr, firstChild, type XmlNode } from '../xml';
import { shdColor, type Shd, type Theme } from './color';
import { ordinaryText } from './gradient';

const MAX_BASED_ON = 16;

interface StyleDef {
  basedOn: string | null;
  pShd: XmlNode | undefined;
  tblShd: XmlNode | undefined;
  tcShd: XmlNode | undefined;
  cond: Map<string, XmlNode>;
}

export interface Styles {
  /** Text that names no size or spacing has ordinary ones (gradient.ts). */
  ordinary: boolean;
  /** Shading of a paragraph style: a colour, NO_PAINT ("No Color"), or null when the style sets none. */
  paragraph(styleId: string | undefined): Shd;
  /** Table-level shading of a table style (as `paragraph`). */
  table(styleId: string | undefined): Shd;
  /** Shading a table style gives one cell (as `paragraph`). */
  cell(styleId: string | undefined, pos: CellPos): Shd;
}

export interface CellPos {
  row: number; // 0-based
  rows: number;
  col: number; // 0-based
  cols: number;
  look: TableLook;
}

export interface TableLook {
  firstRow: boolean;
  lastRow: boolean;
  firstCol: boolean;
  lastCol: boolean;
  hBand: boolean;
  vBand: boolean;
}

const shdOf = (props: XmlNode | undefined): XmlNode | undefined =>
  props !== undefined ? firstChild(props, 'w:shd') : undefined;

function readStyles(root: XmlNode | undefined): Map<string, StyleDef> {
  const out = new Map<string, StyleDef>();
  if (root === undefined) return out;
  for (const s of root.children) {
    if (s.name !== 'w:style') continue;
    const id = attr(s, 'w:styleId');
    if (id === undefined || out.has(id)) continue;
    const based = firstChild(s, 'w:basedOn');
    const cond = new Map<string, XmlNode>();
    for (const c of s.children) {
      if (c.name !== 'w:tblStylePr') continue;
      const type = attr(c, 'w:type');
      const shd = shdOf(firstChild(c, 'w:tcPr'));
      if (type !== undefined && shd !== undefined && !cond.has(type)) cond.set(type, shd);
    }
    out.set(id, {
      basedOn: based !== undefined ? (attr(based, 'w:val') ?? null) : null,
      pShd: shdOf(firstChild(s, 'w:pPr')),
      tblShd: shdOf(firstChild(s, 'w:tblPr')),
      tcShd: shdOf(firstChild(s, 'w:tcPr')),
      cond,
    });
  }
  return out;
}

/** Order of conditional formats, lowest first (Word: bands < columns < rows < corners). */
function condTypes(pos: CellPos): string[] {
  const { row, rows, col, cols, look } = pos;
  const types: string[] = [];
  const firstRow = look.firstRow && row === 0;
  const lastRow = look.lastRow && row === rows - 1 && rows > 1;
  const firstCol = look.firstCol && col === 0;
  const lastCol = look.lastCol && col === cols - 1 && cols > 1;
  if (look.hBand && !firstRow && !lastRow) {
    const r = row - (look.firstRow ? 1 : 0);
    types.push(r % 2 === 0 ? 'band1Horz' : 'band2Horz');
  }
  if (look.vBand && !firstCol && !lastCol) {
    const c = col - (look.firstCol ? 1 : 0);
    types.push(c % 2 === 0 ? 'band1Vert' : 'band2Vert');
  }
  if (firstCol) types.push('firstCol');
  if (lastCol) types.push('lastCol');
  if (firstRow) types.push('firstRow');
  if (lastRow) types.push('lastRow');
  if (firstRow && firstCol) types.push('nwCell');
  if (firstRow && lastCol) types.push('neCell');
  if (lastRow && firstCol) types.push('swCell');
  if (lastRow && lastCol) types.push('seCell');
  return types;
}

export function parseStyles(root: XmlNode | undefined, theme: Theme): Styles {
  const defs = readStyles(root);
  /** The first value `pick` finds walking up the basedOn chain. */
  const walk = <T>(id: string | undefined, pick: (d: StyleDef) => T | undefined): T | undefined => {
    let cur = id;
    const seen = new Set<string>();
    for (let i = 0; i < MAX_BASED_ON && cur !== undefined && !seen.has(cur); i++) {
      seen.add(cur);
      const d = defs.get(cur);
      if (d === undefined) return undefined;
      const v = pick(d);
      if (v !== undefined) return v;
      cur = d.basedOn ?? undefined;
    }
    return undefined;
  };
  return {
    ordinary: ordinaryText(root),
    paragraph: (id) => shdColor(walk(id, (d) => d.pShd), theme),
    table: (id) => shdColor(walk(id, (d) => d.tblShd), theme),
    cell: (id, pos) => {
      // A conditional format with "No Color" clears the shading under it.
      let bg: Shd = shdColor(walk(id, (d) => d.tcShd), theme);
      for (const type of condTypes(pos)) {
        const c = shdColor(walk(id, (d) => d.cond.get(type)), theme);
        if (c !== null) bg = c;
      }
      return bg;
    },
  };
}

const LOOK_DEFAULT = 0x04a0; // Word's default for a new table: first row, first column, no vertical bands

/** `w:tblLook`: the attribute form, else the hex bit mask, else Word's default. */
export function tableLook(tblPr: XmlNode | undefined): TableLook {
  const look = tblPr !== undefined ? firstChild(tblPr, 'w:tblLook') : undefined;
  const hex = look !== undefined ? attr(look, 'w:val') : undefined;
  const mask = hex !== undefined && /^[0-9a-fA-F]{1,4}$/.test(hex) ? parseInt(hex, 16) : LOOK_DEFAULT;
  const flag = (name: string, bit: number): boolean => {
    const v = look !== undefined ? attr(look, `w:${name}`) : undefined;
    if (v !== undefined) return v === '1' || v === 'true' || v === 'on';
    return (mask & bit) !== 0;
  };
  return {
    firstRow: flag('firstRow', 0x0020),
    lastRow: flag('lastRow', 0x0040),
    firstCol: flag('firstColumn', 0x0080),
    lastCol: flag('lastColumn', 0x0100),
    hBand: !flag('noHBand', 0x0200),
    vBand: !flag('noVBand', 0x0400),
  };
}

/** No styles part: nothing comes from styles. */
export const NO_STYLES: Styles = { ordinary: true, paragraph: () => null, table: () => null, cell: () => null };
