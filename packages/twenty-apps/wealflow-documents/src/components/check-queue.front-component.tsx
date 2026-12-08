import './upload-widget.css';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineFrontComponent } from 'twenty-sdk/define';
import { AppPath, navigate, useLocation } from 'twenty-sdk/front-component';
import { IconAlertTriangle } from 'twenty-ui/icon';
import { Skeleton } from 'twenty-ui/primitives/feedback';
import { Button } from 'twenty-ui/primitives/input';
import { Heading, Text } from 'twenty-ui/primitives/typography';

import { CHECK_QUEUE_FRONT_COMPONENT_ID } from '../check-queue/check-queue-ids';
import { type QueueLoad, queueSummaryWords } from '../check-queue/check-queue-model';
import { loadQueue, type Queue } from '../check-queue/load-queue';
import { originOf, originParams, QUEUE_PARAM, TO_CHECK_QUEUE } from '../review/review-origin';
import { checkButtonWords, rowTitle, rowWho } from '../upload/upload-widget-model';
import { KitCallout, KitTheme } from './kit-theme';
import { openUploadPage } from './open-upload-page';
import { FileWords, StatusMark, uploadStyle as style } from './upload-table';

const readQueue = (): Promise<Queue> => {
  const client = new CoreApiClient();
  // the cast: the client's types are older than title and year
  return loadQueue((request) => client.query(request as never));
};

const CheckQueue = () => {
  const pathname = useLocation()?.pathname;
  const [load, setLoad] = useState<QueueLoad>('loading');
  const [queue, setQueue] = useState<Queue>({ rows: [], complete: true });
  const mounted = useRef(true);

  const fetchQueue = useCallback(async () => {
    setLoad('loading');
    try {
      const loaded = await readQueue();
      if (!mounted.current) return;
      setQueue(loaded);
      setLoad('loaded');
    } catch (error) {
      console.error('Failed to read the documents to check:', error);
      if (mounted.current) setLoad('failed');
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void fetchQueue();
    return () => {
      mounted.current = false;
    };
  }, [fetchQueue]);

  const { rows } = queue;
  const ids = rows.map((row) => row.id);
  const checkDocuments = (firstId = ids[0]) => {
    if (!firstId) return;
    void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: firstId }, {
      ...originParams(originOf('check-answers', pathname)),
      [QUEUE_PARAM]: TO_CHECK_QUEUE,
    });
  };
  const loading = load === 'loading';

  return (
    <KitTheme>
      {/* data-upload-page: the Upload page's 44px touch rule reaches these buttons too */}
      <section data-upload-page aria-labelledby="check-queue-title" aria-busy={loading} style={style().frame}>
        <div style={style().head}>
          <div style={style().stack}>
            <Heading level={1} size="lg" id="check-queue-title">
              Check answers
            </Heading>
            <Text color="secondary" aria-live="polite">
              {load === 'loaded' ? queueSummaryWords(rows) : 'Every document with answers waiting for you.'}
            </Text>
          </div>
          {load === 'loaded' && rows.length > 0 && (
            <div style={style().headActions}>
              <Button variant="solid" color="accent" onClick={() => checkDocuments()}>
                {checkButtonWords(rows.length)}
              </Button>
            </div>
          )}
        </div>

        {loading && (
          // drawn as the list will be, so nothing moves when it comes
          <div aria-hidden style={style().stack}>
            {[160, 120, 200].map((width) => (
              <div key={width} style={style().skeletonRow}>
                <Skeleton layout="inline" width={width} />
                <Skeleton layout="inline" width={96} />
                <Skeleton layout="inline" width={72} />
              </div>
            ))}
          </div>
        )}

        {load === 'failed' && (
          <div role="alert" style={style().problem}>
            <span style={style().dropIcon}>
              <IconAlertTriangle size={20} aria-hidden />
            </span>
            <Heading level={2} size="md">
              Couldn’t load the documents to check
            </Heading>
            <Text color="secondary">The server didn’t answer. No answer was changed. Check the connection, then try again.</Text>
            <Button variant="outline" onClick={() => void fetchQueue()}>
              Try again
            </Button>
          </div>
        )}

        {load === 'loaded' && !queue.complete && (
          <div role="status">
            <KitCallout
              status="warning"
              fullWidth
              title="Not every answer was counted"
              description="More answers are waiting than this page can count, so some documents or counts may be missing."
            />
          </div>
        )}

        {load === 'loaded' && rows.length === 0 && (
          <div style={style().noMatch}>
            <Heading level={2} size="md">
              Nothing to check
            </Heading>
            <Text color="secondary">Every answer read so far is checked. A document shows here once it is read and has answers for you.</Text>
            <Button variant="solid" color="accent" onClick={() => void openUploadPage()}>
              Upload a document
            </Button>
          </div>
        )}

        {load === 'loaded' && rows.length > 0 && (
          // data-no-select: no tick column, so the narrow layout starts at the file
          <div data-upload-table data-no-select style={style().tableFrame}>
            <table aria-label="Documents to check" style={style().table}>
              <thead>
                <tr>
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
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const title = rowTitle(row);
                  const who = rowWho(row);
                  const documentWords = title !== row.name ? title : '—';
                  return (
                    <tr key={row.id} data-upload-row style={style().row}>
                      <td data-cell="file" style={style().cell}>
                        <Button variant="ghost" fullWidth style={style().rowButton} onClick={() => checkDocuments(row.id)}>
                          <FileWords name={row.name} documentWords={documentWords} fileLine={row.pageCount ? `${row.pageCount} pages` : ''} />
                        </Button>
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

export default defineFrontComponent({
  universalIdentifier: CHECK_QUEUE_FRONT_COMPONENT_ID,
  name: 'check-queue',
  description: 'Every document with answers still to check, with how many, each opening the check screen.',
  component: CheckQueue,
});
