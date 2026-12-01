-- 0012: AI cost controls (fail-safe so running costs can't run away).
--   * Kill switch: app_settings 'ai_controls'.enabled = false turns AI phrasing off for everyone at once.
--     The `assistant` function then returns the verified answer unchanged (same as the free plan), so nothing breaks.
--   * Global daily budget: 'ai_controls'.global_per_day caps AI requests across all users per (UTC) day.
--   * Per-family daily limit: plus_limits.family_ai_per_day caps one family (owner account) across all its caregivers.
--   * Per-user daily limit lowered from 60 to 20 (plus_limits.plus_ai_per_day).
--   A request only counts when it is allowed: if any limit is hit, none of the counters move.
--
-- Change limits later in the SQL editor, e.g.
--   update app_settings set value = jsonb_set(value, '{enabled}', 'false') where key = 'ai_controls';   -- AI off
--   update app_settings set value = jsonb_set(value, '{global_per_day}', '500') where key = 'ai_controls';

insert into public.app_settings (key, value) values
  ('ai_controls', '{"enabled": true, "global_per_day": 300}')
on conflict (key) do nothing;

update public.app_settings
   set value = value || '{"plus_ai_per_day": 20, "family_ai_per_day": 40}'::jsonb, updated_at = now()
 where key = 'plus_limits';

create table if not exists public.ai_usage_family (
  owner_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  requests integer not null default 0,
  primary key (owner_id, day)
);
alter table public.ai_usage_family enable row level security; -- no policies: only security definer functions touch it

create table if not exists public.ai_usage_global (
  day date primary key,
  requests integer not null default 0
);
alter table public.ai_usage_global enable row level security; -- no policies

revoke all on public.ai_usage_family, public.ai_usage_global from public, anon, authenticated;

create or replace function public.use_ai_quota(b uuid) returns boolean language plpgsql security definer set search_path = public as $$
declare
  ctl jsonb := coalesce(setting('ai_controls'), '{}'::jsonb);
  fam uuid;
  lim_user integer; lim_family integer; lim_global integer;
begin
  if auth.uid() is null or not is_member(b) then return false; end if;
  if not exists (select 1 from profiles where user_id = auth.uid() and ai_consent_at is not null) then return false; end if;
  if coalesce((ctl->>'enabled')::boolean, false) is not true then return false; end if; -- kill switch (missing = off)

  lim_user   := case when has_plus(b) then limit_value('plus_ai_per_day') else limit_value('free_ai_per_day') end;
  lim_family := coalesce(limit_value('family_ai_per_day'), lim_user);
  lim_global := coalesce((ctl->>'global_per_day')::integer, 0);
  if coalesce(lim_user, 0) <= 0 or coalesce(lim_family, 0) <= 0 or lim_global <= 0 then return false; end if;
  fam := coalesce(owner_of(b), auth.uid());

  -- all three counters move together, or not at all
  begin
    insert into ai_usage_global as g (day, requests) values (current_date, 1)
      on conflict (day) do update set requests = g.requests + 1;
    insert into ai_usage_family as f (owner_id, day, requests) values (fam, current_date, 1)
      on conflict (owner_id, day) do update set requests = f.requests + 1;
    insert into ai_usage as u (user_id, day, requests) values (auth.uid(), current_date, 1)
      on conflict (user_id, day) do update set requests = u.requests + 1;
    if (select requests from ai_usage_global where day = current_date) > lim_global
       or (select requests from ai_usage_family where owner_id = fam and day = current_date) > lim_family
       or (select requests from ai_usage where user_id = auth.uid() and day = current_date) > lim_user then
      raise exception 'ai_limit';
    end if;
  exception when raise_exception then
    if sqlerrm <> 'ai_limit' then raise; end if;
    return false; -- the sub-block's counter updates are rolled back
  end;
  return true;
end $$;

revoke all on function public.use_ai_quota(uuid) from public, anon;
grant execute on function public.use_ai_quota(uuid) to authenticated;
