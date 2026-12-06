-- 신선체크 (편의점 유통기한 재고 관리) — 매장 코드로 함께 쓰는 방식 (로그인 없음)
-- 같은 매장 코드를 넣은 기기끼리 같은 재고를 봐요. 코드는 해시로만 저장해요.
-- 표는 직접 읽고 쓸 수 없고(RLS 켜고 정책 없음), 아래 함수(security definer)로만 드나들어요.

create table if not exists public.cvs_stores (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  name text not null default '우리 매장',
  created_at timestamptz not null default now()
);

create table if not exists public.cvs_products (
  id uuid primary key,
  store_id uuid not null references public.cvs_stores(id) on delete cascade,
  barcode text,
  name text not null,
  category text not null default 'etc',
  price integer,
  shelf_days integer,
  shelf_hour integer,
  deleted boolean not null default false,
  updated_by text,
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default now()
);
create index if not exists cvs_products_store on public.cvs_products(store_id, synced_at);

create table if not exists public.cvs_items (
  id uuid primary key,
  store_id uuid not null references public.cvs_stores(id) on delete cascade,
  product_id uuid,
  barcode text,
  name text not null,
  category text not null default 'etc',
  price integer,
  qty integer not null default 1,
  location text,
  expires_at timestamptz not null,
  has_time boolean not null default false,
  status text not null default 'active',
  discount boolean not null default false,
  checked_at timestamptz,
  checked_by text,
  done_at timestamptz,
  done_by text,
  note text,
  deleted boolean not null default false,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default now()
);
create index if not exists cvs_items_store on public.cvs_items(store_id, synced_at);
create index if not exists cvs_items_active on public.cvs_items(store_id, status, expires_at);

alter table public.cvs_stores enable row level security;
alter table public.cvs_products enable row level security;
alter table public.cvs_items enable row level security;
revoke all on public.cvs_stores, public.cvs_products, public.cvs_items from anon, authenticated;

create or replace function public.cvs_hash(p_code text) returns text
language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9가-힣]', '', 'g')), 'sha256'), 'hex')
$$;

create or replace function public.cvs_store_of(p_code text) returns uuid
language sql stable security definer set search_path = public, extensions as $$
  select id from public.cvs_stores where code_hash = public.cvs_hash(p_code)
$$;

-- 새 매장 만들기
create or replace function public.cvs_store_create(p_code text, p_name text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare s public.cvs_stores;
begin
  if length(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9가-힣]', '', 'g')) < 6 then raise exception 'code_too_short'; end if;
  if exists (select 1 from public.cvs_stores where code_hash = public.cvs_hash(p_code)) then raise exception 'code_taken'; end if;
  insert into public.cvs_stores(code_hash, name) values (public.cvs_hash(p_code), coalesce(nullif(trim(p_name), ''), '우리 매장')) returning * into s;
  return jsonb_build_object('id', s.id, 'name', s.name);
end $$;

-- 매장 코드로 들어가기 (없으면 null)
create or replace function public.cvs_store_join(p_code text) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object('id', id, 'name', name) from public.cvs_stores where code_hash = public.cvs_hash(p_code)
$$;

create or replace function public.cvs_store_rename(p_code text, p_name text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v uuid := public.cvs_store_of(p_code);
begin
  if v is null then raise exception 'no_store'; end if;
  update public.cvs_stores set name = coalesce(nullif(trim(p_name), ''), name) where id = v;
  return (select jsonb_build_object('id', id, 'name', name) from public.cvs_stores where id = v);
end $$;

-- 바뀐 것 가져오기: p_since 이후 서버에 들어온 행 (처음엔 상품 전부 + 재고 중·최근 120일 처리분)
create or replace function public.cvs_pull(p_code text, p_since timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare v uuid := public.cvs_store_of(p_code); t timestamptz := now();
begin
  if v is null then raise exception 'no_store'; end if;
  return jsonb_build_object(
    'now', t,
    'store', (select jsonb_build_object('id', id, 'name', name) from public.cvs_stores where id = v),
    'products', coalesce((select jsonb_agg(to_jsonb(p) - 'store_id' - 'synced_at') from public.cvs_products p
                 where p.store_id = v and (p_since is null or p.synced_at > p_since)), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(to_jsonb(i) - 'store_id' - 'synced_at') from public.cvs_items i
                 where i.store_id = v and (case when p_since is null then (i.status = 'active' and not i.deleted) or i.updated_at > t - interval '120 days' else i.synced_at > p_since end)), '[]'::jsonb)
  );
end $$;

-- 올리기: 같은 id면 더 나중에 고친 쪽(updated_at)이 이겨요. 다른 매장 행은 건드릴 수 없어요.
create or replace function public.cvs_push(p_code text, p_products jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v uuid := public.cvs_store_of(p_code); np int := 0; ni int := 0;
begin
  if v is null then raise exception 'no_store'; end if;
  if jsonb_array_length(coalesce(p_products, '[]')) + jsonb_array_length(coalesce(p_items, '[]')) > 500 then raise exception 'too_many'; end if;

  insert into public.cvs_products as t (id, store_id, barcode, name, category, price, shelf_days, shelf_hour, deleted, updated_by, updated_at, synced_at)
  select r.id, v, r.barcode, r.name, coalesce(r.category, 'etc'), r.price, r.shelf_days, r.shelf_hour, coalesce(r.deleted, false), r.updated_by, coalesce(r.updated_at, now()), now()
  from jsonb_populate_recordset(null::public.cvs_products, coalesce(p_products, '[]')) r
  on conflict (id) do update set barcode = excluded.barcode, name = excluded.name, category = excluded.category, price = excluded.price,
    shelf_days = excluded.shelf_days, shelf_hour = excluded.shelf_hour, deleted = excluded.deleted, updated_by = excluded.updated_by,
    updated_at = excluded.updated_at, synced_at = now()
  where t.store_id = v and t.updated_at <= excluded.updated_at;
  get diagnostics np = row_count;

  insert into public.cvs_items as t (id, store_id, product_id, barcode, name, category, price, qty, location, expires_at, has_time, status, discount,
    checked_at, checked_by, done_at, done_by, note, deleted, created_by, updated_by, created_at, updated_at, synced_at)
  select r.id, v, r.product_id, r.barcode, r.name, coalesce(r.category, 'etc'), r.price, coalesce(r.qty, 1), r.location, r.expires_at, coalesce(r.has_time, false),
    coalesce(r.status, 'active'), coalesce(r.discount, false), r.checked_at, r.checked_by, r.done_at, r.done_by, r.note, coalesce(r.deleted, false),
    r.created_by, r.updated_by, coalesce(r.created_at, now()), coalesce(r.updated_at, now()), now()
  from jsonb_populate_recordset(null::public.cvs_items, coalesce(p_items, '[]')) r
  on conflict (id) do update set product_id = excluded.product_id, barcode = excluded.barcode, name = excluded.name, category = excluded.category,
    price = excluded.price, qty = excluded.qty, location = excluded.location, expires_at = excluded.expires_at, has_time = excluded.has_time,
    status = excluded.status, discount = excluded.discount, checked_at = excluded.checked_at, checked_by = excluded.checked_by,
    done_at = excluded.done_at, done_by = excluded.done_by, note = excluded.note, deleted = excluded.deleted,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at, synced_at = now()
  where t.store_id = v and t.updated_at <= excluded.updated_at;
  get diagnostics ni = row_count;

  return jsonb_build_object('products', np, 'items', ni, 'now', now());
end $$;

revoke all on function public.cvs_store_of(text) from public, anon, authenticated;
grant execute on function public.cvs_store_create(text, text), public.cvs_store_join(text), public.cvs_store_rename(text, text),
  public.cvs_pull(text, timestamptz), public.cvs_push(text, jsonb, jsonb) to anon, authenticated;

grant select, insert, update, delete on public.cvs_stores, public.cvs_products, public.cvs_items to service_role;
