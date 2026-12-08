import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { fakeSpendClient } from './fake-spend-client.ts';
import {
  createApplicationClient,
  createSpendLedger,
  MONTHLY_CAP_VARIABLE,
  monthHasRoom,
  monthTotalUsd,
  SPEND,
  WaitingForBudgetError,
} from './spend.ts';

// 2026-11-30 23:30 in Edmonton is already December in UTC
const START = Date.UTC(2026, 11, 1, 6, 30);
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

// no real wait: a retry's pause is recorded, and a test that wants an order passes its own
const ledgerWith = (
  fake = fakeSpendClient(),
  now: () => number = () => START,
  {
    random = () => 0,
    wait = async () => undefined,
  }: { random?: () => number; wait?: (ms: number) => Promise<void> } = {},
) => ({
  fake,
  ledger: createSpendLedger({ makeClient: () => fake.client, now, random, wait }),
});

// every key a filter names, however deep
const filterKeys = (value: unknown, found = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) for (const item of value) filterKeys(item, found);
  else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      found.add(key);
      filterKeys(child, found);
    }
  }
  return found;
};

const statuses = (fake: ReturnType<typeof fakeSpendClient>) => fake.entries.map((entry) => entry.status);

describe('the spend ledger', () => {
  afterEach(() => {
    delete process.env[MONTHLY_CAP_VARIABLE];
  });

  it('makes no client on import, only on the first reserve, and only once', async () => {
    assert.equal(SPEND.clientMade(), false);
    const fake = fakeSpendClient();
    let made = 0;
    const ledger = createSpendLedger({
      makeClient: () => {
        made += 1;
        return fake.client;
      },
    });
    assert.equal(made, 0);
    await ledger.reserve('mistral', 1);
    await ledger.reserve('mistral', 1);
    assert.equal(made, 1);
    assert.equal(ledger.clientMade(), true);
  });

  it("builds its client with the app's token, never the member's", () => {
    const names = ['TWENTY_APP_APPLICATION_ACCESS_TOKEN', 'TWENTY_APP_ACCESS_TOKEN', 'TWENTY_API_KEY'];
    const before = names.map((name) => process.env[name]);
    process.env.TWENTY_APP_APPLICATION_ACCESS_TOKEN = 'synthetic-app-token';
    process.env.TWENTY_APP_ACCESS_TOKEN = 'synthetic-member-token';
    try {
      const client = createApplicationClient() as unknown as { authorizationToken: string };
      assert.equal(client.authorizationToken, 'synthetic-app-token');
    } finally {
      names.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      });
    }
  });

  it('refuses when the client cannot be made', async () => {
    const ledger = createSpendLedger({
      makeClient: () => {
        throw new Error('no token');
      },
    });
    await assert.rejects(ledger.reserve('mistral', 1), WaitingForBudgetError);
  });

  it('writes a RESERVED entry on the UTC month of the server clock', async () => {
    const { fake, ledger } = ledgerWith();
    await ledger.reserve('mistral', 0.25);
    assert.deepEqual(fake.entries, [
      {
        id: 'entry-1',
        month: '2026-12',
        destination: 'mistral',
        chargeUsd: 0.25,
        status: 'RESERVED',
        reservedAt: '2026-12-01T06:30:00.000Z',
      },
    ]);
  });

  it('settles with the actual cost, releases to RELEASED, and consumes once', async () => {
    const { fake, ledger } = ledgerWith();
    const settled = await ledger.reserve('mistral', 2);
    await settled.settle(1.5);
    await assert.rejects(settled.settle(1));
    await assert.rejects(settled.release());
    const released = await ledger.reserve('mistral', 1);
    await released.release();
    assert.equal(released.consumed, true);
    assert.deepEqual(statuses(fake), ['SETTLED', 'RELEASED']);
    assert.equal(fake.entries[0].chargeUsd, 1.5);
  });

  it('marks a call sent with the server clock, once, before a settle, and leaves its status alone (#552)', async () => {
    const time = { now: START };
    const { fake, ledger } = ledgerWith(fakeSpendClient(), () => time.now);
    const held = await ledger.reserve('mistral', 1);
    time.now += 1500;
    await held.markSent();
    assert.equal(fake.entries[0].sentAt, '2026-12-01T06:30:01.500Z');
    assert.equal(fake.entries[0].status, 'RESERVED');
    assert.equal(fake.entries[0].releasedAt, undefined);
    await assert.rejects(held.markSent(), /marked sent once/);
    await held.settle(1);
    assert.equal(fake.entries[0].releasedAt, undefined);
    const settledFirst = await ledger.reserve('mistral', 1);
    await settledFirst.settle(1);
    await assert.rejects(settledFirst.markSent(), /marked sent once/);
    // a settled call was sent: with no mark first, the settle writes sentAt so it never lapses
    assert.equal(fake.entries[1].sentAt, '2026-12-01T06:30:01.500Z');
  });

  it('writes releasedAt on a release and on a refusal at the cap, never on a settle (#552)', async () => {
    const time = { now: START };
    const { fake, ledger } = ledgerWith(fakeSpendClient(), () => time.now);
    const toRelease = await ledger.reserve('mistral', 1);
    time.now += 2000;
    await toRelease.release();
    await assert.rejects(ledger.reserve('mistral', 25), /monthly cap/);
    await (await ledger.reserve('mistral', 1)).settle(1);
    assert.deepEqual(
      fake.entries.map(({ status, sentAt, releasedAt }) => ({ status, sentAt, releasedAt })),
      [
        { status: 'RELEASED', sentAt: undefined, releasedAt: '2026-12-01T06:30:02.000Z' },
        { status: 'RELEASED', sentAt: undefined, releasedAt: '2026-12-01T06:30:02.000Z' },
        { status: 'SETTLED', sentAt: '2026-12-01T06:30:02.000Z', releasedAt: undefined },
      ],
    );
  });

  it('refuses when the sent mark cannot be written, and the entry stays unsent (#552)', async () => {
    const { fake, ledger } = ledgerWith();
    const held = await ledger.reserve('mistral', 1);
    fake.failOn('sent');
    await assert.rejects(held.markSent(), WaitingForBudgetError);
    assert.equal(fake.entries[0].sentAt, undefined);
    assert.equal(held.consumed, false);
  });

  it('U5: counts a sent entry at any age, and an unsent one only for 10 minutes (#552, ruling a)', async () => {
    const time = { now: START };
    const { fake, ledger } = ledgerWith(fakeSpendClient(), () => time.now);
    // killed after it sent: never settled or released, and it may be billed
    await (await ledger.reserve('mistral', 15)).markSent();
    time.now += 20 * DAY;
    await assert.rejects(ledger.reserve('mistral', 6), /monthly cap of \$20/);
    assert.deepEqual(statuses(fake), ['RESERVED', 'RELEASED']);

    // killed before it sent: it counts for 10 minutes, then lapses
    const unsent = ledgerWith(fakeSpendClient(), () => time.now);
    time.now = START;
    await unsent.ledger.reserve('mistral', 15);
    time.now = START + 10 * MINUTE - 1;
    await assert.rejects(unsent.ledger.reserve('mistral', 6), /monthly cap of \$20/);
    time.now = START + 10 * MINUTE;
    await unsent.ledger.reserve('mistral', 6);
    assert.deepEqual(statuses(unsent.fake), ['RESERVED', 'RELEASED', 'RELEASED', 'RESERVED']);
  });

  it('U6: never sends on its own reservation once it is over 5 minutes old (#552)', async () => {
    const time = { now: START };
    const { fake, ledger } = ledgerWith(fakeSpendClient(), () => time.now);
    const onTime = await ledger.reserve('mistral', 1);
    time.now = START + 5 * MINUTE;
    await onTime.markSent();
    const late = await ledger.reserve('mistral', 1);
    time.now += 5 * MINUTE + 1;
    await assert.rejects(late.markSent(), /too old to send/);
    assert.equal(fake.entries[1].sentAt, undefined);
    assert.equal(late.consumed, false);
  });

  it('U4: a new ledger over the same records refuses once the month is spent (a restart)', async () => {
    const fake = fakeSpendClient();
    const before = ledgerWith(fake).ledger;
    const spent = await before.reserve('mistral', 15);
    await spent.markSent();
    await spent.settle(15);
    const afterRestart = ledgerWith(fake).ledger;
    await assert.rejects(afterRestart.reserve('mistral', 6), /monthly cap of \$20/);
    await afterRestart.reserve('mistral', 5);
  });

  it('U8: sums on month and dates only, never on status, createdAt or createdBy (#553, #678)', async () => {
    const { fake, ledger } = ledgerWith();
    await (await ledger.reserve('mistral', 15)).markSent();
    await assert.rejects(ledger.reserve('mistral', 6), WaitingForBudgetError);
    assert.equal(fake.filters.length, 3);
    for (const filter of fake.filters) {
      const keys = filterKeys(filter);
      for (const forbidden of ['status', 'createdAt', 'createdBy']) assert.equal(keys.has(forbidden), false, forbidden);
      assert.ok(keys.has('month') && keys.has('releasedAt') && keys.has('sentAt'));
    }
  });

  it('does not count RELEASED entries', async () => {
    const { ledger } = ledgerWith();
    await (await ledger.reserve('mistral', 15)).release();
    await (await ledger.reserve('mistral', 15)).settle(5);
    await ledger.reserve('mistral', 15);
  });

  it("does not count another month's entries", async () => {
    const time = { now: START - DAY };
    const { ledger } = ledgerWith(fakeSpendClient(), () => time.now);
    await (await ledger.reserve('mistral', 20)).settle(20);
    time.now = START;
    await ledger.reserve('mistral', 20);
  });

  it('lets a call reach the cap exactly, and refuses one past it with its entry RELEASED', async () => {
    const { fake, ledger } = ledgerWith();
    await (await ledger.reserve('mistral', 19)).settle(19);
    await assert.rejects(ledger.reserve('mistral', 1.01), WaitingForBudgetError);
    await ledger.reserve('mistral', 1);
    assert.deepEqual(statuses(fake), ['SETTLED', 'RELEASED', 'RESERVED']);
  });

  it('U1: of two runs at the edge, the one that summed first is sent and the other waits', async () => {
    const fake = fakeSpendClient();
    const first = ledgerWith(fake).ledger;
    const second = ledgerWith(fake).ledger;
    const held = await first.reserve('mistral', 12);
    await held.markSent();
    await assert.rejects(second.reserve('mistral', 12), /monthly cap of \$20/);
    assert.deepEqual(statuses(fake), ['RESERVED', 'RELEASED']);
  });

  it('U2: two runs that see each other both let go, and one random wait later one is sent', async () => {
    const fake = fakeSpendClient();
    fake.holdAggregatesUntil(2);
    const waits: number[] = [];
    // a real timer, scaled down, so the shorter wait retries first
    const pause = async (ms: number) => {
      waits.push(ms);
      await new Promise((resolve) => setTimeout(resolve, ms / 50));
    };
    const early = ledgerWith(fake, () => START, { random: () => 0, wait: pause }).ledger;
    const late = ledgerWith(fake, () => START, { random: () => 0.999, wait: pause }).ledger;
    const results = await Promise.allSettled([early.reserve('mistral', 12), late.reserve('mistral', 12)]);
    assert.deepEqual(
      results.map((result) => result.status),
      ['fulfilled', 'rejected'],
    );
    assert.ok(results[1].status === 'rejected' && results[1].reason instanceof WaitingForBudgetError);
    // one retry each, after waits between 150 and 600 ms that differ
    assert.equal(fake.calls.create, 4);
    assert.equal(waits[0], 150);
    assert.ok(waits[1] > 599 && waits[1] < 600, String(waits[1]));
  });

  it('U3: over the cap on sent spend alone refuses at once, with no retry and one entry', async () => {
    const waits: number[] = [];
    const { fake, ledger } = ledgerWith(fakeSpendClient(), () => START, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    const spent = await ledger.reserve('mistral', 19);
    await spent.markSent();
    await spent.settle(19);
    await assert.rejects(ledger.reserve('mistral', 2), /monthly cap of \$20/);
    assert.deepEqual(waits, []);
    assert.deepEqual(statuses(fake), ['SETTLED', 'RELEASED']);
  });

  it('refuses when the entry cannot be written', async () => {
    const { fake, ledger } = ledgerWith();
    fake.failOn('create');
    await assert.rejects(ledger.reserve('mistral', 1), /could not be written/);
    assert.equal(fake.entries.length, 0);
  });

  it("refuses when the month's total cannot be read, and releases the entry", async () => {
    const { fake, ledger } = ledgerWith();
    fake.failOn('aggregate');
    await assert.rejects(ledger.reserve('mistral', 1), /could not be read/);
    assert.deepEqual(statuses(fake), ['RELEASED']);
  });

  it('refuses an aggregate answer with no connection, a null sum or a missing count', async () => {
    for (const answer of [
      () => undefined,
      () => ({ totalCount: 2, sumChargeUsd: null }),
      () => ({ sumChargeUsd: 1 }),
      () => ({ totalCount: 1, sumChargeUsd: 'one' }),
      // this reservation itself is missing from the month
      () => ({ totalCount: 0, sumChargeUsd: null }),
    ]) {
      const { fake, ledger } = ledgerWith();
      fake.answerAggregateWith(answer);
      await assert.rejects(ledger.reserve('mistral', 1), WaitingForBudgetError);
    }
  });

  it("refuses when the month's total is below this call's own charge, and releases the entry", async () => {
    for (const answer of [
      () => ({ totalCount: 5, sumChargeUsd: 0 }),
      () => ({ totalCount: 1, sumChargeUsd: 0.5 }),
    ]) {
      const { fake, ledger } = ledgerWith();
      fake.answerAggregateWith(answer);
      await assert.rejects(ledger.reserve('mistral', 1), /missing from the month/);
      assert.deepEqual(statuses(fake), ['RELEASED']);
    }
    // a total that holds exactly this charge still passes
    const { fake, ledger } = ledgerWith();
    fake.answerAggregateWith(() => ({ totalCount: 1, sumChargeUsd: 1 }));
    await ledger.reserve('mistral', 1);
    assert.deepEqual(statuses(fake), ['RESERVED']);
  });

  it('refuses when a settle or a release cannot be written', async () => {
    const { fake, ledger } = ledgerWith();
    const toSettle = await ledger.reserve('mistral', 1);
    const toRelease = await ledger.reserve('mistral', 1);
    fake.failOn('update');
    await assert.rejects(toSettle.settle(1), WaitingForBudgetError);
    await assert.rejects(toRelease.release(), WaitingForBudgetError);
    // both stay RESERVED: they count high, never low
    assert.deepEqual(statuses(fake), ['RESERVED', 'RESERVED']);
  });

  it('reads the cap from the environment on every reserve', async () => {
    const { ledger } = ledgerWith();
    process.env[MONTHLY_CAP_VARIABLE] = '1';
    await assert.rejects(ledger.reserve('mistral', 2), WaitingForBudgetError);
    process.env[MONTHLY_CAP_VARIABLE] = '5';
    await ledger.reserve('mistral', 2);
  });

  it('spends nothing when the cap or the estimate is not an amount', async () => {
    const { fake, ledger } = ledgerWith();
    process.env[MONTHLY_CAP_VARIABLE] = 'twenty';
    await assert.rejects(ledger.reserve('mistral', 0), WaitingForBudgetError);
    delete process.env[MONTHLY_CAP_VARIABLE];
    await assert.rejects(ledger.reserve('mistral', -1), WaitingForBudgetError);
    await assert.rejects(ledger.reserve('mistral', Number.NaN), WaitingForBudgetError);
    assert.equal(fake.writes(), 0);
    const held = await ledger.reserve('mistral', 1);
    await assert.rejects(held.settle(Number.POSITIVE_INFINITY));
    assert.equal(held.consumed, false);
  });
});

describe("the month's total", () => {
  it('reads a null sum as 0 only when there are no entries', () => {
    assert.equal(monthTotalUsd(null, 0), 0);
    assert.equal(monthTotalUsd(3.5, 2), 3.5);
    for (const [sum, count] of [
      [null, 1],
      [undefined, 3],
      [2, 0],
      [-1, 1],
      [Number.NaN, 1],
      [1, 1.5],
      [1, -1],
      [1, '1'],
    ]) {
      assert.throws(() => monthTotalUsd(sum, count), WaitingForBudgetError, `${sum}/${count}`);
    }
  });
});

// #635: whether waiting documents may resume. The month and the cap are the reserve's own.
describe('room under the cap this month', () => {
  afterEach(() => {
    delete process.env[MONTHLY_CAP_VARIABLE];
  });

  const fullMonth = async (fake = fakeSpendClient()) => {
    process.env[MONTHLY_CAP_VARIABLE] = '0.008';
    const { ledger } = ledgerWith(fake, () => START - DAY);
    for (let page = 1; page <= 2; page += 1) await (await ledger.reserve('mistral', 0.004)).settle(0.004);
    await assert.rejects(ledger.reserve('mistral', 0.004), WaitingForBudgetError);
    return fake;
  };
  const roomAt = (fake: ReturnType<typeof fakeSpendClient>, time: number, needUsd = 0.004) =>
    monthHasRoom(needUsd, { makeClient: () => fake.client, now: () => time });

  it('has none once the month is spent, and has room again when the next month starts', async () => {
    const fake = await fullMonth();

    assert.equal(await roomAt(fake, START - DAY), false);
    // the reserve's month: UTC on the server's clock, the same boundary the cap keeps
    assert.equal(await roomAt(fake, START - 7 * 60 * MINUTE), false);
    assert.equal(await roomAt(fake, START), true);
  });

  it('has room again when the cap is raised, read on every check', async () => {
    const fake = await fullMonth();

    process.env[MONTHLY_CAP_VARIABLE] = '0.02';

    assert.equal(await roomAt(fake, START - DAY), true);
  });

  // CR-1 N1 on #743: room left under one call is no room, or every tick would claim and put back
  it('has room only for a call that fits in what is left, as a reserve fits it', async () => {
    const fake = await fullMonth();
    process.env[MONTHLY_CAP_VARIABLE] = '0.01';

    assert.equal(await roomAt(fake, START - DAY, 0.004), false);
    assert.equal(await roomAt(fake, START - DAY, 0.001), true);
    assert.equal(await roomAt(fake, START - DAY, 0.002), true);
  });

  it('counts what a reserve counts: a released entry frees its share', async () => {
    const fake = await fullMonth();
    process.env[MONTHLY_CAP_VARIABLE] = '0.004';
    const { ledger } = ledgerWith(fake, () => START);
    await (await ledger.reserve('mistral', 0.004)).release();

    assert.equal(await roomAt(fake, START), true);
  });

  it('has no room on a cap that is not an amount, or a ledger it cannot read', async () => {
    const fake = await fullMonth();
    process.env[MONTHLY_CAP_VARIABLE] = 'twenty';
    assert.equal(await roomAt(fake, START), false);

    process.env[MONTHLY_CAP_VARIABLE] = '1';
    fake.failOn('aggregate');
    assert.equal(await roomAt(fake, START), false);
    const unreachable = () => {
      throw new Error('out of reach');
    };
    assert.equal(await monthHasRoom(0.004, { makeClient: unreachable, now: () => START }), false);
  });
});
