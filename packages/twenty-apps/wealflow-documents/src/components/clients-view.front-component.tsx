import './clients-view.css';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineFrontComponent } from 'twenty-sdk/define';
import { AppPath, navigate } from 'twenty-sdk/front-component';
import { IconSearch } from 'twenty-ui/icon';
import { Avatar } from 'twenty-ui/primitives/data-display';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button, ButtonGroup, Checkbox, Input, InputGroup } from 'twenty-ui/primitives/input';
import { Card } from 'twenty-ui/primitives/surfaces';
import { Heading, Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import {
  buildClientCards,
  cappedCountsWords,
  cardSublineWords,
  type ClientCard,
  type ClientMember,
  type ClientPerson,
  countDocumentsToCheck,
  type CountsRead,
  familyTreeRows,
  SHOWN_ON_A_CARD,
  searchClientCards,
  summaryWords,
  NOT_A_BLANK_LINE,
  toCheckWords,
  treeSublineWords,
  withDocumentsToCheck,
} from '../clients/clients-model';
import type { TieRecord } from '../family-ties/family-tie-rules';
import {
  buildCompanyCards,
  companiesWords,
  type CompanyCard,
  companyCardsToCheck,
  searchCompanyCards,
} from '../clients/company-cards';
import { CLIENTS_VIEW_FRONT_COMPONENT_ID } from '../clients/clients-ids';
import { type CompanyFact, companiesByPerson, familyLineWords, type OwnedCompany, ownersFromRead } from '../clients/client-companies';
import { OWNER_FIELDS } from '../company/org-tree-model';
import { PAGE_INFO, type Page, paging, readAll } from '../clients/read-all';
import { AddClient } from './add-client';
import { CorporateButton } from './corporate-button';
import { FamilyTree } from './family-tree';
import { KitCallout, KitChoice, KitTag, KitTheme } from './kit-theme';
import { placeholderStyle, WEALFLOW_THEME } from './wealflow-theme';

const pageInfo = PAGE_INFO;

type PersonNode = { id: string; name?: { firstName?: string | null; lastName?: string | null } | null; city?: string | null; dateOfBirth?: string | null };
// type PendingNode = { personId?: string | null; extractedDocumentId?: string | null; extractionState?: string | null };
type PendingNode = { personId?: string | null; extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null };
type CompanyNode = { id: string; name?: string | null };
// type CompanyPendingNode = { companyId?: string | null; extractedDocumentId?: string | null; extractionState?: string | null };
type CompanyPendingNode = { companyId?: string | null; extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null };

type Clients = {
  cards: ClientCard[];
  companyCards: CompanyCard[];
  companyCount: number;
  ownedBy: Map<string, OwnedCompany[]>;
  ownersRead: boolean;
  ties: TieRecord[];
  everyone: boolean;
  counts: CountsRead;
};

const loadClients = async (): Promise<Clients> => {
  const client = new CoreApiClient();
  // the counts fail on their own: the cards are still true without them
  const [people, ties, companies, pending, companyPending, ownerFacts] = await Promise.all([
    readAll<PersonNode>(async (after) => {
      const result = await client.query({ people: { __args: paging(after), pageInfo, edges: { node: { id: true, name: { firstName: true, lastName: true }, city: true, dateOfBirth: true } } } } as never);
      return (result as { people?: Page<PersonNode> }).people;
    }),
    readAll<TieRecord>(async (after) => {
      const result = await client.query({
        familyTies: { __args: { ...paging(after), filter: { status: { eq: 'CONFIRMED' } } }, pageInfo, edges: { node: { id: true, status: true, kind: true, personId: true, relativeId: true, confirmedAt: true } } },
      } as never);
      return (result as { familyTies?: Page<TieRecord> }).familyTies;
    }),
    readAll<CompanyNode>(async (after) => {
      const result = await client.query({ companies: { __args: paging(after), pageInfo, edges: { node: { id: true, name: true } } } } as never);
      return (result as { companies?: Page<CompanyNode> }).companies;
    }),
    readAll<PendingNode>(async (after) => {
      const result = await client.query({
        // extractedFacts: { __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { personId: { is: 'NOT_NULL' } }, NOT_A_BLANK_LINE] } }, pageInfo, edges: { node: { personId: true, extractedDocumentId: true, extractionState: true } } },
        extractedFacts: { __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { personId: { is: 'NOT_NULL' } }, NOT_A_BLANK_LINE] } }, pageInfo, edges: { node: { personId: true, extractedDocumentId: true, extractionState: true, holdReason: true } } },
      } as never);
      return (result as { extractedFacts?: Page<PendingNode> }).extractedFacts;
    }).catch(() => null),
    readAll<CompanyPendingNode>(async (after) => {
      const result = await client.query({
        // extractedFacts: { __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { companyId: { is: 'NOT_NULL' } }, NOT_A_BLANK_LINE] } }, pageInfo, edges: { node: { companyId: true, extractedDocumentId: true, extractionState: true } } },
        extractedFacts: { __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { companyId: { is: 'NOT_NULL' } }, NOT_A_BLANK_LINE] } }, pageInfo, edges: { node: { companyId: true, extractedDocumentId: true, extractionState: true, holdReason: true } } },
      } as never);
      return (result as { extractedFacts?: Page<CompanyPendingNode> }).extractedFacts;
    }).catch(() => null),
    // read only: the Schedule 50 rows the Owners tab links from; failed or capped, every company keeps its own card
    readAll<CompanyFact>(async (after) => {
      const result = await client.query({
        extractedFacts: {
          __args: { ...paging(after), filter: { and: [{ companyId: { is: 'NOT_NULL' } }, { fieldName: { in: OWNER_FIELDS } }] } },
          pageInfo,
          edges: { node: { id: true, companyId: true, fieldName: true, extractedValue: true, editedValue: true, status: true, holdReason: true, partyIndex: true, extractedDocumentId: true, pageNumber: true, boxX: true, boxY: true, boxWidth: true, boxHeight: true } },
        },
      } as never);
      return (result as { extractedFacts?: Page<CompanyFact> }).extractedFacts;
    }).catch(() => null),
  ]);
  const clientPeople = people.nodes.map(
    (node): ClientPerson => ({ id: node.id, firstName: node.name?.firstName ?? '', lastName: node.name?.lastName ?? '', city: node.city ?? '', dateOfBirth: node.dateOfBirth ?? null }),
  );
  // const toCheckByPerson = countDocumentsToCheck((pending?.nodes ?? []).map((node) => ({ personId: node.personId ?? null, documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null })));
  const toCheckByPerson = countDocumentsToCheck((pending?.nodes ?? []).map((node) => ({ personId: node.personId ?? null, documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null, holdReason: node.holdReason ?? null })));
  const toCheckByCompany = countDocumentsToCheck(
    // (companyPending?.nodes ?? []).map((node) => ({ personId: node.companyId ?? null, documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null })),
    (companyPending?.nodes ?? []).map((node) => ({ personId: node.companyId ?? null, documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null, holdReason: node.holdReason ?? null })),
  );
  const ownedCompanies = companies.nodes.map((node): OwnedCompany => ({ id: node.id, name: node.name?.trim() || 'Unnamed company' }));
  const { read: ownersRead, owners } = ownersFromRead(ownerFacts, {
    people: clientPeople.map((person) => ({ id: person.id, firstName: person.firstName, lastName: person.lastName })),
    companies: companies.nodes.map((node) => ({ id: node.id, name: node.name ?? '', businessNumber: null })),
  });
  return {
    cards: buildClientCards({ people: clientPeople, ties: ties.nodes, toCheckByPerson }),
    // a company with an owner on file is reached from the team’s card, through Corporate
    companyCards: buildCompanyCards({ companies: companies.nodes.filter((node) => !owners.has(node.id)).map((node) => ({ id: node.id, name: node.name ?? '' })), toCheckByCompany }),
    companyCount: companies.nodes.length,
    ownedBy: companiesByPerson(owners, ownedCompanies),
    ownersRead,
    ties: ties.nodes,
    everyone: people.complete && ties.complete && companies.complete,
    counts: pending === null || companyPending === null ? 'failed' : pending.complete && companyPending.complete ? 'all' : 'capped',
  };
};

// One callout for whatever didn't load, so Try again is offered once.
const unreadTitle = (countsFailed: boolean, ownersRead: boolean): string =>
  countsFailed && !ownersRead ? 'Part of this page couldn’t be read' : countsFailed ? 'Documents to check couldn’t be counted' : 'Company owners couldn’t be read';

const unreadWords = (countsFailed: boolean, ownersRead: boolean): string =>
  [
    'Every client is still listed.',
    ...(countsFailed ? ['The “to check” counts and filter are off until this loads.'] : []),
    ...(ownersRead ? [] : ['Each company has its own card, and no Corporate buttons show, until owners load.']),
  ].join(' ');

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; clients: Clients };

const openPerson = (id: string) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'person', objectRecordId: id });
const openCompany = (id: string) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'company', objectRecordId: id });
const openPeople = () => void navigate(AppPath.RecordIndexPage, { objectNamePlural: 'people' });

type GridEntry = { kind: 'family'; card: ClientCard } | { kind: 'company'; card: CompanyCard };

const ClientsView = () => {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [asList, setAsList] = useState(false);
  const [onlyToCheck, setOnlyToCheck] = useState(false);
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  const [treeKey, setTreeKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoaded({ kind: 'loading' });
    loadClients()
      .then((clients) => {
        if (active) setLoaded({ kind: 'ready', clients });
      })
      .catch(() => {
        if (active) setLoaded({ kind: 'failed' });
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  if (loaded.kind === 'loading') {
    return (
      <Frame busy>
        <Heading level={1} size="lg">
          Clients
        </Heading>
        <div style={style().directory} aria-hidden>
          {[0, 1, 2].map((placeholder) => (
            <Skeleton key={placeholder} style={style().placeholder} />
          ))}
        </div>
      </Frame>
    );
  }

  if (loaded.kind === 'failed') {
    return (
      <Frame>
        <Heading level={1} size="lg">
          Clients
        </Heading>
        <KitCallout
          role="alert"
          status="warning"
          fullWidth
          title="Your clients couldn’t be loaded"
          description="Nothing was changed. Check your connection, then try again."
          action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
        />
      </Frame>
    );
  }

  const { clients } = loaded;
  const treeCard = treeKey === null ? undefined : clients.cards.find((card) => card.key === treeKey);

  if (treeCard !== undefined) {
    const rows = familyTreeRows(treeCard, clients.ties);
    return (
      <Frame>
        <div style={style().split}>
          <div style={style().stack}>
            <Heading level={1} size="lg">
              {treeCard.title}
            </Heading>
            <Text color="secondary">{treeSublineWords(treeCard)}</Text>
          </div>
          <Button variant="outline" onClick={() => setTreeKey(null)}>
            Back to clients
          </Button>
        </div>
        <FamilyTree label={`${treeCard.title}, by generation`} rows={rows} leadWord="Client" onOpen={openPerson} />
      </Frame>
    );
  }

  const countsFailed = clients.counts === 'failed';
  const onlyWaiting = onlyToCheck && !countsFailed;
  const searched = searchClientCards(clients.cards, search);
  const families = onlyWaiting ? withDocumentsToCheck(searched) : searched;
  const searchedCompanies = searchCompanyCards(clients.companyCards, search);
  const companies = onlyWaiting ? companyCardsToCheck(searchedCompanies) : searchedCompanies;
  // one grid for every client, by name; each card says its own kind
  const entries: GridEntry[] = [...families.map((card): GridEntry => ({ kind: 'family', card })), ...companies.map((card): GridEntry => ({ kind: 'company', card }))].sort((left, right) =>
    left.card.title.localeCompare(right.card.title),
  );
  const shownCount = entries.length;
  const hasAnyClient = clients.cards.length + clients.companyCards.length > 0;
  const isOpen = (card: ClientCard) => openKeys.includes(card.key);
  const toggleOpen = (card: ClientCard) => setOpenKeys((keys) => (keys.includes(card.key) ? keys.filter((key) => key !== card.key) : [...keys, card.key]));
  const moreButton = (card: ClientCard) =>
    card.members.length > SHOWN_ON_A_CARD ? (
      <Button variant="outline" size="sm" aria-expanded={isOpen(card)} onClick={() => toggleOpen(card)}>
        {isOpen(card) ? 'Show fewer' : `+${card.members.length - SHOWN_ON_A_CARD} more`}
      </Button>
    ) : null;
  const membersOf = (card: ClientCard) => (isOpen(card) ? card.members : card.members.slice(0, SHOWN_ON_A_CARD));
  const treeButton = (card: ClientCard) => (
    <Button variant="outline" data-card-action aria-label={`Family tree: ${card.title}`} onClick={() => setTreeKey(card.key)}>
      Family tree
    </Button>
  );
  const toCheckPill = (count: number) => (count > 0 ? <KitTag color="orange">{toCheckWords(count)}</KitTag> : null);
  const memberOf = (member: ClientMember) => <Member member={member} companies={clients.ownedBy.get(member.id) ?? []} />;
  const summary = [summaryWords(clients.cards), ...(clients.companyCount > 0 ? [companiesWords(clients.companyCount)] : [])].join(' · ');

  return (
    <Frame>
      <div style={style().split}>
        <div style={style().stack}>
          <Heading level={1} size="lg">
            Clients
          </Heading>
          <Text color="secondary">{summary}</Text>
        </div>
        <AddClient />
        <div style={style().tools}>
          <div style={style().search}>
            {/* the kit's SearchInput entry pulls its date pickers into the bundle; these two primitives are what it is made of */}
            <InputGroup startElement={<IconSearch size={16} aria-hidden />}>
              <Input type="search" aria-label="Search clients by name" placeholder="Search clients by name" value={search} onChange={(event) => setSearch(event.target.value)} />
            </InputGroup>
          </div>
          <ButtonGroup attached variant="outline" role="group" aria-label="View">
            <KitChoice chosen={!asList} onClick={() => setAsList(false)}>
              Cards
            </KitChoice>
            <KitChoice chosen={asList} onClick={() => setAsList(true)}>
              List
            </KitChoice>
          </ButtonGroup>
          <Text render={<label />} style={style().check}>
            <Checkbox checked={onlyWaiting} disabled={countsFailed} onCheckedChange={(checked) => setOnlyToCheck(checked === true)} />
            Only with documents to check
          </Text>
        </div>
      </div>

      {!clients.everyone && <Text color="secondary">You have more clients than this page can show at once. Search People for anyone missing here.</Text>}
      {clients.counts === 'capped' && <Text color="secondary">{cappedCountsWords(onlyToCheck)}</Text>}
      {(countsFailed || !clients.ownersRead) && (
        <KitCallout
          role="alert"
          status="warning"
          fullWidth
          title={unreadTitle(countsFailed, clients.ownersRead)}
          description={unreadWords(countsFailed, clients.ownersRead)}
          action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
        />
      )}

      <div role="status">
        {!hasAnyClient && (
          <KitCallout status="info" fullWidth title="No clients yet" description="A client appears here once a person or a company is added." action={<Button variant="outline" onClick={openPeople}>Open People</Button>} />
        )}
        {hasAnyClient && shownCount === 0 && (
          <KitCallout
            status="info"
            fullWidth
            title={search.trim() !== '' ? 'No client has that name' : 'No client has documents to check'}
            description={search.trim() !== '' && onlyToCheck ? 'Only clients with documents to check are listed.' : undefined}
            action={
              <Button variant="outline" onClick={() => { setSearch(''); setOnlyToCheck(false); }}>
                Show all clients
              </Button>
            }
          />
        )}
      </div>

      {!asList && shownCount > 0 && (
        <ul aria-label="Clients, one card a family or company" style={style().directory}>
          {entries.map((entry) => (
            <li key={entry.card.key} style={style().directoryItem}>
              <Card.Root fullWidth data-wf-glass="" style={style().card} render={<article aria-label={entry.card.title} />}>
                <Card.Content style={style().cardBody}>
                  {entry.kind === 'company' ? (
                    <div style={style().cardHead}>
                      <Button variant="ghost" style={style().nameButton} onClick={() => openCompany(entry.card.companyId)}>
                        <span style={style().memberHead}>
                          <Avatar name={entry.card.title} size="lg" shape="square" />
                          <span style={style().headWords}>
                            {/* a button holds no heading; the card's own name carries it */}
                            <Heading level={2} size="sm" render={<span />} style={style().cardTitle}>
                              {entry.card.title}
                            </Heading>
                          </span>
                        </span>
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div style={style().cardHead}>
                        <span style={style().headWords}>
                          <Heading level={2} size="sm" style={style().cardTitle}>
                            {entry.card.title}
                          </Heading>
                          <Text color="secondary" size="sm">
                            {familyLineWords(entry.card, clients.ownedBy)}
                          </Text>
                        </span>
                        {treeButton(entry.card)}
                      </div>
                      <ul aria-label={`People in ${entry.card.title}`} style={style().people}>
                        {entry.card.members.map((member) => (
                          <li key={member.id}>{memberOf(member)}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </Card.Content>
              </Card.Root>
            </li>
          ))}
        </ul>
      )}

      {asList && shownCount > 0 && (
        <div role="table" aria-label="Clients, one row a family or company" style={style().table}>
          <div role="row" data-client-row data-client-head style={style().headRow}>
            <span role="columnheader" style={style().nameCell}>Client</span>
            <span role="columnheader" style={style().peopleCell}>People</span>
            <span role="columnheader" style={style().statusCell}>To check</span>
            <span role="columnheader" style={style().endCell}>
              <span style={style().hidden}>Actions</span>
            </span>
          </div>
          {entries.map((entry) => (
            <div role="row" data-client-row key={entry.card.key} style={style().row}>
              <span role="cell" style={style().nameCell}>
                <Text weight="medium">{entry.card.title}</Text>
                {entry.kind === 'family' && <Text color="secondary">{cardSublineWords(entry.card)}</Text>}
              </span>
              <span role="cell" data-client-people style={style().peopleCell}>
                {entry.kind === 'family' && (
                  <>
                    {membersOf(entry.card).map((member) => (
                      <span key={member.id} style={style().listMember}>
                        {memberOf(member)}
                      </span>
                    ))}
                    {moreButton(entry.card)}
                  </>
                )}
              </span>
              <span role="cell" style={style().statusCell}>
                {toCheckPill(entry.card.toCheck)}
              </span>
              <span role="cell" style={style().endCell}>
                {entry.kind === 'family' ? (
                  treeButton(entry.card)
                ) : (
                  <Button variant="outline" size="sm" onClick={() => openCompany(entry.card.companyId)}>
                    Open company
                  </Button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </Frame>
  );
};

type FrameProps = { busy?: boolean; children: ReactNode };

const Frame = ({ busy, children }: FrameProps) => (
  <KitTheme>
    <section aria-label="Clients" aria-busy={busy === true} style={style().frame}>
      {children}
    </section>
  </KitTheme>
);

type MemberProps = { member: ClientMember; companies: readonly OwnedCompany[] };

// The name opens the person's page, as in the old app; Corporate, the company they own.
const Member = ({ member, companies }: MemberProps) => (
  <span style={style().memberRow}>
    <Button variant="ghost" style={style().nameButton} onClick={() => openPerson(member.id)}>
      <span style={style().memberHead}>
        <Avatar name={member.name} size="lg" shape="circle" />
        <span style={style().nameWords}>{member.name}</span>
      </span>
    </Button>
    <CorporateButton name={member.name} companies={companies} onCompany={openCompany} />
  </span>
);

// Built on first render, not on load: Twenty's CLI loads this file with the kit stood in by a
// stub to read the manifest, and a kit value touched at load would drop the screen from the app.
const buildStyles = () => {
  const { spacing, font } = themeCssVariables;
  const { look } = WEALFLOW_THEME;
  const plainList = { listStyle: 'none', margin: 0, padding: 0 } as const;
  return {
    frame: { display: 'flex', flexDirection: 'column', gap: spacing[4], padding: spacing[4], minWidth: 0, boxSizing: 'border-box' },
    split: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: spacing[4], flexWrap: 'wrap' },
    stack: { display: 'flex', flexDirection: 'column', gap: spacing[1], minWidth: 0 },
    tools: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: spacing[3], flexWrap: 'wrap', flex: '1 1 480px', minWidth: 0 },
    search: { flex: '1 1 240px', maxWidth: 320, minWidth: 0 },
    check: { display: 'inline-flex', alignItems: 'center', gap: spacing[2], minHeight: spacing[8] },
    directory: { ...plainList, columns: '320px', columnGap: spacing[4] },
    directoryItem: { breakInside: 'avoid', marginBottom: spacing[4], minWidth: 0 },
    placeholder: { ...placeholderStyle(160), breakInside: 'avoid', marginBottom: spacing[4] },
    card: { boxSizing: 'border-box', minWidth: 0, background: look.card.background, backdropFilter: 'blur(20px) saturate(170%)', WebkitBackdropFilter: 'blur(20px) saturate(170%)', ['--card-section-background-color' as string]: 'transparent', border: `1px solid ${look.card.edge}`, borderRadius: look.card.radius, boxShadow: 'inset 0 1px 0 color-mix(in srgb, white 14%, transparent), 0 8px 30px color-mix(in srgb, black 22%, transparent)' },
    cardBody: { display: 'flex', flexDirection: 'column', minWidth: 0, boxSizing: 'border-box', padding: `${spacing[1]} ${spacing[2]} ${spacing[2]}` },
    cardHead: { display: 'flex', alignItems: 'center', gap: spacing[3], padding: `${spacing[2]} ${spacing[2]} ${spacing[2]} ${spacing[3]}`, minWidth: 0 },
    headWords: { display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' },
    cardTitle: { margin: 0 },
    people: { ...plainList, display: 'flex', flexDirection: 'column' },
    memberRow: { display: 'flex', alignItems: 'center', gap: spacing[2], minHeight: look.row.height, padding: `0 ${spacing[1]}`, minWidth: 0, boxSizing: 'border-box', borderTop: `1px solid ${look.row.divider}` },
    memberHead: { display: 'flex', alignItems: 'center', gap: spacing[3], minWidth: 0 },
    nameButton: { height: 'auto', minHeight: look.row.height, padding: `0 ${spacing[2]}`, minWidth: 0, flex: '1 1 auto', justifyContent: 'flex-start', textAlign: 'left', fontWeight: font.weight.medium, color: font.color.primary },
    nameWords: { minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' },
    listMember: { display: 'flex', minWidth: 0, flex: '1 1 260px' },
    table: { display: 'flex', flexDirection: 'column', minWidth: 0 },
    headRow: { minHeight: look.row.height, color: look.row.headerColor, fontWeight: look.row.headerWeight, fontSize: font.size.sm },
    row: { minHeight: look.row.height, padding: `${spacing[1]} 0`, borderTop: `1px solid ${look.row.divider}` },
    nameCell: { display: 'flex', flexDirection: 'column', minWidth: 0, overflowWrap: 'anywhere' },
    peopleCell: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[1], minWidth: 0 },
    statusCell: { display: 'flex', alignItems: 'center' },
    endCell: { display: 'flex', justifyContent: 'flex-end' },
    hidden: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());

export default defineFrontComponent({
  universalIdentifier: CLIENTS_VIEW_FRONT_COMPONENT_ID,
  name: 'clients-view',
  description: 'Every client in family and company cards, with search, a list view, documents to check and the family tree.',
  component: ClientsView,
});
