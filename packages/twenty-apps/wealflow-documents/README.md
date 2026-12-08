# WealFlow Documents

WealFlow app that defines CRM objects for uploaded financial documents and
the facts pulled from them. Files use Twenty’s built-in file store (one file
per document). Each document and each fact links to one Person or one
Company, never both for a fact (#619).

Approve behaviour (copying an approved fact onto the Person record) is not
included here; it will ship in a later issue.

## Deploy

From the repo root, after `twenty auth login`: run
`twenty app publish` and `twenty app install` with
`--path packages/twenty-apps/wealflow-documents`.

### After install: two secret keys

Set both in Settings → Applications → WealFlow Documents. The SIN hash key
is gone (#671): the page reader holds the SIN fingerprint key, so the app
never hashes a SIN itself.

- `WEALFLOW_REVIEW_SEAL_KEY`: at least 32 random characters, the same for the life of the workspace. It seals who decided a fact and when, and each stored SIN fingerprint to its record. Without it, nobody can approve, edit or reject, and no fingerprint is stored or matched.
- `MISTRAL_API_KEY`: the key Mistral gives you. Without it, no page or value is read. See "Mistral key" below.

Changing the review seal key un-reviews everything: every earlier decision
then shows "who and when weren't confirmed" and must be decided again. Change
it only if the old key has leaked.

## Extracted document

| Field | Type | Notes |
| --- | --- | --- |
| name | text | Record title |
| attachment | files | One file, native store |
| person | relation | One Person |
| company | relation | One Company, such as the filer of a T2 |
| status | select | UPLOADED, PROCESSING, READY, FAILED, REJECTED |
| documentFamily | select | T1, T2, NOA, TAX_FORM, CRA_ACCOUNT_STATEMENT, CORPORATE_FINANCIALS, UNKNOWN |
| familySource, familyReason | select | Who set the family (RULES, PERSON); why the rules left it for a person (Sorting documents) |
| familyConfidence, familyMixedFromPage | number | The sort's confidence, 0 to 1; the page a second document starts on |
| classifiedAt, classifierLabel, classifierVersion | date-time, text | When it was sorted, main's full label, the rules version; written by the app alone |
| familyNote | text | The sentence a held document shows: why it is held and what to do; cleared once a person picks |
| pageCount | number | Optional |
| claimedAt | date-time | When a reading run, or later its values run, took it; written by the app alone (#571, #643) |
| schemaPackVersion | text | Schema pack used for extraction |
| failureReason | text | Optional; set when status is FAILED |
| extractedFacts | relation | Facts from this document |

## Extracted fact

| Field | Type | Notes |
| --- | --- | --- |
| fieldName | text | Schema fact name |
| extractedValue | text | Original extraction (never overwritten) |
| editedValue | text | Optional human correction |
| person | relation | One Person; empty when company is set |
| company | relation | One Company; empty when person is set |
| subject | select | Whose it is: HOLDER, SPOUSE, DEPENDANT, COMPANY, PARTY; set by the extractor |
| partyIndex | whole number | Party N (from 1) when subject is PARTY, e.g. a Schedule 50 shareholder |
| valueYear | whole number | Tax year the value is filed under; empty means no year. Set by the extractor, moved by the server (#620) |
| valueYearBasis | select | How the year was worked out: DOCUMENT, NEXT_YEAR, PRIOR_YEAR, OWN |
| extractedDocument | relation | One Extracted document |
| pageNumber | number | Optional |
| boxX, boxY, boxWidth, boxHeight | number | Optional bounding box |
| confidence | number | 0 to 1, optional |
| status | select | PENDING, APPROVED, REJECTED, EDITED |
| schemaPackVersion | text | Schema pack at extraction time |
| holdReason | text | Optional; empty when not on hold |
| rejectReason | text | Set by the server on Reject |
| reviewedBy | relation | Workspace member who decided; set by the server |
| reviewedAt | date-time | When they decided; set by the server |
| reviewRound | number | Goes up by one with each decision |
| reviewSeal | text | Signature over the decision and its stamp |

The last five can't be edited in the CRM. People decide through the review
pane, which calls the `/s/review-fact` route.

## Person or company, never both

A fact links to a person or a company, never both. Twenty gives apps no
check before a write, so the app checks right after one:

- An edit that leaves a fact with both gets its old links back.
- A new fact saved with both loses both links and is held ("Linked to both
  a person and a company").
- The review route refuses to decide a fact with both (`two_owners`), and
  Approve all skips it.

The check runs from a queue, so later edits may land first. It reads the
fact again and acts only if the fact still has the links it saw; otherwise
it does nothing and logs `fact_owner_skip`.

New facts come in batches (#643): this check, and the review guard's check of a
new fact, run once for all the facts one save makes, up to 200, each fact in
turn with the actor of its own save. A fact whose check fails is logged as
`event_failed` with the error's kind only and is not run again, as with one
run per fact before; the rest still run. The run then fails, so the failure
shows in Twenty's run log.

## The year of each value

Each fact carries `valueYear`, so a 2025 return never overwrites a 2024
value. The rules are the current app's (main: migrations 0053, 0062, 0088,
0092; PRs #586, #589), in `src/fact-year/`:

- **The document's tax year is the default.** It comes from these facts, by
  whole name: `t1.tax_year`, `noa.tax_year`, `t4.tax_year` (four digits,
  1900 to 2200), `t2_schedule_50.tax_year_end` and main's statement dates
  (read year first: `2024-12-31`, `2024/12/31`, `2024 12 31`, `20241231`).
- **Only an approved year counts**, as on main. APPROVED counts; EDITED
  counts only with #530's review stamp (`reviewedAt`), which the review
  route sets. Its guard restamps a member's own write to that member, so an
  advisor who sets EDITED in the CRM table counts as approved under their
  name. It clears the stamp only from a write with no member (the app's
  own, or an API key's). Until a year is
  approved the values have no year stored. A tax year comes first; a date
  answers only when no approved tax year reads as a year. An unreadable
  tax year beside a readable one is ignored.
- **A prior-year column is last year.** A column named in words ("prior
  year") is the document's year minus one; a column under a printed year is
  that year. An amount between columns has no year.
- **The NOA's RRSP deduction limit is next year** (`noa.rrsp_deduction_limit`
  only).
- **Two tax years that disagree give the document no year.** Never one
  picked. A rejected tax year doesn't count; when every one is rejected the
  values keep the years they have.
- **A corrected tax year moves the values that follow it.** `valueYearBasis`
  says which do: the document's year, the year after, the year before. A
  printed year (OWN) never moves.

In the review pane a value waiting for its return's tax year shows the year
read for the return with "to confirm" (#892). When the tax year row gives no
year (rejected, unreadable, two that disagree) it shows "Check the tax year
first"; with no tax year row at all, "No tax year was read". This is words
only, nothing is filed until the tax year is approved. A return's value that
follows no tax year shows "Not tied to a year"; a statement-dated document's
shows "No year". Never the current year. Rows name their year only when a
document's values are in more than one year.

### For the extractors (#521–#524)

Call `fileFactYears(facts)` from `src/fact-year/fact-year.ts` once per
document, with every fact's `fieldName` and read value, and a `column` for
values printed in a column (`own`, `prior`, `printed` with its year, or
`unplaced`). Write each result's `valueYear` and `valueYearBasis` on its fact.
New facts are pending, so a following value starts with no year and its
basis; approving the tax year moves it (below).

### Moving years after a correction

Two functions run on `extractedFact.created` and on `extractedFact.updated`
(name, read value, edited value, status, review stamp or document). When the
fact is a year fact, they re-read it and act only if it is still as the event
saw it, then read the whole document and write `valueYear` where it changed.
Their writes touch only `valueYear`, which starts no run.

A run can fall out of date while it writes. It re-reads the starting fact
every 25 writes, and after its writes re-reads it and the document's year
facts. If anything changed, it works the years out again from what is there
now, up to 3 rounds (then logs `year_move_unsettled` with counts only). The
years are a pure function of the document's facts, so the last run to finish
leaves them right. A document with more than 1,500 facts is not moved (logged
`fact_year_too_many`). Logs: `fact_year_moved`, `fact_year_skip`.

On a new fact the move runs once for the batch of facts one save makes (#643),
fact by fact in order, in the way the guards do above.

Known limits: the move runs from a queue, so the pane shows the new years
after a reload, a few seconds later. Twenty has no compare-and-set write: a
single write can still land on top of a newer one, which the next round or
run puts right. Deleting a year fact moves nothing (#642). The CRM table formats the year as a number, so it may show
`2,024`; the review pane shows `2024`.

## Company

The app adds `businessNumber` (text) to Twenty's Company: the CRA business
number, 9 digits or 9 digits plus a program and account
(`123456789RC0001`). It is unique in the workspace, on the text as stored:
until the app's writer (#621) writes every number one way, `123 456 789` and
`123456789` count as two numbers. Company also lists its extracted
documents and facts, and has `taxYearEnd` (date).

The top-bar search finds a company by its business number (#1062): the
whole number or its first digits, as search matches the start of a word.
Extracted facts are left out of that search (#1063); their label is an inner
field name, not a value. The object is not searchable; its label field stays
in search, because Twenty refuses to take a label field out of search.

### Which company a T2 or financial statements are for (#621, #986)

Two routes, both for a signed-in member. They take a company's document: a
T2 or a company's financial statements (`COMPANY_FIELD_NAMES_BY_FAMILY` in
`t2-company-values.ts`: one entry per family names its name, number and year
end fields; a new family is one entry). Any other family is refused
`not_company_document`.

- `POST /company-matches {documentId}` reads only. From the document's
  decided name and business number (a T2's Schedule 50, the statements'
  cover) it lists at most three companies,
  same business number first, then same name, then a similar name, and a
  count of the rest. Nothing is picked for the advisor. Names compare as
  main's `matching/names.py` does (legal-form words such as Ltd, Inc, Ltée
  and Limitée dropped; "limitee" is #607's fix, not yet on main). Business
  numbers compare on their 9-digit root, so `RC0001` and `RT0001` are one
  company. No number or root is ever sent back or logged. Known difference
  from main: accents are stripped with `\p{M}`, which removes a few more
  marks than Python's combining check; it changes nothing for Latin names.
- `POST /confirm-company {documentId, link: companyId}` or
  `{documentId, create: true}`. The caller's role must update Extracted
  documents, Extracted facts and Companies, and read every company; a create
  also needs create on Companies, which differs from update once a workspace
  turns on `IS_CREATE_RECORDS_PERMISSION_ENABLED`. One claim per document, so
  two clicks make one company. If the link's reply is lost after a create,
  the new company is kept (`link_unknown`): a retry says `already_linked` if
  the link landed. Create needs a decided name and refuses a number
  already on file. Link never renames the company and never overwrites its
  number; a different number is linked anyway, with a note. The year end
  only moves forward. Each fill is written only while the field is still
  empty (or older, for the year end), so a value typed in meanwhile stays. It reads at most 5,000 companies; past that, create
  refuses (`too_many_companies`) and the matches list says it is incomplete.
  Who confirmed, and when, is stamped on the document as an audit aid, not a
  security control: it is not sealed like a review decision (#669).

When a document gets a company, by either route or by hand, its company
and party facts that have no owner get that company, and again when it
turns READY, for facts read after the company was set. A fact with an owner
never moves, and changing a document's company after a confirm is not
handled yet (#669). A T2 read without Schedule 50 has no decided name, so
it is linked through the Company field by hand, where "Add new" checks for
no duplicate. Nothing here makes or changes a person; the person step does (#531).

In Review, a T2 or financial statements show **Which company is this for?**
in place of the person box (#972; `src/components/which-company.tsx`, built
from the person box's own Box, Choices, Rows and Notice and the kit). It lists
up to three matches, each with "View company" and "Link to this company";
"Create company" opens the same confirm dialog as the person box and shows
only once the company name is approved; once linked, a saved line with
"Open company". Every refusal and note has plain words in
`src/company/company-words.ts`. A document whose company was set by the
automatic step says "Attached to company automatically" or "New company
made automatically" (Review passes the document's `clientSetBy`; see
"Automatic attach").

### A company's owners (#1052)

A "Shareholders" tab on Twenty's own Company page (position 15, after Home)
draws who owns the company, read from the Schedule 50 facts already stored on
it (`src/company/org-tree-model.ts`, drawn by the family tree's own
`family-tree.tsx`). The company sits at the bottom and its shareholders above
it, each with its kind, share and class, and the T2 year it came from. Only
the latest T2 counts. A rejected value is left out and an edited one is used.

Each Schedule 50 row is its own shareholder, so two people with one name stay
two tiles. The reader gives one row a class, so a later row joins an earlier
one as one tile ("25% common, 100% preferred") only when it cites the same
printed name (the same page and name box), with the same business number and a
class the earlier one lacks. Two holders of one name each printed on their own
line, as in an estate freeze, stay two tiles (#1060); a name with no box never
joins. A share that waits in Review reads "(to
check)"; a holder with no share read says "share not read". When every share
of a class read and they don't add to 100%, the page says so once.

A row that prints a business number links only to the company with that
number. Any other row links when exactly one person (the same words in any
order, #1152) or company has the same folded name and no other holder on that
return has it too: two holders of one
name are two people, so neither links by name (a business number still links).
A tile with no link is plain and doesn't open; the intro says how
many. A shareholder company linked by its business number, with its own T2
here, shows its shareholders above it, up to four companies up; a loop or the
cap stops the chain and says so. A link by name alone opens the page but never
leads further up. A held value shows "Check it", which opens the document's
Review at that value. The tab only reads. The automatic attach makes a person
for a person row nobody has (see "One profile per person"); a shareholder line
never makes a company.

## Person

The app adds `dateOfBirth` (date) to Twenty's Person (#531). The person
step writes it from a reviewed T1, and fills it only while it is empty.
It shows on the person like any field: only the SIN is hidden. Use this
field; don't add another.

It also adds `sinFingerprint` (text, not editable in the UI) to Person
(#671): the document's SIN fingerprint, sealed to this person, written by
confirm-person only while it is empty. It is never the number and can't be
turned back into it. The app reads and writes it as the application, never
as the caller.

No role and no API key can read either fingerprint field, the person's or
the document's (#918): both set `disabledFieldPermissionActions:
['canReadFieldValue']`, so Twenty leaves them out of every page, view and
API answer. Only this app's own token (a client made with `runAs:
'application'`) is exempt. A request made as the signed-in person that
names the field is refused whole, so never select, filter or sort on it
from a front component or a caller's client.

### Which person a T1 or notice is for (#531)

Three routes, all for a signed-in member. Their names and bodies are the
contract the person screen (#676) calls, so they stay as they are:

- `POST /person-attach-preview`, with the same body as confirm-person,
  reads only and writes nothing. It runs every check confirm-person makes
  before it writes and answers the same refusal codes, so the screen can
  say why an attach would be refused before the button is pressed. When it
  would go through it answers `{ok, kind, displayName, rows, keepsSin}`:
  one row each for name, date of birth and email with what the client has
  now, what the document shows, and the outcome (`same`, `filled`, `kept`
  when they differ and the client's stays, `unchanged` when the document
  has none). The rows come from the same plan confirm-person writes from
  (`planPersonFill`), so the table never promises a change the write does
  not make. `keepsSin` says only that the document's fingerprint would be
  stored on the person; no SIN or fingerprint is ever sent.

- `POST /person-matches {documentId}` reads only. It takes the name, date
  of birth and email from the document's reviewed values; a value counts
  only with the review route's seal. A T1 gives first and last name; a
  notice gives one name, split at its comma or last word. It lists people
  by the product rule: same SIN, or same name and date of birth. Same SIN
  means the document's and the person's fingerprints are equal under the
  same key id, each with its seal holding for its own record (#671); a
  missing fingerprint, another key id or a failed seal is never a SIN match
  and never a difference. Only the people the caller can list are compared.
  A fingerprint that can't be read drops the SIN leg and logs `sin=failed`;
  name matches still show. A shared email only ranks a match higher. The same name alone is not listed. It
  answers `{ok, linkedPersonId, firstName, lastName, hasDateOfBirth,
  hasEmail, sinCompared, matches, complete}`; each match has `personId`,
  `displayName`, `level` (`strong` or `likely`) and `matchedFacts`.
  `sinCompared` is yes or no only: no when the document has no fingerprint
  or the compare could not run, so the box never says "no client has this
  SIN" for a check that did not happen. The date of birth and email are
  never sent back or logged, nor is a fingerprint.
- `POST /confirm-person {documentId, create: true}` or
  `{documentId, link: personId}`. The caller's role must update Extracted
  documents, Extracted facts and People, and read every person; a create
  also needs create on People. Create makes the person from the reviewed
  name, email and date of birth. Link fills only an empty name, email or
  date of birth, each write filtered on the field still being empty, and
  notes a different email or date of birth (`email_differs`,
  `date_of_birth_differs`) without changing it. Linking a document already
  filed under that same person just fills. The document link is filtered on
  the document having no person. If another advisor got there first, the
  new person is removed (`already_linked`). If the reply is lost, it is
  kept (`link_unknown`). Nothing is ever merged.
  SIN (#671, owner): a link to a person who holds a different fingerprint
  is refused (`sin_conflict`) before anything is written, even for the
  person the document was filed under. A person with none gets the
  document's, sealed to that person, after the link; a person's fingerprint
  is never overwritten, and a write that doesn't land is noted
  (`sin_fingerprint_not_stored`) while the link stands. A create is allowed
  even when someone else holds the same fingerprint. If the document's
  fingerprint can't be read, the confirm is refused (`sin_check_failed`).
  Two links at the same moment, of two documents with different SINs, to
  one person with none, can both land: one fingerprint wins and the other
  confirm gets `sin_fingerprint_not_stored`.
  A link also answers `fill`: for the name, date of birth and email, what
  it found on the person at that moment (`same`, `filled`, `kept`,
  `unchanged`), with no value. The box's saved line is built from it.
  Only T1 and NOA are taken (`not_person_document`). Refusals are codes
  only: `no_member`, `bad_request`, `not_allowed`, `not_found`, `too_many`,
  `still_reading`, `already_linked`, `values_conflict` (with the fact
  names), `no_name`, `date_of_birth_unreadable`, `person_not_found`,
  `write_failed`, `link_unknown`, `sin_conflict`, `sin_check_failed`.

When a document gets a person, by the route or by hand, its holder facts
that have no owner get that person. This runs again when the document turns
READY, for facts read after the person was set. When the person changes
from A to B, by hand or otherwise, the holder facts A owns move too, so a
wrong pick fixed by hand takes its values with it (#767). They go to the
person the document has when the job runs, and each write checks that the
fact is still A's and still this document's holder fact (#769). Clearing the
person moves nothing; a person cleared while the job writes stops it, so no
value is left on nobody. Clearing and then setting a person, as two
changes, moves the facts too, but only when every holder fact is owned and
all by one person. With two owners, or some with none, only the owner-less
ones move. Otherwise a fact owned by anyone else never moves. To keep a
document's values on a person you set by hand, link the document to that
person.

A move takes only the document's values. A name, email or date of birth
filled on the first person stays there. If you change a document's person
by hand, check the first person's date of birth and email.

### Automatic attach (#987)

One engine (`src/auto-attach/attach-engine.ts`) and one settings line per
document family (`attach-settings.ts`). When a document turns READY with no
person and no company, `auto-attach-on-update` runs, as the application,
for a family whose line is on (T1, NOA, T2 and statements; slips have a line, switched
off). It runs again (`auto-attach-on-review`) when the advisor approves or edits a
value the step reads while the document waits on no record, so a held name approved
in Check files the document; a link made or taken off by hand is never touched:

- **Attach** when exactly one record holds the same identity and its name is
  empty, the same, or similar (same words in any order, or every word of one
  inside the other). Only its empty fields are filled.
- **Create** a record when nobody holds that identity and nobody has the same
  or a similar name. Its id comes from the subject, the identity and the seal
  key (`autoRecordId`), so two runs at once make one record; the loser attaches
  to it. A record the advisor deleted is never brought back: the file waits.
- **Wait** otherwise, for the advisor. Nothing is written.

Values come from `collectSure`, not from reviewed values: a value counts when
it is not held (or the advisor's sealed approve or edit is on it), not rejected,
and read one way in the file; an edit counts only with its seal. This goes around the #750 seal on purpose: the match rests on
the identity (for a person, the reader's sealed SIN fingerprint, which no fact
edit can forge), and the step marks nothing reviewed.

**Companies (#994).** T2 and financial statements have lines too, on the
company adapter (`company-subject.ts`). The identity is the business number's
nine-digit root, read from the file: not held, not rejected, read one way
(two program accounts count as two ways) and well formed. Statements that
print no business number at all go by name alone (#1051, owner 19 Nov): onto
exactly one company whose name is the same word for word past whole
legal-form words, as `attached_by_name` (set by AUTO_ATTACHED; the company box
says "Attached to company by name"). A match that needs a glued legal form cut
or words joined ("Starcorp" and "Star Inc") counts as a typo away. No such
company waits `no_company_by_name` (`similar_name` when one is a typo away);
two, or one beside another a typo away (one misread digit of a numbered
company), wait `several_by_name`. A name alone never makes a company, and a number held,
unreadable or read two ways still waits. T2 has no name path. The match
names are compared as the company box compares them (legal-form words left
out, a typo allowed), and an empty company name counts as empty. A link fills
through the advisor's own `fillCompany`: it never renames the company or
replaces its number, and the year end only moves forward. A new company's id
comes from the root, and the business number's unique index stops a second
company with the same number. The company step makes or links no person; a
T2's shareholders do, after it (see "One profile per person").

A new family is a settings line. A new kind of record is a subject adapter
(`SubjectAdapter` in the engine; the person one is `person-subject.ts`)
registered in `entries.ts`. `clientSetBy` on the document says who set the
link: `ADVISOR` (the confirm routes), `AUTO_ATTACHED` or `AUTO_CREATED`. A link
changed any other way clears it, so the screen never says "automatically" for
a hand pick.

### One profile per person (#1152)

The product rule (21 Nov): a T1, a notice and a T2 make the person and the
company, and one person gets one profile, matched by name.

- **T1 and notice** (`oneProfileByName` on their lines, `decideOneProfile`).
  The SIN rule above comes first and is unchanged. When no person holds the
  SIN, or the file's SIN can't be told (no fingerprint, identification page not
  seen), the full name read is folded as `findPossibleDuplicates` folds it.
  Since the product rule of 24 Nov (again 4 Dec), a name alone never files onto
  an existing person: the one person of that name makes the file wait for the
  advisor (`name_only_match`); nobody of that name makes a new person. It also
  waits on two of that name, or one of that name beside
  another a word away (`several_by_name`: a dropped middle name would pick
  between them, as #1051), on the one of that name holding another SIN (`identity_differs`), on a date of birth
  both hold that differs (`birth_date_differs`), and on a name a word away
  (`similar_name`: a new person beside it would be a second profile). Several
  filers still wait: the name read may be either one's. A person made by name
  stores no fingerprint; a match by name never adds one. A new person's id
  comes from the name (`personNameIdentity`), so a T1, its notice and a T2 row
  of one new person read at once make one person.
- **T2 shareholders** (`shareholderPeople` on its line,
  `shareholder-people.ts`). After the company step, for a T2 on its company,
  each person row of the latest Schedule 50 that `linkedHolders` already links
  needs nothing: that link is the Corporate button. A person row nobody has
  gets a new person of that name, which the same rule then links, but only when
  the row clearly reads as a person (`readsAsPerson`): two to four words of
  letters, no trust, partnership, family, holding or legal-form word, no
  profession or trade word ("PC", "Dentistry", "Farms"), and no ending a legal
  form cut off, glued on or a letter off ("Lt", "Lid"). Any
  other row waits (`not_clearly_person`). A row also waits when its name is not
  sure, when two holders on the return share it, when two people have it, or
  when one is a word away. A company row is never made into a company; it
  links only on its business number or one exact name. A READY T2 an advisor
  puts on a company (the confirm, or the Company field) has its owners read
  the same way, at that moment (#1165), or on its READY turn when it was
  picked while reading (#1168); the step's own pick is read in its run.
- **Re-check** (`POST /recheck-attach`, `recheck-attach.ts`). The same engine,
  for documents already READY with no person: a T2 already on its company has
  only its owners read again and keeps its code. A document taken off its
  client by hand is left out unless named: the step never unlinks, so a link
  gone is marked `skipped:unlinked_by_hand` when it goes (cleared when an
  advisor links it again), and one the step once
  linked (or whose company an advisor picked) that has no company now is left
  out too; a T2 the step put on its company stays in. Fifty a call; `next` is the cursor for the next fifty. A dry run (the default) says
  what each would do, with the writes it would send, and changes nothing; each
  document is judged on the records as they stand, so two files of one new
  person both say "created". A real run takes named document ids only (up to
  50). The caller must be one who may make a person and a company by hand; the
  list is read as the caller.

Nothing here merges two profiles, overwrites a value a profile holds (only
empty fields fill), or shows a SIN. Logs and answers carry codes and ids only.

### Family ties from a T1 (#1059)

When a read T1 (status `READY`) has its person, `suggest-family-ties-on-update`
makes a SUGGESTED family tie for the spouse and each dependant it names
(`src/family-ties/suggest-ties.ts`). It reads the lines whose printed label
says first name, last name, name or date of birth. Whose line it is comes from
the T1 itself:

- the label, when it names the spouse ("spouse", "common-law partner",
  "conjoint") or a dependant ("dependant", "personne à charge", "child");
- otherwise the nearest heading printed above the field in its column, found
  in the page's stored masked words ("Information about your spouse or
  common-law partner", "Details of eligible dependants"). A heading opening
  another part of the form ("Residence information") ends the section, so a
  field under it names no one. Any other line, or two headings a wide gap
  apart on one line ("Client information      Spouse information"), counts
  only by its words over the field's own column: a "Taxpayer   Spouse" header
  across two columns names no one over the taxpayer's. A label in the filer's
  words ("Enter your first name") is never a relative's.

The words are read in memory only, for the pages that need them; nothing from
them is stored or logged. A heading naming both a spouse and dependants, two
different spouse names, a business's name ("employer"), a value with a digit,
or a label about a SIN suggest nothing, so a SIN is never read, stored, shown
or matched. A birth date is taken only year first ("2015-03-12",
"20150312"), from the dependant's own row, or the only one under its heading.

A tie links its relative only when exactly one other person has the same
folded name; otherwise it carries the name and waits. A document suggests one
spouse at most and each dependant once, whatever became of the first, so a
suggestion answered Not right never comes back from that document: a tie keeps
the ids of the values its name came from (`sourceFactIds`), and a re-read of
those values, or a dependant's name one letter away from one answered Not
right, stays answered. Nothing is suggested beside a tie that already joins the
two people, and never a name that could be the filer's. A read name is the
filer's when it holds their first name and either shares a part of their last
name or holds no other part, ignoring order, punctuation, case, accents and
one-letter initials, with each part of a hyphenated name counted ("Maya E",
"Lindqvist, Maya", "Maya Lindqvist-Berg" are all Maya Lindqvist). It is
compared with the client record's name and with each name this T1 prints in a
field naming no one else (a whole name tries its first and its last word as
the first name). With no name of theirs to compare, or a read name of initials
only, nothing is suggested: a missed suggestion costs a click, a duplicate
client more.

The person page's "Family and links" lists each suggestion: "<name>, spouse
or partner" (and ", born <date>" when one was printed), "Suggested from
<document>" under it, with Confirm and Not right. Both call
`POST /family-tie {tieId, action: "confirm" | "not_right"}`, which reads and
writes with the caller's own token, so Twenty's role rules decide who may.
Confirm uses `confirmTie`; when no person has the name, it makes one from the
name (the last word as the last name) and the printed birth date, and only on
that click. Not right uses `undoTie`, so the row stays as history. A CRA T1 prints the spouse's
first name only, so most suggestions carry a first name; a dependant's name is
printed on few returns.

### The copy on the client's Files tab (#676)

Once a document has its person or company (by hand, by a confirm or
automatically), `file-onto-client-on-update` puts a copy of its original
upload, exactly as stored, on that client's Files tab. The copy is an
attachment named by the document's title once it has one, with the stored
file's extension ("T1 2024.pdf", "Notice of assessment 2023.pdf"), and until
then by the stored file's own name. Both names pass `storedFileName` (a name
holding a SIN becomes "Document" with its extension, such as "Document.pdf"),
and neither takes a value read from the document besides the title's year.
When the title comes or changes later, the copy is renamed, only while it
still has the name the app last gave it (`nameFromApp` on the attachment, or
the stored file's screened name on a copy made before that field); a copy a
person renamed or deleted keeps its name. A rename that fails never stops the
copy moving or coming off its client: the run logs `rename_failed` with the
error class, and the next run tries the rename again. Two copies with one title
on one client share the shown name and keep their own ids (#1070).
Its category comes from `categories/category-settings.json` through
`documentCategoryFor`: the family decides (a T2 is Corporate, a T1 or a notice
is Tax), and a document with no known family falls back to its sorter label
(`insurance.policy_life` is Insurance) only when the sorter was sure it is a
kind we don't read (`familyReason` NOT_SUPPORTED). An unsure, mixed or
checklist label is a guess, so the copy stays Uncategorised. A missing
category record is made by its fixed id, unless the workspace already has a
category of that name (case and outer spaces aside): that one is used, and a
deleted one of that name is respected like a deleted fixed one. A family or label that comes
later fills an empty category. A copy filed from a sorter label records that
category in `categoryFromLabel`; when a person later picks a family, the copy is
filed again by the family, only while it still sits in that category (CR-1 on
#1076). Any other category already set, by a person or by a family, is never
changed. A family in the settings file that the document cannot carry is
refused when the file loads. A new category is an entry in the settings file,
with no code change.

### A document's title and year (#1075)

Once reading ends (READY or FAILED), `document-title-on-document-update` writes
`title` and `year` onto the document: the settings file's words for its family
(or a sure sorter label, as above), then the year, such as "T1 2024" or
"T2 2024". The year is main's `documentYear` (`fact-year/fact-year.ts`): only an
approved, sealed year answer counts, a tax year first, a date's year (a T2's
tax year end) only when no tax year reads, none when two years differ. A
pending answer gives no year, so a new T1 is "T1" until its year is approved.
Every year answer is read, page by page; past 500, or when a page can't be
followed, no year is given. `document-title-on-fact-update` writes them again
when a year answer or its review seal changes. `title` is in search.
Documents read before #1075 are not backfilled.

The copy's id is a version 5 id from the app's namespace and the document id
(`client-files/client-file-id.ts`), so a second run finds it and does nothing,
and a copy a person deleted is never filed again. After a hard destroy the id
is free, so a later run would file it again. The copy follows the link: a
document moved to another client moves its copy there (`moved_client`), and an
unlinked one takes its copy off every client (`unfiled`), without deleting it.
A copy a person deleted stays deleted; on a move or an unlink its targets are
cleared, so a restore can't put it back on the old client. The link is read
again before the upload, before the create and after every write (create, move,
clear). A change means the decision is made again (at most three times, then
`link_unsettled`), so whichever run writes last leaves the copy on the
document's client. A create that clashes on the copy's id is decided again from
the copy that stands. Nothing back-fills documents linked before this deploy. The step never
writes the document: any failure logs only its step and the error's class, and
the next run tries again. The original is not redacted; it is the file "Open
original PDF" already shows.

## Reviewing values

A record-page widget on an Extracted document lists its values: held ones
first under "Check these first", the rest under "Values".

- **Approve, Edit, Reject** act on the selected value. Edit keeps what was
  read; Reject asks why.
- **Approve N ready** approves every undecided value that isn't held. Held
  values are always decided one at a time.
- **One row per line (#891).** A value another page prints for the same line
  (stored as `<line>.on_<page kind>`) has no row of its own. With the same
  amount it folds under the line's row as evidence, page named, and is
  approved with the row. With a different amount the row is held and both
  pages are named; the differing copy is never approved with the row. A line
  with only copies and no answer still shows, held. A copy left undecided
  after its line's row was decided gets a row of its own, held, so it is
  never unseen. Stored facts do not change: the pane and the review route
  work the hold out the same way from every value of the document, decided
  ones included (`src/review/line-rows.ts`), so Approve N ready never takes
  a value the screen shows held.
- Keys while the list has focus: ↑ ↓ move, A approve, E or Enter edit,
  R reject. Escape closes the editor.

The server stamps who and when from the signed-in person, never from the
request. Only a person whose role can update every Extracted fact, including
its status, edited value and reject reason, may decide; anyone else is refused.
It writes the decision with the app's token and seals it with the
review seal key. A guard runs on every fact update. It re-stamps a person's
own edit in the CRM, and it clears a stamp written without a valid, newer
seal (an API key, or an old seal copied back). A write with no person behind
it can't lower the round; the guard writes the highest round back.

The guard runs once per write and is never retried, so a run that fails leaves a
forged stamp in place. Every server reader that treats a value as reviewed
therefore checks the seal itself, with `isSealedDecision()` from
`src/review/review-seal.ts`: the chat's client values, the company values read
from a T2, and the tax year that files a document's values (#750). The guard
uses the same check. Without the key, none of them counts a value as reviewed.
The Values tab runs in the browser, which holds no key, so it still shows a
stamped status as decided.

Known limits: two people deciding the same value at the same moment can
leave it unconfirmed, and it must be decided again. History shows the latest
decision and when the value was read.

### Figures on a profile (#1049)

A "Figures" tab on every Person and Company page shows that client's key
amounts, one column a year, newest first. A person gets their T1 lines 15000,
23600, 26000, 48400 and 48500 and their notices' assessed totals; a company
gets the fourteen money fields of its financial statements and T2 lines 300,
360, 700 and 770.

- **One engine, one settings entry a family.** `src/figures/figure-settings.json`
  lists each family's page, title and figures. To show a new family, add an
  entry; the engine and the screen stay as they are. A typo fails when the
  app loads, not as an empty block.
- **What shows.** A value an advisor approved (sealed by the review route,
  `isSealedDecision()`) shows with a check mark. A value read with no doubts
  and not yet reviewed shows without one. Anything else is held and never
  shown as a figure: its document is listed with "n to check" and a Review
  button. Two documents with different amounts for one year show "Differs".
  Turned-down values, lines found blank and the SIN are left out.
- **How it reads.** `POST /s/profile-figures` with `{subject, recordId}` reads
  as the signed-in member, with no new AI call and no new field. The seal
  needs the server's key, which is why the check runs in the route and not in
  the browser. The Person page shows only the tabs it lists (#678), so the
  tab's id is also in twenty-front's
  `PersonRecordPageVisibleTabUniversalIdentifiers.ts`.

### The document page

The app ships the Extracted document's own record page
(`src/page-layouts/document.page-layout.ts`): one tab with this widget, so a
document opens as the page and its answers side by side. Twenty shows an
app's record page over its default one, so the default's pinned Fields column
is not drawn. The Fields tab is in that file, commented out on the request
(11-22); un-comment it to bring the column back.

## Relations

- Person → many Extracted documents and many Extracted facts
- Extracted document → many Extracted facts; one Person; one attachment

## Upload widget

A dashboard widget for uploading files and creating extracted document records.

- Drag-and-drop drop zone and file picker (accepts any file type)
- List shows file name, size, and status: uploading, uploaded, or failed
- Failed rows show a short error reason and a Retry button
- On load, the list shows existing extractedDocument records (survives reload)
- Each uploaded file creates one extractedDocument record with status UPLOADED and the file in its attachment field

### Add to a dashboard

1. Open any dashboard
2. Click "New widget" → choose "Front component" → select "Upload widget"
3. Place the widget where you want it

## Intake safety

Any file is stored. Before anything processes it, the server checks the stored file:

| Check | Rejected with |
| --- | --- |
| No file, or more than one | `no_file` |
| The file store can't give the file or its size | `file_unreadable` |
| Over the size limit (default 50 MB) | `too_large` |
| 0 bytes | `empty` |
| The uploader's 11th file within 60 seconds (configurable) | `too_many_at_once` |
| On create, a `createdBy` or `createdAt` that doesn't match who sent it and when | none: the record is rewritten to the sender and the server's clock, then checked. The function logs `uploader_corrected`. |
| A HEIC photo by its bytes, whatever its name says (#515) | `heic_not_supported`, with "Save or share it as a JPEG and upload it again." No HEIC decoder is in this app: the one Python option bundles LGPL and GPL code, which the licence rule bars until the owner decides. |
| Not a PDF, JPEG or PNG by its bytes (an archive, a program, anything else) | `unsupported_type` |
| A name that claims another type (a PNG named `.pdf`) | `type_mismatch` |
| A picture whose size isn't in its header, or over 50 megapixels | `image_size_unreadable`, `image_too_large` |
| A PDF that pdf.js can't open (damaged) | `pdf_unreadable` |
| A PDF that needs a password to open (#515) | `pdf_needs_password`, with "Remove the password and upload it again." |
| A PDF over the page limit (default 300) | `too_many_pages` |
| The virus scanner flags it (no scanner is connected yet) | `scanner_rejected` |

- **`uploader_corrected` can mean "the check ran late", not only "forged"** (#556). The create check judges `createdAt` against the function's own clock when the check runs (5 s forward skew allowed, `CLOCK_SKEW_MS`, none backward), because Twenty gives the function no time set at create: the event carries the stored record (whose `createdAt` a client can set, #514), its actor and ids, and the run's context carries no time either. If the trigger queue falls a full cap window (60 s by default) or more behind, an honest upload is rewritten too: its `createdAt` moves to the check time, its uploader shows as "Uploader corrected", and the line is logged. Several honest uploads moved that way can also land in one window and be refused as `too_many_at_once`. The uploader and file are still the sender's; only the time is the check's.

- **The type comes from the file's bytes, never its name.** Only the first 256 KB are read, and an archive is never unpacked. A PDF is read whole (it is already under the size limit) so pdf.js can count its pages, with eval, fonts and rendering off.
- **`mayProcess` (`src/intake/may-process.ts`) is the one gate a processing job must pass.** It re-runs every check on the file stored now and trusts no stored status or verdict, because any workspace user can obtain this app's token.
- **The `check-document-on-create` and `check-document-on-update` logic functions show the verdict.** They set `status` to REJECTED and `failureReason` to the plain reason, and they put an edited verdict back. Every Twenty call they make (loading the document, putting the server's uploader back, counting the uploader's documents, the status write) acts as the app, never as the person who started them (#729), so a member's upload gets the same check as an admin's. The status write therefore shows the app, not the member, as the record's last updater.
- **The `read-document-on-create` logic function reads a new document** (#520, ADR 0002 item 7). It runs `mayProcess` again, claims the document, stores its redacted pages, then OCRs each shown page into a words file in `pageWords`. A page OCR can't read, or whose answer still shows a SIN, goes in `ocrFailedPages`; a page Mistral read a SIN on loses its picture and joins `refusedPages`. At the spend cap the document waits as `WAITING_FOR_BUDGET`; with no page read it fails; a document too long for one run pauses and is read on by a later run (#788, next point); otherwise it stays PROCESSING for the extraction step. With no reader set up it leaves the document UPLOADED. Every Twenty call it makes (the check, the claim, each status write, each page and words file) acts as the app, never as the uploader (#725): the uploader's token is allowed only what both roles allow, so a member's upload was read differently from an admin's. The app's role carries the Upload file flag for the files (#700). The claim stamps `claimedAt`. A run Twenty stops at 300 s leaves its document PROCESSING (#571). The trigger fires only on create, and a run Twenty stopped wrote no pause, so no later run comes for it: the `unstick-documents` sweep below takes one whose pages were never read once its stamp is over 10 minutes old and that is not paused (one update, so of two sweeps one wins), and fails it with "Reading this document stopped before it finished." It reads and sends nothing: the stopped run may have paid for a page it never saved, or withdrawn a page's picture for a SIN.
- **A long document is read over several runs** (#788). Nothing fails for its length up to the 60-page limit below. A run reads the first page alone (the reader's answer gives the page count), then ranges of four pages. For each range, in this order: the reader masks it, its pictures are stored and named in `pageImages` (`refusedPages` for a page with no picture), the filer's fingerprint is updated, and each shown page goes to OCR with its words file saved before the next page is sent. So what is stored is always whole ranges from page 1, and a page's picture is named only after its own masking. A run starts no range once 150 s have passed (a range of four waits at most 80 s for the reader) and sends no page to OCR after 240 s; it then writes `readingPausedAt` as its last write and stays PROCESSING. That write fires `continue-reading-on-pause`, which takes the document by one update (PROCESSING, not read, paused: it stamps `claimedAt` and clears the pause, so of two runs one reads) and goes on at the page after the last one answered. A page sent to OCR is never sent again and no picture is stored twice; a page a run stored but had no time to send is put through the local reader again for its words (free), then sent once. If that event is lost, `read-dropped-uploads` goes on with a reading paused over 2 minutes, before anything else, as its one reading of the tick. A real stop still ends clearly: the reader down fails the document with the reader's sentence (also when it is down for a stored page that waits to be sent, with no throw), the cap makes it wait as `WAITING_FOR_BUDGET` and `resume-budget-waits` goes on through the same loop, and a run Twenty stopped after its claim is failed by the sweep as before. `pagesReadAt` is written only by the run that reads the last page, so a half-read document never shows as read, and the pane says "13 of 50 pages read so far" until then. The filer's choice so far is kept in `sinFingerprint` across runs (see SIN fingerprint below), and the last run stores what it ends as. Earlier ranges of a document that fails later stay stored and paid. Two limits keep a reading from staying "reading" for good. Each run that goes on after a pause is counted in `readingRuns`; past 120 (twice the sixty runs that sixty pages take at one page a run) the document is failed with "This document took too long to read, so reading was stopped. Upload it again." before the reader or OCR is asked. And a pause nothing went on with for 30 minutes (its event lost and no `read-dropped-uploads` tick, which runs every five) is failed by `unstick-documents` with one guarded update and the "stopped before it finished" sentence, so a run that takes it first wins. A budget resume is not counted. A person can pick a family while a reading is paused. One picked as a family with no schema (`src/extract/no-schema-family.ts`) is not read on (#643 item 1): the run that would go on fails it first, by one update only while it is still paused, with "We can’t read this kind of document yet. It’s saved. Check its values by hand.", and the claim itself never takes one, so no more pages are paid for. A pick made while a run is working takes effect at that run's pause, or at the end of the reading as before.
- **The `unstick-documents` logic function fails stuck documents** (#571). Nothing starts a later run on its own, so every five minutes (a cron trigger) it lists up to 25 documents in that state, takes each stale claim by the same one update, and fails it the same way; a read run or a second sweep that loses the update leaves it alone. It reads nothing, calls no reader and writes no spend entry, and it logs counts only. A stuck document is failed 10 to 15 minutes after its claim. A values run Twenty stopped at 300 s is failed the same way (#643): its claim stamps `claimedAt`, and a document still PROCESSING with pages read and a values run set 10 minutes after that is failed by one update, saying its values stopped and to upload it again. It is never run again: its model send may have been billed, and that spend entry stays reserved (#694, ruling (a)). Reads and values runs share the 25. A values claim made before #643 keeps its reading's older stamp, so a values run stuck before this change is failed too (one read before #571 has no stamp and is left alone). A read document whose values trigger Twenty dropped over its per-minute job limit (#746) is never claimed: past a 10-minute grace from `pagesReadAt` (a delayed trigger runs well inside it), with a family that has a schema and no values run on it, the sweep starts that values run itself, the oldest first and one a tick, through the trigger's own claim, so a run that holds it or takes it first wins and the sweep moves on; the run then goes through the same gate, cap and model check. Nothing is started while no model is set, and a document waiting for budget, of no picked or no-schema family, or held by a run is left alone. For that run the function may take up to 300 s, and the values send stops by its own 240 s deadline. A read document whose sort trigger was dropped, or threw at its claim (#749), stays UNKNOWN with no sentence: past the same 10-minute grace from `pagesReadAt`, never sorted (`classifiedAt` empty), no family picked and no values run on it, the sweep sorts it, one a tick and before the values pass, through the sort's own claim, so of the sweep and a late trigger one sorts. The rules cost nothing and read only the stored words, so it is sorted rather than given a note: it gets its family, or the hold and sentence the trigger would have written. An error moves on to the next document. The trigger fires only on a server whose `cron:trigger:start-cron-trigger` job is registered (`cron:register:all`).
- **The `resume-budget-waits` logic function resumes documents the monthly cap stopped** (#635). Every five minutes (a cron trigger), if this month has room under the cap for the least call a resumed step reserves (a page for a reading, the chat floor for a values run, so a few cents left over never claim and put back a document every tick), it takes the oldest document waiting for budget (`WAITING_FOR_BUDGET`, by `createdAt`) and resumes it at the step that stopped. The month and the cap are read where a reserve reads them: `monthOf` on the server's clock, in UTC, and `WEALFLOW_MONTHLY_AI_CAP_USD` on every check, so a new month or a raised cap is room again. With no `pagesReadAt` its reading stopped: one update moves it back to PROCESSING (only while it waits, so of two runs one reads) and stamps `claimedAt`; the reader is asked again for the pages no run has sent, for their words (by page range, at most four pages a request, so a refused page between them never widens one), and only those go to OCR. A page with a words file, an OCR failure or a withdrawn picture was sent once and is never sent again, and no picture is stored again. With `pagesReadAt` its values run stopped: one update moves it to PROCESSING and claims it for a values run, which reads the stored words, so nothing is read off the pages again. The family is the one on the record now, so a family a person picked while it waited is the one read; one put back to UNKNOWN goes back to PROCESSING unclaimed, for the next pick. One picked as a family with no schema (`src/extract/no-schema-family.ts`) is never read: it is failed while it still waits, read or not, with the sentence the extract trigger gives, so the unstick sweep (which takes PROCESSING ones) never meets it. A run that meets the cap again waits again, in its place. One paid run a tick; it logs counts only.
- **The `read-dropped-uploads` logic function reads a document whose reading job never ran** (#749). Twenty retries a logic function only when it throws `RetryableLogicFunctionError`, which the app never throws, so a reading job dropped over Twenty's per-minute job limit, or one whose check threw before its claim, leaves the document UPLOADED with no message. Every five minutes (a cron trigger), with a reader set up, it lists up to five documents still UPLOADED, never claimed (`claimedAt` empty) and never read, created over 10 minutes ago, oldest first, and runs the trigger's own reading on the first it can: the same `mayProcess` check, judged on the stored record as a later check is, then the trigger's claim (UPLOADED to PROCESSING, one update, so of the sweep and a late trigger, or two sweeps, one reads), then the same pages, OCR, cap and deadlines. One that fails the check is set REJECTED with the check's sentence, and one whose check threw is failed with "Something went wrong while reading this document. Upload it again.", each by one update only while it is still UPLOADED and unclaimed, so it is never tried again and never blocks another. One reading a tick, and none started after the tick's first 5 s, so its OCR, which stops 280 s after the reading starts, ends inside Twenty's 300 s. A document read once has `claimedAt` set, so it is never read from the start again, whatever its status says (a paused one goes on from its stored pages, #788, above); a file put in place of a rejected one goes back to UPLOADED, never claimed, and is read here. With no reader set up, nothing is listed. It logs counts only.
- **The sweeps that can start paid work take only documents created in the last day** (#756): the upload read, the sort pass (a sort leads to a paid values run) and the dropped-values pass each skip an older document, so an old upload, test file or document read before sorting existed is never read or sent to the model unasked; a person can still read it again by hand, and the bound is `PAID_SWEEP_MAX_AGE_MS` in `twenty-read-document.ts`.
- **Limits are workspace variables** (`INTAKE_MAX_FILE_BYTES`, `INTAKE_MAX_FILES_PER_WINDOW`, `INTAKE_FILES_WINDOW_SECONDS`, `INTAKE_MAX_PDF_PAGES`, `INTAKE_MAX_IMAGE_PIXELS`). An unset or malformed value falls back to the default. They are never per-person, because a person's value would override the workspace's.

## SIN gate

Every call to an outside OCR or AI service goes through `src/sin-gate/`. Nothing else in this app may reach the network.

```ts
const gated = gateRequest({ requestId, destination: 'mistral', path: '/v1/ocr', body, estimateUsd });
const response = await callOutside(gated);
```

- **Destinations**: a caller names a destination and a path, never a URL or a header. `destinations.ts` lists each place with its origin, its methods and paths, its auth and its body check. Today that is `mistral`: `https://api.us.mistral.ai` only, `POST /v1/ocr` and `POST /v1/chat/completions`. Its body check refuses a file id, a document URL, tools, streaming, any image that is not an inline PNG, and a model not on the list for the path. An OCR page goes inline as a Base64 PNG, never by URL or file. The gate runs the check, and the transport runs it again on the exact text it sends.

- **Masks**: every string in the body. A SIN becomes `***-***-***`.
- **Masks combs**: a SIN printed one digit or a few a box (`0 4 6 4 5 4 2 8 6`), also right after another short number and over a line break. A lone divider word between two pieces (`|`, `¦`, `-`, `/`: a box border or a dash between box groups) is stepped over and a mark stuck to a digit (`6-`, `(0`, `6)`, `#0`, `No.0`) is dropped, as main's `masking.py` does. A lone word of other marks between two boxes (`0 . 4 : 6`, `0 • 4`) is stepped over too, but is no box border (#754). Two long pieces count across such a divider, alone or stuck to a piece (`0464542 | 86`, `0464542| 86`). With none, they count after a SIN label up to eight words back whose number has not come yet (`SIN 0464 54286`, `SIN number:`, `Social insurance number (SIN)`, `SIN of the employee:`, also with the label on the line above; a number of three digits or more, or `***-***-***`, after the last label is its own number; a footnote or a person's number such as `SIN¹`, `SIN (1)` or `SIN of spouse 2:` is not). On a page they also count when the gap between them is no column break (at most twice the line's normal word gap, main's column rule) and no money is beside them or stuck on (`$0464 54286`: main's money rule; a label still wins). Text has no gaps, and there a T1's line code and a whole-dollar amount have that shape, so in text a bare `0464 54286` is left (#572, #744; `node scripts/probe-false-masks.ts` counts both). One word of nine single digits joined by marks (`0.4.6.4.5.4.2.8.6`, `0·4·6·…`) is a comb on its own, whatever the mark (`0◦4◦6…`, `0&#4&#6…`, #754), and a box that starts with `&#` (`&#0 4 6 …`, also encoded again as `&amp;#0`) keeps its digit, as the picture prints it. Left on purpose (#754): nine digits in one word as two uneven groups (`0464·54286`; a US ZIP+4 has that shape), wrapped pieces with two unrelated lines between (main reads none between), and a letter between groups (`&nbspx` prints an `x`). Text is also read as a page's words, one line a text line, so a text body and an OCR answer meet every shape a page does (`node scripts/probe-sin-shapes.ts` runs each through all three). Every nine-digit window of short numbers is checked, from every start, and windows that overlap are masked as one, so a number printed just before a comb (`1000005 0 4 6 ...`) can't take the comb's first boxes and leave the rest showing; a run of small numbers can lose one to the token, and a number beside a comb can go with it; `over-mask.test.ts` counts how often on synthetic rows.
- **Refuses**: anything it must not change. That is a destination, method or path not on the list; a body the destination's check refuses; a SIN left in a body key, a JSON number or the request id; a SIN still there after masking; and an encoded image or file the page redactor did not clear, as a data URL or as bare Base64. A refusal throws `SinGateRefusedError` and sends nothing.
- **Pages**: a page picture leaves only as `redactPage(...).dataUrl`, passed as a body string of its own. The redactor blacks out every word a SIN shows in (plain, as a comb, wrapped over up to three lines with at most one unrelated line between, each word read both as printed and as plain text: `<br>`, tags and entities decoded until nothing changes, at most 8 times, then every entity left, however many `amp;` layers deep, read as a space; decoding `&#` would eat digits the picture still shows), then reads the words still visible the same ways and refuses the page on any hit. Lines are read twice: by the reader's line ids, and by the rows the word boxes make (a word joins a row when its middle is in the band of the row's word nearest it, or the reverse: main's `assign_lines`), so a comb whose every box came with its own line id is still one row (#734). On a tilted photo the rows are read a third time, with the median slope between neighbouring words taken out; the upright rows are kept, since a steep stamp can set that slope for a flat comb (#770). A word any reading marks is blacked out. One slope is taken for the whole page, as main does, so a sharp fold or a strong wave can still split a comb where the paper's own slope is far from the page's median. A page with no words is refused: a scan has no text layer to find its SIN in. The gate passes a picture only if the redactor made it, byte for byte.
- **Auth header**: the one value the check skips, because a random key can hold a nine-digit run. `transport.ts` sets it from the destination's own entry (`mistral`: `Bearer` + the app's secret `MISTRAL_API_KEY` variable). A caller cannot pass a header at all. With the key unset or empty, a live call is refused before anything is reserved or sent; only a replay (below) runs without a key.
- **Reader batch size**: `WEALFLOW_READER_PAGES_PER_RANGE` sets 1 to 4 pages per request. The default is 1. Use this for dense scans that exceed the local reader deadline. Reading keeps completed pages and continues across runs. A timeout reports a temporary reader failure.
- **Spend cap**: `spend.ts` holds one monthly cap, `WEALFLOW_MONTHLY_AI_CAP_USD` (a WORKSPACE app variable, not secret, default 20), read on every call. A caller cannot pass its own ledger: `callOutside` forwards only the network. Each call is charged the larger of the caller's estimate and the route's floor in `destinations.ts` (never 0), so an estimate can raise the charge but never lower it. **The ledger is persisted, per month, and app-only**: one `aiSpendEntry` record per call, written with the app's own token; members can read entries but not create, edit or delete them. Before sending, the transport writes a RESERVED entry, then sums the month (UTC, by the server clock) in one aggregate query. The sum reads dates only, never the status SELECT (an app apply resets SELECT options) and never `createdAt` or `createdBy`: an entry counts until it has `releasedAt`. One with `sentAt` counts at any age, because a run killed after it sent may still be billed. One with no `sentAt` stops counting 10 minutes after `reservedAt`: its run was killed by then (every paid function times out at 300 s), and its money was never sent. A run never sends on its own reservation once it is over 5 minutes old, so nothing goes out on one that lapsed. Over the cap, the entry is RELEASED and the call throws `WaitingForBudgetError` and sends nothing, with one exception: if the month's sent spend alone leaves room for the call, the overflow is other runs' unsent reservations, so it waits a random 150 to 600 ms and tries once more with a fresh entry and sum. Of two runs at the edge, one is sent and the other waits; rarely, both wait. Just before the send the entry gets `sentAt`; if that write fails, the entry is released and nothing is sent. A release writes `releasedAt`, and a settle writes `sentAt` if the call had none. The sum is only safe on the primary database: keep `PG_DATABASE_REPLICA_URL` unset on the server that runs WealFlow, or a lagging replica can miss another run's entry. A 2xx answer settles the entry on Mistral's own usage when the answer carries it (#637): OCR `usage_info.pages_processed`, chat `usage.prompt_tokens` and `completion_tokens`, times the configured prices the caller gated with the request, each raised to Mistral's list price a unit (`MISTRAL_LIST_PRICES_USD` beside the floors) when it is lower, so a price set too low cannot count a call under Mistral's bill. The OCR and chat callers reserve at the same raised prices, so the charge and the settle are priced alike. The OCR list price is the highest current page rate, because `mistral-ocr-latest` is an alias that can move to a dearer model. The settled amount counts in full in the month's sum, above the charge too: nothing clips it to the reservation. With no usage, a malformed one, or an OCR count under the one page sent, it settles at the charge. A figure past twice the charge is not about this call, so it settles at the charge. Settling at the charge logs `spend_settled_on_charge`, with the entry id and a code only. A gateway 502 or 504 is kept RESERVED with its `sentAt`, like a send cut off: the work behind the gateway may have been done and billed. It logs `spend_kept_reserved`. Any other answer releases it: Mistral answered itself, and neither our code nor Mistral's docs we hold say a refused call is billed, so this keeps #561's rule. A send that throws after it left (a timeout, a reset) is not released: it may be billed, so it stays RESERVED with its `sentAt` and keeps counting. A ledger read or write that fails before the send refuses the call; one that fails after it keeps the answer (the money is spent), leaves the entry RESERVED so the cap still counts it, and logs `spend_ledger_write_failed` with the destination, the entry id and the error's class only. A replay costs nothing and writes no entries.
- **Replay**: `replayNetwork(recordings)` answers keyless tests and demos from recorded responses, each once and in order, and refuses anything it has no recording for. `loadRecording(destination, path, name)` reads `fixtures/<destination>/<path>/<name>.json`. A recording comes only from a synthetic document, on a run the owner pays for.
- **Sends**: only a request the gate made. `callOutside` checks this, then `transport.ts` checks the destination and the exact outgoing text once more. `transport.ts` is the only module with network access, and `gate.ts` is its only importer.
- **Logs**: one line per request: `{event, requestId, textRunsMasked, combRunsMasked, pages, refused}`. It never holds a value.

What the page check cannot see: anything drawn in the picture that is not in its word layer (a handwritten or pictured SIN). Only the words it is given are read.

The SIN rule is a port of WealFlow main's `pipeline/masking.py` (`sin_spans`, `assert_masked`):

- three groups of three digits, up to three marks between groups; any run of white space counts as one mark;
- look-alike letters (`O`, `I`, `l`, `|`, `S`, `B`), Unicode digits and dashes;
- a Luhn check.

It is not a SIN if:

- it is followed by a business number's program code (`RT0001`);
- it is part of a comma number;
- it is split and has money in its gaps or beside it.

A SIN label before the number wins over every exception. Beyond main's labels, the gate also reads `S.I.N`, `N° d’assurance sociale`, `Soc. Ins. No.` and `Social insurance` (#744), and `S. I. N.`, `S I N`, `Soc.Ins.No.` and `Soc Ins No` (#754).

`bypass.test.ts` fails if any other file uses `fetch`, a Node network module, an HTTP client, an AI or OCR SDK, or a Twenty agent or skill (Twenty would run those through its own model, outside this gate), or imports `transport.ts`. It reads source text, so a name built at run time is out of its sight; `gate.test.ts` covers what reaches the network at run time.

Tests: `yarn test` (Node's built-in runner, no extra dependency). Synthetic SINs only, never a real one.

### Mistral key

`MISTRAL_API_KEY` is a secret WORKSPACE app variable (#639). The owner types it
in Settings → Applications → WealFlow Documents; Twenty stores it encrypted and
hands it, decrypted, to the app's functions only.

Never set `MISTRAL_API_KEY` in the Twenty server's environment:

- **The app would not see it.** Twenty's LOCAL function runner passes a
  function only a short list of the server's variables (`PATH`, `HOME`, locale,
  proxy and certificate settings) plus the app's own variables.
- **Twenty itself would use it.** `MISTRAL_API_KEY` is also one of Twenty's own
  settings (`config-variables.ts`, group LLM). Set, it turns on Twenty's
  built-in Mistral provider (`ai-providers.json`, through `@ai-sdk/mistral` at
  its default endpoint, not the US one), and Twenty's own AI features, such as
  AI chat and agents, can then send workspace data to Mistral with no SIN gate.

An answer or an error that repeats the key has it replaced by `[key removed]`
before anything logs, stores or throws it (`transport.ts`).

## Page reader

`readPages({ requestId, file, firstPage, lastPage })` asks the local page reader (WealFlow main's `pages_helper.py`) for up to 4 pages at a time. It is the one call that carries a document's own bytes, and only to that reader.

- **Where**: one Unix socket on this machine. `WEALFLOW_READER_SOCKET` is its absolute path, at most 103 bytes, with no `.` or `..`. `WEALFLOW_READER_SECRET` is at least 32 bytes and marked secret. Both are WORKSPACE variables, so no person's own value can override them.
- **Proof first**: the app sends 32 random bytes, and the reader answers HMAC-SHA256 of them under the shared secret. The file is sent only on a match, so a socket swapped in at the path gets a nonce and nothing else.
- **Caps**: every frame's length is checked against its cap before any of it is read, and the whole answer has a ceiling. Pictures are read by `strict-png.ts`: intake's size rule first, then an inflate capped at exactly that size, in the one form the reader writes.
- **Redacted twice**: each page is blacked out again here on the reader's masked words and on every SIN word this app finds, then the after-check runs. A page that fails any check is refused alone and listed in `refusedPages`.
- **Why a page was refused** (`refusedPageReasons`, #977): one short text per reason, `page stage code shape`, at most six a page. The stage is where it was refused: `reader` (the page reader), `gate` (this app's checks on the reader's answer), `answer` (the text Mistral read back held a run that was masked) or `page` (the page's words and text, read together, held a run). The code names the check and the view, in letters only. The shape is a picture of the run: `d` a digit, `a` a letter, `_` a space, `|` a bar, `.` a mark, `/` a line end. In a masked run a letter is drawn as `d` too: there it was a digit read as a look-alike letter. Never a digit and never a word of the page; a text off that alphabet is not stored (`src/sin-gate/refusal-reason.ts`). No check is changed by this: the same pages are refused. Review's sentence for the page says where it was refused: "Page N was left out because … None of its values are here. Check that page in the original file."
- **Not independent on pixels**: both passes read the same words. A SIN the reader's OCR never read in the picture is missed by both.
- **Same user, native**: the demo runs Twenty and the reader as the same OS user, without Docker. In Docker the socket's folder needs a bind mount and a matching user id.
- **SIN fingerprint** (#671): when the reader holds a fingerprint key, it sends, for each whole SIN it masked (nine digits, check digit good), a keyed hash of it with the key's id, as letters only. The app never holds that key, so it can neither make nor reverse one. The fingerprint is kept apart from the words and never reaches the words file, OCR or a log. A strict shape check refuses the whole answer if a fingerprint is malformed or sits on an unmasked word. The document's `sinFingerprint` gets the filer's: a SIN labelled for a spouse, partner, dependant or child (on its line or the two above) is not the filer's. The filer comes from the form's own identification page, found by the family marks (#1048): a T1's page 1 (its foot prints the 5000-R code with "Page 1 of n") or a notice's page with its title. That page decides wherever it sits, so a summary page before it that prints the spouse's SIN never does; two identification pages with different filers choose none. On that page a SIN under another person's heading is never the filer's, even alone; such a page, a T1 page 1 with no SIN, or a refused page that the next page proves a page 1 (it prints page 2 of the form) means the file waits, so a second return's page 1 never chooses for the first (CR-2 on #1050). A file with no such page keeps the first page rule: the first page with an unlabelled SIN decides, and two unlabelled SINs on it choose none. While reading goes on, that choice is stored behind a `first:` prefix (`first+marks:` once a T1's numbered code was seen), so it reads as no fingerprint; the run that ends stores it bare, or `filer_page_not_seen` when the filer's page may be one not seen: a page refused or withdrawn at or before the deciding one, or a file that printed a T1's code whose identification page was refused, withdrawn or showed no SIN. Two filers end as `several`. The automatic attach waits on these with `several_filers` or `filer_page_not_seen`. A later read whose fingerprints name no one filer (two unlabelled SINs, or only another person's) clears an earlier value; a read with no fingerprint at all, or with no seal key, keeps it, since the reader may be running without its key. The stored value is sealed to the document with `WEALFLOW_REVIEW_SEAL_KEY`, so a copy on another record counts as none. Without that key nothing is stored and reading goes on.
- **Limit**: a FILES field holds at most 60 files, so a document over 60 pages is refused (`too_many_pages_to_show`) before any page is stored or any spend is reserved. Page records of their own lift this later.

## Sorting documents

`classify-document-on-read` sets a document's family once its pages are read (#521). It starts on the same `pagesReadAt` write; its `documentFamily` write then starts `extract-document-on-read`.

- **Rules only**: main's classifier (`rules.py`, rules-v1.5) ported line for line in `src/classify`: no model, no network, $0. The phrase lists are generated from main and a test holds them to main's dump; a parity test holds every sort to main's own answer on the same made-up pages.
- **Claim**: one update-many sets `classifiedAt` only on a PROCESSING document with its pages read, never sorted, and no family picked. Of two deliveries of one event, one sorts.
- **Words**: the extractor's path, unchanged: every words file parsed whole, then the joined words checked for a SIN. Unreadable words or a SIN shown hold the document and nothing is sorted. Logs hold codes and counts only.
- **Family**: T1, NOA, T2 (a Schedule 50 alone too) and corporate financial statements. Every other sort, and the CRA account statement (#525), leaves it UNKNOWN. `classifierLabel` keeps main's full label; `familyConfidence` main's confidence.
- **Held for a person** (`familyReason`, labelled "Held for", the family left UNKNOWN): a checklist; two documents in one file, the page the second starts on in `familyMixedFromPage` (a later page that sorts alone, surely, to another family and names it in its title zone, the top 15% of the page; a T1 schedule, form or worksheet whose instructions mention a notice of assessment is not one, #817; a tax slip page in a T1 is part of the return, #927; in a file that sorts as a T2, a page that prints a T2 schedule’s CRA form number in its foot (the bottom 15%) as the CRA prints it, "T2 SCH n" or "T2 SCH55", then its E or F letter (followed by a space, "(" or the line's end, so "e.g." is never one) or a "(nn)" version code, is part of the T2, though Schedule 1 alone can sort as a statement; a "Schedule n" / "Annexe n" title alone, or "T2 SCH n" without its letter or code, or anywhere above the foot, is never enough, so a T1 schedule, a notice or a statements page behind a T2 still holds the file, #990 (known limits: a T2 schedule whose form number the reading missed, a cropped foot for example, holds the file as two documents, as before #990; a second document that itself prints a T2 SCH form number with its letter is taken as the T2’s; a statements page that sorts unsure is never a second document, as before); splitting it is #654); a sort under 0.5, which main calls unsure; a type this app does not read; a SIN shown; unreadable words; a failed sort.
- **A person's pick wins**: the sort is written only while the family is still UNKNOWN, so a family set after the claim is never overwritten.
- **A T1 package** (`t1PackageOf`, #927): a file is a T1 by its pages, not by where the return sits. It holds a return's own first page (a page that sorts alone, surely, as a T1 and names it in its title zone) and no page that starts another kind of document; slips, package pages and pages the sort is unsure of belong to it. Its confidence is that first page's own. This is asked before the whole-file sort is trusted, and only when the whole file is not surely something else, so a notice, a T2 or a bank statement file with a T1 page in it is still held as two documents. A second T1 return in the file is not seen.
- **A page that only names the return** (`isT1ReturnLookAlike`): an e-file form, a business statement, a schedule, a provincial form, a summary or a worksheet can print the return's name at its top. It is not the return's first page when its title zone also carries another form's own number, or the word schedule, summary, worksheet or electronic (English or French). A page that prints what only the return's first page prints (`printsT1FirstPage`: its first step's heading, or on older years the marital status, date of birth and province of residence labels together) is the first page whatever is stamped above its title. A file with a look-alike and no return goes down the whole-file sort, as before the package rule. The whole-file sort itself still takes such a page for a T1 when it is among the pages read first; that is older and not changed.
- **More than one T1 return in a file** (#933): held before reading, as two documents, with the second return's first page named and a sentence that gives both ways forward: "Second tax return on page N. Upload one file per person and year, or pick T1 if it's one return." The pick is left open on purpose: it is the way out when the hold is wrong. Two returns are two first pages that each start their own return (`startsItsOwnReturn`): the page prints the first step's heading itself, and its title zone carries no look-alike word and no other form's number. This is stricter than the first-page test, so a summary, an information page about the client or the spouse, an e-file form, a provincial form or a titled cover that repeats the identification labels or the heading is not taken for a second return. A titled page right behind another is the same return (a running header). The same return printed twice is held too: the sort reads no names and cannot tell a duplicate from a spouse. Missed, and read as one return: a return whose first page the reader got no title or no heading from; a return of an older year that prints the identification labels without that heading; a return whose first page is stamped with a look-alike word; a return directly in front of the next return's first page when it is one page long or prints its title on every page. The page named is where the run of titled pages starts, so it can be a titled cover right in front of the second return. The stored reason is the two-documents one; a document put back to "not picked" after a pick gets that reason's general sentence. With one return's first page read and the other's refused or missing (#995), the other pages must still fit that one return, held the same way from the first page that does not: a page carrying the first step on at its top (`carriesFirstStepOn`) anywhere but right after the read first page, or a page whose "Page k of n" with the return's form number puts it off its place counted from the read first page (`fitsOneReturn`'s placement), or gives another n. A mark the reader garbled is no sign here. A return printed with a slip between its pages 1 and 2 is held too, the safe side. Missed: a second return that prints no "Page k of n" and whose page 2 was refused or not read: no read word then tells it from the first.
- **A letter in front that mentions a notice**: held as two documents when another page sits between the letter and the return, because the whole file then sorts surely as a notice. Not changed in #934: letting one phrase through would also let a real notice or company return with one known phrase through, and the T1 read could then store a value from its pages.
- **A refused page** (#977): a refused page has no words, so a return whose first page was refused has no first page to sort by. The refused page stands in for it only when the page right after prints all three marks of a T1 return's second page (`isT1SecondPage`): the first step carried on at the top ("Step 1 … (continued)"), the return's form number (5xxx-R) at the bottom, and "Page 2 of" on one line at the bottom; the whole file holds exactly one such page, and no other page carries the first step on at its top, bottom marks or not (`carriesFirstStepOn`, CR-2 A3); the whole file, refused pages included, fits that one return (`fitsOneReturn`, CR-1 A2): every read page that prints the return's form number at the bottom is placed by its own "Page k of n", all with the same n and each on its place counted from the refused page, and no two refused pages sit side by side anywhere (a return's first and second page could be among them); and no other kind of document starts in the file. Then the file is a T1. Two such pages anywhere mean two returns, and the file is held; so does any return page off its place or whose number can't be read. A lone refused page (a slip) does not hold it. Otherwise a file the sort would hold as unsure or as two documents is held as unsure on the first refused page, the page kept in `familyMixedFromPage`, with "Page N couldn't be used, so we can't tell what this file is. Pick its document family." The sentence names a refused page only when the hold may come from it (#1103): the word scoring would have read it (fewer than five pages before it, and fewer than two of them with 100 words or more), it sits right before a T1's page 2, the printed codes start a second document on it, or the codes would sort the file without the refused pages. It names the first such page. Otherwise the hold is the same, no page is kept, and the sentence is the plain "We couldn’t tell what kind of document this is. Pick its document family." A file that sorts surely without the refused page sorts as before. Not seen: a second return whose first page was refused alone, whose page 2 prints no "Step 1 … (continued)" the reader got, and whose other pages print no return form number the reader got.
- **The forms' printed codes** (#1040; `src/classify/family-marks.ts`, settings in `src/extract/codes/family-marks.json`): only a file the word scoring would hold as unsure is looked at again. Each page is labelled from its foot (bottom 15%) and title zone alone: "T2 E (24)" with "Page 1 of 9", "T2 SCH 50 E (19)", "5000-R E (25)", a notice's title or "T451". A page with none, such as a cover letter, does not count. One family marked on its first page, or on two pages or more, and no other family marked: sorted as that family, confidence 1, `classifierLabel` `marks.<family>` with the page and mark that decided it. Two families marked, or two first pages of one family: held as two documents, from the second one's first marked page. T1 marks never sort a file alone (`sortsAlone` false): a T1 is sorted by its package rules above, which hold a file that may be two returns. A file held as two documents only because the whole was unsure (a later page sorts alone, by its title) is sorted the same way: a cover letter, then a T2 whose first page prints its title. Either way the marks never sort a file with a page, the first included, that sorts alone, surely, as another family and names it in its title (an e-file form before a notice); a T2's own schedule is the T2's (#990). With refused pages, the marks sort the file only when the form's own page numbers prove what each refused page is (the T1 rule from #977, made general): the next page prints the form code with "Page 2 of n", so the refused page is the form's first page; or the pages around it print "Page k" and "Page k+2" of one form. Between two marked pages with no page numbers, a refused page is the form's (CR-1 on #1041). Otherwise the file keeps the refused-page hold above: a refused page may hide a person's notice or return. No marks: held as before. A file the scoring sorted, a checklist, a T1 package and every other hold are never changed. To add a family or a mark, add an entry to the settings.
- **The sentence** (`familyNote`, `src/classify/family-note.ts`): one plain sentence per reason, written with the hold. Two documents in one names the page; a checklist and a type this app does not read name the families it reads (ruling 142).
- **Documents to sort**: a table view of the documents left UNKNOWN with a reason, unsure ones first (one sort only: a view sort has no position, so Twenty may apply a second one first). A person picks the document family in the row.
- **Recording the pick** (`record-family-pick`, rulings 74 and 137): any family change that does not set `familySource` in the same write is a person's, before or after the sort, so it sets `familySource` to PERSON and clears the sentence. Put back to UNKNOWN, or to no family ("No Document family"), even straight from a held UNKNOWN (ruling 147), the document is stored as UNKNOWN, matched as the sort matches it (ruling 145); null to UNKNOWN is no pick, as both mean not picked; a held one gets its sentence again from its reason and page and returns to Documents to sort (ruling 141); a family the rules set and a person puts back has no reason, so it gets no sentence and stays out of the view (nothing reads it until a person picks again). A pick after the budget stopped a read (WAITING_FOR_BUDGET) starts nothing at once; `resume-budget-waits` reads it under the family picked once the month has room (#635). Only the rules' write sets the source with the family, and `familySource` cannot be edited in the UI, so no seal is needed. A pick of T1, NOA, T2 or financial statements starts `extract-document-on-read` through the trigger it already has.
- **A pick of a family with no schema** (#643 item 1): the CRA account statement can be picked but has no schema in the pack (corporate financials have had one since #986) (`src/extract/no-schema-family.ts`, derived from the families and the pack, so a family that gets a schema leaves the list). On a read PROCESSING document with no values run, `extract-document-on-read` fails it with one guarded update: FAILED, with "We can’t read this kind of document yet. It’s saved. Check its values by hand." The reason code `no_schema_family` goes to the log only. The stuck-document sweep fails any such document the trigger missed, in what the reads and values runs leave of its batch, with no age wait (no run ever takes such a document), and the update checks the same filter again, so a family with a schema picked since is left alone.
- **Correcting that pick** (#742): a pick of T1, NOA, T2 or financial statements on a document failed with that sentence starts its values run again, the way a first pick does. `extract-document-on-read` moves it back to PROCESSING and claims it for the run in one guarded update (FAILED, that sentence, pages read, no values run), so of two quick picks or two deliveries only one restarts it, and a run Twenty stops is failed by the sweep like any other. The run then goes through the same gate and monthly cap. A document failed for any other reason keeps its failure, and a document a values run holds is left to that run. The log gets `no_schema_repick` and whether it restarted, nothing else.

## Reading values

`extract-document-on-read` reads a document's values once its pages are read (#522 the extractor and T2's Schedule 50, #523 T1, #524 the notice of assessment). The reading job's last write sets `pagesReadAt`; that update, or a later `documentFamily` update, starts it.

- **Claim**: one update-many sets `extractionRunId` only on a PROCESSING document with its pages read, a family in the schema pack and no run yet. Of two deliveries of one event, one gets the row; every later write is filtered on that run id.
- **Input**: only the words files, each word given an id (`w0`, `w1`, … over the whole document) and sent as `id:text`, one printed line a row, inside a `<document-TAG>` block with random letters for TAG. A T2 sends only its Schedule 50 pages (below), their ids from `w0`; with none, no call is made: its lines are read alone (T2 lines, below) when no page names Schedule 50, and otherwise the document fails with a plain reason. The words of every page read are checked for a SIN again joined (over words, lines, a comb and a page break) and the request goes through the SIN gate; a mask by the gate means nothing is sent and the document fails.
- **The gate's model list is code, on purpose** (#643 item 4): `MISTRAL_MODELS` in `src/sin-gate/destinations.ts`. Each model's list price sits beside it, so a model set from config alone could be counted under what Mistral bills. Changing `WEALFLOW_EXTRACT_MODEL` to a model not on the list is a code change with that model's list prices. Until then a values run fails before anything is reserved or sent, with its own sentence ("…isn’t one the app allows…", log reason `modelNotAllowed`), never the SIN refusal's. The OCR model and its list price a page are one line, `MISTRAL_OCR` in the same file: pinning a dated OCR model (an open decision) is that line, its dated name and its own page rate.
- **One call**: `WEALFLOW_EXTRACT_MODEL` (Mistral Small by default, and on the gate's list), JSON answer format, temperature 0. Tokens are estimated at two characters a token; over `WEALFLOW_EXTRACT_MAX_INPUT_TOKENS` the document fails and asks to be split. The words in and the longest answer out are reserved under the monthly cap first, priced from `MISTRAL_EXTRACT_USD_PER_MTOK_IN` and `_OUT`; unset prices or the cap mean WAITING_FOR_BUDGET.
- **Answer**: checked against the family's schema; one more try if it is not, then FAILED. A busy service gets two more tries.
- **Evidence**: each value cites word ids. A value citing a word that is not there, words on two pages, or text the words do not read as exactly (spacing and case aside, at most one leading label word, as main's `_reads_as`) is dropped and counted. A line's amount must sit on its code's own printed line. An amount read without its cents is kept but held (`holdReason`), so a person decides it alone. Amounts, years and dates are worked out again from the printed text. Page and box are the cited words'. A T1 line's name is `t1.line_<code>_<words before the code>`.
- **Notice of assessment** (main's `extract/noa.py`): the kind (read from the printed title, English or French, never taken from the model), tax year, name, the four income and refund amounts, the RRSP deduction limit, and every printed row with an amount. A row with a line number is `noa.line_<code>_<words before the code>`; one without is `noa.row_<its label>`. A row's amount must sit on its line number's printed line, or its label's; one that doesn't is dropped, and its row stays in the balance checks with no amount, so no row after it moves up (main's `_rows`). So does a row whose CR or DR is printed but fails its check (not on main): a balance check then holds only if neither sign explains the totals (#653), and past eight such rows the last balance is held unchecked. A balance check that needs an amount that wasn't read (a dropped amount, a row with no name, or no total payable) holds its balance unchecked rather than passing it. The result of the assessment printed on two rows, one directly under the other ("Total payable minus Total credits", then "Balance from this assessment"), is added once (#881): the two are known by their labels and order, never by which rows fit; when the two say two figures, with a CR or DR or not, both rows are held and so is the balance below them, whichever it fits; the same figure under any other label, or lower down, is added as every row is. A row the model repeats, its name and amount citing the same words, is counted once; two with one name citing different amounts both stay, the second a conflicting line. A row adds one reason to the dropped count. Its own checks, each a hold, never a change (`noa-rules.ts`, from main's `tax.py` and `validate.noa_rules`): a refund printed on a balance owing line; taxable income above net income; a total or taxable income, refund or limit below zero; a balance row that doesn't match total payable less total credits, or the rows carried above it (CR and DR, to a dollar); the limit when no tax year was read. The limit is next year's (`fileFactYears`); its printed row keeps the notice's year.
- **T2 Schedule 50** (main's `extract/t2_schedule_50.py`): its pages are found by main's `schedule_pages` (a title with most of the six line codes or the column heading, and a page after one that prints the codes); the rest of the return is never sent. The filer's name, business number and tax year-end are the company's (`COMPANY`); each answer row is a party (`PARTY`, `partyIndex` its place in the answer from 1, as main's `check_fields` numbers rows, so one holder's two classes are two parties): its name, percentage (main's `normalise.percent`), class (the model's, citing the percentage's words, as main) and line 200 number. "NR" on line 200 is no number. Not on main: a row's percentage and number must sit on its name's printed lines. A business number is kept only as the company field stores one, so one the SIN rule masked (its nine digits alone, as a SIN's) is unreadable; the SIN is never asked for.
- **T2 lines** (main's `extract/t2_rows.py`, `src/extract/t2-rows.ts`): every other page's printed line codes with an amount, read with no model by one rule for every line: its form from its own form number, never carried, or the page before's when it is that form's continuation page: nearly all its words that form's alone, with no year columns and no summary heading, and never across a Schedule 50 or a blank page (rule 1; ruling 125); a code is never a reference, a schedule's number, a rate, a year or a number in CRA's "Do not use this area" box (rule 2); its amount the first number after it, never a date, an answer or a rate, and a run of words only when it is exactly thousands groups (rule 3); its label the words before it (rule 4); a code off its form's list, printed twice on a page, or an amount read two ways is held for a person (rules 2, 3, 5); a SIN-shaped run is never read (rule 6). A checklist's schedule entry is read, never money: a fact `…_reference` with its text as printed, boxed on it; a date there is left empty and held (rule 7). Under a year header ("2025 2024", "Current year Previous year"), each amount is its own line, under its column's year; the header is never a row, and a page whose amounts land off its columns reads as with no header, its amounts held, since their year was not read, and so are the pages after it that carry its columns on, until one prints its own header, each in its own words (rule 8; rulings 118, 124, 130). An amount with one comma and three digits ("41,500") reads as thousands when the document prints an amount that proves comma thousands, or when its page's foot prints an English CRA form code with its year ("T2 E (24)", "T2 SCH 1 E (24)"; each foot mark's `language` in `src/extract/codes/family-marks.json`); a French code, no code, or any decimal comma in the document leaves it held as an ambiguous number (#1044). On a GIFI schedule (100, 101, 125) with no year header, once any line prints two amounts, or an amount and a dash, every amount on the page is held, since which year each is was not read; under a header, a line whose amounts, one or two, land in none of its columns is held too (#1044, CR-1 on #1045). An amount held because its columns were not read is given no year, never the return's; so is one amount under a header that fits none of its columns, on any form (#1047). A financial statement's note number is never an amount and never joined into one: a whole number of one or two digits right after the word Note or Notes that follows the line's code, or ending within a Note column's title printed on the column header beside another column's title, is skipped when an amount of its code follows it and held when none does; skipped on the word alone, it leaves a GIFI page's two-year hold in place; after a label printed after its code that ends in Note or Notes, it is never skipped, and held when alone; a year column's cell is never a note; on a form's page (not a GIFI schedule, which holds such a line already) with no note sign and no columns named, such a number followed by another amount of its code is held, neither taken (#1046, CR-1 on #1069). Unlike main, a blank page carries the columns on, and their trust with them (ruling 129). The return's tax year end is read from its line 061 (rule 9): alone, or the same as Schedule 50's, it takes the model's place; two that differ leave it empty and held; one printed but unread holds the model's. Each line is a company fact, `t2_schedule_50.<form>_line_<code>_<label>`, cited on its amount's words, its value only from them. Its year (`fileFactYears`): a printed year is the value's own, a column named in words follows the document's year (last year's: the year before), and no header means the document's. Last year's amount with no tax year end read is left empty and held; a blank column is no fact; the same name and year read on two pages holds the second. Last year's amount equal to this year's is stored beside it, though both years read empty until the return's year is approved (#1047). A line whose only number is printed as a code on its page (in the page's code column, or the code column its rows took), with every other number on its line code-shaped, is stored blank (`extractionState` `blank`, on its own code), not held; a number only near its code, a listed code, or one starting with a zero may be a real amount and keeps the hold, as does a yes or no line's number, a rate, or any other amount on the line. A code off its form's list is never left out: with any number beside it, code-shaped or not, it keeps its value and its hold (#1047, CR-1). A Schedule 50 that gives no shareholder adds one held, empty note saying so. A page with no form number of its own is a summary (rule 11): a line whose code, year and amount to the cent a form page prints too is dropped and counted, never a fact; any other is held. Lines are read after the Schedule 50 call; a failed call stores none. Read alone, they need no model, key or price. Not ported: checklist ticks (rule 10; words files carry no drawn shapes, #651); a Schedule 50 row's own year (#640).
- **T1 lines, by the AI or by rules** (#650; main's `extract/t1_rows.py`, `src/extract/t1-rows.ts`): the workspace setting `WEALFLOW_T1_LINES` says who reads a T1's lines. Set it in the app's settings **before** the T1 is uploaded: a document already read is never read again.
  - `ai` (unknown values fall back to `ai`): the AI reads them, as before.
  - `rules` (the default for new installs): the same one call reads the name, birth date and tax year; the lines come from fixed rules, with no AI: every printed 5-digit code with an amount and its cents, named by the words before it; a code off the CRA's list is held. On a page comparing two years, each amount is filed under the year printed over its column; this year's amount the return prints too, to the cent, is no fact, any other is held, and one under no column or on a page whose years can't be read is left empty and held. A birth date printed one digit a box whose last box is one digit, with any word of letters after it on its row, is held with its value shown, however it was read (#888): the next question's words can be read as the last box. A good date printed that way is held too.
  - A line that holds no money (#890; `src/extract/codes/t1-line-values.json`): line 48900 holds the EFILE number, a code, and eight more hold a choice, a yes or no, a count, or a box no CRA text explains. None is ever stored as an amount, by the rules or by the AI. What the page prints after the line's number is stored as text and held with a plain reason; only 48900 printed as five digits, alone, and shown the same by the second reading where there is one, is kept without a hold. Evidence: `node scripts/probe-not-money-lines.ts`.
  - `compare`: the same one call; the AI's facts are stored as with `ai`, and on each line code where the rules read it differently, or only the rules read it, the rules' reading is stored too, held, named "… read by the rules". A line printed twice counts once; last year's column is never compared. If the rules fail, the AI's facts are still stored and the log says `rulesFailed` with the fault's kind, never its words; with `rules`, the run fails.
  - Counts in the run log (`t1Lines`, under `rules` and `compare`), by line code: agreed, disagreed, only the rules, only the AI, held on each side, codes with last year's column, rows dropped for a SIN. Never a value, word, code or name. The rules run only after the whole document's SIN check, so a document that still shows a SIN stores nothing in every mode.
- **A T1's tax year comes from the page** (#978; `taxYearPlaces` in `src/extract/schema-pack.ts`): the return's first page prints its year at its top, as a bare four-digit word right after the form's "T1" mark, or right before or after the title "Income Tax and Benefit Return". That print is the tax year. Only the first page in the file whose top is the return's title gives prints: a later one may be another year's return or a two-year page. The AI's answer only picks between prints it agrees with; when it reads as a year that differs from the print, the print is stored and held with "The reader's answer didn't match the page, and this was read from the page instead. Check it on the page." With no readable answer from the AI at all, the print is stored and held with "The reader gave no answer for this, so it was read from the page alone. Check it on the page.": the print may be a later return's when the real first page's title was missed. Two prints that differ are held with "The page prints this in two places that don't match. Check which one is right." A year glued inside another word (a software header's date) is never a print, and a page whose top says schedule, summary, worksheet or electronic filing is never the return's first page. With no print found, the AI's answer is checked as before.
- **Notice rows, by rules or by the AI** (#879; `noaRuleAnswer` in `src/extract/noa-rows.ts`): the workspace setting `WEALFLOW_NOA_ROWS` says who reads a notice's rows, its kind, its tax year, its three incomes and its RRSP deduction limit. Set it before the notice is uploaded: a document already read is never read again.
  - `rules` (the default; any other value reads as `rules`): fixed rules read them from the page words, so the same page words give the same rows, holds and hold text on every run. The one call asks the AI only for the name and the refund, with a smaller answer. If that call fails, everything else is still stored and those two fields are held.
  - What the rules read: a row with a line number when its code is its own word and one amount ends its part of the line (a CR or DR after it aside); a row with no number only when the words before its amount are a label of the row book, letter for letter. Their reading is written as an answer is and goes through the same checks, so names, holds, the balance checks and the fallbacks are one code path.
  - A label the row book doesn't have: a line with no line number that is label words then one amount is stored under its printed label with its amount, held with "This row's label isn't one we know. Check it.", wherever it sits on the page. The same line led by five digits that are no line number of the row book is stored under those digits, held as off the CRA's list. Not taken as a row: a line with a second number that is no year, a bare year or five bare digits and more, and a line whose word before the number is a place, a month or a sentence's end (page, line, of, is, before and the like). An address or reference word (apt, unit, box, number, no and the like) drops its line only before a bare number: before a printed amount (a comma, cents, a dollar sign or a CR or DR) the line is a row, held. A line led by five digits needs a printed amount (a comma, cents, a dollar sign or a CR or DR), so a street line is no row.
  - A known label followed by a bare year or five bare digits is stored held: it may be no amount.
  - The RRSP limit is read only from a line whose label ends "deduction limit for" and its year, with the amount after it, and only for the year after the tax year the rules read. Another year's line is never the limit; with no tax year the limit is held.
  - The tax year is the one bare year printed after the words "Tax year", the three alone on their line; prints that differ, or none, end held. The same words inside a sentence ("a loss from tax year 2023") are never a print, so a year named only there leaves the tax year and the limit held. The kind is the printed title ("Notice of assessment", "Notice of reassessment" or the French), its words side by side; titles of two kinds end held. An answer's tax year or kind is never taken.
  - A label the row book doesn't have that starts with one sum word and a colon (Minus:, Plus:, Equals:, Less:, Add:) is tried again without that one word: a confirmed label reads, an unconfirmed one keeps its hold, no match stays the full printed label, held.
  - The RRSP statement's rows (#971; `NOA_STATEMENT_LABELS`): the wordings a real notice prints for its RRSP deduction limit statement and for "previous account balance" are known, confirmed labels, also where the row book's note still says "not confirmed". English only: the row book has no French. A confirmed label that ends in a year files its amount under that year, not the notice's. Every other check stays: a lettered row, a bare number, a second number in the label and the balance checks hold as before.
  - The refund stays on the AI: no real notice with a refund has been seen, so its printed line is not certain.
  - What the rules don't read: a label wrapped over two printed lines, a row whose amount is not last. A coded row left unread is held.
  - `compare` logs counts only: same, differ (a value differs), holdOnly (same values, held differently), onlyAi, onlyRules.
  - `ai`: the AI reads them all, as before. `compare`: the same one call; the AI's reading is stored, and the run log counts by field name where the rules' reading is the same, differs, or is only one side's (`noaRows`). Never a value, word or name.
- **T2 Schedule 8's class table** (#1073; `src/extract/t2-cca-table.ts`, settings `src/extract/codes/t2-cca-table.json`): Part 2's rows, read with no model, beside the T2 lines. Its rows print no line code: each cell sits under a column code printed over the table (200 the class, 201 UCC at the start, 203 additions, 207 dispositions, 217 CCA, 220 UCC at the end, and the rest the settings list, each with the form's own heading). One fact a cell, `t2_schedule_50.schedule_8_class_<class>_line_<code>`, labelled "Class 8: " and the heading, the return's own year.
  - A table block is a line of three or more listed codes; its rows are the lines of numbers under it, up to the next block. A row's cell is the column it sits in between its neighbours' centres; money is printed flush right, so a number between two centres is the left column's.
  - A cell is read clean only when every column of its block is known from the column numbers the form prints above its codes ("1 2 3 … 8"), so a column with no code (the form's 10, 13, 15 to 18) is never mistaken for a coded one. With no column numbers, every cell is held.
  - A block printing no class (the form's second and third) takes the classes of the block before it, row for row, only when the two have as many rows; otherwise its cells are held, under no class. A number across two columns, two numbers in one column, or a class printed twice is held. So is a number whose middle is nearer another column's centre than the column it was given (a rate or a short amount printed at the left of its column, or codes printed at the right): it is never stored clean in the column beside. The same goes for headings printed at the left or right of each column. A way of printing is ruled out only when a code sits more than a third of a character off its column number that way. A number is held when a way still possible puts it in another column (found by its left end, or its right end, a character either way). Codes as wide as their numbers leave every way possible, so flush-right amounts there are held too. A cell in a column with no listed code is never a line, only counted, as is every line of words that prints a number (totals, notes).
  - A line with a hidden word is never read; a value that shows a SIN is dropped and counted.
  - To read another edition's column, add it to the settings: its code, kind (`money` or `rate`) and the form's heading.
- **A page naming only last year's column** (#1073; `bound` in `src/extract/t2-rows.ts`): tax software prints Schedule 1 with one more column headed "Prior year", the form's own column left of it unnamed. On a page whose year header names only earlier years, an amount left of every named column, on a line with an amount in a named column as well, is the return's own year; the same amount carried out once more to the right is one amount. Only under a year header read on that page: a page carrying the column from the page before is read again, its amounts held, never given a year. Two different amounts there, or an amount right of the columns, hold the page as before. This changes the 11-06 ruling (D3 rule 4) for this one layout; an amount between two named columns is still read as before.
- **A company's financial statements** (#986; `src/extract/financial-statements.ts`): eighteen cited single fields on the company (`COMPANY`), the latest year's column only: the name, the year end, the kind of report, the business number when printed (most statements print none, so most wait for the advisor's pick of the company), nine balance sheet amounts and totals, and five income statement amounts. Row labels differ by accountant, so the AI picks each row and cites it; rules only choose the pages and hold what is unsure. They are general: none names a file, a company or a fixed place on the page.
  - Pages sent: the file's first page (the cover), the page titled as the accountant's report, and every statement page: a statement's title in the page's own heading and at least three amounts under it. A page whose heading says it is notes is never sent. With no statement page, nothing is sent and the document fails with the "page wasn't found" sentence.
  - Money: statements print whole dollars, so this family alone is not held for missing cents (`moneyInWholeDollars`). An amount in brackets is negative. A bracket or minus printed as its own word beside the cited amount, and not cited, holds it. An amount read with no minus on a line that says loss, deficit or deficiency (or perte, insuffisance) is held: many small companies print a loss with no bracket. A label wrapped onto the lines above counts, back to the nearest line printing an amount (a year in the label is no stop), so a heading such as "Shareholders’ deficiency" holds the rows under it. "Net income (loss)" is held too; both are the safe side.
  - Year column: the year headings are the nearest row above the amount that prints two years, or nothing but years. An amount is kept clean only under the latest year's heading; under an earlier year it is held and filed under that year; outside every column, or with no heading row, it is held. A latest heading that is not the year of the year end read holds the amounts. The amount must also be in the page's column of amounts nearest its heading (columns told apart by where their amounts end), or it is held: a statement with an inner and an outer column a year puts last year's inner column nearer this year's heading.
  - "In thousands" in any shape, on any page read, notes included, holds every amount: a word thousand(s), million(s), milliers, k$ or M$ (not right after an amount on its own line: "1 million" is an amount, "2024 (Thousands)" or a note on the line under the date is not), or a 000 with a $, ’ or ', bracket, s or currency (CAD 000) on it. A name such as "Thousand Oaks" holds too. Nothing is multiplied.
  - Balance: total assets must equal total liabilities plus total equity, or the printed total of the two together. A check that fails holds every total read; otherwise a total is clean only when a check it took part in ran and passed, and with no total assets read, none is. Two totals cited at one printed word are held and take part in no check.
  - The year end is read from a date whose month is a word ("December 31, 2024", "31 décembre 2024"); a date all in digits is still read year first only. The kind of report is `compilation`, `review` or `audit`, from the report's printed title.
  - Judgment until a real statement is probed: how far an amount may sit from a single year heading (a tenth of the page), and the top part of a page taken as its heading (its first six lines and top three tenths). Evidence on made-up statements: `node scripts/probe-financial-statements.ts`.
- **Write**: the values become PENDING facts on the holder, or on the company for a T2 (`checkFactOwner`), with `fileFactYears`' year and basis, in batches of 25, then READY. Existing fact keys remain unchanged during an enrichment run.
- **Logs**: counts and codes only, never a value, word or id of the document.
- **Interim**: `src/extract/schema-pack.ts` holds T1's, the notice's and T2's fields until the schema pack (#512) lands. The SIN is never asked for.

### Review several uploaded documents

Each uploaded file starts reading automatically. The upload page shows the current batch in this
browser tab; refresh keeps it. Each row says what the file is and whose: its title ("T1 2024"), or
before it has one, its family and tax year, then the upload name; under it, the client and the upload name.
The status is in plain words, coloured only when the row needs the person ("2 to check", Needs you,
Couldn't read). Only such a row has a button (Pick type, Read again, Try again); Remove is in the row's
menu, and tapping the row opens the document. **Check N answers** opens the read documents with held
values as a review queue. **Clear finished** takes read documents with nothing to check off the list;
every document stays in **All documents**.

Repeated uploads can reuse checked OCR and machine inventories from identical source bytes.
Cache hits repeat the current safety and field checks. They do not copy client links or review decisions.
Unresolved values remain visible for review. First uploads still need local reading and parsing.
Use **Previous document** and **Next document** to move between their previews and fields.
The extraction coverage shows filled lines, blank lines, and lines that need review.
A blank line has no extracted value. Held values require a check against the page.

### Full form fields and client search

**Off for a T1 since #924.** On a 24-page return this step made about ninety model sends and ran
past the run's time limit, so the return ended as failed. A T1 is now read as before the step: its
lines by the line rules, its single fields by one send, and each blank line stored as blank. Not
read while it is off: page 2 choices, the form's own identity boxes, boxes with no line code, a
fillable PDF's own fields, and the comb reading of the birth date (the single-fields reading and
its hold stay). `ALL_FIELDS_STEP_FAMILIES` in `src/extract/twenty-extract-document.ts` turns it
back on. The rest of this section describes the step, which still runs for `TAX_FORM`.

T1 extraction also captures form fields beyond the fixed identity schema.
Other tax forms and slips use the `TAX_FORM` family.
The reader first checks native PDF controls for values and source boxes.
Each page also uses page-local Mistral requests, with three requests at most in flight.
Native controls remain preferred when the same field appears in both readings.
Tax line rules still read T1 amounts.
The inventory keeps blank, checked, unchecked, and unreadable states separate.
Invalid source citations are rejected and counted. Capture is not guaranteed complete.

Select a review field to show its page and source box in the left preview.
Rows show field names and values. Review safeguards still apply to held values.
Attach a document through the **Who is this for?** box; it keeps the existing SIN conflict checks.
Search fields on the client's **Home** tab through **Search client document fields**.
Search uses stored labels and values. It makes no model request.

Page inventories resume from saved page results when a run reaches its time limit.
Mixed documents are not automatically split into separate forms.

T1 page rules read closed checkbox borders and visible interior marks from stored page images.
Choices without nearby printed labels stay outside the result.
Ambiguous marks stay unreadable.
Date-of-birth and postal-code combs require matching values from both OCR readers.
A targeted model recheck handles rejected labels and unreadable values, with up to three attempts per page.
The coverage count retains proposals that the recheck cannot verify.
A verified repair replaces its held machine row. It does not change reviewed CRM facts.
A repair cannot turn a visible monetary amount into a blank field.
Source coordinates prevent duplicate values when generated labels change between reads.

Completed inventories are scoped to the document, page, model, and prepared OCR sources.
A source upgrade causes a new inventory read.
Values without a nearby, verified label remain unreadable and held for review.

When configured, the local Docling helper supplies layout and table evidence.
A local contrast OCR pass reduces grey watermark interference and retains word coordinates.
The model receives coherent contrast lines rather than repeated noisy readings.
Docling table rows help distinguish a tax code from another input field.
The privacy gate still masks private identifiers before any model request.

A repair request contains at most four proposals and their nearby printed rows.
Repair instructions ask only for those proposals, rather than a new page inventory.
Each repair batch saves its result before the next request.

Unread pages take priority over cached repair queues during a resumed first read.
Cached repairs wait until every page has an inventory, so early failures cannot starve later pages.
