import { randomUUID } from 'node:crypto';

// #535: Twenty's record API held in memory for the demo chain test. It reads the GraphQL text the
// real client built, and THROWS on any operator, field, argument or operation it does not know, so a
// filter it can't apply never passes silently (PM). Filters use SQL's three-valued logic.

export type Row = Record<string, unknown>;
// types: each field's Twenty type (a relation's join column is RELATION_ID); options: each SELECT's values
type Shape = {
  singular: string;
  plural: string;
  fields: Set<string>;
  relations: Map<string, string>;
  relationJoinColumns?: Map<string, string>;
  fileFields: Set<string>;
  types: Map<string, string>;
  options: Map<string, Set<string>>;
};
export type StoreEvent = { name: string; recordId: string; before?: Row; after?: Row; updatedFields?: string[]; memberId?: string };

// Each composite type's own sub-fields (twenty-shared composite types); any other throws.
const COMPOSITES: Record<string, readonly string[]> = {
  FULL_NAME: ['firstName', 'lastName'],
  EMAILS: ['primaryEmail', 'additionalEmails'],
  ACTOR: ['source', 'workspaceMemberId', 'name', 'context'],
  LINKS: ['primaryLinkUrl', 'primaryLinkLabel', 'secondaryLinks'],
  PHONES: ['primaryPhoneNumber', 'primaryPhoneCountryCode', 'primaryPhoneCallingCode', 'additionalPhones'],
};
const SYSTEM_TYPES: Record<string, string> = {
  id: 'UUID',
  createdAt: 'DATE_TIME',
  updatedAt: 'DATE_TIME',
  deletedAt: 'DATE_TIME',
  createdBy: 'ACTOR',
  updatedBy: 'ACTOR',
  position: 'POSITION',
};
// Twenty's QUERY_MAX_RECORDS: a larger `first` is cut to it, silently, as getFindManyPageSize does.
export const QUERY_MAX_RECORDS = 200;
const OPERATORS = new Set(['eq', 'neq', 'in', 'is', 'lt', 'lte', 'gt', 'gte', 'ilike']);
const ORDERS = new Set(['AscNullsLast', 'AscNullsFirst', 'DescNullsLast', 'DescNullsFirst']);

// --- the GraphQL text genql writes: `query ($v1:T){a(x:$v1){b,c{d}}},fragment f1 on T{e}` ---
export type Selection = { name: string; args: Record<string, string>; children?: Selection[] };

export const parseOperation = (text: string): { kind: string; selections: Selection[] } => {
  let at = 0;
  const peek = () => text[at];
  const take = (expected: string) => {
    if (text[at] !== expected) throw new Error(`store: expected ${expected} at ${at}`);
    at += 1;
  };
  const word = () => {
    const match = /^[A-Za-z_$][A-Za-z0-9_]*/.exec(text.slice(at));
    if (match === null) throw new Error(`store: expected a name at ${at}`);
    at += match[0].length;
    return match[0];
  };
  const fragments = new Map<string, Selection[]>();
  const pending: { list: Selection[]; index: number; fragment: string }[] = [];
  const set = (): Selection[] => {
    take('{');
    const list: Selection[] = [];
    while (peek() !== '}') {
      if (text.startsWith('...', at)) {
        at += 3;
        pending.push({ list, index: list.length, fragment: word() });
      } else {
        const name = word();
        const args: Record<string, string> = {};
        if (peek() === '(') {
          take('(');
          while (peek() !== ')') {
            const argument = word();
            take(':');
            args[argument] = word();
            if (peek() === ',') take(',');
          }
          take(')');
        }
        list.push({ name, args, ...(peek() === '{' ? { children: set() } : {}) });
      }
      if (peek() === ',') take(',');
    }
    take('}');
    return list;
  };
  const kind = word();
  if (kind !== 'query' && kind !== 'mutation') throw new Error(`store: no ${kind} operations`);
  if (peek() === ' ') at += 1;
  if (/[A-Za-z]/.test(peek() ?? '')) word();
  if (peek() === '(') at = text.indexOf(')', at) + 1;
  const selections = set();
  while (at < text.length) {
    take(',');
    if (word() !== 'fragment') throw new Error('store: expected a fragment');
    at += 1;
    const name = word();
    at += 1;
    if (word() !== 'on') throw new Error('store: expected on');
    at += 1;
    word();
    fragments.set(name, set());
  }
  for (const { list, index, fragment } of pending.reverse()) {
    const fields = fragments.get(fragment);
    if (fields === undefined) throw new Error(`store: no fragment ${fragment}`);
    list.splice(index, 0, ...fields);
  }
  return { kind, selections };
};

const isNull = (value: unknown) => value === null || value === undefined;
const and3 = (values: (boolean | null)[]) => (values.includes(false) ? false : values.includes(null) ? null : true);
const or3 = (values: (boolean | null)[]) => (values.includes(true) ? true : values.includes(null) ? null : false);
const compare = (left: unknown, right: unknown): number => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0);
const sameValue = (left: unknown, right: unknown) => (typeof left === 'number' ? left === Number(right) : left === right);

// Postgres ILIKE: % any run, _ one character, a backslash escapes the next, case ignored.
const ilikeMatches = (value: string, pattern: string): boolean => {
  let source = '';
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at];
    if (char === '\\' && at + 1 < pattern.length) source += pattern[++at].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    else source += char === '%' ? '[\\s\\S]*' : char === '_' ? '[\\s\\S]' : char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'iu').test(value);
};

const applyOperators = (value: unknown, operators: Row): boolean | null =>
  and3(
    Object.entries(operators).map(([operator, operand]): boolean | null => {
      if (!OPERATORS.has(operator)) throw new Error(`store: unknown filter operator ${operator}`);
      if (operator === 'is') {
        if (operand !== 'NULL' && operand !== 'NOT_NULL') throw new Error(`store: unknown is ${String(operand)}`);
        return (operand === 'NULL') === isNull(value);
      }
      if (isNull(value)) return null;
      if (operator === 'in') {
        if (!Array.isArray(operand)) throw new Error('store: in needs a list');
        return operand.some((item) => sameValue(value, item));
      }
      if (operator === 'eq') return sameValue(value, operand);
      if (operator === 'neq') return !sameValue(value, operand);
      if (operator === 'ilike') return ilikeMatches(String(value), String(operand));
      const order = typeof value === 'number' ? value - Number(operand) : compare(value, operand);
      return operator === 'lt' ? order < 0 : operator === 'lte' ? order <= 0 : operator === 'gt' ? order > 0 : order >= 0;
    }),
  );

// Twenty signs each stored file's link when it is read; the store asks fileUrl for it.
export const createTwentyStore = (shapes: Shape[], fileUrl: (fileId: string) => string) => {
  const bySingular = new Map(shapes.map((shape) => [shape.singular, shape]));
  const byPlural = new Map(shapes.map((shape) => [shape.plural, shape]));
  const tables = new Map<string, Row[]>(shapes.map((shape) => [shape.plural, []]));
  const events: StoreEvent[] = [];
  let clock = 0;
  const now = () => new Date((clock = Math.max(clock + 1, Date.now()))).toISOString();

  const typeOf = (shape: Shape, field: string): string => {
    const type = shape.fields.has(field) ? shape.types.get(field) : SYSTEM_TYPES[field];
    if (type === undefined) throw new Error(`store: ${shape.singular} has no field ${field}`);
    return type;
  };
  const knownField = (shape: Shape, field: string) => void typeOf(shape, field);

  // What Twenty's GraphQL input types and its foreign keys refuse; null is allowed (every field is nullable here).
  const checkValue = (shape: Shape, field: string, value: unknown, where: string): void => {
    if (value === null) return;
    const type = typeOf(shape, field);
    const fail = (why: string) => {
      throw new Error(`store: ${where} ${shape.singular}.${field} ${why}`);
    };
    const subFields = COMPOSITES[type];
    if (subFields !== undefined) {
      if (typeof value !== 'object' || Array.isArray(value)) fail('needs an object');
      for (const name of Object.keys(value as Row)) if (!subFields.includes(name)) throw new Error(`store: ${field} has no sub-field ${name}`);
      return;
    }
    if (type === 'SELECT') {
      if (!shape.options.get(field)?.has(String(value)) || typeof value !== 'string') fail(`has no option ${String(value)}`);
    } else if (type === 'NUMBER' || type === 'POSITION') {
      if (typeof value !== 'number' || !Number.isFinite(value)) fail('needs a number');
    } else if (type === 'TEXT' || type === 'UUID') {
      if (typeof value !== 'string') fail('needs text');
    } else if (type === 'DATE' || type === 'DATE_TIME') {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) fail('needs a date');
    } else if (type === 'ARRAY') {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) fail('needs a list of text');
    } else if (type === 'FILES') {
      if (!Array.isArray(value)) fail('needs a list of files');
    } else if (type === 'RELATION_ID') {
      // a filter may name any id; only a write must point at a record
      if (where === 'filter') {
        if (typeof value !== 'string') fail('needs an id');
        return;
      }
      const relation = [...shape.relations.keys()].find((name) => (shape.relationJoinColumns?.get(name) ?? `${name}Id`) === field);
      const target = relation === undefined ? undefined : shape.relations.get(relation);
      if (typeof value !== 'string' || !(tables.get(target ?? '') ?? []).some((row) => row.id === value)) fail(`points at no ${String(target)}`);
    } else fail(`has type ${type}, which the store can't check`);
  };

  const test = (shape: Shape, row: Row, filter: unknown): boolean | null => {
    if (typeof filter !== 'object' || filter === null || Array.isArray(filter)) throw new Error('store: a filter must be an object');
    return and3(
      Object.entries(filter as Row).map(([key, value]): boolean | null => {
        if (key === 'and') return and3((value as unknown[]).map((part) => test(shape, row, part)));
        if (key === 'or') return or3((value as unknown[]).map((part) => test(shape, row, part)));
        if (key === 'not') {
          const inner = test(shape, row, value);
          return inner === null ? null : !inner;
        }
        const type = typeOf(shape, key);
        if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`store: ${key} needs operators`);
        const operand = value as Row;
        const subFields = COMPOSITES[type];
        if (subFields === undefined) {
          // beside a known operator, an unknown key reads as an operator; alone, as a sub-field
          const hasOperator = Object.keys(operand).some((name) => OPERATORS.has(name));
          for (const [operator, given] of Object.entries(operand)) {
            if (!OPERATORS.has(operator)) throw new Error(hasOperator ? `store: unknown filter operator ${operator}` : `store: ${key} has no sub-field ${operator}`);
            if (operator !== 'is') for (const item of operator === 'in' && Array.isArray(given) ? given : [given]) checkValue(shape, key, item, 'filter');
          }
          return applyOperators(row[key], operand);
        }
        // a composite field (name, emails, createdBy): each of its own sub-fields' operators
        const composite = (row[key] ?? {}) as Row;
        return and3(
          Object.entries(operand).map(([sub, operators]) => {
            if (OPERATORS.has(sub)) throw new Error(`store: ${key} is composite: ${sub} needs a sub-field`);
            if (!subFields.includes(sub)) throw new Error(`store: ${key} has no sub-field ${sub}`);
            if (typeof operators !== 'object' || operators === null) throw new Error(`store: ${key}.${sub} needs operators`);
            return applyOperators(composite[sub], operators as Row);
          }),
        );
      }),
    );
  };

  const mentionsDeleted = (filter: unknown): boolean => JSON.stringify(filter ?? {}).includes('"deletedAt"');

  const find = (shape: Shape, filter: unknown): Row[] =>
    (tables.get(shape.plural) ?? []).filter(
      (row) => (mentionsDeleted(filter) || isNull(row.deletedAt)) && (filter === undefined || test(shape, row, filter) === true),
    );

  const project = (shape: Shape, row: Row, selections: Selection[]): Row =>
    Object.fromEntries(
      selections.map((selection) => {
        const target = shape.relations.get(selection.name);
        if (target !== undefined) {
          const targetShape = byPlural.get(target);
          const related = (tables.get(target) ?? []).find((candidate) => candidate.id === row[shape.relationJoinColumns?.get(selection.name) ?? `${selection.name}Id`]);
          return [selection.name, related === undefined || targetShape === undefined ? null : project(targetShape, related, selection.children ?? [])];
        }
        knownField(shape, selection.name);
        const value = row[selection.name] ?? null;
        if (selection.children === undefined || value === null) return [selection.name, value];
        const read = (item: Row) => (shape.fileFields.has(selection.name) ? { ...item, url: fileUrl(String(item.fileId)) } : item);
        const pick = (item: Row) => Object.fromEntries(selection.children!.map((child) => [child.name, read(item)[child.name] ?? null]));
        return [selection.name, Array.isArray(value) ? value.map((item) => pick(item as Row)) : pick(value as Row)];
      }),
    );

  const writeData = (shape: Shape, row: Row, data: Row): string[] => {
    const changed: string[] = [];
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(`store: a ${shape.singular} write needs data`);
    for (const [field, value] of Object.entries(data)) {
      checkValue(shape, field, value ?? null, 'write');
      if (JSON.stringify(row[field] ?? null) !== JSON.stringify(value ?? null)) changed.push(field);
      const isComposite = typeof value === 'object' && value !== null && !Array.isArray(value);
      row[field] = isComposite ? { ...((row[field] ?? {}) as Row), ...(value as Row) } : value;
    }
    return changed;
  };

  const sortRows = (rows: Row[], orderBy: unknown): Row[] => {
    for (const order of [...((orderBy as Row[] | undefined) ?? [])].reverse()) {
      for (const [field, direction] of Object.entries(order)) {
        if (!ORDERS.has(String(direction))) throw new Error(`store: unknown order ${String(direction)}`);
        const sign = String(direction).startsWith('Asc') ? 1 : -1;
        const nullsLast = String(direction).endsWith('NullsLast');
        rows = [...rows].sort((left, right) =>
          isNull(left[field]) || isNull(right[field])
            ? (isNull(left[field]) ? 1 : 0) - (isNull(right[field]) ? 1 : 0) * (nullsLast ? 1 : -1)
            : sign * (typeof left[field] === 'number' ? Number(left[field]) - Number(right[field]) : compare(left[field], right[field])),
        );
      }
    }
    return rows;
  };

  const ARGUMENTS: Record<string, string[]> = {
    list: ['filter', 'first', 'orderBy', 'after'],
    one: ['filter'],
    createOne: ['data'],
    createMany: ['data'],
    updateOne: ['id', 'data'],
    updateMany: ['filter', 'data'],
    deleteOne: ['id'],
    deleteMany: ['filter'],
  };

  const operationOf = (name: string): { action: string; shape: Shape } => {
    const plural = byPlural.get(name);
    if (plural !== undefined) return { action: 'list', shape: plural };
    const single = bySingular.get(name);
    if (single !== undefined) return { action: 'one', shape: single };
    for (const verb of ['create', 'update', 'delete']) {
      if (!name.startsWith(verb)) continue;
      const rest = name.slice(verb.length);
      const key = rest.charAt(0).toLowerCase() + rest.slice(1);
      const many = byPlural.get(key);
      if (many !== undefined) return { action: `${verb}Many`, shape: many };
      const one = bySingular.get(key);
      if (one !== undefined) return { action: `${verb}One`, shape: one };
    }
    throw new Error(`store: no operation ${name}`);
  };

  const emit = (shape: Shape, kind: string, before: Row | undefined, after: Row | undefined, memberId: string | undefined, fields?: string[]) => {
    const recordId = String((after ?? before)?.id);
    events.push({ name: `${shape.singular}.${kind}`, recordId, before, after, ...(fields ? { updatedFields: fields } : {}), memberId });
  };

  const run = (selection: Selection, variables: Row, memberId: string | undefined): unknown => {
    const { action, shape } = operationOf(selection.name);
    const args = Object.fromEntries(
      Object.entries(selection.args).map(([name, variable]) => {
        if (!ARGUMENTS[action]!.includes(name)) throw new Error(`store: ${selection.name} takes no ${name}`);
        return [name, variables[variable.slice(1)]];
      }),
    );
    // Twenty's schema makes these required: no filter would update or delete every row
    if ((action === 'updateMany' || action === 'deleteMany') && (typeof args.filter !== 'object' || args.filter === null)) {
      throw new Error(`store: ${selection.name} needs a filter`);
    }
    if (action.startsWith('update') && args.data === undefined) throw new Error(`store: ${selection.name} needs data`);
    if (args.first !== undefined && (typeof args.first !== 'number' || args.first < 0)) throw new Error('store: first needs a number');
    const children = selection.children ?? [];
    const out = (row: Row) => project(shape, row, children);
    const table = tables.get(shape.plural)!;
    if (action === 'list') {
      const sorted = sortRows(find(shape, args.filter), args.orderBy);
      const start = args.after === undefined ? 0 : sorted.findIndex((row) => row.id === args.after) + 1;
      const page = sorted.slice(start, start + Math.min(Number(args.first ?? QUERY_MAX_RECORDS), QUERY_MAX_RECORDS));
      const node = children.find((child) => child.name === 'edges')?.children?.find((child) => child.name === 'node');
      return Object.fromEntries(
        children.map((child) => {
          if (child.name === 'edges') return ['edges', page.map((row) => ({ node: project(shape, row, node?.children ?? []) }))];
          if (child.name === 'pageInfo')
            return ['pageInfo', { hasNextPage: start + page.length < sorted.length, endCursor: page[page.length - 1]?.id ?? null }];
          if (child.name === 'totalCount') return ['totalCount', sorted.length];
          const summed = /^sum([A-Z]\w*)$/.exec(child.name)?.[1];
          if (summed !== undefined) {
            const field = summed.charAt(0).toLowerCase() + summed.slice(1);
            knownField(shape, field);
            const values = sorted.map((row) => row[field]).filter((value) => !isNull(value));
            return [child.name, values.length === 0 ? null : values.reduce((total: number, value) => total + Number(value), 0)];
          }
          throw new Error(`store: a list has no ${child.name}`);
        }),
      );
    }
    if (action === 'one') {
      const [row] = find(shape, args.filter);
      return row === undefined ? null : out(row);
    }
    if (action === 'createOne' || action === 'createMany') {
      const items = (action === 'createOne' ? [args.data] : (args.data as Row[])) as Row[];
      const rows = items.map((data) => {
        // #676: as Postgres does, an id already taken (by a soft-deleted row too) refuses the create
        if (typeof data?.id === 'string' && table.some((row) => row.id === data.id)) throw new Error('A duplicate entry was detected');
        const stamp = now();
        const row: Row = { id: randomUUID(), createdAt: stamp, updatedAt: stamp, deletedAt: null };
        row.createdBy = { source: memberId === undefined ? 'APPLICATION' : 'MANUAL', workspaceMemberId: memberId ?? null, name: '' };
        writeData(shape, row, data);
        table.push(row);
        emit(shape, 'created', undefined, { ...row }, memberId);
        return row;
      });
      return action === 'createOne' ? out(rows[0]!) : rows.map(out);
    }
    if (action === 'updateOne' || action === 'updateMany') {
      const rows = action === 'updateOne' ? table.filter((row) => row.id === args.id && isNull(row.deletedAt)) : find(shape, args.filter);
      if (action === 'updateOne' && rows.length !== 1) throw new Error(`store: no ${shape.singular} to update`);
      for (const row of rows) {
        const before = structuredClone(row);
        const changed = writeData(shape, row, args.data as Row);
        row.updatedAt = now();
        if (changed.length > 0) emit(shape, 'updated', before, structuredClone(row), memberId, changed);
      }
      return action === 'updateOne' ? out(rows[0]!) : rows.map(out);
    }
    const rows = action === 'deleteOne' ? table.filter((row) => row.id === args.id) : find(shape, args.filter);
    for (const row of rows) {
      const before = structuredClone(row);
      row.deletedAt = now();
      emit(shape, 'deleted', before, structuredClone(row), memberId, ['deletedAt']);
    }
    return action === 'deleteOne' ? (rows[0] ? out(rows[0]) : null) : rows.map(out);
  };

  return {
    tables,
    events,
    // The test's own seeding, as an upload would write it; it raises the create event too.
    insert: (plural: string, data: Row, memberId?: string): Row =>
      run({ name: `create${byPlural.get(plural)!.singular.replace(/^./, (c) => c.toUpperCase())}`, args: { data: '$d' }, children: [{ name: 'id', args: {} }] }, { d: data }, memberId) as Row,
    answer: (body: { query: string; variables?: Row }, memberId: string | undefined): Row => {
      const { selections } = parseOperation(body.query);
      return Object.fromEntries(selections.map((selection) => [selection.name, run(selection, body.variables ?? {}, memberId)]));
    },
  };
};

export type TwentyStore = ReturnType<typeof createTwentyStore>;
export type { Shape };
