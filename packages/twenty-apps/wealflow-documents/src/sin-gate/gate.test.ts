import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import {
  callOutside,
  GatedRequest,
  gateRequest,
  type GateLogger,
  type OutsideRequest,
  type Network,
  SinGateRefusedError,
} from './gate.ts';
import { MISTRAL_FLOORS_USD, MISTRAL_LIST_PRICES_USD, MISTRAL_OCR } from './destinations.ts';
import { LISTED_SHAPES, NOT_A_SIN } from './listed-shapes.ts';
import { redactPage } from './redact.ts';
import { replayNetwork } from './replay.ts';
import { SIN_TOKEN, sinSpans } from './sin-rule.ts';
import { fakeSpendClient } from './fake-spend-client.ts';
import { createSpendLedger, MONTHLY_CAP_VARIABLE, SPEND, type SpendLedger, WaitingForBudgetError } from './spend.ts';
import { sendRequest } from './transport.ts';

// The one ledger callOutside meets keeps its entries in Twenty; here they go to a fake instead.
const SHARED_LEDGER = fakeSpendClient();
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => SHARED_LEDGER.client }).reserve);

const freshLedger = () => {
  const fake = fakeSpendClient();
  return { fake, ledger: createSpendLedger({ makeClient: () => fake.client }) };
};

// a live call needs its key (CR-1 B1); the "no key" tests take it away
const KEY_VARIABLE = 'MISTRAL_API_KEY';
process.env[KEY_VARIABLE] = 'synthetic-test-key';

// Synthetic only: CRA's published sample SIN, and a Luhn-built one (a number cannot lead with 0).
const SAMPLE_SIN = '046454286';
const NUMBER_SIN = 130692544;
const SPACED_SIN = '046 454 286';

type SentCall = { url: string; method: string; headers: Record<string, string>; body: string };

const spyNetwork = (status = 200): { network: Network; calls: SentCall[] } => {
  const calls: SentCall[] = [];
  const network: Network = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ?? '' });
    return { status, text: async () => '' };
  };
  return { network, calls };
};

const send = (gated: GatedRequest, network: Network) => callOutside(gated, { network });

// the transport's test seam, which callOutside never passes: a fresh ledger a test
const sendWithLedger = (gated: GatedRequest, network: Network, ledger: SpendLedger) =>
  sendRequest(gated, { network }, ledger);

const withEnvironment = async (
  values: Record<string, string | undefined>,
  run: () => Promise<unknown>,
): Promise<void> => {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  const put = (entries: Record<string, string | undefined>): void => {
    for (const [name, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  put(values);
  try {
    await run();
  } finally {
    put(before);
  }
};

const captureLog = (): { logger: GateLogger; lines: string[] } => {
  const lines: string[] = [];
  return { logger: { info: (line) => lines.push(line) }, lines };
};

const CHAT_PATH = '/v1/chat/completions';

const outsideRequest = (body: unknown, overrides: Partial<OutsideRequest> = {}): OutsideRequest => ({
  requestId: 'request-1',
  destination: 'mistral',
  path: CHAT_PATH,
  body: { model: 'mistral-small-latest', ...(body as object) },
  estimateUsd: 0.01,
  ...overrides,
});

const digitsOnly = (text: string): string => text.replace(/[^0-9]/g, '');

const assertSentNoSin = (call: SentCall): void => {
  const everything = `${call.url} ${JSON.stringify(call.headers)} ${call.body}`;
  assert.equal(digitsOnly(everything).includes(SAMPLE_SIN), false);
  assert.equal(sinSpans(everything).length, 0);
};

describe('the gate masks text before it leaves', () => {
  const shapes: Array<[string, string]> = [
    ['spaces', SPACED_SIN],
    ['dashes', '046-454-286'],
    ['no separator', SAMPLE_SIN],
    ['a split over two lines', '046 454\n286'],
    ['a wrap over three lines', '046\n454\n286'],
  ];

  for (const [name, sin] of shapes) {
    it(`sends a SIN written with ${name} as the token`, async () => {
      const { network, calls } = spyNetwork();
      const gated = gateRequest(outsideRequest({ prompt: `Client SIN ${sin} on page 1` }), captureLog().logger);
      await send(gated, network);
      assert.equal(calls.length, 1);
      assert.equal(JSON.parse(calls[0].body).prompt, `Client SIN ${SIN_TOKEN} on page 1`);
      assertSentNoSin(calls[0]);
    });
  }

  it('masks strings nested in arrays and objects', async () => {
    const { network, calls } = spyNetwork();
    const body = { messages: [{ role: 'user', content: [{ type: 'text', text: SPACED_SIN }] }] };
    await send(gateRequest(outsideRequest(body), captureLog().logger), network);
    assert.equal(JSON.parse(calls[0].body).messages[0].content[0].text, SIN_TOKEN);
    assertSentNoSin(calls[0]);
  });

  it('needs the check before serializing: JSON hides a line-break split from the rule', () => {
    const serialized = JSON.stringify({ text: '046 454\n286' });
    assert.equal(sinSpans(serialized).length, 0);
    assert.equal(sinSpans('046 454\n286').length, 1);
  });
});

describe('the shapes #572 lists, in a text body', () => {
  for (const [name, lines] of LISTED_SHAPES) {
    it(`masks ${name}`, () => {
      const gated = gateRequest(outsideRequest({ prompt: lines.join('\n') }), captureLog().logger);
      assert.equal(digitsOnly(JSON.parse(gated.body ?? '{}').prompt).includes(SAMPLE_SIN), false);
      assert.equal(sinSpans(gated.body ?? '').length, 0);
    });
  }

  for (const [name, lines] of NOT_A_SIN) {
    it(`sends ${name} as it was`, () => {
      const prompt = lines.join('\n');
      const gated = gateRequest(outsideRequest({ prompt }), captureLog().logger);
      assert.equal(JSON.parse(gated.body ?? '{}').prompt, prompt);
    });
  }

  it("leaves the caller's own body unchanged after masking", () => {
    const body = { messages: [{ role: 'user', content: LISTED_SHAPES.map(([, lines]) => lines.join('\n')).join('\n\n') }] };
    const before = structuredClone(body);
    const gated = gateRequest(outsideRequest(body), captureLog().logger);
    assert.deepEqual(body, before);
    assert.equal(digitsOnly(gated.body ?? '').includes(SAMPLE_SIN), false);
  });
});

describe('the gate refuses what it must not mask', () => {
  const refusals: Array<[string, OutsideRequest]> = [
    ['a destination not on the list', outsideRequest({}, { destination: 'vertex' })],
    ['a path the destination does not allow', outsideRequest({}, { path: `/v1/files/${SAMPLE_SIN}` })],
    ['a GET to a POST path', outsideRequest({}, { method: 'GET' })],
    ['a negative cost estimate', outsideRequest({}, { estimateUsd: -1 })],
    ['a cost estimate that is no number', outsideRequest({}, { estimateUsd: Number.NaN })],
    ['a body the destination refuses', outsideRequest({ tools: [] })],
    ['a SIN as a body key', outsideRequest({ [SPACED_SIN]: 'a' })],
    ['a SIN as a JSON number', outsideRequest({ value: NUMBER_SIN })],
    ['a SIN in the request id', outsideRequest({}, { requestId: SPACED_SIN })],
    ['an encoded image', outsideRequest({ image: `data:image/png;base64,${'A'.repeat(64)}` })],
    ['a long base64 run', outsideRequest({ file: 'QUJD'.repeat(60) })],
  ];

  for (const [name, request] of refusals) {
    it(`refuses ${name} and sends nothing`, async () => {
      const { network, calls } = spyNetwork();
      const { logger, lines } = captureLog();
      assert.throws(() => send(gateRequest(request, logger), network), SinGateRefusedError);
      assert.equal(calls.length, 0);
      assert.equal(lines.length, 1);
      assert.equal(JSON.parse(lines[0]).refused, true);
      assert.equal(digitsOnly(lines[0]).includes('454'), false);
    });
  }
});

describe('nothing but a gated request reaches the network', () => {
  const gatedLooking = {
    requestId: 'forged',
    destination: 'mistral',
    method: 'POST' as const,
    path: CHAT_PATH,
    body: JSON.stringify({ model: 'mistral-small-latest', prompt: SPACED_SIN }),
    pages: [],
    estimateUsd: 0,
  };

  it('refuses a plain object cast to a gated request', async () => {
    const { network, calls } = spyNetwork();
    await assert.rejects(send(gatedLooking as unknown as GatedRequest, network), SinGateRefusedError);
    assert.equal(calls.length, 0);
  });

  it('refuses an object made from the gated prototype', async () => {
    const { network, calls } = spyNetwork();
    const forged = Object.assign(Object.create(GatedRequest.prototype), gatedLooking);
    await assert.rejects(send(forged, network), SinGateRefusedError);
    assert.equal(calls.length, 0);
  });

  it('refuses to construct a gated request without the gate', () => {
    assert.throws(
      () => new GatedRequest(Symbol('sin-gate'), gatedLooking),
      SinGateRefusedError,
    );
  });

  it('keeps a gated request frozen after the gate', () => {
    const gated = gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger);
    assert.throws(() => {
      (gated as { body: string }).body = SPACED_SIN;
    }, TypeError);
    assert.throws(() => {
      (gated as { path: string }).path = '/v1/files';
    }, TypeError);
  });
});

describe('the one header the SIN check skips', () => {
  // a synthetic key that happens to hold a SIN-shaped run, as a random key can
  const SERVICE_KEY = `test-key-${SAMPLE_SIN}-synthetic`;

  const withKey = async (run: () => Promise<unknown>): Promise<void> => {
    const before = process.env[KEY_VARIABLE];
    process.env[KEY_VARIABLE] = SERVICE_KEY;
    try {
      await run();
    } finally {
      if (before === undefined) delete process.env[KEY_VARIABLE];
      else process.env[KEY_VARIABLE] = before;
    }
  };

  it('sends the destination\'s key from the environment, unchecked, to its own origin', async () => {
    const { network, calls } = spyNetwork();
    await withKey(() => send(gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger), network));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `https://api.us.mistral.ai${CHAT_PATH}`);
    assert.equal(calls[0].headers.authorization, `Bearer ${SERVICE_KEY}`);
  });

  it('never sends a header a caller passed in', async () => {
    const { network, calls } = spyNetwork();
    const request = { ...outsideRequest({ prompt: 'hello' }), headers: { authorization: 'Bearer caller' } };
    await withKey(() => send(gateRequest(request, captureLog().logger), network));
    assert.deepEqual(Object.keys(calls[0].headers).sort(), ['authorization', 'content-type']);
    assert.equal(calls[0].headers.authorization, `Bearer ${SERVICE_KEY}`);
  });

  it('sends the key trimmed, never with the spaces or newline around it', async () => {
    const { network, calls } = spyNetwork();
    await withEnvironment({ [KEY_VARIABLE]: ` ${SERVICE_KEY}\n` }, () =>
      send(gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger), network),
    );
    assert.equal(calls[0].headers.authorization, `Bearer ${SERVICE_KEY}`);
  });

  // fetch trims a whitespace key to a bare `Bearer`, so it would send with no account (CR-1 B1)
  for (const [name, value] of [
    ['unset', undefined],
    ['empty', ''],
    ['spaces', '   '],
    ['a tab', '\t'],
    ['a newline', '\n'],
  ] as const) {
    it(`refuses a live call with the key ${name}, before reserving or sending`, async () => {
      const { network, calls } = spyNetwork();
      const { fake, ledger } = freshLedger();
      const sharedWrites = SHARED_LEDGER.writes();
      const gated = gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger);
      await withEnvironment({ [KEY_VARIABLE]: value }, async () => {
        await assert.rejects(send(gated, network), SinGateRefusedError);
        await assert.rejects(sendWithLedger(gated, network, ledger), SinGateRefusedError);
      });
      assert.equal(calls.length, 0);
      assert.equal(fake.writes() + SHARED_LEDGER.writes() - sharedWrites, 0);
    });
  }

  it('answers a replay with no key, and sends no auth header to it', async () => {
    const replay = replayNetwork([
      { destination: 'mistral', method: 'POST', path: CHAT_PATH, status: 200, body: '{"ok":true}' },
    ]);
    const gated = gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger);
    const sharedCalls = { ...SHARED_LEDGER.calls };
    await withEnvironment({ [KEY_VARIABLE]: undefined }, async () => {
      const response = await send(gated, replay);
      assert.equal(await response.text(), '{"ok":true}');
    });
    assert.equal(replay.unused(), 0);
    assert.deepEqual(SHARED_LEDGER.calls, sharedCalls);
  });

  it('answers a replay at a $0 cap with the key unset, empty or only whitespace', async () => {
    const recorded = () =>
      replayNetwork([{ destination: 'mistral', method: 'POST', path: CHAT_PATH, status: 200, body: '{"ok":true}' }]);
    for (const value of [undefined, '', '   ', '\t', '\n']) {
      const [shared, fresh] = [recorded(), recorded()];
      const { fake, ledger } = freshLedger();
      const sharedCalls = { ...SHARED_LEDGER.calls };
      const gated = gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger);
      await withEnvironment({ [KEY_VARIABLE]: value, [MONTHLY_CAP_VARIABLE]: '0' }, async () => {
        assert.equal(await (await send(gated, shared)).text(), '{"ok":true}');
        assert.equal(await (await sendWithLedger(gated, fresh, ledger)).text(), '{"ok":true}');
      });
      assert.equal(shared.unused() + fresh.unused(), 0);
      assert.deepEqual(fake.calls, { create: 0, aggregate: 0, update: 0 });
      assert.deepEqual(SHARED_LEDGER.calls, sharedCalls);
    }
  });

  it('writes no ledger rows for a replay, even past the cap', async () => {
    const replay = replayNetwork([
      { destination: 'mistral', method: 'POST', path: CHAT_PATH, status: 200, body: '{}' },
    ]);
    const { fake, ledger } = freshLedger();
    const costly = gateRequest(outsideRequest({ prompt: 'hello' }, { estimateUsd: 50 }), captureLog().logger);
    await sendWithLedger(costly, replay, ledger);
    assert.deepEqual(fake.calls, { create: 0, aggregate: 0, update: 0 });
    assert.equal(ledger.clientMade(), false);
  });
});

describe('the monthly cap', () => {
  const gated = (): GatedRequest => gateRequest(outsideRequest({ prompt: 'hello' }), captureLog().logger);

  it('settles the estimate on an answer', async () => {
    const { fake, ledger } = freshLedger();
    await sendWithLedger(gated(), spyNetwork().network, ledger);
    assert.deepEqual(
      fake.entries.map(({ status, chargeUsd }) => ({ status, chargeUsd })),
      [{ status: 'SETTLED', chargeUsd: 0.01 }],
    );
  });

  it('charges at least the destination floor, whatever the caller estimates', async () => {
    const floor = MISTRAL_FLOORS_USD[CHAT_PATH];
    assert.ok(floor > 0);
    for (const estimateUsd of [0, undefined]) {
      const { fake, ledger } = freshLedger();
      const cheap = gateRequest(outsideRequest({ prompt: 'hello' }, { estimateUsd }), captureLog().logger);
      await sendWithLedger(cheap, spyNetwork().network, ledger);
      assert.equal(fake.countedUsd(), floor);
    }
  });

  it('stops a run of zero-estimate calls at the cap', async () => {
    const floor = MISTRAL_FLOORS_USD[CHAT_PATH];
    const { network, calls } = spyNetwork();
    const cap = SHARED_LEDGER.countedUsd() + floor * 2.5;
    await withEnvironment({ [MONTHLY_CAP_VARIABLE]: String(cap) }, async () => {
      for (let index = 0; index < 10; index += 1) {
        const free = gateRequest(outsideRequest({ prompt: 'hello' }, { estimateUsd: 0 }), captureLog().logger);
        await send(free, network).catch((error: unknown) => {
          assert.ok(error instanceof WaitingForBudgetError);
        });
      }
    });
    assert.equal(calls.length, 2);
  });

  it('meets the one cap even when a caller passes its own ledger', async () => {
    const { network, calls } = spyNetwork();
    const cap = SHARED_LEDGER.countedUsd() + 0.015;
    await withEnvironment({ [MONTHLY_CAP_VARIABLE]: String(cap) }, async () => {
      await send(gated(), network);
      const sneaky = { network, ledger: freshLedger().ledger } as Parameters<typeof callOutside>[1];
      await assert.rejects(callOutside(gated(), sneaky), WaitingForBudgetError);
    });
    assert.equal(calls.length, 1);
  });

  it('keeps counting a send that throws after it left: it may be billed (CR-1 B1 on #694)', async () => {
    const { fake, ledger } = freshLedger();
    const failing: Network = async () => {
      throw new Error('connection reset');
    };
    await assert.rejects(sendWithLedger(gated(), failing, ledger), /connection reset/);
    assert.equal(fake.entries.length, 1);
    assert.equal(fake.entries[0].status, 'RESERVED');
    assert.match(fake.entries[0].sentAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(fake.entries[0].releasedAt, undefined);
    assert.equal(fake.countedUsd(), 0.01);
  });

  it('releases the reservation when the service answers with a refusal (500)', async () => {
    const { fake, ledger } = freshLedger();
    await sendWithLedger(gated(), spyNetwork(500).network, ledger);
    assert.deepEqual(fake.entries.map((entry) => entry.status), ['RELEASED']);
    assert.notEqual(fake.entries[0].releasedAt, undefined);
    assert.equal(fake.countedUsd(), 0);
  });

  it('marks the entry sent before the call goes out (#552)', async () => {
    const { fake, ledger } = freshLedger();
    const seen: { sentAt?: string; status: string }[] = [];
    const network: Network = async () => {
      seen.push({ sentAt: fake.entries[0]?.sentAt, status: fake.entries[0]?.status });
      return { status: 200, text: async () => '' };
    };
    await sendWithLedger(gated(), network, ledger);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].status, 'RESERVED');
    assert.match(seen[0].sentAt ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(fake.entries[0].status, 'SETTLED');
    assert.equal(fake.entries[0].releasedAt, undefined);
  });

  it('sends nothing when the sent mark cannot be written, and releases the entry (#552)', async () => {
    const { fake, ledger } = freshLedger();
    fake.failOn('sent');
    const { network, calls } = spyNetwork();
    await assert.rejects(sendWithLedger(gated(), network, ledger), WaitingForBudgetError);
    assert.equal(calls.length, 0);
    assert.equal(fake.entries.length, 1);
    assert.equal(fake.entries[0].status, 'RELEASED');
    assert.equal(fake.entries[0].sentAt, undefined);
    assert.ok(fake.entries[0].releasedAt !== undefined);
    assert.equal(fake.countedUsd(), 0);
  });

  it('sends nothing once the cap is reached', async () => {
    const { ledger } = freshLedger();
    const { network, calls } = spyNetwork();
    const costly = gateRequest(outsideRequest({ prompt: 'hello' }, { estimateUsd: 20.01 }), captureLog().logger);
    await assert.rejects(sendWithLedger(costly, network, ledger), WaitingForBudgetError);
    assert.equal(calls.length, 0);
  });

  it('sends nothing when the ledger cannot be read', async () => {
    const unreadable = freshLedger();
    unreadable.fake.failOn('aggregate');
    const { network, calls } = spyNetwork();
    await assert.rejects(sendWithLedger(gated(), network, unreadable.ledger), WaitingForBudgetError);
    assert.equal(calls.length, 0);
  });

  // #637: an answer's own usage at the configured prices; 1000 tokens in and 200 out at 2 and 6 a million
  const PRICES = { kind: 'tokens' as const, usdPerMillionIn: 2, usdPerMillionOut: 6 };
  const USAGE_USD = (1000 * 2 + 200 * 6) / 1_000_000;
  const priced = (): GatedRequest =>
    gateRequest(outsideRequest({ prompt: 'hello' }, { prices: PRICES }), captureLog().logger);
  const answering = (status: number, body: unknown): Network => async () => ({
    status,
    text: async () => JSON.stringify(body),
  });
  const withUsage = { usage: { prompt_tokens: 1000, completion_tokens: 200 } };

  it('settles on the answer’s own usage, under the charge, in the one entry it reserved (#637)', async () => {
    const { fake, ledger } = freshLedger();
    await sendWithLedger(priced(), answering(200, withUsage), ledger);
    assert.deepEqual(
      fake.entries.map(({ status, chargeUsd }) => ({ status, chargeUsd })),
      [{ status: 'SETTLED', chargeUsd: USAGE_USD }],
    );
    assert.equal(fake.countedUsd(), USAGE_USD);
  });

  it('the month’s sum reads the settled amount, not the charge, and never both (#637, #552)', async () => {
    const { fake, ledger } = freshLedger();
    await sendWithLedger(priced(), answering(200, withUsage), ledger);
    // fits only if the first call counts at its usage: at its charge of 0.01 it would not
    const cap = USAGE_USD + 0.01 + 0.001;
    await withEnvironment({ [MONTHLY_CAP_VARIABLE]: String(cap) }, async () => {
      await sendWithLedger(priced(), answering(200, withUsage), ledger);
    });
    assert.equal(fake.entries.filter((entry) => entry.status === 'SETTLED').length, 2);
    assert.equal(fake.countedUsd(), USAGE_USD * 2);
  });

  it('control: settles on the charge when usage is missing, malformed or past twice the charge (#637)', async () => {
    const answers = [
      {},
      { usage: { prompt_tokens: 1000 } },
      { usage: { prompt_tokens: -5, completion_tokens: 200 } },
      { usage: { prompt_tokens: '1000', completion_tokens: 200 } },
      { usage: { prompt_tokens: 10_000_000, completion_tokens: 0 } },
    ];
    for (const body of answers) {
      const { fake, ledger } = freshLedger();
      const infos: string[] = [];
      const info = mock.method(console, 'info', (line: string) => infos.push(line));
      try {
        await sendWithLedger(priced(), answering(200, body), ledger);
      } finally {
        info.mock.restore();
      }
      assert.equal(fake.countedUsd(), 0.01, JSON.stringify(body));
      const logged = infos.map((line) => JSON.parse(line));
      assert.equal(logged.length, 1);
      assert.equal(logged[0].event, 'spend_settled_on_charge');
      assert.ok(['no_usage', 'implausible_usage'].includes(logged[0].basis));
      assert.equal(JSON.stringify(logged).includes('1000'), false, 'the log carries no usage figure');
    }
  });

  it('control: a request with no prices settles on the charge, as before (#637)', async () => {
    const { fake, ledger } = freshLedger();
    await sendWithLedger(gated(), answering(200, withUsage), ledger);
    assert.equal(fake.countedUsd(), 0.01);
  });

  for (const status of [502, 504]) {
    it(`keeps a gateway ${status} RESERVED with its sentAt: it may be billed (#637)`, async () => {
      const { fake, ledger } = freshLedger();
      const info = mock.method(console, 'info', () => undefined);
      try {
        const response = await sendWithLedger(priced(), answering(status, {}), ledger);
        assert.equal(response.status, status);
      } finally {
        info.mock.restore();
      }
      assert.equal(fake.entries.length, 1);
      assert.equal(fake.entries[0].status, 'RESERVED');
      assert.match(fake.entries[0].sentAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(fake.entries[0].releasedAt, undefined);
      assert.equal(fake.countedUsd(), 0.01);
    });
  }

  for (const status of [400, 429, 500, 503]) {
    it(`control: still releases a ${status}, which Mistral answered itself (#637)`, async () => {
      const { fake, ledger } = freshLedger();
      await sendWithLedger(priced(), answering(status, {}), ledger);
      assert.deepEqual(fake.entries.map((entry) => entry.status), ['RELEASED']);
      assert.equal(fake.countedUsd(), 0);
    });
  }

  it('keeps the prices it gated, whatever the caller changes after (#637)', () => {
    const prices = { ...PRICES };
    const gatedRequest = gateRequest(outsideRequest({ prompt: 'hello' }, { prices }), captureLog().logger);
    prices.usdPerMillionIn = 0;
    assert.deepEqual(gatedRequest.prices, PRICES);
    assert.ok(Object.isFrozen(gatedRequest.prices));
  });

  for (const status of [200, 500]) {
    it(`keeps a ${status} answer it cannot settle or release, and the entry still counts`, async () => {
      const { fake, ledger } = freshLedger();
      const answered = spyNetwork(status);
      const writeFails: Network = async (url, init) => {
        fake.failOn('update');
        return answered.network(url, init);
      };
      const warnings: string[] = [];
      const warn = mock.method(console, 'warn', (line: string) => warnings.push(line));
      try {
        const response = await sendWithLedger(gated(), writeFails, ledger);
        assert.equal(response.status, status);
        assert.equal(await response.text(), '');
      } finally {
        warn.mock.restore();
      }
      assert.equal(answered.calls.length, 1);
      assert.deepEqual(fake.entries.map((entry) => entry.status), ['RESERVED']);
      assert.equal(fake.countedUsd(), 0.01);
      assert.deepEqual(warnings.map((line) => JSON.parse(line)), [
        { event: 'spend_ledger_write_failed', destination: 'mistral', entryId: 'entry-1', errorClass: 'Error' },
      ]);
    });
  }

});

// #732: the transport builds its reserve from the call itself, at list price or above, so a caller
// that passes a price under the list, or a low estimate, cannot reserve under what Mistral bills.
describe('the transport reserves at list by itself (#732)', () => {
  const OCR_PATH = '/v1/ocr';
  const LIST = MISTRAL_LIST_PRICES_USD;
  const ocrBody = () => ({
    model: MISTRAL_OCR.model,
    document: {
      type: 'image_url',
      image_url: redactPage({
        width: 40,
        height: 30,
        pixels: new Uint8Array(40 * 30 * 4).fill(255),
        words: [{ id: 'w0', text: 'Statement', line: 'l1', box: [2, 2, 20, 8] }],
      }).dataUrl,
    },
  });
  const ocrRequest = (prices: OutsideRequest['prices'], estimateUsd = 0): GatedRequest => {
    const body = ocrBody();
    return gateRequest(outsideRequest(body, { path: OCR_PATH, body, estimateUsd, prices }), captureLog().logger);
  };
  const OUT_TOKENS = 10_000;
  const chatRequest = (prices: OutsideRequest['prices'], estimateUsd = 0): GatedRequest =>
    gateRequest(outsideRequest({ prompt: 'hello', max_tokens: OUT_TOKENS }, { estimateUsd, prices }), captureLog().logger);
  // the body's characters at two a token in, its max_tokens out, each at these prices a million
  const chatUsd = (gated: GatedRequest, usdPerMillionIn: number, usdPerMillionOut: number): number =>
    (Math.ceil((gated.body ?? '').length / 2) * usdPerMillionIn + OUT_TOKENS * usdPerMillionOut) / 1_000_000;
  const answering = (status: number, body: unknown): Network => async () => ({
    status,
    text: async () => JSON.stringify(body),
  });

  // a gateway 502 keeps the entry RESERVED at its charge, so the amount reserved is left to read
  const reservedFor = async (gated: GatedRequest): Promise<number> => {
    const { fake, ledger } = freshLedger();
    const info = mock.method(console, 'info', () => undefined);
    try {
      await sendWithLedger(gated, answering(502, {}), ledger);
    } finally {
      info.mock.restore();
    }
    assert.deepEqual(fake.entries.map((entry) => entry.status), ['RESERVED']);
    return fake.entries[0].chargeUsd;
  };

  it('reserves an OCR page at list when the caller passes a price under it, none, or one that is not a price', async () => {
    const belowList: Array<OutsideRequest['prices']> = [
      { kind: 'pages', usdPerPage: 0.001 },
      { kind: 'pages', usdPerPage: 0 },
      { kind: 'pages', usdPerPage: Number.NaN },
      { kind: 'tokens', usdPerMillionIn: 9, usdPerMillionOut: 9 },
      undefined,
    ];
    for (const prices of belowList) {
      assert.equal(await reservedFor(ocrRequest(prices)), LIST.ocrPerPage, JSON.stringify(prices));
    }
  });

  it('reserves a chat call at list prices when the caller passes prices under them, each side alone', async () => {
    const low = chatRequest({ kind: 'tokens', usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 });
    assert.equal(await reservedFor(low), chatUsd(low, LIST.chatPerMillionIn, LIST.chatPerMillionOut));
    const lowIn = chatRequest({ kind: 'tokens', usdPerMillionIn: 0.001, usdPerMillionOut: 6 });
    assert.equal(await reservedFor(lowIn), chatUsd(lowIn, LIST.chatPerMillionIn, 6));
    const none = chatRequest(undefined);
    assert.equal(await reservedFor(none), chatUsd(none, LIST.chatPerMillionIn, LIST.chatPerMillionOut));
  });

  it('control: the list charge is above the caller’s estimate and the floor, so a transport that trusts the caller fails here', () => {
    // a transport back on Math.max(estimate, floor) reserves the floor in the tests above
    assert.ok(LIST.ocrPerPage > MISTRAL_FLOORS_USD[OCR_PATH]);
    const low = chatRequest({ kind: 'tokens', usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 });
    assert.ok(chatUsd(low, LIST.chatPerMillionIn, LIST.chatPerMillionOut) > MISTRAL_FLOORS_USD[CHAT_PATH]);
  });

  it('reserves at the team’s configured price when it is above the list, as before', async () => {
    assert.equal(await reservedFor(ocrRequest({ kind: 'pages', usdPerPage: 0.005 })), 0.005);
    const dear = chatRequest({ kind: 'tokens', usdPerMillionIn: 2, usdPerMillionOut: 6 });
    assert.equal(await reservedFor(dear), chatUsd(dear, 2, 6));
    // a caller's larger estimate still raises it
    assert.equal(await reservedFor(ocrRequest({ kind: 'pages', usdPerPage: 0.001 }, 0.01)), 0.01);
  });

  it('meets the monthly cap at the configured price above the list, and at list under it', async () => {
    for (const [usdPerPage, chargeUsd] of [[0.005, 0.005], [0.001, LIST.ocrPerPage]] as const) {
      const { ledger } = freshLedger();
      const { network, calls } = spyNetwork();
      await withEnvironment({ [MONTHLY_CAP_VARIABLE]: String(chargeUsd - 0.0005) }, async () => {
        await assert.rejects(sendWithLedger(ocrRequest({ kind: 'pages', usdPerPage }), network, ledger), WaitingForBudgetError);
      });
      assert.equal(calls.length, 0, String(usdPerPage));
    }
  });

  it('settles as before: on the pages or tokens Mistral counted, at list or above, else at the charge', async () => {
    const settled = async (gated: GatedRequest, answer: unknown): Promise<number> => {
      const { fake, ledger } = freshLedger();
      const info = mock.method(console, 'info', () => undefined);
      try {
        await sendWithLedger(gated, answering(200, answer), ledger);
      } finally {
        info.mock.restore();
      }
      assert.deepEqual(fake.entries.map((entry) => entry.status), ['SETTLED']);
      return fake.entries[0].chargeUsd;
    };
    const cheapPage = { kind: 'pages' as const, usdPerPage: 0.001 };
    assert.equal(await settled(ocrRequest(cheapPage), { usage_info: { pages_processed: 2 } }), 2 * LIST.ocrPerPage);
    assert.equal(await settled(ocrRequest(cheapPage), { usage_info: { pages_processed: 3 } }), LIST.ocrPerPage);
    assert.equal(await settled(ocrRequest(cheapPage), {}), LIST.ocrPerPage);
    const cheapTokens = chatRequest({ kind: 'tokens', usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 });
    const usage = { usage: { prompt_tokens: 1000, completion_tokens: 200 } };
    const atList = (1000 * LIST.chatPerMillionIn + 200 * LIST.chatPerMillionOut) / 1_000_000;
    assert.equal(await settled(cheapTokens, usage), atList);
  });
});

describe('the log line', () => {
  it('holds counts and the request id, never a value', async () => {
    const { logger, lines } = captureLog();
    const { network } = spyNetwork();
    await send(gateRequest(outsideRequest({ a: SPACED_SIN, b: `and 046-454-286` }), logger), network);
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), {
      event: 'sin_gate',
      requestId: 'request-1',
      textRunsMasked: 2,
      combRunsMasked: 0,
      pages: 0,
      refused: false,
    });
  });

  it('drops a request id that holds a SIN', () => {
    const { logger, lines } = captureLog();
    assert.throws(
      () => gateRequest(outsideRequest({}, { requestId: `id ${SPACED_SIN}` }), logger),
      SinGateRefusedError,
    );
    assert.equal(JSON.parse(lines[0]).requestId, '?');
  });
});

describe('page pictures and combs', () => {
  const WIDTH = 200;
  const HEIGHT = 40;
  const clearedPage = (): string =>
    redactPage({
      width: WIDTH,
      height: HEIGHT,
      pixels: new Uint8Array(WIDTH * HEIGHT * 4).fill(255),
      words: [
        { id: 'w1', text: 'SIN', line: 'l1', box: [5, 5, 30, 15] },
        { id: 'w2', text: SAMPLE_SIN, line: 'l1', box: [40, 5, 120, 15] },
      ],
    }).dataUrl;

  it('sends a page the redactor cleared, byte for byte, and counts it', async () => {
    const page = clearedPage();
    const { logger, lines } = captureLog();
    const { network, calls } = spyNetwork();
    const body = { model: MISTRAL_OCR.model, document: { type: 'image_url', image_url: page } };
    await send(gateRequest(outsideRequest(body, { path: '/v1/ocr', body }), logger), network);
    assert.equal(JSON.parse(calls[0].body).document.image_url, page);
    assert.equal(JSON.parse(lines[0]).pages, 1);
  });

  it('sends a cleared page as bare Base64 in a Gemini-shaped body (#527)', async () => {
    const bare = clearedPage().split(',')[1];
    const { network, calls } = spyNetwork();
    const parts = [{ text: 'read this' }, { inlineData: { mimeType: 'image/png', data: bare } }];
    await send(gateRequest(outsideRequest({ contents: [{ parts }] }), captureLog().logger), network);
    assert.equal(JSON.parse(calls[0].body).contents[0].parts[1].inlineData.data, bare);
  });

  it('refuses bare Base64 the redactor did not clear', () => {
    const changed = `${clearedPage().split(',')[1].slice(0, -8)}AAAAAAAA`;
    const body = { contents: [{ parts: [{ inlineData: { mimeType: 'image/png', data: changed } }] }] };
    assert.throws(() => gateRequest(outsideRequest(body), captureLog().logger), SinGateRefusedError);
  });

  it('refuses a picture the redactor did not clear, even one changed by a byte', () => {
    const changed = `${clearedPage().slice(0, -8)}AAAAAAAA`;
    assert.throws(
      () => gateRequest(outsideRequest({ image: changed }), captureLog().logger),
      SinGateRefusedError,
    );
  });

  it('refuses a cleared page hidden inside a longer string', () => {
    assert.throws(
      () => gateRequest(outsideRequest({ text: `see ${clearedPage()}` }), captureLog().logger),
      SinGateRefusedError,
    );
  });

  // CR-1 on #549: combs read with dividers, borders or uneven pieces (main's SPLIT_SEPARATORS)
  const dividedCombs: Array<[string, string]> = [
    ['dash words between box groups', '0 4 6 - 4 5 4 - 2 8 6'],
    ['slash words between box groups', '0 4 6 / 4 5 4 / 2 8 6'],
    ['box borders read as words', '| 0 | 4 | 6 | 4 | 5 | 4 | 2 | 8 | 6 |'],
    ['a dash stuck to a digit', '0 4 6- 4 5 4- 2 8 6'],
    ['a bar between two long pieces', '0464542 | 86'],
    ['a slash between two long pieces', '0464542 / 86'],
    ['uneven pieces', '0 46454 2 8 6'],
  ];

  for (const [name, comb] of dividedCombs) {
    it(`sends a comb with ${name} as the token`, async () => {
      const { logger, lines } = captureLog();
      const { network, calls } = spyNetwork();
      await send(gateRequest(outsideRequest({ text: `SIN ${comb} end` }), logger), network);
      const sent = JSON.parse(calls[0].body).text;
      assert.equal(/[0-9]/.test(sent), false);
      assert.ok(sent.includes(SIN_TOKEN));
      assert.equal(JSON.parse(lines[0]).combRunsMasked, 1);
      assertSentNoSin(calls[0]);
    });
  }

  it('masks a comb in text, also after another short number, and counts it', async () => {
    const comb = [...SAMPLE_SIN].join(' ');
    const { logger, lines } = captureLog();
    const { network, calls } = spyNetwork();
    await send(gateRequest(outsideRequest({ text: `Box 12 ${comb} end` }), logger), network);
    assert.equal(JSON.parse(calls[0].body).text, `Box 12 ${SIN_TOKEN} end`);
    assert.equal(JSON.parse(lines[0]).combRunsMasked, 1);
    assertSentNoSin(calls[0]);
  });
});
