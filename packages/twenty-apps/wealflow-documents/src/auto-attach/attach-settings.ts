// #987: the automatic attach is one engine (attach-engine.ts) and one settings line per document family.
// A new family is a new line here, switched off until it is ruled; a new kind of record (a company)
// is one subject adapter in entries.ts. No Node import: the screen reads this file too.

export type AttachSubject = 'PERSON' | 'COMPANY';

// Who put the document on its client or company. One field for both; the screen picks the record by
// which link is set.
export const CLIENT_SET_BY = { ADVISOR: 'ADVISOR', AUTO_ATTACHED: 'AUTO_ATTACHED', AUTO_CREATED: 'AUTO_CREATED' } as const;
export type ClientSetBy = (typeof CLIENT_SET_BY)[keyof typeof CLIENT_SET_BY];

export type AttachSetting = {
  // the documentFamily value this line is for
  family: string;
  subject: AttachSubject;
  // off: the family waits for the advisor, as before this step existed
  enabled: boolean;
  // the facts the sure collector reads, and the role each one fills
  factRoles: Readonly<Record<string, string>>;
  // the roles that make up the name: any of them unsure (held, rejected, two ways) and the file waits
  nameField: readonly string[];
  // #1051: with no identity printed, the one record of the same name; never a new one
  matchByNameAlone?: boolean;
  // #1152: nobody holds the identity, so the one record of the same name, or a new one
  // when nobody has it: one profile per person. README, "One profile per person".
  oneProfileByName?: boolean;
  // #1152: each person shareholder on a linked T2 onto the one person of that name, or a new one
  shareholderPeople?: boolean;
};

const PERSON_NAME = ['fullName', 'firstName', 'lastName'] as const;

export const ATTACH_SETTINGS: readonly AttachSetting[] = [
  {
    family: 'T1',
    subject: 'PERSON',
    // #1253 switched this off for the demo; it was switched back on on 3 Dec.
    enabled: true,
    factRoles: {
      't1.taxpayer_name': 'fullName',
      't1.first_name': 'firstName',
      't1.last_name': 'lastName',
      't1.date_of_birth': 'dateOfBirth',
      't1.email': 'email',
    },
    nameField: PERSON_NAME,
    oneProfileByName: true,
  },
  // #1253 switched this off for the demo; it was switched back on on 3 Dec.
  { family: 'NOA', subject: 'PERSON', enabled: true, factRoles: { 'noa.taxpayer_name': 'fullName' }, nameField: PERSON_NAME, oneProfileByName: true },
  // product ruling 3 (17 Nov): slips wait for the advisor in this build. The reader emits no slip name fact yet.
  { family: 'TAX_FORM', subject: 'PERSON', enabled: false, factRoles: {}, nameField: PERSON_NAME },
  // #994: the company is known by its business number's root. The same names as
  // COMPANY_FIELD_NAMES_BY_FAMILY, written out so the screen never bundles that file.
  {
    family: 'T2',
    subject: 'COMPANY',
    // #1253 switched this off for the demo; it was switched back on on 3 Dec.
    enabled: true,
    factRoles: { 't2_schedule_50.legal_name': 'name', 't2_schedule_50.business_number': 'businessNumber', 't2_schedule_50.tax_year_end': 'taxYearEnd' },
    nameField: ['name'],
    shareholderPeople: true,
  },
  {
    family: 'CORPORATE_FINANCIALS',
    subject: 'COMPANY',
    // #1253 switched this off for the demo; it was switched back on on 3 Dec.
    enabled: true,
    factRoles: {
      'financial_statements.legal_name': 'name',
      'financial_statements.business_number': 'businessNumber',
      'financial_statements.year_end': 'taxYearEnd',
    },
    nameField: ['name'],
    matchByNameAlone: true,
  },
];

export const settingFor = (family: string | null | undefined): AttachSetting | undefined =>
  ATTACH_SETTINGS.find((setting) => setting.family === family);

// The families the step runs for; the screen keeps checking a few seconds after READY only for these.
export const AUTO_ATTACH_FAMILIES: readonly string[] = ATTACH_SETTINGS.filter(({ enabled }) => enabled).map(({ family }) => family);
