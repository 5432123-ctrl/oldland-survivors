-- 典藏錄：統一收藏圖鑑（T-CODEX，搭配 ?v=399 之後的頁面）。由 tools/gen-patch-codex.mjs 產生，不要手改。
-- 只能在 960d174（?v=398）版的資料庫執行一次。套用後正式站是關的（codex.on.prod = off），Beta 只有測試玩家；不動存檔、不需要維護、舊頁面照常運作。
-- 新增：資料表 codex_slots／codex_marks、設定 game_config 'codex'、函式 codex_state／codex_reg／codex_kit／gm_codex_user／gm_codex_stats；
--       營運功能清單多一項「收藏圖鑑」（可以單獨暫停）、重置範圍多兩張表。掉寶、強化、商店的設定與函式完全沒有動。
-- 打開正式站（由創辦人決定）：update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'codex';
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    for r in select * from (values
        ('_ops_feats()', '2da22957768f9ff40eec71a1da6c9665'),
        ('_season_scope()', '32639dbf4955ce63e8e869e3c19dc156')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過，或資料庫不是 ?v=398 的版本）：停止，什麼都沒有改', r.sig; end if;
    end loop;
    if to_regclass('public.codex_slots') is not null then raise exception '典藏錄的資料表已經存在（已經套過）：停止，什麼都沒有改'; end if;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '典藏錄（T-CODEX）', true);

-- 重置的範圍（2026-12-24 改寫，T-CBT-END）：public 的每一張資料表都要明確歸類成「清除」或「保留」。
--   * 有任何資料表沒歸類（新功能加了表卻沒有來這裡登記），備份與重置都會直接報錯、什麼都不動——避免新功能的玩家資料在刪檔後殘留。
--   * 清除＝玩家的遊戲資料與由它衍生的紀錄（角色、資產、養成、排名、社交關係、活動、場次、遊戲紀錄）。
--   * 保留＝帳號識別（profiles，只清角色名稱）、權限與處分、營運設定與營運紀錄、每日登入紀錄、封測獎勵資格名單（cbt_roster）、個人封測冒險紀錄（cbt_rec）。
--   * 清除前整份存進 backup.season_snapshot（可查詢）；另外重置前一定要先在 VPS 做完整的 pg_dump 備份（作業流程見 AI自我開發/封測結束/）。
create or replace function public._season_scope() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    wipe text[] := array[
        -- 角色與資產
        'saves', 'save_backups', 'mails', 'stall_want_fills', 'stall_wants', 'stall_sales', 'stall_items', 'stalls', 'soul_bank', 'soul_tdia', 'tf_unlocks', 'awaken_state', 'awaken_log',
        'codex_slots', 'codex_marks', -- 典藏錄（T-CODEX）：登錄紀錄與階級跟著角色資產一起重置
        'dyes', 'title_owned', 'title_worn', 'title_pref', 'pets', 'pet_use', 'hunt_acct', 'hunt_day', 'hunt_runs', 'nbpack_credit', 'nbpack_log', 'quest_log', 'job_reach',
        'wb_tchest', 'wb_memo', 'xmas_acct', 'xmas_tree', 'xmas_boss_log', 'xmas_rank_state', 'xmas_rank_final', 'soul_pity', 'legend_events', 'recall_comps', 'recall_items', 'recall_cases',
        -- 場次、紀錄、排名
        'runs', 'run_firsts', 'clear_records', 'dg_sfirst', 'rank_board', 'rank_hist', 'rank_rec', 'rank_meta', 'job_rank', 'job_rank_meta',
        'raid_invites', 'raid_members', 'raid_rooms', 'raid_week', 'wb_joins', 'wb_rewards', 'wb_events', 'world_bc',
        'pvp_replays', 'pvp_battles', 'pvp_day', 'pvp_wk', 'pvp_ladder', 'pvp_week_rw', 'pvp_weeks',
        -- 社交關係與連線狀態
        'friends', 'friend_reqs', 'friend_rl', 'peek_rl', 'pvp_rl', 'play_seats', 'handoffs', 'voice_rooms',
        -- 由遊戲資料衍生的紀錄（留著會和新世代的資產對不上；分析用的完整內容在備份裡）
        'asset_log', 'asset_flags', 'save_anoms', 'bless_log', 'tf_log', 'soul_ops', 'soul_retire_log', 'title_log', 'mcard_log', 'xmas_log', 'wb_chest_log',
        'run_obs', 'play_day', 'econ_daily',
        'dia_log', -- 鑽石逐筆紀錄（P0-19）
        'gm_shown', -- GM 主動顯示角色的登記（沒有＝隱身）
        -- ── 正式開服優化：各開發線的新資料表各自加在自己的標記下面（每行結尾加逗號）
        --
        -- @wipe:asset（asset 開發線的新資料表加在這行下面）
        --
        -- @wipe:act（act 開發線的新資料表加在這行下面）
        'act_weeks', 'act_week', 'act_log',
        --
        -- @wipe:vwheel（vwheel 開發線的新資料表加在這行下面）
        'vw_ops',
        --
        -- @wipe:trade（trade 開發線的新資料表加在這行下面）
        'trades',
        --
        -- @wipe:raidsrv（raidsrv 開發線的新資料表加在這行下面）
        --
        -- @wipe:retain（retain 開發線的新資料表加在這行下面）
        'run_arc', 'res_log', 'res_day', 'res_sum', 'retain_log', -- 場次封存、逐人每日收支、每日依來源彙總、保留與容量紀錄（P0-19）
        --
        -- @wipe:cbtrw（cbtrw 開發線的新資料表加在這行下面）
        'cbt_rw', -- 封測獎勵的領取通知（P0-18）；「發過了沒有」記在保留的 cbt_roster，重置不會讓人再領一次
        'cbt_packs', -- 封測限定寵物禮包（二選一）
        --
        'econ_snap'];
    keep text[] := array[
        'profiles', 'role_grants', 'chat_bans', 'voice_bans', 'voice_ids', 'voice_reports', 'chat_keys', 'bug_reports', 'bug_shots', 'banned_words',
        'game_config', 'config_log', 'audit_log', 'mail_batches', 'restarts', 'ops_backups', 'ops_events', 'ops_keys', 'pvp_keys', 'wb_keys', 'raid_keys', 'enh_items',
        'terms_ok', -- 條款同意紀錄（T-TERMS）：重置不清，同一版不必再同意
        'seen_day', 'cbt_roster', 'cbt_rec']; -- cbt_rec：個人封測冒險紀錄的最終版（T-FIN），刪檔後玩家仍然看得到
    al text[];
begin
    select coalesce(array_agg(c.relname::text order by c.relname), '{}') into al from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p');
    return jsonb_build_object('wipe', to_jsonb(wipe), 'keep', to_jsonb(keep),
        'unknown', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(al) x where x <> all (wipe) and x <> all (keep) and x not like 'bak\_%'), -- bak_ 開頭＝歷次發布留下的備份表，一律保留
        'gone', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe || keep) x where x <> all (al)),
        'both', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe) x where x = any (keep)));
end $$;

-- ── 營運狀態
-- 功能代碼的單一來源（P0-17）：_ops_gate 用到的每一個代碼都要在這裡；tools/test-p0-e-ops.mjs 會掃描整份 schema 比對。
--   k 代碼／n 給玩家與 GM 看的名稱／d 擋下什麼／par 上層功能：上層被擋時這一項也被擋
--   g 分類：run 會開場的功能（一般暫停的對象）、asset 資產操作、town 城鎮功能、social 社群、sys 系統步驟（不能單獨開關，只受全服緊急維護與停機維護管制）
--   trade、vwheel、act 由其他開發線實作：清單先列入，伺服器函式接上 _ops_gate 就生效。
create or replace function public._ops_feats() returns jsonb
language sql immutable set search_path = '' as $$ select '[
  {"k":"dungeon","n":"副本出征","g":"run","d":"單人副本的新場次（手動與自動狩獵）"},
  {"k":"hunt","n":"自動狩獵","g":"run","d":"自動狩獵的新場次；手動出征不受影響","par":["dungeon"]},
  {"k":"raid","n":"團隊副本","g":"run","d":"組隊、開戰","par":["dungeon"]},
  {"k":"wb","n":"世界 BOSS","g":"run","d":"進入世界 BOSS 戰場","par":["dungeon"]},
  {"k":"pvp","n":"競技場","g":"run","d":"新的挑戰"},
  {"k":"market","n":"擺攤市集","g":"asset","d":"開攤、購買、收攤"},
  {"k":"trade","n":"即時交易與贈送","g":"asset","d":"玩家之間的交易與贈送"},
  {"k":"vwheel","n":"村莊小瑪莉","g":"asset","d":"村莊小瑪莉的轉動"},
  {"k":"act","n":"每週活躍度","g":"asset","d":"活躍度獎勵的領取"},
  {"k":"enhance","n":"強化","g":"asset","d":"裝備強化、祝福強化與合成"},
  {"k":"shop","n":"商店","g":"asset","d":"商店購買與出售"},
  {"k":"mail","n":"信件領取","g":"asset","d":"領取信件附件（恢復時補回期限）"},
  {"k":"wh","n":"倉庫","g":"asset","d":"倉庫存取"},
  {"k":"soul","n":"招魂","g":"asset","d":"招魂、融合、購買招魂幡"},
  {"k":"codex","n":"收藏圖鑑","g":"asset","d":"典藏錄的裝備登錄"},
  {"k":"job","n":"轉職道具","g":"asset","d":"勇者手記與回溯沙漏"},
  {"k":"quest","n":"任務與新手禮包","g":"asset","d":"任務獎勵、新手階段禮包"},
  {"k":"dye","n":"角色染色","g":"asset","d":"染色的購買與套用","par":["shop"]},
  {"k":"event","n":"限時活動","g":"asset","d":"活動的兌換、購買與開箱","par":["shop"]},
  {"k":"rename","n":"更名","g":"town","d":"使用更名卷軸"},
  {"k":"title","n":"稱號","g":"town","d":"更換稱號"},
  {"k":"gearlock","n":"裝備上鎖","g":"town","d":"裝備上鎖與解鎖"},
  {"k":"voice","n":"語音","g":"social","d":"冒險者酒館語音"},
  {"k":"chat","n":"聊天","g":"social","d":"世界聊天、私訊、隊伍聊天"},
  {"k":"save","n":"存檔","g":"sys"},
  {"k":"newchar","n":"建立角色","g":"sys"},
  {"k":"name","n":"第一次取名","g":"sys"},
  {"k":"settle","n":"結算","g":"sys"},
  {"k":"claim","n":"補領","g":"sys"},
  {"k":"play","n":"戰鬥中的掉落與轉盤","g":"sys"},
  {"k":"test","n":"測試補給","g":"sys"}
]'::jsonb $$;

grant execute on function public.nye_info(), public.gm_nye_test(integer) to authenticated;

-- @nye-end

-- @codex-begin
-- ───────────────────────── 典藏錄：統一收藏圖鑑（T-CODEX，2027-01，Beta） ─────────────────────────
-- 裝備收藏：把指定的裝備交給典藏官「登錄」到藏品組的某一格，裝備永久消耗；一組登錄完成就得到那一組的永久能力，
--   登錄累積的典藏點數到達門檻時晉升典藏階級（每一階的獎勵只寄一次信）。魂魄收藏沿用招魂系統（tf_unlocks，收服即完成），這裡不另外存。
-- 收藏內容（藏品組、每一格要哪一種裝備與最低強化等級、點數、階級獎勵）在 game_config 'codex'，由 src/codexdef.js 產生
--   （node tools/gen-codex-sql.mjs）：新增藏品組只要改那一份再重跑，這裡的函式不用動。已上線的藏品組只能往後加格子。
-- 資料：
--   codex_slots  一格一筆（帳號＋站別＋藏品組＋第幾格是主鍵：同一格不可能登錄兩次）；同時就是永久的登錄履歷與裝備消耗紀錄（不刪）
--   codex_marks  已經晉升過的典藏階級（帳號＋站別＋階級是主鍵：獎勵信不可能寄兩次）
-- 站別：正式站消耗存檔背包裡的裝備（穿在身上、倉庫、暫存箱、攤位上的都不會被找到；上鎖、回收凍結、正在交易視窗裡的不能登錄）。
--   Beta 站（存檔和內測服共用）只消耗 Beta 測試工坊的測試裝備（soul_tdia.tg），進度記在 env = 'beta'，階級只記錄、不寄獎勵信——不碰真實存檔。
-- 開關：game_config 'codex'.on = { prod, beta }（off｜tester｜all）。正式站預設 off。
create table if not exists public.codex_slots (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    sid     text not null,                      -- 藏品組代號
    i       smallint not null check (i >= 0),   -- 第幾格（從 0 起）
    k       text not null,                      -- 登錄的裝備種類
    u       integer,                            -- 被消耗的那一件的識別碼（Beta＝測試裝備的編號）
    e       smallint not null default 0,        -- 那一件當時的強化等級
    q       smallint not null default 0,        -- 品質（登錄當下）
    need    smallint not null default 0,        -- 這一格要求的最低強化等級（登錄當下）
    src     text not null default 'bag' check (src in ('bag', 'test')),
    at      timestamptz not null default now(),
    primary key (user_id, env, sid, i)
);

create index if not exists codex_slots_at on public.codex_slots (at);

create table if not exists public.codex_marks (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    mk      text not null,                      -- 階級代號（r1、r2…）
    pts     integer not null default 0,         -- 晉升當下的典藏點數
    mail    bigint,                             -- 獎勵信（Beta＝null，不寄）
    at      timestamptz not null default now(),
    primary key (user_id, env, mk)
);

alter table public.codex_slots enable row level security;

alter table public.codex_marks enable row level security;

revoke all on public.codex_slots, public.codex_marks from anon, authenticated;

insert into public.game_config (k, v) values ('codex', '{"on": {"prod": "off", "beta": "tester"}}'::jsonb) on conflict (k) do nothing;

-- @codex-data-begin
update public.game_config set v = v || '{"v":1,"qp":[1,2,4,8,16],"em":[[7,3],[4,2]],"sets":{"b1":{"vol":"base","cat":"gear","s":[["w_sword1",0],["w_staff1",0],["w_bow1",0],["w_blade1",0]]},"b2":{"vol":"base","cat":"gear","s":[["w_head1",0],["w_body1",0],["w_hand1",0],["w_legs1",0],["w_foot1",0],["w_belt1",0]]},"b3":{"vol":"base","cat":"gear","s":[["w_sword2",0],["w_staff2",0],["w_bow2",0],["w_blade2",0]]},"b4":{"vol":"base","cat":"gear","s":[["w_head2",0],["w_body2",0],["w_hand2",0],["w_legs2",0],["w_foot2",0],["w_belt2",0]]},"b5":{"vol":"base","cat":"gear","s":[["w_sword1",6],["w_staff1",6],["w_bow1",6],["w_blade1",6]]},"b6":{"vol":"base","cat":"gear","s":[["w_head2",5],["w_body2",5],["w_hand2",5],["w_legs2",5],["w_foot2",5],["w_belt2",5]]},"b7":{"vol":"base","cat":"gear","s":[["w_sword2",8],["w_staff2",8],["w_bow2",8],["w_blade2",8]]},"g1":{"vol":"goblin","cat":"gear","s":[["g_head1",0],["g_body1",0],["g_legs1",0],["g_foot1",0],["g_hand1",0],["g_belt1",0]]},"g2":{"vol":"goblin","cat":"gear","s":[["g_sword1",0],["g_sword1b",0],["g_staff1",0],["g_bow1",0],["g_blade1",0],["g_blade1b",0]]},"g3":{"vol":"goblin","cat":"gear","s":[["g_neck1",0],["g_ring1",0],["g_neck2",0],["g_ring2",0]]},"g4":{"vol":"goblin","cat":"gear","s":[["g_sword2",0],["g_staff2",0],["g_bow2",0],["g_blade2",0]]},"g5":{"vol":"goblin","cat":"gear","s":[["g_body2k",0],["g_body2m",0],["g_body2a",0],["g_body2s",0]]},"g6":{"vol":"goblin","cat":"gear","s":[["g_head2",0],["g_legs2",0],["g_foot2",0],["g_hand2",0],["g_belt2",0]]},"g7":{"vol":"goblin","cat":"gear","s":[["g_sword2",7],["g_staff2",7],["g_bow2",7],["g_blade2",7]]},"g8":{"vol":"goblin","cat":"gear","s":[["g_sword3",0],["g_staff3",0],["g_bow3",0],["g_blade3",0]]},"g9":{"vol":"goblin","cat":"gear","s":[["g_head3",0],["g_legs3",0],["g_foot3",0],["g_hand3",0],["g_belt3",0]]},"g10":{"vol":"goblin","cat":"gear","s":[["g_body3k",0],["g_body3m",0],["g_ring3",0],["g_neck3",0]]},"g11":{"vol":"goblin","cat":"gear","s":[["g_sword4",0],["g_staff4",0],["g_bow4",0],["g_blade4",0]]},"g12":{"vol":"goblin","cat":"gear","s":[["g_head4",0],["g_hand4",0],["g_foot4",0],["g_ring4",0]]},"c1":{"vol":"crypt","cat":"gear","s":[["c_head1",0],["c_body1",0],["c_legs1",0],["c_foot1",0],["c_hand1",0],["c_belt1",0]]},"c2":{"vol":"crypt","cat":"gear","s":[["c_sword1",0],["c_staff1",0],["c_staff1b",0],["c_bow1",0],["c_bow1b",0],["c_blade1",0]]},"c3":{"vol":"crypt","cat":"gear","s":[["c_neck1",0],["c_ring1",0],["c_neck2",0],["c_ring2",0]]},"c4":{"vol":"crypt","cat":"gear","s":[["c_sword2",0],["c_staff2",0],["c_bow2",0],["c_blade2",0]]},"c5":{"vol":"crypt","cat":"gear","s":[["c_body2k",0],["c_body2m",0],["c_body2a",0],["c_body2s",0]]},"c6":{"vol":"crypt","cat":"gear","s":[["c_head2",0],["c_legs2",0],["c_foot2",0],["c_hand2",0],["c_belt2",0]]},"c7":{"vol":"crypt","cat":"gear","s":[["c_sword2",7],["c_staff2",7],["c_bow2",7],["c_blade2",7]]},"c8":{"vol":"crypt","cat":"gear","s":[["c_sword3",0],["c_staff3",0],["c_bow3",0],["c_blade3",0]]},"c9":{"vol":"crypt","cat":"gear","s":[["c_head3",0],["c_legs3",0],["c_hand3",0],["c_belt3",0],["c_foot3",0],["c_foot3b",0]]},"c10":{"vol":"crypt","cat":"gear","s":[["c_body3k",0],["c_body3m",0],["c_ring3",0],["c_neck3",0]]},"c11":{"vol":"crypt","cat":"gear","s":[["c_sword4",0],["c_staff4",0],["c_bow4",0],["c_blade4",0]]},"c12":{"vol":"crypt","cat":"gear","s":[["c_belt4",0],["c_body4",0],["c_legs4",0],["c_neck4",0]]},"k1":{"vol":"castle","cat":"gear","s":[["k_head1",0],["k_hand1",0],["k_foot1",0],["k_belt2",0],["k_legs2",0],["k_neck2",0]]},"k2":{"vol":"castle","cat":"gear","s":[["k_sword2",0],["k_staff2",0],["k_bow2",0],["k_blade2",0]]},"k3":{"vol":"castle","cat":"gear","s":[["k_head3",0],["k_ring3",0],["k_hand3",0]]},"k4":{"vol":"castle","cat":"gear","s":[["k_sword3",0],["k_staff3",0],["k_bow3",0],["k_blade3",0]]},"k5":{"vol":"castle","cat":"gear","s":[["k_body3k",0],["k_body3m",0]]},"k6":{"vol":"castle","cat":"gear","s":[["k_sword2",7],["k_staff2",7],["k_bow2",7],["k_blade2",7]]},"k7":{"vol":"castle","cat":"gear","s":[["k_neck4",0],["k_ring4",0],["k_foot4",0]]},"k8":{"vol":"castle","cat":"gear","s":[["k_pal4",0],["k_dk4",0]]},"k9":{"vol":"castle","cat":"gear","s":[["k_am4",0],["k_wl4",0],["k_cl4",0]]},"k10":{"vol":"castle","cat":"gear","s":[["k_ss4",0],["k_ba4",0]]},"k11":{"vol":"castle","cat":"gear","s":[["k_ks4",0],["k_as4",0]]},"f1":{"vol":"forge","cat":"gear","s":[["f_head1",0],["f_hand1",0],["f_foot1",0],["f_belt2",0],["f_legs2",0],["f_neck2",0]]},"f2":{"vol":"forge","cat":"gear","s":[["f_sword2",0],["f_staff2",0],["f_bow2",0],["f_blade2",0]]},"f3":{"vol":"forge","cat":"gear","s":[["f_head3",0],["f_ring3",0],["f_hand3",0]]},"f4":{"vol":"forge","cat":"gear","s":[["f_sword3",0],["f_staff3",0],["f_bow3",0],["f_blade3",0]]},"f5":{"vol":"forge","cat":"gear","s":[["f_body3k",0],["f_body3m",0]]},"f6":{"vol":"forge","cat":"gear","s":[["f_sword2",7],["f_staff2",7],["f_bow2",7],["f_blade2",7]]},"f7":{"vol":"forge","cat":"gear","s":[["f_neck4",0],["f_ring4",0],["f_foot4",0]]},"f8":{"vol":"forge","cat":"gear","s":[["f_pal4",0],["f_dk4",0]]},"f9":{"vol":"forge","cat":"gear","s":[["f_am4",0],["f_wl4",0],["f_cl4",0]]},"f10":{"vol":"forge","cat":"gear","s":[["f_ss4",0],["f_ba4",0]]},"f11":{"vol":"forge","cat":"gear","s":[["f_ks4",0],["f_as4",0]]}},"ranks":[{"id":"r1","p":12,"name":"見習蒐藏家","rw":[["tfscroll",5]]},{"id":"r2","p":40,"name":"蒐藏家","rw":[["sscn",1]]},{"id":"r3","p":100,"name":"鑑賞家","rw":[["sscn",2]]},{"id":"r4","p":200,"name":"典藏家","rw":[["sscn",3]]},{"id":"r5","p":360,"name":"博物學者","rw":[["ssch",1]]},{"id":"r6","p":600,"name":"典藏大師","rw":[["ssch",2]]},{"id":"r7","p":900,"name":"傳奇典藏師","rw":[["ssch",3]]},{"id":"r8","p":1200,"name":"奧蘭德活史書","rw":[["ssch",5]]}]}'::jsonb, updated_at = now() where k = 'codex';

-- @codex-data-end

create or replace function public._cx_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'codex'), '{}'::jsonb)
$$;

create or replace function public._cx_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select case g.v -> 'on' ->> public._soul_env() when 'all' then true when 'tester' then coalesce(p_role in ('tester', 'gm'), false) else false end
        from public.game_config g where g.k = 'codex'), false)
$$;

-- 一格的典藏點數＝品質點數 × 強化條件倍率（em 由高到低：[[7, 3], [4, 2]]）
create or replace function public._cx_pt(p_c jsonb, p_q integer, p_need integer) returns integer
language sql immutable set search_path = '' as $$
    select coalesce((p_c -> 'qp' ->> greatest(0, coalesce(p_q, 0)))::integer, 0)
         * coalesce((select (t.x ->> 1)::integer from jsonb_array_elements(case when jsonb_typeof(p_c -> 'em') = 'array' then p_c -> 'em' else '[]'::jsonb end) with ordinality t(x, n)
                     where coalesce(p_need, 0) >= (t.x ->> 0)::integer order by t.n limit 1), 1)
$$;

create or replace function public._cx_pts(p_uid uuid, p_env text, p_c jsonb) returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce(sum(public._cx_pt(p_c, s.q, s.need)), 0)::integer from public.codex_slots s where s.user_id = p_uid and s.env = p_env
$$;

-- 自己的收藏進度：{ got: { 藏品組: { "第幾格": 登錄時的強化等級 } }, pts, marks: [階級代號] }
create or replace function public._cx_view(p_uid uuid, p_env text, p_c jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
        'got', coalesce((select jsonb_object_agg(x.sid, x.m) from (select s.sid, jsonb_object_agg(s.i::text, s.e) as m from public.codex_slots s where s.user_id = p_uid and s.env = p_env group by s.sid) x), '{}'::jsonb),
        'pts', public._cx_pts(p_uid, p_env, p_c),
        'marks', coalesce((select jsonb_agg(m.mk order by m.at, m.mk) from public.codex_marks m where m.user_id = p_uid and m.env = p_env), '[]'::jsonb))
$$;

-- Beta 測試裝備（和 Beta 測試工坊共用）
create or replace function public._cx_tg(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select t.tg from public.soul_tdia t where t.user_id = p_uid), '[]'::jsonb)
$$;

-- 城鎮讀一次（戰鬥中不讀）。沒開放＝{ ok: true, on: false }
-- 開放＝{ ok, on, env, test: 這一站用測試裝備, v: 收藏內容版本, n: 藏品組數, got, pts, marks, tg: 測試裝備（只有 test）, kit: 能不能領測試補給 }
create or replace function public.codex_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cx_cfg();
    ev  text := public._soul_env();
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._cx_on(p.role) or jsonb_typeof(c -> 'sets') is distinct from 'object' then return jsonb_build_object('ok', true, 'on', false); end if;
    return jsonb_build_object('ok', true, 'on', true, 'env', ev, 'test', ev = 'beta', 'v', c -> 'v', 'n', (select count(*) from jsonb_object_keys(c -> 'sets')))
        || public._cx_view(uid, ev, c)
        || case when ev = 'beta' then jsonb_build_object('tg', public._cx_tg(uid), 'kit', p.role in ('tester', 'gm')) else '{}'::jsonb end;
end $$;

-- 登錄一件裝備到藏品組的某一格（裝備永久消耗）。p_sid 藏品組、p_i 第幾格、p_u 要交出的那一件的識別碼、p_rev 存檔版本（Beta 不看）
-- 回傳 { ok: true, sid, i, k, e, done: 這一組完成了, up: [新晉升的階級代號], got, pts, marks, rev, data（正式站）｜tg（Beta） }
--   或 { ok: false, reason: banned | restart | ops | off | bad | cannot | stale | have（這一格登錄過了，附最新進度）| noitem | mismatch | low（強化等級不夠）| locked | frozen | trade }
create or replace function public.codex_reg(p_sid text, p_i integer, p_u integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cx_cfg();
    lc   jsonb := public._cfg();
    ev   text := public._soul_env();
    st   jsonb;
    sl   jsonb;
    nk   text;
    ne   integer;
    q    integer;
    d    jsonb;
    rv   integer;
    bag  jsonb;
    tgv  jsonb;
    idx  integer;
    v    jsonb;
    ge   integer;
    pts  integer;
    r    jsonb;
    its  jsonb;
    mid  bigint;
    up   jsonb := '[]'::jsonb;
    done boolean;
    n    integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('codex', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._cx_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    st := c -> 'sets' -> p_sid;
    if p_sid is null or p_i is null or p_u is null or p_i < 0 or p_i > 99 or jsonb_typeof(st) is distinct from 'object' or coalesce(st ->> 'cat', 'gear') <> 'gear' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    sl := st -> 's' -> p_i;
    if jsonb_typeof(sl) is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nk := sl ->> 0; ne := greatest(0, coalesce((sl ->> 1)::integer, 0));
    -- 只收掉落表裡、已經開放品質的正式裝備（測試用裝備、還沒開放的金裝不能登錄）
    if nk is null or nk like 't\_%' or not (lc -> 'items') ? nk or coalesce((lc -> 'items' -> nk ->> 'sell')::numeric, 0) <= 0 or (lc -> 'stack') ? nk
       or coalesce((lc -> 'items' -> nk ->> 'q')::integer, 0) > coalesce((lc ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    q := coalesce((lc -> 'items' -> nk ->> 'q')::integer, 0);
    -- 先鎖住裝備的來源（同一個帳號的登錄因此一筆一筆來），再看這一格
    if ev = 'beta' then
        insert into public.soul_tdia (user_id) values (uid) on conflict (user_id) do nothing;
        select t.tg into tgv from public.soul_tdia t where t.user_id = uid for update;
        tgv := case when jsonb_typeof(tgv) = 'array' then tgv else '[]'::jsonb end;
    else
        select data, rev into d, rv from public.saves where user_id = uid for update;
        if not found or rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    end if;
    if exists (select 1 from public.codex_slots s where s.user_id = uid and s.env = ev and s.sid = p_sid and s.i = p_i) then
        return jsonb_build_object('ok', false, 'reason', 'have') || public._cx_view(uid, ev, c);
    end if;
    select (t.n - 1)::integer, t.x into idx, v from jsonb_array_elements(case when ev = 'beta' then tgv else bag end) with ordinality t(x, n)
        where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = p_u::text order by t.n limit 1; -- 正式站只找背包：穿在身上、倉庫、暫存箱裡的不會被消耗
    if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if v ->> 'k' is distinct from nk then return jsonb_build_object('ok', false, 'reason', 'mismatch'); end if;
    ge := greatest(0, least(15, public._ge(v)));
    if ge < ne then return jsonb_build_object('ok', false, 'reason', 'low', 'need', ne, 'e', ge); end if;
    if ev <> 'beta' then
        if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if;
        if public._frozen(uid, p_u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
        if exists (select 1 from public.trades t where t.st = 'open' and ((t.a = uid and t.ao -> 'items' @> jsonb_build_array(jsonb_build_object('u', p_u)))
                                                                      or (t.b = uid and t.bo -> 'items' @> jsonb_build_array(jsonb_build_object('u', p_u))))) then
            return jsonb_build_object('ok', false, 'reason', 'trade');
        end if;
    end if;
    insert into public.codex_slots (user_id, env, sid, i, k, u, e, q, need, src) values (uid, ev, p_sid, p_i, nk, p_u, ge, q, ne, case when ev = 'beta' then 'test' else 'bag' end);
    if ev = 'beta' then
        tgv := tgv - idx;
        update public.soul_tdia set tg = tgv, tr = tr + 1 where user_id = uid;
    else
        d := jsonb_set(d, '{bag}', jsonb_set(bag, array[idx::text], 'null'::jsonb));
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    end if;
    select count(*) into n from public.codex_slots s where s.user_id = uid and s.env = ev and s.sid = p_sid and s.i < jsonb_array_length(st -> 's');
    done := n >= jsonb_array_length(st -> 's');
    -- 典藏階級：點數到了、還沒晉升過的每一階各記一次；正式站寄獎勵信（Beta 只記錄）
    pts := public._cx_pts(uid, ev, c);
    for r in select t.x from jsonb_array_elements(case when jsonb_typeof(c -> 'ranks') = 'array' then c -> 'ranks' else '[]'::jsonb end) with ordinality t(x, n) order by t.n loop
        continue when coalesce(r ->> 'id', '') = '' or coalesce((r ->> 'p')::integer, 2147483647) > pts;
        insert into public.codex_marks (user_id, env, mk, pts) values (uid, ev, r ->> 'id', pts) on conflict (user_id, env, mk) do nothing;
        continue when not found;
        up := up || jsonb_build_array(r ->> 'id');
        its := coalesce((select jsonb_agg(jsonb_build_object('k', t.x ->> 0, 'n', (t.x ->> 1)::integer) order by t.n) from jsonb_array_elements(case when jsonb_typeof(r -> 'rw') = 'array' then r -> 'rw' else '[]'::jsonb end) with ordinality t(x, n)
                         where (lc -> 'items') ? (t.x ->> 0) and (t.x ->> 1)::integer > 0), '[]'::jsonb);
        if ev <> 'beta' and jsonb_array_length(its) > 0 then
            insert into public.mails (user_id, to_name, sender, title, body, items, kind)
                values (uid, coalesce(p.name, d ->> 'name'), '典藏官艾莉諾', '典藏階級晉升：' || coalesce(r ->> 'name', r ->> 'id'),
                    '勇者，你交給典藏館的藏品已經累積到 ' || pts || E' 點典藏點數。\n\n奧蘭德的歷史因為你而多了一頁——典藏館授予你「' || coalesce(r ->> 'name', r ->> 'id') || E'」的階級，這是館方的一點謝禮。\n\n附件沒有領取期限。',
                    its, 'codex') returning id into mid;
            update public.codex_marks set mail = mid where user_id = uid and env = ev and mk = r ->> 'id';
        end if;
        insert into public.audit_log (actor, action, target, detail) values (uid, 'codex_rank', uid, jsonb_build_object('env', ev, 'mk', r ->> 'id', 'pts', pts, 'mail', mid, 'items', its));
        mid := null;
    end loop;
    if ev <> 'beta' then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'codex', 'k', nk, 'u', p_u, 'e', ge, 'ref', jsonb_build_object('sid', p_sid, 'i', p_i, 'need', ne))));
        perform public._econ(uid, jsonb_build_object('codex_reg|q' || q, 1, 'codex_enh|q' || q, case when ge > 0 then 1 else 0 end, 'codex_set', case when done then 1 else 0 end));
    end if;
    return jsonb_build_object('ok', true, 'sid', p_sid, 'i', p_i, 'k', nk, 'e', ge, 'done', done, 'up', up) || public._cx_view(uid, ev, c)
        || case when ev = 'beta' then jsonb_build_object('tg', tgv) else jsonb_build_object('rev', rv + 1, 'data', d) end;
end $$;

-- Beta 測試補給：把某一冊所有「還沒登錄」的格子需要的裝備（已經強化到需要的等級）放進測試裝備，另外附兩件驗收用的：
--   一件強化不足的、一件超過需要等級的。只有 Beta 站的測試帳號與 GM；每次先清掉上一次補給留下的測試裝備（最多 60 件）。不碰存檔。
-- 回傳 { ok, tg, add } 或 { ok: false, reason: role | prod | restart | ops | off | bad | cooldown }
create or replace function public.codex_kit(p_vol text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cx_cfg();
    lc   jsonb := public._cfg();
    vtu  integer;
    addg jsonb := '[]'::jsonb;
    f    record;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if public._soul_env() is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._cx_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_vol is null or not exists (select 1 from jsonb_each(c -> 'sets') t(k, v) where t.v ->> 'vol' = p_vol) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if (select count(*) from public.audit_log a where a.actor = uid and a.action = 'codex_kit' and a.at > now() - interval '1 minute') >= 6 then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    insert into public.soul_tdia (user_id) values (uid) on conflict (user_id) do nothing;
    select coalesce(t.tu, 0) into vtu from public.soul_tdia t where t.user_id = uid for update;
    for f in select t.k as sid, (s.n - 1)::integer as i, s.x ->> 0 as k, coalesce((s.x ->> 1)::integer, 0) as e
             from jsonb_each(c -> 'sets') t(k, v), jsonb_array_elements(t.v -> 's') with ordinality s(x, n)
             where t.v ->> 'vol' = p_vol and (lc -> 'items') ? (s.x ->> 0)
               and not exists (select 1 from public.codex_slots cs where cs.user_id = uid and cs.env = 'beta' and cs.sid = t.k and cs.i = s.n - 1)
             order by t.k, s.n limit 58 loop
        vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', f.e));
        if jsonb_array_length(addg) = 1 then -- 驗收用：同一種再給一件 +15 的（超過需要的等級，登錄前會特別警告），需要強化的那一種再給一件 +0 的（等級不足，不能登錄）
            vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', 15));
        end if;
    end loop;
    for f in select s.x ->> 0 as k from jsonb_each(c -> 'sets') t(k, v), jsonb_array_elements(t.v -> 's') with ordinality s(x, n)
             where t.v ->> 'vol' = p_vol and coalesce((s.x ->> 1)::integer, 0) > 0 and (lc -> 'items') ? (s.x ->> 0) order by t.k, s.n limit 1 loop
        vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', 0));
    end loop;
    update public.soul_tdia set tg = addg, tu = vtu, tr = tr + 1 where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'codex_kit', uid, jsonb_build_object('vol', p_vol, 'tgear', jsonb_array_length(addg)));
    return jsonb_build_object('ok', true, 'tg', addg, 'add', jsonb_array_length(addg));
end $$;

-- GM：某位玩家的收藏（兩個站別都列）。{ ok, pts: { prod, beta }, slots: [{ env, sid, i, k, u, e, q, need, src, at }]（新到舊）, marks: [{ env, mk, pts, mail, at }] }
create or replace function public.gm_codex_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public._cx_cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true,
        'pts', jsonb_build_object('prod', public._cx_pts(p_user, 'prod', c), 'beta', public._cx_pts(p_user, 'beta', c)),
        'slots', coalesce((select jsonb_agg(jsonb_build_object('env', s.env, 'sid', s.sid, 'i', s.i, 'k', s.k, 'u', s.u, 'e', s.e, 'q', s.q, 'need', s.need, 'src', s.src, 'at', s.at) order by s.at desc, s.sid, s.i)
                           from public.codex_slots s where s.user_id = p_user), '[]'::jsonb),
        'marks', coalesce((select jsonb_agg(jsonb_build_object('env', m.env, 'mk', m.mk, 'pts', m.pts, 'mail', m.mail, 'at', m.at) order by m.at desc)
                           from public.codex_marks m where m.user_id = p_user), '[]'::jsonb));
end $$;

-- GM：全站收藏概況（各站別）。{ ok, env: { prod: { users, slots, pts, q: [各品質登錄件數], enh: 強化過的件數, d7: 近 7 天登錄件數, ranks: { 階級: 人數 }, sets: { 藏品組: 登錄格數 } }, beta: … } }
create or replace function public.gm_codex_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public._cx_cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true, 'on', c -> 'on', 'env', coalesce((select jsonb_object_agg(z.env, z.o) from (
        select e.env, jsonb_build_object(
            'users', (select count(distinct s.user_id) from public.codex_slots s where s.env = e.env),
            'slots', (select count(*) from public.codex_slots s where s.env = e.env),
            'pts', (select coalesce(sum(public._cx_pt(c, s.q, s.need)), 0) from public.codex_slots s where s.env = e.env),
            'q', (select jsonb_agg((select count(*) from public.codex_slots s where s.env = e.env and s.q = g.q) order by g.q) from generate_series(0, 4) g(q)),
            'enh', (select count(*) from public.codex_slots s where s.env = e.env and s.e > 0),
            'd7', (select count(*) from public.codex_slots s where s.env = e.env and s.at > now() - interval '7 days'),
            'ranks', coalesce((select jsonb_object_agg(y.mk, y.n) from (select m.mk, count(*) as n from public.codex_marks m where m.env = e.env group by m.mk) y), '{}'::jsonb),
            'sets', coalesce((select jsonb_object_agg(y.sid, y.n) from (select s.sid, count(*) as n from public.codex_slots s where s.env = e.env group by s.sid) y), '{}'::jsonb)) as o
        from (values ('prod'), ('beta')) e(env)) z), '{}'::jsonb));
end $$;

revoke execute on function public._cx_cfg(), public._cx_on(text), public._cx_pt(jsonb, integer, integer), public._cx_pts(uuid, text, jsonb), public._cx_view(uuid, text, jsonb), public._cx_tg(uuid),
    public.codex_state(), public.codex_reg(text, integer, integer, integer), public.codex_kit(text), public.gm_codex_user(uuid), public.gm_codex_stats() from public, anon, authenticated;

grant execute on function public.codex_state(), public.codex_reg(text, integer, integer, integer), public.codex_kit(text), public.gm_codex_user(uuid), public.gm_codex_stats() to authenticated;
-- @codex-end
commit;
select 'ok' as patch, (select v -> 'on' from public.game_config where k = 'codex') as codex_on, (select count(*) from jsonb_object_keys((select v -> 'sets' from public.game_config where k = 'codex'))) as sets, (select count(*) from public.codex_slots) as slots;
