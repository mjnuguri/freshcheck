-- 신선체크 (편의점 유통기한 재고 관리) — 다른 개인 앱과 같은 Supabase 프로젝트, 접두사 cvs_
-- 모든 표는 로그인한 본인 행만 읽고 쓸 수 있어요 (RLS auth.uid() = user_id).

-- 상품 사전: 바코드 → 이름·분류·가격·보통 유통기한 (다음 등록 때 자동으로 채워 줘요)
create table if not exists public.cvs_products (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  barcode text,
  name text not null,
  category text not null default 'etc',
  price integer,
  shelf_days integer,          -- 지난번 등록 때 '오늘부터 유통기한까지' 일수
  shelf_hour integer,          -- 지난번 폐기 시각(시) — 도시락·김밥처럼 시간까지 있는 상품
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists cvs_products_user on public.cvs_products(user_id, barcode);

-- 재고 묶음: 같은 상품이라도 유통기한이 다르면 따로 한 줄
create table if not exists public.cvs_items (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  product_id uuid,
  barcode text,
  name text not null,
  category text not null default 'etc',
  price integer,
  qty integer not null default 1,
  location text,
  expires_at timestamptz not null,
  has_time boolean not null default false,
  status text not null default 'active',   -- active | sold | waste | return
  discount boolean not null default false, -- 마감 할인 스티커 붙임
  checked_at timestamptz,                  -- 순회 점검에서 확인한 시각
  done_at timestamptz,                     -- 판매·폐기·반품 처리 시각
  note text,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cvs_items_user on public.cvs_items(user_id, status, expires_at);

alter table public.cvs_products enable row level security;
alter table public.cvs_items enable row level security;

drop policy if exists cvs_products_own on public.cvs_products;
create policy cvs_products_own on public.cvs_products for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists cvs_items_own on public.cvs_items;
create policy cvs_items_own on public.cvs_items for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 기기 사이 실시간 반영 (폰에서 등록 → 매장 태블릿에 바로)
do $$ begin
  begin alter publication supabase_realtime add table public.cvs_products; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.cvs_items; exception when duplicate_object then null; end;
end $$;
