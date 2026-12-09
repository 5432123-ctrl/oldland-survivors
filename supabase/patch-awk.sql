-- ───────────────────────── 高階強化覺醒（v1.10.0）─────────────────────────
-- +10／+12／+15 的覺醒能力在戰鬥中由用戶端計算（和裝備能力、強化增幅一樣；強化等級本來就只能由伺服器提高），伺服器只負責兩件事：
-- 1. 別人看得到的高強化光效：村莊連線是公開的轉送頻道，送出的資料都可以被改，所以光效附上一個伺服器發的展示憑證
--    _awk_code(存檔) = 裝備欄裡強化 +10 以上、等級最高的那一件 → 階段（10／12／15）×10＋品質（同階段取品質高的）；沒有 = 0
--    tok = sha256(spec.key ':aw:' 站別 '|' 小寫名稱 '|' 代碼 '|' UTC 日期) 的前 16 個十六進位字；核對時接受今天與昨天（換裝後重新領）
-- 2. Beta 試穿（只有 Beta 站的測試帳號）：soul_tdia.awt = 10／12／15，身上可以強化的裝備一律當成那個等級（只影響能力計算與光效，存檔完全不動）；
--    試穿中的出征一律是「演練場次」：不開伺服器場次、不擲掉落、不結算金幣、JOB 經驗與通關（用戶端 voidOver）
-- 開關：game_config 'awk' = { on: { prod, beta } }（off｜tester｜all）。正式站預設 off
insert into public.game_config (k, v) values ('awk', '{"on": {"prod": "off", "beta": "tester"}}'::jsonb) on conflict (k) do nothing;
alter table public.soul_tdia add column if not exists awt integer not null default 0;
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'soul_tdia_awt_chk') then
        alter table public.soul_tdia add constraint soul_tdia_awt_chk check (awt in (0, 10, 12, 15));
    end if;
end $$;

create or replace function public._awk_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select case g.v -> 'on' ->> public._soul_env() when 'all' then true when 'tester' then p_role in ('tester', 'gm') else false end
                     from public.game_config g where g.k = 'awk'), false)
$$;

-- p_t：Beta 試穿等級（0 = 不試穿）
create or replace function public._awk_code(p_d jsonb, p_t integer) returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce(max(b.lv * 10 + b.q) filter (where b.lv >= 10), 0) from (
        select case when a.e >= 15 then 15 when a.e >= 12 then 12 when a.e >= 10 then 10 else 0 end lv, a.q from (
            select case when coalesce(p_t, 0) > 0 then p_t else coalesce(case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::integer end, 0) end e,
                   least(greatest(coalesce((public._cfg() -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0), 0), 5) q
            from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) t(kk, x)
            where jsonb_typeof(t.x) = 'object' and exists (select 1 from public.enh_items i where i.k = t.x ->> 'k')) a) b
$$;

create or replace function public._awk_tok(p_env text, p_name text, p_code integer, p_day date) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' or coalesce(p_code, 0) <= 0 then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':aw:' || p_env || '|' || lower(p_name) || '|' || p_code || '|' || p_day, 'UTF8')), 'hex'), 16) end
$$;

-- 自己的狀態：{ ok, on, code, tok, t: 試穿等級, test: 能不能試穿 }。沒開放 = { ok: true, on: false }
create or replace function public.awk_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    d    jsonb;
    env  text := public._soul_env();
    tst  boolean;
    t    integer := 0;
    c    integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._awk_on(p.role) then return jsonb_build_object('ok', true, 'on', false); end if;
    tst := env = 'beta' and p.role in ('tester', 'gm');
    if tst then t := coalesce((select s.awt from public.soul_tdia s where s.user_id = uid), 0); end if;
    select s.data into d from public.saves s where s.user_id = uid;
    c := public._awk_code(d, t);
    return jsonb_build_object('ok', true, 'on', true, 'code', c, 'tok', public._awk_tok(env, p.name, c, (now() at time zone 'utc')::date), 't', t, 'test', tst);
end $$;

-- 核對別人展示的高強化光效：p_q = [[名稱, 代碼, 憑證], …]（最多 40 筆）→ [true|false, …]。這一站的開關關著（off）時一律 false
create or replace function public.awk_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                coalesce((select g.v -> 'on' ->> public._soul_env() from public.game_config g where g.k = 'awk'), 'off') <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^1[025][0-5]$'
                and x ->> 2 in (public._awk_tok(public._soul_env(), x ->> 0, (x ->> 1)::integer, (now() at time zone 'utc')::date),
                                public._awk_tok(public._soul_env(), x ->> 0, (x ->> 1)::integer, (now() at time zone 'utc')::date - 1)), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

-- Beta 試穿：只有 Beta 站的測試帳號；p_lv = 0（取消）／10／12／15。回傳 awk_state()
create or replace function public.awk_test_set(p_lv integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._soul_env() <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if not public._awk_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_lv is null or p_lv not in (0, 10, 12, 15) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    insert into public.soul_tdia (user_id, awt) values (uid, p_lv) on conflict (user_id) do update set awt = excluded.awt;
    return public.awk_state();
end $$;

revoke execute on function public._awk_on(text), public._awk_code(jsonb, integer), public._awk_tok(text, text, integer, date),
    public.awk_state(), public.awk_show_ok(jsonb), public.awk_test_set(integer) from public, anon, authenticated;
grant execute on function public.awk_state(), public.awk_show_ok(jsonb), public.awk_test_set(integer) to authenticated;
