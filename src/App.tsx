import React, { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { useStore, currentUserId, selectedBaby, isRemote, isInitialPullDone, onNotice } from './lib/store';
import { Logo } from './screens/Auth';
import { NavCtx, Tab, Route } from './ui/nav';
import { ToastProvider, ConfirmProvider, useToast } from './ui/ui';
import { IHome, ICalendar, IInsights, IChat, ISettings } from './ui/icons';
import { AuthScreen, Onboarding, InvitesBanner } from './screens/Auth';
import { Page } from './ui/ui';
import { Home } from './screens/Home';
import { Calendar } from './screens/Calendar';
import { Insights } from './screens/Insights';
import { Assistant } from './screens/Assistant';
import { Settings, ProfileEdit, FeedingPrefPage, SharingPage, PrefsPage, DataPage, PrivacyPage, AccountPage } from './screens/Settings';
import { LogFeed } from './screens/LogFeed';
import { LogPoo } from './screens/LogPoo';
import { LogSleep } from './screens/LogSleep';
import { MeasureForm, GrowthCharts } from './screens/Growth';
import { useReminders } from './lib/reminders';
import { ExtrasSettings, TrackerEditor, ExtraForm } from './screens/Extras';
import { PlusPage, PausedBanner } from './ui/plus';

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: 'home', label: 'Home', icon: <IHome /> },
  { id: 'calendar', label: 'Calendar', icon: <ICalendar /> },
  { id: 'insights', label: 'Insights', icon: <IInsights /> },
  { id: 'assistant', label: 'Assistant', icon: <IChat /> },
  { id: 'settings', label: 'Settings', icon: <ISettings /> },
];

function Shell() {
  const [tab, setTabState] = useState<Tab>(() => { const h = location.hash.replace('#tab-', ''); return (['home', 'calendar', 'insights', 'assistant', 'settings'].includes(h) ? h : 'home') as Tab; });
  const [stack, setStack] = useState<Route[]>([]);
  const [calendarKey, setCalendarKey] = useState<string | null>(null);
  useReminders();

  // Integrate with browser/Android back button
  // pops we started ourselves: the screen is already closed, so their popstate is skipped
  const ownPops = useRef(0);
  // Where the tab was scrolled to when the first screen opened on top of it, so coming back lands in the same place
  const tabScroll = useRef(0);
  const depth = useRef(0); depth.current = stack.length;
  const tabRef = useRef(tab); tabRef.current = tab;
  // Tabs other than Home sit on a history entry of their own ({ tab: true }) above Home's, so Android Back on
  // Calendar, Insights, Assistant or Settings goes to Home instead of closing the app. Back on Home closes it.
  useEffect(() => {
    if (tab !== 'home' && !history.state?.tab) {
      history.replaceState(null, '', '#tab-home');
      history.pushState({ tab: true }, '', '#tab-' + tab);
    }
    const onPop = () => {
      if (ownPops.current > 0) { ownPops.current--; return; }
      if (depth.current > 0) { setStack(s => s.slice(0, -1)); return; }
      if (tabRef.current !== 'home') { setTabState('home'); history.replaceState(history.state, '', '#tab-home'); window.scrollTo(0, 0); }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const push = useCallback((r: Route) => { if (depth.current === 0) tabScroll.current = window.scrollY; history.pushState({ r: true }, ''); setStack(s => [...s, r]); window.scrollTo(0, 0); }, []);
  // Close the screen in the same render as the save or stop that called this. history.back() is asynchronous, so
  // waiting for its popstate showed the screen's next state for a moment (e.g. a stopped sleep timer flashed the
  // Edit Sleep form, a stopped feed or extras timer flashed the manual form with its Save button).
  const pop = useCallback(() => { ownPops.current++; setStack(s => s.slice(0, -1)); history.back(); }, []);
  const setTab = useCallback((t: Tab) => {
    const from = tabRef.current;
    if (t === from) { window.scrollTo(0, 0); return; }
    tabRef.current = t; setTabState(t);
    if (from === 'home') history.pushState({ tab: true }, '', '#tab-' + t);   // Home → other tab: Back returns Home
    else if (t !== 'home') history.replaceState(history.state, '', '#tab-' + t);   // between other tabs: still one Back to Home
    else if (history.state?.tab) { ownPops.current++; history.back(); }   // other tab → Home: drop that tab's entry
    else history.replaceState(history.state, '', '#tab-home');
    window.scrollTo(0, 0);
  }, []);
  const openDay = useCallback((k: string) => { setCalendarKey(k); setTab('calendar'); }, [setTab]);

  const top = stack[stack.length - 1];
  // The tab stays mounted (hidden) under a screen opened on top of it. Unmounting it meant Home was rebuilt from
  // scratch on the way back (avatar photo reloaded, cards and timeline laid out again), which showed as a flash.
  const covered = !!top;
  const wasCovered = useRef(false);
  useLayoutEffect(() => {
    if (wasCovered.current && !covered) window.scrollTo(0, tabScroll.current);
    wasCovered.current = covered;
  }, [covered]);
  const overlay = top && (() => {
    switch (top.name) {
      case 'feed': return <LogFeed key={top.entryId ?? top.draftId ?? 'new'} entryId={top.entryId} draftId={top.draftId} onKey={top.onKey} onDone={pop} />;
      case 'poo': return <LogPoo key={top.entryId ?? top.draftId ?? 'new'} entryId={top.entryId} draftId={top.draftId} onKey={top.onKey} onDone={pop} />;
      case 'sleep': return <LogSleep key={top.entryId ?? top.draftId ?? 'new'} entryId={top.entryId} draftId={top.draftId} onKey={top.onKey} onDone={pop} />;
      case 'measure': if (top.id === 'birth') return <ProfileEdit onBack={pop} />; return <MeasureForm key={top.id ?? 'new'} id={top.id} onKey={top.onKey} onDone={pop} />;
      case 'growth': return <GrowthCharts onBack={pop} />;
      case 'extras-settings': return <ExtrasSettings onBack={pop} />;
      case 'tracker': return <TrackerEditor key={top.id ?? 'new'} id={top.id} onDone={pop} />;
      case 'extra': return <ExtraForm key={top.entryId ?? top.draftId ?? top.trackerId ?? 'new'} trackerId={top.trackerId} entryId={top.entryId} draftId={top.draftId} onKey={top.onKey} onDone={pop} />;
      case 'profile': return <ProfileEdit onBack={pop} />;
      case 'feeding-pref': return <FeedingPrefPage onBack={pop} />;
      case 'sharing': return <SharingPage onBack={pop} />;
      case 'prefs': return <PrefsPage onBack={pop} />;
      case 'data': return <DataPage onBack={pop} />;
      case 'privacy': return <PrivacyPage onBack={pop} />;
      case 'account': return <AccountPage onBack={pop} />;
      case 'plus': return <PlusPage onBack={pop} />;
      case 'add-baby': return <Page title="Add a baby" onBack={pop}><Onboarding onDone={pop} /></Page>;
    }
  })();

  return (
    <NavCtx.Provider value={{ tab, setTab, push, pop, calendarKey, openDay, selectDay: setCalendarKey }}>
      <div className="app">
        {overlay && <main className="overlay">{overlay}</main>}
        <main className="main" id="main" hidden={!!overlay}>
          <InvitesBanner />
          <PausedBanner />
          {tab === 'home' && <Home />}
          {tab === 'calendar' && <Calendar />}
          {tab === 'insights' && <Insights />}
          {tab === 'assistant' && <Assistant />}
          {tab === 'settings' && <Settings />}
        </main>
        {!overlay && (
          <nav className="tabbar" aria-label="Main">
            {TABS.map(t => (
              <button key={t.id} className={`tab ${tab === t.id ? 'on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
                {t.icon}<span>{t.label}</span>
              </button>
            ))}
          </nav>
        )}
      </div>
    </NavCtx.Provider>
  );
}

/** Messages from sync (e.g. another caregiver had already stopped the sleep) appear as toasts. */
function SyncNotices() {
  const toast = useToast();
  useEffect(() => onNotice(n => toast(n.text, n.action)), [toast]);
  return null;
}

export function App() {
  const uid = useStore(() => currentUserId());
  const hasBaby = useStore(s => !!selectedBaby(s));
  const loading = useStore(() => isRemote() && !isInitialPullDone());
  return (
    <ToastProvider><ConfirmProvider>
      <SyncNotices />
      {!uid ? <AuthScreen /> : !hasBaby && loading ? <div className="auth"><div className="auth-brand"><Logo size={64} /><h1>Bebig</h1><p className="muted">Loading your baby’s profile…</p></div></div> : !hasBaby ? <Onboarding /> : <Shell />}
    </ConfirmProvider></ToastProvider>
  );
}
