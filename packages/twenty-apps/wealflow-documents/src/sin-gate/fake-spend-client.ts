import { AI_SPEND_ENTRY_STATUS } from './spend-config.ts';
import { type LedgerClient } from './spend.ts';

// Test support only: an in-memory stand-in for Twenty's aiSpendEntries API. It applies the
// filter the ledger sends, so a test sees what a wrong filter would count.

export type FakeEntry = {
  id: string;
  month: string;
  destination: string;
  chargeUsd: number;
  status: string;
  reservedAt: string;
  // empty until the ledger writes them, as in Twenty
  sentAt?: string;
  releasedAt?: string;
};

// 'sent' fails only the write that marks a call sent; 'update' fails every update
export type FakeFailure = 'create' | 'aggregate' | 'update' | 'sent';

type Filter = Record<string, unknown>;

const OPERATORS = new Set(['eq', 'in', 'gte', 'gt', 'is']);

const matches = (entry: FakeEntry, filter: Filter): boolean =>
  Object.entries(filter).every(([key, condition]) => {
    if (key === 'and') return (condition as Filter[]).every((part) => matches(entry, part));
    if (key === 'or') return (condition as Filter[]).some((part) => matches(entry, part));
    const value = entry[key as keyof FakeEntry];
    return Object.entries(condition as Filter).every(([operator, operand]) => {
      if (!OPERATORS.has(operator)) throw new Error(`the fake has no ${operator} filter`);
      if (operator === 'eq') return value === operand;
      if (operator === 'in') return (operand as unknown[]).includes(value);
      if (operator === 'is') return operand === 'NULL' ? value === undefined : value !== undefined;
      if (value === undefined) return false;
      return operator === 'gt' ? String(value) > String(operand) : String(value) >= String(operand);
    });
  });

export const fakeSpendClient = () => {
  const entries: FakeEntry[] = [];
  const calls = { create: 0, aggregate: 0, update: 0 };
  const filters: Filter[] = [];
  const failing = new Set<FakeFailure>();
  let aggregateAnswer: ((hits: FakeEntry[]) => unknown) | undefined;
  let release: (() => void) | undefined;
  let aggregatesHeld: Promise<void> | undefined;
  let holdUntil = 0;

  const fail = (step: FakeFailure): void => {
    if (failing.has(step)) throw new Error(`the fake ${step} failed`);
  };

  const client: LedgerClient = {
    mutation: async (request) => {
      await Promise.resolve();
      if ('createAiSpendEntry' in request) {
        calls.create += 1;
        fail('create');
        const { data } = (request.createAiSpendEntry as { __args: { data: Omit<FakeEntry, 'id'> } }).__args;
        const entry = { ...data, id: `entry-${entries.length + 1}` };
        entries.push(entry);
        if (entries.length >= holdUntil) release?.();
        return { createAiSpendEntry: { id: entry.id } };
      }
      if ('updateAiSpendEntry' in request) {
        calls.update += 1;
        fail('update');
        const { id, data } = (request.updateAiSpendEntry as { __args: { id: string; data: Partial<FakeEntry> } })
          .__args;
        if ('sentAt' in data) fail('sent');
        const entry = entries.find((candidate) => candidate.id === id);
        if (entry === undefined) throw new Error('no such entry');
        Object.assign(entry, data);
        return { updateAiSpendEntry: { id } };
      }
      throw new Error('the fake knows no such mutation');
    },
    query: async (request) => {
      if (aggregatesHeld !== undefined) await aggregatesHeld;
      await Promise.resolve();
      calls.aggregate += 1;
      fail('aggregate');
      const { filter } = (request.aiSpendEntries as { __args: { filter: Filter } }).__args;
      filters.push(filter);
      const hits = entries.filter((entry) => matches(entry, filter));
      if (aggregateAnswer !== undefined) return { aiSpendEntries: aggregateAnswer(hits) };
      return {
        aiSpendEntries: {
          totalCount: hits.length,
          sumChargeUsd: hits.length === 0 ? null : hits.reduce((total, entry) => total + entry.chargeUsd, 0),
        },
      };
    },
  };

  return {
    client,
    entries,
    calls,
    filters,
    failOn: (step: FakeFailure) => failing.add(step),
    answerAggregateWith: (answer: (hits: FakeEntry[]) => unknown) => {
      aggregateAnswer = answer;
    },
    // no aggregate answers until this many entries exist: two reserves both write, then both read
    holdAggregatesUntil: (count: number) => {
      holdUntil = count;
      aggregatesHeld = new Promise((resolve) => {
        release = resolve;
      });
    },
    // the month's spend as the cap should see it, worked out apart from the ledger's own filter
    countedUsd: (month?: string) =>
      entries
        .filter((entry) => month === undefined || entry.month === month)
        .filter((entry) => entry.status !== AI_SPEND_ENTRY_STATUS.RELEASED)
        .reduce((total, entry) => total + entry.chargeUsd, 0),
    writes: () => calls.create + calls.update,
  };
};

export type FakeSpendClient = ReturnType<typeof fakeSpendClient>;
