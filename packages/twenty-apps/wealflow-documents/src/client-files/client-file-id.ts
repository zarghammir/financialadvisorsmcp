import { v5 } from 'uuid';

// #676: the app's own namespace for the copy of a document filed on its client. A name-based id
// (RFC 4122 version 5) can never be one Twenty makes (version 4), and one document always gives the
// same id, so a second run's create clashes instead of filing a second copy. The Find page works
// out the same id in the browser to read the copy's category.
export const CLIENT_FILE_NAMESPACE = 'b676e001-7f3a-4c2d-8e1f-676000000001';

export const clientFileId = (documentId: string): string => v5(`client-file:${documentId}`, CLIENT_FILE_NAMESPACE);
