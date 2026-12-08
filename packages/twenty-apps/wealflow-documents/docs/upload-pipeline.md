# What happens when a PDF is uploaded

Measured on the local stack, 2026-12-02, with a 24-page T1 package (T1, BC428, T2125).
Timing tools: `scripts/time-read.sh`, `scripts/upload-test-file.ts`, `scripts/probe-reader-timing.ts`.

```mermaid
flowchart TD
  U[Upload page: file chosen or dropped] --> F[uploadFile into the document's files field]
  F --> C[createExtractedDocument: status UPLOADED]
  C --> I{Intake checks<br/>type, size, page count,<br/>virus scan, may process}
  I -- refused --> REJ[REJECTED<br/>reason shown on the row]
  I -- passed --> CL[Claim: status PROCESSING]

  CL --> R1[Reader asked for page 1 alone<br/>gives the page count]
  R1 --> LOOP

  subgraph LOOP[Per page, in order; the reader runs up to 3 requests ahead]
    direction TB
    RD["LOCAL page reader (Python)<br/>render 1600 px, text layer words,<br/>local OCR on pictures and drawn boxes,<br/>SIN words blacked out<br/>about 17 to 20 s a page, the slow step"]
    RD -- page refused --> RF[Page refused, never shown or sent]
    RD -- ok --> ST[Redacted PNG stored on the document]
    ST --> FP[Filer SIN fingerprint stored,<br/>before this range goes to OCR]
    FP --> OC["Mistral OCR in the cloud<br/>one cleared page, 3 to 8 s<br/>spend ledger reserve and settle"]
    OC -- SIN left in answer --> WD[Page withdrawn and refused]
    OC -- OCR failed --> OF[Page kept as OCR-failed]
    OC -- budget cap --> WB[WAITING_FOR_BUDGET<br/>resumes later]
    OC -- ok --> WF[Words file saved on the document]
  end

  LOOP -- 150 s or 240 s run limit --> PZ[readingPausedAt set<br/>next run continues from stored pages]
  PZ --> LOOP
  LOOP -- reader busy or late --> PZ
  LOOP -- reader never answers for 10 min --> FAIL[FAILED: Pages couldn't be prepared]
  LOOP -- all pages read --> PR[pagesReadAt set]

  PR --> CF[Classify the form family<br/>T1, T2, NOA, statements]
  CF --> EX["Extract values<br/>form rules by line code and page kind,<br/>model call where the schema asks"]
  EX --> RDY[READY: facts PENDING]
  RDY --> AA[Auto-attach to a client by SIN fingerprint and name]
  AA --> CK[Check answers queue: an advisor approves,<br/>fixes or rejects each held value]
  CK --> FIND[Approved facts feed Find, chat and client pages]

  SW[Sweep for stale claims] -. PROCESSING too long .-> FAIL
```

## Where the time goes (24 pages, one page per reader request)

| Step | Time | Where it runs |
| --- | --- | --- |
| Reader, one page | 17 to 20 s (about 10 s local OCR on drawn boxes, 5 s text layer, 1 s imports) | this Mac, Python |
| Mistral OCR, one page | 3 to 8 s, hidden behind the reader | cloud |
| Words upload, document saves, spend ledger | about 1 to 2 s a page | local server |
| Extraction after the last page | about 10 s | cloud model |

The reader's per-request limit is 15 s plus 10 s a page. A busy machine pushes a page past it,
and the read pauses or fails. That is the failure seen on a loaded machine.
