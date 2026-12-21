// A caregiver editing the baby profile another parent created must be sent as a plain update. An upsert is refused
// by the insert policy (created_by = auth.uid()) even though the update policy allows any member, which left the
// change stuck as "1 change not synced" with "new row violates row-level security policy for table baby_profiles".
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map<string, string>();
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
// timers started by startRemoteSync must not keep the test process alive
const realSetInterval = globalThis.setInterval;
(globalThis as any).setInterval = (f: any, ms?: number) => { const t: any = realSetInterval(f, ms); t.unref?.(); return t; };
Object.assign(globalThis as any, { localStorage: storage, sessionStorage: { ...storage }, BroadcastChannel: undefined, WebSocket: undefined,
  window: { addEventListener() {} }, document: { addEventListener() {}, visibilityState: 'hidden' }, location: { hash: '', search: '', pathname: '/' }, history: { replaceState() {} } });
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
(globalThis as any).__BEBIG_CONFIG__ = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'k', version: 't' };
mem.set('bebig:auth', JSON.stringify({ access_token: 'tok', refresh_token: 'r1', expires_at: Date.now() + 3600e3, user: { id: 'caregiver', email: 'c@x.y' } }));

const calls: { method: string; path: string; body: any }[] = [];
(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const path = String(url).replace('https://x.supabase.co/rest/v1/', '');
  calls.push({ method: init.method || 'GET', path, body: init.body ? JSON.parse(init.body) : undefined });
  if (init.method === 'POST' || init.method === 'PATCH') return new Response(null, { status: 204 });
  return new Response('[]', { status: 200 });
};

const store = await import('../src/lib/store.ts');
const sb = await import('../src/lib/supabase.ts');
store.adoptRemoteUser({ user_id: 'caregiver', email: 'c@x.y', display_name: 'Cristian' });
sb.startRemoteSync();

const baby = (created_by: string) => ({ baby_id: 'b1', name: 'Bogdan', date_of_birth: '2026-09-27', feeding_preference: 'combination', created_by, created_at: '', updated_at: '' });
const queue = (created_by: string) => store.setState(s => { s.outbox = [{ op_id: 'o' + created_by, table: 'babies', row: baby(created_by) as any, queued_at: '' }]; }, false);
const babyCalls = () => calls.filter(c => c.path.startsWith('baby_profiles') && c.method !== 'GET');

test('a caregiver\'s edit to a profile someone else created is a PATCH, and syncs', async () => {
  calls.length = 0; queue('owner');
  await sb.syncNow();
  const sent = babyCalls();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'PATCH');
  assert.equal(sent[0].path, 'baby_profiles?baby_id=eq.b1');
  assert.equal(sent[0].body.feeding_preference, 'combination');
  assert.ok(!('created_by' in sent[0].body) && !('created_at' in sent[0].body), 'immutable columns are not sent');
  assert.equal(store.getState().outbox.length, 0);
  assert.equal(store.getState().syncFailed?.length ?? 0, 0);
});

test('the creator\'s own profile still uses the upsert', async () => {
  calls.length = 0; queue('caregiver');
  await sb.syncNow();
  const sent = babyCalls();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].path, 'baby_profiles?on_conflict=baby_id');
});
