import CATALOG from './codes/t1-2024-catalog.json' with { type: 'json' };
import { holdsSin } from '../sin-gate/holds-sin.ts';
import type { CheckedFact } from './check-facts.ts';
import type { DocumentWord, PageWords } from './document-words.ts';

type Word = Pick<DocumentWord, 'text' | 'line' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>;
import { formFieldName } from './form-fields.ts';

// The T1 2024 field catalog (scripts/build-t1-catalog.mjs): every input CRA's blank T1 defines, with
// its printed label and box. A scanned page is registered against the blank's printed words, the
// catalog's boxes are mapped onto it, and each field's value is the words inside its box. So a label
// is always the form's own label, a value is never part of one, and each input appears once.

type Rect = { x: number; y: number; width: number; height: number };
type Kind = 'text' | 'comb' | 'checkbox' | 'radio' | 'dropdown';
type CatalogField = { id: string; label: string; kind: Kind; box: [number, number, number, number] };
type CatalogPage = { form: string; page: number; anchors: [string, number | null, number][]; printed: [string, number, number][]; fields: CatalogField[] };

const PAGES = (CATALOG as unknown as { pages: CatalogPage[] }).pages;

export type DetectedCheckbox = { boxX: number; boxY: number; boxWidth: number; boxHeight: number; state: 'checked' | 'unchecked' | 'unreadable' };

// A matched printed word: where the blank prints it and where the scan shows it (x is null when the
// blank's x is not trusted). `fit` is the whole-page line; a field also gets the local drift near it.
type Match = { blankX: number | null; blankY: number; scannedX: number; scannedY: number };
type Fit = { scaleX: number; offsetX: number; scaleY: number; offsetY: number; inliers: number; matches: number; anchors: Match[] };

const normalise = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]/g, '');
// scans are printed to fit a page and drift by a row near the bottom: the line only has to be near,
// then each field is corrected from the printed words around it
const TOLERANCE = 0.03;

// a straight line through (blank, scanned) pairs that most pairs agree with, refined on those pairs
const fitAxis = (pairs: readonly [number, number][], bounds: readonly [number, number] = [0.6, 1.4]): { scale: number; offset: number } | undefined => {
  let best: { scale: number; offset: number; count: number } | undefined;
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const span = pairs[j][0] - pairs[i][0];
      if (Math.abs(span) < 0.1) continue;
      const scale = (pairs[j][1] - pairs[i][1]) / span;
      if (scale < bounds[0] || scale > bounds[1]) continue;
      const offset = pairs[i][1] - scale * pairs[i][0];
      const count = pairs.filter(([blank, scanned]) => Math.abs(scale * blank + offset - scanned) <= TOLERANCE).length;
      if (best === undefined || count > best.count) best = { scale, offset, count };
    }
  }
  if (best === undefined) return undefined;
  const inliers = pairs.filter(([blank, scanned]) => Math.abs(best!.scale * blank + best!.offset - scanned) <= TOLERANCE * 1.5);
  const n = inliers.length;
  const meanX = inliers.reduce((sum, [blank]) => sum + blank, 0) / n;
  const meanY = inliers.reduce((sum, [, scanned]) => sum + scanned, 0) / n;
  const spread = inliers.reduce((sum, [blank]) => sum + (blank - meanX) ** 2, 0);
  if (spread === 0) return best;
  const scale = inliers.reduce((sum, [blank, scanned]) => sum + (blank - meanX) * (scanned - meanY), 0) / spread;
  return { scale, offset: meanY - scale * meanX };
};

const printedWords = (page: PageWords): Word[] => (page.words as readonly Word[]).filter((word) => !word.line.startsWith('docling:secondary:'));

// which blank page this scan is, and how the blank's coordinates map onto it; undefined when none fits
export const registerT1Page = (page: PageWords): { catalog: CatalogPage; fit: Fit } | undefined => {
  const words = printedWords(page);
  const byKey = new Map<string, Word[]>();
  for (const word of words) {
    const key = normalise(word.text);
    if (key.length >= 5) byKey.set(key, [...(byKey.get(key) ?? []), word]);
  }
  let best: { catalog: CatalogPage; fit: Fit } | undefined;
  for (const catalog of PAGES) {
    const anchors: Match[] = catalog.anchors.flatMap(([key, x, y]) => {
      const found = byKey.get(key);
      if (found?.length !== 1) return [];
      return [{ blankX: x, blankY: y, scannedX: found[0].boxX + found[0].boxWidth / 2, scannedY: found[0].boxY + found[0].boxHeight / 2 }];
    });
    if (anchors.length < 10) continue;
    const fitY = fitAxis(anchors.map((match) => [match.blankY, match.scannedY]));
    if (fitY === undefined) continue;
    const xPairs = anchors.flatMap((match): [number, number][] => (match.blankX === null ? [] : [[match.blankX, match.scannedX]]));
    // x barely scales on a scan: a line when the printed words agree on one, else a plain shift
    // a scan is printed to the page's width, so x barely scales: a wild line fits the stray words, not the form
    const fitX = xPairs.length >= 6 ? fitAxis(xPairs, [0.93, 1.07]) : undefined;
    const shift = xPairs.length ? [...xPairs.map(([blank, scanned]) => scanned - blank)].sort((a, b) => a - b)[Math.floor(xPairs.length / 2)] : 0;
    const lineX = fitX ?? { scale: 1, offset: shift };
    const inliers = anchors.filter((match) => Math.abs(fitY.scale * match.blankY + fitY.offset - match.scannedY) <= TOLERANCE).length;
    if (inliers < 10 || inliers < anchors.length * 0.4) continue;
    const fit: Fit = { scaleX: lineX.scale, offsetX: lineX.offset, scaleY: fitY.scale, offsetY: fitY.offset, inliers, matches: anchors.length, anchors };
    if (best === undefined || fit.inliers > best.fit.inliers) best = { catalog, fit };
  }
  return best;
};

const median = (values: number[]): number => (values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : 0);

// the field's box on the scan: the page line, then the drift of the printed words nearest it
export const mapRect = (box: CatalogField['box'], fit: Fit): Rect => {
  const lineX = (x: number) => fit.scaleX * x + fit.offsetX;
  const lineY = (y: number) => fit.scaleY * y + fit.offsetY;
  const nearY = fit.anchors.filter((match) => Math.abs(match.blankY - box[1]) <= 0.06 && Math.abs(lineY(match.blankY) - match.scannedY) <= TOLERANCE);
  const nearX = fit.anchors.filter((match) => match.blankX !== null && Math.abs(match.blankY - box[1]) <= 0.08 && Math.abs(lineX(match.blankX!) - match.scannedX) <= TOLERANCE);
  const driftY = median(nearY.map((match) => match.scannedY - lineY(match.blankY)));
  const driftX = median(nearX.map((match) => match.scannedX - lineX(match.blankX!)));
  return { x: lineX(box[0]) + driftX, y: lineY(box[1]) + driftY, width: fit.scaleX * box[2], height: fit.scaleY * box[3] };
};

const center = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

export const overlaps = (fact: Pick<CheckedFact, 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>, rect: Rect, share = 0.3): boolean => {
  const width = Math.min(fact.boxX + fact.boxWidth, rect.x + rect.width) - Math.max(fact.boxX, rect.x);
  const height = Math.min(fact.boxY + fact.boxHeight, rect.y + rect.height) - Math.max(fact.boxY, rect.y);
  return width > 0 && height > 0 && (width * height) / Math.max(1e-9, Math.min(fact.boxWidth * fact.boxHeight, rect.width * rect.height)) >= share;
};

const compactDigits = (text: string) => text.replace(/\P{Nd}/gu, '');

const readCombValue = (field: CatalogField, text: string): { value: string; type: string; ok: boolean } => {
  const compact = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/postalcode/.test(field.id)) {
    const ok = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\d[ABCEGHJ-NPRSTV-Z]\d$/.test(compact);
    return { value: ok ? `${compact.slice(0, 3)} ${compact.slice(3)}` : compact, type: 'text', ok };
  }
  const digits = compactDigits(text);
  if (/datebirth|datedeath|fromdate|todate/.test(field.id)) {
    const iso = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
    const real = digits.length === 8 && new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso && Number(digits.slice(0, 4)) >= 1800;
    return { value: real ? iso : digits, type: 'date', ok: real };
  }
  if (/datemmdd/.test(field.id)) {
    const real = digits.length === 4 && Number(digits.slice(0, 2)) >= 1 && Number(digits.slice(0, 2)) <= 12 && Number(digits.slice(2)) >= 1 && Number(digits.slice(2)) <= 31;
    return { value: real ? `${digits.slice(0, 2)}-${digits.slice(2)}` : digits, type: 'date', ok: real };
  }
  return { value: compact, type: 'text', ok: compact.length > 0 };
};

// a tax-line amount is read by the tax-line reader, and a SIN is never read here
// (every "Line n" amount, coded or not, is a tax amount)
const skipped = (field: CatalogField): boolean => /sin_comb/.test(field.id) || /social insurance/i.test(field.label)
  || (field.kind !== 'checkbox' && field.kind !== 'radio' && (/\d{5}/.test(field.id) || /(^|\.)line_?\d/.test(field.id) || /^Line \d/i.test(field.label)));

const isIdentification = (field: CatalogField): boolean => field.id.startsWith('5010-r.identification.');

const shortLabel = (field: CatalogField): string => (isIdentification(field) ? field.label.replace(/^Identification: /, '') : field.label);

export type CatalogReading = { facts: CheckedFact[]; rects: Rect[]; fit: Fit; catalogPage: number; form: string };

const token = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// A scanned word is the form's own text when the blank prints the same word on the same row. What is
// left on the page is what a person entered. The scan drifts by a row near the bottom, so "same row" is loose.
const isFormText = (word: Word, catalog: CatalogPage, fit: Fit): boolean => {
  const own = token(word.text);
  if (!own) return true;
  // one character (a comb box's letter or digit) repeats all over a form, so it says nothing
  if (own.length === 1) return false;
  const blankY = (word.boxY + word.boxHeight / 2 - fit.offsetY) / fit.scaleY;
  return catalog.printed.some(([printed, y]) => printed === own && Math.abs(y - blankY) <= 0.045);
};

export const t1CatalogFields = (page: PageWords, checkboxes: readonly DetectedCheckbox[] = []): CatalogReading | undefined => {
  const registered = registerT1Page(page);
  if (registered === undefined) return undefined;
  const { catalog, fit } = registered;
  const all = printedWords(page);
  const entered = all.filter((word) => !isFormText(word, catalog, fit));
  const formText = all.filter((word) => isFormText(word, catalog, fit));
  const fields = catalog.fields.filter((field) => !skipped(field) && field.label);
  const placed = fields.map((field) => ({ field, rect: mapRect(field.box, fit) }));
  const cy = (word: Word) => word.boxY + word.boxHeight / 2;
  const cx = (word: Word) => word.boxX + word.boxWidth / 2;
  // What a person entered for a field sits under its printed label and above the next printed line.
  // The scan's spacing differs a little from CRA's fillable form, so the label is found by its words
  // on the scan, not by the box's position alone.
  const readBelowLabel = (field: CatalogField, rect: Rect): Word[] | undefined => {
    const blankTop = field.box[1];
    // the printed words in this field's column, on the nearest row above it
    const column = catalog.printed.filter(([, y, x]) => y <= blankTop + 0.003 && y >= blankTop - 0.04 && x >= field.box[0] - 0.04 && x <= field.box[0] + Math.min(field.box[2], 0.25) + 0.04);
    if (!column.length) return undefined;
    const labelY = Math.max(...column.map(([, y]) => y));
    const onRow = column.filter(([, y]) => Math.abs(y - labelY) <= 0.006).map(([printed]) => printed);
    // short words (if, you, of) are in every label, so they only count when a row has nothing longer
    const long = onRow.filter((printed) => printed.length >= 4);
    const tokens = new Set(long.length ? long : onRow);
    const labelBin = Math.round(labelY / 0.004);
    const expected = fit.scaleY * (labelBin * 0.004) + fit.offsetY + (rect.y - (fit.scaleY * blankTop + fit.offsetY));
    const inColumn = (word: Word) => cx(word) >= rect.x - 0.03 && cx(word) <= rect.x + rect.width + 0.03;
    const labels = formText.filter((word) => inColumn(word) && Math.abs(cy(word) - expected) <= 0.045 && tokens.has(token(word.text)));
    if (!labels.length) return undefined;
    const labelWord = [...labels].sort((a, b) => Math.abs(cy(a) - expected) - Math.abs(cy(b) - expected))[0];
    const labelBottom = cy(labelWord) + labelWord.boxHeight / 2;
    // the next printed line in this column ends the field, wherever the label's own row says its words stop
    const next = Math.min(1, ...formText.filter((word) => inColumn(word) && cy(word) > labelBottom + 0.006).map(cy));
    const pad = field.kind === 'comb' ? 0.035 : 0.012;
    const below = entered.filter((word) => cx(word) >= rect.x - pad && cx(word) <= rect.x + rect.width + pad && cy(word) > labelBottom - 0.002 && cy(word) < next - 0.001 && cy(word) <= labelBottom + 0.05);
    if (!below.length) return [];
    const firstRow = Math.min(...below.map(cy));
    return below.filter((word) => cy(word) - firstRow <= 0.008);
  };
  // fields whose label was not found on the scan fall back to the box's own position
  const assigned = new Map<CatalogField, Word[]>();
  const unlocated: { field: CatalogField; rect: Rect }[] = [];
  for (const { field, rect } of placed) {
    if (field.kind === 'checkbox' || field.kind === 'radio') continue;
    const read = readBelowLabel(field, rect);
    if (read === undefined) unlocated.push({ field, rect });
    else assigned.set(field, read);
  }
  for (const word of entered) {
    const used = [...assigned.values()].some((words) => words.includes(word));
    if (used) continue;
    let best: { field: CatalogField; distance: number } | undefined;
    for (const { field, rect } of unlocated) {
      if (cx(word) < rect.x - 0.01 || cx(word) > rect.x + rect.width + 0.01) continue;
      const distance = Math.abs(cy(word) - (rect.y + rect.height / 2));
      if (distance > 0.024) continue;
      if (best === undefined || distance < best.distance) best = { field, distance };
    }
    if (best !== undefined) assigned.set(best.field, [...(assigned.get(best.field) ?? []), word]);
  }
  // a word is one field's: when two windows both reach it, the field centred nearest it keeps it
  const rectOf = new Map(placed.map(({ field, rect }) => [field, rect]));
  for (const [field, words] of assigned) {
    assigned.set(field, words.filter((word) => {
      const mine = rectOf.get(field)!;
      const myGap = Math.abs(cx(word) - (mine.x + mine.width / 2));
      return ![...assigned].some(([other, otherWords]) => {
        if (other === field || !otherWords.includes(word)) return false;
        const theirs = rectOf.get(other)!;
        return Math.abs(cx(word) - (theirs.x + theirs.width / 2)) < myGap;
      });
    }));
  }
  const facts: CheckedFact[] = [];
  const rects: Rect[] = [];
  const taken = new Set<DetectedCheckbox>();
  // A choice is found by its printed word ("Divorced", "Yes"): the one on the row the box's place
  // gives, then the mark box just left of that word. A box with no such word (a lone "tick this box")
  // is the mark box nearest where the form puts it.
  // a scan often glues a choice's number and box to its word ("1□Yes", "2No"), so a word counts by its
  // letters with leading digits dropped
  const optionWord = (word: Word) => token(word.text).replace(/^\d+/, '');
  const checkboxFor = (field: CatalogField, rect: Rect): DetectedCheckbox | undefined => {
    // the choice's word follows the question: "...citizenship? Yes. If yes, go to B" -> "Yes"; "...2024. Divorced" -> "Divorced"
    const afterQuestion = field.label.includes('? ') ? field.label.slice(field.label.lastIndexOf('? ') + 2) : (field.label.split(/\.\s+/).pop() ?? '');
    const choice = (afterQuestion.split(/\.\s+|\.$/)[0] ?? '').replace(/^\d+/, '');
    const option = choice.length <= 14 ? token(choice) : '';
    const free = checkboxes.filter((box) => !taken.has(box));
    const here = center(rect);
    const words = option.length >= 2 ? all.filter((word) => optionWord(word) === option && Math.abs(cy(word) - here.y) <= 0.035 && cx(word) >= rect.x - 0.03 && cx(word) <= rect.x + 0.25) : [];
    const word = [...words].sort((a, b) => Math.abs(cy(a) - here.y) + 0.5 * Math.abs(cx(a) - here.x) - (Math.abs(cy(b) - here.y) + 0.5 * Math.abs(cx(b) - here.x)))[0];
    if (word !== undefined) {
      // the mark box on the word's row, at its left edge: just before the word, or inside a glued one
      return free
        .filter((box) => Math.abs(box.boxY + box.boxHeight / 2 - cy(word)) <= 0.015 && box.boxX + box.boxWidth / 2 >= word.boxX - 0.04 && box.boxX + box.boxWidth / 2 <= word.boxX + word.boxWidth * 0.7)
        .sort((a, b) => Math.abs(a.boxX + a.boxWidth / 2 - word.boxX) - Math.abs(b.boxX + b.boxWidth / 2 - word.boxX))[0];
    }
    return free
      .map((box) => ({ box, distance: Math.hypot(box.boxX + box.boxWidth / 2 - here.x, box.boxY + box.boxHeight / 2 - here.y) }))
      .filter((entry) => entry.distance <= 0.03)
      .sort((a, b) => a.distance - b.distance)[0]?.box;
  };
  for (const { field, rect } of placed) {
    const label = shortLabel(field);
    const fieldName = formFieldName(label, page.pageNumber, isIdentification(field) ? label : `catalog_${field.id}`, 't1');
    const base = { fieldName, fieldLabel: label, sourceMethod: 't1-catalog', pageNumber: page.pageNumber, confidence: null, holdReason: null } as const;
    if (field.kind === 'checkbox' || field.kind === 'radio') {
      const box = checkboxFor(field, rect);
      if (box === undefined) continue;
      taken.add(box);
      // the box as the page shows it, so another reader's fact for the same box is seen as a repeat
      rects.push({ x: box.boxX, y: box.boxY, width: box.boxWidth, height: box.boxHeight });
      facts.push({
        ...base, valueType: 'checkbox', extractionState: box.state, extractedValue: box.state === 'unreadable' ? '' : String(box.state === 'checked'),
        boxX: box.boxX, boxY: box.boxY, boxWidth: box.boxWidth, boxHeight: box.boxHeight,
        holdReason: box.state === 'unreadable' ? 'Check the mark on the page.' : null,
      });
      continue;
    }
    const found = [...(assigned.get(field) ?? [])].filter((word) => token(word.text) !== '').sort((a, b) => Math.round(a.boxY * 80) - Math.round(b.boxY * 80) || a.boxX - b.boxX);
    rects.push(rect);
    if (!found.length) {
      facts.push({ ...base, valueType: field.kind === 'comb' && /date/.test(field.id) ? 'date' : 'text', extractionState: 'blank', extractedValue: '', boxX: rect.x, boxY: rect.y, boxWidth: rect.width, boxHeight: rect.height });
      continue;
    }
    const singles = found.every((word) => word.text.length === 1);
    const text = found.map((word) => word.text).join(field.kind === 'dropdown' && singles ? '' : ' ');
    const boxX = Math.min(...found.map((word) => word.boxX));
    const boxY = Math.min(...found.map((word) => word.boxY));
    const boxWidth = Math.max(...found.map((word) => word.boxX + word.boxWidth)) - boxX;
    const boxHeight = Math.max(...found.map((word) => word.boxY + word.boxHeight)) - boxY;
    // a SIN, or a number that looks like one, is never kept
    if (holdsSin(text)) continue;
    if (field.kind === 'comb') {
      const read = readCombValue(field, text);
      facts.push({ ...base, valueType: read.type, extractionState: read.ok ? 'present' : 'unreadable', extractedValue: read.ok ? read.value : '', boxX, boxY, boxWidth, boxHeight, holdReason: read.ok ? null : 'Check the value on the page.' });
      continue;
    }
    facts.push({ ...base, valueType: 'text', extractionState: 'present', extractedValue: text.trim(), boxX, boxY, boxWidth, boxHeight });
  }
  return { facts, rects, fit, catalogPage: catalog.page, form: catalog.form };
};
