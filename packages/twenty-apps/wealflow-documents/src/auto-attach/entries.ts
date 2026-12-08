import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent, type RoutePayload } from 'twenty-sdk/define';

import { type Client, listCompanies } from '../company/twenty-company-dependencies.ts';
import { callerMayConfirm, callerMayConfirmPerson } from '../company/twenty-confirm-permission.ts';
import { listPeople } from '../person-from-documents/twenty-person-dependencies.ts';
import { readReviewSealKey } from '../review/review-seal.ts';
import { type AttachEngineDependencies, type AttachEntry, handleAutoAttachEvent, type SubjectAdapter } from './attach-engine.ts';
import { handleAttachOnReview, type ReviewedFact } from './attach-on-review.ts';
import { ATTACH_SETTINGS, type AttachSetting, type AttachSubject } from './attach-settings.ts';
import { companySubject } from './company-subject.ts';
import { personSubject } from './person-subject.ts';
import { dryRunClient, handleRecheckAttachRequest, listRecheckDocumentsWith } from './recheck-attach.ts';
import { type ShareholderDependencies, runShareholderPeople } from './shareholder-people.ts';
import {
  clearClientSetByWith,
  createNamedPersonWith,
  listAttachFactsWith,
  listPartyFactsWith,
  loadAttachDocumentWith,
  recordAttachOutcomeWith,
} from './twenty-attach.ts';

type MakeSubject = (application: Client, sealKey: string | undefined) => SubjectAdapter<unknown>;

// One adapter per kind of record; a settings line whose subject has none yet is left out (waits).
export const SUBJECT_ADAPTERS: Partial<Record<AttachSubject, MakeSubject>> = {
  PERSON: personSubject as MakeSubject,
  COMPANY: companySubject as MakeSubject,
};

export const attachEntriesWith = (
  application: Client,
  sealKey: string | undefined,
  settings: readonly AttachSetting[] = ATTACH_SETTINGS,
  adapters: Partial<Record<AttachSubject, MakeSubject>> = SUBJECT_ADAPTERS,
): AttachEntry[] =>
  settings.flatMap((setting) => {
    const make = adapters[setting.subject];
    return make === undefined ? [] : [{ ...make(application, sealKey), ...setting }];
  });

// export const shareholderDependenciesWith = (application: Client, sealKey: string | undefined): ShareholderDependencies => ({
// #1253: the settings come in, so the tests can switch a family on; the app always runs ATTACH_SETTINGS
export const shareholderDependenciesWith = (
  application: Client,
  sealKey: string | undefined,
  settings: readonly AttachSetting[] = ATTACH_SETTINGS,
): ShareholderDependencies => ({
  secret: sealKey,
  settings,
  loadDocument: loadAttachDocumentWith(application),
  listPartyFacts: listPartyFactsWith(application),
  listPeople: async () => {
    const list = await listPeople(application);
    return { people: list.people.map(({ id, firstName, lastName }) => ({ id, firstName, lastName })), complete: list.complete };
  },
  listCompanies: async () => {
    const list = await listCompanies(application);
    return { companies: list.companies.map(({ id, name, businessNumber }) => ({ id, name: name ?? '', businessNumber })), complete: list.complete };
  },
  createPerson: createNamedPersonWith(application),
});

// export const attachEngineDependenciesWith = (application: Client, sealKey: string | undefined): AttachEngineDependencies => ({
// #1253: the settings come in, so the tests can switch a family on; the app always runs ATTACH_SETTINGS
export const attachEngineDependenciesWith = (
  application: Client,
  sealKey: string | undefined,
  settings: readonly AttachSetting[] = ATTACH_SETTINGS,
): AttachEngineDependencies => ({
  secret: sealKey,
  // entries: attachEntriesWith(application, sealKey),
  entries: attachEntriesWith(application, sealKey, settings),
  loadDocument: loadAttachDocumentWith(application),
  listFacts: listAttachFactsWith(application),
  clearClientSetBy: clearClientSetByWith(application),
  recordOutcome: recordAttachOutcomeWith(application),
  // shareholderPeople: (documentId) => runShareholderPeople(documentId, shareholderDependenciesWith(application, sealKey)),
  shareholderPeople: (documentId) => runShareholderPeople(documentId, shareholderDependenciesWith(application, sealKey, settings)),
});

type AutoAttachRecord = { id: string; status?: string | null; personId?: string | null; companyId?: string | null; clientSetBy?: string | null; attachOutcome?: string | null };

// One argument: Twenty passes handlers a second, its execution context.
export const autoAttachOnUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<AutoAttachRecord>>) => {
  const { after, before } = payload.properties;
  return handleAutoAttachEvent(
    {
      documentId: after.id,
      status: after.status,
      previousStatus: before?.status,
      personId: after.personId,
      companyId: after.companyId,
      previousPersonId: before?.personId,
      previousCompanyId: before?.companyId,
      clientSetBy: after.clientSetBy,
      attachOutcome: after.attachOutcome,
      updatedFields: payload.properties.updatedFields ?? [],
    },
    attachEngineDependenciesWith(new CoreApiClient({ runAs: 'application' }) as unknown as Client, readReviewSealKey(process.env)),
  );
};

// One argument: Twenty passes handlers a second, its execution context.
export const autoAttachOnReview = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<ReviewedFact & { id: string }>>) =>
  handleAttachOnReview(
    payload.properties.after,
    attachEngineDependenciesWith(new CoreApiClient({ runAs: 'application' }) as unknown as Client, readReviewSealKey(process.env)),
  );

// #1152: the caller must be one who may make a person and a company by hand, since a real run may
// make either; the list is read as the caller, the writes go as the application, as at a reading's end.
export const recheckAttachRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) => {
  const application = new CoreApiClient({ runAs: 'application' }) as unknown as Client;
  const sealKey = readReviewSealKey(process.env);
  return handleRecheckAttachRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: {
      callerMayRecheck: async () => (await callerMayConfirmPerson('create')) && (await callerMayConfirm('create')),
      listDocumentsAsCaller: listRecheckDocumentsWith(new CoreApiClient() as unknown as Client),
      engineFor: (dryRun) => {
        if (!dryRun) return { dependencies: attachEngineDependenciesWith(application, sealKey), writes: [] };
        const { client, writes } = dryRunClient(application);
        return { dependencies: attachEngineDependenciesWith(client, sealKey), writes };
      },
    },
  });
};
