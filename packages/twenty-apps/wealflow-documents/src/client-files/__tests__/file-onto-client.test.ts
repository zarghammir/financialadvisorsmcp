import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';

import { DOCUMENT_CATEGORIES, DOCUMENT_FAMILIES, documentCategoryFor } from '../../categories/document-category.ts';
import { clientFileId } from '../client-file-id.ts';
import {
  type ClientFileDocument,
  type ExistingClientFile,
  type FileOntoClientDependencies,
  fileOntoClient,
  type NewClientFile,
} from '../file-onto-client.ts';

// Made-up records only.
const DOCUMENT_ID = '0d0c0000-0000-4000-8000-000000000001';
const PERSON_ID = '0e0e0000-0000-4000-8000-000000000001';
const OTHER_PERSON_ID = '0e0e0000-0000-4000-8000-000000000002';
const THIRD_PERSON_ID = '0e0e0000-0000-4000-8000-000000000003';
const COMPANY_ID = '0c0c0000-0000-4000-8000-000000000001';
const TAX = DOCUMENT_CATEGORIES.find(({ key }) => key === 'TAX');
const BANKING = DOCUMENT_CATEGORIES.find(({ key }) => key === 'BANKING');
const CORPORATE = DOCUMENT_CATEGORIES.find(({ key }) => key === 'CORPORATE');
const INSURANCE = DOCUMENT_CATEGORIES.find(({ key }) => key === 'INSURANCE');
const ORIGINAL = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);

const document = (overrides: Partial<ClientFileDocument> = {}): ClientFileDocument => ({
  id: DOCUMENT_ID,
  documentFamily: 'T1',
  classifierLabel: null,
  familyReason: null,
  personId: PERSON_ID,
  companyId: null,
  title: null,
  files: [{ url: '/file/files-field/original', label: 'return-2024.pdf' }],
  ...overrides,
});

type StoredCopy = ExistingClientFile & { id: string; fileId: string };

type Fake = {
  dependencies: FileOntoClientDependencies;
  files: Map<string, StoredCopy>;
  categories: Map<string, { deleted: boolean }>;
  calls: string[];
  uploads: { bytes: Uint8Array; fileName: string }[];
};

// Twenty as the step sees it: one id holds one attachment, a create on a taken id fails.
const fake = (
  documents: ClientFileDocument[] = [document()],
  { fail = {}, categories = [] as [string, { deleted: boolean }][] }: { fail?: Partial<Record<keyof FileOntoClientDependencies, Error>>; categories?: [string, { deleted: boolean }][] } = {},
): Fake => {
  const files = new Map<string, StoredCopy>();
  const categoryRecords = new Map(categories);
  const calls: string[] = [];
  const uploads: { bytes: Uint8Array; fileName: string }[] = [];
  const guard = (name: keyof FileOntoClientDependencies) => {
    calls.push(name);
    const error = fail[name];
    if (error !== undefined) throw error;
  };
  const dependencies: FileOntoClientDependencies = {
    loadDocument: async (documentId) => {
      guard('loadDocument');
      return documents.find(({ id }) => id === documentId);
    },
    findClientFile: async (fileId) => {
      guard('findClientFile');
      const file = files.get(fileId);
      if (file === undefined) return undefined;
      const { categoryId, categoryFromLabel, targetPersonId, targetCompanyId, deleted, name, label, storedFileId, nameFromApp } = file;
      return { categoryId, categoryFromLabel, targetPersonId, targetCompanyId, deleted, name, label, storedFileId, nameFromApp };
    },
    ensureCategory: async (category) => {
      guard('ensureCategory');
      const record = categoryRecords.get(category.id) ?? { deleted: false };
      categoryRecords.set(category.id, record);
      return record.deleted ? null : category.id;
    },
    setCategoryIfEmpty: async (fileId, categoryId, categoryFromLabel) => {
      guard('setCategoryIfEmpty');
      const file = files.get(fileId);
      if (file === undefined || file.deleted || file.categoryId !== null) return false;
      Object.assign(file, { categoryId, categoryFromLabel });
      return true;
    },
    refileByFamily: async (fileId, fromCategoryId, toCategoryId) => {
      guard('refileByFamily');
      const file = files.get(fileId);
      if (file === undefined || file.deleted || file.categoryId !== fromCategoryId || file.categoryFromLabel !== fromCategoryId) return false;
      Object.assign(file, { categoryId: toCategoryId, categoryFromLabel: null });
      return true;
    },
    retargetClientFile: async (fileId, target) => {
      guard('retargetClientFile');
      const file = files.get(fileId);
      if (file === undefined || file.deleted) return false;
      Object.assign(file, target);
      return true;
    },
    clearDeletedClientFile: async (fileId) => {
      guard('clearDeletedClientFile');
      const file = files.get(fileId);
      if (file === undefined || !file.deleted) return false;
      Object.assign(file, { targetPersonId: null, targetCompanyId: null });
      return true;
    },
    renameClientFile: async (fileId, { from, to, storedFileId }) => {
      guard('renameClientFile');
      const file = files.get(fileId);
      if (file === undefined || file.deleted || file.name !== from || file.storedFileId !== storedFileId) return false;
      Object.assign(file, { name: to, label: to, nameFromApp: to });
      return true;
    },
    readOriginal: async () => {
      guard('readOriginal');
      return ORIGINAL;
    },
    uploadOriginal: async (bytes, fileName) => {
      guard('uploadOriginal');
      uploads.push({ bytes, fileName });
      return { fileId: `upload-${uploads.length}` };
    },
    createClientFile: async (file: NewClientFile) => {
      guard('createClientFile');
      if (files.has(file.id)) throw new Error('A duplicate entry was detected');
      // as Twenty's create: the file's label and the app's name are the copy's name
      files.set(file.id, { ...file, deleted: false, label: file.name, storedFileId: file.fileId, nameFromApp: file.name });
    },
  };
  return { dependencies, files, categories: categoryRecords, calls, uploads };
};

const quietly = async <TResult>(run: () => Promise<TResult>): Promise<{ result: TResult; lines: string[] }> => {
  const lines: string[] = [];
  const log = mock.method(console, 'log', (line: string) => lines.push(line));
  try {
    return { result: await run(), lines };
  } finally {
    log.mock.restore();
  }
};

// made-up, the form's own sample number
const SAMPLE_NAME = 'T1 046 454 286 2024.pdf';

describe('the copy of a document on its client’s Files tab (#676)', () => {
  it('files the original exactly as stored, named by its own file name, under the family’s category', async () => {
    const twenty = fake();
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: TAX?.id });
    assert.deepEqual(twenty.uploads, [{ bytes: ORIGINAL, fileName: 'return-2024.pdf' }]);
    assert.deepEqual(twenty.files.get(clientFileId(DOCUMENT_ID)), {
      id: clientFileId(DOCUMENT_ID),
      name: 'return-2024.pdf',
      fileId: 'upload-1',
      categoryId: TAX?.id,
      categoryFromLabel: null,
      targetPersonId: PERSON_ID,
      targetCompanyId: null,
      deleted: false,
      label: 'return-2024.pdf',
      storedFileId: 'upload-1',
      nameFromApp: 'return-2024.pdf',
    });
    assert.deepEqual(lines, ['file_onto_client filed category:tax']);
  });

  it('files every family where the map puts it, and an unknown one as Uncategorised', async () => {
    for (const family of [...DOCUMENT_FAMILIES, 'SOMETHING_NEW', null]) {
      const twenty = fake([document({ documentFamily: family })]);
      const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      const expected = documentCategoryFor({ documentFamily: family })?.id ?? null;
      assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: expected }, String(family));
    }
  });

  it('files a company’s T2 on the company, under Corporate (20 Nov)', async () => {
    const twenty = fake([document({ personId: null, companyId: COMPANY_ID, documentFamily: 'T2' })]);
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    const filed = twenty.files.get(clientFileId(DOCUMENT_ID));
    assert.equal(filed?.targetCompanyId, COMPANY_ID);
    assert.equal(filed?.targetPersonId, null);
    assert.ok(CORPORATE !== undefined);
    assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: CORPORATE.id });
    assert.deepEqual(lines, ['file_onto_client filed category:corporate']);
  });

  it('files a document nobody read by its sorter label, and lets a read family win over the label', async () => {
    const labelled = fake([document({ documentFamily: 'UNKNOWN', classifierLabel: 'insurance.policy_life', familyReason: 'NOT_SUPPORTED' })]);
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, labelled.dependencies));
    assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: INSURANCE?.id });

    const read = fake([document({ documentFamily: 'T1', classifierLabel: 'insurance.policy_life' })]);
    const { result: readResult } = await quietly(() => fileOntoClient(DOCUMENT_ID, read.dependencies));
    assert.deepEqual(readResult, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: TAX?.id });
  });

  it('gives an Uncategorised copy its category once the sorter label comes', async () => {
    const twenty = fake([document({ documentFamily: 'UNKNOWN' })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.categoryId, null);
    const labelled = fake([document({ documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.renewal_notice', familyReason: 'NOT_SUPPORTED' })]);
    labelled.files.set(clientFileId(DOCUMENT_ID), twenty.files.get(clientFileId(DOCUMENT_ID))!);
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, labelled.dependencies));
    const mortgage = DOCUMENT_CATEGORIES.find(({ key }) => key === 'MORTGAGE');
    assert.deepEqual(result, { outcome: 'category_set', fileId: clientFileId(DOCUMENT_ID), categoryId: mortgage?.id });
  });

  // CR-2 on #1076: a guessed label would set a category the copy keeps for good.
  it('keeps the copy Uncategorised while the sorter only guessed its label', async () => {
    for (const familyReason of ['UNSURE', 'MIXED', 'CHECKLIST']) {
      const guessed = fake([document({ documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.renewal_notice', familyReason })]);
      const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, guessed.dependencies));
      assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: null }, familyReason);
      assert.ok(!guessed.calls.includes('ensureCategory'), familyReason);
      // a later run with the guess still standing sets none either
      const { result: again } = await quietly(() => fileOntoClient(DOCUMENT_ID, guessed.dependencies));
      assert.deepEqual(again, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) }, familyReason);
      assert.equal(guessed.files.get(clientFileId(DOCUMENT_ID))?.categoryId, null);
    }
  });

  // CR-1 P3-2 on #1076: a label's category gives way to a family picked later; a person's never does.
  const labelFiled = async () => {
    const MORTGAGE = DOCUMENT_CATEGORIES.find(({ key }) => key === 'MORTGAGE');
    const labelled = { documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.renewal_notice', familyReason: 'NOT_SUPPORTED' };
    const first = fake([document(labelled)]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, first.dependencies));
    const filed = first.files.get(clientFileId(DOCUMENT_ID));
    assert.equal(filed?.categoryId, MORTGAGE?.id);
    assert.equal(filed?.categoryFromLabel, MORTGAGE?.id);
    return { MORTGAGE, filed: filed as NonNullable<typeof filed> };
  };

  it('files a label-filed copy again by the family a person picks later', async () => {
    const { MORTGAGE, filed } = await labelFiled();
    const picked = fake([document({ documentFamily: 'T1', classifierLabel: 'mortgage.renewal_notice', familyReason: null })]);
    picked.files.set(clientFileId(DOCUMENT_ID), { ...filed });
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, picked.dependencies));
    assert.deepEqual(result, { outcome: 'refiled', fileId: clientFileId(DOCUMENT_ID), categoryId: TAX?.id });
    assert.deepEqual(lines, ['file_onto_client refiled category:tax']);
    const now = picked.files.get(clientFileId(DOCUMENT_ID));
    assert.deepEqual([now?.categoryId, now?.categoryFromLabel], [TAX?.id, null]);
    assert.notEqual(MORTGAGE?.id, TAX?.id);
    assert.equal(picked.uploads.length, 0);
    // once filed by family, a later family change moves it no more
    const again = fake([document({ documentFamily: 'T2' })]);
    again.files.set(clientFileId(DOCUMENT_ID), { ...(now as NonNullable<typeof now>) });
    assert.deepEqual((await quietly(() => fileOntoClient(DOCUMENT_ID, again.dependencies))).result, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) });
  });

  it('never moves a copy a person moved, even when it was label-filed first', async () => {
    const { filed } = await labelFiled();
    const picked = fake([document({ documentFamily: 'T1' })]);
    // a person moved it to Banking; categoryFromLabel still names Mortgage
    picked.files.set(clientFileId(DOCUMENT_ID), { ...filed, categoryId: BANKING?.id ?? null });
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, picked.dependencies));
    assert.deepEqual(result, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(picked.files.get(clientFileId(DOCUMENT_ID))?.categoryId, BANKING?.id);
    assert.ok(!picked.calls.includes('refileByFamily'));
  });

  it('keeps a label-filed copy while no family is read, and when the family files it the same way', async () => {
    const { filed } = await labelFiled();
    const still = fake([document({ documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.renewal_notice', familyReason: 'NOT_SUPPORTED' })]);
    still.files.set(clientFileId(DOCUMENT_ID), { ...filed });
    assert.equal((await quietly(() => fileOntoClient(DOCUMENT_ID, still.dependencies))).result.outcome, 'kept');
    const uncategorisedFamily = fake([document({ documentFamily: 'UNKNOWN', classifierLabel: null })]);
    uncategorisedFamily.files.set(clientFileId(DOCUMENT_ID), { ...filed });
    assert.equal((await quietly(() => fileOntoClient(DOCUMENT_ID, uncategorisedFamily.dependencies))).result.outcome, 'kept');
    assert.ok(!still.calls.includes('refileByFamily') && !uncategorisedFamily.calls.includes('refileByFamily'));
  });

  it('marks a category set later from a label too, and none set by a family', async () => {
    const twenty = fake([document({ documentFamily: 'UNKNOWN' })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    const empty = twenty.files.get(clientFileId(DOCUMENT_ID));
    const MORTGAGE = DOCUMENT_CATEGORIES.find(({ key }) => key === 'MORTGAGE');
    const labelled = fake([document({ documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.renewal_notice', familyReason: 'NOT_SUPPORTED' })]);
    labelled.files.set(clientFileId(DOCUMENT_ID), { ...(empty as NonNullable<typeof empty>) });
    await quietly(() => fileOntoClient(DOCUMENT_ID, labelled.dependencies));
    assert.equal(labelled.files.get(clientFileId(DOCUMENT_ID))?.categoryFromLabel, MORTGAGE?.id);
    const family = fake([document({ documentFamily: 'NOA' })]);
    family.files.set(clientFileId(DOCUMENT_ID), { ...(empty as NonNullable<typeof empty>) });
    await quietly(() => fileOntoClient(DOCUMENT_ID, family.dependencies));
    assert.equal(family.files.get(clientFileId(DOCUMENT_ID))?.categoryFromLabel, null);
  });

  // CR-2 on #1076: a category a person already made by that name is the one used.
  it('files under the category record ensureCategory hands back', async () => {
    const PERSONS_TAX_ID = 'cacacaca-aaaa-4aaa-8aaa-aaaaaaaaaaac';
    const twenty = fake();
    twenty.dependencies.ensureCategory = async () => PERSONS_TAX_ID;
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: PERSONS_TAX_ID });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.categoryId, PERSONS_TAX_ID);
  });

  it('files one copy however often it runs', async () => {
    const twenty = fake();
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.size, 1);
    assert.equal(twenty.uploads.length, 1);
  });

  it('decides again from a copy another run made on its own id, and counts no other create error so', async () => {
    const twenty = fake();
    const create = twenty.dependencies.createClientFile;
    // another run files it between this run's look and its create
    twenty.dependencies.createClientFile = async (file) => {
      await create(file);
      return create(file);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.size, 1);

    const refused = fake([document()], { fail: { createClientFile: new TypeError('refused') } });
    const { result: other, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, refused.dependencies));
    assert.deepEqual(other, { outcome: 'failed', step: 'create' });
    assert.deepEqual(lines, ['file_onto_client failed create TypeError']);
  });

  it('never brings back a copy a person deleted, and leaves it on its client while the link stands', async () => {
    const twenty = fake();
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    const filed = twenty.files.get(clientFileId(DOCUMENT_ID));
    if (filed !== undefined) filed.deleted = true;
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'deleted_by_hand', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.uploads.length, 1);
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, PERSON_ID);
    assert.ok(!twenty.calls.includes('clearDeletedClientFile'));
  });

  it('never changes a category a person set, and fills an empty one once the family is picked', async () => {
    const twenty = fake([document({ documentFamily: 'UNKNOWN' })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    const filed = twenty.files.get(clientFileId(DOCUMENT_ID));
    assert.equal(filed?.categoryId, null);

    const picked = fake([document({ documentFamily: 'NOA' })]);
    picked.files.set(clientFileId(DOCUMENT_ID), { ...(filed as NonNullable<typeof filed>) });
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, picked.dependencies));
    assert.deepEqual(result, { outcome: 'category_set', fileId: clientFileId(DOCUMENT_ID), categoryId: TAX?.id });
    assert.equal(picked.uploads.length, 0);

    const byHand = fake([document({ documentFamily: 'T1' })]);
    byHand.files.set(clientFileId(DOCUMENT_ID), { ...(filed as NonNullable<typeof filed>), categoryId: BANKING?.id ?? null });
    const kept = await quietly(() => fileOntoClient(DOCUMENT_ID, byHand.dependencies));
    assert.deepEqual(kept.result, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(byHand.files.get(clientFileId(DOCUMENT_ID))?.categoryId, BANKING?.id);
    assert.ok(!byHand.calls.includes('setCategoryIfEmpty'));
  });

  const filedOn = async (documents: ClientFileDocument[]): Promise<Fake> => {
    const first = fake();
    await quietly(() => fileOntoClient(DOCUMENT_ID, first.dependencies));
    const twenty = fake(documents);
    twenty.files.set(clientFileId(DOCUMENT_ID), { ...(first.files.get(clientFileId(DOCUMENT_ID)) as NonNullable<ReturnType<typeof first.files.get>>) });
    return twenty;
  };

  it('moves its own copy to the client the document moved to, and clears the old one', async () => {
    const moved = await filedOn([document({ personId: null, companyId: COMPANY_ID })]);
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, moved.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    const copy = moved.files.get(clientFileId(DOCUMENT_ID));
    assert.equal(copy?.targetPersonId, null);
    assert.equal(copy?.targetCompanyId, COMPANY_ID);
    assert.equal(moved.files.size, 1);
    assert.equal(moved.uploads.length, 0);
    assert.deepEqual(lines, ['file_onto_client moved_client']);

    const toPerson = await filedOn([document({ personId: OTHER_PERSON_ID })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, toPerson.dependencies));
    assert.equal(toPerson.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, OTHER_PERSON_ID);
  });

  it('takes its own copy off every client when the document is unlinked', async () => {
    const unlinked = await filedOn([document({ personId: null })]);
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, unlinked.dependencies));
    assert.deepEqual(result, { outcome: 'unfiled', fileId: clientFileId(DOCUMENT_ID) });
    const copy = unlinked.files.get(clientFileId(DOCUMENT_ID));
    assert.equal(copy?.targetPersonId, null);
    assert.equal(copy?.targetCompanyId, null);
    assert.equal(copy?.deleted, false, 'never deleted, only taken off');

    const again = await quietly(() => fileOntoClient(DOCUMENT_ID, unlinked.dependencies));
    assert.deepEqual(again.result, { outcome: 'no_client' });

    const relinked = fake([document()]);
    relinked.files.set(clientFileId(DOCUMENT_ID), { ...(copy as NonNullable<typeof copy>) });
    await quietly(() => fileOntoClient(DOCUMENT_ID, relinked.dependencies));
    assert.equal(relinked.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, PERSON_ID);
    assert.equal(relinked.uploads.length, 0);
  });

  it('leaves a copy a person deleted deleted on a move or an unlink, and takes it off the old client', async () => {
    for (const documents of [[document({ personId: OTHER_PERSON_ID })], [document({ personId: null })]]) {
      const twenty = await filedOn(documents);
      const copy = twenty.files.get(clientFileId(DOCUMENT_ID));
      if (copy !== undefined) copy.deleted = true;
      const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      assert.deepEqual(result, { outcome: 'deleted_by_hand', fileId: clientFileId(DOCUMENT_ID) });
      const after = twenty.files.get(clientFileId(DOCUMENT_ID));
      assert.equal(after?.deleted, true);
      assert.equal(after?.targetPersonId, null, 'a restore from the old client’s deleted files can’t bring it back there');
      assert.equal(after?.targetCompanyId, null);
      assert.ok(!twenty.calls.includes('retargetClientFile'));
    }
  });

  it('decides again when the copy was deleted between its look and its move', async () => {
    const twenty = await filedOn([document({ personId: OTHER_PERSON_ID })]);
    const retarget = twenty.dependencies.retargetClientFile;
    twenty.dependencies.retargetClientFile = async (fileId, target) => {
      const copy = twenty.files.get(fileId);
      if (copy !== undefined) copy.deleted = true;
      return retarget(fileId, target);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'deleted_by_hand', fileId: clientFileId(DOCUMENT_ID) });
  });

  it('files onto the client the document is on at the create, when it moved during the copy', async () => {
    const moving = document();
    const twenty = fake([moving]);
    const upload = twenty.dependencies.uploadOriginal;
    twenty.dependencies.uploadOriginal = async (bytes, fileName) => {
      if (twenty.uploads.length === 0) moving.personId = OTHER_PERSON_ID;
      return upload(bytes, fileName);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.equal(result.outcome, 'filed');
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, OTHER_PERSON_ID);

    const unlinking = document();
    const gone = fake([unlinking]);
    const goneUpload = gone.dependencies.uploadOriginal;
    gone.dependencies.uploadOriginal = async (bytes, fileName) => {
      unlinking.personId = null;
      return goneUpload(bytes, fileName);
    };
    const unlinked = await quietly(() => fileOntoClient(DOCUMENT_ID, gone.dependencies));
    assert.deepEqual(unlinked.result, { outcome: 'no_client' });
    assert.equal(gone.files.size, 0);
  });

  // CR-2's two races on a quick re-link, B then C: the end state must be the copy on C, the document on C.
  it('ends with the copy on C when a move to B lands after a later run moved it to C', async () => {
    const relinking = document({ personId: OTHER_PERSON_ID });
    const twenty = await filedOn([relinking]);
    const retarget = twenty.dependencies.retargetClientFile;
    let raced = false;
    twenty.dependencies.retargetClientFile = async (fileId, target) => {
      if (!raced) {
        raced = true;
        // the later run: the document goes to C, its copy is moved to C, and that run ends
        relinking.personId = THIRD_PERSON_ID;
        await retarget(fileId, { targetPersonId: THIRD_PERSON_ID, targetCompanyId: null });
      }
      return retarget(fileId, target);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(relinking.personId, THIRD_PERSON_ID);
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, THIRD_PERSON_ID);
    assert.equal(twenty.files.size, 1);
  });

  it('ends with the copy on C when its create clashes with a copy an earlier run made on B', async () => {
    const twenty = fake([document({ personId: THIRD_PERSON_ID })]);
    const create = twenty.dependencies.createClientFile;
    twenty.dependencies.createClientFile = async (file) => {
      // the earlier run, which saw B, made the copy first
      if (!twenty.files.has(file.id)) await create({ ...file, fileId: 'upload-by-the-earlier-run', targetPersonId: OTHER_PERSON_ID });
      return create(file);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, THIRD_PERSON_ID);
    assert.equal(twenty.files.size, 1);
  });

  it('moves the copy it just made when the document was moved during the create', async () => {
    const relinking = document();
    const twenty = fake([relinking]);
    const create = twenty.dependencies.createClientFile;
    twenty.dependencies.createClientFile = async (file) => {
      await create(file);
      relinking.personId = OTHER_PERSON_ID;
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, OTHER_PERSON_ID);
  });

  it('puts the copy back on a client when the document was re-linked during the unlink', async () => {
    const relinking = document({ personId: null });
    const twenty = await filedOn([relinking]);
    const retarget = twenty.dependencies.retargetClientFile;
    twenty.dependencies.retargetClientFile = async (fileId, target) => {
      const written = await retarget(fileId, target);
      if (target.targetPersonId === null) relinking.personId = OTHER_PERSON_ID;
      return written;
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, OTHER_PERSON_ID);
  });

  // #1072, CR-2's probe: filed on A, then linked to B and C at once; the copy stayed on A.
  it('takes its own copy off every client when the document is on a person and a company at once', async () => {
    const both = document({ personId: OTHER_PERSON_ID, companyId: COMPANY_ID });
    const twenty = await filedOn([both]);
    const before = { ...(twenty.files.get(clientFileId(DOCUMENT_ID)) as StoredCopy) };
    const written: unknown[] = [];
    const retarget = twenty.dependencies.retargetClientFile;
    twenty.dependencies.retargetClientFile = async (fileId, target) => {
      written.push({ fileId, target });
      return retarget(fileId, target);
    };
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'unfiled', fileId: clientFileId(DOCUMENT_ID) });
    assert.deepEqual(lines, ['file_onto_client unfiled']);
    // only the two targets of the app's own copy: name, category and file stay as they were
    assert.deepEqual(written, [{ fileId: clientFileId(DOCUMENT_ID), target: { targetPersonId: null, targetCompanyId: null } }]);
    assert.deepEqual(twenty.files.get(clientFileId(DOCUMENT_ID)), { ...before, targetPersonId: null, targetCompanyId: null });
    assert.equal(twenty.files.size, 1);
    assert.equal(twenty.uploads.length, 0);
    for (const call of ['createClientFile', 'clearDeletedClientFile', 'setCategoryIfEmpty', 'refileByFamily', 'renameClientFile']) assert.ok(!twenty.calls.includes(call), call);

    const again = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(again.result, { outcome: 'two_clients' });

    // filed again once the document has a single link, the same copy and no new upload
    both.personId = null;
    const single = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(single.result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetCompanyId, COMPANY_ID);
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, null);
    assert.equal(twenty.uploads.length, 0);
  });

  it('takes a copy a person deleted off its old client too when the document is on two clients, and leaves it deleted', async () => {
    const twenty = await filedOn([document({ companyId: COMPANY_ID })]);
    const copy = twenty.files.get(clientFileId(DOCUMENT_ID));
    if (copy !== undefined) copy.deleted = true;
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'deleted_by_hand', fileId: clientFileId(DOCUMENT_ID) });
    const after = twenty.files.get(clientFileId(DOCUMENT_ID));
    assert.equal(after?.deleted, true);
    assert.equal(after?.targetPersonId, null);
    assert.equal(after?.targetCompanyId, null);
    assert.ok(!twenty.calls.includes('retargetClientFile'));
  });

  it('puts the copy on the one client left when the document dropped a link while it was taken off', async () => {
    const both = document({ companyId: COMPANY_ID });
    const twenty = await filedOn([both]);
    const retarget = twenty.dependencies.retargetClientFile;
    twenty.dependencies.retargetClientFile = async (fileId, target) => {
      const written = await retarget(fileId, target);
      if (target.targetPersonId === null && target.targetCompanyId === null) both.companyId = null;
      return written;
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, PERSON_ID);
  });

  it('keeps the copy off every client when an unlinked document got two links during the unlink', async () => {
    const relinking = document({ personId: null });
    const twenty = await filedOn([relinking]);
    const retarget = twenty.dependencies.retargetClientFile;
    twenty.dependencies.retargetClientFile = async (fileId, target) => {
      const written = await retarget(fileId, target);
      Object.assign(relinking, { personId: OTHER_PERSON_ID, companyId: COMPANY_ID });
      return written;
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'two_clients' });
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, null);
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetCompanyId, null);
  });

  it('uploads nothing for the old client when the document moved while the original was read', async () => {
    const relinking = document();
    const twenty = fake([relinking]);
    const read = twenty.dependencies.readOriginal;
    twenty.dependencies.readOriginal = async (url) => {
      if (relinking.personId === PERSON_ID) relinking.personId = OTHER_PERSON_ID;
      return read(url);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.equal(result.outcome, 'filed');
    assert.equal(twenty.uploads.length, 1, 'no upload left behind for the old client');
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, OTHER_PERSON_ID);
  });

  it('stops after a few decisions when the link keeps changing', async () => {
    const flapping = document();
    const twenty = fake([flapping]);
    const upload = twenty.dependencies.uploadOriginal;
    twenty.dependencies.uploadOriginal = async (bytes, fileName) => {
      flapping.personId = flapping.personId === PERSON_ID ? OTHER_PERSON_ID : PERSON_ID;
      return upload(bytes, fileName);
    };
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'link_unsettled' });
    assert.deepEqual(lines, ['file_onto_client link_unsettled']);
    assert.equal(twenty.files.size, 0);
  });

  it('uploads nothing when another run filed the copy while this one read the original', async () => {
    const twenty = fake();
    const read = twenty.dependencies.readOriginal;
    twenty.dependencies.readOriginal = async (url) => {
      twenty.files.set(clientFileId(DOCUMENT_ID), {
        id: clientFileId(DOCUMENT_ID),
        name: 'return-2024.pdf',
        fileId: 'upload-by-the-other-run',
        categoryId: TAX?.id ?? null,
        categoryFromLabel: null,
        targetPersonId: PERSON_ID,
        targetCompanyId: null,
        deleted: false,
        label: 'return-2024.pdf',
        storedFileId: 'upload-by-the-other-run',
        nameFromApp: 'return-2024.pdf',
      });
      return read(url);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'kept', fileId: clientFileId(DOCUMENT_ID) });
    assert.equal(twenty.uploads.length, 0);
  });

  it('never carries a SIN in a stored file name onto the copy or its upload', async () => {
    const twenty = fake([document({ files: [{ url: '/file/files-field/original', label: SAMPLE_NAME }] })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.equal(twenty.uploads[0]?.fileName, 'Document.pdf');
    assert.equal(twenty.files.get(clientFileId(DOCUMENT_ID))?.name, 'Document.pdf');
    assert.ok(twenty.uploads.every(({ fileName }) => !/\d{3}\D?\d{3}\D?\d{3}/.test(fileName)));
  });

  const NOTHING: [string, ClientFileDocument[], string][] = [
    ['a document with no client', [document({ personId: null })], 'no_client'],
    ['a document on both a person and a company', [document({ companyId: COMPANY_ID })], 'two_clients'],
    ['a document with no stored file', [document({ files: [] })], 'no_file'],
    ['a document with two stored files', [document({ files: [document().files[0], document().files[0]] })], 'no_file'],
    ['a document that is gone', [], 'not_found'],
  ];
  for (const [name, documents, outcome] of NOTHING) {
    it(`files nothing for ${name}`, async () => {
      const twenty = fake(documents);
      const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      assert.deepEqual(result, { outcome });
      assert.equal(twenty.files.size, 0);
      assert.equal(twenty.uploads.length, 0);
    });
  }

  it('falls back to a plain name for a file stored with none', async () => {
    const twenty = fake([document({ files: [{ url: '/file/files-field/original', label: ' ' }] })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.equal(twenty.uploads[0]?.fileName, 'Document');
  });

  it('leaves a copy Uncategorised when its fixed category was deleted, and never makes another', async () => {
    const twenty = fake([document()], { categories: [[TAX?.id ?? '', { deleted: true }]] });
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'filed', fileId: clientFileId(DOCUMENT_ID), categoryId: null });
  });

  // never blocks or undoes an attach: a failure logs a code and the error's class, and nothing else
  const STEPS: [keyof FileOntoClientDependencies, string][] = [
    ['loadDocument', 'load'],
    ['findClientFile', 'find'],
    ['ensureCategory', 'category'],
    ['readOriginal', 'read'],
    ['uploadOriginal', 'upload'],
  ];
  // a move fails on a document already filed on another client
  it('logs only the step and the error class when the move fails, and throws nothing', async () => {
    const twenty = await filedOn([document({ personId: OTHER_PERSON_ID })]);
    twenty.dependencies.retargetClientFile = async () => {
      throw new RangeError('Jane Example');
    };
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'failed', step: 'move' });
    assert.deepEqual(lines, ['file_onto_client failed move RangeError']);
  });
  for (const [dependency, step] of STEPS) {
    it(`logs only the step and the error class when ${dependency} fails, and throws nothing`, async () => {
      const secret = 'Jane Example, return-2024.pdf';
      const twenty = fake([document()], { fail: { [dependency]: new RangeError(secret) } });
      const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      assert.deepEqual(result, { outcome: 'failed', step });
      assert.deepEqual(lines, [`file_onto_client failed ${step} RangeError`]);
      assert.equal(twenty.files.size, 0);
    });
  }

  it('is safe to run again after a failure', async () => {
    const twenty = fake([document()], { fail: { uploadOriginal: new Error('down') } });
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    const healed = fake();
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, healed.dependencies));
    assert.equal(result.outcome, 'filed');
    assert.equal(healed.files.size, 1);
  });

  it('has no way to write the document, so its link always stands', () => {
    const twenty = fake();
    assert.deepEqual(Object.keys(twenty.dependencies).sort(), [
      'clearDeletedClientFile',
      'createClientFile',
      'ensureCategory',
      'findClientFile',
      'loadDocument',
      'readOriginal',
      'refileByFamily',
      'renameClientFile',
      'retargetClientFile',
      'setCategoryIfEmpty',
      'uploadOriginal',
    ]);
  });

  it('only ever asks for a fixed category', async () => {
    for (const family of [...DOCUMENT_FAMILIES, 'SOMETHING_NEW']) {
      const asked: string[] = [];
      const twenty = fake([document({ documentFamily: family })]);
      const ensure = twenty.dependencies.ensureCategory;
      twenty.dependencies.ensureCategory = async (category) => {
        asked.push(category.id);
        return ensure(category);
      };
      await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      for (const id of asked) assert.ok(DOCUMENT_CATEGORIES.some((category) => category.id === id), id);
    }
  });

  it('names no family in its wiring: the category comes from the map alone', () => {
    for (const file of ['../file-onto-client.ts', '../twenty-file-onto-client.ts', '../entries.ts', '../../logic-functions/file-onto-client-on-update.ts']) {
      const text = readFileSync(new URL(file, import.meta.url), 'utf8');
      for (const family of DOCUMENT_FAMILIES) assert.doesNotMatch(text, new RegExp(`['"]${family}['"]`), `${file} names ${family}`);
    }
  });
});

describe('the copy’s name: the document’s title once it has one', () => {
  const COPY = clientFileId(DOCUMENT_ID);
  const screened = { url: '/file/files-field/original', label: SAMPLE_NAME };

  const filedWithoutTitle = async (overrides: Partial<ClientFileDocument> = {}): Promise<StoredCopy> => {
    const first = fake([document(overrides)]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, first.dependencies));
    const copy = first.files.get(COPY);
    assert.ok(copy !== undefined);
    return { ...copy };
  };

  const runOn = async (copy: StoredCopy, documents: ClientFileDocument[]) => {
    const twenty = fake(documents);
    twenty.files.set(COPY, copy);
    const run = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    return { twenty, ...run, copy: twenty.files.get(COPY) };
  };

  // Control: name the copy by clientFileNameFor(null, ...) at the create and this goes red.
  it('names a new copy by the title, with the stored file’s extension, the screened name too', async () => {
    for (const files of [document().files, [screened]]) {
      const twenty = fake([document({ title: 'T1 2024', files })]);
      await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      const copy = twenty.files.get(COPY);
      assert.deepEqual([copy?.name, copy?.label, copy?.nameFromApp], ['T1 2024.pdf', 'T1 2024.pdf', 'T1 2024.pdf']);
      assert.equal(twenty.uploads[0]?.fileName, 'T1 2024.pdf');
    }
    const notice = fake([document({ documentFamily: 'NOA', title: 'Notice of assessment 2023', files: [{ url: '/file/n', label: 'scan.PDF' }] })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, notice.dependencies));
    assert.equal(notice.files.get(COPY)?.name, 'Notice of assessment 2023.PDF');
    const bare = fake([document({ title: 'T1 2024', files: [{ url: '/file/b', label: ' ' }] })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, bare.dependencies));
    assert.equal(bare.files.get(COPY)?.name, 'T1 2024');
  });

  // Control: drop the blank-title check in clientFileNameFor and the blank titles name it ".pdf".
  it('keeps today’s screened name exactly while there is no title', async () => {
    for (const title of [null, '', '   ']) {
      const twenty = fake([document({ title, files: [screened] })]);
      await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      assert.equal(twenty.files.get(COPY)?.name, 'Document.pdf', String(title));
      const plain = fake([document({ title })]);
      await quietly(() => fileOntoClient(DOCUMENT_ID, plain.dependencies));
      assert.equal(plain.files.get(COPY)?.name, 'return-2024.pdf', String(title));
    }
  });

  // Control: name the copy by the title without storedFileName and this goes red.
  it('screens a title too, so no name the app gives can carry a SIN', async () => {
    const twenty = fake([document({ title: SAMPLE_NAME.replace('.pdf', '') })]);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.equal(twenty.files.get(COPY)?.name, 'Document.pdf');
    assert.equal(twenty.uploads[0]?.fileName, 'Document.pdf');
  });

  // Control: drop the rename step from decideOnce and this goes red.
  it('renames the app’s own copy when the title comes later, and again when its year is approved', async () => {
    const screenedCopy = await filedWithoutTitle({ files: [screened] });
    assert.equal(screenedCopy.name, 'Document.pdf');
    const words = await runOn(screenedCopy, [document({ title: 'T1', files: [screened] })]);
    assert.deepEqual(words.result, { outcome: 'kept', fileId: COPY, renamed: true });
    assert.deepEqual(words.lines, ['file_onto_client kept renamed']);
    assert.deepEqual([words.copy?.name, words.copy?.label, words.copy?.nameFromApp], ['T1.pdf', 'T1.pdf', 'T1.pdf']);
    assert.equal(words.twenty.uploads.length, 0, 'renamed in place, never copied again');

    const year = await runOn({ ...(words.copy as StoredCopy) }, [document({ title: 'T1 2024', files: [screened] })]);
    assert.equal(year.result.renamed, true);
    assert.equal(year.copy?.name, 'T1 2024.pdf');
    assert.equal(year.copy?.storedFileId, screenedCopy.storedFileId, 'the same stored file');

    const again = await runOn({ ...(year.copy as StoredCopy) }, [document({ title: 'T1 2024', files: [screened] })]);
    assert.deepEqual(again.result, { outcome: 'kept', fileId: COPY });
    assert.ok(!again.twenty.calls.includes('renameClientFile'));
  });

  it('gives a copy back its stored name when its title goes', async () => {
    const titled = await runOn(await filedWithoutTitle(), [document({ title: 'T1 2024' })]);
    const cleared = await runOn({ ...(titled.copy as StoredCopy) }, [document({ title: null })]);
    assert.equal(cleared.result.renamed, true);
    assert.equal(cleared.copy?.name, 'return-2024.pdf');
  });

  // Control: drop the name and label checks in renameIfTheAppsName and this goes red.
  it('never renames a copy a person renamed, by its name or its file’s label', async () => {
    const copy = await filedWithoutTitle();
    for (const byHand of [
      { name: 'Example client 2024 final.pdf', label: 'Example client 2024 final.pdf' },
      { name: copy.name, label: 'Example client 2024 final.pdf' },
      { name: 'Example client 2024 final.pdf', label: copy.label },
    ]) {
      const run = await runOn({ ...copy, ...byHand }, [document({ title: 'T1 2024' })]);
      assert.deepEqual(run.result, { outcome: 'kept', fileId: COPY });
      assert.deepEqual([run.copy?.name, run.copy?.label], [byHand.name, byHand.label]);
      assert.ok(!run.twenty.calls.includes('renameClientFile'));
    }
  });

  // Control: take the from-name match out of the fake's (and Twenty's) rename and this goes red.
  it('keeps a person’s rename made between its look and its write', async () => {
    const twenty = fake([document({ title: 'T1 2024' })]);
    twenty.files.set(COPY, await filedWithoutTitle());
    const rename = twenty.dependencies.renameClientFile;
    twenty.dependencies.renameClientFile = async (fileId, change) => {
      Object.assign(twenty.files.get(fileId) as StoredCopy, { name: 'Renamed by hand.pdf', label: 'Renamed by hand.pdf' });
      return rename(fileId, change);
    };
    const { result } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'kept', fileId: COPY });
    assert.equal(twenty.files.get(COPY)?.name, 'Renamed by hand.pdf');
  });

  // Control (CR-1 K9 on #1096): skip the name or label check when nameFromApp is null and this goes red.
  it('never renames an older copy a person renamed, by its name or its file’s label', async () => {
    const old = { ...(await filedWithoutTitle({ files: [screened] })), nameFromApp: null };
    for (const byHand of [
      { name: 'Example client T1.pdf', label: 'Example client T1.pdf' },
      { name: old.name, label: 'Example client T1.pdf' },
      { name: 'Example client T1.pdf', label: old.label },
    ]) {
      const run = await runOn({ ...old, ...byHand }, [document({ title: 'T1 2024', files: [screened] })]);
      assert.deepEqual(run.result, { outcome: 'kept', fileId: COPY });
      assert.deepEqual([run.copy?.name, run.copy?.label], [byHand.name, byHand.label]);
      assert.ok(!run.twenty.calls.includes('renameClientFile'));
    }
  });

  // Control: use nameFromApp alone (no fallback to the stored name) and the old copy stays "Document.pdf".
  it('renames a copy made before the app kept its name only while it has the stored name', async () => {
    const old = { ...(await filedWithoutTitle({ files: [screened] })), nameFromApp: null };
    const renamed = await runOn(old, [document({ title: 'T1 2024', files: [screened] })]);
    assert.equal(renamed.copy?.name, 'T1 2024.pdf');
    assert.equal(renamed.copy?.nameFromApp, 'T1 2024.pdf');

    const byHand = await runOn({ ...old, name: 'Example client T1.pdf', label: 'Example client T1.pdf' }, [document({ title: 'T1 2024', files: [screened] })]);
    assert.equal(byHand.copy?.name, 'Example client T1.pdf');
    assert.ok(!byHand.twenty.calls.includes('renameClientFile'));
  });

  it('never renames a deleted copy, nor one that holds no single file', async () => {
    const copy = await filedWithoutTitle();
    const deleted = await runOn({ ...copy, deleted: true }, [document({ title: 'T1 2024' })]);
    assert.deepEqual(deleted.result, { outcome: 'deleted_by_hand', fileId: COPY });
    assert.equal(deleted.copy?.name, 'return-2024.pdf');
    const noFile = await runOn({ ...copy, storedFileId: null }, [document({ title: 'T1 2024' })]);
    assert.equal(noFile.copy?.name, 'return-2024.pdf');
    assert.ok(!deleted.twenty.calls.includes('renameClientFile') && !noFile.twenty.calls.includes('renameClientFile'));
  });

  it('renames a copy in the same run that moves it, sets its category or takes it off', async () => {
    const copy = await filedWithoutTitle();
    const moved = await runOn({ ...copy }, [document({ title: 'T1 2024', personId: OTHER_PERSON_ID })]);
    assert.deepEqual(moved.result, { outcome: 'moved_client', fileId: COPY, renamed: true });
    assert.deepEqual([moved.copy?.name, moved.copy?.targetPersonId], ['T1 2024.pdf', OTHER_PERSON_ID]);

    const uncategorised = await filedWithoutTitle({ documentFamily: 'UNKNOWN' });
    const categorised = await runOn(uncategorised, [document({ documentFamily: 'NOA', title: 'Notice of assessment 2023' })]);
    assert.deepEqual(categorised.result, { outcome: 'category_set', fileId: COPY, categoryId: TAX?.id, renamed: true });
    assert.deepEqual(categorised.lines, ['file_onto_client category_set category:tax renamed']);

    const unlinked = await runOn({ ...copy }, [document({ title: 'T1 2024', personId: null })]);
    assert.deepEqual(unlinked.result, { outcome: 'unfiled', fileId: COPY, renamed: true });
  });

  const failingRename = (twenty: ReturnType<typeof fake>) => {
    twenty.dependencies.renameClientFile = async () => {
      throw new RangeError('Jane Example T1 2024.pdf');
    };
  };

  it('says the rename failed, by its error class only, and throws nothing', async () => {
    const twenty = fake([document({ title: 'T1 2024' })]);
    twenty.files.set(COPY, await filedWithoutTitle());
    failingRename(twenty);
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'kept', fileId: COPY, renameFailed: true });
    assert.deepEqual(lines, ['file_onto_client kept rename_failed RangeError']);
    assert.equal(twenty.files.get(COPY)?.name, 'return-2024.pdf');
  });

  // Control: let a failed rename stop the run (rethrow it in renameWithoutStopping) and this goes red.
  it('still moves or takes off the copy when its rename keeps failing', async () => {
    const copy = await filedWithoutTitle();
    for (const [personId, outcome] of [[OTHER_PERSON_ID, 'moved_client'], [null, 'unfiled']] as const) {
      const twenty = fake([document({ title: 'T1 2024', personId })]);
      twenty.files.set(COPY, { ...copy });
      failingRename(twenty);
      const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
      assert.deepEqual(result, { outcome, fileId: COPY, renameFailed: true });
      assert.deepEqual(lines, [`file_onto_client ${outcome} rename_failed RangeError`]);
      assert.equal(twenty.files.get(COPY)?.targetPersonId, personId, 'off the old client');
      assert.equal(twenty.files.get(COPY)?.name, 'return-2024.pdf', 'the name waits for the next run');
    }
  });

  it('reports the rename as done once a later decision of the same run gets it through', async () => {
    const documents = [document({ title: 'T1 2024', personId: OTHER_PERSON_ID })];
    const twenty = fake(documents);
    twenty.files.set(COPY, await filedWithoutTitle());
    const rename = twenty.dependencies.renameClientFile;
    let tries = 0;
    twenty.dependencies.renameClientFile = async (fileId, change) => {
      tries += 1;
      if (tries > 1) return rename(fileId, change);
      // the first decision's rename fails, and the link moves back before its move is checked
      documents[0] = document({ title: 'T1 2024' });
      throw new RangeError('first try');
    };
    const { result, lines } = await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'moved_client', fileId: COPY, renamed: true });
    assert.deepEqual(lines, ['file_onto_client moved_client renamed']);
    assert.deepEqual([twenty.files.get(COPY)?.name, twenty.files.get(COPY)?.targetPersonId], ['T1 2024.pdf', PERSON_ID]);
  });

  it('gives two copies with one title on one client the same shown name, each its own id', async () => {
    const SECOND_ID = '0d0c0000-0000-4000-8000-000000000002';
    const documents = [document({ title: 'T1 2024' }), document({ id: SECOND_ID, title: 'T1 2024' })];
    const twenty = fake(documents);
    await quietly(() => fileOntoClient(DOCUMENT_ID, twenty.dependencies));
    await quietly(() => fileOntoClient(SECOND_ID, twenty.dependencies));
    assert.equal(twenty.files.size, 2);
    assert.notEqual(clientFileId(DOCUMENT_ID), clientFileId(SECOND_ID));
    assert.deepEqual(
      [twenty.files.get(clientFileId(DOCUMENT_ID))?.name, twenty.files.get(clientFileId(SECOND_ID))?.name],
      ['T1 2024.pdf', 'T1 2024.pdf'],
    );
    assert.deepEqual(
      [twenty.files.get(clientFileId(DOCUMENT_ID))?.targetPersonId, twenty.files.get(clientFileId(SECOND_ID))?.targetPersonId],
      [PERSON_ID, PERSON_ID],
    );
  });
});

describe('the copy’s id (#676)', () => {
  it('is a version 5 id from the app’s namespace and the document id', () => {
    // made by the node:crypto version this replaced: copies already filed keep their ids
    assert.equal(clientFileId(DOCUMENT_ID), '97b50e98-8201-58f0-8fbb-5db0d2858545');
    assert.equal(clientFileId(PERSON_ID), 'e1556f40-7e4a-5c3e-b3d3-d979cdcadc4c');
    assert.match(clientFileId(DOCUMENT_ID), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('is the same for one document and differs between two', () => {
    assert.equal(clientFileId(DOCUMENT_ID), clientFileId(DOCUMENT_ID));
    assert.notEqual(clientFileId(DOCUMENT_ID), clientFileId(PERSON_ID));
  });
});
