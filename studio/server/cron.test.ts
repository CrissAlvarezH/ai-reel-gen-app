import assert from 'node:assert/strict';
import test from 'node:test';
import {cronMatches, nextRun, nextRuns, parseCron, validZone, wallOf} from '../shared/cron.ts';

test('rejects what cron would reject', () => {
  for (const bad of ['', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', 'a * * * *', '1,,2 * * * *']) assert.equal(parseCron(bad), null, bad);
});

test('fields: steps, ranges, lists and Sunday as 7', () => {
  assert.ok(cronMatches('*/15 * * * *', new Date(2026, 10, 4, 10, 30)));
  assert.ok(!cronMatches('*/15 * * * *', new Date(2026, 10, 4, 10, 31)));
  assert.ok(cronMatches('5/10 * * * *', new Date(2026, 10, 4, 10, 25)));
  assert.ok(cronMatches('0 9-17/2 * * *', new Date(2026, 10, 4, 11, 0)));
  assert.ok(!cronMatches('0 9-17/2 * * *', new Date(2026, 10, 4, 12, 0)));
  assert.ok(cronMatches('0 8,20 * * *', new Date(2026, 10, 4, 20, 0)));
  // 8 Nov 2026 is a Sunday.
  assert.ok(cronMatches('0 0 * * 7', new Date(2026, 10, 8)));
  assert.ok(cronMatches('0 0 * * 0', new Date(2026, 10, 8)));
});

test('both day fields restricted: either one', () => {
  // 4 Nov 2026 is a Wednesday, 8 Nov a Sunday.
  assert.ok(cronMatches('0 0 4 * 0', new Date(2026, 10, 4)));
  assert.ok(cronMatches('0 0 4 * 0', new Date(2026, 10, 8)));
  assert.ok(!cronMatches('0 0 4 * 0', new Date(2026, 10, 5)));
  // With a * in one of them, only the other counts.
  assert.ok(!cronMatches('0 0 * * 0', new Date(2026, 10, 4)));
});

test('nextRun', () => {
  const now = new Date(2026, 10, 4, 21, 30, 15);
  assert.deepEqual(nextRun('* * * * *', now), new Date(2026, 10, 4, 21, 31));
  assert.deepEqual(nextRun('0 9 * * *', now), new Date(2026, 10, 5, 9, 0));
  assert.deepEqual(nextRun('30 21 * * *', now), new Date(2026, 10, 5, 21, 30)); // this minute has started
  assert.deepEqual(nextRun('0 9 * * 1-5', new Date(2026, 10, 6, 10)), new Date(2026, 10, 9, 9, 0));
  assert.deepEqual(nextRun('0 0 29 2 *', now), new Date(2028, 1, 29));
  assert.equal(nextRun('0 0 31 2 *', now), null);
  assert.equal(nextRun('nope', now), null);
});

test('the next runs, in order, across days', () => {
  const runs = nextRuns('0 */8 * * *', 4, new Date(2026, 10, 6, 17, 30));
  assert.deepEqual(runs.map((d) => [d.getDate(), d.getHours()]), [[7, 0], [7, 8], [7, 16], [8, 0]]);
  assert.deepEqual(nextRuns('nope', 3), []);
});

test('in a time zone, whatever this machine is in', () => {
  // 9:00 in Bogotá (UTC-5, no summer time) is 14:00 UTC; in Madrid on 4 Nov 2026 (UTC+1), 8:00 UTC.
  assert.ok(cronMatches('0 9 * * *', new Date(Date.UTC(2026, 10, 4, 14, 0)), 'America/Bogota'));
  assert.ok(!cronMatches('0 9 * * *', new Date(Date.UTC(2026, 10, 4, 9, 0)), 'America/Bogota'));
  assert.ok(cronMatches('0 9 * * *', new Date(Date.UTC(2026, 10, 4, 8, 0)), 'Europe/Madrid'));
  assert.deepEqual(nextRun('0 9 * * *', new Date(Date.UTC(2026, 10, 4, 15, 0)), 'America/Bogota'), new Date(Date.UTC(2026, 10, 5, 14, 0)));
  // The day is the zone's: 23:30 on Tuesday 3 Nov in Bogotá is already Wednesday in UTC.
  assert.ok(cronMatches('30 23 * * 2', new Date(Date.UTC(2026, 10, 4, 4, 30)), 'America/Bogota'));
  assert.deepEqual(nextRun('0 0 * * 1', new Date(Date.UTC(2026, 10, 4)), 'Asia/Tokyo'), new Date(Date.UTC(2026, 10, 8, 15, 0)));
  assert.deepEqual(wallOf(new Date(Date.UTC(2026, 10, 4, 4, 30)), 'America/Bogota'), new Date(Date.UTC(2026, 10, 3, 23, 30)));
});

test('summer time: a skipped hour does not happen that day, a repeated one runs once from nextRun', () => {
  // New York, 8 Mar 2026: 2:00 jumps to 3:00. 2:30 doesn't exist that day; the next is on the 9th (EDT, UTC-4).
  assert.deepEqual(nextRun('30 2 * * *', new Date(Date.UTC(2026, 2, 8, 5, 0)), 'America/New_York'), new Date(Date.UTC(2026, 2, 9, 6, 30)));
  assert.deepEqual(nextRun('0 3 * * *', new Date(Date.UTC(2026, 2, 8, 5, 0)), 'America/New_York'), new Date(Date.UTC(2026, 2, 8, 7, 0)));
  // 1 Nov 2026: 1:30 happens twice (EDT then EST); nextRun steps from one to the next day's.
  const first = nextRun('30 1 * * *', new Date(Date.UTC(2026, 10, 1, 4, 0)), 'America/New_York')!;
  assert.ok([Date.UTC(2026, 10, 1, 5, 30), Date.UTC(2026, 10, 1, 6, 30)].includes(first.getTime()));
  const after = nextRun('30 1 * * *', new Date(Date.UTC(2026, 10, 1, 6, 31)), 'America/New_York')!;
  assert.deepEqual(after, new Date(Date.UTC(2026, 10, 2, 6, 30)));
  assert.deepEqual(nextRuns('0 */12 * * *', 3, new Date(Date.UTC(2026, 10, 4, 12)), 'America/Bogota').map((d) => d.toISOString()), ['2026-11-04T17:00:00.000Z', '2026-11-05T05:00:00.000Z', '2026-11-05T17:00:00.000Z']);
});

test('time zones', () => {
  assert.ok(validZone('America/Bogota'));
  assert.ok(validZone('UTC'));
  for (const bad of ['', 'Mars/Olympus', 42, null, 'x'.repeat(80)]) assert.ok(!validZone(bad), String(bad));
});
