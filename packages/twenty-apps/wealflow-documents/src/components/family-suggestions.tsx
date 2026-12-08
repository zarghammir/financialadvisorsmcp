import { useEffect, useState, type CSSProperties } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { RestApiClient } from 'twenty-client-sdk/rest';
import { Button } from 'twenty-ui/primitives/input';
import { Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import { PAGE_INFO, type Page, paging, readAll } from '../clients/read-all';
import { suggestionWords } from '../family-ties/suggest-ties';
import { KitCallout, KitTag } from './kit-theme';
import { LINE } from './wealflow-theme';

type SuggestionNode = { id: string; name?: string | null; kind?: string | null; birthDate?: string | null; relativeId?: string | null; sourceDocument?: { name?: string | null } | null };
type TieAnswer = { ok: boolean; code?: string };

const readSuggestions = async (personId: string): Promise<SuggestionNode[]> => {
  const client = new CoreApiClient();
  const read = await readAll<SuggestionNode>(async (after) => {
    const result = await client.query({
      familyTies: {
        __args: { ...paging(after), filter: { and: [{ status: { eq: 'SUGGESTED' } }, { personId: { eq: personId } }] } },
        pageInfo: PAGE_INFO,
        edges: { node: { id: true, name: true, kind: true, birthDate: true, relativeId: true, sourceDocument: { name: true } } },
      },
    } as never);
    return (result as { familyTies?: Page<SuggestionNode> }).familyTies;
  });
  return read.nodes;
};

const REFUSALS: Readonly<Record<string, string>> = {
  not_suggested: 'Someone already answered this suggestion. The page now shows where it stands.',
  tie_changed: 'This suggestion changed while you answered it. The page now shows where it stands.',
  tie_missing: 'This suggestion is gone, or you can’t open it.',
};

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; suggestions: SuggestionNode[] };

type FamilySuggestionsProps = { personId: string; onAnswered: () => void };

// Ties a read T1 suggests for this person, each answered with Confirm or Not right.
export const FamilySuggestions = ({ personId, onAnswered }: FamilySuggestionsProps) => {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    readSuggestions(personId)
      .then((suggestions) => {
        if (active) setLoaded({ kind: 'ready', suggestions });
      })
      .catch(() => {
        if (active) setLoaded({ kind: 'failed' });
      });
    return () => {
      active = false;
    };
  }, [personId, attempt]);

  const answer = async (tieId: string, action: 'confirm' | 'not_right') => {
    setWorking(tieId);
    setRefusal(null);
    let refused: string | null;
    try {
      const reply = (await new RestApiClient().post('/s/family-tie', { tieId, action })) as TieAnswer;
      refused = reply.ok ? null : (REFUSALS[reply.code ?? ''] ?? 'This suggestion couldn’t be saved. Nothing was changed.');
    } catch {
      refused = 'This suggestion couldn’t be saved. Check your connection, then try again.';
    }
    setWorking(null);
    // a saved answer redraws the whole family, so the tree takes a confirmed relative at once
    if (refused === null) onAnswered();
    else {
      setRefusal(refused);
      setAttempt((count) => count + 1);
    }
  };

  if (loaded.kind === 'loading') return null;
  if (loaded.kind === 'failed') {
    return (
      <div style={style().line}>
        <Text color="secondary">Suggested family ties couldn’t be loaded.</Text>
        <Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>
          Try again
        </Button>
      </div>
    );
  }
  if (loaded.suggestions.length === 0 && refusal === null) return null;

  return (
    <div style={style().block}>
      {/* the kit keeps a title on one line, so the sentence goes in the description, which wraps */}
      {refusal !== null && <KitCallout role="alert" status="warning" fullWidth title="Your answer wasn’t saved" description={refusal} />}
      {loaded.suggestions.some((suggestion) => (suggestion.relativeId ?? '') === '') && (
        <Text color="secondary">A name tagged New person has no client yet. Confirm adds them as a new person.</Text>
      )}
      {loaded.suggestions.length > 0 && (
        <ul aria-label="Suggested family ties" style={style().list}>
          {loaded.suggestions.map((suggestion) => {
            const kind = suggestion.kind ?? 'OTHER';
            const label = suggestion.name ?? 'this name';
            const words = suggestionWords({ name: suggestion.name ?? null, kind, birthDate: suggestion.birthDate ?? null }, suggestion.sourceDocument?.name ?? null);
            return (
              <li key={suggestion.id} style={style().row}>
                <span style={style().words}>
                  <Text weight="medium" color="primary">
                    {words.who}
                  </Text>
                  <Text color="secondary">{words.from}</Text>
                  {(suggestion.relativeId ?? '') === '' && (
                    <span>
                      <KitTag color="gray">New person</KitTag>
                    </span>
                  )}
                </span>
                <span style={style().actions}>
                  <Button variant="outline" disabled={working !== null} aria-label={`Confirm ${label}`} onClick={() => void answer(suggestion.id, 'confirm')}>
                    Confirm
                  </Button>
                  <Button variant="outline" disabled={working !== null} aria-label={`${label}: not right`} onClick={() => void answer(suggestion.id, 'not_right')}>
                    Not right
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

// Built on first render, not on load: Twenty's CLI loads screens with the kit stood in by a stub.
const buildStyles = () => {
  const { spacing } = themeCssVariables;
  return {
    block: { display: 'flex', flexDirection: 'column', gap: spacing[2] },
    line: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[3] },
    list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
    row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: `${spacing[2]} ${spacing[4]}`, padding: `${spacing[3]} 0`, borderBottom: LINE },
    words: { display: 'flex', flexDirection: 'column', flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' },
    actions: { display: 'flex', flexWrap: 'wrap', gap: spacing[2], marginLeft: 'auto' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());
