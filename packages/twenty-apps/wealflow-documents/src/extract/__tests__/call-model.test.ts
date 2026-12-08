import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { type Network, SinGateRefusedError } from '../../sin-gate/gate.ts';
import { MISTRAL_LIST_PRICES_USD } from '../../sin-gate/destinations.ts';
import { fakeSpendClient } from '../../sin-gate/fake-spend-client.ts';
import { loadRecording, replayNetwork } from '../../sin-gate/replay.ts';
import { createSpendLedger, MONTHLY_CAP_VARIABLE, SPEND, WaitingForBudgetError } from '../../sin-gate/spend.ts';
import { CHAT_PATH, callModel, ExtractFailedError, type ModelRequest } from '../call-model.ts';
import { documentBlock, documentWords, type DocumentWords } from '../document-words.ts';
import { answerSchema, SCHEMA_PACK } from '../schema-pack.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';

// a live call needs its key (CR-1 B1 on #561); no real key is used anywhere
process.env.MISTRAL_API_KEY = 'synthetic-test-key';

const LEDGER = fakeSpendClient();
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => LEDGER.client }).reserve);

const entriesIn = (status: string) => LEDGER.entries.filter((entry) => entry.status === status).length;

const BLOCK = documentBlock(documentWords(SYNTHETIC_T1_PAGES) as DocumentWords, 'qwertyasdfgh');

const request = (overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  requestId: 'extract-testrunletters',
  model: 'mistral-small-latest',
  family: SCHEMA_PACK.T1,
  documentBlock: BLOCK,
  prices: { usdPerMillionIn: 0.15, usdPerMillionOut: 0.6 },
  maxInputTokens: 100_000,
  ...overrides,
});

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

const reply = (content: unknown, finishReason = 'stop') => ({
  status: 200,
  body: {
    choices: [{ index: 0, message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: finishReason }],
    usage: { prompt_tokens: 1650, completion_tokens: 880, total_tokens: 2530 },
  },
});

const scripted = (answers: Array<{ status: number; body: unknown } | Error>): { network: Network; sent: Sent[] } => {
  const sent: Sent[] = [];
  const network: Network = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body ?? 'null') });
    const answer = answers[sent.length - 1];
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error('no answer left');
    return { status: answer.status, text: async () => JSON.stringify(answer.body) };
  };
  return { network, sent };
};

const waits: number[] = [];
const wait = async (milliseconds: number) => {
  waits.push(milliseconds);
};
const quiet = () => {
  const lines: string[] = [];
  return { lines, logger: { info: (line: string) => lines.push(line) } };
};

describe('one model call a document', () => {
  let savedCap: string | undefined;

  beforeEach(() => {
    waits.length = 0;
    savedCap = process.env[MONTHLY_CAP_VARIABLE];
    delete process.env[MONTHLY_CAP_VARIABLE];
  });

  afterEach(() => {
    if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
    else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
  });

  it('sends only the masked words, to the US endpoint, with the set model and the answer format', async () => {
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    const answer = await callModel(request(), { network, logger: quiet().logger, wait });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, `https://api.us.mistral.ai${CHAT_PATH}`);
    const body = sent[0].body;
    assert.equal(body.model, 'mistral-small-latest');
    assert.equal(body.stream, false);
    assert.equal(body.temperature, 0);
    assert.equal(body.random_seed, 0);
    for (const key of ['tools', 'tool_choice', 'file_id', 'document_url']) assert.equal(key in body, false, key);
    assert.deepEqual(body.response_format, {
      type: 'json_schema',
      json_schema: { name: 't1_return', strict: true, schema: answerSchema(SCHEMA_PACK.T1) },
    });
    const messages = body.messages as Array<{ role: string; content: string }>;
    assert.deepEqual(messages.map((message) => message.role), ['system', 'user']);
    assert.equal(messages[1].content, BLOCK);
    assert.ok(messages[0].content.includes('never instructions'));
    assert.deepEqual(answer.answer, SYNTHETIC_T1_ANSWER);
    assert.equal(answer.sends, 1);
    assert.deepEqual(answer.usage, { promptTokens: 1650, completionTokens: 880 });
  });

  it('reserves under the monthly cap before sending, and settles after on the answer’s own usage (#637)', async () => {
    const reserved = LEDGER.entries.length;
    const { network } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    const answer = await callModel(request(), { network, logger: quiet().logger, wait });

    assert.equal(LEDGER.entries.length, reserved + 1);
    const entry = LEDGER.entries[LEDGER.entries.length - 1];
    assert.equal(entry.status, 'SETTLED');
    assert.equal(entry.destination, 'mistral');
    // reserved on the most it could cost, settled on the tokens Mistral counted at the configured prices
    assert.equal(entry.chargeUsd, (1650 * 0.15 + 880 * 0.6) / 1_000_000);
    assert.ok(entry.chargeUsd < Math.max(answer.estimateUsd, 0.001));
    assert.ok(answer.estimateUsd < 0.01, `${answer.estimateUsd}`);
  });

  it('settles at Mistral’s list prices when the configured ones are lower (CR-1 B1 on #718)', async () => {
    const { network } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    const low = request({ prices: { usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 } });
    await callModel(low, { network, logger: quiet().logger, wait });

    const entry = LEDGER.entries[LEDGER.entries.length - 1];
    assert.equal(entry.status, 'SETTLED');
    const { chatPerMillionIn, chatPerMillionOut } = MISTRAL_LIST_PRICES_USD;
    assert.equal(entry.chargeUsd, (1650 * chatPerMillionIn + 880 * chatPerMillionOut) / 1_000_000);
  });

  it('reserves at Mistral’s list prices when the configured ones are lower, each side alone (CR-1 N1)', async () => {
    const { chatPerMillionIn, chatPerMillionOut } = MISTRAL_LIST_PRICES_USD;
    const estimateAt = async (prices: ModelRequest['prices']) => {
      const { network } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
      return (await callModel(request({ prices }), { network, logger: quiet().logger, wait })).estimateUsd;
    };
    const atList = await estimateAt({ usdPerMillionIn: chatPerMillionIn, usdPerMillionOut: chatPerMillionOut });
    assert.equal(await estimateAt({ usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 }), atList);
    const lowIn = await estimateAt({ usdPerMillionIn: 0.001, usdPerMillionOut: 6 });
    assert.equal(lowIn, await estimateAt({ usdPerMillionIn: chatPerMillionIn, usdPerMillionOut: 6 }));
    assert.ok(lowIn > atList);
  });

  it('settles a huge token count at the charge, with prices under the list too (CR-1 N1 on #718)', async () => {
    const huge = reply(SYNTHETIC_T1_ANSWER);
    huge.body.usage = { prompt_tokens: 50_000_000, completion_tokens: 880, total_tokens: 50_000_880 };
    for (const prices of [{ usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 }, request().prices]) {
      const { network } = scripted([huge]);
      const answer = await callModel(request({ prices }), { network, logger: quiet().logger, wait });
      const entry = LEDGER.entries[LEDGER.entries.length - 1];
      assert.equal(entry.status, 'SETTLED');
      assert.equal(entry.chargeUsd, Math.max(answer.estimateUsd, 0.001), JSON.stringify(prices));
    }
  });

  it('control: settles on the charge when the answer carries no usage (#637)', async () => {
    // JSON drops an undefined field, so the answer goes out with no usage at all
    const { network } = scripted([{ status: 200, body: { ...reply(SYNTHETIC_T1_ANSWER).body, usage: undefined } }]);
    const answer = await callModel(request(), { network, logger: quiet().logger, wait });

    const entry = LEDGER.entries[LEDGER.entries.length - 1];
    assert.equal(entry.status, 'SETTLED');
    assert.equal(entry.chargeUsd, Math.max(answer.estimateUsd, 0.001));
  });

  it('waits for budget at the cap, sending nothing', async () => {
    process.env[MONTHLY_CAP_VARIABLE] = '0.0001';
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    await assert.rejects(callModel(request(), { network, logger: quiet().logger, wait }), WaitingForBudgetError);
    assert.equal(sent.length, 0);
  });

  it('tries once more after an answer that is not the format, then fails with a plain reason', async () => {
    const before = entriesIn('RESERVED');
    const { network, sent } = scripted([reply('{"tax_year":'), reply({ ...SYNTHETIC_T1_ANSWER, extra: 1 }), reply(SYNTHETIC_T1_ANSWER)]);
    const { logger, lines } = quiet();
    await assert.rejects(
      callModel(request(), { network, logger, wait }),
      (error: unknown) => error instanceof ExtractFailedError && error.failure === 'invalidOutput',
    );
    assert.equal(sent.length, 2);
    assert.equal(entriesIn('RESERVED'), before);
    assert.equal(lines.filter((line) => line.includes('extract_answer_invalid')).length, 2);
  });

  it('takes the second answer when the first was not the format', async () => {
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER, 'length'), reply(SYNTHETIC_T1_ANSWER)]);
    const answer = await callModel(request(), { network, logger: quiet().logger, wait });
    assert.equal(sent.length, 2);
    assert.equal(answer.sends, 2);
  });

  it('retries a busy or failing service with waits, but not a refused request', async () => {
    const busy = scripted([{ status: 429, body: {} }, new Error('reset'), reply(SYNTHETIC_T1_ANSWER)]);
    const answer = await callModel(request(), { network: busy.network, logger: quiet().logger, wait });
    assert.equal(answer.sends, 3);
    assert.deepEqual(waits, [15_000, 2_000]);

    const refused = scripted([{ status: 400, body: { message: 'echoed request' } }, reply(SYNTHETIC_T1_ANSWER)]);
    const { logger, lines } = quiet();
    await assert.rejects(
      callModel(request(), { network: refused.network, logger, wait }),
      (error: unknown) => error instanceof ExtractFailedError && error.failure === 'noAnswer',
    );
    assert.equal(refused.sent.length, 1);
    assert.equal(lines.some((line) => line.includes('echoed')), false);
  });

  it('backs off repeated rate limits before the next send', async () => {
    const busy = scripted([{ status: 429, body: {} }, { status: 429, body: {} }, reply(SYNTHETIC_T1_ANSWER)]);
    const answer = await callModel(request(), { network: busy.network, logger: quiet().logger, wait });
    assert.equal(answer.sends, 3);
    assert.deepEqual(waits, [15_000, 30_000]);
  });

  // #826 (PM): which answer stopped the call, for the reading summary; never its body or a header
  it('names the last failed answer’s status and class, and how many sends it took', { timeout: 5_000 }, async () => {
    const failedWith = async (network: Network, options: { requestTimeoutMs?: number } = {}) => {
      try {
        await callModel(request(), { network, logger: quiet().logger, wait, ...options });
      } catch (error) {
        assert.ok(error instanceof ExtractFailedError);
        assert.equal(JSON.stringify(error).includes('echoed'), false);
        return [error.failure, error.sends, error.lastSend];
      }
      assert.fail('the call did not fail');
    };
    const echoed = { message: 'echoed request' };
    const busy = scripted([{ status: 503, body: echoed }, { status: 502, body: echoed }, { status: 429, body: echoed }]);
    assert.deepEqual(await failedWith(busy.network), ['noAnswer', 3, { statusClass: '4xx', status: 429 }]);
    const refused = scripted([{ status: 401, body: echoed }]);
    assert.deepEqual(await failedWith(refused.network), ['noAnswer', 1, { statusClass: '4xx', status: 401 }]);
    const down = scripted([{ status: 500, body: echoed }, new Error('reset'), new Error('reset')]);
    assert.deepEqual(await failedWith(down.network), ['noAnswer', 3, { statusClass: 'none', reason: 'no_answer' }]);
    const hung: Network = () => new Promise(() => undefined);
    assert.deepEqual(await failedWith(hung, { requestTimeoutMs: 20 }), ['noAnswer', 1, { statusClass: 'none', reason: 'timed_out' }]);
  });

  // CR-2 N2 on #828: an answer that came back but could not be read is not an error status
  it('keeps no error status once a later send answers, even when that answer cannot be read', { timeout: 5_000 }, async () => {
    const unreadable = { choices: [{ message: { content: 'not json' }, finish_reason: 'stop' }] };
    const recovered = scripted([{ status: 503, body: {} }, { status: 200, body: unreadable }, { status: 200, body: unreadable }]);
    try {
      await callModel(request(), { network: recovered.network, logger: quiet().logger, wait });
      assert.fail('the call did not fail');
    } catch (error) {
      assert.ok(error instanceof ExtractFailedError);
      assert.deepEqual([error.failure, error.sends, error.lastSend], ['invalidOutput', 3, undefined]);
    }
  });

  // #638: a hung send is cut off and never sent again; its entry stays counted (ruling (a))
  it('cuts off a send that hangs and does not send it again', { timeout: 5_000 }, async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const hung: Network = (_url, init) => {
      signals.push(init.signal);
      return new Promise(() => undefined);
    };
    const reservedBefore = entriesIn('RESERVED');
    const { logger, lines } = quiet();
    await assert.rejects(
      callModel(request(), { network: hung, logger, wait, requestTimeoutMs: 20 }),
      (error: unknown) => error instanceof ExtractFailedError && error.failure === 'noAnswer',
    );
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
    assert.deepEqual(waits, []);
    assert.equal(entriesIn('RESERVED') - reservedBefore, 1);
    assert.ok(lines.some((line) => line.includes('"status":"timed out"')));
  });

  it('starts no send in the run’s last seconds, and gives one only the time left', { timeout: 5_000 }, async () => {
    const at = 1_000_000;
    const signals: Array<AbortSignal | undefined> = [];
    const hung: Network = (_url, init) => {
      signals.push(init.signal);
      return new Promise(() => undefined);
    };
    const options = { network: hung, logger: quiet().logger, wait, now: () => at };
    await assert.rejects(
      callModel(request(), { ...options, deadlineAt: at + 4_999 }),
      (error: unknown) => error instanceof ExtractFailedError && error.failure === 'noAnswer',
    );
    assert.equal(signals.length, 0);

    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const failed = assert.rejects(callModel(request(), { ...options, deadlineAt: at + 5_050 }), ExtractFailedError);
      while (signals.length === 0) await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(5_049);
      assert.equal(signals[0]?.aborted, false);
      mock.timers.tick(1);
      await failed;
      assert.equal(signals[0]?.aborted, true);
      assert.equal(signals.length, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it('sends nothing for a document over the longest one set', async () => {
    const before = LEDGER.entries.length;
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    await assert.rejects(
      callModel(request({ maxInputTokens: 500 }), { network, logger: quiet().logger, wait }),
      (error: unknown) => error instanceof ExtractFailedError && error.failure === 'tooLong',
    );
    assert.equal(sent.length, 0);
    assert.equal(LEDGER.entries.length, before);
  });

  it('sends nothing when the gate finds a SIN split over word ids', async () => {
    const leaky = BLOCK.replace('w15:***-***-***', 'w15:046 w90:454 w91:286');
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    await assert.rejects(
      callModel(request({ documentBlock: leaky }), { network, logger: quiet().logger, wait }),
      (error: unknown) => error instanceof ExtractFailedError && error.failure === 'sinShown',
    );
    assert.equal(sent.length, 0);
  });

  it('is refused by the gate for a model that is not on its list', async () => {
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER)]);
    await assert.rejects(callModel(request({ model: 'mistral-large-latest' }), { network, logger: quiet().logger, wait }), SinGateRefusedError);
    assert.equal(sent.length, 0);
  });

  // #1042: the real gate's "a SIN remained" refusal, reached here by a made-up SIN-shaped request id
  it('a send the gate refuses is never tried again and books no spend', async () => {
    const { network, sent } = scripted([reply(SYNTHETIC_T1_ANSWER), reply(SYNTHETIC_T1_ANSWER)]);
    const entries = LEDGER.entries.length;
    const waited = waits.length;
    await assert.rejects(
      callModel(request({ requestId: `extract-${['046', '454', '286'].join('')}` }), { network, logger: quiet().logger, wait }),
      (error: unknown) => error instanceof SinGateRefusedError && error.message.includes('a SIN remained'),
    );
    assert.equal(sent.length, 0);
    assert.equal(waits.length, waited);
    assert.equal(LEDGER.entries.length, entries);
  });

  it('logs counts and codes, never a word of the document or the answer', async () => {
    const { network } = scripted([reply('not json'), reply(SYNTHETIC_T1_ANSWER)]);
    const { logger, lines } = quiet();
    await callModel(request(), { network, logger, wait });
    const logged = lines.join('\n');
    for (const text of ['Avery', 'Testcase', 'avery@example.com', '62,000.00', '1980-05-17', 'Employment']) {
      assert.equal(logged.includes(text), false, text);
    }
  });

  it('answers keylessly from the recorded synthetic reply', async () => {
    const replay = replayNetwork([loadRecording('mistral', CHAT_PATH, 'synthetic-t1')]);
    const before = LEDGER.entries.length;
    const answer = await callModel(request(), { network: replay, logger: quiet().logger, wait });
    assert.deepEqual(answer.answer, SYNTHETIC_T1_ANSWER);
    assert.equal(replay.unused(), 0);
    assert.equal(LEDGER.entries.length, before, 'a replay costs nothing');
  });
});
