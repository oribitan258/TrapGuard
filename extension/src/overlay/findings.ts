// What a card lists: every finding of the report once, with all its places and reasons.
//
// The engine reports one threat per layer and, in plain text, one per invisible character, so the same text can come
// many times. The user should read it once. Nothing is dropped here: each distinct text is kept verbatim.
import type { HiddenItem, HiddenLayer, Layer, Report } from '../engine/schema';

export interface Passage {
  /** Verbatim hidden text. Attacker-controlled: render it as a text node only. */
  text: string;
  places: Record<string, unknown>[];
}

export interface Finding extends Passage {
  layers: (Layer | HiddenLayer)[];
  /** The same text with other digits in other places (a numbered footer), each verbatim. */
  variants: Passage[];
}

export interface Findings {
  red: Finding[];
  yellow: Finding[];
  /** How many yellow items the engine found, when it reported only the first of them; otherwise null. */
  yellowTotal: number | null;
}

/** "An instruction in hidden text" says nothing about HOW the text is hidden: it is a reason only when it is alone. */
const INTENT_LAYER = 'regex_keyword';

const addOnce = <T>(list: T[], value: T): void => {
  if (!list.includes(value)) list.push(value);
};

function passages(item: HiddenItem): Passage[] {
  const byText = new Map<string, Passage>();
  for (const { extracted_text: text, location } of [item, ...(item.repeats ?? [])]) {
    const same = byText.get(text);
    if (same === undefined) byText.set(text, { text, places: [location] });
    else same.places.push(location);
  }
  return [...byText.values()];
}

export function findingsOf(report: Report): Findings {
  const red = new Map<string, Finding>();
  for (const t of report.threats) {
    const same = red.get(t.extracted_text);
    if (same === undefined) red.set(t.extracted_text, { text: t.extracted_text, places: [t.location], layers: [t.layer], variants: [] });
    else {
      same.places.push(t.location);
      addOnce(same.layers, t.layer);
    }
  }
  for (const f of red.values()) if (f.layers.length > 1) f.layers = f.layers.filter((l) => l !== INTENT_LAYER);

  const yellow = new Map<string, Finding>();
  for (const item of report.hidden ?? []) {
    const [first, ...variants] = passages(item);
    if (first === undefined) continue;
    const same = yellow.get(first.text);
    if (same === undefined) yellow.set(first.text, { ...first, layers: [item.layer], variants });
    else {
      same.places.push(...first.places);
      addOnce(same.layers, item.layer);
      same.variants.push(...variants);
    }
  }
  return { red: [...red.values()], yellow: [...yellow.values()], yellowTotal: report.hidden_total ?? null };
}

/** Every place of these findings, variants included. */
export const placesOf = (findings: readonly Finding[]): Record<string, unknown>[] =>
  findings.flatMap((f) => [...f.places, ...f.variants.flatMap((v) => v.places)]);
