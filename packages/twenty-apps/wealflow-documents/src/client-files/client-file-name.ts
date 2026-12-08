import { fileExtensionOf, storedFileName } from '../upload/stored-file-name.ts';

// The name the app gives its copy: the document's title once one is written ("T1 2024.pdf"),
// else the stored file's own name. Both pass the same screen, so neither can carry a SIN.
export const clientFileNameFor = (title: string | null, originalLabel: string): string => {
  const label = originalLabel.trim() === '' ? 'Document' : originalLabel;
  const words = title?.trim() ?? '';
  return storedFileName(words === '' ? label : `${words}${fileExtensionOf(label)}`);
};
