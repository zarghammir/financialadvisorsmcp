# Generalized extraction pipeline (implementation design)

1. **Intake and safety:** validate MIME, enforce size limits, scan/quarantine, assign document ID, remove sensitive values from logs. Preserve original immutable PDF under client permissions.
2. **Per-page modality:** inspect native words, font positions, table lines, widgets and images. OCR only image-only pages and image regions; retain coordinates and an OCR confidence signal.
3. **Per-page classification:** classify page family and section via exact form headings, form codes, label patterns and context. Detect mixed packets. Assign page ranges with independent evidence; never inherit a prior page's schedule solely because current page lacks a footer.
4. **Schema routing:** select family/edition and section definitions. Important: year is a data attribute, not a fixed layout template. For forms, use year-specific dictionaries for code meanings.
5. **Field candidate generation:** code anchors within correct section, label aliases, row geometry, table columns, year headers; checkbox widget/visual marks; full ledger rows across multiple pages. Emit multiple candidates if ambiguous.
6. **Typed normalization:** transform explicit date/currency/percentage/checkbox/reference with traceable rules. Preserve raw rendering; distinguish $0, blank, dash, absent, not applicable, unreadable, ambiguous.
7. **Provenance + status:** mandatory source page, bbox/evidence text, section, document ID, source_kind, owner entity, fiscal year/period, column_role. Never treat a software worksheet or comparative as independently filed.
8. **Field validation:** code and section consistency; column-year/row consistency; form-version validity; sign; duplicate detection; arithmetic checks. Never overwrite observed values to make totals balance.
9. **Exception queue:** uncertain values and conflicts require advisor confirmation. Bulk approval must not bypass blocked/ambiguous values in web or API routes.
10. **Normalized search records:** map approved facts to semantic concepts with entity, time, unit, provenance and evidence. Index quoted unapproved text only separately and explicitly mark unchecked; do not present as verified facts.
11. **Search & answer:** filter firm/client permissions first; fetch typed facts before document chunks; filter by year and source status; show answer plus citations (page, row, document, date). If missing or uncertain say unknown, never fill in from unrelated years.
12. **Versioned evaluation:** gold keys are independent of schema definitions; test synthetic and authorized real samples with layout and year holdouts. Report value precision, recall, checkbox accuracy, fiscal-year assignment, citation accuracy and hallucinations; scrutinize extra facts.

## Mandatory negative tests
- Schedule 9 reference extracted as $9.
- This year blank, last year nonblank: first amount incorrectly assigned to this year.
- Zero printed vs blank vs dash.
- Software summary repeats Schedule 1: duplicate double count.
- Formula says 'line 500': line mention mistaken for a row code.
- T1 worksheet and T183 repeat line 15000 but are not the original tax return.
- CRA NOA balance due consists of previous balance and current assessment; do not claim entire balance arose from current year's tax.
- Ledger signed credit shown negative: prevent debit/credit reversal and arithmetic errors.
- Image-only T1/CRA account should go to OCR+layout, not no-text=empty.
- Financial statement has an inconsistent printed total: preserve it and issue reconciliation warning.
- Backend bulk approval bypassing ambiguity holds.
