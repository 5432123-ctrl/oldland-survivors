-- OLDLAND Survivors 資料庫更新：v1.0.6 舊版訪客進度移植（玩家申請、GM 審核）。由 tools/gen-patch-106-legacy.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或既有設定：
--   新增資料表 legacy_claims（移植申請；用戶端不能直接讀寫）；新增 legacy_submit（玩家送出申請，只記錄、不寫資產）、
--   gm_legacy_list／gm_legacy_get／gm_legacy_decide（GM 審核；核准時才由伺服器寫入目標帳號，先備份存檔、記資產履歷 migrate）；
--   account_bootstrap 多回傳最近一筆申請的狀態；回收與資產查詢把「舊版訪客資料移植（migrate）」算進來源。
--   遊戲規則、掉落、強化、經濟都不變。
--   變更／新增的函式：gm_legacy_get
begin;
create table if not exists public.legacy_claims (
    id         bigint generated always as identity primary key,
    user_id    uuid not null,              -- 申請的帳號＝移植目標（沒有外鍵：帳號刪除後紀錄仍保留）
    fp         text not null,              -- 舊存檔指紋：同一份舊存檔不能移植兩次
    name       text,                       -- 舊存檔上的角色名稱
    data       jsonb not null,             -- 瀏覽器送來的舊存檔原文（永久保留，不修改）
    review     jsonb,                      -- 提交時的審核摘要 { sum, items, flags }
    state      text not null default 'pending' check (state in ('pending', 'approved', 'rejected')),
    mode       text,                       -- 核准方式：replace（以舊角色為主，加上新帳號既有的東西）／merge（以新帳號為主，加上舊角色的東西）
    note       text,                       -- GM 的說明（拒絕原因會顯示給玩家）
    gm         uuid,
    env        text,
    created_at timestamptz not null default now(),
    decided_at timestamptz,
    before     jsonb,                      -- 核准前目標帳號的完整存檔與版本 { rev, data }
    result     jsonb                       -- 核准後的摘要
);
create unique index if not exists legacy_claims_fp on public.legacy_claims (fp) where state in ('pending', 'approved');
create unique index if not exists legacy_claims_pending on public.legacy_claims (user_id) where state = 'pending';
create unique index if not exists legacy_claims_done on public.legacy_claims (user_id) where state = 'approved';
alter table public.legacy_claims enable row level security;
revoke all on public.legacy_claims from anon, authenticated;

create or replace function public.gm_legacy_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c   public.legacy_claims;
    sv  public.saves;
    pf  public.profiles;
    pv  jsonb := '{}'::jsonb;
    b   jsonb;
    m   text;
    bl  boolean;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into c from public.legacy_claims where id = p_id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into sv from public.saves where user_id = c.user_id;
    select * into pf from public.profiles where id = c.user_id;
    bl := public._legacy_blank(sv.data);
    if c.state = 'pending' then
        foreach m in array array['replace', 'merge'] loop
            b := public._legacy_build(sv.data, c.data, m, public._legacy_base(c.user_id, sv.data));
            pv := pv || jsonb_build_object(m, jsonb_build_object('ok', (m = 'merge' or bl) and (b ->> 'over')::integer = 0,
                'over', b -> 'over', 'gold', b -> 'd' -> 'gold', 'dia', b -> 'd' -> 'dia', 'moved', jsonb_array_length(b -> 'moved'),
                'dropped', b -> 'dropped', 'cls', b -> 'd' ->> 'cls', 'wins', b -> 'd' -> 'wins', 'job', (select coalesce(jsonb_object_agg(j.k, j.x -> 'lv'), '{}'::jsonb) from jsonb_each(b -> 'd' -> 'job') j(k, x)),
                'eq', (select count(*) from jsonb_each(b -> 'd' -> 'eq') e(k, x) where jsonb_typeof(e.x) = 'object'),
                'bag', (select count(*) from jsonb_array_elements(b -> 'd' -> 'bag') e(x) where jsonb_typeof(e.x) = 'object'),
                'box', jsonb_array_length(b -> 'd' -> 'box'), 'wh', jsonb_array_length(b -> 'd' -> 'wh'),
                'clears', (select count(*) from jsonb_each(b -> 'd' -> 'dg') g(k, x) where coalesce((g.x ->> 'clear')::numeric, 0) > 0)));
        end loop;
    end if;
    return jsonb_build_object('ok', true, 'id', c.id, 'state', c.state, 'name', c.name, 'at', c.created_at, 'done', c.decided_at, 'mode', c.mode, 'note', c.note, 'env', c.env,
        'review', c.review, 'result', c.result,
        'target', jsonb_build_object('id', c.user_id, 'name', pf.name, 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(c.user_id), 'email', (select u.email from auth.users u where u.id = c.user_id),
            'last', pf.last_seen, 'rev', sv.rev, 'blank', bl, 'gold', coalesce((sv.data ->> 'gold')::numeric, 0), 'dia', coalesce((sv.data ->> 'dia')::numeric, 0),
            'wins', coalesce((sv.data ->> 'wins')::numeric, 0), 'items', (select count(*) from public._inv_all(coalesce(sv.data, '{}'::jsonb)))),
        -- 舊名稱已被其他帳號使用（核准後名稱沿用不了，玩家要重新取名；那個帳號常常是同一位玩家先用 Google 登入建立的）
        'name_owner', (select jsonb_build_object('id', q.id, 'name', q.name, 'guest', public._is_guest(q.id), 'last', q.last_seen) from public.profiles q where lower(q.name) = lower(c.name) and q.id <> c.user_id),
        'similar', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'state', o.state, 'name', o.name, 'acct', (select q.name from public.profiles q where q.id = o.user_id)))
            from public.legacy_claims o where o.id <> c.id and o.state <> 'rejected' and (lower(o.name) = lower(c.name)
                or (select count(*) from public._inv_loc(o.data) a join public._inv_loc(c.data) z on a.x ->> 'k' = z.x ->> 'k' and a.x ->> 'u' = z.x ->> 'u') >= 3)), '[]'::jsonb),
        'preview', pv);
end $$;

revoke execute on function public._legacy_fp(jsonb), public._legacy_review(jsonb), public._legacy_slot_ok(text, text), public._legacy_blank(jsonb), public._legacy_build(jsonb, jsonb, text, integer), public._legacy_base(uuid, jsonb),
    public.legacy_submit(jsonb), public.gm_legacy_list(text), public.gm_legacy_get(bigint), public.gm_legacy_decide(bigint, boolean, text, text) from public, anon, authenticated;
grant execute on function public.legacy_submit(jsonb), public.gm_legacy_list(text), public.gm_legacy_get(bigint), public.gm_legacy_decide(bigint, boolean, text, text) to authenticated;
commit;
