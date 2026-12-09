import React, { useMemo, useState } from 'react';
import { useBaby } from '../ui/hooks';
import { useNav } from '../ui/nav';
import { useNow, Segmented, Empty, NotMedicalAdvice } from '../ui/ui';
import { IMoon, IBottle, IPoo, ISparkle, IChart, IInfo } from '../ui/icons';
import { buildInsights, buildLongSleep, buildNightFeeds, EVIDENCE_LABEL, DAY_HOURS, NIGHT_NIGHTS } from '../lib/insights';
import type { LongSleepReport, NightFeedsReport } from '../lib/insights';
import { formatDateKey, formatTime, formatMinutesOfDay } from '../lib/time';
import type { AIInsight } from '../lib/types';
import { usePlus, PlusLock, PlusBadge, PlusNote, TrialNudge } from '../ui/plus';

const CAT_ICON = { sleep: <IMoon />, feeding: <IBottle />, poo: <IPoo />, overview: <ISparkle /> };

const NIGHT_START = DAY_HOURS.end, NIGHT_END = DAY_HOURS.start; // shaded for context only

/** Hour label for the axis: "06" in 24h, "6am" in 12h; 24 is midnight at the end of the day. */
function hourLabel(h: number, fmt: '24h' | '12h') {
  if (fmt === '24h') return String(h).padStart(2, '0');
  const hh = h % 24; return `${hh % 12 === 0 ? 12 : hh % 12}${hh < 12 ? 'am' : 'pm'}`;
}

/** True if hour h (00–23) overlaps the window, which may run past midnight. */
function inWindow(h: number, w?: { start_minute: number; minutes: number }) {
  if (!w) return false;
  const a = w.start_minute, b = w.start_minute + w.minutes;
  return [h * 60, h * 60 + 1440].some(x => x < b && x + 60 > a);
}

function Histogram({ data, win, fmt }: { data: number[]; win?: { start_minute: number; minutes: number }; fmt: '24h' | '12h' }) {
  const winText = win ? `${formatMinutesOfDay(win.start_minute, fmt)}–${formatMinutesOfDay(win.start_minute + win.minutes, fmt)}` : null;
  return (
    <div className="histo" role="img" aria-label={`Average minutes asleep in each hour of the day, midnight to midnight${winText ? `. Highlighted: ${winText}, the usual sleep window` : ''}.`}>
      <div className="histo-plot">
        <span className="histo-night" style={{ left: 0, width: `${(NIGHT_END / 24) * 100}%` }} />
        <span className="histo-night" style={{ left: `${(NIGHT_START / 24) * 100}%`, width: `${((24 - NIGHT_START) / 24) * 100}%` }} />
        <div className="histo-bars">{data.map((v, h) => <span key={h} className={inWindow(h, win) ? 'on' : undefined} style={{ height: `${Math.max(4, (Math.min(60, v) / 60) * 100)}%` }} title={`${String(h).padStart(2, '0')}:00 · ${Math.round(v)} min`} />)}</div>
      </div>
      <div className="histo-axis" aria-hidden="true">{[0, 6, 12, 18, 24].map(h => <span key={h} style={{ left: `${(h / 24) * 100}%` }}>{hourLabel(h, fmt)}</span>)}</div>
      <div className="histo-legend" aria-hidden="true">
        {winText && <span><i className="sw sw-on" />{winText}, usual sleep window</span>}
        <span><i className="sw sw-night" />Night ({hourLabel(NIGHT_START, fmt)}–{hourLabel(NIGHT_END, fmt)})</span>
      </div>
      <p className="muted tiny">Average minutes asleep each hour, full days only.</p>
    </div>
  );
}

function InsightCard({ i, fmt, tz, long }: { i: AIInsight; fmt: '24h' | '12h'; tz: string; long?: LongSleepReport }) {
  const [range, setRange] = useState<'7d' | '4w'>('7d');
  const plus = usePlus(); const ctx = useBaby();
  const showRange = !!long && !!i.histogram; // the Sleep pattern card
  const in4w = showRange && range === '4w';
  const canLong = !!plus?.can('long_trends');
  const name = ctx?.baby.name.split(' ')[0] ?? 'your baby';
  const evBadge = (style?: React.CSSProperties) => <span className={`badge ev-${i.evidence_level}`} style={style}>{EVIDENCE_LABEL[i.evidence_level]}</span>;
  return (
    <article className={`card insight ins-${i.category}`}>
      {/* Sleep pattern card: the badge and the sentence go below the chart, so the chart sits at the same spot in both periods */}
      <header><span className={`ins-ic ic-${i.category}`}>{CAT_ICON[i.category]}</span><h3>{i.title}</h3>{!showRange && evBadge()}</header>
      {showRange && <Segmented label="Sleep pattern period" value={range} onChange={setRange} options={[{ value: '7d', label: 'Last 7 days' }, { value: '4w', label: <>Last 4 weeks <PlusBadge /></> }]} />}
      {!in4w && <>
        {!showRange && <p>{i.description}</p>}
        {i.histogram && <Histogram data={i.histogram} win={i.histogram_window} fmt={fmt} />}
        {showRange && <><p style={{ marginTop: 10 }}>{evBadge({ marginLeft: 0 })}</p><p>{i.description}</p></>}
        {i.limited_data_note && <p className="muted small"><IInfo size={14} /> {i.limited_data_note}</p>}
        <footer className="muted tiny">
          {i.observation_count} observation{i.observation_count === 1 ? '' : 's'} · {i.days_covered} day{i.days_covered === 1 ? '' : 's'} · {formatDateKey(i.date_range_start, 'short')}–{formatDateKey(i.date_range_end, 'short')} · updated {formatTime(i.generated_at, tz, fmt)}
        </footer>
      </>}
      {in4w && !canLong && <PlusLock title="The 4-week view is part of Bebig Plus" text={`See ${name}’s sleep over the last 4 weeks, and what’s changed since 4 weeks ago.`} />}
      {in4w && canLong && long && <LongSleep r={long} fmt={fmt} />}
    </article>
  );
}

function LongSleep({ r, fmt }: { r: LongSleepReport; fmt: '24h' | '12h' }) {
  const c = r.comparison; const p = r.pattern;
  return (
    <div className="long-sleep">
      {p.fullDays.length > 0 && <Histogram data={p.histogram} win={p.window} fmt={fmt} />}
      {r.description && <p>{r.description}</p>}
      {r.note && <p className="muted small"><IInfo size={14} /> {r.note}</p>}
      <h4>What’s changed</h4>
      {c.summary ? <>
        <p>{c.summary}</p>
        <div className="trend-rows">
          {c.rows.map(x => (
            <div key={x.id} className="trend-row">
              <span>{x.label}</span>
              <span className="trend-vals">
                <span><em className="muted tiny">4 wks ago</em> {x.format(x.before)}</span>
                <span><em className="muted tiny">Last 7d</em> <strong>{x.format(x.after)}</strong></span>
              </span>
            </div>
          ))}
        </div>
        <p className="muted tiny">Average per day with sleep logged: the last 7 days ({formatDateKey(c.recentStart, 'short')}–{formatDateKey(c.recentEnd, 'short')}) vs. {formatDateKey(c.earlierStart, 'short')}–{formatDateKey(c.earlierEnd, 'short')}. Daytime is {String(DAY_HOURS.start).padStart(2, '0')}:00–{DAY_HOURS.end}:00.</p>
      </> : <p className="muted small">{c.needs}</p>}
      <footer className="muted tiny">{p.fullDays.length} day{p.fullDays.length === 1 ? '' : 's'} with sleep · {formatDateKey(r.windowStart, 'short')}–{formatDateKey(r.windowEnd, 'short')}</footer>
    </div>
  );
}

/** Average feeds per night in each hour of the night (21:00 → 06:00), with the busiest two hours in a row highlighted. */
function NightChart({ r, fmt }: { r: NightFeedsReport; fmt: '24h' | '12h' }) {
  const max = Math.max(0.5, ...r.hours);
  const startH = DAY_HOURS.end;
  const inBusy = (h: number) => !!r.busy && (h === r.busy.startHour || h === (r.busy.startHour + 1) % 24);
  const label = r.hours.map((v, i) => `${hourLabel((startH + i) % 24, fmt)}:00 ${v.toFixed(1)}`).join(', ');
  return (
    <div className="nf" role="img" aria-label={`Average night feeds per night in each hour, from ${hourLabel(startH, fmt)} to ${hourLabel(DAY_HOURS.start, fmt)}: ${label}.`}>
      <div className="nf-plot">
        {r.hours.map((v, i) => { const h = (startH + i) % 24; return (
          <div key={i} className="nf-col" title={`${String(h).padStart(2, '0')}:00 · ${v.toFixed(1)} feeds a night`}>
            <span className="nf-val">{v >= 0.05 ? v.toFixed(1) : ''}</span>
            <span className={`nf-bar${inBusy(h) ? ' on' : ''}`} style={{ height: `${Math.max(3, (v / max) * 72)}px` }} />
          </div>
        ); })}
      </div>
      <div className="nf-hours" aria-hidden="true">{r.hours.map((_, i) => <span key={i}>{hourLabel((startH + i) % 24, fmt)}</span>)}</div>
      <div className="histo-legend" aria-hidden="true"><span><i className="sw sw-feed" />Busiest two hours</span></div>
      <p className="muted tiny">Average feeds per night that started in each hour.</p>
    </div>
  );
}

/** Average night feeds for each 7-night block, oldest to newest. */
function NightWeeks({ r }: { r: NightFeedsReport }) {
  const weeks = [...r.weeks].reverse();
  const max = Math.max(1, ...weeks.map(w => w.average));
  return (
    <div className="nf nf-weeks" role="img" aria-label={`Average night feeds per night, week by week: ${weeks.map(w => `week from ${formatDateKey(w.start, 'short')} ${w.average.toFixed(1)}`).join(', ')}.`}>
      <div className="nf-plot">
        {weeks.map(w => (
          <div key={w.start} className="nf-col" title={`${formatDateKey(w.start, 'short')}–${formatDateKey(w.end, 'short')} · ${w.nights} nights`}>
            <span className="nf-val">{w.average.toFixed(1)}</span>
            <span className="nf-bar on" style={{ height: `${Math.max(3, (w.average / max) * 72)}px` }} />
          </div>
        ))}
      </div>
      <div className="nf-hours" aria-hidden="true">{weeks.map(w => <span key={w.start}>{formatDateKey(w.start, 'short')}</span>)}</div>
      <p className="muted tiny">Average feeds a night in each 7-night block, starting on the date shown. Blocks with fewer than 3 logged nights are left out.</p>
    </div>
  );
}

function NightFeedsCard({ week, long, fmt, tz, now }: { week: NightFeedsReport; long: NightFeedsReport; fmt: '24h' | '12h'; tz: string; now: number }) {
  const [range, setRange] = useState<'7n' | '4w'>('7n');
  const plus = usePlus(); const ctx = useBaby();
  const canLong = !!plus?.can('long_trends');
  const name = ctx?.baby.name.split(' ')[0] ?? 'your baby';
  const in4w = range === '4w';
  const r = in4w ? long : week;
  const badge = <span className={`badge ev-${r.evidence}`} style={{ marginLeft: 0 }}>{EVIDENCE_LABEL[r.evidence]}</span>;
  return (
    <article className="card insight ins-feeding">
      <header><span className="ins-ic ic-feeding"><IMoon /></span><h3>Night feeds</h3></header>
      <Segmented label="Night feeds period" value={range} onChange={setRange} options={[{ value: '7n', label: `Last ${NIGHT_NIGHTS} nights` }, { value: '4w', label: <>Last 4 weeks <PlusBadge /></> }]} />
      {in4w && !canLong ? <PlusLock title="The 4-week view is part of Bebig Plus" text={`See ${name}’s night feeds over the last 4 weeks, week by week.`} /> : <>
        {r.nights.length >= 3 ? <>
          <NightChart r={r} fmt={fmt} />
          <p style={{ marginTop: 10 }}>{badge}</p>
          <p>{r.description}</p>
          {in4w && <>
            <h4 className="nf-h">Week by week</h4>
            {r.weeks.length >= 2 ? <><NightWeeks r={r} />{r.change && <p>{r.change}</p>}</> : <p className="muted small">The week-by-week view appears once at least two 7-night blocks have 3 or more nights logged.</p>}
          </>}
        </> : null}
        {r.note && <p className="muted small"><IInfo size={14} /> {r.note}</p>}
        <p className="muted tiny">Night is {String(DAY_HOURS.end).padStart(2, '0')}:00–{String(DAY_HOURS.start).padStart(2, '0')}:00. Every logged feed counts, so a breastfeed followed by a bottle shows as two.</p>
        <footer className="muted tiny">
          {r.feedCount} night feed{r.feedCount === 1 ? '' : 's'} · {r.nights.length} night{r.nights.length === 1 ? '' : 's'}{r.nights.length ? ` · ${formatDateKey(r.windowStart, 'short')}–${formatDateKey(r.windowEnd, 'short')}` : ''} · updated {formatTime(new Date(now).toISOString(), tz, fmt)}
        </footer>
      </>}
    </article>
  );
}

export function Insights() {
  const ctx = useBaby(); const nav = useNav(); const now = useNow(60000); const plus = usePlus();
  const [tab, setTab] = useState<'overview' | 'patterns' | 'predictions' | 'trends'>('overview');
  const [cat, setCat] = useState<'all' | 'sleep' | 'feeding' | 'poo'>('all');
  const rep = useMemo(() => ctx ? buildInsights(ctx.data, ctx.prefs.time_format, now) : null, [ctx, now]);
  const long = useMemo(() => ctx ? buildLongSleep(ctx.data, ctx.prefs.time_format, now) : undefined, [ctx, now]);
  const nightWeek = useMemo(() => ctx ? buildNightFeeds(ctx.data, ctx.prefs.time_format, now) : undefined, [ctx, now]);
  const nightLong = useMemo(() => ctx ? buildNightFeeds(ctx.data, ctx.prefs.time_format, now, 28) : undefined, [ctx, now]);
  if (!ctx || !rep || !plus) return null;
  const canPredict = plus.can('predictions');
  const lockedPredictions = <PlusLock title="Predictions are part of Bebig Plus" text={`Plus estimates ${ctx.baby.name.split(' ')[0]}’s next feed, nap and poo from your own records, with how confident each estimate is.`} />;
  const tz = ctx.baby.timezone; const fmt = ctx.prefs.time_format;
  const obs = rep.observations.filter(o => cat === 'all' || o.category === cat);

  const notEnough = !rep.enoughData && (
    <Empty icon={<ISparkle size={30} />} title="Still learning your baby’s routine" text={rep.needs.join(' ')} />
  );

  return (
    <div className="screen insights">
      <header className="screen-head"><span /><h1>Insights</h1><button className="pill-btn" aria-label="Growth charts" onClick={() => nav.push({ name: 'growth' })}><IChart size={18} /> Growth</button></header>
      <Segmented label="Insights section" value={tab} onChange={setTab} options={[{ value: 'overview', label: 'Overview' }, { value: 'patterns', label: 'Patterns' }, { value: 'predictions', label: 'Next' }, { value: 'trends', label: 'Trends' }]} />

      {tab === 'overview' && (rep.enoughData ? (
        <>
          {rep.overview && <div className="card overview"><ISparkle className="spark" /><p>{rep.overview}</p></div>}
          <h2 className="sec-title">Key patterns</h2>
          {rep.observations.filter(o => ['sleep-nap-window', 'feed-interval', 'poo-frequency'].includes(o.insight_id)).map(i => <InsightCard key={i.insight_id} i={i} fmt={fmt} tz={tz} long={long} />)}
          <TrialNudge />
          {rep.predictions.length > 0 && !canPredict && <><h2 className="sec-title">Next likely events <PlusBadge /></h2>{lockedPredictions}</>}
          {rep.predictions.length > 0 && canPredict && <>
            <h2 className="sec-title">Next likely events <PlusBadge /></h2>
            <div className="card">{rep.predictions.map(p => (
              <div key={p.insight_id} className="pred-row"><span className={`ins-ic ic-${p.category}`}>{CAT_ICON[p.category]}</span>
                <div><strong>{p.title}</strong><span className="muted small">{p.predicted_at && p.insight_id !== 'predict-poo' ? `~ ${formatTime(p.predicted_at, tz, fmt)} (±${p.uncertainty_minutes} min)` : p.description}</span></div></div>
            ))}</div>
          </>}
          {rep.needs.length > 0 && <p className="muted small">{rep.needs.join(' ')}</p>}
        </>
      ) : notEnough)}

      {tab === 'patterns' && (rep.enoughData ? (
        <>
          <div className="chips"> {(['all', 'sleep', 'feeding', 'poo'] as const).map(c => <button key={c} className={`chip ${cat === c ? 'on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}>{c === 'all' ? 'All' : c === 'poo' ? 'Bowel movements' : c[0].toUpperCase() + c.slice(1)}</button>)}</div>
          {obs.length ? obs.map(i => <InsightCard key={i.insight_id} i={i} fmt={fmt} tz={tz} long={long} />) : <Empty title="No patterns here yet" text={rep.needs.find(n => n.toLowerCase().includes(cat === 'poo' ? 'bowel' : cat)) ?? 'Keep logging to see patterns.'} />}
          {(cat === 'all' || cat === 'feeding') && nightWeek && nightLong && (nightWeek.nights.length >= 3
            ? <NightFeedsCard week={nightWeek} long={nightLong} fmt={fmt} tz={tz} now={now} />
            : cat === 'feeding' && nightWeek.note && <p className="muted small"><IInfo size={14} /> {nightWeek.note}</p>)}
        </>
      ) : notEnough)}

      {tab === 'predictions' && !canPredict && lockedPredictions}
      {tab === 'predictions' && canPredict && (
        <>
          <PlusNote>Predictions are part of Bebig Plus.</PlusNote>
          <div className="alert notice soft"><IInfo size={20} /><span>Estimates come from your recorded data and can be wrong. They’re for planning only — always follow your baby’s hunger and tiredness cues.</span></div>
          {rep.predictions.length ? rep.predictions.map(i => <InsightCard key={i.insight_id} i={i} fmt={fmt} tz={tz} />) : notEnough || <Empty title="Not enough repeated events yet" text="Predictions need several recorded intervals between feeds, sleeps or bowel movements." />}
        </>
      )}

      {tab === 'trends' && (
        <>
          <p className="muted small">Average per logged day: the last 7 days vs. the 7 days before (today excluded).</p>
          <div className="card">
            {rep.trends.map(t => (
              <div key={t.label} className="trend-row">
                <span>{t.label}</span>
                <span className="trend-vals">
                  <span><em className="muted tiny">Prev</em> {t.lastWeek != null ? t.format(t.lastWeek) : '—'}</span>
                  <span><em className="muted tiny">Last 7d</em> <strong>{t.thisWeek != null ? t.format(t.thisWeek) : '—'}</strong></span>
                  {t.thisWeek != null && t.lastWeek != null && (Math.abs(t.thisWeek - t.lastWeek) < 0.05 ? <span className="delta">no change</span> : <span className="delta">{t.thisWeek > t.lastWeek ? '▲' : '▼'} {t.format(Math.abs(t.thisWeek - t.lastWeek))}</span>)}
                </span>
              </div>
            ))}
          </div>
          {rep.trends.every(t => t.lastWeek == null) && <p className="muted small">Comparisons appear once there are at least two logged days in each week.</p>}
          {rep.missingDays.length > 0 && <p className="muted small">{rep.missingDays.length} recent day{rep.missingDays.length > 1 ? 's have' : ' has'} no records, which affects these averages.</p>}
        </>
      )}
      <NotMedicalAdvice />
    </div>
  );
}
