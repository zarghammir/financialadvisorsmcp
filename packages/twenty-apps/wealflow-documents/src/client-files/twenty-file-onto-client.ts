import { asRecord, type Client, nodesOf, textOrNull, updatedRows } from '../company/twenty-company-dependencies.ts';
import { readIntakeLimits } from '../intake/intake-limits.ts';
import { readStoredFile } from '../sin-gate/gate.ts';
import { type FileOntoClientDependencies } from './file-onto-client.ts';

// twenty-shared STANDARD_OBJECT_FIELDS.attachment.file: an uploaded file is bound to the field it was
// uploaded for, so the copy is uploaded for the attachment's own file field.
export const ATTACHMENT_FILE_FIELD_ID = '20202020-15db-460e-8166-c7b5d87ad4be';

export type Uploader = {
  uploadFile: (input: { fileBuffer: Uint8Array; filename: string; fieldMetadataUniversalIdentifier: string }) => Promise<{ id: string }>;
};

// A filter on deletedAt makes Twenty include soft-deleted rows.
const withDeleted = (id: string) => ({ and: [{ id: { eq: id } }, { or: [{ deletedAt: { is: 'NULL' } }, { deletedAt: { is: 'NOT_NULL' } }] }] });

const CATEGORY_NAME_MATCHES = 50;

// ilike treats % and _ as wildcards; a name is matched as its own text.
const likeText = (name: string) => name.trim().replace(/[\\%_]/g, (character) => `\\${character}`);

const sameCategoryName = (name: unknown, wanted: string) => typeof name === 'string' && name.trim().toLowerCase() === wanted.trim().toLowerCase();

// Requests are cast through `never`: the generated client may predate the app's category field.
export const fileOntoClientDependenciesWith = (
  client: Client,
  uploader: Uploader,
  maxFileBytes: number = readIntakeLimits(process.env).maxFileBytes,
): FileOntoClientDependencies => ({
  loadDocument: async (documentId) => {
    const answer = await client.query({
      extractedDocuments: {
        __args: { filter: { id: { eq: documentId } }, first: 1 },
        edges: {
          node: { id: true, documentFamily: true, classifierLabel: true, familyReason: true, personId: true, companyId: true, title: true, attachment: { label: true, url: true } },
        },
      },
    } as never);
    const [node] = nodesOf(answer, 'extractedDocuments');
    if (node === undefined || typeof node.id !== 'string') return undefined;
    const files = Array.isArray(node.attachment) ? node.attachment.map(asRecord) : [];
    return {
      id: node.id,
      documentFamily: textOrNull(node.documentFamily),
      classifierLabel: textOrNull(node.classifierLabel),
      familyReason: textOrNull(node.familyReason),
      personId: textOrNull(node.personId),
      companyId: textOrNull(node.companyId),
      title: textOrNull(node.title),
      files: files.map((file) => ({ url: typeof file.url === 'string' ? file.url : '', label: typeof file.label === 'string' ? file.label : '' })),
    };
  },
  findClientFile: async (fileId) => {
    const answer = await client.query({
      attachments: {
        __args: { filter: withDeleted(fileId), first: 1 },
        edges: {
          node: {
            id: true,
            categoryId: true,
            categoryFromLabel: true,
            targetPersonId: true,
            targetCompanyId: true,
            deletedAt: true,
            name: true,
            nameFromApp: true,
            file: { fileId: true, label: true },
          },
        },
      },
    } as never);
    const [node] = nodesOf(answer, 'attachments');
    if (node === undefined) return undefined;
    // a copy holds exactly one file; anything else is never renamed
    const stored = Array.isArray(node.file) && node.file.length === 1 ? asRecord(node.file[0]) : {};
    return {
      categoryId: textOrNull(node.categoryId),
      categoryFromLabel: textOrNull(node.categoryFromLabel),
      targetPersonId: textOrNull(node.targetPersonId),
      targetCompanyId: textOrNull(node.targetCompanyId),
      deleted: textOrNull(node.deletedAt) !== null,
      name: typeof node.name === 'string' ? node.name : null,
      label: typeof stored.label === 'string' ? stored.label : null,
      storedFileId: textOrNull(stored.fileId),
      nameFromApp: typeof node.nameFromApp === 'string' ? node.nameFromApp : null,
    };
  },
  ensureCategory: async (category) => {
    const findById = async () => {
      const answer = await client.query({
        documentCategories: {
          __args: { filter: withDeleted(category.id), first: 1 },
          edges: { node: { id: true, deletedAt: true } },
        },
      } as never);
      return nodesOf(answer, 'documentCategories')[0];
    };
    // A category a person made with the same name is used, not doubled (CR-2 on #1076). One that was
    // deleted by hand is respected as the fixed one is: no category, and none made.
    const findByName = async (): Promise<string | null | undefined> => {
      const answer = await client.query({
        documentCategories: {
          __args: {
            filter: { and: [{ name: { ilike: `%${likeText(category.name)}%` } }, { or: [{ deletedAt: { is: 'NULL' } }, { deletedAt: { is: 'NOT_NULL' } }] }] },
            orderBy: [{ position: 'AscNullsLast' }, { id: 'AscNullsLast' }],
            first: CATEGORY_NAME_MATCHES,
          },
          edges: { node: { id: true, name: true, deletedAt: true } },
        },
      } as never);
      // same name: the same words, ignoring case and the spaces around them
      const same = nodesOf(answer, 'documentCategories').filter((node) => typeof node.id === 'string' && sameCategoryName(node.name, category.name));
      const standing = same.find((node) => textOrNull(node.deletedAt) === null);
      if (standing !== undefined) return standing.id as string;
      return same.length > 0 ? null : undefined;
    };
    const find = async (): Promise<string | null | undefined> => {
      const byId = await findById();
      if (byId !== undefined) return textOrNull(byId.deletedAt) === null ? category.id : null;
      return findByName();
    };
    const found = await find();
    if (found !== undefined) return found;
    try {
      // the same fixed id, name and position the Files tab makes
      await client.mutation({
        createDocumentCategory: { __args: { data: { id: category.id, name: category.name, position: category.position } }, id: true },
      } as never);
      return category.id;
    } catch (error) {
      // the Files tab or a person may have made it at the same moment
      const again = await find();
      if (again === undefined) throw error;
      return again;
    }
  },
  setCategoryIfEmpty: async (fileId, categoryId, categoryFromLabel) => {
    const answer = await client.mutation({
      updateAttachments: {
        __args: { filter: { and: [{ id: { eq: fileId } }, { categoryId: { is: 'NULL' } }] }, data: { categoryId, categoryFromLabel } },
        id: true,
      },
    } as never);
    return updatedRows(answer, 'updateAttachments') === 1;
  },
  refileByFamily: async (fileId, fromCategoryId, toCategoryId) => {
    // matched on both, so a person's move in between is never undone
    const answer = await client.mutation({
      updateAttachments: {
        __args: {
          filter: {
            and: [{ id: { eq: fileId } }, { categoryId: { eq: fromCategoryId } }, { categoryFromLabel: { eq: fromCategoryId } }, { deletedAt: { is: 'NULL' } }],
          },
          data: { categoryId: toCategoryId, categoryFromLabel: null },
        },
        id: true,
      },
    } as never);
    return updatedRows(answer, 'updateAttachments') === 1;
  },
  retargetClientFile: async (fileId, target) => {
    // both targets written, so the old one is cleared; a deleted copy is never matched
    const answer = await client.mutation({
      updateAttachments: {
        __args: {
          filter: { and: [{ id: { eq: fileId } }, { deletedAt: { is: 'NULL' } }] },
          data: { targetPersonId: target.targetPersonId, targetCompanyId: target.targetCompanyId },
        },
        id: true,
      },
    } as never);
    return updatedRows(answer, 'updateAttachments') === 1;
  },
  clearDeletedClientFile: async (fileId) => {
    // only the two targets, only on the app's own copy, only while it is deleted
    const answer = await client.mutation({
      updateAttachments: {
        __args: {
          filter: { and: [{ id: { eq: fileId } }, { deletedAt: { is: 'NOT_NULL' } }] },
          data: { targetPersonId: null, targetCompanyId: null },
        },
        id: true,
      },
    } as never);
    return updatedRows(answer, 'updateAttachments') === 1;
  },
  renameClientFile: async (fileId, { from, to, storedFileId }) => {
    // matched on the name the app gave, so a person's rename in between is never undone; the file's
    // label is the name the Files tab shows, written as its own rename writes it
    const answer = await client.mutation({
      updateAttachments: {
        __args: {
          filter: { and: [{ id: { eq: fileId } }, { name: { eq: from } }, { deletedAt: { is: 'NULL' } }] },
          data: { name: to, nameFromApp: to, file: [{ fileId: storedFileId, label: to }] },
        },
        id: true,
      },
    } as never);
    return updatedRows(answer, 'updateAttachments') === 1;
  },
  readOriginal: async (url) => {
    const file = await readStoredFile(url, maxFileBytes);
    if (file.sizeInBytes !== file.head.length) throw new Error('the stored file was not read whole');
    return file.head;
  },
  uploadOriginal: async (bytes, fileName) => {
    const uploaded = await uploader.uploadFile({ fileBuffer: bytes, filename: fileName, fieldMetadataUniversalIdentifier: ATTACHMENT_FILE_FIELD_ID });
    return { fileId: uploaded.id };
  },
  createClientFile: async (file) => {
    await client.mutation({
      createAttachment: {
        __args: {
          data: {
            id: file.id,
            name: file.name,
            nameFromApp: file.name,
            file: [{ fileId: file.fileId, label: file.name }],
            ...(file.targetPersonId !== null ? { targetPersonId: file.targetPersonId } : {}),
            ...(file.targetCompanyId !== null ? { targetCompanyId: file.targetCompanyId } : {}),
            ...(file.categoryId !== null ? { categoryId: file.categoryId } : {}),
            ...(file.categoryFromLabel !== null ? { categoryFromLabel: file.categoryFromLabel } : {}),
          },
        },
        id: true,
      },
    } as never);
  },
});
