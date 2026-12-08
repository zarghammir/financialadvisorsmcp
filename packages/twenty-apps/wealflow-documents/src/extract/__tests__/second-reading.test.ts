import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { amountAfterCode } from '../second-reading.ts';

// 12-06: a page's text names a line ("minus line 9368") on one line and prints the row itself on another.
// Made-up text only.
describe('the second reading finds a row by its own code, not by a line it is named on (12-06)', () => {
  it('a line where the code is followed by its amount beats a line that names it after "line"', () => {
    const page = ['Net income (loss) before adjustments (line 8299 minus line 9368) 9369 1,500.00', 'Total expenses 9368 4,200.00'].join('\n');
    assert.deepEqual(amountAfterCode(page, '9368'), { kind: 'amount', value: '4200.00' });
  });

  it('a line word glued to a formula word ("minusline") names a line too', () => {
    const page = ['Your net income (loss): Amount 9D minusline 9945 9946 3,100.00', 'Business-use-of-home expenses 9945 600.00'].join('\n');
    assert.deepEqual(amountAfterCode(page, '9945'), { kind: 'amount', value: '600.00' });
    assert.deepEqual(amountAfterCode(page, '9946'), { kind: 'amount', value: '3100.00' });
  });

  it('control: when every line names the code after "line", it is read as before', () => {
    assert.deepEqual(amountAfterCode('Gross profit (line 8299 minus line 8518) 8519 900.00', '8518'), { kind: 'unknown' });
  });

  it('control: two lines that both print the code on its own stay unknown', () => {
    assert.deepEqual(amountAfterCode(['Total expenses 9368 4,200.00', 'Total expenses 9368 4,300.00'].join('\n'), '9368'), { kind: 'unknown' });
  });

  it('control: a table row whose cell is the code still wins over any sentence', () => {
    const page = ['Enter the amount from line 9368 on line 9369.', '| Total expenses | 9368 | 4,200.00 |'].join('\n');
    assert.deepEqual(amountAfterCode(page, '9368'), { kind: 'amount', value: '4200.00' });
  });
});
