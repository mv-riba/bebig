// Level 1 (observational) and Level 2 (predictive) insights.
// Every insight is computed deterministically from stored records and carries its evidence:
// number of observations, days covered, consistency, and missing days. Nothing is shown without enough data.
import type { AIInsight, SleepEntry } from './types';
import type { Data } from './calc';
import { sortedFeeds, sortedPoos, completedSleeps, intervals, wakeWindows, median, quantile, mean, dayStats, keyRange, sleepSecondsIn } from './calc';
import { dateKey, addDays, todayKey, dayStart, formatMinutesOfDay, minutesOfDay, TimeFormat, formatTime, formatDuration, parseKey, zonedToUtc } from './time';

export const MIN_DAYS = 3;
export const WINDOW_DAYS = 7;

export type Evidence = AIInsight['evidence_level'];
export const EVIDENCE_LABEL: Record<Evidence, string> = { preliminary: 'Preliminary observation', emerging: 'Emerging pattern', recurring: 'Recurring pattern' };

/** Evidence classification from days covered, observation count and consistency (0..1). */
export function classify(days: number, obs: number, consistency: number): Evidence {
  if (days >= 7 && obs >= 14 && consistency >= 0.7) return 'recurring';
  if (days >= 5 && obs >= 8 && consistency >= 0.5) return 'emerging';
  return 'preliminary';
}

const hrs = (min: number) => {
  const h = min / 60;
  const r = Math.round(h * 2) / 2; // nearest half hour
  return r % 1 === 0 ? `${r}` : `${r}`;
};
const roundTo = (x: number, step: number) => Math.round(x / step) * step;

export interface InsightReport {
  enoughData: boolean;
  daysWithData: number;
  missingDays: string[];
  windowStart: string; windowEnd: string;
  observations: AIInsight[];
  predictions: AIInsight[];
  overview: string | null;
  trends: Trend[];
  needs: string[];
  sleepHistogram: number[]; // 24 buckets (00–24), avg minutes asleep per hour over full days
}
export interface Trend { label: string; thisWeek: number | null; lastWeek: number | null; unit: string; format: (n: number) => string }

export function buildInsights(d: Data, fmt: TimeFormat = '24h', now = Date.now()): InsightReport {
  const tz = d.baby.timezone;
  const today = todayKey(tz);
  const windowEnd = today;
  const windowStart = addDays(today, -(WINDOW_DAYS - 1));
  const winA = dayStart(windowStart, tz).getTime();
  const inWin = (iso: string) => new Date(iso).getTime() >= winA;
  const generated_at = new Date(now).toISOString();
  const base = { baby_id: d.baby.baby_id, generated_at, date_range_start: windowStart, date_range_end: windowEnd };

  const feeds = sortedFeeds(d).filter(f => inWin(f.start_datetime));
  const poos = sortedPoos(d).filter(p => inWin(p.datetime));
  const sleeps = completedSleeps(d).filter(s => inWin(s.start_datetime));

  const keys = keyRange(windowStart, windowEnd);
  const dayHas = (k: string) => feeds.some(f => dateKey(f.start_datetime, tz) === k) || poos.some(p => dateKey(p.datetime, tz) === k) || sleeps.some(s => dateKey(s.start_datetime, tz) === k);
  const dataDays = keys.filter(dayHas);
  // today is still in progress — not counted as "missing"
  const missingDays = keys.filter(k => k !== today && !dayHas(k) && k >= (dataDays[0] ?? today));
  const observations: AIInsight[] = []; const predictions: AIInsight[] = []; const needs: string[] = [];

  const feedDays = new Set(feeds.map(f => dateKey(f.start_datetime, tz)));
  const sleepDays = new Set(sleeps.map(s => dateKey(s.start_datetime, tz)));
  const pooDays = new Set(poos.map(p => dateKey(p.datetime, tz)));
  const enoughData = dataDays.length >= MIN_DAYS;

  // -------- Sleep histogram + usual sleep window (full days only; today is still in progress) --------
  const doneSleeps = d.sleeps.filter(s => s.status === 'completed');
  const pat = sleepPattern(doneSleeps, keys.filter(k => k !== today), tz, now);
  const fullSleepDays = pat.fullDays;
  const sleepHistogram = pat.histogram;

  // ================= SLEEP =================
  if (sleepDays.size >= MIN_DAYS && sleeps.length >= 4) {
    if (pat.window) {
      const { start_minute, minutes } = pat.window;
      const ev = classify(fullSleepDays.length, sleeps.length, pat.consistency);
      observations.push({
        ...base, insight_id: 'sleep-nap-window', insight_type: 'observation', category: 'sleep', title: 'Sleep pattern',
        description: `Your baby has tended to sleep most frequently between ${formatMinutesOfDay(start_minute, fmt)} and ${formatMinutesOfDay(start_minute + minutes, fmt)} — on ${pat.windowDays} of the last ${fullSleepDays.length} full days with sleep logged.`,
        evidence_level: ev, observation_count: pat.windowDays, days_covered: fullSleepDays.length,
        histogram: sleepHistogram, histogram_window: pat.window,
      });
    }
    const durs = sleeps.map(s => (s.duration_seconds || 0) / 60);
    const naps = durs.filter(x => x <= 180);
    const perDay = sleeps.length / sleepDays.size;
    const fullDays = [...sleepDays].filter(k => k !== today);
    const totals = fullDays.map(k => dayStats(d, k, now).sleepSeconds / 3600);
    const avgTotal = mean(totals);
    observations.push({
      ...base, insight_id: 'sleep-duration', insight_type: 'observation', category: 'sleep', title: 'Sleep sessions',
      description: `About ${perDay.toFixed(1)} sleep sessions per day${naps.length ? `, with naps averaging ${Math.round(mean(naps)!)} min` : ''}${avgTotal != null && fullDays.length >= 2 ? `. Total recorded sleep averaged ${avgTotal.toFixed(1)} h per full day logged` : ''}.`,
      evidence_level: classify(sleepDays.size, sleeps.length, 0.6), observation_count: sleeps.length, days_covered: sleepDays.size,
    });
    const ww = wakeWindows(d.sleeps.filter(s => s.status === 'completed' && inWin(s.start_datetime))).map(w => w.minutes).filter(m => m >= 10);
    if (ww.length >= 5) {
      const q1 = quantile(ww, 0.25)!, q3 = quantile(ww, 0.75)!, med = median(ww)!;
      const cv = (q3 - q1) / Math.max(1, med);
      observations.push({
        ...base, insight_id: 'sleep-wake-windows', insight_type: 'observation', category: 'sleep', title: 'Wake windows',
        description: `Time awake between recorded sleeps has typically been ${Math.round(roundTo(q1, 5))}–${Math.round(roundTo(q3, 5))} minutes (median ${Math.round(med)} min).`,
        evidence_level: classify(sleepDays.size, ww.length, cv < 0.5 ? 0.75 : 0.5), observation_count: ww.length, days_covered: sleepDays.size,
      });
    }
  } else needs.push(`Log sleep on at least ${MIN_DAYS} days (${sleepDays.size} so far) to see sleep patterns.`);

  // ================= FEEDING =================
  const fInts = intervals(feeds.map(f => f.start_datetime));
  if (feedDays.size >= MIN_DAYS && fInts.length >= 6) {
    const q1 = quantile(fInts, 0.25)!, q3 = quantile(fInts, 0.75)!, med = median(fInts)!;
    const spread = (q3 - q1) / med;
    const lo = hrs(q1), hi = hrs(q3);
    observations.push({
      ...base, insight_id: 'feed-interval', insight_type: 'observation', category: 'feeding', title: 'Feeding pattern',
      description: lo === hi ? `Your baby has generally been feeding about every ${lo} hours.` : `Your baby has generally been feeding every ${lo}–${hi} hours.`,
      evidence_level: classify(feedDays.size, fInts.length, spread < 0.35 ? 0.8 : spread < 0.6 ? 0.6 : 0.4), observation_count: fInts.length, days_covered: feedDays.size,
    });
    const full = [...feedDays].filter(k => k !== today);
    if (full.length >= 2) {
      const counts = full.map(k => dayStats(d, k, now).feedCount);
      observations.push({
        ...base, insight_id: 'feed-count', insight_type: 'observation', category: 'feeding', title: 'Feeds per day',
        description: `Between ${Math.min(...counts)} and ${Math.max(...counts)} feeds were logged per full day (average ${mean(counts)!.toFixed(1)}).`,
        evidence_level: classify(full.length, feeds.length, 0.6), observation_count: feeds.length, days_covered: full.length,
      });
    }
    const types = { breast: 0, expressed: 0, formula: 0 } as Record<string, number>;
    feeds.forEach(f => types[f.feeding_type]++);
    const used = Object.entries(types).filter(([, n]) => n > 0);
    if (used.length > 1) {
      const name: Record<string, string> = { breast: 'breastfeeds', expressed: 'expressed milk', formula: 'formula' };
      observations.push({
        ...base, insight_id: 'feed-types', insight_type: 'observation', category: 'feeding', title: 'Feeding types',
        description: 'Of ' + feeds.length + ' recorded feeds: ' + used.map(([k, n]) => `${Math.round((n / feeds.length) * 100)}% ${name[k]}`).join(', ') + '.',
        evidence_level: classify(feedDays.size, feeds.length, 0.7), observation_count: feeds.length, days_covered: feedDays.size,
      });
    }
    // change in frequency: last 3 full days vs earlier full days
    const fullSorted = full.sort();
    if (fullSorted.length >= 5) {
      const recent = fullSorted.slice(-3), earlier = fullSorted.slice(0, -3);
      const r = mean(recent.map(k => dayStats(d, k, now).feedCount))!, e = mean(earlier.map(k => dayStats(d, k, now).feedCount))!;
      if (Math.abs(r - e) >= 1.5) observations.push({
        ...base, insight_id: 'feed-change', insight_type: 'observation', category: 'feeding', title: 'Recent change',
        description: `Over the last 3 days, ${r > e ? 'more' : 'fewer'} feeds were logged per day (${r.toFixed(1)}) than in the days before (${e.toFixed(1)}).`,
        evidence_level: 'preliminary', observation_count: feeds.length, days_covered: fullSorted.length,
      });
    }
  } else needs.push(`Log feeds on at least ${MIN_DAYS} days (${feedDays.size} so far) to see feeding patterns.`);

  // ================= POO =================
  if (pooDays.size >= MIN_DAYS && poos.length >= 4) {
    const full = [...pooDays].filter(k => k !== today);
    const per = full.length ? mean(full.map(k => dayStats(d, k, now).pooCount)) : null;
    if (per != null) observations.push({
      ...base, insight_id: 'poo-frequency', insight_type: 'observation', category: 'poo', title: 'Bowel movements',
      description: `About ${per.toFixed(1)} bowel movements were logged per full day.`,
      evidence_level: classify(pooDays.size, poos.length, 0.6), observation_count: poos.length, days_covered: pooDays.size,
    });
    // timing association with the preceding feed
    const allFeeds = sortedFeeds(d);
    const lags: number[] = [];
    for (const p of poos) {
      const pt = new Date(p.datetime).getTime();
      const prev = [...allFeeds].reverse().find(f => new Date(f.start_datetime).getTime() <= pt);
      if (prev) { const lag = (pt - new Date(prev.start_datetime).getTime()) / 60000; if (lag <= 6 * 60) lags.push(lag); }
    }
    if (lags.length >= 4) {
      const med = median(lags)!; const q1 = quantile(lags, 0.25)!, q3 = quantile(lags, 0.75)!;
      const within = lags.filter(l => Math.abs(l - med) <= 45).length;
      if (within >= 3) observations.push({
        ...base, insight_id: 'poo-feed-timing', insight_type: 'observation', category: 'poo', title: 'Timing after feeds',
        description: `${within} of ${lags.length} recorded bowel movements happened about ${med < 60 ? Math.round(roundTo(med, 5)) + ' minutes' : hrs(med) + ' hours'} after the start of a feed (typical range ${Math.round(q1)}–${Math.round(q3)} min). This is a timing association, not evidence that one causes the other.`,
        evidence_level: classify(pooDays.size, within, within / lags.length), observation_count: within, days_covered: pooDays.size,
      });
    }
    // intake between bowel movements: how many feeds (and, for bottle-only stretches, how much milk) came between one poo and the next
    const fs = sortedFeeds(d); const ps = poos;
    const gaps: { feeds: number; ml: number; breast: boolean }[] = [];
    for (let i = 1; i < ps.length; i++) {
      const a = new Date(ps[i - 1].datetime).getTime(), b = new Date(ps[i].datetime).getTime();
      if (b - a > 36 * 3600e3) continue; // likely missing logs
      const between = fs.filter(f => { const x = new Date(f.start_datetime).getTime(); return x > a && x <= b; });
      gaps.push({ feeds: between.length, ml: between.reduce((s, f) => s + (f.feeding_type === 'breast' ? 0 : f.quantity_ml || 0), 0), breast: between.some(f => f.feeding_type === 'breast') });
    }
    const counted = gaps.filter(g => g.feeds > 0);
    if (counted.length >= 5) {
      const c = counted.map(g => g.feeds); const med = median(c)!; const lo = Math.round(quantile(c, 0.25)!), hi = Math.round(quantile(c, 0.75)!);
      const within = c.filter(x => x >= lo && x <= hi).length;
      if (within / c.length >= 0.6) observations.push({
        ...base, insight_id: 'poo-after-feeds', insight_type: 'observation', category: 'poo', title: 'Feeds between bowel movements',
        description: `Bowel movements have usually come after ${lo === hi ? `${lo}` : `${lo}–${hi}`} feed${hi === 1 ? '' : 's'} since the previous one (${within} of ${c.length} times, median ${med}). This shows a timing pattern, not that feeding causes it.`,
        evidence_level: classify(pooDays.size, c.length, within / c.length), observation_count: c.length, days_covered: pooDays.size,
      });
    }
    const bottle = gaps.filter(g => !g.breast && g.ml > 0).map(g => g.ml);
    if (bottle.length >= 5) {
      const med = median(bottle)!; const lo = roundTo(quantile(bottle, 0.25)!, 10), hi = roundTo(quantile(bottle, 0.75)!, 10);
      const within = bottle.filter(x => x >= lo - 5 && x <= hi + 5).length;
      if ((hi - lo) / Math.max(1, med) <= 0.5) observations.push({
        ...base, insight_id: 'poo-after-volume', insight_type: 'observation', category: 'poo', title: 'Bottle volume between bowel movements',
        description: `When only bottles were given in between, a bowel movement usually followed after about ${lo === hi ? `${lo}` : `${lo}–${hi}`} ml since the previous one (${within} of ${bottle.length} times). An association in your records, not a rule.`,
        evidence_level: classify(pooDays.size, bottle.length, within / bottle.length), observation_count: bottle.length, days_covered: pooDays.size,
      });
    } else if (gaps.some(g => !g.breast && g.ml > 0)) needs.push('Volume patterns appear after 5+ stretches between bowel movements with only bottle feeds logged (with ml).');
  } else needs.push(`Log bowel movements on at least ${MIN_DAYS} days (${pooDays.size} so far) to see patterns.`);

  // ================= PREDICTIONS =================
  if (enoughData) {
    const all = sortedFeeds(d);
    const recentInts = intervals(all.filter(f => new Date(f.start_datetime).getTime() >= now - 3 * 86400000).map(f => f.start_datetime));
    const useInts = recentInts.length >= 6 ? recentInts : fInts;
    const last = all[all.length - 1];
    if (last && useInts.length >= 6) {
      const med = median(useInts)!; const q1 = quantile(useInts, 0.25)!, q3 = quantile(useInts, 0.75)!;
      const unc = Math.max(15, roundTo((q3 - q1) / 2, 15));
      const at = new Date(new Date(last.start_datetime).getTime() + med * 60000);
      const passed = now > at.getTime() + unc * 60000;
      predictions.push({
        ...base, insight_id: 'predict-feed', insight_type: 'prediction', category: 'feeding', title: 'Next feed',
        description: passed
          ? `The typical interval since the last feed (${formatTime(last.start_datetime, tz, fmt)}) has passed. Estimates can’t account for today’s needs — follow your baby’s cues.`
          : `Based on recent patterns, the next feed may occur around ${formatTime(at, tz, fmt)} (±${unc} min).`,
        predicted_at: passed ? undefined : at.toISOString(), uncertainty_minutes: unc,
        evidence_level: classify(feedDays.size, useInts.length, 0.6), observation_count: useInts.length, days_covered: feedDays.size,
        limited_data_note: useInts.length < 12 ? `Based on only ${useInts.length} feed intervals.` : undefined,
      });
    }
    const allSleeps = completedSleeps(d);
    const ww = wakeWindows(allSleeps.filter(s => inWin(s.start_datetime))).map(w => w.minutes).filter(m => m >= 10);
    const active = d.sleeps.find(s => s.status !== 'completed');
    const lastSleep = [...allSleeps].sort((a, b) => +new Date(a.end_datetime!) - +new Date(b.end_datetime!)).pop();
    if (!active && lastSleep && ww.length >= 5) {
      const med = median(ww)!; const q1 = quantile(ww, 0.25)!, q3 = quantile(ww, 0.75)!;
      const unc = Math.max(15, roundTo((q3 - q1) / 2, 15));
      const at = new Date(new Date(lastSleep.end_datetime!).getTime() + med * 60000);
      const passed = now > at.getTime() + unc * 60000;
      predictions.push({
        ...base, insight_id: 'predict-sleep', insight_type: 'prediction', category: 'sleep', title: 'Next sleep',
        description: passed
          ? `Your baby has been awake longer than the usual recorded wake window (${Math.round(q1)}–${Math.round(q3)} min).`
          : `Based on recent wake windows, the next sleep may start around ${formatTime(at, tz, fmt)} (±${unc} min).`,
        predicted_at: passed ? undefined : at.toISOString(), uncertainty_minutes: unc,
        evidence_level: classify(sleepDays.size, ww.length, 0.6), observation_count: ww.length, days_covered: sleepDays.size,
        limited_data_note: ww.length < 12 ? `Based on only ${ww.length} wake windows.` : undefined,
      });
    }
    const pInts = intervals(sortedPoos(d).filter(p => inWin(p.datetime)).map(p => p.datetime), 36 * 60);
    const lastP = sortedPoos(d).pop();
    if (lastP && pInts.length >= 4) {
      const q1 = quantile(pInts, 0.25)!, q3 = quantile(pInts, 0.75)!;
      const a = new Date(new Date(lastP.datetime).getTime() + q1 * 60000), b = new Date(new Date(lastP.datetime).getTime() + q3 * 60000);
      predictions.push({
        ...base, insight_id: 'predict-poo', insight_type: 'prediction', category: 'poo', title: 'Next bowel movement',
        description: now > b.getTime()
          ? `It has been longer than the usual recorded interval between bowel movements (${hrs(q1)}–${hrs(q3)} h). Intervals naturally vary.`
          : `The next bowel movement may occur within the usual observed interval, roughly ${formatTime(a, tz, fmt)}–${formatTime(b, tz, fmt)}.`,
        predicted_at: a.toISOString(), uncertainty_minutes: Math.round((q3 - q1) / 2),
        evidence_level: classify(pooDays.size, pInts.length, 0.5), observation_count: pInts.length, days_covered: pooDays.size,
        limited_data_note: pInts.length < 10 ? `Based on only ${pInts.length} intervals; bowel patterns vary a lot.` : undefined,
      });
    }
  }

  // ================= TRENDS (this week vs last week) =================
  const wk = (from: number, to: number) => keyRange(addDays(today, -to), addDays(today, -from));
  const avgOver = (ks: string[], f: (s: ReturnType<typeof dayStats>) => number, has: Set<string>) => {
    const vals = ks.filter(k => has.has(k)).map(k => f(dayStats(d, k, now)));
    return vals.length >= 2 ? mean(vals) : null;
  };
  const allFeedDays = new Set(d.feeds.map(f => dateKey(f.start_datetime, tz)));
  const allSleepDays = new Set(d.sleeps.map(s => dateKey(s.start_datetime, tz)));
  const allPooDays = new Set(d.poos.map(p => dateKey(p.datetime, tz)));
  const thisW = wk(1, 7), lastW = wk(8, 14);
  const trends: Trend[] = [
    { label: 'Feeds per day', unit: '', thisWeek: avgOver(thisW, s => s.feedCount, allFeedDays), lastWeek: avgOver(lastW, s => s.feedCount, allFeedDays), format: n => n.toFixed(1) },
    { label: 'Sleep per day', unit: 'h', thisWeek: avgOver(thisW, s => s.sleepSeconds / 3600, allSleepDays), lastWeek: avgOver(lastW, s => s.sleepSeconds / 3600, allSleepDays), format: n => n.toFixed(1) + ' h' },
    { label: 'Bowel movements per day', unit: '', thisWeek: avgOver(thisW, s => s.pooCount, allPooDays), lastWeek: avgOver(lastW, s => s.pooCount, allPooDays), format: n => n.toFixed(1) },
  ];

  let overview: string | null = null;
  if (enoughData && observations.length) {
    const parts: string[] = [];
    const fi = observations.find(o => o.insight_id === 'feed-interval'); if (fi) parts.push(fi.description.replace('Your baby has generally been ', '').replace(/\.$/, ''));
    const sw = observations.find(o => o.insight_id === 'sleep-nap-window'); if (sw) parts.push('most sleep ' + sw.description.split('between ')[1]?.split(' —')[0].replace(/^/, 'between '));
    overview = parts.length ? `Over the last ${dataDays.length} days with records: ${parts.join('; ')}.` : `Patterns are starting to form across ${dataDays.length} days of records.`;
    if (missingDays.length) overview += ` ${missingDays.length} day${missingDays.length > 1 ? 's' : ''} in this period had no records, which reduces confidence.`;
  }
  if (!enoughData) needs.unshift(`Insights begin after ${MIN_DAYS} days of logging — ${dataDays.length} day${dataDays.length === 1 ? '' : 's'} recorded in the last week.`);

  return { enoughData, daysWithData: dataDays.length, missingDays, windowStart, windowEnd, observations, predictions, overview, trends, needs, sleepHistogram };
}

/** Daytime runs 06:00–21:00 in the baby's time zone; the rest is night. Same split as the chart's shading. */
export const DAY_HOURS = { start: 6, end: 21 };

export interface SleepPattern {
  fullDays: string[];          // days (of the ones given) that a completed sleep overlaps
  histogram: number[];         // 24 buckets, avg minutes asleep per local hour over fullDays
  window?: { start_minute: number; minutes: number }; // usual 3–4 h sleep window, if consistent enough
  windowDays: number;          // full days with ≥ 30 min of sleep in that window
  consistency: number;         // windowDays / fullDays
}

/**
 * Average minutes asleep per hour and the most common 3-hour sleep window (it may cross midnight), over the given
 * full days. A day counts if any completed sleep overlaps it, so sleep running past midnight counts on both days.
 * The window is only reported when it holds ≥ 30 min of sleep on at least MIN_DAYS days and 60 % of the days; it
 * grows to 4 h when the next hour also often has sleep.
 */
export function sleepPattern(doneSleeps: SleepEntry[], dayKeys: string[], tz: string, now: number): SleepPattern {
  const bounds = (k: string): [number, number] => [dayStart(k, tz).getTime(), dayStart(addDays(k, 1), tz).getTime()];
  const fullDays = dayKeys.filter(k => doneSleeps.some(s => sleepSecondsIn(s, ...bounds(k), now) > 0));
  const histogram = new Array(24).fill(0);
  const sleepIn = (a: number, b: number) => doneSleeps.reduce((acc, s) => acc + sleepSecondsIn(s, a, b, now) / 60, 0);
  if (!fullDays.length) return { fullDays, histogram, windowDays: 0, consistency: 0 };
  for (const k of fullDays) {
    const ds = dayStart(k, tz).getTime();
    for (let h = 0; h < 24; h++) { const a = ds + h * 3600000; histogram[h] += sleepIn(a, a + 3600000); }
  }
  for (let h = 0; h < 24; h++) histogram[h] = Math.min(60, histogram[h] / fullDays.length);

  // scored by the share of full days with at least 30 min of sleep in the window
  let best = { start: 0, days: 0, minutes: 0 };
  for (let st = 0; st < 24 * 60; st += 30) {
    let daysHit = 0, total = 0;
    for (const k of fullDays) {
      const a = dayStart(k, tz).getTime() + st * 60000;
      const m = sleepIn(a, a + 180 * 60000);
      if (m >= 30) daysHit++;
      total += m;
    }
    if (daysHit > best.days || (daysHit === best.days && total > best.minutes)) best = { start: st, days: daysHit, minutes: total };
  }
  const consistency = best.days / fullDays.length;
  if (!(fullDays.length >= MIN_DAYS && best.days >= MIN_DAYS && consistency >= 0.6)) return { fullDays, histogram, windowDays: best.days, consistency };
  let hit4 = 0;
  for (const k of fullDays) { const a = dayStart(k, tz).getTime() + (best.start + 180) * 60000; if (sleepIn(a, a + 3600000) >= 20) hit4++; }
  const minutes = hit4 / fullDays.length >= 0.6 ? 240 : 180;
  return { fullDays, histogram, window: { start_minute: best.start, minutes }, windowDays: best.days, consistency };
}

// ================= LONG-RANGE SLEEP (Bebig Plus) =================
export const LONG_DAYS = 28;

export interface SleepChange { id: 'total' | 'day' | 'night' | 'longest' | 'count'; label: string; before: number; after: number; format: (n: number) => string; changed: boolean }
export interface LongSleepReport {
  windowStart: string; windowEnd: string; // the last 28 full days (today excluded)
  pattern: SleepPattern;
  description: string | null;
  note: string | null;                    // shown when history is still short
  comparison: {
    recentStart: string; recentEnd: string; earlierStart: string; earlierEnd: string;
    recentDays: number; earlierDays: number;
    rows: SleepChange[];                  // empty until both weeks have enough days
    summary: string | null;
    needs: string | null;
  };
}

const COMPARE_MIN_DAYS = 3;
const dur = (min: number) => formatDuration(Math.round(min / 5) * 5 * 60);

/**
 * Sleep over the last 4 weeks: the same chart and usual window as the 7-day view, plus "what's changed":
 * the last 7 full days compared with the 7 full days four weeks ago (days 22–28 back). Averages are per day with
 * sleep logged, so a day with nothing logged doesn't pull them down.
 */
export function buildLongSleep(d: Data, fmt: TimeFormat = '24h', now = Date.now()): LongSleepReport {
  const tz = d.baby.timezone;
  const today = dateKey(new Date(now), tz);
  const windowStart = addDays(today, -LONG_DAYS), windowEnd = addDays(today, -1);
  const done = d.sleeps.filter(s => s.status === 'completed' && s.end_datetime);
  const pattern = sleepPattern(done, keyRange(windowStart, windowEnd), tz, now);

  let description: string | null = null;
  if (pattern.window) {
    const { start_minute, minutes } = pattern.window;
    description = `Over the last 4 weeks, your baby has tended to sleep most between ${formatMinutesOfDay(start_minute, fmt)} and ${formatMinutesOfDay(start_minute + minutes, fmt)} — on ${pattern.windowDays} of ${pattern.fullDays.length} full days with sleep logged.`;
  } else if (pattern.fullDays.length >= MIN_DAYS) {
    description = `Over the last 4 weeks, sleep hasn’t fallen in the same few hours on most days. That’s common while a routine is still changing.`;
  }
  const note = pattern.fullDays.length < MIN_DAYS
    ? `Log sleep on at least ${MIN_DAYS} full days to see the 4-week view (${pattern.fullDays.length} so far).`
    : pattern.fullDays.length < 14 ? `Only ${pattern.fullDays.length} full days with sleep logged in the last 4 weeks so far, so this view fills in as you keep logging.` : null;

  // ---- per-day figures ----
  const at = (k: string, h: number) => { const { y, m, d: dd } = parseKey(k); return zonedToUtc(y, m, dd, h, 0, tz).getTime(); };
  const sleepIn = (a: number, b: number) => done.reduce((acc, s) => acc + sleepSecondsIn(s, a, b, now) / 60, 0);
  const startsOn = (k: string) => done.filter(s => dateKey(s.start_datetime, tz) === k);
  const total = (k: string) => sleepIn(dayStart(k, tz).getTime(), dayStart(addDays(k, 1), tz).getTime());
  const day = (k: string) => sleepIn(at(k, DAY_HOURS.start), at(k, DAY_HOURS.end));
  // the night that starts on day k (21:00 → 06:00 next day); only nights that are over
  const nightEnd = (k: string) => at(addDays(k, 1), DAY_HOURS.start);
  const night = (k: string) => sleepIn(at(k, DAY_HOURS.end), nightEnd(k));
  const longest = (k: string) => Math.max(0, ...startsOn(k).map(s => sleepSecondsIn(s, -Infinity, Infinity, now) / 60));
  const count = (k: string) => startsOn(k).length;

  const recentStart = addDays(today, -7), recentEnd = windowEnd;
  const earlierStart = windowStart, earlierEnd = addDays(today, -LONG_DAYS + 6);
  const has = new Set(pattern.fullDays);
  const recentKeys = keyRange(recentStart, recentEnd).filter(k => has.has(k));
  const earlierKeys = keyRange(earlierStart, earlierEnd).filter(k => has.has(k));
  const avg = (ks: string[], f: (k: string) => number) => mean(ks.map(f)) ?? 0;
  // nights: the night must be over and some of it logged
  const nights = (ks: string[]) => ks.filter(k => nightEnd(k) <= now && night(k) > 0);

  const rows: SleepChange[] = [];
  let summary: string | null = null, needs: string | null = null;
  if (recentKeys.length >= COMPARE_MIN_DAYS && earlierKeys.length >= COMPARE_MIN_DAYS) {
    const mk = (id: SleepChange['id'], label: string, before: number, after: number, minDiff: number, format: (n: number) => string): SleepChange =>
      ({ id, label, before, after, format, changed: Math.abs(after - before) >= minDiff });
    rows.push(mk('total', 'Sleep per day', avg(earlierKeys, total), avg(recentKeys, total), 20, dur));
    rows.push(mk('day', 'Daytime sleep', avg(earlierKeys, day), avg(recentKeys, day), 20, dur));
    const rn = nights(recentKeys), en = nights(earlierKeys);
    if (rn.length >= COMPARE_MIN_DAYS && en.length >= COMPARE_MIN_DAYS) rows.push(mk('night', 'Night sleep', avg(en, night), avg(rn, night), 20, dur));
    rows.push(mk('longest', 'Longest stretch', avg(earlierKeys, longest), avg(recentKeys, longest), 15, dur));
    rows.push(mk('count', 'Sleeps per day', avg(earlierKeys, count), avg(recentKeys, count), 0.5, n => n.toFixed(1)));

    const parts: string[] = [];
    // when daytime and night sleep both changed, the total adds little and makes the sentence long
    const dayNight = rows.filter(x => (x.id === 'day' || x.id === 'night') && x.changed).length === 2;
    for (const r of rows.filter(x => x.changed && !(dayNight && x.id === 'total'))) {
      const diff = r.after - r.before, up = diff > 0;
      if (r.id === 'longest') parts.push(`the longest stretch is ${dur(Math.abs(diff))} ${up ? 'longer' : 'shorter'}`);
      else if (r.id === 'count') { const n = Math.abs(diff); parts.push(`${n.toFixed(1).replace(/\.0$/, '')} ${up ? 'more' : 'fewer'} sleep${n === 1 ? '' : 's'} a day`); }
      else parts.push(`${dur(Math.abs(diff))} ${up ? 'more' : 'less'} ${r.id === 'total' ? 'sleep in total' : r.id === 'day' ? 'daytime sleep' : 'night sleep'}`);
    }
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    summary = parts.length ? `Compared with 4 weeks ago: ${list}.` : 'Sleep looks much the same as 4 weeks ago.';
  } else {
    needs = `The comparison appears once sleep is logged on at least ${COMPARE_MIN_DAYS} days both in the last week and 4 weeks ago (${recentKeys.length} and ${earlierKeys.length} so far).`;
  }
  return { windowStart, windowEnd, pattern, description, note, comparison: { recentStart, recentEnd, earlierStart, earlierEnd, recentDays: recentKeys.length, earlierDays: earlierKeys.length, rows, summary, needs } };
}

// ================= NIGHT FEEDS =================
/** A night starts on day k at 21:00 and ends at 06:00 the next day (the same split as the sleep chart). */
export const NIGHT_HOURS = 24 - DAY_HOURS.end + DAY_HOURS.start; // 9 hours: 21:00–06:00
export const NIGHT_NIGHTS = 7;
const NIGHT_WEEK_MIN_NIGHTS = 3;

export interface NightWeek { start: string; end: string; nights: number; average: number } // start/end = the days the first/last night begin on
export interface NightFeedsReport {
  windowStart: string; windowEnd: string; // the days the first and last night of the window begin on
  nights: { key: string; count: number }[]; // nights with feeds logged around them (oldest first)
  feedCount: number;                        // night feeds in those nights
  average: number;
  min: number; max: number;
  hours: number[];                          // NIGHT_HOURS values: average feeds per night in each hour, starting at 21:00
  busy: { startHour: number; endHour: number } | null; // the busiest two hours in a row (local hours, may pass midnight)
  description: string | null;
  note: string | null;
  evidence: Evidence;
  weeks: NightWeek[];                       // 7-night blocks, newest first (only built for the long view)
  change: string | null;                    // newest block vs. the one before it
}

/**
 * Night feeds: how many feeds start between 21:00 and 06:00, which hours they fall in and how that moves week to week.
 * Only nights that are over count, and a night only counts when something was logged around it (a feed between noon
 * the day before and noon the day after), so a night nobody logged isn't read as "no feeds". Every logged feed is
 * counted, so a breastfeed followed by a bottle a few minutes later shows as two.
 */
export function buildNightFeeds(d: Data, fmt: TimeFormat = '24h', now = Date.now(), nightsWanted = NIGHT_NIGHTS): NightFeedsReport {
  const tz = d.baby.timezone;
  const today = dateKey(new Date(now), tz);
  const at = (k: string, h: number) => { const { y, m, d: dd } = parseKey(k); return zonedToUtc(y, m, dd, h, 0, tz).getTime(); };
  const nightStart = (k: string) => at(k, DAY_HOURS.end), nightEnd = (k: string) => at(addDays(k, 1), DAY_HOURS.start);
  const times = d.feeds.map(f => new Date(f.start_datetime).getTime()).sort((a, b) => a - b);

  // the most recent finished nights, newest first
  const keys: string[] = [];
  for (let i = 1; keys.length < nightsWanted; i++) { const k = addDays(today, -i); if (nightEnd(k) <= now) keys.push(k); }
  const counted = keys.map(k => {
    const around = times.some(t => t >= at(k, 12) && t < at(addDays(k, 1), 12));
    return { key: k, around, count: times.filter(t => t >= nightStart(k) && t < nightEnd(k)).length };
  }).filter(n => n.around);
  const nights = counted.map(({ key, count }) => ({ key, count })).reverse();

  const hours = new Array(NIGHT_HOURS).fill(0);
  for (const k of counted) for (const t of times) if (t >= nightStart(k.key) && t < nightEnd(k.key)) hours[Math.min(NIGHT_HOURS - 1, Math.floor((t - nightStart(k.key)) / 3600000))]++;
  const n = nights.length;
  for (let i = 0; i < hours.length; i++) hours[i] = n ? hours[i] / n : 0;
  const counts = nights.map(x => x.count);
  const feedCount = counts.reduce((a, b) => a + b, 0);
  const average = n ? feedCount / n : 0;
  const med = median(counts) ?? 0;
  const consistency = n ? counts.filter(c => Math.abs(c - med) <= 1).length / n : 0;

  // busiest two hours in a row
  let busy: NightFeedsReport['busy'] = null;
  if (feedCount > 0) {
    let best = 0;
    for (let i = 0; i + 1 < hours.length; i++) if (hours[i] + hours[i + 1] > hours[best] + (hours[best + 1] ?? 0)) best = i;
    const h = (i: number) => (DAY_HOURS.end + i) % 24;
    busy = { startHour: h(best), endHour: h(best + 2) };
  }

  let description: string | null = null, note: string | null = null;
  if (n >= MIN_DAYS) {
    const range = Math.min(...counts) === Math.max(...counts) ? `${counts[0]}` : `${Math.min(...counts)}–${Math.max(...counts)}`;
    description = `Over the last ${n} nights, ${average === 0 ? 'no feeds were logged' : `about ${average.toFixed(1)} feeds a night were logged (${range})`} between ${formatMinutesOfDay(DAY_HOURS.end * 60, fmt)} and ${formatMinutesOfDay(DAY_HOURS.start * 60, fmt)}.`;
    if (busy) description += ` They were most often between ${formatMinutesOfDay(busy.startHour * 60, fmt)} and ${formatMinutesOfDay(busy.endHour * 60, fmt)}.`;
  } else note = `Log feeds around at least ${MIN_DAYS} nights to see this (${n} so far).`;
  if (n >= MIN_DAYS && n < nightsWanted) note = `Only ${n} of the last ${nightsWanted} nights have feeds logged around them, so this fills in as you keep logging.`;

  // 7-night blocks for the long view
  const weeks: NightWeek[] = [];
  if (nightsWanted > NIGHT_NIGHTS) {
    for (let j = 0; j * NIGHT_NIGHTS < keys.length; j++) {
      const block = counted.filter(c => { const i = keys.indexOf(c.key); return i >= j * NIGHT_NIGHTS && i < (j + 1) * NIGHT_NIGHTS; });
      const inBlock = keys.slice(j * NIGHT_NIGHTS, (j + 1) * NIGHT_NIGHTS);
      if (block.length >= NIGHT_WEEK_MIN_NIGHTS) weeks.push({ start: inBlock[inBlock.length - 1], end: inBlock[0], nights: block.length, average: block.reduce((a, b) => a + b.count, 0) / block.length });
    }
  }
  let change: string | null = null;
  if (weeks.length >= 2 && weeks[0].end === keys[0] && weeks[1].end === keys[NIGHT_NIGHTS]) { // the two newest blocks, side by side
    const diff = weeks[0].average - weeks[1].average;
    change = Math.abs(diff) < 0.5
      ? `Night feeds look much the same as the week before (about ${weeks[0].average.toFixed(1)} a night).`
      : `${diff > 0 ? 'More' : 'Fewer'} night feeds than the week before: about ${weeks[0].average.toFixed(1)} a night, ${diff > 0 ? 'up' : 'down'} from ${weeks[1].average.toFixed(1)}.`;
  }
  return {
    windowStart: nights[0]?.key ?? today, windowEnd: nights[n - 1]?.key ?? today, nights, feedCount, average,
    min: n ? Math.min(...counts) : 0, max: n ? Math.max(...counts) : 0, hours, busy, description, note,
    evidence: classify(n, feedCount, consistency), weeks, change,
  };
}

export { minutesOfDay };
