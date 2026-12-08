// Defaults are WealFlow main's (apps/api/wealflow/intake/validate.py, Limits).
export const INTAKE_LIMIT_DEFAULTS = {
  maxFileBytes: 50 * 1024 * 1024,
  maxFilesPerWindow: 10,
  filesWindowSeconds: 60,
  maxPdfPages: 300,
  maxImagePixels: 50_000_000,
} as const;

export type IntakeLimits = {
  -readonly [LimitName in keyof typeof INTAKE_LIMIT_DEFAULTS]: number;
};

export const INTAKE_LIMIT_VARIABLE_NAMES: Record<keyof IntakeLimits, string> = {
  maxFileBytes: 'INTAKE_MAX_FILE_BYTES',
  maxFilesPerWindow: 'INTAKE_MAX_FILES_PER_WINDOW',
  filesWindowSeconds: 'INTAKE_FILES_WINDOW_SECONDS',
  maxPdfPages: 'INTAKE_MAX_PDF_PAGES',
  maxImagePixels: 'INTAKE_MAX_IMAGE_PIXELS',
};

const LIMIT_VARIABLE_DETAILS: Record<
  keyof IntakeLimits,
  { universalIdentifier: string; label: string; description: string }
> = {
  maxFileBytes: {
    universalIdentifier: 'b514d001-7f3a-4c2d-8e1f-514000000301',
    label: 'Largest file (bytes)',
    description: 'A bigger file is stored as rejected and never processed.',
  },
  maxFilesPerWindow: {
    universalIdentifier: 'b514d002-7f3a-4c2d-8e1f-514000000302',
    label: 'Files per person per window',
    description: 'Files past this number within the window are stored as rejected.',
  },
  filesWindowSeconds: {
    universalIdentifier: 'b514d003-7f3a-4c2d-8e1f-514000000303',
    label: 'Window for the file count (seconds)',
    description: 'How far back the per-person file count looks.',
  },
  maxPdfPages: {
    universalIdentifier: 'b514d004-7f3a-4c2d-8e1f-514000000304',
    label: 'Most pages in a PDF',
    description: 'A longer PDF is rejected before any paid step.',
  },
  maxImagePixels: {
    universalIdentifier: 'b514d005-7f3a-4c2d-8e1f-514000000305',
    label: 'Largest picture (pixels)',
    description: 'A bigger picture is stored as rejected and never processed.',
  },
};

// WORKSPACE scope on purpose: a USER-scoped value would let each person raise their own limits,
// because a person's value overrides the workspace value in a logic function's environment.
// The SDK's NUMBER enum is passed in so these tests run without the SDK installed.
export const buildIntakeApplicationVariables = <TNumberType>(numberType: TNumberType) =>
  Object.fromEntries(
    (Object.keys(INTAKE_LIMIT_DEFAULTS) as (keyof IntakeLimits)[]).map((limitName) => [
      INTAKE_LIMIT_VARIABLE_NAMES[limitName],
      {
        ...LIMIT_VARIABLE_DETAILS[limitName],
        type: numberType,
        scope: 'WORKSPACE' as const,
        isSecret: false as const,
        value: INTAKE_LIMIT_DEFAULTS[limitName],
      },
    ]),
  );

const parsePositiveInteger = (value: string | undefined): number | undefined => {
  if (value === undefined || !/^[1-9][0-9]{0,14}$/.test(value.trim())) {
    return undefined;
  }
  return Number(value.trim());
};

// An unset or malformed value falls back to the default rather than to "no limit".
export const readIntakeLimits = (
  environment: Record<string, string | undefined>,
): IntakeLimits => {
  const limits = { ...INTAKE_LIMIT_DEFAULTS } as IntakeLimits;
  for (const limitName of Object.keys(INTAKE_LIMIT_DEFAULTS) as (keyof IntakeLimits)[]) {
    const configured = parsePositiveInteger(
      environment[INTAKE_LIMIT_VARIABLE_NAMES[limitName]],
    );
    if (configured !== undefined) {
      limits[limitName] = configured;
    }
  }
  return limits;
};
