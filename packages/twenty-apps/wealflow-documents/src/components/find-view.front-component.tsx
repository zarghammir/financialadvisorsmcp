import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineFrontComponent } from 'twenty-sdk/define';
import { AppPath, navigate } from 'twenty-sdk/front-component';
import { IconFileText, IconSearch } from 'twenty-ui/icon';
import { Avatar } from 'twenty-ui/primitives/data-display';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button, Input, InputGroup } from 'twenty-ui/primitives/input';
import { Card } from 'twenty-ui/primitives/surfaces';
import { Heading, Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

// import { cappedCountsWords, type CountsRead, toCheckWords } from '../clients/clients-model';
import { cappedCountsWords, type CountsRead } from '../clients/clients-model';
import { PAGE_INFO, type Page, paging, readAll } from '../clients/read-all';
import { FIND_VIEW_FRONT_COMPONENT_ID } from '../find/find-ids';
import { type FindQuery, readCopies, readPending, withOpenRows } from '../find/find-reads';
import {
  buildFindIndex,
  type ClientRow,
  clientLineWords,
  type DocumentRow,
  documentLineWords,
  EMPTY_WORDS,
  type FindIndex,
  findRows,
  type Group,
  moreWords,
  NO_MATCH_WORDS,
  notApprovedWords,
} from '../find/find-model';
import { KitCallout, KitTag, KitTheme } from './kit-theme';
import { placeholderStyle } from './wealflow-theme';

const pageInfo = PAGE_INFO;

type PersonNode = { id: string; name?: { firstName?: string | null; lastName?: string | null } | null };
type CompanyNode = { id: string; name?: string | null };
type DocumentNode = {
  id: string;
  name?: string | null;
  title?: string | null;
  year?: number | null;
  documentFamily?: string | null;
  classifierLabel?: string | null;
  personId?: string | null;
  companyId?: string | null;
};
type CategoryNode = { id: string; name?: string | null };

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; index: FindIndex; everything: boolean; counts: CountsRead; empty: boolean };

const loadIndex = async (): Promise<Extract<Loaded, { kind: 'ready' }>> => {
  const client = new CoreApiClient();
  const [people, companies, documents, categories] = await Promise.all([
    readAll<PersonNode>(async (after) => {
      const result = await client.query({ people: { __args: paging(after), pageInfo, edges: { node: { id: true, name: { firstName: true, lastName: true } } } } } as never);
      return (result as { people?: Page<PersonNode> }).people;
    }),
    readAll<CompanyNode>(async (after) => {
      const result = await client.query({ companies: { __args: paging(after), pageInfo, edges: { node: { id: true, name: true } } } } as never);
      return (result as { companies?: Page<CompanyNode> }).companies;
    }),
    readAll<DocumentNode>(async (after) => {
      const result = await client.query({
        extractedDocuments: {
          __args: paging(after),
          pageInfo,
          edges: { node: { id: true, name: true, title: true, year: true, documentFamily: true, classifierLabel: true, personId: true, companyId: true } },
        },
      } as never);
      return (result as { extractedDocuments?: Page<DocumentNode> }).extractedDocuments;
    }),
    readAll<CategoryNode>(async (after) => {
      const result = await client.query({ documentCategories: { __args: paging(after), pageInfo, edges: { node: { id: true, name: true } } } } as never);
      return (result as { documentCategories?: Page<CategoryNode> }).documentCategories;
    }),
  ]);
  const query: FindQuery = (request) => client.query(request);
  const documentIds = documents.nodes.map((node) => node.id);
  // the counts fail on their own: what is found is still true without them
  // ticket 1257: the line as it was, with the open rows read after it (withOpenRows); a document whose rows can't be read keeps its waiting count
  const [copies, pending] = await Promise.all([readCopies(query, documentIds), readPending(query, documentIds).catch(() => null).then((read) => withOpenRows(query, read))]);
  const index = buildFindIndex({
    people: people.nodes.map((node) => ({ id: node.id, firstName: node.name?.firstName ?? '', lastName: node.name?.lastName ?? '' })),
    companies: companies.nodes.map((node) => ({ id: node.id, name: node.name ?? '' })),
    documents: documents.nodes.map((node) => ({
      id: node.id,
      name: node.name ?? null,
      title: node.title ?? null,
      year: node.year ?? null,
      documentFamily: node.documentFamily ?? null,
      classifierLabel: node.classifierLabel ?? null,
      personId: node.personId ?? null,
      companyId: node.companyId ?? null,
    })),
    // pending: (pending?.nodes ?? []).map((node) => ({ documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null })),
    pending: (pending?.nodes ?? []).map((node) => ({ documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null, holdReason: node.holdReason ?? null })),
    copies: copies.map((node) => ({ id: node.id, categoryId: node.categoryId ?? null })),
    categories: categories.nodes.map((node) => ({ id: node.id, name: node.name ?? null })),
    openRows: pending?.openRows,
  });
  return {
    kind: 'ready',
    index,
    everything: people.complete && companies.complete && documents.complete && categories.complete,
    counts: pending === null ? 'failed' : pending.complete ? 'all' : 'capped',
    empty: index.clients.length === 0 && index.documents.length === 0,
  };
};

const openClient = (row: ClientRow) => void navigate(AppPath.RecordShowPage, { objectNameSingular: row.kind, objectRecordId: row.id });
const openDocument = (row: DocumentRow) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: row.id });
const openDocuments = () => void navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' });

const FindView = () => {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    let active = true;
    setLoaded({ kind: 'loading' });
    loadIndex()
      .then((ready) => {
        if (active) setLoaded(ready);
      })
      .catch(() => {
        if (active) setLoaded({ kind: 'failed' });
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  const found = useMemo(() => (loaded.kind === 'ready' ? findRows(loaded.index, typed) : null), [loaded, typed]);
  const retry = () => setAttempt((count) => count + 1);

  const searchBox = (
    // the kit's SearchInput entry pulls its date pickers into the bundle; these two primitives are what it is made of
    <InputGroup startElement={<IconSearch size={16} aria-hidden />}>
      <Input
        type="search"
        aria-label="Search clients and documents"
        placeholder="Search clients and documents"
        autoFocus
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
    </InputGroup>
  );

  if (loaded.kind === 'failed') {
    return (
      <Frame>
        <KitCallout
          role="alert"
          status="warning"
          fullWidth
          title="Loading failed"
          description="Your clients and documents didn’t load. Nothing was changed. Check your connection, then try again."
          action={<Button variant="outline" onClick={retry}>Try again</Button>}
        />
      </Frame>
    );
  }

  if (loaded.kind === 'loading' || found === null) {
    return (
      <Frame searchBox={searchBox} busy>
        <div style={style().stack} aria-hidden>
          {[0, 1, 2].map((placeholder) => (
            <Skeleton key={placeholder} style={style().placeholder} />
          ))}
        </div>
      </Frame>
    );
  }

  if (loaded.empty) {
    return (
      <Frame>
        <KitCallout
          status="info"
          fullWidth
          title="No clients or documents yet"
          description="A client appears here once a person or company is added, and a document once it is uploaded."
          action={<Button variant="outline" onClick={openDocuments}>Open documents</Button>}
        />
      </Frame>
    );
  }

  const nothing = found.clients.matched === 0 && found.documents.matched === 0;

  return (
    <Frame searchBox={searchBox}>
      {!loaded.everything && <Text color="secondary">You have more clients or documents than this page can read at once, so some may be missing here.</Text>}
      {loaded.counts === 'capped' && <Text color="secondary">{cappedCountsWords(false)}</Text>}
      {loaded.counts === 'failed' && (
        <KitCallout
          role="alert"
          status="warning"
          fullWidth
          title="Counts didn’t load"
          description="Everything is still found. The “to check” counts are off until they load."
          action={<Button variant="outline" onClick={retry}>Try again</Button>}
        />
      )}
      <div role="status">
        {!found.typed && <Text color="secondary">{EMPTY_WORDS}</Text>}
        {found.typed && nothing && <Text color="secondary">{NO_MATCH_WORDS}</Text>}
      </div>
      {found.clients.matched > 0 && (
        <ResultCard heading="Clients" group={found.clients}>
          {found.clients.rows.map((row) => (
            <li key={`${row.kind}:${row.id}`}>
              <Button variant="outline" fullWidth style={style().row} onClick={() => openClient(row)}>
                <span style={style().rowInner}>
                  <Avatar aria-hidden name={row.name} size="lg" shape={row.kind === 'company' ? 'rounded-square' : 'circle'} />
                  <RowWords title={row.name} line={loaded.counts === 'failed' ? clientLineWords({ ...row, toCheck: 0 }) : clientLineWords(row)} />
                </span>
              </Button>
            </li>
          ))}
        </ResultCard>
      )}
      {found.documents.matched > 0 && (
        <ResultCard heading="Documents" group={found.documents}>
          {found.documents.rows.map((row) => (
            <li key={row.id}>
              <Button variant="outline" fullWidth style={style().row} onClick={() => openDocument(row)}>
                <span style={style().rowInner}>
                  <IconFileText size={20} aria-hidden style={style().fileIcon} />
                  <RowWords title={row.title} line={documentLineWords(row)} />
                  {row.toCheck > 0 && loaded.counts !== 'failed' && (
                    <span style={style().pill}>
                      {/* <KitTag color="orange">{toCheckWords(row.toCheck)}</KitTag> */}
                      <KitTag color="orange">{notApprovedWords(row.toCheck)}</KitTag>
                    </span>
                  )}
                </span>
              </Button>
            </li>
          ))}
        </ResultCard>
      )}
    </Frame>
  );
};

// no search box while there is nothing to search
type FrameProps = { searchBox?: ReactNode; busy?: boolean; children: ReactNode };

const Frame = ({ searchBox, busy, children }: FrameProps) => (
  <KitTheme>
    <section aria-label="Find" aria-busy={busy === true} style={style().frame}>
      <Heading level={1} size="lg">
        Find
      </Heading>
      {searchBox !== undefined && <div style={style().search}>{searchBox}</div>}
      {children}
    </section>
  </KitTheme>
);

type ResultCardProps = { heading: string; group: Group<unknown>; children: ReactNode };

const ResultCard = ({ heading, group, children }: ResultCardProps) => (
  <Card.Root fullWidth style={style().card} render={<section aria-label={heading} />}>
    <Card.Content style={style().cardBody}>
      <Heading level={2} size="md">
        {heading}
      </Heading>
      <ul aria-label={heading} style={style().rows}>
        {children}
      </ul>
      {moreWords(group) !== null && <Text color="secondary">{moreWords(group)}</Text>}
    </Card.Content>
  </Card.Root>
);

type RowWordsProps = { title: string; line: string };

const RowWords = ({ title, line }: RowWordsProps) => (
  <span style={style().rowWords}>
    <Text weight="medium" color="primary">
      {title}
    </Text>
    <Text color="secondary">{line}</Text>
  </span>
);

// Built on first render, not on load: Twenty's CLI loads this file with the kit stood in by a
// stub to read the manifest, and a kit value touched at load would drop the screen from the app.
const buildStyles = () => {
  const { spacing, font } = themeCssVariables;
  return {
    frame: { display: 'flex', flexDirection: 'column', gap: spacing[4], padding: spacing[4], minWidth: 0, maxWidth: 800, boxSizing: 'border-box' },
    stack: { display: 'flex', flexDirection: 'column', gap: spacing[1], minWidth: 0 },
    search: { width: '100%', maxWidth: 560, minWidth: 0 },
    placeholder: placeholderStyle(56),
    card: { minWidth: 0, boxSizing: 'border-box' },
    cardBody: { display: 'flex', flexDirection: 'column', gap: spacing[3], minWidth: 0 },
    rows: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: spacing[2] },
    row: { height: 'auto', minHeight: 44, padding: `${spacing[2]} ${spacing[3]}`, minWidth: 0, justifyContent: 'flex-start', textAlign: 'left' },
    // The kit button's label shrinks to its words on a wide screen; asking for the whole screen and
    // capping at the label's width makes the row fill the button, so the pill sits at the right edge.
    rowInner: { display: 'flex', alignItems: 'center', gap: spacing[3], minWidth: 0, width: '100vw', maxWidth: '100%' },
    rowWords: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: '1 1 auto', whiteSpace: 'normal', overflowWrap: 'anywhere' },
    fileIcon: { flex: '0 0 auto', color: font.color.secondary },
    // On a phone the pill shrank to "2 to c…"; it keeps its width and the title wraps instead.
    pill: { flex: '0 0 auto', whiteSpace: 'nowrap' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());

export default defineFrontComponent({
  universalIdentifier: FIND_VIEW_FRONT_COMPONENT_ID,
  name: 'find-view',
  description: 'Finds clients and read documents by name, form, year or category, and opens the client or the document.',
  component: FindView,
});
