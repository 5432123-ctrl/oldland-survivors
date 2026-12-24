-- 封測獎勵資格名單（T-CBT-END，2026-12-24）：公開刪檔封測結束（2026-12-27 22:00 台灣時間）、刪檔之前凍結一次。
-- 只套在公開測試服的資料庫（hgtxlzpjnnsxakbiwycr）；可重複套用。不改任何玩家的存檔、資產、帳號。
-- 創辦人決定（2026-12-24）：
--   A. 參與封測並完成 Google 綁定的帳號：正式開服後贈送一隻藍色品質限定萌寵。
--   B. 已取得聖誕寵物的帳號：保留該寵物的獲得資格，正式開服後重新發放（不保留養成進度）。
--   兩項獨立計算；以已驗證的 Google 信箱作為發放依據，避免重複領取。
-- 名單記「結束當下」的狀態，資格的判斷留到發放時（這裡多記不少記）：訪客、還沒開的寵物箱、測試帳號都照實記下。
-- 名單含信箱（個資）：用戶端角色沒有任何權限，只有 SQL Editor（postgres）讀得到；不匯出到倉庫或報告。
create table if not exists public.cbt_roster (
    user_id    uuid primary key,                      -- 不設外鍵：帳號之後被刪也要留下名單
    email      text,                                  -- 凍結當下的信箱（小寫）；訪客是 null
    google     boolean not null default false,        -- 凍結當下已綁定而且信箱已驗證
    role       text,                                  -- 凍結當下的身分（player／tester／gm），發放時決定要不要排除
    days       integer not null default 0,            -- 封測期間登入的天數（seen_day）
    first_day  date, last_day date,
    pets       text[] not null default '{}',          -- 擁有的聖誕寵物代碼
    boxes      integer not null default 0,            -- 還沒開的聖誕寵物箱
    frozen_at  timestamptz not null default now(),
    cbt_at     timestamptz,                           -- A 的發放時間（正式服發放時寫入，防重領）
    xmas_at    timestamptz                            -- B 的發放時間
);
create index if not exists cbt_roster_email on public.cbt_roster (email) where email is not null;
alter table public.cbt_roster enable row level security;
revoke all on table public.cbt_roster from public, anon, authenticated;

-- 凍結：p_from = 封測開始日（台灣日期）。重跑會更新資格欄位（還沒發放的列），不動已經寫入的發放時間。
create or replace function public._cbt_roster_freeze(p_from date, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
    if p_confirm is distinct from 'FREEZE CBT' then raise exception '確認字串不符：請輸入 FREEZE CBT' using errcode = '22023'; end if;
    if exists (select 1 from public.cbt_roster where cbt_at is not null or xmas_at is not null) then raise exception '已經開始發放，名單不能再凍結'; end if;
    insert into public.cbt_roster as r (user_id, email, google, role, days, first_day, last_day, pets, boxes, frozen_at)
    select u.id,
           case when coalesce(u.is_anonymous, false) then null else lower(u.email) end,
           not coalesce(u.is_anonymous, false) and u.email is not null and u.email_confirmed_at is not null,
           p.role, coalesce(s.days, 0), s.d0, s.d1, coalesce(pt.ks, '{}'), coalesce(x.box, 0), now()
      from auth.users u
      left join public.profiles p on p.id = u.id
      left join (select sd.user_id, count(*)::int days, min(sd.day) d0, max(sd.day) d1 from public.seen_day sd where sd.env = 'prod' and sd.day >= p_from group by sd.user_id) s on s.user_id = u.id
      left join (select t.user_id, array_agg(t.k order by t.k) ks from public.pets t where t.env = 'prod' group by t.user_id) pt on pt.user_id = u.id
      left join public.xmas_acct x on x.user_id = u.id and x.env = 'prod'
     where s.user_id is not null or pt.user_id is not null or coalesce(x.box, 0) > 0
    on conflict (user_id) do update set email = excluded.email, google = excluded.google, role = excluded.role, days = excluded.days,
        first_day = excluded.first_day, last_day = excluded.last_day, pets = excluded.pets, boxes = excluded.boxes, frozen_at = excluded.frozen_at;
    get diagnostics n = row_count;
    insert into public.audit_log (actor, action, target, detail) values (null, 'cbt_roster_freeze', null, jsonb_build_object('rows', n, 'from', p_from));
    return (select jsonb_build_object('ok', true, 'rows', count(*), 'a_google', count(*) filter (where google and days > 0),
        'b_pets', count(*) filter (where cardinality(pets) > 0), 'b_pets_google', count(*) filter (where cardinality(pets) > 0 and google),
        'guests', count(*) filter (where not google), 'guest_with_pets', count(*) filter (where not google and cardinality(pets) > 0),
        'unopened_boxes', coalesce(sum(boxes), 0), 'dup_email', (select count(*) from (select email from public.cbt_roster where google group by email having count(*) > 1) d))
        from public.cbt_roster);
end $$;
revoke execute on function public._cbt_roster_freeze(date, text) from public, anon, authenticated;
