# wealflow-mcp

A zero-dependency local MCP server (stdio, JSON-RPC 2.0, newline-delimited) for WealFlow.
It runs on the advisor's own machine from source with Node 24 or newer (type stripping; CI runs Node 24). No npm install.
The Claude Desktop demo extension ("Financial Advisor MCP (demo)" in Claude Desktop) is separate: Claude Desktop runs it, and its manifest asks for Node 22 or newer
(`docs/install-demo.md`). Making that file with `npm run bundle:demo` needs Node 24 or newer, like the server.

## What it looks like

Three in-chat pages from the demo. Every person and company on them is made up.
The demo is tested on a Mac. Windows is not yet tested. Saving to your own clients from the chat is not connected yet.

What needs you today, with one button per row:

![The Today page: 6 documents read, 4 lines to check, 1 document with no client match, 1 that could not be read and 1 being read, each with a button](docs/img/demo-today.png)

One client: documents by year, key T1 and notice of assessment values, and notes:

![The client page for Wei Chen: three documents, T1 lines for 2025 and 2024, notice of assessment lines for 2025, one note, and the buttons Family, Edit details and Check 1 line](docs/img/demo-client.png)

The lines the reader was unsure about, each with Approve, Fix and Reject:

![The Check values page: 4 lines to check for Chen Holdings Ltd, Lin Chen and Wei Chen, each with an amount and the buttons Approve, Fix and Reject, and Approve all at the top](docs/img/demo-check.png)

## Run

```sh
node /path/to/wealflow/packages/wealflow-mcp/src/server.ts
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEALFLOW_API_URL` | `http://localhost:3000` | WealFlow CRM base URL. |
| `WEALFLOW_API_KEY` | unset | Bearer key for the CRM REST API. |
| `WEALFLOW_MODEL_PROVIDER` | `claude-local` | `claude-local`, `codex-local` or `openai-compatible`. |
| `WEALFLOW_CLAUDE_ADAPTER_PORT` | `3499` | Port of the local Claude adapter. |
| `WEALFLOW_MODEL_BASE_URL` | `http://127.0.0.1:8317/v1` | Base URL for CLIProxyAPI or OpenRouter. |
| `WEALFLOW_MODEL_API_KEY` | unset | API key for OpenAI-compatible providers. |
| `WEALFLOW_MODEL_NAME` | unset | Model name for OpenAI-compatible providers. |
| `WEALFLOW_STATE_DIR` | `~/.wealflow-mcp` | Directory for the onboarding state file. |
| `WEALFLOW_MCP_PAGE_TEST` | unset | `1` adds the in-chat test page (#1304). Needs no CRM URL or key. |
| `WEALFLOW_WEBSITE_URL` | unset | The WealFlow website's address, when it isn't the CRM URL. The Match page's links to a document start with it (http or https only). |

## In-chat pages (MCP Apps)

Pages follow the official MCP Apps extension: a `ui://` resource with mime type `text/html;profile=mcp-app`,
linked from a tool through `_meta.ui.resourceUri`. The chat app shows it in a sealed frame inside the chat.

- `src/ui/frame/`: the page frame every page sits on (#1305).
  - `shell.ts`: the sealed page: inline HTML, CSS and script only, a closed content security policy, the WealFlow bar.
  - `style.ts`: the shared WealFlow look from the approved mockups, light and dark.
  - `messenger.ts`: the hand-written postMessage JSON-RPC messenger (`ui/initialize`, `tools/call`, host notifications).
  - `render.ts`: the only way a page draws data: every value is set as text, never as HTML, and SIN-shaped text is masked.
    Tags that run, load, link or post (`script`, `style`, `iframe`, `a`, `img`, `form`, `link`, `meta` and more) are refused.
- `src/ui/pages/`: one file per page (a `ui://wealflow/...` resource, one model tool that opens it, its page-only tools),
  listed in `src/ui/pages/index.ts`. Types are in `src/ui/registry.ts`; `src/pages.ts` serves them.
- Page-only tools carry `_meta.ui.visibility: ["app"]`: the chat app hides them from the model. Every save or approve is one.
- The server also refuses a page-only tool unless the call carries the page key: the page's opening tool returns a fresh key
  in its result `_meta` (`wealflow/pageToken`) and in `structuredContent.wealflowPageToken` (a chat app may pass the page only
  one of them), bound to that page, good for 30 minutes. The page sends it back as the `pageToken` argument. A call made by the
  model has no key, so it fails. The key is signed (HMAC-SHA256) with a secret made once in the state folder
  (`page-key.secret`, mode 600), so any server process of this install can check it: Claude Desktop runs one process for the
  chat and another for the page. A refused call writes one stderr line naming the failed check (no key, bad signature,
  expired, wrong page), never the key. The secret must be a plain file owned by you and closed to others (a looser file
  or a link is refused), and the state folder is set to 700. If the secret cannot be used, or the state folder's disk
  cannot make hard links, keys work in one server process only, and one stderr line says so.
- Every page tool also answers in plain text. Its text and data pass the SIN mask before they leave, numbers included.
  The mask (`src/mask.ts`, #1322) normalises digits first (full-width, circled, any script), then hides any 9 digits
  that sit close together (at most 3 separators between them, no letter or currency sign), whatever the grouping or
  boxes; money-style amounts, phone numbers, street addresses of one narrow shape (house and street
  number, Ave or St, then a quadrant or a unit sign before), years, dates and counts pass. The rule, the forms that
  still get through and the accepted over-hides are written out at the top of the file.
- Pages are off for a chat app that did not say at initialize that it shows pages: no page resources and no
  page-only tools are listed or served there; the opening tools answer in text only (#1325): no "on the page" words,
  and the page's key values said in the text instead (the client's values, the lines to check). Edit says it cannot
  open there and nothing changed.
- A page left open past its key's 30 minutes (#1325): the server refuses with words to press Retry or ask Claude to open
  it again, marked `_meta["wealflow/pageKey"]: "expired"` and `structuredContent.pageKeyExpired`. The page then calls its
  own opening tool (named in its `<meta name="wealflow-opener">`) with the words it opened with, takes the new key and
  tries the call once more. Nothing ran on the refused call, so nothing happens twice.
- Buttons whose page is not here yet show as "coming soon", disabled with the reason beside them: the family page's
  Link a person, and Today's Match it on a server that has no Match page (the Match page is on wherever pages are).

Test page (#1304), with `WEALFLOW_MCP_PAGE_TEST=1` (no CRM URL or key needed): `wealflow_test_page` opens
`ui://wealflow/hello`; its button calls the page-only tool `wealflow_test_page_button`, which answers "Page-only tool reached".

Client page (#1307), on with `WEALFLOW_MCP_PAGES=1` (or `WEALFLOW_MCP_DEMO=1` for the made-up Chen family):
`wealflow_show_client` takes a name, part of one, or a client id and opens `ui://wealflow/client`: the profile (person or
company), documents by year, and key T1 and NOA values (T2 for a company) as code + name + amount, two years side by side,
a value waiting for a check marked. Its "Check N lines" button uses the same shared count as Today (below), scoped
to that person or company. Several matches are listed to pick; the page-only tool `wealflow_client_page_open`
opens the chosen one by id. The model gets the name and one line only. Reads are in `src/pages-data/client.ts`
(people, companies, extractedDocuments, extractedFacts; never the SIN fingerprint or business number); a stored value
shaped like a SIN shows as hidden.

Check values page (#1296), on with `WEALFLOW_MCP_PAGES=1` (or `WEALFLOW_MCP_DEMO=1`): `wealflow_check_values` ("open
Check values" or "open Check answers", Today's "Open Check values" button, the client page's "Check N lines") opens `ui://wealflow/check` for the whole firm,
or for one client (an optional name or id). It lists only the open lines the dashboard's Check answers shows: READY
documents, one row per line, a line's years in one row, held lines first, folded by the dashboard's own `paneRows` and
`tableRows`. Each row is code + name (the printed return's name) + value, with the reader's reason when it has one.
No page image, and nothing on the page navigates away. The model gets counts only.
- Approve per row, Fix in the row (one field per open year), and Approve all for the rows with no reason. A row with a
  reason, or a value shaped like a SIN (shown hidden), is decided one by one or in WealFlow.
- A SIN or business number line is never read; a note counts it ("checked in WealFlow only").
- A value looks like a SIN (`looksLikeSin`, `src/pages-data/check.ts`) when the text as typed, as it would be stored, or
  either after NFKC has three groups of three digits, or exactly nine digits once spaces, dashes, minus signs,
  underscores and slashes are taken out. Such a value read is hidden (no buttons); such a fix is refused. Amounts such as
  "81,460", "$81,460.00", "1,234,567.89" and "-1,265" are not touched.
- A line with nothing read (`approvesNothing`, #1220) has Fix only: no Approve, never in Approve all, refused by the
  server; its Fix box opens empty. Held lines come first in the whole list and are left out of Approve all.
- With the CRM the page says once at the top that saving from the chat isn't connected yet, and shows no Approve, Fix
  or Approve all. The model's count is every open line (rows, SIN or business number lines, lines past the caps).
- At most 20 documents and 50 rows a load; a note names the rest. One 20 s deadline; a slow CRM shows an error with Retry.
- Saving goes through one function, `saveCheckDecisions` (`src/pages-data/check.ts`). In demo mode it changes only an
  in-memory list in that server process. With the CRM it changes nothing and answers "Saving isn't connected yet":
  it waits for the shared CRM action list (#1293).
- Reads: the shared Check answers count (`checkQueueRows`) picks the documents; then those documents (`id[in]`), their
  clients' names, each document's values that can make a row (`ROW_FACTS`, the pane's order, at most 1,000) without the
  values, and last the values (`extractedValue`, `editedValue`) by id, never a SIN's or business number's.

Edit page (#1309), on with `WEALFLOW_MCP_PAGES=1` (or `WEALFLOW_MCP_DEMO=1`): `wealflow_edit_client` ("edit Wei Chen's
details", "rename Ms Chen to ...", "change her address", the client page's Edit details button) opens
`ui://wealflow/edit` for one client. The model may pass the change asked for (a name, date of birth, marital status,
email, phone, address, city; a company's name, tax year end, address, city, province; or a stored value by line, form
and year with its new value): the page opens with it filled in, says what it was, and saves nothing until the advisor
presses Save changes. No delete, merge or SIN action, and nothing on the page navigates away.
- The model gets the client's name, the names of the fields filled in, and on save "Saved N changes" or "Not saved: N
  changes". Never a value typed, never a value on file.
- Values: the key T1, NOA and T2 lines the client page shows, one per stored value. A value fix goes through Check
  values' own demo write (`storeDemoFix`) and SIN check (`looksLikeSin`); an amount stays an amount.
- A SIN-shaped entry in any field or value is refused, the whole save with it, and the reason shows on the field. A
  SIN-shaped value on file shows hidden, with no box. A SIN or business number line is never listed.
- Format checks only (nothing is looked up): length limits per field, an email shape, a phone of 7 to 15 digits, real
  dates written YYYY-MM-DD (no birth date in the future), names in letters, required first and last name (company name),
  marital status and province from their lists, one line each. Every reason shows beside its field and takes focus.
- Two advisors (#1270): the page sends what each field read when it opened. A field changed since is not overwritten;
  the page reads again, shows what it reads now, keeps what was typed, and the next Save changes is made knowing it.
- Every saved change shows "Saved via chat", who, when and what it was.
- Saving goes through one function, `saveClientEdits` (`src/pages-data/edit.ts`). In demo mode it changes only in-memory
  lists in that server process (`src/demo/edits.ts`, `src/ui/demo/check.ts`); find_client, the client page, Check values
  and client_values all read through them, so a rename followed by "show me <new name>" works. With the CRM it calls
  nothing and answers "Saving from the chat isn't connected yet"; the page shows the details read only, with that line
  at the top and no buttons. It waits for the shared CRM action list (#1293). The CRM has no person street address or
  marital status field yet, so the page offers those in demo mode only.

New client page (#1295), on with `WEALFLOW_MCP_PAGES=1` (or `WEALFLOW_MCP_DEMO=1`): `wealflow_new_client` ("add a new
client Mei Lam", "make a company for Lam Design Inc") opens `ui://wealflow/new-client`. A person: first name, last name,
date of birth, email, phone, city. A company: name, tax year end, city, province. The model may pass what was asked
for; the page opens with it filled in and makes nothing until the advisor presses Create client
(Create anyway when a close name is shown; the line above the button says the same).
- Before anything is made, the shared finder (`src/finder.ts`) runs on the name. Clients of the same or a close name
  show by name and place only, each with Open; the button turns to Create anyway. Nothing is ever merged or deleted.
- The same format checks as the Edit page; a SIN-shaped entry in any field refuses the whole save, with the reason on
  the field. The model gets the field names and what happened ("Created a new person client."), never a value.
- Creating goes through one function, `saveNewClient` (`src/pages-data/new-client.ts`). In demo mode it adds to the
  in-memory lists in that server process (`src/demo/created.ts`): find_client, list_clients and the client page show
  the new client at once. With the CRM it calls nothing and answers "Creating a client from the chat isn't connected
  yet"; the page shows the fields read only. It waits for the shared CRM action list (#1293).

Match page (#1297), on with `WEALFLOW_MCP_PAGES=1` (or `WEALFLOW_MCP_DEMO=1`): `suggest_match` ("which client is this
NOA for", Today's Match it button) opens `ui://wealflow/match` for one read document, or lists the documents with
no client. WealFlow suggests the client with the website's own matching (`findPossibleDuplicates`,
`findCompanyMatches`), read only.
- Only what the website's automatic attach would file can be filed from the chat. `attachDecision` mirrors its rule
  (`decideAttach` in attach-engine.ts, `companyNameMatch` in auto-attach/company-subject.ts) line for line, because
  those modules load `twenty-client-sdk`, which this package doesn't ship: a name must be read and must not differ,
  exactly one client has the same SIN fingerprint (a person) or business number root (a company), and a fingerprint
  saved with another key waits. The family must be one the engine files by itself (its settings line: a slip,
  TAX_FORM, waits), and a client list cut short or not read waits. A test in the website's suite
  (`auto-attach/__tests__/chat-match-parity.test.ts`, gate job) runs the engine and the copy over one generated table
  and fails on any row where they differ. The page shows File on <name>; then "Filed on <name>".
- Anything else is never filed from the chat, and the page says the real reason ("2 clients have this SIN on file",
  "the name on the document differs", "no name could be read"). A name alone shows Name only; the rest show Not sure.
  Both show the document's link in WealFlow (Confirm in WealFlow), opened through the chat app or shown to copy. The
  link is the address's origin and path only (no query or fragment), http or https, with the document id encoded.
- The model and the page get the document (form, year), the client by name and place, and why in words. Never what
  the document says about its person: no fingerprint, date of birth or business number.
- Filing goes through one function, `fileDocument` (`src/pages-data/match.ts`), which works the suggestion out again
  and never takes the page's word for the client. In demo mode it changes only the in-memory lists: Today, the lists
  and the client page show the document on its client. With the CRM the suggestion is the website's (its fingerprints
  are sealed with a key only WealFlow holds), so the page links there, and filing calls nothing and answers "Filing
  from the chat isn't connected yet". It waits for the shared CRM action list (#1293).

## Tools

- `onboarding_start` — start onboarding, or carry on where it stopped; returns the question to answer.
- `onboarding_reset` — start onboarding over from the first question (only this clears the answers).
- `onboarding_status` — where the user is and what is left.
- `onboarding_answer` — store an onboarding answer and return the next question.
- `doctor` — check the setup: demo mode or connected to WealFlow (`mode`), the CRM URL, API key, model provider and state dir.
- `list_features` — list the tools, the pages (Today, client, family, Check values, Edit) and upload, with their status.
- `guidelines` — read the rules the server follows.
- `find_client` — search people and companies by name (max 10 results); each with its documents in words (`documentsInWords`).
- `document_status` — count documents by status for one client, with the counts in words (`inWords`).
- `what_needs_me` — how many documents were read and how many lines are left to check, plus a news line in Today's words.
- `client_values` — "what is X for client Y in year Z": one client's stored values (by name or id, optional tax year,
  optional line code or words), each with value, line code + line name, tax year, document and status (checked /
  unsure / held, with the reason). At most 100 rows, with a note past that; 20 s deadline; no SIN; demo mode answers
  from the made-up Chen family with no CRM call.
- `client_documents` — one client's documents (by name, part of one, or id; people and companies): form, tax year,
  status in words (read, being read, could not be read, turned down) and the day read. Several matches: a pick list.
- `list_documents` — the firm's documents, 25 a page with the total: `show=read` (newest read first; Today's "Open
  documents"), `being_read`, `failed` (each with the app's own reason sentence) or `new` (uploaded or read since the
  start of yesterday in the advisor's time zone, or since a day given). Each row says whose it is, or no client yet.
- `list_clients` — every client, people then companies, 50 a page, with the people, company and overall totals.
  The next page is a word of the letters a to p (`next`, passed back as `page`), so the SIN mask never changes it.
  None of these three asks for a value, a file name, page words, images or the SIN fingerprint. Demo mode answers from
  the made-up Chen firm (`src/ui/demo/lists.ts`) with no CRM call; its "yesterday" is the demo's own day.
- `upload_help` — where to upload, in plain words: WealFlow's Upload page, at the top of the left menu. A file attached in
  the chat is not sent to WealFlow.

## What Twenty returns

Every lookup asks Twenty REST for a filtered list, so the work follows one client's records, not the size of the firm:

- `find_client`: `people` filtered by name words (`name.firstName[ilike]` / `name.lastName[ilike]`), at most 10; that page's documents with `personId[in]:[...]`; their waiting count (below).
- `document_status`: the client's documents with `personId[eq]:"<id>"`; their waiting count (below). The id must be a UUID, as `find_client` returns it.
- `what_needs_me`: a count of `status[in]:[READY]` documents, and the firm's lines to check (below).
- `client_values`: the client as the client page finds it (people and companies by name words, at most 10, or one by id); that client's documents with `personId[eq]` / `companyId[eq]`; that client's values only (`extractedFacts` with the same owner filter, plus `fieldName[ilike]:"%<code>%"` when a line code is asked), 200 a page, at most 2,000; then the values of only the listed rows, by id. A value whose field names a SIN (`isSinFact`, plus camelCase `Sin`/`SIN`, `assurance sociale`, a whole-word `nas`, and since #1322 `ssn`, `si_number`, `social_ins_number`, `sinumber` and `social_security_number`) or a business number is never read, nor are the SIN fingerprint, page words or page images. A question that asks for a SIN (any wording: SIN, NAS, social insurance number, social security number, the last 3 or 4 digits of it) is answered only with "A SIN is never given in the chat.", before anything is read. Social security benefits or a pension, "the last 4 digits of the account" and the Spanish "sin" ("sin impuestos") are not SIN questions. An address, street, postal or city field gets only the 3-3-3 SIN check.

- `client_documents`: the client as the client page finds it (`findOneClient`, called from one place, `lookUpClient` in `src/lists.ts`), then that client's documents (`id,documentFamily,year,status,pagesReadAt`) with `personId[eq]` / `companyId[eq]`.
- `list_documents`: one page of `extractedDocuments` (`id,documentFamily,year,status,pagesReadAt,createdAt,failureReason,person,company`) with `status[in]:[READY]` (order `pagesReadAt[DescNullsLast]`), `status[in]:[UPLOADED,PROCESSING,WAITING_FOR_BUDGET]`, `status[in]:[FAILED]` or `or(createdAt[gte]:"<start>",pagesReadAt[gte]:"<start>")` (order `createdAt[DescNullsLast]`), `starting_after` for the next page; then the names of that page's people and companies by `id[in]`.
- `list_clients`: one page of `people` (`id,name,city`), then of `companies` (`id,name,address`), unfiltered; the other collection's total from a one-record read.
- The Today page's being-read and could-not-be-read counts are one-record reads of the same two status filters (`totalCount`).

Every waiting number (`find_client`, `document_status`, `what_needs_me`, the Today page and the client page) is one shared count in `src/crm.ts` (`checkQueueRows`): the rows the dashboard's Check answers queue shows open, counted as the dashboard counts them (`readBatch` in `twenty-apps/wealflow-documents/src/review/open-rows.ts`, whose `openRowCount`, `ROW_FACTS` and pane order are used as is):

- Which documents: READY ones with a value waiting (PENDING, not a plain blank line). The REST group-by (`/rest/extractedFacts/groupBy`, 200 groups a call, read until an empty page) counts the values waiting per document; if the API key can't call it, the waiting values' ids are read instead (at most 50,000).
- How many values each document stores decides how it is read, as the dashboard decides: past 1,000 (the pane's 5 pages of 200), only its first 1,000 in the pane's order; otherwise with the others of its batch, only the values that can make a row (`ROW_FACTS`), at most 10,000. A read cut at 10,000 counts none of its batch.
- No value is ever read. The count reads only what grouping needs (id, field name, year and basis, status, hold reason, extraction state, page, document). Whether a value is there is asked as a filter (a second read of ids only), so a value never comes back from the CRM. A copy folds under its line by name.
- Batches run 4 at a time under one 20 s deadline. The model tool's count is kept 30 s for the Today page's first load (one use, same CRM and API key; only a hash of the key is kept).
- A document that could not be counted (a cut read, the deadline, a long document with nothing open in its first 1,000) keeps the server's count of its values waiting, and the number carries a note saying so. If no document could be counted, the client's or firm's values waiting show with a note. Neither is ever an error.

Known gaps, because no value is read (measured against the dashboard's own count):

- A line with two years where one year's copy has a different amount: Check answers shows 2 rows, this counts 1.
- A notice (NOA) line with this year's and last year's values, where the year is only in `noa.tax_year`: Check answers shows 1 row, this counts 2.
- A plain blank line whose value is only spaces: Check answers shows none, this counts 1 (the filter does not trim). Rare.
- A copy with a different amount for the same year is not a gap: both count 1.

A count asks for one record and reads `totalCount`, which Twenty computes over everything the filter matches.
Asking `fields=person` makes Twenty select the join column and answer it as `personId` (no `person` object at the default depth 0); `fields=personId` is refused with a 400, because `personId` is not a field name.

## Tests

```sh
node --test --test-timeout=60000 '/path/to/wealflow/packages/wealflow-mcp/e2e/*.test.ts'
```

Each test gets 60 seconds (the slowest takes about 20 on the CI box). A server under test that exits with an error by
itself (a source file that fails to load) ends its test file at once (e2e/server-exit.ts), so a broken import fails
the run in seconds instead of hanging it. A server that stays up but stops answering fails each test waiting on it at
the 60-second timeout. Every fake CRM and server process a test file opens is handed to the same guard, which closes
whatever is still open once the file's tests end and fails the file naming it, so the file ends instead of waiting for
the CI job's own time limit (#1373). The command has no `--test-force-exit`: with it, node can drop a failing test and
report a pass.
