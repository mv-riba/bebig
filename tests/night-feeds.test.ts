// Night feeds (Insights → Patterns): feeds starting 21:00–06:00, per hour, per night and week by week.
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).BroadcastChannel = undefined;
const time = await import('../src/lib/time.ts');
const { buildNightFeeds, NIGHT_HOURS } = await import('../src/lib/insights.ts');

const TZ = 'Europe/Helsinki';
const baby: any = { baby_id: 'b', name: 'Emma', date_of_birth: '2026-09-01', sex: 'female', timezone: TZ, feeding_preference: 'combination' };
const audit = { baby_id: 'b', created_by: 'u', updated_by: 'u', created_at: '', updated_at: '' };
const today = time.todayKey(TZ);
const now = time.dayStart(today, TZ).getTime() + 12 * 3600e3; // noon today
const at = (k: string, h: number, mi = 0) => { const { y, m, d } = time.parseKey(k); return time.zonedToUtc(y, m, d, h, mi, TZ).getTime(); };

let n = 0;
const feed = (ms: number, type = 'formula') => ({ ...audit, feed_id: `f${n++}`, feeding_type: type, start_datetime: new Date(ms).toISOString(), observations: [] });

/** The night that starts i days ago: a midday feed, then the given feeds as [hour, minute] (hours < 12 fall after midnight). */
function night(i: number, times: [number, number][]) {
  const k = time.addDays(today, -i);
  return [feed(at(k, 12)), ...times.map(([h, mi]) => feed(at(h < 12 ? time.addDays(k, 1) : k, h, mi)))];
}
const FIVE: [number, number][] = [[21, 30], [2, 0], [3, 10], [3, 40], [4, 15]];
const THREE: [number, number][] = [[21, 30], [2, 0], [4, 15]];
const data = (feeds: any[]): any => ({ baby, feeds, poos: [], sleeps: [] });

test('counts feeds between 21:00 and 06:00, per night and per hour', () => {
  const feeds: any[] = [];
  for (let i = 1; i <= 7; i++) feeds.push(...night(i, FIVE));
  feeds.push(feed(at(time.addDays(today, -3), 20, 59)), feed(at(time.addDays(today, -3), 6, 0))); // just outside the night
  const r = buildNightFeeds(data(feeds), '24h', now);
  assert.equal(r.nights.length, 7);
  assert.ok(r.nights.every(x => x.count === 5), 'the 20:59 and 06:00 feeds are not night feeds');
  assert.equal(r.average, 5); assert.equal(r.min, 5); assert.equal(r.max, 5);
  assert.equal(r.hours.length, NIGHT_HOURS);
  // bins start at 21:00: 21→0, 02→5, 03→6, 04→7
  assert.deepEqual(r.hours.map(v => Math.round(v * 10) / 10), [1, 0, 0, 0, 0, 1, 2, 1, 0]);
  // 02–04 and 03–05 both hold 3 feeds a night; a tie goes to the earlier pair
  assert.deepEqual(r.busy, { startHour: 2, endHour: 4 });
  assert.match(r.description!, /about 5\.0 feeds a night were logged \(5\)/);
  assert.match(r.description!, /most often between 02:00 and 04:00/);
  assert.equal(r.windowEnd, time.addDays(today, -1));
});

test('a night that is not over yet is left out, and so is one nobody logged', () => {
  const feeds: any[] = [];
  for (let i = 1; i <= 7; i++) if (i !== 4) feeds.push(...night(i, THREE));
  feeds.push(feed(at(today, 22, 0))); // tonight has not happened yet at noon
  const r = buildNightFeeds(data(feeds), '24h', now);
  assert.equal(r.nights.length, 6);
  assert.ok(!r.nights.some(x => x.key === time.addDays(today, -4)));
  assert.equal(r.nights[r.nights.length - 1].key, time.addDays(today, -1));
  assert.match(r.note!, /Only 6 of the last 7 nights/);
});

test('a logged night with no night feeds counts as zero', () => {
  const feeds: any[] = [];
  for (let i = 1; i <= 7; i++) feeds.push(...night(i, i % 2 ? [] : THREE));
  const r = buildNightFeeds(data(feeds), '24h', now);
  assert.equal(r.nights.length, 7);
  assert.equal(r.min, 0); assert.equal(r.max, 3);
});

test('needs at least 3 nights', () => {
  const feeds = [...night(1, THREE), ...night(2, THREE)];
  const r = buildNightFeeds(data(feeds), '24h', now);
  assert.equal(r.description, null);
  assert.match(r.note!, /at least 3 nights to see this \(2 so far\)/);
  const none = buildNightFeeds(data([]), '24h', now);
  assert.equal(none.nights.length, 0); assert.equal(none.busy, null); assert.equal(none.description, null);
});

test('4 weeks: week-by-week averages and the change from the week before', () => {
  const feeds: any[] = [];
  for (let i = 1; i <= 7; i++) feeds.push(...night(i, FIVE));
  for (let i = 8; i <= 21; i++) feeds.push(...night(i, THREE)); // nothing logged 22–28 nights ago
  const r = buildNightFeeds(data(feeds), '24h', now, 28);
  assert.equal(r.nights.length, 21);
  assert.deepEqual(r.weeks.map(w => w.average), [5, 3, 3]);
  assert.deepEqual(r.weeks.map(w => w.nights), [7, 7, 7]);
  assert.equal(r.weeks[0].end, time.addDays(today, -1)); assert.equal(r.weeks[0].start, time.addDays(today, -7));
  assert.match(r.change!, /More night feeds than the week before: about 5\.0 a night, up from 3\.0\./);
});

test('4 weeks: fewer feeds, and about the same', () => {
  const mk = (a: [number, number][], b: [number, number][]) => {
    const feeds: any[] = [];
    for (let i = 1; i <= 7; i++) feeds.push(...night(i, a));
    for (let i = 8; i <= 14; i++) feeds.push(...night(i, b));
    return buildNightFeeds(data(feeds), '24h', now, 28);
  };
  assert.match(mk(THREE, FIVE).change!, /Fewer night feeds than the week before: about 3\.0 a night, down from 5\.0\./);
  assert.match(mk(THREE, THREE).change!, /much the same as the week before \(about 3\.0 a night\)/);
});

test('a block with fewer than 3 logged nights is left out of the weeks', () => {
  const feeds: any[] = [];
  for (let i = 1; i <= 7; i++) feeds.push(...night(i, THREE));
  for (let i = 8; i <= 9; i++) feeds.push(...night(i, FIVE)); // only 2 nights in the second block
  const r = buildNightFeeds(data(feeds), '24h', now, 28);
  assert.equal(r.weeks.length, 1); assert.equal(r.change, null);
});

test('12-hour clocks in the sentences', () => {
  const feeds: any[] = [];
  for (let i = 1; i <= 7; i++) feeds.push(...night(i, FIVE));
  const r = buildNightFeeds(data(feeds), '12h', now);
  assert.match(r.description!, /between 9:00 ?pm and 6:00 ?am/i);
});
