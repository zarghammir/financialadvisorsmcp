// import { isSinFact, PANE_COLORS } from '../review/facts-pane-model';
import { isSinFact, PANE_COLORS, searchValueShown } from '../review/facts-pane-model';
import { holdsSin } from '../sin-gate/holds-sin';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { AppPath, navigate, useRecordId } from 'twenty-sdk/front-component';
import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';
import { KitTheme } from './kit-theme';
import { WEALFLOW_THEME } from './wealflow-theme';

export const CLIENT_FIELD_SEARCH_ID = '74d9e135-6cbd-419d-bbc2-52abf432fa0f';
type Field = { id: string; fieldName: string; fieldLabel?: string | null; extractedValue?: string | null; editedValue?: string | null; status?: string | null; extractionState?: string | null; valueType?: string | null; valueYear?: number | null; pageNumber?: number | null; extractedDocumentId?: string | null; extractedDocument?: { name?: string | null } | null };
const pageSize = 50;
const { color, font } = WEALFLOW_THEME;

const ClientFieldSearch = () => {
  const personId = useRecordId();
  const [query, setQuery] = useState('');
  const [review, setReview] = useState('all');
  const [year, setYear] = useState('');
  const [fields, setFields] = useState<Field[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const generation = useRef(0);

  const search = async (after?: string, request = generation.current) => {
    if (!personId) return;
    setBusy(true); setError(false);
    const term = query.trim().replace(/[\\%_]/g, '\\$&');
    const and: Record<string, unknown>[] = [{ personId: { eq: personId } }];
    if (term) and.push({ or: ['fieldLabel', 'fieldName', 'extractedValue', 'editedValue'].map((field) => ({ [field]: { ilike: `%${term}%` } })) });
    if (review !== 'all') and.push({ status: { eq: review } });
    if (/^\d{4}$/.test(year)) and.push({ valueYear: { eq: Number(year) } });
    try {
      const result = await new CoreApiClient().query({ extractedFacts: {
        __args: { filter: { and }, first: pageSize, orderBy: [{ id: 'AscNullsLast' }], ...(after ? { after } : {}) },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: { id: true, fieldName: true, fieldLabel: true, extractedValue: true, editedValue: true, status: true, extractionState: true, valueType: true, valueYear: true, pageNumber: true, extractedDocumentId: true, extractedDocument: { name: true } } },
      } } as never) as { extractedFacts: { edges: { node: Field }[]; pageInfo: { hasNextPage?: boolean; endCursor?: string | null } } };
      if (request !== generation.current) return;
      const next = result.extractedFacts.edges.map((edge) => edge.node).filter((field) => !isSinFact(field.fieldName) && !holdsSin(field.fieldLabel ?? '') && !holdsSin(field.extractedValue ?? '') && !holdsSin(field.editedValue ?? ''));
      setFields((current) => after ? [...current, ...next] : next);
      setMore(result.extractedFacts.pageInfo.hasNextPage === true);
      setCursor(result.extractedFacts.pageInfo.endCursor ?? undefined);
    } catch { if (request === generation.current) setError(true); }
    finally { if (request === generation.current) setBusy(false); }
  };
  useEffect(() => {
    const request = ++generation.current;
    setFields([]); setCursor(undefined); setMore(false);
    const timer = setTimeout(() => void search(undefined, request), 250);
    return () => { clearTimeout(timer); generation.current++; };
  }, [personId, query, review, year]);

  return <KitTheme><div style={styles.container}>
    <details><summary style={{ cursor: 'pointer', fontWeight: 600 }}>Search client document fields</summary>
    <p>Search labels, tax line numbers, and values across this client’s linked documents. Pending values are unverified.</p>
    <div style={styles.filters}>
      <input aria-label="Search document fields" placeholder="Address, marital status, 15000, or a value" value={query} onChange={(event) => setQuery(event.target.value)} style={styles.input} />
      <input aria-label="Tax year" placeholder="Tax year" value={year} onChange={(event) => setYear(event.target.value)} style={{ ...styles.input, flex: '0 1 100px' }} />
      <select aria-label="Review status" value={review} onChange={(event) => setReview(event.target.value)} style={styles.input}>
        <option value="all">All review states</option><option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="EDITED">Edited</option><option value="REJECTED">Rejected</option>
      </select>
    </div>
    {busy && <p role="status">Searching…</p>}
    {error && <p role="alert">Fields could not be loaded. Change the search or reload the page.</p>}
    {!busy && !error && !fields.length && <p>No matching fields. Link a document to this client to include its fields.</p>}
    <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
      <thead><tr>{['Field', 'Value', 'Year', 'State', 'Document'].map((label) => <th key={label} style={styles.cell}>{label}</th>)}</tr></thead>
      <tbody>{fields.map((field) => <tr key={field.id}>
        <td style={styles.cell}>{field.fieldLabel || field.fieldName}</td>
        {/* <td style={styles.cell}>{field.extractionState === 'blank' ? 'Blank' : field.extractionState === 'unreadable' ? 'Unreadable' : (field.status === 'EDITED' ? field.editedValue : field.extractedValue) || '—'}</td> */}
        <td style={styles.cell}>{searchValueShown(field)}</td>
        <td style={styles.cell}>{field.valueYear ?? '—'}</td>
        <td style={styles.cell}>{field.status} {field.extractionState && `· ${field.extractionState}`}</td>
        <td style={styles.cell}><button type="button" disabled={!field.extractedDocumentId} onClick={() => field.extractedDocumentId && void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: field.extractedDocumentId }, { page: String(field.pageNumber ?? 1), factId: field.id })}>{field.extractedDocument?.name ?? 'Open document'} · p.{field.pageNumber ?? '—'}</button></td>
      </tr>)}</tbody>
    </table></div>
    {more && <button type="button" disabled={busy} onClick={() => void search(cursor)}>Load more fields</button>}
    </details>
  </div></KitTheme>;
};
const styles: Record<string, CSSProperties> = {
  container: { fontFamily: font.family, color: color.text, padding: 16 },
  filters: { display: 'flex', flexWrap: 'wrap', gap: 8 },
  // inputs take the control edge (3:1 in both themes); the table's lines stay light
  input: { flex: '1 1 200px', minHeight: 36, padding: '4px 8px', color: 'inherit', background: color.background, border: `1px solid ${PANE_COLORS.controlEdge}`, borderRadius: 6 },
  cell: { padding: 10, borderBottom: `1px solid ${color.lineStrong}`, overflowWrap: 'anywhere' },
};
export default defineFrontComponent({ universalIdentifier: CLIENT_FIELD_SEARCH_ID, name: 'client-field-search', description: 'Search every stored field linked to a client, with review state and source page.', component: ClientFieldSearch, widgetAvailability: { pageLayoutType: PageLayoutType.RECORD_PAGE } });
