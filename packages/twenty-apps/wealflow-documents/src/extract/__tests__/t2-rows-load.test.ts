import assert from 'node:assert/strict';
import { it } from 'node:test';

// CR-2's N4 on #661: schema-pack imports t2-rows, which imports check-facts. Were check-facts to
// import schema-pack at run time, loading t2-rows first would throw ("Cannot access 't2RowFacts'
// before initialization"). This file loads it before any other module of the app.
it('loads t2-rows.ts first, before the schema pack', async () => {
  const rows = await import('../t2-rows.ts');
  const pack = await import('../schema-pack.ts');
  const table = await import('../t2-cca-table.ts');
  assert.equal(typeof rows.t2RowFacts, 'function');
  assert.equal(pack.SCHEMA_PACK.T2.rows, table.t2RowsAndCcaTable);
});
