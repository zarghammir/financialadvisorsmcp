export type VirusScanResult = 'clean' | 'infected' | 'not_scanned';

export type StoredFileReference = { documentId: string; fileId: string };

export type VirusScanner = (file: StoredFileReference) => Promise<VirusScanResult>;

// Scanner choice is out of scope for #514; this records that nothing scanned the file.
export const NO_VIRUS_SCANNER: VirusScanner = async () => 'not_scanned';
