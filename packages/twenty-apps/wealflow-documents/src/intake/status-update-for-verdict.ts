import { type StoredFileVerdict } from './check-stored-file.ts';

export type DocumentStatusFields = { status: string | null; failureReason: string | null };

export type DocumentStatusUpdate = { status: 'REJECTED' | 'UPLOADED'; failureReason: string | null };

// Undefined when the record already shows the verdict. Writing only on a change is what ends the
// loop: this write fires the update trigger again, which then finds nothing to change.
export const statusUpdateForVerdict = (
  current: DocumentStatusFields,
  verdict: StoredFileVerdict,
): DocumentStatusUpdate | undefined => {
  if (!verdict.accepted) {
    return current.status === 'REJECTED' && current.failureReason === verdict.message
      ? undefined
      : { status: 'REJECTED', failureReason: verdict.message };
  }
  // A good file replacing a rejected one starts over; any other status belongs to the pipeline.
  return current.status === 'REJECTED' ? { status: 'UPLOADED', failureReason: null } : undefined;
};
