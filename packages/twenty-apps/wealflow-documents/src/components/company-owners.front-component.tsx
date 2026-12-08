import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';
import { AppPath, navigate, useRecordId } from 'twenty-sdk/front-component';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button } from 'twenty-ui/primitives/input';
import { Card } from 'twenty-ui/primitives/surfaces';
import { Heading, Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import { type TreeTile } from '../clients/clients-model';
import { PAGE_INFO, type Page, paging, readAll } from '../clients/read-all';
import { COMPANY_OWNERS_FRONT_COMPONENT_ID } from '../company/org-tree-ids';
import {
  buildOrgTree,
  type Check,
  type DirectoryCompany,
  type DirectoryPerson,
  type OrgFact,
  type OrgTree,
  OWNER_FIELDS,
  ownersIntroWords,
  STOPPED_WORDS,
  type Target,
  THIS_COMPANY,
  totalsWords,
} from '../company/org-tree-model';
import { FamilyTree } from './family-tree';
import { KitCallout, KitTheme } from './kit-theme';

type PersonNode = { id: string; name?: { firstName?: string | null; lastName?: string | null } | null };
type CompanyNode = { id: string; name?: string | null; businessNumber?: string | null };

type Owners = { tree: OrgTree; everyName: boolean; everyFact: boolean };

// Null when the company is not there to read. Only reads: no shareholder name ever becomes a record.
const loadOwners = async (companyId: string): Promise<Owners | null> => {
  const client = new CoreApiClient();
  const [company, people, companies] = await Promise.all([
    client.query({ companies: { __args: { first: 1, filter: { id: { eq: companyId } } }, edges: { node: { id: true, name: true } } } } as never),
    readAll<PersonNode>(async (after) => {
      const result = await client.query({ people: { __args: paging(after), pageInfo: PAGE_INFO, edges: { node: { id: true, name: { firstName: true, lastName: true } } } } } as never);
      return (result as { people?: Page<PersonNode> }).people;
    }),
    readAll<CompanyNode>(async (after) => {
      const result = await client.query({ companies: { __args: paging(after), pageInfo: PAGE_INFO, edges: { node: { id: true, name: true, businessNumber: true } } } } as never);
      return (result as { companies?: Page<CompanyNode> }).companies;
    }),
  ]);
  const found = (company as { companies?: Page<CompanyNode> }).companies?.edges?.[0]?.node;
  if (found === undefined) return null;
  let everyFact = true;
  const tree = await buildOrgTree({
    company: { id: found.id, name: found.name ?? '' },
    directory: {
      people: people.nodes.map((node): DirectoryPerson => ({ id: node.id, firstName: node.name?.firstName ?? '', lastName: node.name?.lastName ?? '' })),
      companies: companies.nodes.map((node): DirectoryCompany => ({ id: node.id, name: node.name ?? '', businessNumber: node.businessNumber ?? null })),
    },
    readFacts: async (ownedId) => {
      const facts = await readAll<OrgFact>(async (after) => {
        const result = await client.query({
          extractedFacts: {
            __args: { ...paging(after), filter: { and: [{ companyId: { eq: ownedId } }, { fieldName: { in: OWNER_FIELDS } }] } },
            pageInfo: PAGE_INFO,
            edges: { node: { id: true, fieldName: true, extractedValue: true, editedValue: true, status: true, holdReason: true, partyIndex: true, extractedDocumentId: true, pageNumber: true, boxX: true, boxY: true, boxWidth: true, boxHeight: true } },
          },
        } as never);
        return (result as { extractedFacts?: Page<OrgFact> }).extractedFacts;
      });
      everyFact &&= facts.complete;
      return facts.nodes;
    },
  });
  return { tree, everyName: people.complete && companies.complete, everyFact };
};

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'missing' } | { kind: 'ready'; owners: Owners };

const TITLE = 'Shareholders';

const openRecord = (target: Target) => void navigate(AppPath.RecordShowPage, { objectNameSingular: target.objectNameSingular, objectRecordId: target.id });
const openReview = (check: Check) =>
  void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: check.documentId }, { page: String(check.pageNumber ?? 1), factId: check.factId });
const openDocuments = () => void navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' });

const CompanyOwnersWidget = () => {
  const companyId = useRecordId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (companyId === null) {
      setLoaded({ kind: 'missing' });
      return;
    }
    let active = true;
    setLoaded({ kind: 'loading' });
    loadOwners(companyId)
      .then((owners) => {
        if (active) setLoaded(owners === null ? { kind: 'missing' } : { kind: 'ready', owners });
      })
      .catch(() => {
        if (active) setLoaded({ kind: 'failed' });
      });
    return () => {
      active = false;
    };
  }, [companyId, attempt]);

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
          title="Shareholders couldn’t load"
          description="Nothing was changed. Check your connection, then try again."
          action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
        />
      </Box>
    );
  }
  if (loaded.kind === 'missing') {
    return (
      <Box>
        <KitCallout status="info" fullWidth title="No company to show here" description="Open this from a company’s page." />
      </Box>
    );
  }

  const { tree, everyName, everyFact } = loaded.owners;
  if (tree.kind === 'empty') {
    const noneRead = tree.noneRead;
    return (
      <Box>
        {noneRead === null ? (
          <KitCallout
            status="info"
            fullWidth
            title="No shareholders read yet"
            description="They show here once this company’s T2 with Schedule 50 is read."
            action={<Button variant="outline" onClick={openDocuments}>Open documents</Button>}
          />
        ) : (
          <KitCallout
            status="info"
            fullWidth
            title="No shareholder could be read"
            description="Schedule 50 was read, but its shareholders weren’t. Check the page in the document."
            action={<Button variant="outline" onClick={() => openReview(noneRead)}>Check it</Button>}
          />
        )}
      </Box>
    );
  }

  const totals = totalsWords(tree.totals);
  // a loop back to this company would only reopen this page
  const canOpen = (tile: TreeTile) => {
    const target = tree.tiles.get(tile.id)?.target ?? null;
    return target !== null && target.id !== companyId;
  };
  const footer = (tile: TreeTile): ReactNode => {
    const shown = tree.tiles.get(tile.id);
    if (shown === undefined || shown.check === null) return null;
    const { target, check } = shown;
    return (
      <span style={style().footer}>
        {check !== null && (
          <Button variant="outline" aria-label={`Check ${shown.name}`} onClick={() => openReview(check)}>
            Check it
          </Button>
        )}
        {target !== null && target.id !== companyId && (
          <Button variant="outline" aria-label={`Open ${shown.name}`} onClick={() => openRecord(target)}>
            Open
          </Button>
        )}
      </span>
    );
  };
  const openTile = (tileId: string) => {
    const target = tree.tiles.get(tileId)?.target;
    if (target !== null && target !== undefined) openRecord(target);
  };

  return (
    <Box>
      <Text color="secondary">{ownersIntroWords(tree)}</Text>
      {totals !== null && <Text color="secondary">{totals}</Text>}
      {tree.stopped !== null && <Text color="secondary">{STOPPED_WORDS[tree.stopped]}</Text>}
      {!everyFact && <Text color="secondary">There are more read values than this page can load, so a shareholder may be missing here.</Text>}
      {!everyName && <Text color="secondary">There are more clients than this page can compare, so a shareholder may be counted as not linked by mistake.</Text>}
      <FamilyTree label="Who owns this company, top down" rows={tree.rows} leadWord={THIS_COMPANY} currentId="company" onOpen={openTile} canOpen={canOpen} footer={footer} />
    </Box>
  );
};

type BoxProps = { busy?: boolean; children: ReactNode };

const Box = ({ busy, children }: BoxProps) => (
  <KitTheme>
    <Card.Root fullWidth style={style().card} render={<section aria-label={TITLE} aria-busy={busy === true} />}>
      <Card.Content style={style().box}>
        <Heading level={2} size="md">
          {TITLE}
        </Heading>
        {children}
      </Card.Content>
    </Card.Root>
  </KitTheme>
);

// Built on first render, not on load: Twenty's CLI loads screens with the kit stood in by a stub.
const buildStyles = () => {
  const { spacing, border } = themeCssVariables;
  return {
    card: { minWidth: 0, boxSizing: 'border-box' },
    box: { display: 'flex', flexDirection: 'column', gap: spacing[3], minWidth: 0 },
    placeholder: { height: 200, borderRadius: border.radius.md },
    footer: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());

export default defineFrontComponent({
  universalIdentifier: COMPANY_OWNERS_FRONT_COMPONENT_ID,
  name: 'company-owners',
  description: 'Who owns a company, read from its T2 Schedule 50, as a tree; a shareholder opens a client only on its business number or one exact name.',
  component: CompanyOwnersWidget,
  widgetAvailability: { pageLayoutType: PageLayoutType.RECORD_PAGE },
});
