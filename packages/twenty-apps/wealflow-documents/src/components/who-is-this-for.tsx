import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { RestApiClient } from 'twenty-client-sdk/rest';
import { AppPath, navigate, openCommandConfirmationModal } from 'twenty-sdk/front-component';
import { IconSearch } from 'twenty-ui/icon';
import { Avatar } from 'twenty-ui/primitives/data-display';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button, Input, InputGroup } from 'twenty-ui/primitives/input';
import { Card } from 'twenty-ui/primitives/surfaces';
import { Heading, Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import {
  ALREADY_LISTED_WORDS,
  attachPromiseWords,
  beforeAttachRows,
  documentKindWord,
  FIELD_WORDS,
  introWords,
  lastNameHintWords,
  LEVEL_WORDS,
  matchedWords,
  MORE_LAST_NAME_WORDS,
  POSSIBLE_WORDS,
  POSSIBLE_WHY_WORDS,
  possibleWhy,
  type PossibleWhy,
  refusalWords,
  savedTitleWords,
  savedWords,
  setByWords,
  SIN_KEPT_WORDS,
  startsWithWords,
} from '../person-from-documents/attach-words';
import { lastNameHints, lastNameHintsToFetch, nameSearchFilter, notListedAbove, sameLastNameFilter } from '../person-from-documents/client-name-search';
import type {
  AttachPreviewResponse,
  ConfirmPersonNote,
  ConfirmPersonResponse,
  FillResult,
  PersonMatchesResponse,
} from '../person-from-documents/handle-person-request';
import { clientQuestionOpen, onlyCandidate, questionKind } from '../review/check-answers-words';
import { PANE_COLORS } from '../review/facts-pane-model';
import { KitCallout, KitTag, KitTheme } from './kit-theme';
import { openReviewOrigin } from './open-review-origin';
import { nextStepWords, type ReviewOrigin } from '../review/review-origin';

// the kit's outline edge is under 3:1 on the box; the pane's edge passes in both themes
const EDGE = { borderColor: PANE_COLORS.controlEdge };

type Matches = Extract<PersonMatchesResponse, { ok: true }>;
type Preview = Extract<AttachPreviewResponse, { ok: true }>;
// type Found = { id: string; name: string };
// the name's parts and the date of birth only say why a last-name hint is listed (walkthrough 11-25)
type Found = { id: string; name: string; firstName?: string; lastName?: string; dateOfBirth?: string | null };

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'refused'; code: string }
  | { kind: 'ready'; matches: Matches; create: AttachPreviewResponse | undefined };

type Step =
  | { kind: 'choose' }
  | { kind: 'checking'; personId: string; name: string }
  // | { kind: 'confirm'; personId: string; name: string; preview: Preview; lastNameOnly: boolean }
  | { kind: 'confirm'; personId: string; name: string; preview: Preview; lastNameOnly: boolean; why: PossibleWhy }
  | { kind: 'saved'; personId: string; name: string | null; rows: FillResult[]; notes: ConfirmPersonNote[] };

type Trouble = { code: string | undefined; name?: string } | undefined;

type WhoIsThisForProps = {
  documentId: string;
  personId?: string | null;
  documentFamily?: string | null;
  origin?: ReviewOrigin | null;
  clientSetBy?: string | null;
  // every answer decided: the next document becomes the one filled next step
  reviewFinished?: boolean;
  // told whenever whose-is-it starts or stops being the open question, so Review can show it alone
  onQuestionOpen?: (open: boolean) => void;
};

const NO_HINTS: { shown: Found[]; more: boolean } = { shown: [], more: false };

const post = async <TAnswer,>(path: string, body: unknown): Promise<TAnswer> => (await new RestApiClient().post(path, body)) as TAnswer;

const findPeople = async (filter: object, first = 6): Promise<Found[]> => {
  const result = await new CoreApiClient().query({
    people: {
      __args: { first, filter },
      // edges: { node: { id: true, name: { firstName: true, lastName: true } } },
      edges: { node: { id: true, name: { firstName: true, lastName: true }, dateOfBirth: true } },
    },
  } as never);
  // return (result.people?.edges ?? []).map(({ node }) => ({
  //   id: node.id as string,
  //   name: [node.name?.firstName, node.name?.lastName].filter(Boolean).join(' ') || 'Unnamed client',
  // }));
  type PersonNode = { id: string; name?: { firstName?: string | null; lastName?: string | null } | null; dateOfBirth?: string | null };
  return ((result as { people?: { edges?: { node: PersonNode }[] } }).people?.edges ?? []).map(({ node }) => ({
    id: node.id,
    name: [node.name?.firstName, node.name?.lastName].filter(Boolean).join(' ') || 'Unnamed client',
    firstName: node.name?.firstName ?? '',
    lastName: node.name?.lastName ?? '',
    dateOfBirth: node.dateOfBirth ?? null,
  }));
};

export const WhoIsThisFor = ({ documentId, personId, documentFamily, origin, clientSetBy, reviewFinished = false, onQuestionOpen }: WhoIsThisForProps) => {
  const kind = documentKindWord(documentFamily);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const [trouble, setTrouble] = useState<Trouble>(undefined);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Found[] | 'searching' | 'failed'>([]);
  const [possible, setPossible] = useState<{ shown: Found[]; more: boolean }>(NO_HINTS);
  const [expanded, setExpanded] = useState(false);
  // an answer for a document the page has since left is dropped
  const shownDocument = useRef(documentId);
  shownDocument.current = documentId;

  useEffect(() => {
    let active = true;
    setLoaded({ kind: 'loading' });
    setStep(personId ? { kind: 'saved', personId, name: null, rows: [], notes: [] } : { kind: 'choose' });
    setTrouble(undefined);
    setSearch('');
    setPossible(NO_HINTS);
    setExpanded(false);
    if (personId) return;
    const load = async () => {
      const matches = await post<PersonMatchesResponse>('/s/person-matches', { documentId });
      if (!active) return;
      if (!matches.ok) return setLoaded({ kind: 'refused', code: matches.code });
      if (matches.linkedPersonId !== null) {
        setStep({ kind: 'saved', personId: matches.linkedPersonId, name: null, rows: [], notes: [] });
        return setLoaded({ kind: 'ready', matches, create: undefined });
      }
      // what a new client would start with; a failure here only hides that table
      const create = await post<AttachPreviewResponse>('/s/person-attach-preview', { documentId, create: true }).catch(() => undefined);
      if (!active) return;
      setLoaded({ kind: 'ready', matches, create });
      // people who share only the last name are a hint; a failure here only hides the hint
      const sameLastName = sameLastNameFilter(matches.lastName);
      const suggestedIds = matches.matches.map((match) => match.personId);
      const hints = sameLastName === undefined ? [] : await findPeople(sameLastName, lastNameHintsToFetch(suggestedIds.length)).catch(() => []);
      if (active) setPossible(lastNameHints(hints, suggestedIds));
    };
    load().catch(() => {
      if (active) setLoaded({ kind: 'failed' });
    });
    return () => {
      active = false;
    };
  }, [documentId, personId, attempt]);

  useEffect(() => {
    const filter = nameSearchFilter(search);
    if (filter === undefined) return setFound([]);
    let active = true;
    setFound('searching');
    const timer = setTimeout(() => {
      findPeople(filter)
        .then((people) => {
          if (active) setFound(people);
        })
        .catch(() => {
          if (active) setFound('failed');
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search]);

  // why a last-name hint is listed: the same full name with no date of birth to compare says so (walkthrough 11-25)
  const hintWhy = (person: Found): PossibleWhy =>
    loaded.kind === 'ready'
      ? possibleWhy(`${loaded.matches.firstName} ${loaded.matches.lastName}`, loaded.matches.hasDateOfBirth, {
          firstName: person.firstName ?? '',
          lastName: person.lastName ?? '',
          dateOfBirth: person.dateOfBirth,
        })
      : 'lastName';

  const check = async (chosen: Found) => {
    setTrouble(undefined);
    setStep({ kind: 'checking', personId: chosen.id, name: chosen.name });
    try {
      const preview = await post<AttachPreviewResponse>('/s/person-attach-preview', { documentId, link: chosen.id });
      if (shownDocument.current !== documentId) return;
      if (preview.ok) {
        const lastNameOnly = possible.shown.some((person) => person.id === chosen.id);
        // return setStep({ kind: 'confirm', personId: chosen.id, name: preview.displayName || chosen.name, preview, lastNameOnly });
        const why = lastNameOnly ? hintWhy(chosen) : 'lastName';
        return setStep({ kind: 'confirm', personId: chosen.id, name: preview.displayName || chosen.name, preview, lastNameOnly, why });
      }
      setTrouble({ code: preview.code, name: chosen.name });
    } catch {
      if (shownDocument.current !== documentId) return;
      setTrouble({ code: undefined });
    }
    setStep({ kind: 'choose' });
  };

  const save = async (body: { link: string } | { create: true }, name: string) => {
    if (busy) return;
    setBusy(true);
    setTrouble(undefined);
    try {
      const answer = await post<ConfirmPersonResponse>('/s/confirm-person', { documentId, ...body });
      if (shownDocument.current !== documentId) return;
      // the saved line is the attach's own answer, not the table shown before it
      if (answer.ok) setStep({ kind: 'saved', personId: answer.personId, name, rows: answer.fill ?? [], notes: answer.notes });
      else setTrouble({ code: answer.code, name: 'link' in body ? name : undefined });
    } catch {
      if (shownDocument.current === documentId) setTrouble({ code: undefined });
    } finally {
      setBusy(false);
    }
  };

  const create = async (name: string) => {
    const answer = await openCommandConfirmationModal({
      title: `Create ${name}?`,
      subtitle: `A new client is made from this ${kind}, and the ${kind} goes onto their page.`,
      confirmButtonText: 'Create client',
    });
    if (answer === 'confirm') await save({ create: true }, name);
  };

  const questionOpen = clientQuestionOpen({ state: loaded.kind, linked: step.kind === 'saved', needsAnswers: false });
  useEffect(() => {
    onQuestionOpen?.(questionOpen);
  }, [questionOpen, onQuestionOpen]);

  const openClient = (id: string) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'person', objectRecordId: id });

  const problem = trouble === undefined ? null : <Problem code={trouble.code} name={trouble.name} />;

  if (step.kind === 'saved') {
    const details = savedWords({ approvedValues: null, taxYear: null, rows: step.rows, notes: step.notes });
    const setBy = step.personId === personId ? setByWords(clientSetBy) : null;
    return (
      <Box label="Client for this document">
        <div style={style().split}>
          <div style={style().stack}>
            <Heading level={3} size="md">
              {savedTitleWords(kind, step.name)}
            </Heading>
            {setBy !== null && <Text color="secondary">{setBy}</Text>}
            {details !== '' && <Text color="secondary">{details}</Text>}
          </div>
          <KitTag color="green">Attached</KitTag>
        </div>
        <div style={style().actions}>
          {origin && (
            <Button
              variant={reviewFinished ? 'solid' : 'outline'} color={reviewFinished ? 'accent' : 'neutral'}
              style={reviewFinished ? undefined : EDGE}
              onClick={() => void openReviewOrigin(origin)}
            >
              {nextStepWords(origin)}
            </Button>
          )}
          {/* secondary: the answers below, or the next document once they are done, hold the one filled button */}
          <Button variant="outline" style={EDGE} onClick={() => openClient(step.personId)}>
            Open client
          </Button>
        </div>
      </Box>
    );
  }

  if (loaded.kind === 'loading') {
    return (
      <Box label="Who is this for?" busy>
        <Heading level={3} size="md">
          Who is this for?
        </Heading>
        <Skeleton width="60%" height={16} />
        <Skeleton width="100%" height={48} />
      </Box>
    );
  }

  if (loaded.kind !== 'ready') {
    return (
      <Box label="Who is this for?">
        <Heading level={3} size="md">
          Who is this for?
        </Heading>
        {loaded.kind === 'refused' ? (
          <>
            <Problem code={loaded.code} />
            {/* the values are approved beside this box, so it can be asked again without a reload */}
            <div style={style().actions}>
              <Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>
                Check again
              </Button>
            </div>
          </>
        ) : (
          <KitCallout
            status="error"
            fullWidth
            title="Your clients couldn’t be loaded"
            description="Check your connection, then try again. Nothing was attached."
            action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
          />
        )}
      </Box>
    );
  }

  const { matches } = loaded;
  const documentName = `${matches.firstName} ${matches.lastName}`.trim();

  if (step.kind === 'confirm') {
    const { preview } = step;
    // const hint = lastNameHintWords(step.name, preview.keepsSin);
    const hint = lastNameHintWords(step.name, preview.keepsSin, step.why);
    return (
      <Box label={`Attach to ${step.name}?`}>
        <Heading level={3} size="md">
          Attach to {step.name}?
        </Heading>
        {step.lastNameOnly && <KitCallout status="warning" fullWidth title={hint.title} description={hint.body} />}
        <Rows
          caption="What attaching changes on the client"
          head={['Field', 'On the client now', `On this ${kind}`, 'What happens']}
          rows={beforeAttachRows(preview.rows, preview.keepsSin)}
        />
        <Text color="secondary">{attachPromiseWords(kind, preview.rows)}</Text>
        {problem}
        <div style={style().actions}>
          <Button variant="solid" color="accent" loading={busy} disabled={busy} onClick={() => void save({ link: step.personId }, step.name)}>
            Attach to {step.name}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => { setTrouble(undefined); setExpanded(true); setStep({ kind: 'choose' }); }}>
            Choose someone else
          </Button>
        </div>
      </Box>
    );
  }

  const checkingId = step.kind === 'checking' ? step.personId : null;
  const newClient = loaded.create?.ok === true ? loaded.create : undefined;
  const dateOfBirth = newClient?.rows.find((row) => row.field === 'dateOfBirth')?.onDocument ?? null;
  const noMatch = matches.matches.length === 0;
  const nobodyListed = noMatch && possible.shown.length === 0;
  const listedIds = [...matches.matches.map((match) => match.personId), ...possible.shown.map((person) => person.id)];
  const foundBelow = Array.isArray(found) ? notListedAbove(found, listedIds) : [];
  const only = expanded ? null : onlyCandidate(matches.matches, possible.shown);
  if (only !== null) {
    const question = `Is this ${only.displayName}’s ${questionKind(documentFamily)}?`;
    const same = matchedWords(only.matchedFacts);
    return (
      <Box label={question}>
        <Heading level={3} size="md">
          {question}
        </Heading>
        <Text color="secondary">{`${same === '' ? '' : `${same}. `}We ask only when we aren’t sure.`}</Text>
        {problem}
        <div style={style().actions}>
          <Button variant="solid" color="accent" loading={checkingId === only.personId} disabled={checkingId !== null || busy} onClick={() => void check({ id: only.personId, name: only.displayName })}>
            {`Yes, it’s ${only.displayName}’s`}
          </Button>
          <Button variant="outline" disabled={checkingId !== null || busy} onClick={() => setExpanded(true)}>
            Someone else
          </Button>
        </div>
      </Box>
    );
  }
  const rowButtons = (person: Found) => (
    <span style={style().actions}>
      <Button variant="outline" disabled={checkingId !== null || busy} onClick={() => openClient(person.id)}>
        View client
      </Button>
      <Button variant="outline" loading={checkingId === person.id} disabled={checkingId !== null || busy} onClick={() => void check(person)}>
        Attach to this client
      </Button>
    </span>
  );

  return (
    <Box label="Who is this for?">
      <div style={style().split}>
        <div style={style().stack}>
          <Heading level={3} size="md">
            Who is this for?
          </Heading>
          <Text color="secondary">
            {introWords({
              kind,
              name: documentName,
              dateOfBirth,
              matches: matches.matches.length,
              compared: { sinCompared: matches.sinCompared === true, hasDateOfBirth: matches.hasDateOfBirth, complete: matches.complete },
            })}
          </Text>
        </div>
        <KitTag color="gray">Not attached yet</KitTag>
      </div>
      {problem}

      {!nobodyListed && (
        <Choices
          label="Clients this document may belong to"
          choices={[
            ...matches.matches.map((match) => ({
              id: match.personId,
              person: <Person name={match.displayName} />,
              sure: <KitTag color={match.level === 'strong' ? 'green' : 'orange'}>{LEVEL_WORDS[match.level]}</KitTag>,
              same: matchedWords(match.matchedFacts),
              action: rowButtons({ id: match.personId, name: match.displayName }),
            })),
            ...possible.shown.map((person) => ({
              id: person.id,
              person: <Person name={person.name} />,
              sure: <KitTag color="gray">{POSSIBLE_WORDS.level}</KitTag>,
              // same: POSSIBLE_WORDS.why,
              same: POSSIBLE_WHY_WORDS[hintWhy(person)],
              action: rowButtons(person),
            })),
          ]}
        />
      )}
      {possible.more && <Text color="secondary">{MORE_LAST_NAME_WORDS}</Text>}
      {!matches.complete && <Text color="secondary">You have more clients than could be compared. If the right one isn’t here, search by name.</Text>}

      {noMatch && newClient !== undefined && (
        <Rows
          caption="What the new client starts with"
          head={['The new client starts with', `From this ${kind}`]}
          rows={[
            ...newClient.rows.map((row) => [FIELD_WORDS[row.field], startsWithWords(row.field, row.onDocument)]),
            ...(newClient.keepsSin ? [['SIN', SIN_KEPT_WORDS]] : []),
          ]}
        />
      )}

      <div style={style().stack}>
        <Text render={<label htmlFor={`who-search-${documentId}`} />} weight="medium">
          {noMatch ? 'Already a client?' : 'Someone else?'}
        </Text>
        {/* the kit's SearchInput entry pulls its date pickers into the bundle; these two primitives are what it is made of */}
        <InputGroup startElement={<IconSearch size={16} aria-hidden />}>
          <Input id={`who-search-${documentId}`} type="search" placeholder="Search your clients by name" value={search} onChange={(event) => setSearch(event.target.value)} />
        </InputGroup>
        <div role="status">
          {found === 'searching' && <Text color="secondary">Searching…</Text>}
          {found === 'failed' && <Text color="secondary">The search didn’t go through. Type the name again.</Text>}
          {Array.isArray(found) && search.trim() !== '' && found.length === 0 && <Text color="secondary">No client has that name. You can create a new client below.</Text>}
          {Array.isArray(found) && found.length > 0 && foundBelow.length === 0 && <Text color="secondary">{ALREADY_LISTED_WORDS}</Text>}
        </div>
        {foundBelow.length > 0 && (
          <Choices label="Clients found by name" choices={foundBelow.map((person) => ({ id: person.id, person: <Person name={person.name} />, action: rowButtons(person) }))} />
        )}
      </div>

      <div style={style().actions}>
        {!nobodyListed && <Text color="secondary">{['Not them?', 'Neither of them?'][matches.matches.length + possible.shown.length - 1] ?? 'None of them?'}</Text>}
        {/* filled only when nobody is listed: with even a weak hint on screen, creating is not the obvious next step */}
        <Button variant={nobodyListed ? 'solid' : 'outline'} color={nobodyListed ? 'accent' : 'neutral'} loading={busy} disabled={busy || checkingId !== null} onClick={() => void create(documentName)}>
          Create new client
        </Button>
      </div>
    </Box>
  );
};

// Box, Notice, Choices, Rows and boxStyle are shared with the company box.
export const Box = ({ label, busy, children }: { label: string; busy?: boolean; children: ReactNode }) => (
  <KitTheme>
    <Card.Root fullWidth style={style().card} render={<section aria-label={label} aria-busy={busy === true} />}>
      <Card.Content style={style().box}>{children}</Card.Content>
    </Card.Root>
  </KitTheme>
);

export const Notice = ({ words }: { words: { title: string; body: string } }) => (
  <KitCallout role="alert" status="warning" fullWidth title={words.title} description={words.body} />
);

const Problem = ({ code, name }: { code: string | undefined; name?: string }) => <Notice words={refusalWords(code, name)} />;

const Person = ({ name }: { name: string }) => (
  <span style={style().person}>
    <Avatar name={name} size="md" shape="circle" />
    <Text weight="medium">{name}</Text>
  </span>
);

export type Choice = { id: string; person: ReactNode; sure?: ReactNode; same?: string; action: ReactNode };

// One client a row, its button always in reach: on a narrow box the row wraps instead of
// pushing the button off the side.
export const Choices = ({ label, choices }: { label: string; choices: Choice[] }) => (
  <ul aria-label={label} style={style().choices}>
    {choices.map((choice) => (
      <li key={choice.id} style={style().choice}>
        <span style={style().choicePerson}>{choice.person}</span>
        {choice.sure !== undefined && <span style={style().choiceSure}>{choice.sure}</span>}
        <Text color="secondary" style={style().choiceSame}>
          {choice.same ?? ''}
        </Text>
        {choice.action}
      </li>
    ))}
  </ul>
);

// The kit has no table. This one is plain table markup laid out with the kit's theme variables.
// numeric: every column after the first holds amounts, set right in figures of one width
export const Rows = ({ caption, head, rows, numeric = false }: { caption: string; head: string[]; rows: ReactNode[][]; numeric?: boolean }) => (
  <div style={style().tableWrap}>
    <table style={style().table}>
      <caption style={style().caption}>{caption}</caption>
      <thead>
        <tr>
          {head.map((title, column) => (
            <th key={column} scope="col" style={column === 0 ? style().labelHeadCell : numeric ? style().numberHeadCell : style().headCell}>
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((cells, row) => (
          <tr key={row}>
            {cells.map((cell, column) => (
              <td key={column} style={column === 0 ? style().labelCell : numeric ? style().numberCell : style().cell}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

// Built on first render, not on load: Twenty's CLI loads this file with the kit stood in by a
// stub to read the manifest, and a kit value touched at load would drop the screen from the app.
const buildStyles = () => {
  const { spacing, font, border } = themeCssVariables;
  const styles = {
    card: { minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' },
    box: { display: 'flex', flexDirection: 'column', gap: spacing[4], minWidth: 0 },
    stack: { display: 'flex', flexDirection: 'column', gap: spacing[2], minWidth: 0 },
    split: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing[4], flexWrap: 'wrap' },
    actions: { display: 'flex', alignItems: 'center', gap: spacing[2], flexWrap: 'wrap' },
    person: { display: 'inline-flex', alignItems: 'center', gap: spacing[2] },
    choices: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
    choice: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: `${spacing[2]} ${spacing[4]}`, padding: `${spacing[2]} 0`, borderTop: `1px solid ${border.color.light}` },
    choicePerson: { flex: '0 1 220px', minWidth: 0 },
    choiceSure: { flex: '0 0 112px' },
    choiceSame: { flex: '1 1 220px', minWidth: 0 },
    // cells wrap, a long email mid-word too, so a phone sees every value and nothing scrolls sideways
    tableWrap: { overflowX: 'auto', maxWidth: '100%' },
    table: { width: '100%', borderCollapse: 'collapse', fontSize: font.size.md, color: font.color.primary },
    caption: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' },
    headCell: { textAlign: 'left', padding: `${spacing[2]} ${spacing[3]} ${spacing[2]} 0`, color: font.color.secondary, fontSize: font.size.sm, fontWeight: font.weight.regular, borderBottom: `1px solid ${border.color.medium}`, whiteSpace: 'normal', overflowWrap: 'anywhere' },
    cell: { padding: `${spacing[2]} ${spacing[3]} ${spacing[2]} 0`, borderBottom: `1px solid ${border.color.light}`, verticalAlign: 'top', whiteSpace: 'normal', overflowWrap: 'anywhere' },
  } satisfies Record<string, CSSProperties>;
  // the label column wraps between words only, so "Date of birth" never splits mid-word
  return {
    ...styles,
    labelHeadCell: { ...styles.headCell, overflowWrap: 'normal' },
    labelCell: { ...styles.cell, overflowWrap: 'normal' },
    // an amount has no space to break at, so it stays whole while the label column gives way
    numberHeadCell: { ...styles.headCell, textAlign: 'right', overflowWrap: 'normal' },
    numberCell: { ...styles.cell, textAlign: 'right', overflowWrap: 'normal', fontVariantNumeric: 'tabular-nums' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());
export const boxStyle = style;
