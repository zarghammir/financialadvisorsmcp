import { checkFactOwner } from '../fact-owner/fact-owner.ts';
import { FACT_SUBJECTS } from '../fact-owner/fact-subject.ts';

export type AttachFact = {
  id: string;
  subject: string | null;
  partyIndex: number | null;
  personId: string | null;
  companyId: string | null;
};

export type AttachCompanyFactsDependencies = {
  // Undefined when the document is gone.
  readDocumentCompanyId: (documentId: string) => Promise<string | null | undefined>;
  // The document's company and party facts with neither a person nor a company.
  listOwnerlessFacts: (documentId: string, first: number) => Promise<AttachFact[]>;
  // Filtered on the fact still having no owner; false when it had one by then.
  setFactCompany: (factId: string, companyId: string) => Promise<boolean>;
};

export type AttachOutcome = { outcome: 'attached' | 'skip'; count: number } | { outcome: 'jobFailed'; count: number; code: string };

export const ATTACH_PAGE_SIZE = 200;
const COMPANY_FIELD_NAMES = ['company', 'companyId'];
// A document can get its company while it is still being read; its facts land after, so READY runs this again (R158).
export const ATTACH_TRIGGER_FIELD_NAMES = [...COMPANY_FIELD_NAMES, 'status'] as const;
const READY = 'READY';
const MAX_ROUNDS = 50;

const isLinked = (id: string | null | undefined): id is string => typeof id === 'string' && id.trim() !== '';

const isCompanyFact = (fact: AttachFact) =>
  (fact.subject === FACT_SUBJECTS.COMPANY || fact.subject === FACT_SUBJECTS.PARTY) &&
  !isLinked(fact.personId) &&
  !isLinked(fact.companyId);

// A T2 read before its company was picked leaves its facts owner-less (extract-document.ts); this gives
// them the company once the document has one. A fact that already has an owner never moves (R151).
// It runs from a queue, so it acts only while the document still has the company this event saw.
export const runAttachCompanyFacts = async (
  {
    documentId,
    companyId,
    status,
    updatedFields,
  }: { documentId: string; companyId: string | null | undefined; status: string | null | undefined; updatedFields: readonly string[] },
  dependencies: AttachCompanyFactsDependencies,
): Promise<AttachOutcome> => {
  const companyChanged = updatedFields.some((field) => COMPANY_FIELD_NAMES.includes(field));
  const becameReady = updatedFields.includes('status') && status === READY;
  if (!isLinked(companyId) || (!companyChanged && !becameReady)) return { outcome: 'skip', count: 0 };
  if ((await dependencies.readDocumentCompanyId(documentId)) !== companyId) {
    console.log('attach_company_facts skip company_changed');
    return { outcome: 'skip', count: 0 };
  }

  let count = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const page = await dependencies.listOwnerlessFacts(documentId, ATTACH_PAGE_SIZE);
    const facts = page.filter(isCompanyFact);
    for (const fact of facts) {
      const refusal = checkFactOwner({ subject: fact.subject, partyIndex: fact.partyIndex, personId: null, companyId });
      if (refusal !== undefined) {
        console.warn(`attach_company_facts jobFailed ${refusal.code} attached=${count}`);
        return { outcome: 'jobFailed', count, code: refusal.code };
      }
    }
    let written = 0;
    for (const fact of facts) {
      if (await dependencies.setFactCompany(fact.id, companyId)) written += 1;
    }
    count += written;
    if (page.length < ATTACH_PAGE_SIZE || written === 0) break;
  }
  console.log(`attach_company_facts attached=${count}`);
  return { outcome: 'attached', count };
};
