import assert from 'node:assert/strict';
import { test } from 'node:test';

// The server gives logic functions their own twenty-client-sdk/core, whose runtime exports
// differ from its types: a value import the types allow can fail to load in Twenty.
test('loads against the runtime client, not only its types', async () => {
  const intakeDependencies = await import('../twenty-intake-dependencies.ts');
  assert.equal(typeof intakeDependencies.createTwentyIntakeDependencies, 'function');
});
