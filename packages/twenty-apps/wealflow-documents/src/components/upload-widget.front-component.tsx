import './upload-widget.css';

import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { MetadataApiClient } from 'twenty-client-sdk/metadata';
import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';
import { AppPath, navigate, uploadFile, useLocation, useRecordId } from 'twenty-sdk/front-component';
import { TabButton } from 'twenty-ui/components/navigation';
import { IconAlertTriangle, IconSearch, IconUpload } from 'twenty-ui/icon';
import { VisuallyHidden } from 'twenty-ui/primitives/accessibility';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button, ButtonGroup, Checkbox, Input, InputGroup } from 'twenty-ui/primitives/input';
import { Heading, Text } from 'twenty-ui/primitives/typography';

import { NOT_A_BLANK_LINE } from '../clients/clients-model';
import { PAGE_INFO, type Page, paging, readAll } from '../clients/read-all';
import {
  checkButtonWords,
  checkPile,
  type ExistingDocumentsLoad,
  GROUP_WORDS,
  groupCounts,
  keepPlaces,
  listNotice,
  matchesSearch,
  mergeLoadedRows,
  personNameOf,
  pickedFiles,
  rankRows,
  readAgainIds,
  removableIds,
  rowAction,
  rowDetail,
  rowStatus,
  rowTitle,
  rowWho,
  shownTabs,
  tabNote,
  toCheckCountsByDocument,
  type UploadGroup,
  type UploadRow,
  type UploadSort,
} from '../upload/upload-widget-model';
import { KitCallout, KitChoice, KitTheme } from './kit-theme';
import { FileWords, StatusMark, uploadStyle as style } from './upload-table';
import { storedFileName } from '../upload/stored-file-name';
import { UPLOAD_WIDGET_FRONT_COMPONENT_ID } from '../upload/upload-ids';
import { originOf, originParams } from '../review/review-origin';
import { cachedOpenRowCounts, type OpenRowsCache } from '../review/open-rows';
import {
  EXTRACTED_DOCUMENT_ATTACHMENT_FIELD_ID,
  EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
} from '../objects/extracted-document.object';

// the Upload page layout reads the same id from the ids file, without loading this screen
export const UPLOAD_WIDGET_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER = UPLOAD_WIDGET_FRONT_COMPONENT_ID;

// The view where the Document family column makes the pick (src/views/documents-to-sort.view.ts)
const DOCUMENTS_TO_SORT_VIEW_NAME = 'Documents to sort';

type UploadStatus = 'uploading' | 'uploaded' | 'failed';

type FileRow = UploadRow & { file: File; status: UploadStatus };

type ExtractedDocumentRecord = {
  id: string;
  name?: string;
  status?: string;
  title?: string | null;
  year?: number | null;
  documentFamily?: string | null;
  classifierLabel?: string | null;
  familyReason?: string | null;
  familyNote?: string | null;
  failureReason?: string | null;
  pageCount?: number | null;
  pageWords?: { fileId: string }[] | null;
  pagesReadAt?: string | null;
  waitingForReaderAt?: string | null;
  person?: { name?: { firstName?: string | null; lastName?: string | null } | null } | null;
  company?: { name?: string | null } | null;
};

// type PendingFactNode = { extractedDocumentId?: string | null; extractionState?: string | null };
type PendingFactNode = { extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null };

// #1259 review P2-c: the last rows counted per document, kept across the 3-second refresh.
const openRowsCache: OpenRowsCache = new Map();

// The values still to check on the read documents, by document; null when they could not all be read.
// The same values Clients counts: PENDING and not a blank line. #1257: shown as the rows they fold into.
const readToCheckCounts = async (documentIds: string[]): Promise<Record<string, number> | null> => {
  if (documentIds.length === 0) return {};
  try {
    const client = new CoreApiClient();
    const pending = await readAll<PendingFactNode>(async (after) => {
      const result = await client.query({
        extractedFacts: {
          __args: { ...paging(after), filter: { and: [{ extractedDocumentId: { in: documentIds } }, { status: { eq: 'PENDING' } }, NOT_A_BLANK_LINE] } },
          pageInfo: PAGE_INFO,
          // edges: { node: { extractedDocumentId: true, extractionState: true } },
          edges: { node: { extractedDocumentId: true, extractionState: true, holdReason: true } },
        },
      } as never);
      return (result as { extractedFacts?: Page<PendingFactNode> }).extractedFacts;
    });
    // return pending.complete ? toCheckCountsByDocument(documentIds, pending.nodes) : null;
    if (!pending.complete) return null;
    // #1257: a document with a value waiting shows the rows Check answers shows open for it
    const counts = toCheckCountsByDocument(documentIds, pending.nodes);
    // const open = await readOpenRowCounts((request) => client.query(request as never), documentIds.filter((id) => counts[id] > 0));
    // return open.complete ? { ...counts, ...open.counts } : null;
    // #1259 review P2-b, P2-c: rows read again only where the waiting count moved; the server's count where they can't be read
    return await cachedOpenRowCounts((request) => client.query(request as never), counts, openRowsCache);
  } catch {
    return null;
  }
};

// Front components run in a worker that is not a secure context, so crypto.randomUUID is undefined there.
let nextLocalRowNumber = 0;
const createLocalRowId = (): string => `local-row-${nextLocalRowNumber++}`;

const OBJECTS_PAGE_SIZE = 100;

// uploadFile needs the workspace's field id, but the app only knows the field's universal
// identifier, and the metadata API can't filter on it, so page through objects until it turns up.
const fetchAttachmentFieldMetadataId = async (): Promise<string | undefined> => {
  let after: string | undefined;

  for (;;) {
    const result = await new MetadataApiClient().query({
      objects: {
        __args: {
          paging: { first: OBJECTS_PAGE_SIZE, ...(after !== undefined ? { after } : {}) },
          filter: {},
        },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: {
          node: {
            universalIdentifier: true,
            fieldsList: { id: true, universalIdentifier: true },
          },
        },
      },
    });

    const attachmentField = result.objects.edges
      .find((edge) => edge.node.universalIdentifier === EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER)
      ?.node.fieldsList?.find(
        (field) => field.universalIdentifier === EXTRACTED_DOCUMENT_ATTACHMENT_FIELD_ID,
      );

    if (attachmentField !== undefined) {
      return attachmentField.id;
    }

    const { hasNextPage, endCursor } = result.objects.pageInfo;
    if (hasNextPage !== true || endCursor === undefined || endCursor === null) {
      return undefined;
    }
    after = endCursor;
  }
};

let attachmentFieldMetadataIdPromise: Promise<string | undefined> | undefined;

const getAttachmentFieldMetadataId = (): Promise<string | undefined> => {
  attachmentFieldMetadataIdPromise ??= fetchAttachmentFieldMetadataId().catch((error) => {
    attachmentFieldMetadataIdPromise = undefined;
    throw error;
  });
  return attachmentFieldMetadataIdPromise;
};

const BATCH_STORAGE_KEY = 'wealflow-upload-batch-v1';
const DOCUMENT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const readBatchIds = (): Set<string> => {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(BATCH_STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && DOCUMENT_ID.test(id)) : []);
  } catch {
    return new Set();
  }
};
const saveBatchIds = (ids: ReadonlySet<string>) => {
  try {
    window.sessionStorage.setItem(BATCH_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // The upload still works if browser storage is unavailable.
  }
};

const LIBRARY_VIEW_UNIVERSAL_IDENTIFIER = 'b629e001-7f3a-4c2d-8e1f-629000000301';

type ShownRow = FileRow & { group: UploadGroup; statusWords: string };

const SORTS: { sort: UploadSort; words: string }[] = [
  { sort: 'needs', words: 'Needs you first' },
  { sort: 'file', words: 'File name' },
  { sort: 'client', words: 'Client' },
];

const UploadWidget = () => {
  const dashboardId = useRecordId();
  const pathname = useLocation()?.pathname;
  const batchIds = useRef(readBatchIds());
  const [rows, setRows] = useState<FileRow[]>([]);
  const [toCheckCounts, setToCheckCounts] = useState<Readonly<Record<string, number>> | null>({});
  const [existingLoad, setExistingLoad] = useState<ExistingDocumentsLoad>('loading');
  const [dragActive, setDragActive] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [tab, setTab] = useState<UploadGroup | null>(null);
  const [sort, setSort] = useState<UploadSort>('needs');
  const [search, setSearch] = useState('');
  const [removed, setRemoved] = useState<FileRow[]>([]);
  const hiddenRows = useRef(new Set<string>());
  const mounted = useRef(true);
  // each row's place on the list; a new upload keeps its first id's place when the server gives it one
  const places = useRef<string[]>([]);
  const firstIds = useRef(new WeakMap<File, string>());
  const placeIds = useRef(new Map<string, string>());

  const fetchExistingDocuments = useCallback(async (silent = false) => {
    if (!silent) setExistingLoad('loading');
    try {
      const ids = [...batchIds.current];
      if (!ids.length) {
        if (mounted.current) setExistingLoad('loaded');
        return;
      }
      const client = new CoreApiClient();
      // the cast: the client's types are older than waitingForReaderAt (#976), title and year (#1075)
      const result = (await client.query({
        extractedDocuments: {
          __args: { filter: { id: { in: ids } }, first: 100, orderBy: [{ createdAt: 'DescNullsLast' }] },
          edges: {
            node: {
              id: true,
              name: true,
              status: true,
              title: true,
              year: true,
              documentFamily: true,
              classifierLabel: true,
              familyReason: true,
              familyNote: true,
              failureReason: true,
              pageCount: true,
              pageWords: { fileId: true },
              pagesReadAt: true,
              waitingForReaderAt: true,
              person: { name: { firstName: true, lastName: true } },
              company: { name: true },
            },
          },
        },
      } as never)) as { extractedDocuments?: { edges?: { node: ExtractedDocumentRecord }[] } };

      const documents = result.extractedDocuments?.edges?.map((edge) => edge.node) ?? [];
      const existingRows: FileRow[] = documents
        .filter((doc) => batchIds.current.has(doc.id) && !hiddenRows.current.has(doc.id))
        .map((doc) => ({
          id: doc.id,
          file: new File([], doc.name ?? 'Document'),
          status: 'uploaded' as UploadStatus,
          name: doc.name ?? 'Document',
          documentStatus: doc.status,
          title: doc.title,
          year: doc.year,
          documentFamily: doc.documentFamily,
          classifierLabel: doc.classifierLabel,
          familyReason: doc.familyReason,
          familyNote: doc.familyNote,
          failureReason: doc.failureReason,
          pageCount: doc.pageCount,
          pagesRead: doc.pageWords?.length ?? 0,
          pagesReadAt: doc.pagesReadAt,
          waitingForReaderAt: doc.waitingForReaderAt,
          personName: personNameOf(doc),
          companyName: doc.company?.name ?? null,
        }));
      const counts = await readToCheckCounts(existingRows.filter((row) => row.documentStatus === 'READY').map((row) => row.id));

      if (!mounted.current) return;
      setRows((prev) => mergeLoadedRows(existingRows, prev));
      setToCheckCounts(counts);
      setExistingLoad('loaded');
    } catch (error) {
      console.error('Failed to fetch existing documents:', error);
      if (mounted.current) setExistingLoad('failed');
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      await fetchExistingDocuments(true);
      if (mounted.current) timer = setTimeout(refresh, 3000);
    };
    void fetchExistingDocuments().then(() => {
      if (mounted.current) timer = setTimeout(refresh, 3000);
    });
    return () => {
      mounted.current = false;
      clearTimeout(timer);
    };
  }, [fetchExistingDocuments]);

  // No onDragOver or onDrop anywhere in this widget: Twenty's copy of a drop event carries no
  // files, and asking for one makes the page cancel the drop. Left alone, the file input under
  // the box takes the drop itself and fires the same change event as a click (#814).
  const handleDragEnter = useCallback(() => setDragActive(true), []);
  const handleDragLeave = useCallback(() => setDragActive(false), []);

  const handleFileSelect = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    setDragActive(false);
    const files = pickedFiles(event);
    await addFiles(files);
    event.target.value = '';
  }, []);

  const addFiles = async (files: File[]) => {
    const newRows: FileRow[] = files.map((file) => ({
      id: createLocalRowId(),
      file,
      status: 'uploading' as UploadStatus,
      name: storedFileName(file.name),
    }));

    setRows((prev) => [...prev, ...newRows]);

    for (const newRow of newRows) {
      await uploadAndCreateRecord(newRow);
    }
  };

  const markFailed = (rowId: string, error: string) =>
    setRows((prev) => prev.map((current) => (current.id === rowId ? { ...current, status: 'failed', error } : current)));

  const uploadAndCreateRecord = async (row: FileRow) => {
    try {
      const fieldMetadataId = await getAttachmentFieldMetadataId();
      if (fieldMetadataId === undefined) {
        markFailed(row.id, 'Attachment field not found in this workspace');
        return;
      }

      const uploadResult = await uploadFile(row.file, {
        fieldMetadataId,
        fileName: row.name,
      });

      if (uploadResult.status === 'failed') {
        markFailed(row.id, uploadResult.reason);
        return;
      }

      const client = new CoreApiClient();
      const created = await client.mutation({
        createExtractedDocument: {
          __args: {
            data: {
              name: row.name,
              attachment: [
                {
                  fileId: uploadResult.file.fileId,
                  label: row.name,
                },
              ],
            },
          },
          id: true,
          name: true,
          attachment: { fileId: true, label: true, url: true },
          status: true,
        },
      });

      const doc = created.createExtractedDocument;
      if (doc) {
        batchIds.current.add(doc.id);
        saveBatchIds(batchIds.current);
        setRows((prev) => prev.map((current) => (current.id === row.id ? { ...current, status: 'uploaded' as UploadStatus, id: doc.id, documentStatus: doc.status } : current)));
      }
    } catch (error) {
      markFailed(row.id, error instanceof Error ? error.message : 'Unknown error');
    }
  };

  const handleRetry = useCallback(async (row: FileRow) => {
    setRows((prev) => prev.map((current) => (current.id === row.id ? { ...current, status: 'uploading', error: undefined } : current)));
    await uploadAndCreateRecord(row);
  }, []);

  // A document whose reading failed goes back to PROCESSING with the pause stamp set. That update
  // starts the same job that goes on after a pause, which keeps every page already paid for.
  const handleReadAgain = useCallback(async (row: FileRow) => {
    setRows((prev) => prev.map((current) => (current.id === row.id ? { ...current, documentStatus: 'PROCESSING', failureReason: undefined } : current)));
    try {
      await new CoreApiClient().mutation({
        updateExtractedDocument: {
          __args: {
            id: row.id,
            data: { status: 'PROCESSING', failureReason: '', readingRuns: 0, readingPausedAt: new Date().toISOString() },
          },
          id: true,
        },
      } as never);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not start reading again';
      setRows((prev) => prev.map((current) => (current.id === row.id ? { ...current, documentStatus: 'FAILED', failureReason: message } : current)));
    }
  }, []);

  // Remove takes a row off this list only; the document stays in All documents.
  const removeRows = (rowIds: readonly string[]) => {
    for (const rowId of rowIds) {
      hiddenRows.current.add(rowId);
      batchIds.current.delete(rowId);
    }
    saveBatchIds(batchIds.current);
    setSelected(new Set());
    setRows((prev) => prev.filter((current) => !rowIds.includes(current.id)));
  };

  const takeOffList = (rowIds: readonly string[]) => {
    setRemoved(rows.filter((row) => rowIds.includes(row.id)));
    removeRows(rowIds);
  };

  // the rows come back where they were: their places are kept
  const undoRemove = () => {
    for (const row of removed) {
      hiddenRows.current.delete(row.id);
      if (row.status === 'uploaded') batchIds.current.add(row.id);
    }
    saveBatchIds(batchIds.current);
    setRows((prev) => mergeLoadedRows(prev, removed));
    setRemoved([]);
  };

  // a refused file stays refused; its new copy goes up as a new document and the old row leaves this list
  const uploadNewCopy = async (row: FileRow, event: React.ChangeEvent<HTMLInputElement>) => {
    const files = pickedFiles(event);
    event.target.value = '';
    if (files.length === 0) return;
    removeRows([row.id]);
    await addFiles(files);
  };

  const openDocumentsToSort = async () => {
    try {
      const result = (await new MetadataApiClient().query({ getViews: { id: true, name: true } } as never)) as { getViews?: { id: string; name?: string }[] };
      const viewId = result.getViews?.find((view) => view.name === DOCUMENTS_TO_SORT_VIEW_NAME)?.id;
      await navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' }, viewId ? { viewId } : undefined);
    } catch {
      await navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' });
    }
  };
  const openLibrary = async () => {
    try {
      const result = (await new MetadataApiClient().query({ getViews: { id: true, universalIdentifier: true } } as never)) as { getViews?: { id: string; universalIdentifier: string }[] };
      const viewId = result.getViews?.find((view) => view.universalIdentifier === LIBRARY_VIEW_UNIVERSAL_IDENTIFIER)?.id;
      await navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' }, viewId ? { viewId } : undefined);
    } catch {
      await navigate(AppPath.RecordIndexPage, { objectNamePlural: 'extractedDocuments' });
    }
  };
  const reviewDocuments = (ids: string[], firstId = ids[0]) => {
    if (!firstId) return;
    void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: firstId }, {
      ...originParams(originOf('upload', pathname, dashboardId)),
      reviewDocumentIds: ids.join(','),
    });
  };
  const runAction = (row: FileRow) => {
    switch (rowAction(row)?.kind) {
      case 'retry-upload':
        return void handleRetry(row);
      case 'read-again':
        return void handleReadAgain(row);
      case 'pick-type':
        return void openDocumentsToSort();
    }
  };

  const fixRow = (row: FileRow) => (rowAction(row)?.kind === 'pick-client' ? reviewDocuments([row.id]) : runAction(row));

  const placeOf = (row: FileRow): string => {
    if (row.id.startsWith('local-row-') && !firstIds.current.has(row.file)) firstIds.current.set(row.file, row.id);
    const firstId = firstIds.current.get(row.file);
    if (firstId !== undefined && firstId !== row.id) placeIds.current.set(row.id, firstId);
    return placeIds.current.get(row.id) ?? row.id;
  };
  // the person's own change places the rows again; nothing else moves them
  const placeAgain = () => {
    places.current = [];
    setSelected(new Set());
  };

  const uploadedIds = rows.filter((row) => row.status === 'uploaded').map((row) => row.id);
  const notice = listNotice(existingLoad, rows.length);
  const noRows = rows.length === 0;
  const firstLoad = existingLoad === 'loading' && noRows;
  const statusRows: ShownRow[] = rows.map((row) => {
    const status = rowStatus(row, toCheckCounts === null ? null : toCheckCounts[row.id]);
    return { ...row, group: status.group, statusWords: status.words };
  });
  const counts = groupCounts(statusRows.map((row) => row.group));
  const tabs = shownTabs(counts, tab);
  const note = tabNote(counts);
  const countFailed = toCheckCounts === null && counts.toCheck > 0;
  const pile = checkPile(rankRows(statusRows, 'needs'), toCheckCounts);
  const ranked = rankRows(
    statusRows.filter((row) => (tab === null || row.group === tab) && matchesSearch(row, search)),
    sort,
  );
  places.current = keepPlaces(places.current, ranked.map(placeOf));
  const byPlace = new Map(statusRows.map((row) => [placeOf(row), row]));
  const shownRows = places.current.flatMap((place) => byPlace.get(place) ?? []);
  const selectable = removableIds(shownRows);
  const selectedShown = selectable.filter((id) => selected.has(id));
  const allSelected = selectable.length > 0 && selectedShown.length === selectable.length;
  const toReadAgain = readAgainIds(shownRows.filter((row) => selected.has(row.id)));

  const toggleRow = (rowId: string, checked: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(rowId);
      else next.delete(rowId);
      return next;
    });
  const toggleAll = (checked: boolean) => setSelected(checked ? new Set(selectable) : new Set());
  const readSelectedAgain = () => {
    for (const row of shownRows) if (toReadAgain.includes(row.id)) void handleReadAgain(row);
    setSelected(new Set());
  };
  const showAll = () => {
    placeAgain();
    setTab(null);
    setSearch('');
  };

  const dropBar = (
    <div data-upload-drop {...(dragActive ? { 'data-drag-active': '' } : {})} style={noRows ? style().dropBig : style().dropBar}>
      <input
        type="file"
        multiple
        style={styles.fileInput}
        onChange={handleFileSelect}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onMouseLeave={handleDragLeave}
        aria-label="Choose files to upload, or drop them here"
      />
      <span style={style().dropIcon}>
        <IconUpload size={20} aria-hidden />
      </span>
      {noRows ? (
        <>
          <Text weight="semibold" size="lg">
            Drop a season’s worth of PDFs here
          </Text>
          <Text color="secondary">T1, T2 and notices of assessment. Any number of files, any number of pages.</Text>
        </>
      ) : (
        <span style={style().dropWords}>
          <Text weight="semibold">Drop more files here</Text>
          <Text color="secondary">T1, T2 and notices, any number of pages</Text>
        </span>
      )}
      {/* drawn only: the see-through file input above it takes the click and the drop */}
      <Button variant={noRows ? 'solid' : 'outline'} color={noRows ? 'accent' : 'neutral'} tabIndex={-1} aria-hidden style={style().drawnOnly}>
        Choose files
      </Button>
    </div>
  );

  return (
    <KitTheme>
      <section data-upload-page aria-labelledby="upload-title" aria-busy={existingLoad === 'loading'} style={style().frame}>
        <div style={style().head}>
          <div style={style().stack}>
            <Heading level={1} size="lg" id="upload-title">
              Upload
            </Heading>
            <Text color="secondary">We read every file, file it on the right client, and ask you only about the answers we’re unsure of.</Text>
          </div>
          <div style={style().headActions}>
            <Button variant="outline" onClick={() => void openLibrary()}>
              All documents
            </Button>
            {rows.length > 0 && (
              <Button
                variant="solid"
                color="accent"
                disabled={pile.length === 0}
                aria-describedby={countFailed ? 'upload-count-problem' : undefined}
                onClick={() => reviewDocuments(pile)}
              >
                {checkButtonWords(pile.length, !countFailed)}
              </Button>
            )}
          </div>
        </div>

        {notice === 'load-failed' && rows.length === 0 ? (
          <div role="alert" style={style().problem}>
            <span style={style().dropIcon}>
              <IconAlertTriangle size={20} aria-hidden />
            </span>
            <Heading level={2} size="md">
              Couldn’t load your uploads
            </Heading>
            <Text color="secondary">The server didn’t answer. Nothing you uploaded is lost. Check the connection, then try again.</Text>
            <Button variant="outline" onClick={() => void fetchExistingDocuments()}>
              Try again
            </Button>
          </div>
        ) : (
          !firstLoad && dropBar
        )}

        {notice === 'load-failed' && rows.length > 0 && (
          <div role="alert">
            <KitCallout
              status="warning"
              fullWidth
              title="This list couldn’t be refreshed"
              description="The statuses below may be out of date. You can still upload."
              action={
                <Button variant="outline" onClick={() => void fetchExistingDocuments()}>
                  Try again
                </Button>
              }
            />
          </div>
        )}

        {countFailed && notice !== 'load-failed' && (
          <div role="alert" id="upload-count-problem">
            <KitCallout
              status="warning"
              fullWidth
              title="Couldn’t count the answers to check"
              description="Documents to check show no number until the count works."
              action={
                <Button variant="outline" onClick={() => void fetchExistingDocuments()}>
                  Try again
                </Button>
              }
            />
          </div>
        )}

        {firstLoad && (
          // drawn as the page will be, so nothing moves when the list comes
          <div aria-hidden style={style().stack}>
            <Skeleton layout="block" height={64} />
            <Skeleton layout="block" height={40} />
            {[160, 120, 200].map((width) => (
              <div key={width} style={style().skeletonRow}>
                <Skeleton layout="inline" width={width} />
                <Skeleton layout="inline" width={96} />
                <Skeleton layout="inline" width={72} />
              </div>
            ))}
          </div>
        )}

        {rows.length > 0 && (
          <div style={style().stack}>
            <div data-upload-tabs role="group" aria-label="Show files by status" style={style().tabs}>
              <TabButton active={tab === null} aria-pressed={tab === null} badge={<span style={style().tabCount}>{rows.length}</span>} onClick={() => { placeAgain(); setTab(null); }}>
                All
              </TabButton>
              {tabs.map((group) => (
                <TabButton
                  key={group}
                  active={tab === group}
                  aria-pressed={tab === group}
                  startIcon={<StatusMark group={group} />}
                  badge={<span style={style().tabCount}>{counts[group]}</span>}
                  onClick={() => {
                    placeAgain();
                    setTab(group);
                  }}
                >
                  {GROUP_WORDS[group]}
                </TabButton>
              ))}
            </div>
            {note !== '' && (
              <Text size="sm" color="secondary">
                {note}
              </Text>
            )}
          </div>
        )}

        {rows.length > 0 && (
          <div style={style().tools}>
            <div style={style().search}>
              {/* the kit's SearchInput entry pulls its date pickers into the bundle; these two primitives are what it is made of */}
              <InputGroup startElement={<IconSearch size={16} aria-hidden />}>
                <Input
                  type="search"
                  aria-label="Search files or clients"
                  placeholder="Search files or clients"
                  value={search}
                  onChange={(event) => {
                    placeAgain();
                    setSearch(event.target.value);
                  }}
                />
              </InputGroup>
            </div>
            <div style={style().sortGroup}>
              <Text color="secondary" aria-hidden>
                Sort
              </Text>
              <ButtonGroup attached variant="outline" role="group" aria-label="Sort">
                {SORTS.map((choice) => (
                  <KitChoice
                    key={choice.sort}
                    chosen={sort === choice.sort}
                    onClick={() => {
                      placeAgain();
                      setSort(choice.sort);
                    }}
                  >
                    {choice.words}
                  </KitChoice>
                ))}
              </ButtonGroup>
            </div>
          </div>
        )}

        {selectedShown.length > 0 && (
          <div role="region" aria-label="Selected files" style={style().bulk}>
            <Text weight="semibold" aria-live="polite">{`${selectedShown.length} selected`}</Text>
            <span style={style().grow} />
            {toReadAgain.length > 0 && (
              <Button variant="outline" size="sm" onClick={readSelectedAgain}>
                {toReadAgain.length === 1 ? 'Read 1 again' : `Read ${toReadAgain.length} again`}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => takeOffList(selectedShown)}>
              Remove from list
            </Button>
            <Button variant="outline" size="sm" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        )}

        {removed.length > 0 && (
          <div role="status" style={style().removedLine}>
            <Text color="secondary">{`Took ${removed.length === 1 ? '1 file' : `${removed.length} files`} off this list. They stay in All documents.`}</Text>
            <Button variant="outline" size="sm" onClick={undoRemove}>
              Undo
            </Button>
          </div>
        )}

        {rows.length > 0 && shownRows.length === 0 && (
          <div style={style().noMatch}>
            <Heading level={2} size="md">
              No file matches
            </Heading>
            <Text color="secondary">{`Try another name, or show all ${rows.length === 1 ? '1 file' : `${rows.length} files`}.`}</Text>
            <Button variant="outline" onClick={showAll}>
              Show all files
            </Button>
          </div>
        )}

        {shownRows.length > 0 && (
          <div data-upload-table style={style().tableFrame}>
            <table aria-label="Uploaded files" style={style().table}>
              <thead>
                <tr>
                  <th scope="col" data-cell="check" style={style().checkCell}>
                    <label style={style().checkTarget}>
                      <Checkbox
                        aria-label="Select all shown"
                        checked={allSelected}
                        indeterminate={selectedShown.length > 0 && !allSelected}
                        disabled={selectable.length === 0}
                        onCheckedChange={(checked) => toggleAll(checked === true)}
                      />
                    </label>
                  </th>
                  <th scope="col" style={style().headCell}>
                    File
                  </th>
                  <th scope="col" data-cell="document" style={style().headCell}>
                    Document
                  </th>
                  <th scope="col" style={{ ...style().headCell, ...style().clientColumn }}>
                    Client
                  </th>
                  <th scope="col" style={{ ...style().headCell, ...style().statusColumn }}>
                    Status
                  </th>
                  <th scope="col" style={{ ...style().headCell, ...style().actionCell }}>
                    <VisuallyHidden>Next step</VisuallyHidden>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shownRows.map((row) => {
                  const title = rowTitle(row);
                  const action = rowAction(row);
                  const detail = rowDetail(row);
                  const who = rowWho(row);
                  const working = row.group === 'reading' || row.group === 'waiting';
                  const documentWords = title !== row.name ? title : working ? 'Working it out…' : '—';
                  const fileLine = [row.pageCount ? `${row.pageCount} pages` : '', detail].filter((part) => part !== '').join(' · ');
                  const fileWords = <FileWords name={row.name} documentWords={documentWords} fileLine={fileLine} />;
                  return (
                    <tr key={row.id} data-upload-row {...(selected.has(row.id) ? { 'data-selected': '' } : {})} style={style().row}>
                      <td data-cell="check" style={style().checkCell}>
                        {row.status !== 'uploading' && (
                          <label style={style().checkTarget}>
                            <Checkbox aria-label={`Select ${row.name}`} checked={selected.has(row.id)} onCheckedChange={(checked) => toggleRow(row.id, checked === true)} />
                          </label>
                        )}
                      </td>
                      <td data-cell="file" style={style().cell}>
                        {row.status === 'uploaded' ? (
                          <Button variant="ghost" fullWidth style={style().rowButton} onClick={() => reviewDocuments(uploadedIds, row.id)}>
                            {fileWords}
                          </Button>
                        ) : (
                          <div style={style().rowButton}>{fileWords}</div>
                        )}
                      </td>
                      <td data-cell="document" style={style().cell}>
                        <Text color={title !== row.name ? 'primary' : 'secondary'} style={style().wrapping}>
                          {documentWords}
                        </Text>
                      </td>
                      <td data-cell="client" style={style().cell}>
                        <Text color={who === null ? 'secondary' : 'primary'} style={style().wrapping}>
                          {who ?? '—'}
                        </Text>
                      </td>
                      <td data-cell="status" style={style().cell}>
                        <span style={style().status}>
                          <StatusMark group={row.group} />
                          <Text color="primary" style={style().wrapping}>
                            {row.statusWords}
                          </Text>
                        </span>
                      </td>
                      <td data-cell="action" style={{ ...style().cell, ...style().actionCell }}>
                        {action?.kind === 'new-copy' ? (
                          <span data-upload-copy style={style().copyPicker}>
                            <input type="file" style={styles.fileInput} aria-label={`Upload a new copy of ${row.name}`} onChange={(event) => void uploadNewCopy(row, event)} />
                            <Button variant="outline" size="sm" tabIndex={-1} aria-hidden style={style().drawnOnly}>
                              {action.words}
                            </Button>
                          </span>
                        ) : (
                          action !== null && (
                            <Button variant="outline" size="sm" onClick={() => fixRow(row)}>
                              {action.words}
                            </Button>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </KitTheme>
  );
};

// The drop box keeps its see-through file input over the whole box: that is what makes a drop land on it (#814).
const styles = {
  fileInput: {
    position: 'absolute',
    inset: 0,
    opacity: 0,
    cursor: 'pointer',
    zIndex: 1,
    width: '100%',
  },
} satisfies Record<string, CSSProperties>;


export default defineFrontComponent({
  universalIdentifier: UPLOAD_WIDGET_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER,
  name: 'upload-widget',
  description: 'Upload files and create extracted document records',
  component: UploadWidget,
  widgetAvailability: {
    pageLayoutType: PageLayoutType.DASHBOARD,
  },
});
