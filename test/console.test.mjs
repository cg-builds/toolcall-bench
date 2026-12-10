import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToTally, painter, runLine, tallyTable, wantsColor } from '../bench/console.mjs';

const plain = painter(false);

test('a run line is aligned and plain when colour is off', () => {
  const line = runLine({ taskWidth: 14 }, { paint: plain, i: 3, total: 24, condition: 'relay', toolset: 'small', temperature: 0.1, task: 'find-gdscript', outcome: 'PASS', repaired: true, ms: 232 });
  assert.equal(line, '  [ 3/24] relay   small  t=0.1  find-gdscript   PASS       repaired    232 ms');
  assert.doesNotMatch(line, /\x1b/);
});

test('colour wraps the outcome only when enabled', () => {
  const line = runLine({ taskWidth: 5 }, { paint: painter(true), i: 1, total: 1, condition: 'direct', toolset: 'small', temperature: 0.1, task: 'a', outcome: 'LEAKED', repaired: false, ms: 5 });
  assert.match(line, /\x1b\[33mLEAKED/);
});

test('NO_COLOR wins over a terminal, FORCE_COLOR turns colour on without one', () => {
  assert.equal(wantsColor({ isTTY: true }, { NO_COLOR: '1' }), false);
  assert.equal(wantsColor({ isTTY: false }, { FORCE_COLOR: '1' }), true);
  assert.equal(wantsColor({ isTTY: false }, {}), false);
});

test('the tally counts pass, leaked, other and repairs per model and condition', () => {
  const tally = new Map();
  for (const [c, o, r] of [['direct', 'PASS', false], ['direct', 'LEAKED', false], ['relay', 'PASS', true], ['relay', 'WRONG_TOOL', true]]) addToTally(tally, 'm:1b', c, o, r);
  const lines = tallyTable(tally, plain);
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^ {2}m:1b\s+direct\s+2\s+1\s+1\s+0\s+50\.0%\s+-$/);
  assert.match(lines[2], /^ {2}m:1b\s+relay\s+2\s+1\s+0\s+1\s+50\.0%\s+2$/);
});
