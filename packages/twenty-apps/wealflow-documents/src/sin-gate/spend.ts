import { CoreApiClient } from 'twenty-client-sdk/core';

import {
  AI_SPEND_ENTRY_STATUS,
  DEFAULT_MONTHLY_CAP_USD,
  MONTHLY_CAP_VARIABLE,
  RETRY_WAIT_MAX_MS,
  RETRY_WAIT_MIN_MS,
  SEND_BY_MS,
  UNSENT_LAPSE_MS,
} from './spend-config.ts';

// One monthly cap on outside AI and OCR spend, kept in aiSpendEntry records: Twenty runs each
// logic function in a fresh process (#561, CR-1 B3). An entry counts until it is released; a sent
// one never lapses, an unsent one after UNSENT_LAPSE_MS (#552). The README says more.

export { MONTHLY_CAP_VARIABLE };

export class WaitingForBudgetError extends Error {
  readonly code = 'WAITING_FOR_BUDGET';

  constructor(reason: string, options?: { cause: unknown }) {
    super(`waiting for budget: ${reason}`);
    // the app's lib is es2020, which has no Error options: set the cause the way ES2022 does
    if (options !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
  }
}

export type Reservation = {
  readonly destination: string;
  readonly estimateUsd: number;
  readonly entryId: string;
  readonly consumed: boolean;
  // writes sentAt just before the call goes out: once, and only before a settle or a release
  markSent: () => Promise<void>;
  settle: (actualUsd: number) => Promise<void>;
  release: () => Promise<void>;
};

export type SpendLedger = {
  reserve: (destination: string, estimateUsd: number) => Promise<Reservation>;
  // true once the first reserve built the ledger's client
  clientMade: () => boolean;
};

// The slice of CoreApiClient the ledger uses, so tests can hand it a fake.
export type LedgerClient = {
  query: (request: Record<string, unknown>) => Promise<unknown>;
  mutation: (request: Record<string, unknown>) => Promise<unknown>;
};

// the app's token: members cannot write entries, and a member's run carries the member's token
export const createApplicationClient = (): CoreApiClient => new CoreApiClient({ runAs: 'application' });

const applicationLedgerClient = (): LedgerClient => {
  const client = createApplicationClient();
  return {
    query: (request) => client.query(request as never),
    mutation: (request) => client.mutation(request as never),
  };
};

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

export const monthOf = (time: number): string => new Date(time).toISOString().slice(0, 7);

// read on every reserve, so the team’s change needs no restart; a bad value spends nothing
const readCapUsd = (): number => {
  const text = process.env[MONTHLY_CAP_VARIABLE];
  if (text === undefined || text.trim() === '') return DEFAULT_MONTHLY_CAP_USD;
  const cap = Number(text);
  if (!isAmount(cap)) throw new WaitingForBudgetError(`${MONTHLY_CAP_VARIABLE} is not an amount`);
  return cap;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

// an empty month sums to null: 0 only when the count is 0 too; any other mismatch refuses
export const monthTotalUsd = (sum: unknown, count: unknown): number => {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    throw new WaitingForBudgetError("the month's entry count is unreadable");
  }
  if (sum === null || sum === undefined) {
    if (count === 0) return 0;
    throw new WaitingForBudgetError("the month's entries have no total");
  }
  if (!isAmount(sum)) throw new WaitingForBudgetError("the month's total is not an amount");
  if (count === 0 && sum !== 0) throw new WaitingForBudgetError("the month's total has no entries");
  return sum;
};

const createEntry = async (
  client: LedgerClient,
  data: { month: string; destination: string; chargeUsd: number; reservedAt: string },
): Promise<string> => {
  const answer = await client.mutation({
    createAiSpendEntry: {
      __args: { data: { ...data, status: AI_SPEND_ENTRY_STATUS.RESERVED } },
      id: true,
    },
  });
  const id = asRecord(asRecord(answer).createAiSpendEntry).id;
  if (typeof id !== 'string' || id === '') throw new Error('no entry id');
  return id;
};

type Filter = Record<string, unknown>;

// Dates only, never the status SELECT (an apply resets its options, #678) and never createdBy or
// createdAt (#553). The entry's own reservedAt is now, so it always counts itself.
const countedFilter = (month: string, time: number): Filter => ({
  and: [
    { month: { eq: month } },
    { releasedAt: { is: 'NULL' } },
    { or: [{ sentAt: { is: 'NOT_NULL' } }, { reservedAt: { gt: new Date(time - UNSENT_LAPSE_MS).toISOString() } }] },
  ],
});

// what is spent or on its way out: other runs' unsent reservations left out
const sentFilter = (month: string): Filter => ({
  and: [{ month: { eq: month } }, { releasedAt: { is: 'NULL' } }, { sentAt: { is: 'NOT_NULL' } }],
});

// one aggregate over the whole filtered set, not a page of rows
const readMonth = async (client: LedgerClient, filter: Filter): Promise<{ sum: unknown; count: unknown }> => {
  const answer = await client.query({
    aiSpendEntries: {
      __args: { filter },
      totalCount: true,
      sumChargeUsd: true,
    },
  });
  const connection = asRecord(answer).aiSpendEntries;
  if (typeof connection !== 'object' || connection === null) throw new Error('no aggregate');
  const { sumChargeUsd, totalCount } = asRecord(connection);
  return { sum: sumChargeUsd, count: totalCount };
};

type EntryUpdate = { status?: string; chargeUsd?: number; sentAt?: string; releasedAt?: string };

const updateEntry = async (client: LedgerClient, id: string, data: EntryUpdate): Promise<void> => {
  const answer = await client.mutation({ updateAiSpendEntry: { __args: { id, data }, id: true } });
  if (asRecord(asRecord(answer).updateAiSpendEntry).id !== id) throw new Error('entry not updated');
};

const LEDGER_WRITE_FAILED = 'the spend ledger could not be written';
const LEDGER_READ_FAILED = 'the spend ledger could not be read';

// over the cap; worth one retry only if the month's sent spend leaves room for this call
class OverCapError extends WaitingForBudgetError {
  readonly othersInFlight: boolean;

  constructor(capUsd: number, othersInFlight: boolean) {
    super(`the monthly cap of $${capUsd} is reached`);
    this.othersInFlight = othersInFlight;
  }
}

// #635: does a call of needUsd fit under the cap this month, as a reserve would fit it? The month and
// the cap are read where a reserve reads them (monthOf on the server's clock, readCapUsd), and the total
// counts what a reserve counts. Any failure is no room: a resumed run would only stop again.
export const monthHasRoom = async (
  needUsd: number,
  {
    makeClient = applicationLedgerClient,
    now = Date.now,
  }: { makeClient?: () => LedgerClient; now?: () => number } = {},
): Promise<boolean> => {
  try {
    const capUsd = readCapUsd();
    const time = now();
    const { sum, count } = await readMonth(makeClient(), countedFilter(monthOf(time), time));
    return monthTotalUsd(sum, count) + needUsd <= capUsd;
  } catch {
    return false;
  }
};

// Keyed on the server's clock, never on a record's createdBy or createdAt (CR-1 N3). The client is
// built on the first reserve, never at import: L1's check-document functions bundle this file.
export const createSpendLedger = ({
  makeClient = applicationLedgerClient,
  now = Date.now,
  random = Math.random,
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: {
  makeClient?: () => LedgerClient;
  now?: () => number;
  random?: () => number;
  wait?: (ms: number) => Promise<void>;
} = {}): SpendLedger => {
  let client: LedgerClient | undefined;

  const ledgerClient = (): LedgerClient => {
    if (client === undefined) {
      try {
        client = makeClient();
      } catch {
        throw new WaitingForBudgetError('the spend ledger is out of reach');
      }
    }
    return client;
  };

  // releasedAt is the date part 2 of #552 counts on; status stays for people to read
  const released = (): EntryUpdate => ({
    status: AI_SPEND_ENTRY_STATUS.RELEASED,
    releasedAt: new Date(now()).toISOString(),
  });

  // best effort: an entry left RESERVED only counts high
  const releaseQuietly = async (ledger: LedgerClient, id: string): Promise<void> => {
    try {
      await updateEntry(ledger, id, released());
    } catch {
      // stays RESERVED
    }
  };

  // the month's sent spend plus this call fits: the overflow is other runs' unsent reservations
  const othersInFlight = async (
    ledger: LedgerClient,
    month: string,
    estimateUsd: number,
    capUsd: number,
  ): Promise<boolean> => {
    try {
      const { sum, count } = await readMonth(ledger, sentFilter(month));
      return monthTotalUsd(sum, count) + estimateUsd <= capUsd;
    } catch {
      return false;
    }
  };

  const hold = async (
    ledger: LedgerClient,
    destination: string,
    estimateUsd: number,
    capUsd: number,
  ): Promise<Reservation> => {
    const time = now();
    const month = monthOf(time);
    let id: string;
    try {
      id = await createEntry(ledger, {
        month,
        destination,
        chargeUsd: estimateUsd,
        reservedAt: new Date(time).toISOString(),
      });
    } catch {
      throw new WaitingForBudgetError(LEDGER_WRITE_FAILED);
    }
    // the total holds this reservation too, and every other one written before the read
    let totalUsd: number;
    try {
      const { sum, count } = await readMonth(ledger, countedFilter(month, time));
      totalUsd = monthTotalUsd(sum, count);
      // a total below this call's own charge cannot hold its entry, so it may count low (CR-1 N1)
      if ((count as number) < 1 || totalUsd < estimateUsd) {
        throw new WaitingForBudgetError('this reservation is missing from the month');
      }
    } catch (error) {
      await releaseQuietly(ledger, id);
      throw error instanceof WaitingForBudgetError ? error : new WaitingForBudgetError(LEDGER_READ_FAILED);
    }
    if (totalUsd > capUsd) {
      const retry = await othersInFlight(ledger, month, estimateUsd, capUsd);
      await releaseQuietly(ledger, id);
      throw new OverCapError(capUsd, retry);
    }

    let consumed = false;
    let sent = false;
    const consume = (): void => {
      if (consumed) throw new Error('a reservation is settled or released once');
      consumed = true;
    };
    const write = async (data: EntryUpdate): Promise<void> => {
      try {
        await updateEntry(ledger, id, data);
      } catch (error) {
        throw new WaitingForBudgetError(LEDGER_WRITE_FAILED, { cause: error });
      }
    };
    return {
      destination,
      estimateUsd,
      entryId: id,
      get consumed() {
        return consumed;
      },
      markSent: async () => {
        if (consumed || sent) throw new Error('a reservation is marked sent once, before it is settled or released');
        // other runs stop counting it at UNSENT_LAPSE_MS: past SEND_BY_MS it may not go out
        if (now() - time > SEND_BY_MS) throw new WaitingForBudgetError('the reservation is too old to send');
        sent = true;
        await write({ sentAt: new Date(now()).toISOString() });
      },
      settle: async (actualUsd) => {
        if (!isAmount(actualUsd)) throw new Error('a settled cost that is not an amount');
        consume();
        // a settled call was sent, so it must never lapse, even with no sentAt written first
        const sentAt = sent ? {} : { sentAt: new Date(now()).toISOString() };
        await write({ status: AI_SPEND_ENTRY_STATUS.SETTLED, chargeUsd: actualUsd, ...sentAt });
      },
      release: async () => {
        consume();
        await write(released());
      },
    };
  };

  const reserve = async (destination: string, estimateUsd: number): Promise<Reservation> => {
    if (!isAmount(estimateUsd)) throw new WaitingForBudgetError('an estimate that is not an amount');
    const capUsd = readCapUsd();
    const ledger = ledgerClient();
    try {
      return await hold(ledger, destination, estimateUsd, capUsd);
    } catch (error) {
      if (!(error instanceof OverCapError) || !error.othersInFlight) throw error;
    }
    // a fresh entry and sum, as safe as the first; the random wait parts two runs that met
    await wait(RETRY_WAIT_MIN_MS + random() * (RETRY_WAIT_MAX_MS - RETRY_WAIT_MIN_MS));
    return hold(ledger, destination, estimateUsd, capUsd);
  };

  return { reserve, clientMade: () => client !== undefined };
};

export const SPEND = createSpendLedger();
