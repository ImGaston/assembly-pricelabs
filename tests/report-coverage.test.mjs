import test from 'node:test';
import assert from 'node:assert/strict';
import { fillMissingMonths } from '../lib/reports.js';

const month = '2026-03-01';
const fullYear = ['2026-01-01', '2026-12-01'];
const row = (listing_id, report_run_id) => ({ listing_id, report_run_id, period: month });

test('each listing uses its newest available full month and unresolved gaps stay visible', async () => {
  const missing = new Map(['a','b','c'].map(id => [id, new Set([month])]));
  const runs = ['new','older','empty','also-empty','oldest'].map(id => ({ id }));
  const requested = [];
  const results = await fillMissingMonths(missing, runs, async (ids, listings, periods) => {
    requested.push({ listings, periods });
    return ids.includes('new') ? [row('a','older'), row('a','new'), row('b','older')] : [];
  }, async () => fullYear);
  assert.deepEqual(results, [row('a','new'), row('b','older')]);
  assert.deepEqual(requested, [
    { listings: ['a','b','c'], periods: [month] }, { listings: ['c'], periods: [month] },
  ]);
  assert.deepEqual([...missing.keys()], ['c']);
});

test('a rolling endpoint stays excluded when a sparse listing lacks the opposite endpoint', async () => {
  const missing = new Map([['a', new Set([month])]]);
  const runs = [{ id: 'rolling' }, { id: 'calendar' }];
  const results = await fillMissingMonths(missing, runs, async () =>
    [row('a','rolling'), row('a','calendar')], async id =>
      id === 'rolling' ? [month, '2027-03-01'] : fullYear);
  assert.deepEqual(results, [row('a','calendar')]);
  assert.equal(missing.size, 0);
});
