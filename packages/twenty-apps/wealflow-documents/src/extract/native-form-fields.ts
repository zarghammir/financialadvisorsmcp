import PDFAcroCheckBoxModule from 'pdf-lib/cjs/core/acroform/PDFAcroCheckBox.js';
import PDFAcroChoiceModule from 'pdf-lib/cjs/core/acroform/PDFAcroChoice.js';
import PDFAcroRadioButtonModule from 'pdf-lib/cjs/core/acroform/PDFAcroRadioButton.js';
import PDFAcroTerminalModule from 'pdf-lib/cjs/core/acroform/PDFAcroTerminal.js';
import PDFAcroTextModule from 'pdf-lib/cjs/core/acroform/PDFAcroText.js';
import PDFCatalogModule from 'pdf-lib/cjs/core/structures/PDFCatalog.js';
import PDFHexStringModule from 'pdf-lib/cjs/core/objects/PDFHexString.js';
import PDFNameModule from 'pdf-lib/cjs/core/objects/PDFName.js';
import PDFPageLeafModule from 'pdf-lib/cjs/core/structures/PDFPageLeaf.js';
import PDFParserModule from 'pdf-lib/cjs/core/parser/PDFParser.js';
import PDFStringModule from 'pdf-lib/cjs/core/objects/PDFString.js';
import type { PDFPageLeaf as PageLeaf, PDFRef } from 'pdf-lib/cjs/core/index.js';
import type { CheckedFact } from './check-facts.ts';
import { formFieldName } from './form-fields.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { FIELD_BLANK_SENTENCE } from '../review/plain-blank.ts';


// Direct reader imports avoid loading PDF generation, fonts, and image encoders.
const moduleDefault = <T,>(value: T): T => (value as { default?: T }).default ?? value;
const PDFAcroCheckBox = moduleDefault(PDFAcroCheckBoxModule);
const PDFAcroChoice = moduleDefault(PDFAcroChoiceModule);
const PDFAcroRadioButton = moduleDefault(PDFAcroRadioButtonModule);
const PDFAcroTerminal = moduleDefault(PDFAcroTerminalModule);
const PDFAcroText = moduleDefault(PDFAcroTextModule);
const PDFCatalog = moduleDefault(PDFCatalogModule);
const PDFHexString = moduleDefault(PDFHexStringModule);
const PDFName = moduleDefault(PDFNameModule);
const PDFPageLeaf = moduleDefault(PDFPageLeafModule);
const PDFParser = moduleDefault(PDFParserModule);
const PDFString = moduleDefault(PDFStringModule);

export const nativeFormFields = async (bytes: Uint8Array, prefix = 't1'): Promise<CheckedFact[]> => {
  if (Buffer.from(bytes.subarray(0, 5)).toString() !== '%PDF-') return [];
  const context = await PDFParser.forBytesWithOptions(new Uint8Array(bytes), 100).parseDocument();
  if (context.trailerInfo.Encrypt) throw new Error('native_form_encrypted');
  const root = context.lookup(context.trailerInfo.Root);
  if (!(root instanceof PDFCatalog)) throw new Error('native_form_catalog_missing');
  const catalog = root;
  const pages: { node: PageLeaf; ref: PDFRef }[] = [];
  catalog.Pages().traverse((node, ref) => { if (node instanceof PDFPageLeaf) pages.push({ node, ref }); });
  const facts: CheckedFact[] = [];
  for (const [field] of catalog.getAcroForm()?.getAllFields() ?? []) {
    if (!(field instanceof PDFAcroTerminal)) continue;
    const signature = field.FT().decodeText() === 'Sig';
    if (!(field instanceof PDFAcroText || field instanceof PDFAcroCheckBox || field instanceof PDFAcroRadioButton || field instanceof PDFAcroChoice || signature)) continue;
    const alternate = field.getInheritableAttribute(PDFName.of('TU'));
    const name = alternate instanceof PDFString || alternate instanceof PDFHexString ? alternate.decodeText() : field.getFullyQualifiedName() ?? 'Field';
    const widgets = field.getWidgets();
    for (const [index, widget] of widgets.entries()) {
      const pageRef = widget.P();
      const pageIndex = pages.findIndex((page) => pageRef ? page.ref === pageRef : page.node.Annots()?.asArray().some((ref) => context.lookup(ref) === widget.dict));
      if (pageIndex < 0) continue;
      const page = pages[pageIndex];
      const radio = field instanceof PDFAcroRadioButton;
      const checkbox = field instanceof PDFAcroCheckBox || radio;
      const option = radio ? field.getExportValues()?.[index]?.decodeText() ?? widget.getOnValue()?.decodeText() ?? String(index + 1) : '';
      const label = radio ? `${name}: ${option}` : name;
      const raw = field instanceof PDFAcroText ? field.getValue()?.decodeText() ?? '' : field instanceof PDFAcroChoice ? field.getValues().map((value) => value.decodeText()).join('; ') : '';
      if (/\b(?:sin|ssn)\b|social insurance|social security|num[eé]ro d.assurance/i.test(label) || holdsSin(label)) continue;
      const protectedValue = holdsSin(raw) || /\*{3}/.test(raw);
      const checked = field instanceof PDFAcroCheckBox || radio ? field.getValue().decodeText() !== 'Off' && (widget.getOnValue() === undefined || field.getValue().decodeText() === widget.getOnValue()?.decodeText()) : false;
      const state = signature || protectedValue ? 'unreadable' : checkbox ? checked ? 'checked' : 'unchecked' : raw === '' ? 'blank' : 'present';
      const rect = widget.getRectangle();
      const crop = (page.node.CropBox() ?? page.node.MediaBox()).asRectangle();
      const rotation = (((page.node.Rotate()?.asNumber() ?? 0) % 360) + 360) % 360;
      const width = rotation === 90 || rotation === 270 ? crop.height : crop.width;
      const height = rotation === 90 || rotation === 270 ? crop.width : crop.height;
      const point = (originalX: number, originalY: number) => {
        const x = originalX - crop.x; const y = originalY - crop.y;
        return rotation === 90 ? [y, x] : rotation === 180 ? [crop.width - x, y] : rotation === 270 ? [crop.height - y, crop.width - x] : [x, crop.height - y];
      };
      const corners = [point(rect.x, rect.y), point(rect.x + rect.width, rect.y), point(rect.x, rect.y + rect.height), point(rect.x + rect.width, rect.y + rect.height)];
      const left = Math.max(0, Math.min(...corners.map(([x]) => x)) / width);
      const top = Math.max(0, Math.min(...corners.map(([, y]) => y)) / height);
      if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || left >= 1 || top >= 1) continue;
      facts.push({ fieldName: formFieldName(label, pageIndex + 1, facts.length + 1, prefix), fieldLabel: label, valueType: signature ? 'signature' : checkbox ? 'checkbox' : 'text', extractionState: state, sourceMethod: 'pdf-form-widget', extractedValue: state === 'unreadable' ? '' : checkbox ? String(checked) : raw,
        pageNumber: pageIndex + 1, boxX: left, boxY: top, boxWidth: Math.max(0, Math.min(1 - left, Math.max(...corners.map(([x]) => x)) / width - left)), boxHeight: Math.max(0, Math.min(1 - top, Math.max(...corners.map(([, y]) => y)) / height - top)), confidence: null,
        // holdReason: state === 'unreadable' ? 'This field needs review against the original PDF.' : state === 'blank' ? 'This field is blank on the uploaded form.' : null });
        holdReason: state === 'unreadable' ? 'This field needs review against the original PDF.' : state === 'blank' ? FIELD_BLANK_SENTENCE : null });
    }
  }
  return facts;
};
