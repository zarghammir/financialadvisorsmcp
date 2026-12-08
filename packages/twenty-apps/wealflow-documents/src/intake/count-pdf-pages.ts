import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

// Twenty bundles each function into one file, so pdf.js can't load its worker from beside
// itself. A worker on globalThis is used first, so it runs in this thread.
(globalThis as { pdfjsWorker?: typeof pdfjsWorker }).pdfjsWorker = pdfjsWorker;

// Only the page tree is read: no eval (CVE-2024-4367), no fonts, no rendering.
export const countPdfPages = async (pdfBytes: Uint8Array): Promise<number> => {
  const loadingTask = getDocument({
    data: new Uint8Array(pdfBytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
  });
  try {
    const pdfDocument = await loadingTask.promise;
    return pdfDocument.numPages;
  } finally {
    await loadingTask.destroy();
  }
};
