import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import {
  CHAT_PATH,
  callModel,
  ExtractFailedError,
  type ModelRequest,
} from '../extract/call-model.ts';
import {
  documentBlock,
  documentWords,
  type DocumentWords,
} from '../extract/document-words.ts';
import { SCHEMA_PACK } from '../extract/schema-pack.ts';
import {
  SYNTHETIC_T1_ANSWER,
  SYNTHETIC_T1_PAGES,
} from '../extract/__tests__/synthetic-t1.ts';
import { OCR_PRICE_VARIABLE } from '../ocr/ocr-price.ts';
import {
  OCR_MODEL,
  OcrFailedError,
  readPageText,
} from '../ocr/read-page-text.ts';
import { DESTINATIONS } from './destinations.ts';
import { fakeSpendClient } from './fake-spend-client.ts';
import {
  callOutside,
  gateRequest,
  type Network,
  SinGateRefusedError,
  type ShownPage,
} from './gate.ts';
import {
  buildProviderKeyApplicationVariables,
  MISTRAL_KEY_VARIABLE,
} from './provider-key.ts';
import { redactPage } from './redact.ts';
import { createSpendLedger, MONTHLY_CAP_VARIABLE, SPEND } from './spend.ts';
import { sendRequest } from './transport.ts';

// #639: the Mistral key reaches a function only as a secret WORKSPACE app variable, under the
// name the gate reads, and its value never comes back out in a log, an error, a page or a fact.

const LEDGER = fakeSpendClient();
mock.method(
  SPEND,
  'reserve',
  createSpendLedger({ makeClient: () => LEDGER.client }).reserve,
);

// Synthetic, letters only, long enough to be scrubbed. No real key is used anywhere.
const SYNTHETIC_KEY = 'synthetic-mistral-key-for-tests-qwerty';

// --- Twenty's delivery, as its server code does it (twenty-server, logic-function drivers) ---
// build-local-child-process-env.util.ts: the child gets only these names from the server's own env
const HOST_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'NODE_ENV',
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_SYSTEM_CA',
  'NODE_USE_ENV_PROXY',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
];
// is-reserved-env-variable-name.util.ts: the engine's own names and anything starting TWENTY_
const ENGINE_NAMES = [
  'TWENTY_API_URL',
  'TWENTY_SERVER_ROUTES_URL',
  'TWENTY_APP_ACCESS_TOKEN',
  'TWENTY_FUNCTIONS_URL',
  'TWENTY_APP_APPLICATION_ACCESS_TOKEN',
  'TWENTY_API_KEY',
  'APPLICATION_ID',
];
const isReserved = (name: string): boolean =>
  ENGINE_NAMES.includes(name) || name.startsWith('TWENTY_');

type Declared = Record<string, { scope: string; isSecret?: boolean }>;

// application-variable.service.ts toEnvVariables: WORKSPACE variables, not reserved, under the
// manifest's own key, decrypted; a variable with no value typed in arrives as ''
const deliveredEnv = (
  serverEnv: Record<string, string>,
  declared: Declared,
  typedInSettings: Record<string, string>,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const name of HOST_ENV_ALLOWLIST)
    if (serverEnv[name] !== undefined) env[name] = serverEnv[name];
  for (const [name, variable] of Object.entries(declared)) {
    if (variable.scope === 'USER' || isReserved(name)) continue;
    env[name] = typedInSettings[name] ?? '';
  }
  return env;
};

// runs `run` with process.env replaced by exactly `env`, as the child process would see it
const asFunction = async (
  env: Record<string, string>,
  run: () => Promise<void>,
): Promise<void> => {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);
  try {
    await run();
  } finally {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, saved);
  }
};

const withKey = async (run: () => Promise<void>): Promise<void> => {
  const before = process.env[MISTRAL_KEY_VARIABLE];
  process.env[MISTRAL_KEY_VARIABLE] = SYNTHETIC_KEY;
  try {
    await run();
  } finally {
    if (before === undefined) delete process.env[MISTRAL_KEY_VARIABLE];
    else process.env[MISTRAL_KEY_VARIABLE] = before;
  }
};

// every console line and every logger line a test produces
const captureAllLogs = () => {
  const lines: string[] = [];
  const keep = (...parts: unknown[]) => {
    lines.push(
      parts
        .map((part) =>
          part instanceof Error
            ? `${part.message}\n${part.stack}`
            : String(part),
        )
        .join(' '),
    );
  };
  const mocks = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
    (level) => mock.method(console, level, keep),
  );
  return {
    lines,
    logger: { info: (line: string) => lines.push(line) },
    restore: () => mocks.forEach((m) => m.mock.restore()),
  };
};

const shownError = (error: unknown): string => {
  if (!(error instanceof Error))
    return typeof error === 'string'
      ? error
      : (JSON.stringify(error) ?? String(error));
  const cause = (error as Error & { cause?: unknown }).cause;
  return `${error.name} ${error.message}\n${error.stack ?? ''}\n${cause === undefined ? '' : shownError(cause)}`;
};

const echo = (status: number, extra: unknown = {}) => ({
  status,
  body: {
    error: `invalid key ${SYNTHETIC_KEY}`,
    echoed: { authorization: `Bearer ${SYNTHETIC_KEY}` },
    ...(extra as object),
  },
});

type Sent = { headers: Record<string, string> };

const scripted = (
  answers: Array<{ status: number; body: unknown } | Error>,
): { network: Network; sent: Sent[] } => {
  const sent: Sent[] = [];
  const network: Network = async (_url, init) => {
    sent.push({ headers: init.headers });
    const answer = answers[sent.length - 1];
    if (answer === undefined || answer instanceof Error)
      throw answer ?? new Error('no answer left');
    return {
      status: answer.status,
      text: async () => JSON.stringify(answer.body),
    };
  };
  return { network, sent };
};

const chatRequest = () =>
  gateRequest(
    {
      requestId: 'request-1',
      destination: 'mistral',
      path: CHAT_PATH,
      body: { model: 'mistral-small-latest', messages: [] },
      estimateUsd: 0.01,
    },
    { info: () => undefined },
  );

describe('the Mistral key is a secret workspace app variable', () => {
  it('is declared secret, WORKSPACE scope, with no value, under the name the gate reads', () => {
    const declared = buildProviderKeyApplicationVariables('TEXT');
    // the Mistral key, then the two variables for the local Claude adapter (WEALFLOW_MODEL_PROVIDER and its secret)
    assert.deepEqual(Object.keys(declared), [
      DESTINATIONS.mistral.auth.kind === 'none'
        ? ''
        : DESTINATIONS.mistral.auth.variable,
      'WEALFLOW_MODEL_PROVIDER',
      DESTINATIONS.claude.auth.kind === 'none' ? '' : DESTINATIONS.claude.auth.variable,
    ]);
    const variable = declared[MISTRAL_KEY_VARIABLE];
    assert.equal(variable.isSecret, true);
    assert.equal(variable.scope, 'WORKSPACE');
    assert.equal('value' in variable, false);
    assert.equal(isReserved(MISTRAL_KEY_VARIABLE), false);
  });

  it('reaches the function as Twenty delivers it, and the call carries it', async () => {
    const env = deliveredEnv(
      { PATH: '/usr/bin' },
      buildProviderKeyApplicationVariables('TEXT'),
      {
        [MISTRAL_KEY_VARIABLE]: SYNTHETIC_KEY,
      },
    );
    const { network, sent } = scripted([{ status: 200, body: {} }]);
    await asFunction(env, async () => {
      await callOutside(chatRequest(), { network });
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].headers.authorization, `Bearer ${SYNTHETIC_KEY}`);
  });

  it('never reaches the function from the server’s own environment: the call is refused, nothing sent', async () => {
    const env = deliveredEnv(
      { PATH: '/usr/bin', [MISTRAL_KEY_VARIABLE]: SYNTHETIC_KEY },
      {},
      {},
    );
    assert.equal(MISTRAL_KEY_VARIABLE in env, false);
    const { network, sent } = scripted([{ status: 200, body: {} }]);
    await asFunction(env, async () => {
      await assert.rejects(
        callOutside(chatRequest(), { network }),
        SinGateRefusedError,
      );
    });
    assert.equal(sent.length, 0);
  });

  it('is refused, not sent bare, when declared but nothing is typed in Settings yet', async () => {
    const env = deliveredEnv(
      {},
      buildProviderKeyApplicationVariables('TEXT'),
      {},
    );
    assert.equal(env[MISTRAL_KEY_VARIABLE], '');
    const { network, sent } = scripted([{ status: 200, body: {} }]);
    await asFunction(env, async () => {
      await assert.rejects(
        callOutside(chatRequest(), { network }),
        SinGateRefusedError,
      );
    });
    assert.equal(sent.length, 0);
  });
});

describe('the key’s value never comes back out', () => {
  let logs: ReturnType<typeof captureAllLogs>;
  let savedCap: string | undefined;

  beforeEach(() => {
    logs = captureAllLogs();
    savedCap = process.env[MONTHLY_CAP_VARIABLE];
    delete process.env[MONTHLY_CAP_VARIABLE];
  });

  afterEach(() => {
    logs.restore();
    if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
    else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
  });

  const assertNoKey = (where: string, text: string): void => {
    assert.equal(text.includes(SYNTHETIC_KEY), false, `the key is in ${where}`);
  };
  const assertLogsClean = (): void =>
    assertNoKey('a log line', logs.lines.join('\n'));

  for (const status of [200, 401, 500]) {
    it(`not in the answer text when a ${status} answer echoes it`, async () => {
      await withKey(async () => {
        const { network, sent } = scripted([echo(status)]);
        const response = await callOutside(chatRequest(), { network });
        assert.equal(sent[0].headers.authorization, `Bearer ${SYNTHETIC_KEY}`);
        const text = await response.text();
        assertNoKey('the answer', text);
        assert.match(text, /\[key removed\]/);
      });
      assertLogsClean();
    });
  }

  it('not in the error when the send throws with the key in its message or its cause', async () => {
    const withMessage = new Error(
      `connect failed, header Bearer ${SYNTHETIC_KEY}`,
    );
    const withCause = Object.assign(new TypeError('fetch failed'), {
      cause: {
        request: { headers: { authorization: `Bearer ${SYNTHETIC_KEY}` } },
      },
    });
    for (const thrown of [withMessage, withCause]) {
      await withKey(async () => {
        const { network } = scripted([thrown]);
        const error = await callOutside(chatRequest(), { network }).then(
          () => assert.fail('the send should throw'),
          (caught: unknown) => caught,
        );
        assertNoKey('the error', shownError(error));
        assertNoKey(
          'the error as JSON',
          JSON.stringify(error, Object.getOwnPropertyNames(error as object)),
        );
      });
    }
    assertLogsClean();
  });

  it('not in a log line when the ledger write fails after an echoing answer', async () => {
    const fake = fakeSpendClient();
    await withKey(async () => {
      const echoing = scripted([echo(200)]).network;
      // the settle fails, not the sent mark before it (#694)
      const network: Network = async (url, init) => {
        fake.failOn('update');
        return echoing(url, init);
      };
      const gated = chatRequest();
      // the transport's test seam: a ledger whose write fails
      const response = await sendRequest(
        {
          destination: gated.destination,
          method: 'POST',
          path: gated.path,
          body: gated.body,
          pages: [],
          estimateUsd: 0.01,
        },
        { network },
        createSpendLedger({ makeClient: () => fake.client }),
      );
      assertNoKey('the answer', await response.text());
    });
    assert.ok(
      logs.lines.some((line) => line.includes('spend_ledger_write_failed')),
    );
    assertLogsClean();
  });

  it('not in a page’s text, blocks or log when OCR echoes it', async () => {
    const { dataUrl } = redactPage({
      width: 40,
      height: 30,
      pixels: new Uint8Array(40 * 30 * 4).fill(255),
      words: [{ id: 'w0', text: 'Statement', line: 'l1', box: [2, 2, 20, 8] }],
    });
    const page: ShownPage = {
      pageNumber: 1,
      dataUrl,
      widthPx: 40,
      heightPx: 30,
      words: [],
    };
    const markdown = `Box 13 Interest ${SYNTHETIC_KEY}`;
    const answer = {
      status: 200,
      body: {
        pages: [
          {
            index: 0,
            markdown,
            dimensions: { width: 1600, height: 1200 },
            blocks: [{ type: 'text', content: markdown }],
          },
        ],
        model: OCR_MODEL,
        usage_info: { pages_processed: 1 },
      },
    };
    await withKey(async () => {
      const read = await readPageText(page, 'request-1', {
        network: scripted([answer]).network,
        logger: logs.logger,
        environment: { [OCR_PRICE_VARIABLE]: '0.002' },
        wait: async () => undefined,
      });
      assertNoKey('the page', JSON.stringify(read));
      // three thrown sends: the page fails, and the failure carries no key
      const thrown = new Error(`Bearer ${SYNTHETIC_KEY}`);
      await assert.rejects(
        readPageText(page, 'request-2', {
          network: scripted([thrown, thrown, thrown]).network,
          logger: logs.logger,
          environment: { [OCR_PRICE_VARIABLE]: '0.002' },
          wait: async () => undefined,
        }),
        (error: unknown) =>
          error instanceof OcrFailedError &&
          !shownError(error).includes(SYNTHETIC_KEY),
      );
    });
    assertLogsClean();
  });

  it('not in a read value (a fact) or a log when the model echoes it', async () => {
    const block = documentBlock(
      documentWords(SYNTHETIC_T1_PAGES) as DocumentWords,
      'qwertyasdfgh',
    );
    const request: ModelRequest = {
      requestId: 'extract-testrunletters',
      model: 'mistral-small-latest',
      family: SCHEMA_PACK.T1,
      documentBlock: block,
      prices: { usdPerMillionIn: 0.1, usdPerMillionOut: 0.3 },
      maxInputTokens: 100_000,
    };
    const answer = {
      ...SYNTHETIC_T1_ANSWER,
      first_name: {
        ...SYNTHETIC_T1_ANSWER.first_name,
        raw_text: `Avery ${SYNTHETIC_KEY}`,
      },
    };
    const reply = {
      status: 200,
      body: {
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: JSON.stringify(answer) },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 1650,
          completion_tokens: 880,
          total_tokens: 2530,
        },
      },
    };
    await withKey(async () => {
      const read = await callModel(request, {
        network: scripted([reply]).network,
        logger: logs.logger,
        wait: async () => undefined,
      });
      assertNoKey('a read value', JSON.stringify(read.answer));
      assert.match(JSON.stringify(read.answer), /\[key removed\]/);
      const thrown = new Error(`Bearer ${SYNTHETIC_KEY}`);
      await assert.rejects(
        callModel(request, {
          network: scripted([thrown, thrown, thrown]).network,
          logger: logs.logger,
          wait: async () => undefined,
        }),
        (error: unknown) =>
          error instanceof ExtractFailedError &&
          !shownError(error).includes(SYNTHETIC_KEY),
      );
    });
    assertLogsClean();
  });
});
