-- 신선체크 폐기 알림 (웹 푸시) — 앱이 닫혀 있어도 알림
-- 기기마다 구독 하나. 아이폰은 '홈 화면에 추가'한 앱에서만 받을 수 있어요(iOS 16.4+).
-- 매분 Edge Function `cvs-push`가 곧 폐기·기한 지남·하루 요약을 보내요.

create table if not exists public.cvs_push_subs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.cvs_stores(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  who text,
  prefs jsonb not null default '{}'::jsonb,   -- { lead: 분, from: "07:00", to: "15:00", daily: true, daily_time: "08:00", warn: {분류: 일} }
  last_ok timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cvs_push_subs_store on public.cvs_push_subs(store_id);

create table if not exists public.cvs_push_log (
  sub_id uuid not null references public.cvs_push_subs(id) on delete cascade,
  key text not null,
  sent_at timestamptz not null default now(),
  primary key (sub_id, key)
);

alter table public.cvs_push_subs enable row level security;
alter table public.cvs_push_log enable row level security;
revoke all on public.cvs_push_subs, public.cvs_push_log from anon, authenticated;

create or replace function public.cvs_push_sub(p_code text, p_endpoint text, p_p256dh text, p_auth text, p_who text, p_prefs jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v uuid := public.cvs_store_of(p_code);
begin
  if v is null then raise exception 'no_store'; end if;
  if coalesce(p_endpoint, '') !~ '^https://' then raise exception 'bad_endpoint'; end if;
  insert into public.cvs_push_subs(store_id, endpoint, p256dh, auth, who, prefs)
  values (v, p_endpoint, p_p256dh, p_auth, left(p_who, 20), coalesce(p_prefs, '{}'))
  on conflict (endpoint) do update set store_id = v, p256dh = excluded.p256dh, auth = excluded.auth, who = excluded.who, prefs = excluded.prefs, updated_at = now();
  return jsonb_build_object('ok', true, 'devices', (select count(*) from public.cvs_push_subs where store_id = v));
end $$;

create or replace function public.cvs_push_unsub(p_code text, p_endpoint text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v uuid := public.cvs_store_of(p_code);
begin
  delete from public.cvs_push_subs where endpoint = p_endpoint and store_id = v;
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.cvs_push_sub(text, text, text, text, text, jsonb), public.cvs_push_unsub(text, text) to anon, authenticated;

-- 매분 실행 일정은 Inkday 알림과 같은 비밀 헤더를 써요 (비밀값이 들어가서 등록 SQL은 저장소에 두지 않아요)

-- 서버(Edge Function, service_role)는 읽고 쓸 수 있게
grant select, insert, update, delete on public.cvs_push_subs, public.cvs_push_log to service_role;
grant select on public.cvs_items, public.cvs_stores to service_role;
