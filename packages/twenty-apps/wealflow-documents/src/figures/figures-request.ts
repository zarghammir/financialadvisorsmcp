import { UUID } from '../review/review-decision.ts';
import { buildSections, familiesFor, type FigureFact, figureQuery, type FiguresAnswer, type FigureSubject } from './profile-figures.ts';

export type FiguresRead = { subject: FigureSubject; recordId: string; exact: string[]; starts: string[] };

export type FiguresDependencies = {
  // Undefined when the read was refused or failed.
  listFactsAsCaller: (read: FiguresRead) => Promise<{ facts: FigureFact[]; complete: boolean } | undefined>;
  // Undefined when the app has no key: then nothing counts as approved.
  sealKey: string | undefined;
};

const refused = (code: 'no_member' | 'bad_request' | 'read_failed'): FiguresAnswer => {
  console.warn(`profile_figures_refused ${code}`);
  return { ok: false, code };
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

// The contract the Figures tab calls: {subject: 'person' | 'company', recordId}.
export const handleProfileFiguresRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: FiguresDependencies;
}): Promise<FiguresAnswer> => {
  // Without a member Twenty would run the read with the app's own access, which sees every record.
  if (actorId === null || actorId === '') return refused('no_member');
  const { subject, recordId } = asRecord(body);
  if ((subject !== 'person' && subject !== 'company') || typeof recordId !== 'string' || !UUID.test(recordId)) return refused('bad_request');

  const families = familiesFor(subject);
  const read = await dependencies.listFactsAsCaller({ subject, recordId, ...figureQuery(families) });
  if (read === undefined) return refused('read_failed');
  return { ok: true, sections: buildSections(families, read.facts, dependencies.sealKey), complete: read.complete };
};
