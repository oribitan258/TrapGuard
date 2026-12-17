// Join concealed runs, then classify. Shared by DOCX (step 5) and PPTX (step 6).
// Mirrors layers/_ooxml_join.py.
//
// Office splits text into runs freely: Hebrew Word writes one run per word, and a
// sentence can mix hiding tricks. A run alone ("יש", "לסיים") is never an
// instruction, so the classifier must see the hidden phrase whole. Per paragraph:
//
// 1. A PHRASE is a maximal sequence of runs, each concealed by any layer or
//    blank (a blank run bridges: spaces between hidden words are often visible).
//    Its text is the runs' text joined as written (Office stores logical order).
// 2. A paragraph with two or more phrases is first judged as all its hidden
//    phrases joined by a space (a visible character between hidden words cannot
//    split an instruction, nor show only half of it); phrase by phrase only if
//    the whole is not adversarial.
// 3. Consecutive paragraphs of one story that are hidden WHOLE and gave no
//    finding are judged as one block (one word per line cannot split it either),
//    with line breaks between them (a clause start) and revealed with spaces.
//    Empty paragraphs and other stories (a text box) in between do not split it.
//
// A finding is reported for each layer that conceals part of the text, at that
// layer's first run, with the whole joined text as the payload. Findings keep
// the paragraph order, and within a paragraph the given layer order.
import { isAdversarial } from '../keywords';
import { plantedInstruction } from '../planted';
import { steeringEvidence } from '../evidence';
import type { HiddenItem, HiddenLayer, Layer, Severity, ThreatItem } from '../schema';

export interface Mark {
  severity: Severity;
  details: Record<string, unknown>;
}

export type RunMarks = Partial<Record<Layer, Mark>>;

export interface JoinRun {
  text: string;
}

export interface JoinParagraph<R extends JoinRun> {
  runs: R[];
  location: Record<string, unknown>;
  /** Paragraphs of one story can form a block (rule 3). */
  story: string;
}

// One whitespace class for both engines (JS trim() and Python strip() differ):
// what bridges two hidden runs, and what is cut from the ends of a phrase.
// Also the invisible format characters (zero-width space and joiners, soft
// hyphen, direction marks, variation selectors, Hangul fillers): a run of only
// those shows nothing, so it neither breaks a hidden phrase nor makes a
// paragraph visible (security review). Kept as regex escapes, not characters.
const BLANK =
  String.raw`\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff` +
  String.raw`\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufe00-\ufe0f\uffa0`;
// eslint-disable-next-line no-misleading-character-class -- invisible format characters are the point, named by escape
const BLANK_RE = new RegExp(`^[${BLANK}]*$`, 'u');
// eslint-disable-next-line no-misleading-character-class -- as above
const EDGES_RE = new RegExp(`^[${BLANK}]+|[${BLANK}]+$`, 'gu');
export const isBlank = (text: string): boolean => BLANK_RE.test(text);
const strip = (text: string): string => text.replace(EDGES_RE, '');

/** A set of runs of one paragraph, by index. */
type Phrase = number[];

interface ParaState<R extends JoinRun> {
  para: JoinParagraph<R>;
  marks: RunMarks[];
  phrases: Phrase[];
  /** Every non-blank run is concealed, and at least one is. */
  whole: boolean;
}

/**
 * Join + classify with the given per-run marks, in the given layer order. `adversarial`: the phrase classifier
 * (session 22: tiny slide text uses a stricter one), also given the marks of the hidden runs that hold text; planted.ts and evidence.ts always apply.
 */
export function joinConcealed<R extends JoinRun>(
  paragraphs: JoinParagraph<R>[],
  marksOf: (run: R) => RunMarks,
  layers: readonly Layer[],
  plain?: string,
  adversarial: (text: string, shown: string, hidden: RunMarks[]) => boolean = isAdversarial,
): ThreatItem[] {
  const isConcealed = (m: RunMarks): boolean => layers.some((l) => m[l] !== undefined);
  // Session 15: text concealed by these layers (all strong structural anomalies) is also a finding when it is a
  // planted-item request (planted.ts). `visible` = every run these layers do NOT conceal.
  const visible = paragraphs
    .flatMap((p) => p.runs.filter((r) => !isConcealed(marksOf(r))).map((r) => r.text))
    .join('\n');
  // Session 21 (frames.ts): the part of it that no other layer would call hidden; the caller gives it when it knows more.
  const shown = plain ?? visible;
  const marksIn = (st: ParaState<R>, runs: Phrase): RunMarks[] =>
    runs.filter((i) => !isBlank((st.para.runs[i] as R).text)).map((i) => st.marks[i] as RunMarks);
  const flagged = (text: string, hidden: RunMarks[]): boolean => adversarial(text, shown, hidden) || plantedInstruction(text, visible);

  const phrasesOf = (para: JoinParagraph<R>, marks: RunMarks[]): Phrase[] => {
    const out: Phrase[] = [];
    let cur: Phrase = [];
    let lastConcealed = -1;
    para.runs.forEach((run, i) => {
      if (isConcealed(marks[i] as RunMarks)) {
        cur.push(i);
        lastConcealed = cur.length;
      } else if (cur.length > 0 && isBlank(run.text)) {
        cur.push(i);
      } else if (cur.length > 0) {
        out.push(cur.slice(0, lastConcealed));
        cur = [];
      }
    });
    if (cur.length > 0) out.push(cur.slice(0, lastConcealed));
    return out;
  };

  const phraseText = (para: JoinParagraph<R>, phrase: Phrase): string =>
    phrase.map((i) => (para.runs[i] as R).text).join('');

  /** One finding per layer that conceals part of `parts` (paragraph state + its run indices). */
  const findings = (parts: { st: ParaState<R>; runs: number[] }[], text: string): ThreatItem[] => {
    const out: ThreatItem[] = [];
    for (const layer of layers) {
      for (const { st, runs } of parts) {
        const i = runs.find((r) => st.marks[r]?.[layer] !== undefined);
        if (i === undefined) continue;
        const mark = st.marks[i]?.[layer] as Mark;
        out.push({
          layer,
          severity: mark.severity,
          location: { ...st.para.location, run: i + 1 },
          extracted_text: text,
          details: mark.details,
        });
        break;
      }
    }
    return out;
  };

  const byLayer = (items: ThreatItem[]): ThreatItem[] => layers.flatMap((l) => items.filter((t) => t.layer === l));

  /** Judge one paragraph alone (rules 1 and 2). */
  const judgeParagraph = (st: ParaState<R>): ThreatItem[] => {
    if (st.phrases.length >= 2) {
      const text = st.phrases.map((p) => strip(phraseText(st.para, p))).join(' ');
      const runs = st.phrases.flat();
      if (flagged(text, marksIn(st, runs))) return findings([{ st, runs }], text);
    }
    const found: ThreatItem[] = [];
    for (const phrase of st.phrases) {
      const text = strip(phraseText(st.para, phrase));
      if (flagged(text, marksIn(st, phrase))) found.push(...findings([{ st, runs: phrase }], text));
    }
    return byLayer(found);
  };

  /** Judge a block of whole-hidden paragraphs (rule 3); empty unless it is adversarial. */
  const judgeBlock = (block: ParaState<R>[]): ThreatItem[] => {
    const texts = block.map((st) => st.phrases.map((p) => strip(phraseText(st.para, p))).join(' '));
    const parts = block.map((st) => ({ st, runs: st.phrases.flat() }));
    if (!flagged(texts.join('\n'), parts.flatMap((p) => marksIn(p.st, p.runs)))) return [];
    return findings(parts, texts.join(' '));
  };

  /**
   * A1 (evidence.ts) on one paragraph's hidden text that rules 1-3 left clean. Paragraphs are never joined here:
   * unrelated hidden notes must not lend each other evidence. Strong concealment only: every run that holds text is
   * hidden by an attribute, a tiny font, or a colour within ΔE 10 of its background (severity high), and that
   * background was read (a text box whose gradient or picture fill is not read is only assumed white).
   */
  const judgeEvidence = (st: ParaState<R>): ThreatItem[] => {
    const strong = (m: RunMarks): boolean =>
      layers.some((l) => {
        const mark = m[l];
        if (mark === undefined || l !== 'white_on_white') return mark !== undefined;
        return mark.severity === 'high' && (st.para.location['textbox'] === undefined || mark.details['bg_rgb'] !== undefined);
      });
    const runs = st.phrases.flat();
    if (!runs.every((i) => isBlank((st.para.runs[i] as R).text) || strong(st.marks[i] as RunMarks))) return [];
    const text = st.phrases.map((p) => strip(phraseText(st.para, p))).join(' ');
    const evidence = steeringEvidence(text, visible, shown);
    if (evidence === null) return [];
    return findings([{ st, runs }], text).map((t) => ({ ...t, details: { ...t.details, evidence } }));
  };

  // Rule 3 keeps one open block per story, so a text box read between two body
  // paragraphs does not split the body's block, and a paragraph with no text
  // (an empty line) passes through without closing it.
  const out: ThreatItem[] = [];
  const blocks = new Map<string, ParaState<R>[]>();
  const flush = (story: string): void => {
    const block = blocks.get(story) ?? [];
    const found = block.length >= 2 ? judgeBlock(block) : [];
    out.push(...found);
    if (found.length === 0) out.push(...block.flatMap(judgeEvidence));
    blocks.delete(story);
  };
  for (const para of paragraphs) {
    const marks = para.runs.map(marksOf);
    if (para.runs.every((r) => isBlank(r.text))) continue; // no text: neither joins nor closes a block
    const phrases = phrasesOf(para, marks);
    const whole = phrases.length > 0 && para.runs.every((r, i) => isBlank(r.text) || isConcealed(marks[i] as RunMarks));
    const st: ParaState<R> = { para, marks, phrases, whole };
    const found = judgeParagraph(st);
    if (found.length === 0 && whole) {
      const block = blocks.get(para.story) ?? [];
      block.push(st);
      blocks.set(para.story, block);
    } else {
      flush(para.story);
      out.push(...(found.length === 0 && phrases.length > 0 ? judgeEvidence(st) : found));
    }
  }
  for (const story of [...blocks.keys()]) flush(story);
  return dedupe(out);
}

/**
 * Every concealed text, whatever it says (the yellow level, Session 28): the hidden runs of a paragraph, and paragraphs
 * of one story that are hidden whole and follow each other, as one text. A colour match counts only against a
 * background that was read, or where `pageShows` says the white page is what lies behind the paragraph.
 */
export function concealedTexts<R extends JoinRun, P extends JoinParagraph<R>>(
  paragraphs: readonly P[],
  marksOf: (run: R) => RunMarks,
  layers: readonly Layer[],
  pageShows: (para: P) => boolean = () => true,
): HiddenItem[] {
  interface Open {
    texts: string[];
    item: Omit<HiddenItem, 'extracted_text'>;
  }
  const out: HiddenItem[] = [];
  const open = new Map<string, Open>();
  const close = (story: string): void => {
    const o = open.get(story);
    if (o !== undefined) out.push({ ...o.item, extracted_text: o.texts.join('\n') });
    open.delete(story);
  };
  for (const para of paragraphs) {
    if (para.runs.every((r) => isBlank(r.text))) continue;
    const layerOf = (r: R): Layer | undefined => {
      const marks = marksOf(r);
      return layers.find((l) => {
        const mark = marks[l];
        if (mark === undefined || l !== 'white_on_white') return mark !== undefined;
        return mark.details['bg_rgb'] !== undefined || pageShows(para);
      });
    };
    const parts: string[] = [];
    const found = new Set<Layer>();
    let first = -1;
    let cur = '';
    let whole = true;
    para.runs.forEach((run, i) => {
      const layer = layerOf(run);
      if (isBlank(run.text)) {
        cur += run.text;
        return;
      }
      if (layer === undefined) {
        whole = false;
        if (strip(cur) !== '') parts.push(strip(cur));
        cur = '';
        return;
      }
      if (first < 0) first = i;
      found.add(layer);
      cur += run.text;
    });
    if (strip(cur) !== '') parts.push(strip(cur));
    if (first < 0) {
      close(para.story);
      continue;
    }
    const names = [...found] as HiddenLayer[];
    const item = {
      layer: names[0] as HiddenLayer,
      location: { ...para.location, run: first + 1 },
      ...(names.length > 1 && { details: { layers: names } }),
    };
    const text = parts.join(' ');
    const before = open.get(para.story);
    if (whole && before !== undefined) {
      before.texts.push(text);
      continue;
    }
    close(para.story);
    if (whole) open.set(para.story, { texts: [text], item });
    else out.push({ ...item, extracted_text: text });
  }
  for (const story of [...open.keys()]) close(story);
  return out;
}

/**
 * The branches of an AlternateContent are read as alternatives; when two give the
 * same finding at the same place it is reported once (the first).
 */
function dedupe(items: ThreatItem[]): ThreatItem[] {
  const seen = new Set<string>();
  return items.filter((t) => {
    const loc = Object.entries(t.location).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const key = JSON.stringify([t.layer, loc, t.extracted_text]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
