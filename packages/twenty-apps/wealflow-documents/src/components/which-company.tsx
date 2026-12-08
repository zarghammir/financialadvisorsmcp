import { useEffect, useRef, useState } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { RestApiClient } from 'twenty-client-sdk/rest';
import { AppPath, navigate, openCommandConfirmationModal } from 'twenty-sdk/front-component';
import { Avatar } from 'twenty-ui/primitives/data-display';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button } from 'twenty-ui/primitives/input';
import { Heading, Text } from 'twenty-ui/primitives/typography';

import {
  automaticWords,
  companyIntroWords,
  companyKind,
  companyNotesWords,
  companyRefusalWords,
  companySavedTitleWords,
  MATCH_LABEL_WORDS,
  matchNoteWords,
  matchTagColor,
  MOVE_WORDS,
  newCompanyRows,
  unreadableWords,
} from '../company/company-words';
import { clientQuestionOpen, onlyCandidate, questionKind } from '../review/check-answers-words';
import type { CompanyMatchesResponse, ConfirmCompanyResponse, ConfirmNote } from '../company/handle-company-request';
import { PANE_COLORS } from '../review/facts-pane-model';
import { KitCallout, KitTag } from './kit-theme';
import { Box, boxStyle as style, Choices, Notice, Rows } from './who-is-this-for';
import { openReviewOrigin } from './open-review-origin';
import { nextStepWords, type ReviewOrigin } from '../review/review-origin';

// the kit's outline edge is under 3:1 on the box; the pane's edge passes in both themes
const EDGE = { borderColor: PANE_COLORS.controlEdge };

type Matches = Extract<CompanyMatchesResponse, { ok: true }>;

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'refused'; code: string } | { kind: 'ready'; matches: Matches };

// confirmedHere: linked by this box just now, so the automatic line can't be about it
type Saved = { companyId: string; name: string | null; created: boolean; notes: ConfirmNote[]; confirmedHere: boolean };

type WhichCompanyProps = {
  documentId: string;
  documentFamily?: string | null;
  companyId?: string | null;
  // who set the company: the automatic step says so on the saved line
  companySetBy?: string | null;
  // the automatic step's last code: a name-only link reads differently
  attachOutcome?: string | null;
  origin?: ReviewOrigin | null;
  // every answer decided: the next document becomes the one filled next step
  reviewFinished?: boolean;
  onQuestionOpen?: (open: boolean) => void;
};

const post = async <TAnswer,>(path: string, body: unknown): Promise<TAnswer> => (await new RestApiClient().post(path, body)) as TAnswer;

// A document found already linked on load: the saved line names the company when it can be read.
const companyName = async (companyId: string): Promise<string | null> => {
  const result = await new CoreApiClient().query({
    companies: { __args: { first: 1, filter: { id: { eq: companyId } } }, edges: { node: { id: true, name: true } } },
  });
  const name = result.companies?.edges[0]?.node?.name;
  return typeof name === 'string' && name !== '' ? name : null;
};

// The person box's own parts, for a T2 or a company's financial statements (ticket 972).
export const WhichCompany = ({ documentId, documentFamily, companyId, companySetBy, attachOutcome, origin, reviewFinished = false, onQuestionOpen }: WhichCompanyProps) => {
  const kind = companyKind(documentFamily);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [saved, setSaved] = useState<Saved | undefined>(undefined);
  const [trouble, setTrouble] = useState<{ code: string | undefined } | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // an answer for a document the page has since left is dropped
  const shownDocument = useRef(documentId);
  shownDocument.current = documentId;

  useEffect(() => {
    let active = true;
    setLoaded({ kind: 'loading' });
    setSaved(companyId ? { companyId, name: null, created: false, notes: [], confirmedHere: false } : undefined);
    setTrouble(undefined);
    setExpanded(false);
    const nameSaved = (linkedId: string) =>
      companyName(linkedId)
        .then((name) => {
          if (active && name !== null) setSaved((current) => (current?.companyId === linkedId ? { ...current, name } : current));
        })
        .catch(() => undefined);
    if (companyId) {
      void nameSaved(companyId);
      return () => {
        active = false;
      };
    }
    const load = async () => {
      const matches = await post<CompanyMatchesResponse>('/s/company-matches', { documentId });
      if (!active) return;
      if (!matches.ok) return setLoaded({ kind: 'refused', code: matches.code });
      if (matches.linkedCompanyId !== null) {
        setSaved({ companyId: matches.linkedCompanyId, name: null, created: false, notes: [], confirmedHere: false });
        void nameSaved(matches.linkedCompanyId);
      }
      setLoaded({ kind: 'ready', matches });
    };
    load().catch(() => {
      if (active) setLoaded({ kind: 'failed' });
    });
    return () => {
      active = false;
    };
  }, [documentId, companyId, attempt]);

  const save = async (body: { link: string } | { create: true }, name: string, key: string) => {
    if (busy !== null) return;
    setBusy(key);
    setTrouble(undefined);
    try {
      const answer = await post<ConfirmCompanyResponse>('/s/confirm-company', { documentId, ...body });
      if (shownDocument.current !== documentId) return;
      if (answer.ok) setSaved({ companyId: answer.companyId, name, created: answer.created, notes: answer.notes, confirmedHere: true });
      else setTrouble({ code: answer.code });
    } catch {
      if (shownDocument.current === documentId) setTrouble({ code: undefined });
    } finally {
      setBusy(null);
    }
  };

  const create = async (name: string) => {
    const answer = await openCommandConfirmationModal({
      title: `Create ${name}?`,
      subtitle: `A new company is made from ${kind.the}, and ${kind.the} ${kind.is} linked to it.`,
      confirmButtonText: 'Create company',
    });
    if (answer === 'confirm') await save({ create: true }, name, 'create');
  };

  const questionOpen = clientQuestionOpen({
    state: loaded.kind,
    linked: saved !== undefined,
    needsAnswers: loaded.kind === 'ready' && (loaded.matches.conflicting.length > 0 || loaded.matches.name === null),
  });
  useEffect(() => {
    onQuestionOpen?.(questionOpen);
  }, [questionOpen, onQuestionOpen]);

  const openCompany = (id: string) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'company', objectRecordId: id });
  const checkAgain = (
    <div style={style().actions}>
      <Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>
        Check again
      </Button>
    </div>
  );

  if (saved !== undefined) {
    const automatic = saved.confirmedHere ? undefined : automaticWords(companySetBy, attachOutcome);
    const notes = companyNotesWords(saved.notes);
    return (
      <Box label="Company for this document">
        <div style={style().split}>
          <div style={style().stack}>
            <Heading level={3} size="md">
              {companySavedTitleWords(documentFamily, saved.name, saved.created)}
            </Heading>
            {automatic !== undefined && <Text color="secondary">{`${automatic}. ${MOVE_WORDS}`}</Text>}
            {notes !== '' && <Text color="secondary">{notes}</Text>}
          </div>
          <KitTag color="green">Linked</KitTag>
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
          <Button variant="outline" style={EDGE} onClick={() => openCompany(saved.companyId)}>
            Open company
          </Button>
        </div>
      </Box>
    );
  }

  if (loaded.kind === 'loading') {
    return (
      <Box label="Which company is this for?" busy>
        <Heading level={3} size="md">
          Which company is this for?
        </Heading>
        <Skeleton width="60%" height={16} />
        <Skeleton width="100%" height={48} />
      </Box>
    );
  }

  if (loaded.kind !== 'ready') {
    return (
      <Box label="Which company is this for?">
        <Heading level={3} size="md">
          Which company is this for?
        </Heading>
        {loaded.kind === 'refused' ? (
          <>
            <Notice words={companyRefusalWords(loaded.code)} />
            {/* the values are approved beside this box, so it can be asked again without a reload */}
            {checkAgain}
          </>
        ) : (
          <KitCallout
            status="error"
            fullWidth
            title="Your companies couldn’t be loaded"
            description="Check your connection, then try again. Nothing was linked."
            action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
          />
        )}
      </Box>
    );
  }

  const { matches } = loaded;
  const conflicting = matches.conflicting.length > 0;
  const unreadable = unreadableWords(documentFamily, matches.unreadable);
  const noMatch = matches.matches.length === 0;
  const working = busy !== null;

  const only = expanded || conflicting ? null : onlyCandidate(matches.matches, []);
  if (only !== null) {
    const question = `Is this ${only.companyName}’s ${questionKind(documentFamily)}?`;
    return (
      <Box label={question}>
        <Heading level={3} size="md">
          {question}
        </Heading>
        <Text color="secondary">{`${[MATCH_LABEL_WORDS[only.label], matchNoteWords(only)].filter((words) => words !== '').join(' · ')}. We ask only when we aren’t sure.`}</Text>
        {trouble !== undefined && <Notice words={companyRefusalWords(trouble.code)} />}
        <div style={style().actions}>
          <Button variant="solid" color="accent" loading={busy === only.companyId} disabled={working} onClick={() => void save({ link: only.companyId }, only.companyName, only.companyId)}>
            {`Yes, it’s ${only.companyName}’s`}
          </Button>
          <Button variant="outline" disabled={working} onClick={() => setExpanded(true)}>
            Someone else
          </Button>
        </div>
      </Box>
    );
  }

  return (
    <Box label="Which company is this for?">
      <div style={style().split}>
        <div style={style().stack}>
          <Heading level={3} size="md">
            Which company is this for?
          </Heading>
          <Text color="secondary">
            {companyIntroWords({
              family: documentFamily,
              name: matches.name,
              hasBusinessNumber: matches.hasBusinessNumber,
              matches: matches.matches.length,
              complete: matches.complete,
            })}
          </Text>
        </div>
        <KitTag color="gray">Not linked yet</KitTag>
      </div>
      {trouble !== undefined && <Notice words={companyRefusalWords(trouble.code)} />}
      {conflicting && <Notice words={companyRefusalWords('values_conflict')} />}
      {unreadable !== undefined && <Notice words={unreadable} />}

      {!noMatch && !conflicting && (
        <Choices
          label="Companies this document may belong to"
          choices={matches.matches.map((match) => ({
            id: match.companyId,
            person: <CompanyName name={match.companyName} />,
            sure: <KitTag color={matchTagColor(match.label)}>{MATCH_LABEL_WORDS[match.label]}</KitTag>,
            same: matchNoteWords(match),
            action: (
              <span style={style().actions}>
                <Button variant="outline" disabled={working} onClick={() => openCompany(match.companyId)}>
                  View company
                </Button>
                <Button
                  variant="outline"
                  loading={busy === match.companyId}
                  disabled={working}
                  onClick={() => void save({ link: match.companyId }, match.companyName, match.companyId)}
                >
                  Link to this company
                </Button>
              </span>
            ),
          }))}
        />
      )}
      {matches.moreCount > 0 && <Text color="secondary">{`${matches.moreCount} more ${matches.moreCount === 1 ? 'company fits' : 'companies fit'}. If the right one isn’t listed, set the Company field on this document.`}</Text>}
      {!matches.complete && <Text color="secondary">You have more companies than could be compared. If the right one isn’t listed, set the Company field on this document.</Text>}

      {conflicting ? (
        checkAgain
      ) : matches.name === null ? (
        <>
          {/* with nothing to compare, the line above already asks for the name */}
          {(matches.hasBusinessNumber || !noMatch) && <Text color="secondary">{`To create a company, approve its name ${kind.on} first.`}</Text>}
          {checkAgain}
        </>
      ) : (
        <>
          {noMatch && (
            <Rows
              caption="What the new company starts with"
              head={['The new company starts with', `From ${kind.the}`]}
              rows={newCompanyRows({ family: documentFamily, name: matches.name, hasBusinessNumber: matches.hasBusinessNumber, taxYearEnd: matches.taxYearEnd })}
            />
          )}
          <div style={style().actions}>
            {!noMatch && <Text color="secondary">{matches.matches.length === 1 ? 'Not this one?' : 'None of these?'}</Text>}
            {/* filled only when nothing is listed: with a match on screen, creating is not the obvious next step */}
            <Button
              variant={noMatch ? 'solid' : 'outline'} color={noMatch ? 'accent' : 'neutral'}
              loading={busy === 'create'}
              disabled={working}
              onClick={() => void create(matches.name ?? '')}
            >
              Create company
            </Button>
          </div>
        </>
      )}
    </Box>
  );
};

const CompanyName = ({ name }: { name: string }) => (
  <span style={style().person}>
    <Avatar name={name} size="md" shape="rounded-square" />
    <Text weight="medium">{name === '' ? 'Unnamed company' : name}</Text>
  </span>
);
