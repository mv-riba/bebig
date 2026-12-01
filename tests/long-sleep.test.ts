// 4-week sleep view (Bebig Plus): chart over 28 full days and "what's changed" vs 4 weeks ago.
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).BroadcastChannel = undefined;
const time = await import('../src/lib/time.ts');
const { buildInsights, buildLongSleep, LONG_DAYS } = await import('../src/lib/insights.ts');

const TZ = 'Europe/Helsinki';
const baby: any = { baby_id: 'b', name: 'Emma', date_of_birth: '2026-09-01', sex: 'female', timezone: TZ, feeding_preference: 'breast' };
const audit = { baby_id: 'b', created_by: 'u', updated_by: 'u', created_at: '', updated_at: '' };
const today = time.todayKey(TZ);
const now = time.dayStart(today, TZ).getTime() + 12 * 3600e3; // noon today

/** One day's sleeps as [startHour, endHour] (end may be > 24). */
function day(i: number, spans: [number, number][]) {
  const ds = time.dayStart(time.addDays(today, -i), TZ).getTime();
  return spans.map(([a, b], j) => {
    const st = ds + a * 3600e3, en = ds + b * 3600e3;
    return { ...audit, sleep_id: `s${i}-${j}`, start_datetime: new Date(st).toISOString(), end_datetime: new Date(en).toISOString(), duration_seconds: (en - st) / 1000, status: 'completed', pauses: [] };
  }).filter(s => Date.parse(s.end_datetime) <= now);
}

// 4 weeks ago: three long daytime naps and short nights; last week: two naps and a long night
const earlier = (i: number) => day(i, [[9, 11], [13, 15], [16, 18], [22, 26]]);
const recent = (i: number) => day(i, [[10, 11], [14, 15], [21, 30]]);
const sleeps: any[] = [];
for (let i = LONG_DAYS + 5; i >= 1; i--) sleeps.push(...(i >= 22 ? earlier(i) : recent(i)));
const data: any = { baby, feeds: [], poos: [], sleeps };

test('4-week view covers the last 28 full days, the 7-day view stays at 7', () => {
  const long = buildLongSleep(data, '24h', now);
  assert.equal(long.windowEnd, time.addDays(today, -1));
  assert.equal(long.windowStart, time.addDays(today, -LONG_DAYS));
  assert.equal(long.pattern.fullDays.length, LONG_DAYS);
  assert.equal(long.pattern.histogram.length, 24);
  const short = buildInsights(data, '24h', now);
  const nap = short.observations.find(o => o.insight_id === 'sleep-nap-window')!;
  assert.ok(nap.days_covered <= 7);
});

test('what’s changed: last 7 days vs 4 weeks ago', () => {
  const c = buildLongSleep(data, '24h', now).comparison;
  assert.equal(c.recentDays, 7); assert.equal(c.earlierDays, 7);
  const row = (id: string) => c.rows.find(r => r.id === id)!;
  // daytime: 6 h → 2 h; longest stretch: 4 h → 9 h; sleeps per day 4 → 3
  assert.equal(Math.round(row('day').before), 360); assert.equal(Math.round(row('day').after), 120);
  assert.equal(Math.round(row('longest').before), 240); assert.equal(Math.round(row('longest').after), 540);
  assert.equal(row('count').before, 4); assert.equal(row('count').after, 3);
  assert.ok(row('night'), 'night row shown');
  assert.match(c.summary!, /^Compared with 4 weeks ago: /);
  assert.match(c.summary!, /4 h less daytime sleep/);
  assert.match(c.summary!, /the longest stretch is 5 h longer/);
  assert.match(c.summary!, /1 fewer sleep a day/);
  assert.doesNotMatch(c.summary!, /in total/); // day and night both changed → total left out
});

test('no comparison without enough days 4 weeks ago', () => {
  const short: any = { ...data, sleeps: sleeps.filter(s => s.sleep_id.match(/^s(\d+)-/) && Number(s.sleep_id.match(/^s(\d+)-/)![1]) <= 10) };
  const r = buildLongSleep(short, '24h', now);
  assert.equal(r.comparison.rows.length, 0); assert.equal(r.comparison.summary, null);
  assert.match(r.comparison.needs!, /\(7 and 0 so far\)/);
  assert.match(r.note!, /Only 10 full days/);
});

test('no sleep at all: nothing to show, no crash', () => {
  const r = buildLongSleep({ ...data, sleeps: [] }, '24h', now);
  assert.equal(r.description, null); assert.equal(r.pattern.fullDays.length, 0);
  assert.match(r.note!, /at least 3 full days/);
});
