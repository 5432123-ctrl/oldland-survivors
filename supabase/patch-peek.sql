-- 查看其他勇者（角色資訊，2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-peek.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：函式 char_view（以角色名稱查詢別的勇者公開的角色資訊）與查詢頻率表 peek_rl（v1.19.0）。不修改任何既有函式、資料表、存檔、資產與帳號。
-- 可重複執行。還原：patch-peek-rollback.sql
begin;
-- @peek-begin
-- ───────────────────────── 查看其他勇者（角色資訊；2026-12-14 Beta） ─────────────────────────
-- 城鎮裡的勇者、聊天室的名字、勇者榜、團本隊員都可以點開「角色資訊」：外觀、名稱與稱號、職業與等級、穿戴的裝備（品質、強化、能力）、
-- 魂魄、榜單名次與冒險成就。全部從伺服器的資料讀出來，不採信用戶端自己宣告的裝備或屬性：
--   * 裝備＝伺服器保存的存檔（saves.data.eq）。裝備的存在與強化等級本來就以雲端為準（資產守恆 patch-keep、_enh_clamp），
--     這裡只回傳每一格的 [道具代碼, 強化等級]——能力由用戶端用同一份道具表算（和自己的裝備視窗同一套），不回傳資產識別碼 u。
--   * 魂魄＝存檔設定裡選擇的出征魂魄（set.soul），而且要是這個人在這一站真的收服的（tf_unlocks，依站別）；不是的就當作沒有。
--   * 名次＝勇者榜目前的快照（rank_board）；冒險成就＝伺服器記錄的首次通關（run_firsts）、全服最快通關紀錄（clear_records，和 dg_fast_get 同一套判定）、
--     滿級的職業（存檔的 JOB 經由伺服器的 _job_lvxp 整理）、魂魄收藏數（tf_unlocks，這一站）。
-- 只公開必要的：不回傳帳號 id、語音代號、email、登入方式、背包、倉庫、金幣、鑽石、信件、存檔的其他欄位。
-- 以角色名稱查詢（全服唯一、不分大小寫；四個入口顯示的名字本來就來自伺服器：聊天與城鎮＝chat_who、勇者榜＝rank_get、團本＝raid_members）。
-- 開放範圍由 game_config 'peek' 決定（依站別：all／tester／off）；沒有這一列時只有 Beta 站的測試員能用——正式公開＝寫入這一列（release SQL）。
-- 頻率上限（v1.19.0）：每個帳號每分鐘最多 game_config 'peek'.rl 次（預設 20），記在 peek_rl（每個帳號一列）；這是唯一的寫入。
-- 除了頻率紀錄，只讀、不寫入、不鎖任何東西：一次是一筆存檔的主鍵查詢＋幾個依帳號的小查詢。停權帳號查不到。現階段沒有隱藏裝備的選項（PVP 上線時再評估）。
-- 查詢頻率（每個帳號一列：目前這一分鐘的起點與次數）。只有 char_view 會寫；用戶端讀不到。
create table if not exists public.peek_rl (
    user_id uuid primary key references auth.users (id) on delete cascade,
    w       timestamptz not null default now(),
    n       integer not null default 0
);
alter table public.peek_rl enable row level security;
revoke all on table public.peek_rl from public, anon, authenticated;
create or replace function public.char_view(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  public.profiles;
    p   public.profiles;
    d   jsonb;
    c   jsonb := public._cfg();
    j   jsonb;
    ev  text := public._soul_env();
    cl  text;
    eq  jsonb := '{}'::jsonb;
    sl  text;
    o   jsonb;
    sp  text;
    jb  jsonb := '{}'::jsonb;
    jk  text;
    jr  jsonb;
    x   jsonb;
    rk  jsonb;
    lc  jsonb := (select g.v from public.game_config g where g.k = 'loot');
    pc  jsonb := (select g.v from public.game_config g where g.k = 'peek');
    k   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into me from public.profiles where id = uid;
    if not found or me.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    -- 開放範圍（game_config 'peek'：{"on": {"prod": "all"|"tester"|"off", "beta": …}}）；沒有設定＝只有 Beta 站的測試員（公開前）
    if not coalesce(case pc -> 'on' ->> ev when 'all' then true when 'tester' then me.role in ('tester', 'gm') when 'off' then false end,
                    ev = 'beta' and me.role in ('tester', 'gm')) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    -- 頻率上限：每個帳號每分鐘 rl 次（預設 20；用戶端同一位 60 秒內不重查，正常點開遠低於此）。超過回傳 slow，不查詢
    insert into public.peek_rl as r (user_id, w, n) values (uid, now(), 1)
        on conflict (user_id) do update set
            w = case when r.w <= now() - interval '1 minute' then now() else r.w end,
            n = case when r.w <= now() - interval '1 minute' then 1 else r.n + 1 end
        returning r.n into k;
    if k > (case when jsonb_typeof(pc -> 'rl') = 'number' then greatest((pc ->> 'rl')::numeric, 1) else 20 end) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if coalesce(p_name, '') = '' or char_length(p_name) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into p from public.profiles where lower(name) = lower(p_name);
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select s.data into d from public.saves s where s.user_id = p.id;
    if jsonb_typeof(d) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    j := coalesce(c -> 'job', lc -> 'job');
    cl := case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end;
    -- 穿戴中的裝備：固定的 10 格，每格 [道具代碼, 強化等級]
    if jsonb_typeof(d -> 'eq') = 'object' then
        foreach sl in array array['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2'] loop
            o := d -> 'eq' -> sl;
            continue when jsonb_typeof(o) <> 'object' or coalesce(o ->> 'k', '') !~ '^[a-z0-9_]{1,24}$';
            eq := eq || jsonb_build_object(sl, jsonb_build_array(o ->> 'k',
                case when jsonb_typeof(o -> 'e') = 'number' then least(greatest(floor((o ->> 'e')::numeric)::integer, 0), 20) else 0 end));
        end loop;
    end if;
    -- 各職業的 JOB 等級（玩過的才列：等級 > 1 或目前的職業）：{ 職業: [等級, 滿級 1/0] }
    if j is not null and jsonb_typeof(d -> 'job') = 'object' then
        for jk, jr in select t.k, t.x from jsonb_each(d -> 'job') t(k, x) loop
            continue when not coalesce(j -> 'nodes' ? jk, false) or jsonb_typeof(jr) <> 'object';
            x := public._job_lvxp(jr, public._job_j(j, jk));
            continue when (x ->> 'lv')::integer <= 1 and jk <> cl;
            jb := jb || jsonb_build_object(jk, jsonb_build_array((x ->> 'lv')::integer,
                case when (x ->> 'lv')::integer >= coalesce((public._job_j(j, jk) ->> 'max')::integer, 50) then 1 else 0 end));
        end loop;
    end if;
    -- 魂魄：選擇的出征魂魄要是這一站收服的
    sp := case when jsonb_typeof(d -> 'set') = 'object' then d -> 'set' ->> 'soul' end;
    if coalesce(sp, '') !~ '^[a-z0-9_]{1,16}$' or not exists (select 1 from public.tf_unlocks u where u.user_id = p.id and u.form = sp and u.env = ev) then sp := null; end if;
    -- 勇者榜名次（一般玩家才有）
    select coalesce(jsonb_object_agg(r.b, r.rk), '{}'::jsonb) into rk from public.rank_board r
        where r.user_id = p.id and r.gen = (select m.gen from public.rank_meta m where m.id = 1);
    return jsonb_build_object('ok', true, 'n', p.name, 'c', cl, 'g', case when p.role = 'gm' then 1 else 0 end,
        'sk', case when p.role = 'gm' and d ->> 'skin' = 'royal' and cl = 'knight' then 'royal' else '' end,
        'eq', eq, 'job', jb, 'soul', sp,
        'sn', (select count(*) from public.tf_unlocks u where u.user_id = p.id and u.env = ev),
        'rk', rk,
        'clr', coalesce((select jsonb_object_agg(f.dungeon, f.df) from (select r.dungeon, max(r.diff) as df from public.run_firsts r where r.user_id = p.id group by r.dungeon) f), '{}'::jsonb),
        'fast', coalesce((select jsonb_agg(jsonb_build_array(t.dungeon, t.diff, t.secs) order by t.dungeon, t.diff) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.user_id
            from public.clear_records r join public.profiles q on q.id = r.user_id
            where q.role = 'player' and not q.banned
              and r.pv = case when (lc -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end
              and r.secs >= coalesce((case when r.pv = 2 then lc -> 'dg' -> r.dungeon -> 'p2' ->> 'lt' else lc -> 'dg' -> r.dungeon ->> 'lt' end)::numeric, 0)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
              and exists (select 1 from public.clear_records m where m.user_id = p.id and m.dungeon = r.dungeon and m.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t where t.user_id = p.id), '[]'::jsonb));
end $$;
revoke execute on function public.char_view(text) from public, anon;
grant execute on function public.char_view(text) to authenticated;
-- @peek-end
commit;
notify pgrst, 'reload schema';
