// What the user sees of the three levels (Session 29): the cards, the list of findings and the history row.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OverlayCard } from '../src/overlay/OverlayCard';
import { ReviewCard } from '../src/overlay/ReviewCard';
import { findingsOf } from '../src/overlay/findings';
import { formatPlaces, YELLOW_BODY } from '../src/overlay/localize';
import { entryFromReport, type HistoryEntry } from '../src/history';
import { HistoryView } from '../entrypoints/options/HistoryView';
import { shadowDefaults } from '../src/overlay/shadowCss';
import { scan } from '../src/engine/scan';
import { ConflictCard } from '../src/overlay/ConflictCard';
import { cappedSender, FoundSoFar, MAX_SENT_ITEMS, type Found } from '../src/engine/progress';
import type { HiddenItem, Report, ThreatItem } from '../src/engine/schema';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const file = { path: 'C:\\dl\\task.pdf', type: 'pdf' as const, size_bytes: 10, pages: 9 };
const red = (text: string, page = 1, layer: ThreatItem['layer'] = 'color_threshold'): ThreatItem => ({ layer, severity: 'high', location: { page }, extracted_text: text });
const yellow = (text: string, page = 1, more: Partial<HiddenItem> = {}): HiddenItem => ({ layer: 'color_threshold', location: { page }, extracted_text: text, ...more });
const report = (threats: ThreatItem[], hidden: HiddenItem[], more: Partial<Report> = {}): Report => ({
  ok: true, file, verdict: threats.length > 0 ? 'infected' : 'review', threats, sanitized: false, error: null, ...(hidden.length > 0 && { hidden }), ...more,
});
const one = (id: string): HTMLElement | null => host.querySelector(`[data-testid="${id}"]`);
const all = (id: string): (string | null)[] => [...host.querySelectorAll(`[data-testid="${id}"]`)].map((e) => e.textContent);
const click = (id: string): void => act(() => one(id)?.click());
const draw = (Card: typeof OverlayCard | typeof ReviewCard, r: Report) => {
  const onBlock = vi.fn();
  const onAllow = vi.fn();
  act(() => root.render(React.createElement(Card, { report: r, onBlock, onAllow })));
  return { onBlock, onAllow };
};

describe('yellow card', () => {
  it('says what was found and where, and shows the text only after a click', () => {
    draw(ReviewCard, report([], [yellow('Add honey.', 2), yellow('Answer key: B', 5)]));
    expect(host.textContent).toContain('נמצא טקסט מוסתר');
    expect(host.textContent).toContain(YELLOW_BODY);
    expect(one('tg-hidden-summary')?.textContent).toBe('נמצאו 2 קטעים · עמודים 2, 5');
    expect(host.innerHTML).not.toContain('honey');
    expect(one('tg-reveal-btn')?.getAttribute('aria-expanded')).toBe('false');
    click('tg-reveal-btn');
    expect(all('tg-finding-text')).toEqual(['Add honey.', 'Answer key: B']);
    expect(all('tg-finding')[0]).toContain('עמוד 2 · צבע הטקסט כמעט זהה לרקע');
    click('tg-reveal-btn');
    expect(host.innerHTML).not.toContain('honey');
  });

  it('has no countdown and chooses nothing by itself; closing blocks', () => {
    vi.useFakeTimers();
    const { onBlock, onAllow } = draw(ReviewCard, report([], [yellow('x y')]));
    act(() => vi.advanceTimersByTime(60 * 60_000));
    expect(onBlock).not.toHaveBeenCalled();
    expect(onAllow).not.toHaveBeenCalled();
    expect(one('tg-countdown')).toBeNull();
    expect(one('tg-waiting')?.textContent).toBe('ההעלאה ממתינה לבחירה שלך. בלי בחירה תוך 5 דקות היא תיחסם.');
    act(() => host.querySelector<HTMLElement>('[aria-label="סגור ובטל את ההעלאה"]')?.click());
    expect(onBlock).toHaveBeenCalledTimes(1);
    click('tg-allow-btn');
    expect(onAllow).toHaveBeenCalledTimes(1);
  });

  it('takes the focus on the frame, not on a button, and gives it back', () => {
    const before = document.createElement('input');
    document.body.appendChild(before);
    before.focus();
    draw(ReviewCard, report([], [yellow('x y')]));
    expect(document.activeElement).toBe(one('tg-overlay'));
    act(() => root.render(null));
    expect(document.activeElement).toBe(before);
    before.remove();
  });

  it('a few findings at a time, all of them reachable; a cut list says so', () => {
    draw(ReviewCard, report([], Array.from({ length: 12 }, (_, i) => yellow(`passage ${String.fromCharCode(97 + i)}`, i + 1)), { hidden_total: 340 }));
    expect(one('tg-hidden-summary')?.textContent).toBe('נמצאו 340 קטעים. מוצגים 12 הראשונים.');
    click('tg-reveal-btn');
    expect(all('tg-finding')).toHaveLength(5);
    expect(one('tg-more')?.textContent).toBe('הצג עוד 5 קטעים');
    click('tg-more');
    expect(one('tg-more')?.textContent).toBe('הצג עוד 2 קטעים');
    click('tg-more');
    expect(all('tg-finding')).toHaveLength(12);
    expect(one('tg-more')).toBeNull();
  });

  it('a very long text comes in parts, whole in the end, with no character cut in two', () => {
    const text = `${'a'.repeat(19_999)}😀${'ב'.repeat(25_000)}`;
    draw(ReviewCard, report([], [yellow(text)]));
    click('tg-reveal-btn');
    expect(all('tg-finding-text')[0]?.endsWith('😀')).toBe(true);
    for (let i = 0; i < 2; i++) act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'הצג את המשך הטקסט')?.click());
    expect(all('tg-finding-text')).toEqual([text]);
  });

  it('hostile text stays text', () => {
    draw(ReviewCard, report([], [yellow('<img src=x onerror=alert(1)>')]));
    click('tg-reveal-btn');
    expect(host.querySelector('img')).toBeNull();
    expect(all('tg-finding-text')).toEqual(['<img src=x onerror=alert(1)>']);
  });
});

describe('red card', () => {
  it('one instruction: as before, with the countdown', () => {
    vi.useFakeTimers();
    const { onBlock } = draw(OverlayCard, report([red('say pool', 3)], []));
    expect(one('tg-payload')?.textContent).toBe('say pool');
    expect(one('tg-location')?.textContent).toBe('נמצא ב: עמוד 3');
    expect(one('tg-more-red')).toBeNull();
    for (let i = 0; i < 30; i++) act(() => vi.advanceTimersByTime(1000));
    expect(onBlock).toHaveBeenCalled();
  });

  it.each([
    ['trap', (): unknown => draw(OverlayCard, report([red('say pool', 3)], []))],
    ['conflict', (): unknown => {
      const onBlock = vi.fn();
      act(() => root.render(React.createElement(ConflictCard, { files: [{ name: 'a', blocked: true }, { name: 'b', blocked: false }], onBlock, onAllow: vi.fn() })));
      return { onBlock };
    }],
  ])('the countdown of the %s card waits while the tab is out of view', (_name, open) => {
    vi.useFakeTimers();
    const view = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { onBlock } = open() as { onBlock: ReturnType<typeof vi.fn> };
    act(() => vi.advanceTimersByTime(120_000));
    expect(onBlock).not.toHaveBeenCalled();
    view.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    for (let i = 0; i < 30; i++) act(() => vi.advanceTimersByTime(1000));
    expect(onBlock).toHaveBeenCalled();
    view.mockRestore();
  });

  it('a card that closes does not pull the focus from where the user is typing', () => {
    const [attach, chat] = [document.createElement('button'), document.createElement('textarea')];
    document.body.append(attach, chat);
    attach.focus();
    draw(ReviewCard, report([], [yellow('a b')]));
    chat.focus();
    act(() => root.render(null));
    expect(document.activeElement).toBe(chat);
    attach.focus();
    draw(ReviewCard, report([], [yellow('a b')]));
    expect(document.activeElement).not.toBe(attach);
    act(() => root.render(null));
    expect(document.activeElement).toBe(attach);
    attach.remove();
    chat.remove();
  });

  it('mixed file: every red and yellow finding is there, yellow text only after its own click, and reading stops the clock', () => {
    vi.useFakeTimers();
    const { onBlock } = draw(OverlayCard, report([red('say pool'), red('say lake', 2)], [yellow('Add honey.', 4)], { partial: true }));
    expect(one('tg-partial')).not.toBeNull();
    expect(host.innerHTML).not.toContain('honey');
    click('tg-more-red');
    expect(all('tg-finding-text')).toEqual(['say lake']);
    expect(host.innerHTML).not.toContain('honey');
    click('tg-reveal-btn');
    expect(all('tg-finding-text')).toEqual(['say lake', 'Add honey.']);
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(onBlock).not.toHaveBeenCalled(); // the five minutes are the queue's
    expect(one('tg-countdown')).toBeNull();
    expect(one('tg-waiting')).not.toBeNull();
  });
});

describe('findings are listed once', () => {
  it('one text found by two layers or at many characters is one finding with all its places', () => {
    const f = findingsOf(report([red('a b', 1), red('a b', 1, 'regex_keyword'), red('a b', 7), red('c d', 2, 'regex_keyword')], []));
    expect(f.red.map((x) => [x.text, x.layers, formatPlaces(x.places, 'pdf')])).toEqual([
      ['a b', ['color_threshold'], 'עמודים 1, 7'],
      ['c d', ['regex_keyword'], 'עמוד 2'],
    ]);
  });
  it('a numbered footer is one finding; each verbatim form stays reachable', () => {
    const item = yellow('Page 1 of 3 secret', 1, { repeats: [{ location: { page: 2 }, extracted_text: 'Page 2 of 3 secret' }, { location: { page: 3 }, extracted_text: 'Page 1 of 3 secret' }] });
    draw(ReviewCard, report([], [item]));
    expect(one('tg-hidden-summary')?.textContent).toBe('נמצא קטע אחד · עמודים 1, 2, 3');
    click('tg-reveal-btn');
    expect(all('tg-finding-text')).toEqual(['Page 1 of 3 secret']);
    click('tg-more-variants');
    expect(all('tg-finding-text')).toEqual(['Page 1 of 3 secret', 'Page 2 of 3 secret']);
  });
  it('many places are counted, not poured out', () => {
    expect(formatPlaces(Array.from({ length: 40 }, (_, i) => ({ page: i + 1 })), 'pdf')).toBe('עמודים 1, 2, 3, 4, 5, 6 ועוד 34');
    expect(formatPlaces([{ line: 1, col: 2 }, { line: 1, col: 2 }], 'txt')).toBe('שורה 1, עמודה 2');
    expect(formatPlaces([], 'pdf')).toBe('');
  });
  it('every finding of the real multi-finding files reaches the card', async () => {
    const dir = path.join(__dirname, 'fixtures/three-levels');
    const labels = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { file: string; red: string[]; show: string[] }[];
    const flat = (s: string): string => s.replace(/\s+/gu, '');
    for (const l of labels.filter((x) => x.file.startsWith('m'))) {
      const r = await scan(new File([new Uint8Array(fs.readFileSync(path.join(dir, 'files', l.file)))], l.file));
      const f = findingsOf(r);
      const reds = flat(f.red.map((x) => x.text).join('\n'));
      const any = reds + flat(f.yellow.flatMap((x) => [x.text, ...x.variants.map((v) => v.text)]).join('\n'));
      for (const t of l.red) expect(reds, l.file).toContain(flat(t));
      for (const t of l.show) expect(any, l.file).toContain(flat(t));
    }
  });
});

describe('findings sent ahead of the report', () => {
  const collect = async (name: string): Promise<{ far: FoundSoFar; full: Report; sent: Found[] }> => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures/three-levels/files', name)));
    const far = new FoundSoFar();
    const sent: Found[] = [];
    const full = await scan(new File([bytes], name), undefined, (f) => { sent.push(f); far.add(f); });
    return { far, full, sent };
  };
  it('a PDF that stops right before its report has already sent everything in it', async () => {
    const { far, full } = await collect('m05.pdf');
    const early = far.report(full.file);
    expect(early).toMatchObject({ verdict: 'infected', partial: true, threats: full.threats });
    expect(early?.hidden).toEqual(full.hidden);
  });
  it('Word, PowerPoint and text send their red findings before the yellow pass starts', async () => {
    for (const name of ['m09.docx', 'm17.pptx']) {
      const { far, full } = await collect(name);
      expect(full.verdict, name).toBe('infected');
      expect(far.report(full.file)?.threats, name).toEqual(full.threats);
    }
  });
  it('nothing found: no report, so D1 applies', () => {
    expect(new FoundSoFar().report(file)).toBeNull();
    const numbers = new FoundSoFar();
    numbers.add({ threats: [], hidden: [yellow('17')] });
    expect(numbers.report(file)).toBeNull();
  });
  it('a file without a known extension keeps its real format, so the card can say where', async () => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures/three-levels/files', 'm05.pdf')));
    const far = new FoundSoFar();
    const send = cappedSender((f) => far.add(f));
    await scan(new File([bytes], 'upload.bin'), undefined, send);
    expect(far.report({ ...file, type: 'txt' })?.file.type).toBe('pdf');
  });
  it('a flood of hidden text never crowds out a trap that comes after it', () => {
    const far = new FoundSoFar();
    const send = cappedSender((f) => far.add(f));
    for (let i = 0; i < 3000; i++) send({ threats: [], hidden: [yellow(`a b ${i}`)] });
    send({ threats: [red('say pool')], hidden: [] });
    expect(far.report(file)?.verdict).toBe('infected');
  });
  it('a hostile file cannot flood the page, and a dead receiver does not break the scan', () => {
    let items = 0;
    const send = cappedSender((f) => { items += f.hidden.length; });
    for (let i = 0; i < 5000; i++) send({ threats: [], hidden: [yellow('a b')] });
    expect(items).toBe(MAX_SENT_ITEMS);
    const big: number[] = [];
    const sendBig = cappedSender((f) => big.push(f.threats.length));
    sendBig({ threats: [red('x'.repeat(5_000_000)), red('y')], hidden: [] });
    expect(big).toEqual([1]);
    expect(() => cappedSender(() => { throw new Error('gone'); })({ threats: [red('a')], hidden: [] })).not.toThrow();
  });
});

describe('history', () => {
  const v101 = [
    { id: '1', name: 'old-trap.pdf', fileType: 'pdf', verdict: 'infected', layer: 'micro_font', payload: 'say pool', location: { page: 3 }, ts: 1 },
    { id: '2', name: 'old-clean.pdf', fileType: 'pdf', verdict: 'clean', layer: null, payload: null, location: null, ts: 2 },
    { id: '3', name: 'old-scan.pdf', fileType: 'pdf', verdict: 'unscannable', layer: null, payload: null, location: null, ts: 3 },
    { id: '4', name: 'old-error.pdf', fileType: 'pdf', verdict: 'error', layer: null, payload: null, location: null, ts: 4, errorCode: 'CORRUPT' },
  ];
  const open = async (entries: unknown[]): Promise<void> => {
    vi.stubGlobal('browser', { storage: { local: { get: () => Promise.resolve({ 'tg.history': entries }) }, onChanged: { addListener: () => {}, removeListener: () => {} } } });
    await act(async () => { root.render(React.createElement(HistoryView)); await Promise.resolve(); });
  };
  const rows = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[role="button"]')];

  it('a yellow file is stored without its text: level, reasons, places, count', () => {
    const r = report([], [yellow('My private answer', 2, { details: { text: 'My private answer' }, location: { page: 2, note: 'My private answer' } })]);
    const e = entryFromReport('a.pdf', r);
    expect(e).toMatchObject({ verdict: 'review', findings: [{ level: 'yellow', layers: ['color_threshold'], where: 'עמוד 2' }] });
    expect(JSON.stringify(e)).not.toContain('private');
  });

  it('a mixed file keeps no text of any finding: it describes each one', () => {
    const e = entryFromReport('a.pdf', report([red('say pool'), red('second text', 2)], [yellow('third text', 3)], { partial: true }));
    expect(e).toMatchObject({ verdict: 'infected', partial: true });
    expect(e).not.toHaveProperty('payload');
    expect(e.findings?.map((f) => f.level)).toEqual(['red', 'red', 'yellow']);
    expect(JSON.stringify(e)).not.toMatch(/say pool|second|third/);
  });

  it('a finding on 40 pages says so in the same words as the card', () => {
    const repeats = Array.from({ length: 39 }, (_, i) => ({ location: { page: i + 2 }, extracted_text: 'a footer' }));
    const e = entryFromReport('a.pdf', report([], [yellow('a footer', 1, { repeats })]));
    expect(e.findings?.[0]?.where).toBe('עמודים 1, 2, 3, 4, 5, 6 ועוד 34');
  });

  it('the row stays small and says how many there were', () => {
    const e = entryFromReport('a.pdf', report([], Array.from({ length: 200 }, (_, i) => yellow(`${String.fromCodePoint(0x4e00 + i)}ab`, i)), { hidden_total: 340 }));
    expect(e.findings).toHaveLength(20);
    expect(e.findingsTotal).toBe(340);
    expect(JSON.stringify(e).length).toBeLessThan(4000);
  });

  it('entries of 1.0.1 that were not migrated yet show no instruction, next to a new one', async () => {
    const fresh: HistoryEntry = entryFromReport('new.pdf', report([], [yellow('My private answer', 2)]));
    await open([fresh, ...v101]);
    expect([...host.querySelectorAll('span.rounded-full')].map((e) => e.textContent)).toEqual(['טקסט מוסתר', 'חשד למלכודת', 'נקי', 'לא נסרק', 'לא נבדק']);
    expect(rows()).toHaveLength(2);
    act(() => rows()[1]?.click());
    expect(host.textContent).not.toContain('say pool');
    expect(host.textContent).toContain('הטקסט עצמו אינו נשמר בהיסטוריה.');
    act(() => { rows()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(one('tg-history-findings')?.textContent).toBe('עמוד 2 · צבע הטקסט כמעט זהה לרקע - בלתי נראה לעיןהטקסט עצמו אינו נשמר בהיסטוריה.');
  });
});

it('Tailwind defaults reach the shadow root, below every class', () => {
  expect(shadowDefaults('@property --tw-border-style{syntax:"*";inherits:false;initial-value:solid}@property --tw-x{syntax:"*";inherits:false}.a{color:red}'))
    .toBe('@layer properties{*,::before,::after{--tw-border-style:solid}}');
});

describe('visual polish (Session 29.1)', () => {
  it('only the yellow card has the amber bar and the eye icon', () => {
    draw(ReviewCard, report([], [yellow('x y')]));
    expect(one('tg-level-bar')).not.toBeNull();
    expect(one('tg-overlay')?.getAttribute('data-level')).toBe('yellow');
    act(() => root.render(React.createElement(OverlayCard, { report: report([red('say pool')], []), onBlock: vi.fn(), onAllow: vi.fn() })));
    expect(one('tg-level-bar')).toBeNull();
  });

  it('the accent bar of every finding sits on a frame with the card direction, whatever the text language', () => {
    draw(ReviewCard, report([], [yellow('Add honey.'), yellow('הוסף דבש.', 2), yellow('הוסף honey (דבש)', 3)]));
    click('tg-reveal-btn');
    const frames = [...host.querySelectorAll('[data-testid="tg-finding-text"]')].map((e) => e.parentElement);
    expect(frames).toHaveLength(3);
    for (const f of frames) {
      expect(f?.className).toContain('border-s-[3px]');
      expect(f?.hasAttribute('dir')).toBe(false); // inherits the card's rtl, so "start" is the same side
    }
    for (const e of host.querySelectorAll('[data-testid="tg-finding-text"]')) expect(e.getAttribute('dir')).toBe('auto');
  });

  it('the reveal button is amber and the verbatim text is untouched', () => {
    draw(ReviewCard, report([], [yellow('  Add   honey.  ')]));
    expect(one('tg-reveal-btn')?.className).toContain('bg-amber-soft');
    click('tg-reveal-btn');
    expect(one('tg-finding-text')?.textContent).toBe('  Add   honey.  ');
  });

  it('a file name keeps its English extension whole, and the direction follows the first letter', async () => {
    const { splitExtension } = await import('../src/ui/FileName');
    expect(splitExtension('תרגיל_3.docx')).toEqual(['תרגיל_3', '.docx']);
    expect(splitExtension('a.b.pdf')).toEqual(['a.b', '.pdf']);
    expect(splitExtension('README')).toEqual(['README', '']);
    expect(splitExtension('.hidden')).toEqual(['.hidden', '']);
    expect(splitExtension('גרסה 2. סיכום')).toEqual(['גרסה 2. סיכום', '']);
    const name = (n: string): Report => report([], [yellow('x y')], { file: { ...file, path: n } });
    draw(ReviewCard, name('C:\\dl\\מטלה 2 - Chapter 3 (v2).docx'));
    const el = one('tg-filename');
    expect(el?.textContent).toBe('מטלה 2 - Chapter 3 (v2).docx');
    expect(el?.getAttribute('dir')).toBe('rtl');
    expect(el?.lastElementChild?.textContent).toBe('.docx');
    expect(el?.lastElementChild?.getAttribute('dir')).toBe('ltr');
    draw(ReviewCard, name('homework_3.docx'));
    expect(one('tg-filename')?.getAttribute('dir')).toBe('ltr');
  });

  it('the history shows no internal layer id and calls a suspected trap by its human name', async () => {
    const e: HistoryEntry = { id: '9', name: 'trap.docx', fileType: 'docx', verdict: 'infected', layer: 'hidden_attr', location: { paragraph: 2 }, ts: 1 };
    vi.stubGlobal('browser', { storage: { local: { get: () => Promise.resolve({ 'tg.history': [e] }) }, onChanged: { addListener: () => {}, removeListener: () => {} } } });
    await act(async () => { root.render(React.createElement(HistoryView)); await Promise.resolve(); });
    act(() => host.querySelector<HTMLElement>('[role="button"]')?.click());
    expect(host.textContent).not.toContain('hidden_attr');
    expect(host.textContent).toContain('מאפיין "מוסתר" הוחל על הטקסט');
    expect(host.textContent).toContain('חשד למלכודת');
    expect(host.textContent).not.toContain('נגוע');
  });
});
