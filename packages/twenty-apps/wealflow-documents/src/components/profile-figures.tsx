import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { RestApiClient } from 'twenty-client-sdk/rest';
import { AppPath, navigate, useRecordId } from 'twenty-sdk/front-component';
import { IconCheck } from 'twenty-ui/icon';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button } from 'twenty-ui/primitives/input';
import { Card } from 'twenty-ui/primitives/surfaces';
import { Heading, Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import { toCheckWords } from '../clients/clients-model';
import { PROFILE_FIGURES_ROUTE_PATH } from '../figures/figures-ids';
import type { FigureCell, FigureSection, FiguresAnswer, FigureSubject } from '../figures/profile-figures';
import { columnWords, isFiguresAnswer, moneyWords, REFUSAL_WORDS, sourceWords } from '../figures/figures-view';
import { KitCallout, KitTag, KitTheme } from './kit-theme';
import { listRowStyle, placeholderStyle } from './wealflow-theme';
import { Rows } from './who-is-this-for';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed'; why: string }
  | { kind: 'ready'; sections: FigureSection[]; complete: boolean };

const TITLE = 'Figures';

const loadFigures = async (subject: FigureSubject, recordId: string): Promise<FiguresAnswer> => {
  const answer: unknown = await new RestApiClient().post(`/s${PROFILE_FIGURES_ROUTE_PATH}`, { subject, recordId });
  if (!isFiguresAnswer(answer)) throw new Error('unexpected answer');
  return answer;
};

const openDocument = (id: string) => void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: id });
const openDocuments = () => void navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' });

const Hidden = ({ children }: { children: ReactNode }) => <span style={style().hidden}>{children}</span>;

const Cell = ({ cell }: { cell: FigureCell }) => {
  if (cell.kind === 'shown') {
    return (
      <span style={style().amount}>
        {cell.approved && <IconCheck size={14} aria-hidden style={style().approved} />}
        {moneyWords(cell.cents)}
        {cell.approved && <Hidden>, approved</Hidden>}
      </span>
    );
  }
  if (cell.kind === 'none') {
    return (
      <>
        <span aria-hidden>—</span>
        <Hidden>Not read</Hidden>
      </>
    );
  }
  return <Text color="secondary">{cell.kind === 'held' ? 'Held' : 'Differs'}</Text>;
};

const FigureLabel = ({ label, line }: { label: string; line: string | null }) => (
  <span style={style().label}>
    <span>{label}</span>
    {line !== null && <Text color="secondary" style={style().lineTag}>Line {line}</Text>}
  </span>
);

const Section = ({ section }: { section: FigureSection }) => {
  const headingId = `figures-${section.family}`;
  return (
    <section aria-labelledby={headingId} style={style().section}>
      <Heading level={3} size="sm" id={headingId}>
        {section.title}
      </Heading>
      <Rows
        caption={`${section.title}, one column a year, newest first; values whose year is not yet approved last`}
        head={['Figure', ...section.columns.map(columnWords)]}
        numeric
        rows={section.rows.map((row) => [<FigureLabel key="label" label={row.label} line={row.line} />, ...row.cells.map((cell, column) => <Cell key={column} cell={cell} />)])}
      />
      {section.sources.length > 0 && (
        <div style={style().sources}>
          <Text weight="medium">Read from</Text>
          <ul aria-label={`${section.title}: documents read`} style={style().list}>
            {section.sources.map((source) => (
              <li key={source.documentId} style={style().listRow}>
                <span style={style().stack}>
                  <Text>{source.documentName}</Text>
                  <Text color="secondary">{sourceWords(source)}</Text>
                </span>
                <span style={style().listEnd}>
                  {source.toCheck > 0 && <KitTag color="orange">{toCheckWords(source.toCheck)}</KitTag>}
                  <Button variant="outline" aria-label={`${source.toCheck > 0 ? 'Review' : 'Open'} ${source.documentName}`} onClick={() => openDocument(source.documentId)}>
                    {source.toCheck > 0 ? 'Review' : 'Open'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

type ProfileFiguresProps = { subject: FigureSubject };

export const ProfileFigures = ({ subject }: ProfileFiguresProps) => {
  const recordId = useRecordId();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (recordId === null) {
      setLoaded({ kind: 'failed', why: REFUSAL_WORDS.bad_request });
      return;
    }
    let active = true;
    setLoaded({ kind: 'loading' });
    loadFigures(subject, recordId)
      .then((answer) => {
        if (!active) return;
        setLoaded(answer.ok ? { kind: 'ready', sections: answer.sections, complete: answer.complete } : { kind: 'failed', why: REFUSAL_WORDS[answer.code] });
      })
      .catch(() => {
        if (active) setLoaded({ kind: 'failed', why: REFUSAL_WORDS.failed });
      });
    return () => {
      active = false;
    };
  }, [subject, recordId, attempt]);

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
          title="Figures couldn’t be loaded"
          description={loaded.why}
          action={<Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
        />
      </Box>
    );
  }
  if (loaded.sections.length === 0) {
    return (
      <Box>
        <KitCallout
          status="info"
          fullWidth
          title="No documents read yet"
          description={subject === 'person' ? 'Figures show here once a T1 or a notice of assessment for this client is read.' : 'Figures show here once financial statements or a T2 for this company are read.'}
          action={<Button variant="outline" onClick={openDocuments}>Go to documents</Button>}
        />
      </Box>
    );
  }
  return (
    <Box>
      <Text color="secondary">
        <IconCheck size={14} aria-hidden style={style().approved} /> Approved by an advisor. The other figures were read with no doubts and wait for review. Held values are left out until checked.
      </Text>
      {!loaded.complete && <Text color="secondary">There are more values than this page can read, so some figures may be missing.</Text>}
      {loaded.sections.map((section) => (
        <Section key={section.family} section={section} />
      ))}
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
  const { spacing, color } = themeCssVariables;
  return {
    card: { minWidth: 0, boxSizing: 'border-box' },
    box: { display: 'flex', flexDirection: 'column', gap: spacing[4], minWidth: 0 },
    section: { display: 'flex', flexDirection: 'column', gap: spacing[2], minWidth: 0 },
    placeholder: placeholderStyle(240),
    label: { display: 'flex', flexDirection: 'column', gap: spacing[1], minWidth: 0 },
    lineTag: { whiteSpace: 'nowrap' },
    // on a phone the check mark goes above its amount rather than pushing a year out of view
    amount: { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: spacing[1] },
    approved: { color: color.green12, verticalAlign: 'middle', flexShrink: 0 },
    hidden: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' },
    sources: { display: 'flex', flexDirection: 'column', gap: spacing[1], marginTop: spacing[2] },
    list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
    listRow: listRowStyle(spacing[2]),
    stack: { display: 'flex', flexDirection: 'column', flex: '1 1 220px', minWidth: 0, overflowWrap: 'anywhere' },
    listEnd: { display: 'flex', alignItems: 'center', gap: spacing[2], flexWrap: 'wrap', marginLeft: 'auto' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());
