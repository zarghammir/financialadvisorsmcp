import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';
import { AppPath, navigate, useRecordId } from 'twenty-sdk/front-component';
import { Avatar } from 'twenty-ui/primitives/data-display';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button, ButtonGroup } from 'twenty-ui/primitives/input';
import { Card } from 'twenty-ui/primitives/surfaces';
import { Heading, Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import { PERSON_FAMILY_FRONT_COMPONENT_ID } from '../clients/clients-ids';
import { type ClientCard, type ClientPerson, countDocumentsToCheck, familyCardAround, familyIdsOf, familyTreeRows, NOT_A_BLANK_LINE, toCheckWords, type TreeRow } from '../clients/clients-model';
import { familyIntroWords, familyListRows, THIS_CLIENT } from '../clients/person-page-model';
import { PAGE_INFO, type Page, paging, readAll, walkTies } from '../clients/read-all';
import type { TieRecord } from '../family-ties/family-tie-rules';
import { FamilySuggestions } from './family-suggestions';
import { FamilyTree } from './family-tree';
import { KitCallout, KitChoice, KitTag, KitTheme } from './kit-theme';
import { listRowStyle, placeholderStyle } from './wealflow-theme';

type PersonNode = { id: string; name?: { firstName?: string | null; lastName?: string | null } | null; city?: string | null; dateOfBirth?: string | null };
// type PendingNode = { personId?: string | null; extractedDocumentId?: string | null; extractionState?: string | null };
type PendingNode = { personId?: string | null; extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null };

type Family = { card: ClientCard; rows: TreeRow[]; everyTie: boolean; everyCount: boolean };

// Null when the person is not there to read. Ties first: they say whose names and counts to read.
const loadFamily = async (personId: string): Promise<Family | null> => {
  const client = new CoreApiClient();
  const ties = await walkTies<TieRecord>(personId, (touching) =>
    readAll<TieRecord>(async (after) => {
      const result = await client.query({
        familyTies: {
          __args: { ...paging(after), filter: { and: [{ status: { eq: 'CONFIRMED' } }, { or: [{ personId: { in: touching } }, { relativeId: { in: touching } }] }] } },
          pageInfo: PAGE_INFO,
          edges: { node: { id: true, status: true, kind: true, personId: true, relativeId: true, confirmedAt: true } },
        },
      } as never);
      return (result as { familyTies?: Page<TieRecord> }).familyTies;
    }),
  );
  const ids = familyIdsOf(personId, ties.nodes);
  const [people, pending] = await Promise.all([
    readAll<PersonNode>(async (after) => {
      const result = await client.query({
        people: { __args: { ...paging(after), filter: { id: { in: ids } } }, pageInfo: PAGE_INFO, edges: { node: { id: true, name: { firstName: true, lastName: true }, city: true, dateOfBirth: true } } },
      } as never);
      return (result as { people?: Page<PersonNode> }).people;
    }),
    readAll<PendingNode>(async (after) => {
      const result = await client.query({
        // extractedFacts: { __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { personId: { in: ids } }, NOT_A_BLANK_LINE] } }, pageInfo: PAGE_INFO, edges: { node: { personId: true, extractedDocumentId: true, extractionState: true } } },
        extractedFacts: { __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { personId: { in: ids } }, NOT_A_BLANK_LINE] } }, pageInfo: PAGE_INFO, edges: { node: { personId: true, extractedDocumentId: true, extractionState: true, holdReason: true } } },
      } as never);
      return (result as { extractedFacts?: Page<PendingNode> }).extractedFacts;
    }),
  ]);
  const card = familyCardAround(personId, {
    people: people.nodes.map((node): ClientPerson => ({ id: node.id, firstName: node.name?.firstName ?? '', lastName: node.name?.lastName ?? '', city: node.city ?? '', dateOfBirth: node.dateOfBirth ?? null })),
    ties: ties.nodes,
    // toCheckByPerson: countDocumentsToCheck(pending.nodes.map((node) => ({ personId: node.personId ?? null, documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null }))),
    toCheckByPerson: countDocumentsToCheck(pending.nodes.map((node) => ({ personId: node.personId ?? null, documentId: node.extractedDocumentId ?? null, extractionState: node.extractionState ?? null, holdReason: node.holdReason ?? null }))),
  });
  if (card === null) return null;
  return { card, rows: familyTreeRows(card, ties.nodes), everyTie: ties.complete && people.complete, everyCount: pending.complete };
};

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'missing' } | { kind: 'ready'; family: Family };

const TITLE = 'Family and links';

const openPerson = (id: string) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'person', objectRecordId: id });

const PersonFamilyWidget = () => {
  const personId = useRecordId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [asList, setAsList] = useState(false);

  useEffect(() => {
    if (personId === null) {
      setLoaded({ kind: 'missing' });
      return;
    }
    let active = true;
    setLoaded({ kind: 'loading' });
    loadFamily(personId)
      .then((family) => {
        if (active) setLoaded(family === null ? { kind: 'missing' } : { kind: 'ready', family });
      })
      .catch(() => {
        if (active) setLoaded({ kind: 'failed' });
      });
    return () => {
      active = false;
    };
  }, [personId, attempt]);

  if (loaded.kind === 'loading') {
    return (
      <Box busy>
        <Skeleton style={style().placeholder} />
      </Box>
    );
  }
  if (loaded.kind === 'failed') {
    return (
      <Box>
        <KitCallout
          role="alert"
          status="warning"
          fullWidth
          title="This client’s family couldn’t be loaded"
          description="Nothing was changed. Check your connection, then try again."
          action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
        />
      </Box>
    );
  }
  if (loaded.kind === 'missing' || personId === null) {
    return (
      <Box>
        <KitCallout status="info" fullWidth title="No client to show here" description="Open this from a person’s page." />
      </Box>
    );
  }

  const { card, rows, everyTie, everyCount } = loaded.family;
  const alone = card.members.length === 1;
  const listed = familyListRows(rows, personId);

  return (
    <Box
      tools={
        alone ? null : (
          <ButtonGroup attached variant="outline" role="group" aria-label="View">
            <KitChoice chosen={!asList} onClick={() => setAsList(false)}>
              Tree
            </KitChoice>
            <KitChoice chosen={asList} onClick={() => setAsList(true)}>
              List
            </KitChoice>
          </ButtonGroup>
        )
      }
    >
      <FamilySuggestions personId={personId} onAnswered={() => setAttempt((count) => count + 1)} />
      <Text color="secondary">{familyIntroWords(card)}</Text>
      {!everyTie && <Text color="secondary">There are more family ties than this page can read, so someone may be missing here.</Text>}
      {!everyCount && <Text color="secondary">There are more values waiting than this page can count, so “to check” may read low.</Text>}
      {!alone && !asList && <FamilyTree label={`${card.title}, by generation`} rows={rows} leadWord={THIS_CLIENT} currentId={personId} onOpen={openPerson} />}
      {!alone && asList && (
        <ul aria-label="Family" style={style().list}>
          {listed.map((relative) => (
            <li key={relative.id} style={style().listRow}>
              <span style={style().person}>
                <Avatar name={relative.name} size="lg" shape="circle" />
                <span style={style().stack}>
                  <Text weight="medium">{relative.name}</Text>
                  <Text color="secondary">{relative.words}</Text>
                </span>
              </span>
              <span style={style().listEnd}>
                {relative.toCheck > 0 && <KitTag color="orange">{toCheckWords(relative.toCheck)}</KitTag>}
                <Button variant="outline" aria-label={`Open ${relative.name}`} onClick={() => openPerson(relative.id)}>
                  Open
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Box>
  );
};

type BoxProps = { busy?: boolean; tools?: ReactNode; children: ReactNode };

const Box = ({ busy, tools, children }: BoxProps) => (
  <KitTheme>
    <Card.Root fullWidth style={style().card} render={<section aria-label={TITLE} aria-busy={busy === true} />}>
      <Card.Content style={style().box}>
        <div style={style().split}>
          <Heading level={2} size="md">
            {TITLE}
          </Heading>
          {tools}
        </div>
        {children}
      </Card.Content>
    </Card.Root>
  </KitTheme>
);

// Built on first render, not on load: Twenty's CLI loads screens with the kit stood in by a stub.
const buildStyles = () => {
  const { spacing } = themeCssVariables;
  return {
    card: { minWidth: 0, boxSizing: 'border-box' },
    box: { display: 'flex', flexDirection: 'column', gap: spacing[3], minWidth: 0 },
    split: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: spacing[3], flexWrap: 'wrap' },
    placeholder: placeholderStyle(200),
    list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
    listRow: listRowStyle(spacing[3]),
    person: { display: 'flex', alignItems: 'center', gap: spacing[3], flex: '1 1 220px', minWidth: 0 },
    stack: { display: 'flex', flexDirection: 'column', minWidth: 0, overflowWrap: 'anywhere' },
    listEnd: { display: 'flex', alignItems: 'center', gap: spacing[2], flexWrap: 'wrap', marginLeft: 'auto' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());

export default defineFrontComponent({
  universalIdentifier: PERSON_FAMILY_FRONT_COMPONENT_ID,
  name: 'person-family',
  description: 'A client’s confirmed family as a tree or a list; every person opens their own page.',
  component: PersonFamilyWidget,
  widgetAvailability: { pageLayoutType: PageLayoutType.RECORD_PAGE },
});
