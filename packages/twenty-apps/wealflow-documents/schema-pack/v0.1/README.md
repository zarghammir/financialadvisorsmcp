# WealFlow Extraction Schema Library — v0.1 DRAFT

## What this is
A first usable, machine-readable extraction **specification**, created from eight user-supplied PDFs covering five document families and official CRA reference material. It is not an extracted-client-data export, does not reproduce client names or values, is not a certified gold answer key, and is not yet validated across independent preparers.

## Files
- `schemas/t1.json`: 2024/2025 T1 main return field codes plus optional schedules, EFILE/preparer page splitting.
- `schemas/t2.json`: T2 + Schedule 100/125 observed GIFI codes, Schedule 1, Schedule 50, checkboxes, loss continuity and comparative pages.
- `schemas/noa.json`: CRA assessment, RRSP statement, account balance distinctions.
- `schemas/cra_tax_account_statement.json`: image-only CRA account ledger transactions (not a bank statement).
- `schemas/corporate_financial_statements.json`: independent financial statements with no GIFI codes.
- `schemas/extracted_facts_contract.schema.json`: canonical JSON Schema envelope with evidence, years, uncertainty, permissions-related provenance.
- `FIELD_CATALOG.csv`: human review field inventory.
- `SAMPLE_VARIATION_MATRIX.csv`: observed file differences, no client values.
- `examples/synthetic_t2_output.json`: fake output for integration tests.
- `EXTRACTION_PIPELINE.md`: algorithm and failure policies.
- `IMPLEMENTATION_HANDOFF.md`: orchestrator assignment and acceptance gates.

## Critical distinctions
1. A **schema** says *what to recognize and how*. A **gold answer key** holds expected values for a particular document; do not merge them.
2. The current GIFI catalog covers **observed codes only**, not all CRA codes. Integrate the full official RC4088 GIFI dictionary separately and version by relevant definition updates.
3. T1 line dictionary is a **starter core list**; build annual CRA definitions for every applicable field before claiming exhaustive T1 coverage.
4. No executable extraction model is claimed. Field-specific bbox matching, checkbox processing, OCR and vendor generalization require implementation and measurement.
5. At least one financial statement comparative total in the sample appears inconsistent with its constituents. Flag source inconsistencies, do not silently correct them.
6. Source PDFs are deliberately excluded; only share this sanitized specification with coding agents.

## Source references
- Official CRA GIFI: https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4088/general-index-financial-information-gifi.html
- CRA NOA explanation: https://www.canada.ca/en/services/taxes/income-tax/personal-income-tax/after-you-file/noa-nor.html
- CRA T1 net income line 23600: https://www.canada.ca/en/revenue-agency/services/tax/individuals/topics/about-your-tax-return/tax-return/completing-a-tax-return/deductions-credits-expenses/line-23600-net-income.html
- CRA taxable income line 26000: https://www.canada.ca/en/revenue-agency/services/tax/individuals/topics/about-your-tax-return/tax-return/completing-a-tax-return/deductions-credits-expenses/line-26000-taxable-income.html
