-- 營運數據接口 v1（@opsdata）正式服唯讀查核：由 tools/gen-patch-opsdata.mjs 產生，不要手改。只有 select，不改任何資料或設定。
-- 在 Supabase SQL Editor（專案 odnhsczwyzajolgubmgg，不是自由人主站）分段執行：
--   【套用前】確認要改的函式和 origin/main 一致、沒有對 PUBLIC 開放的危險函式、資料量（只有數量，不含玩家資料）
--   【套用後】ops_reader 在所有 schema 的實際權限、角色屬性與預設值、函式指紋、登入紀錄是否開始累積、快照耗時

-- ═══ 【套用前】1. 要改的既有函式：期望 base（origin/main）；new 代表已經套過
select v.f, case md5(p.prosrc) when v.b then 'base' when v.n then 'new' else '不一致：停止' end as state
from (values ('account_bootstrap', 'ac367b313b1298b046515967713b01d8', '4e6e37c7f7b0f527a7f65bb952a440c4'), ('_asset_prune', '8f9906938e88cdc39b38a9979444596d', '14b7306e468122e1dae6ea04f8c628e9')) v(f, b, n)
left join pg_proc p on p.oid = to_regprocedure('public.' || v.f || '()');

-- 【套用前】2. public 裡對 PUBLIC 開放執行的函式（期望 0 列；有的話 ops_reader 也能執行，更新檔會整份失敗）
select p.oid::regprocedure as fn, p.prosecdef as definer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and has_function_privilege('public', p.oid, 'execute') order by 1;

-- 【套用前】3. 所有 schema 裡「PUBLIC 有 schema 使用權＋函式執行權」的 security definer 函式（新角色登入後就能呼叫的；期望只有內建或無害的，逐一確認）
select n.nspname as schema, p.oid::regprocedure as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema') and has_schema_privilege('public', n.oid, 'usage') and has_function_privilege('public', p.oid, 'execute') order by 1, 2;

-- 【套用前】4. PUBLIC 能讀寫的資料表（pg_catalog／information_schema 以外；期望 0 列或只有 extensions 的統計檢視）
select c.oid::regclass as rel, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and c.relkind in ('r', 'p', 'v', 'm', 'f')
  and (has_table_privilege('public', c.oid, 'select') or has_table_privilege('public', c.oid, 'insert') or has_table_privilege('public', c.oid, 'update') or has_table_privilege('public', c.oid, 'delete')) order by 1;

-- 【套用前】4b. PUBLIC 能建立物件的 schema（PostgreSQL 15 以後預設沒有；期望 0 列，否則更新檔最後的權限檢查會讓整份失敗）
select n.nspname as schema from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and has_schema_privilege('public', n.oid, 'create') order by 1;

-- 【套用前】5. 資料量（評估快照負載；只有數量與大小）
select (select count(*) from public.profiles) as profiles, (select count(*) from public.saves) as saves,
    pg_size_pretty(pg_total_relation_size('public.saves')) as saves_size, (select count(*) from public.play_day) as play_day,
    (select count(*) from public.run_obs) as run_obs, (select count(*) from public.raid_rooms) as raid_rooms,
    (select count(*) from pg_roles where rolname = 'ops_reader') as ops_reader_exists, current_setting('server_version') as pg;

-- ═══ 【套用後】6. ops_reader 能執行的函式（pg_catalog 以外、而且有 schema 使用權；期望只有 public.ops_snapshot()、public.ops_attribution()，其他逐一確認無害）
select n.nspname as schema, p.oid::regprocedure as fn, p.prosecdef as definer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema') and has_schema_privilege('ops_reader', n.oid, 'usage') and has_function_privilege('ops_reader', p.oid, 'execute') order by 1, 2;

-- 【套用後】7. ops_reader 能存取的資料表（任何 schema；期望 0 列）
select c.oid::regclass as rel from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  and (has_table_privilege('ops_reader', c.oid, 'select') or has_table_privilege('ops_reader', c.oid, 'insert') or has_table_privilege('ops_reader', c.oid, 'update') or has_table_privilege('ops_reader', c.oid, 'delete')) order by 1;

-- 【套用後】7b. ops_reader 能建立物件的 schema（期望 0 列）
select n.nspname as schema from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and has_schema_privilege('ops_reader', n.oid, 'create') order by 1;

-- 【套用後】8. 角色屬性、成員關係、預設值、密碼是否已設定（不顯示密碼）
select r.rolname, r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolconnlimit, r.rolcanlogin,
    (select count(*) from pg_auth_members m where m.member = r.oid) as member_of,
    (select s.setconfig from pg_db_role_setting s where s.setrole = r.oid and s.setdatabase = 0) as settings
from pg_roles r where r.rolname = 'ops_reader';

-- 【套用後】9. 函式指紋（期望全部 ok）與權限
select v.f, md5(p.prosrc) = v.h as ok, p.prosecdef as definer, p.provolatile as vol, p.proconfig,
    has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('ops_reader', p.oid, 'execute') as ops
from (values ('account_bootstrap', '4e6e37c7f7b0f527a7f65bb952a440c4'), ('_asset_prune', '14b7306e468122e1dae6ea04f8c628e9'), ('account_ref', '8fa6c2bee2fbe57de64ecb53431ae8f7'), ('ops_snapshot', '67ee85836b5d35db1191ceeb68ac5169'), ('ops_attribution', '18a55b124895d98d602e4930a04e9972')) v(f, h)
left join pg_proc p on p.proname = v.f and p.pronamespace = 'public'::regnamespace;

-- 【套用後】10. 登入紀錄開始累積（只有數量）；歸因欄位只會出現在套用後建立的帳號
select (select count(*) from public.seen_day) as seen_rows, (select min(day) from public.seen_day) as seen_from,
    (select count(*) from public.profiles where ref_at is not null) as ref_rows,
    (select count(*) from public.profiles where ref_at is not null and ref_at < created_at) as ref_before_created_should_be_0;

-- 【套用後】11. 快照耗時（唯讀交易；只看執行時間與讀取量，結果不顯示）
begin read only;
explain (analyze, buffers, timing off, summary on) select public.ops_snapshot();
explain (analyze, buffers, timing off, summary on) select public.ops_attribution();
rollback;
