-- 營運數據接口 v1（@opsdata）正式服唯讀查核：由 tools/gen-patch-opsdata.mjs 產生，不要手改。只有 select，不改任何資料或設定。
-- 在 Supabase SQL Editor（專案 odnhsczwyzajolgubmgg，不是自由人主站）分段執行：
--   【套用前】要改的函式和 origin/main 一致、沒有對 PUBLIC 開放而且能直接呼叫的函式、API 角色的逾時設定、資料量（只有數量）
--   【套用後】新函式與資料表的實際權限、函式指紋、憑證清單（不含雜湊）、登入紀錄是否開始累積、快照耗時
--   callable：trigger／event_trigger 函式不能直接呼叫（例如平台的 rls_auto_enable），標成 false；其他一律 true，不排除

-- ═══ 【套用前】1. 要改的既有函式：期望 base（origin/main）；new 代表已經套過
select v.f, case md5(p.prosrc) when v.b then 'base' when v.n then 'new' else '不一致：停止' end as state
from (values ('account_bootstrap', 'ac367b313b1298b046515967713b01d8', '4e6e37c7f7b0f527a7f65bb952a440c4'), ('_asset_prune', '8f9906938e88cdc39b38a9979444596d', '14b7306e468122e1dae6ea04f8c628e9')) v(f, b, n)
left join pg_proc p on p.oid = to_regprocedure('public.' || v.f || '()');

-- 【套用前】2. public 裡對 PUBLIC 開放執行的函式（期望 callable = true 的 0 列；有的話更新檔最後的權限檢查會讓整份失敗）
select p.oid::regprocedure as fn, p.prosecdef as definer, p.prorettype::regtype as returns, p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype) as callable
from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('public', p.oid, 'execute') order by 4 desc, 1;

-- 【套用前】3. API 角色的設定（ops_api 以 anon 執行；statement_timeout 就是取數的逾時上限）、資料庫版本、不應該存在的 ops_reader
select r.rolname, (select s.setconfig from pg_db_role_setting s where s.setrole = r.oid and s.setdatabase = 0) as settings, current_setting('server_version') as pg,
    (select count(*) from pg_roles where rolname = 'ops_reader') as ops_reader_should_be_0
from pg_roles r where r.rolname in ('anon', 'authenticated', 'authenticator') order by 1;

-- 【套用前】4. 資料量（評估快照負載；只有數量與大小）
select (select count(*) from public.profiles) as profiles, (select count(*) from public.saves) as saves,
    pg_size_pretty(pg_total_relation_size('public.saves')) as saves_size, (select count(*) from public.play_day) as play_day,
    (select count(*) from public.run_obs) as run_obs, (select count(*) from public.raid_rooms) as raid_rooms;

-- ═══ 【套用後】5. 函式指紋（期望全部 ok）與權限：ops_api 只有 anon；ops_snapshot／ops_attribution 全部 false；account_ref 只有 authenticated
select v.f, md5(p.prosrc) = v.h as ok, p.prosecdef as definer, p.provolatile as vol, p.proconfig,
    has_function_privilege('public', p.oid, 'execute') as pub, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
from (values ('account_bootstrap', '4e6e37c7f7b0f527a7f65bb952a440c4'), ('_asset_prune', '14b7306e468122e1dae6ea04f8c628e9'), ('account_ref', '8fa6c2bee2fbe57de64ecb53431ae8f7'), ('ops_snapshot', '67ee85836b5d35db1191ceeb68ac5169'), ('ops_attribution', '18a55b124895d98d602e4930a04e9972'), ('ops_api', 'af2b3449030bd6f9b4df546c95bbe742')) v(f, h)
left join pg_proc p on p.proname = v.f and p.pronamespace = 'public'::regnamespace;

-- 【套用後】6. 新資料表：RLS 開著、用戶端角色沒有任何權限（期望 rls = true、其他全部 false）
select c.oid::regclass as rel, c.relrowsecurity as rls,
    has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete') as anon,
    has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete') as auth,
    has_table_privilege('public', c.oid, 'select') or has_table_privilege('public', c.oid, 'insert') or has_table_privilege('public', c.oid, 'update') or has_table_privilege('public', c.oid, 'delete') as pub
from pg_class c where c.oid in ('public.ops_keys'::regclass, 'public.seen_day'::regclass) order by 1;

-- 【套用後】7. 營運部 API 憑證（不顯示雜湊）：有效的應該只有交付給營運部的那一把
select label, created_at, expires_at, revoked_at, last_used_at, n_used, revoked_at is null and (expires_at is null or expires_at > now()) as active from public.ops_keys order by id;

-- 【套用後】8. 登入紀錄開始累積（只有數量）；歸因欄位只會出現在套用後建立的帳號
select (select count(*) from public.seen_day) as seen_rows, (select min(day) from public.seen_day) as seen_from,
    (select count(*) from public.profiles where ref_at is not null) as ref_rows,
    (select count(*) from public.profiles where ref_at is not null and ref_at < created_at) as ref_before_created_should_be_0;

-- 【套用後】9. 快照耗時（唯讀交易；只看執行時間與讀取量，結果不顯示）
begin read only;
explain (analyze, buffers, timing off, summary on) select public.ops_snapshot();
explain (analyze, buffers, timing off, summary on) select public.ops_attribution();
rollback;
