# The CRA code lists: where they come from

`t1_lines.csv`, `t2_lines.csv`, `t2_words.csv` and `gifi.csv` are read by `line_codes.py`. They were built by
`evals/codes/build_codes.py` from the CRA's public forms only (no client document, no model call).
The downloaded PDFs are not kept in the repo: they are data, never run. To rebuild, fetch the same
URLs into a folder laid out as the builder's docstring says, and run it.

What the lists can't see, read before trusting one:
- A label is the form's field tooltip, or the text beside the field: rough, and kept only for
  whoever maintains the list. A row's description on the review screen is never a label.
- T1: 521 of the 524 codes come from a fillable field's tooltip or name. 3 come from page text on a
  field's row only (32005, 55220, 55290).
- T2: every edition of a schedule in force from 2023 to 2026, their lines' union (below). Some
  schedules' latest is old. Lines are 3 digits.
- GIFI: RC4088's 2023 edition is the latest linked (24e and 25e are 404). 1500 is left out: its
  only line in the PDF is a worked example ("common shares 1,500"), and the HTML table has no 1500.
- Quebec's TP-1 is not read.

Fetched 2026-11-04 from canada.ca.

## Page URLs used

- https://www.canada.ca/en/revenue-agency/services/forms-publications/tax-packages-years.html
- https://www.canada.ca/en/revenue-agency/services/forms-publications/tax-packages-years/general-income-tax-benefit-package.html (2025 package) + per-province pages (alberta, british-columbia, manitoba, new-brunswick, newfoundland-labrador, northwest-territories, nova-scotia, nunavut, ontario, prince-edward-island, quebec not fetched, saskatchewan, yukon, non-residents)
- https://www.canada.ca/en/revenue-agency/services/forms-publications/tax-packages-years/archived-general-income-tax-benefit-package-2024/<province>.html and ...-2023/<province>.html
- https://www.canada.ca/en/revenue-agency/services/forms-publications/forms.html (forms list, used for the T2 schedule list)
- https://www.canada.ca/en/revenue-agency/services/forms-publications/forms/<slug>.html for each t2 / t2schN (finds the PDF links)
- https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4088.html and .../rc4088/general-index-financial-information-gifi.html (GIFI HTML code table)

## T1 PDFs (fetch date 2026-11-04)

Pattern: `https://www.canada.ca/content/dam/cra-arc/formspubs/pbg/<form>/<form>-fill-<yy>e.pdf` (fillable version; plain version has no fields and is not needed). 293 requests, all 200.

Tax years 2023, 2024, 2025 all published. Quebec (TP-1) left out; the 5005 package (Quebec residents, federal schedules only) was read.

| form | 2023 | 2024 | 2025 |
|---|---|---|---|
| 5000-d1 | 16 | 17 | 17 |
| 5000-r | - | - | 160 |
| 5000-s11 | 5 | 5 | 5 |
| 5000-s12 | 1 | 1 | 1 |
| 5000-s13 | 3 | 3 | 3 |
| 5000-s15 | 8 | 8 | 8 |
| 5000-s2 | 6 | 6 | 6 |
| 5000-s3 | 26 | 49 | 29 |
| 5000-s5 | 11 | 11 | 11 |
| 5000-s6 | 15 | 14 | 14 |
| 5000-s7 | 9 | 9 | 9 |
| 5000-s8 | 6 | 7 | 7 |
| 5000-s9 | 8 | 8 | 8 |
| 5001-c | 37 | 37 | 37 |
| 5001-d | 8 | 8 | 8 |
| 5001-r | 160 | 164 | 160 |
| 5001-s11 | 4 | 4 | 4 |
| 5001-s2 | 5 | 5 | 5 |
| 5001-tc | 1 | 1 | 1 |
| 5002-c | 41 | 41 | 41 |
| 5002-d | 8 | 8 | 8 |
| 5002-r | 160 | 164 | - |
| 5002-s11 | 4 | 4 | 4 |
| 5002-s2 | 5 | 5 | 5 |
| 5003-c | 36 | 36 | 36 |
| 5003-d | 10 | 10 | 7 |
| 5003-s11 | 4 | 4 | 4 |
| 5003-s2 | 5 | 5 | 5 |
| 5003-tc | 2 | 2 | 2 |
| 5004-c | 33 | 35 | 35 |
| 5004-d | 8 | 8 | 8 |
| 5004-r | 160 | - | - |
| 5004-s11 | 2 | 2 | 2 |
| 5004-s12 | 2 | 2 | 2 |
| 5004-s2 | 5 | 5 | 5 |
| 5005-s10 | 3 | 3 | 3 |
| 5005-s11 | 5 | 5 | 5 |
| 5005-s2 | 6 | 6 | 6 |
| 5005-s8 | 4 | 5 | 5 |
| 5006-c | 30 | 30 | 30 |
| 5006-d | 6 | 6 | 6 |
| 5006-d1 | 1 | 1 | 1 |
| 5006-r | 162 | 166 | 162 |
| 5006-s2 | 4 | 4 | 4 |
| 5006-tc | 8 | 8 | 10 |
| 5006-tca | 2 | 2 | 2 |
| 5006-tg | 10 | 12 | 12 |
| 5007-a | 5 | 5 | 5 |
| 5007-c | 39 | 39 | 39 |
| 5007-d | 8 | 8 | 9 |
| 5007-s11 | 4 | 4 | 4 |
| 5007-s2 | 5 | 5 | 5 |
| 5007-tc | 27 | 27 | 26 |
| 5008-c | 37 | 37 | 38 |
| 5008-d | 7 | 7 | 7 |
| 5008-s2 | 6 | 6 | 6 |
| 5008-tc | 1 | 1 | 2 |
| 5009-c | 28 | 28 | 29 |
| 5009-d | 8 | 8 | 9 |
| 5009-r | - | - | 160 |
| 5009-s2 | 4 | 4 | 4 |
| 5009-s6 | 15 | 14 | 14 |
| 5010-c | 34 | 34 | 34 |
| 5010-d | 8 | 8 | 8 |
| 5010-r | 160 | 164 | 160 |
| 5010-s11 | 2 | 2 | 2 |
| 5010-s2 | 5 | 5 | 5 |
| 5010-tc | 17 | 17 | 19 |
| 5011-c | 37 | 37 | 37 |
| 5011-d | 2 | 2 | 2 |
| 5011-r | 162 | 166 | 162 |
| 5011-s11 | 2 | 2 | 2 |
| 5011-s2 | 6 | 6 | 6 |
| 5011-tc | 4 | 4 | 6 |
| 5012-c | 28 | 28 | 28 |
| 5012-d | 7 | 7 | 7 |
| 5012-r | 160 | 164 | 160 |
| 5012-s11 | 4 | 4 | 5 |
| 5012-s2 | 5 | 5 | 5 |
| 5012-tc | 6 | 6 | 6 |
| 5013-d1 | 16 | 17 | 17 |
| 5013-r | 170 | 175 | 171 |
| 5013-sa | 2 | 2 | 2 |
| 5013-sb | 1 | 1 | - |
| 5013-sc | 9 | 9 | 9 |
| 5014-c | 30 | 30 | 30 |
| 5014-d | 6 | 6 | 6 |
| 5014-r | 160 | 164 | 160 |
| 5014-s11 | 4 | 4 | 4 |
| 5014-s2 | 6 | 6 | 6 |
| 5014-s6 | 15 | 14 | 14 |
| 5014-tc | 4 | 4 | 4 |
| 5015-r | 160 | 164 | - |

Forms with 0 codes (no line codes printed or no codes found): 5006-a 2023, 5006-a 2024, 5006-a 2025, 5006-s11 2023, 5006-s11 2024, 5006-s11 2025, 5008-s11 2023, 5008-s11 2024, 5008-s11 2025, 5008-s12 2025, 5009-s11 2023, 5009-s11 2024, 5009-s11 2025, 5010-s12 2023, 5010-s12 2024, 5010-s12 2025, 5011-c1 2023, 5011-c1 2024, 5011-c1 2025, 5011-s14 2023, 5011-s14 2024, 5011-s14 2025, 5013-sb 2025

Distinct T1 codes: all years 524; 2023 479; 2024 511; 2025 493.

## T2 PDFs (fetched 2026-11-04, older editions 2026-11-07)

Every edition of each schedule in force from 2023 to 2026 (F1, the owner 11-07;
`build_codes.in_force`): each one dated 2023 to 2026, the latest one before 2023 (still in force
when 2023 began), and an undated one (`99`). A line a later edition dropped is still a line for
the years its edition was used, so the list is their union. A schedule with no edition after 2022
keeps its latest, as before.

- 2026-11-04: the latest fillable PDF per schedule, found on each form page (181 requests, all 200).
- 2026-11-07: `<slug>-fill-<yy>e.pdf` for yy 23 to 26 of every schedule, and, for a schedule with
  none before 2023 on disk, yy 22 back to 10 until one is found (973 requests: 75 PDFs,
  898 404). 257 PDFs on disk, 1 unreadable.
- 53 schedules now read more than one edition. The list grew from 4,729 to 4,913 lines;
  none was lost.
- What this can't see: a schedule retired before 2026 that has no form page now (never in
  `slugs.txt`), an edition published only under another file name (`-fill-1-<yy>e`, or a plain
  PDF with no fields), and an edition's month: one dated 2023 counts for all of 2023.

| schedule | editions read | lines |
|---|---|---|
| T2 | 2022, 2023, 2024, 2025, 2026 | 213 |
| 1 | 2019, 2024, 2025 | 118 |
| 2 | 2020, 2023 | 38 |
| 3 | 2022, 2025 | 34 |
| 4 | 2021, 2025 | 91 |
| 5 | 2022, 2023, 2024, 2025, 2026 | 208 |
| 6 | 2021, 2024 | 62 |
| 7 | 2021, 2025, 2026 | 75 |
| 8 | 2022, 2024, 2026 | 1 |
| 9 | 2011 | 0 |
| 10 | 2018 | 32 |
| 11 | 2000, 2025 | 1 |
| 12 | 2019, 2025, 2026 | 102 |
| 13 | 2022 | 28 |
| 14 | undated | 0 |
| 15 | 2013 | 1 |
| 16 | 2021, 2026 | 22 |
| 17 | 2022 | 22 |
| 18 | 2019 | 26 |
| 19 | 2009 | 2 |
| 20 | 2017 | 56 |
| 21 | 2019, 2026 | 42 |
| 22 | 2011 | 0 |
| 23 | 2019 | 2 |
| 24 | 2023 | 7 |
| 25 | 2020 | 3 |
| 27 | 2022 | 20 |
| 28 | 2018 | 6 |
| 29 | undated | 0 |
| 31 | 2022, 2024, 2026 | 99 |
| 33 | 2015 | 33 |
| 34 | 2014 | 23 |
| 35 | 2014, 2023 | 54 |
| 36 | 2008 | 6 |
| 37 | 2010 | 5 |
| 38 | 2022, 2023 | 53 |
| 39 | 2019 | 3 |
| 41 | undated | 7 |
| 42 | 2021 | 9 |
| 43 | 2019 | 24 |
| 44 | 2007 | 0 |
| 45 | 2007 | 8 |
| 46 | 2017 | 5 |
| 49 | 2019, 2026 | 9 |
| 50 | 2019 | 6 |
| 53 | 2022 | 22 |
| 54 | 2021, 2024 | 20 |
| 55 | 2019 | 9 |
| 56 | 2024 | 3 |
| 58 | 2022, 2024 | 12 |
| 59 | 2021 | 7 |
| 63 | 2022, 2024, 2025 | 43 |
| 65 | 2022, 2023 | 14 |
| 67 | 2022 | 10 |
| 68 | 2022 | 8 |
| 70 | 2003 | 1 |
| 71 | 2019 | 1 |
| 72 | 2019 | 1 |
| 73 | 2019 | 21 |
| 74 | 2024, 2026 | 93 |
| 75 | 2024, 2025, 2026 | 40 |
| 76 | 2025, 2026 | 34 |
| 77 | 2026 | 83 |
| 78 | 2024, 2025 | 65 |
| 88 | 2020 | 0 |
| 89 | 2022, 2026 | 53 |
| 91 | 2021 | 32 |
| 97 | 2021 | 2 |
| 100 | 2020 | 0 |
| 101 | 2020 | 0 |
| 125 | 2020, 2023 | 0 |
| 130 | 2024 | 163 |
| 141 | 2020, 2023 | 21 |
| 150 | 2019, 2023, 2024, 2025 | 742 |
| 151 | 2023, 2024, 2025 | 399 |
| 300 | 2016 | 0 |
| 301 | 2010 | 5 |
| 302 | 2003 | 1 |
| 303 | 2017 | 9 |
| 304 | 2019 | 7 |
| 305 | 2021 | 10 |
| 306 | 2009 | 1 |
| 307 | 2020, 2024, 2026 | 3 |
| 308 | 2017 | 8 |
| 309 | 2017 | 1 |
| 310 | 2022 | 14 |
| 311 | 2022 | 18 |
| 320 | 2005 | 0 |
| 321 | 2021 | 15 |
| 322 | 2021, 2023, 2025 | 7 |
| 340 | 2004 | 7 |
| 341 | 2022, 2025 | 3 |
| 342 | 2007 | 22 |
| 343 | 2008 | 2 |
| 344 | 2006 | 14 |
| 345 | undated | 1 |
| 346 | 2022, 2025 | 7 |
| 347 | 2020 | 1 |
| 348 | 2020 | 3 |
| 349 | 2020, 2024 | 9 |
| 350 | 2020, 2024 | 9 |
| 351 | 2021 | 3 |
| 352 | 2022 | 9 |
| 353 | 2022, 2024 | 4 |
| 360 | 2011 | 12 |
| 361 | 2006 | 8 |
| 362 | 2008 | 3 |
| 366 | 2022 | 5 |
| 367 | 2014 | 8 |
| 380 | 2020 | 22 |
| 381 | 2020, 2026 | 28 |
| 382 | undated | 1 |
| 383 | 2020 | 4 |
| 384 | 2021 | 38 |
| 385 | 2017, 2023 | 14 |
| 387 | 2022, 2026 | 9 |
| 388 | 2022 | 52 |
| 389 | 2021 | 19 |
| 390 | 2017 | 12 |
| 391 | 2017 | 10 |
| 392 | 2022 | 16 |
| 393 | 2017 | 7 |
| 394 | 2020, 2023 | 13 |
| 400 | 2005 | 12 |
| 401 | undated | 9 |
| 402 | 2020 | 7 |
| 403 | 2017 | 30 |
| 404 | 2021 | 3 |
| 410 | 2006 | 1 |
| 411 | 2022, 2023, 2024 | 7 |
| 420 | 2000 | 1 |
| 421 | 2019, 2024 | 15 |
| 424 | 2003 | 6 |
| 426 | 2002 | 12 |
| 427 | 2022 | 3 |
| 428 | 2020, 2023, 2024 | 39 |
| 429 | 2018, 2023, 2025 | 9 |
| 430 | 2019, 2023, 2024 | 4 |
| 432 | 2022 | 3 |
| 440 | 2020 | 0 |
| 441 | 2006 | 22 |
| 442 | 2020 | 7 |
| 443 | 2022 | 3 |
| 444 | 2022, 2023, 2024, 2025 | 17 |
| 460 | 2013 | 14 |
| 461 | 2020, 2023 | 3 |
| 480 | 2001 | 14 |
| 481 | 2021 | 3 |
| 490 | 2009 | 8 |
| 500 | 2022, 2023, 2026 | 5 |
| 501 | 2010 | 1 |
| 502 | 2022 | 20 |
| 504 | 2019 | 3 |
| 506 | 2014 | 90 |
| 507 | 2008 | 0 |
| 508 | 2017 | 36 |
| 510 | 2014 | 89 |
| 511 | 2008 | 2 |
| 512 | 2008 | 28 |
| 513 | 2008 | 1 |
| 514 | 2010 | 25 |
| 515 | 2010 | 17 |
| 516 | 2009 | 3 |
| 517 | 2008 | 0 |
| 524 | 2008 | 1 |
| 525 | 2017 | 4 |
| 550 | 2009 | 11 |
| 552 | 2015 | 8 |
| 554 | 2017, 2023 | 38 |
| 556 | 2017, 2023 | 56 |
| 558 | 2020 | 35 |
| 560 | 2019 | 58 |
| 562 | 2015 | 54 |
| 564 | 2021 | 29 |
| 566 | 2017 | 36 |
| 568 | 2021 | 9 |
| 569 | 2010 | 21 |
| 570 | 2022, 2025 | 23 |
| 572 | 2023, 2026 | 29 |

T2 (schedule,line) pairs: 4913; distinct 3-digit line numbers: 950.

## T2 words (built 2026-11-08)

`t2_words.csv` is one row a schedule: every word its editions in force print (the same editions
as its lines, above), as `form_words.form_word` counts a word: lowercase letters, an apostrophe or
a hyphen inside, edge punctuation off; never a number. It tells a continuation page of a form
(extract.t2_rows rule 1; F1c, the owner 11-08). Built from the same PDFs on disk, with no new
fetch; the three other lists rebuilt byte for byte the same.

- 179 schedules, 37,998 schedule words, 272 KB.
- A page's text only, never a field's tooltip. A word printed with a curly apostrophe
  ("corporation’s") is no word on either side, so it never counts.
- What this can't see: an edition's wording that no edition on disk prints (a new edition, a
  French page): a continuation page in it scores lower and stays held, as before.

## GIFI

RC4088 (2023 edition, latest linked; rc4088-24e / 25e are 404): https://www.canada.ca/content/dam/cra-arc/formspubs/pub/rc4088/rc4088-23e.pdf and the HTML table at https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4088/general-index-financial-information-gifi.html. HTML codes 767, PDF codes 770, final 769. In the PDF but not the HTML: 1500, 2860 and 3300. 2860 and 3300 are added; 1500 is left out, its one PDF line being a worked example ("common shares 1,500 3500 Common shares").

## 404 / not found

- rc4088-24e.pdf, rc4088-25e.pdf (404)
- t2sch200, t2sch546, t2sch548 form pages and fill-24e/25e PDFs: 404 (Schedule 200 is the T2 return itself, in the jacket rows; 546 and 548 are not published in the forms list)

## Field vs text disagreements (T1)

- in a field tooltip/name but not in page text: 12
- in page text beside a widget but in no tooltip (included): 17
- 5-digit numbers in page text not in any field: 2018 total (mostly references such as "amount from line 23600 of your return"; not added)

## Not read

None were scans. Forms with fillable PDFs lacking line-number tooltips (3-digit): see zero-line list above.
