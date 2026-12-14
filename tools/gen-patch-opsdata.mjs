// 營運數據接口 v1（@opsdata）的資料庫更新檔：node tools/gen-patch-opsdata.mjs → supabase/patch-opsdata.sql（＋ patch-opsdata-rollback.sql）
//   patch-opsdata.sql ＝ 前置檢查（正式服的 account_bootstrap／_asset_prune 必須是 BASE 的版本（或已經套過這份），否則整份失敗，避免蓋掉沒記錄的修改）
//                       ＋ schema.sql 的 @opsdata-begin～end（新欄位、account_ref、seen_day、ops_snapshot／ops_attribution、ops_reader 與權限檢查）
//                       ＋ 和 BASE（預設 origin/main）不同的既有函式（從 schema.sql 原樣擷取最後一次定義：account_bootstrap、_asset_prune）。
//   不改玩家的存檔、資產、帳號；既有帳號的歸因欄位維持 null。可重複執行。
//   patch-opsdata-rollback.sql：改過的函式換回 BASE 的版本、移除新增的函式、角色、資料表與欄位（歸因與登入紀錄一併刪除，見檔頭）。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const root = new URL('..', import.meta.url)
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const BASE = process.env.BASE || 'origin/main'
const base = norm(execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }))
const block = (a, z) => { const i = s.indexOf(a), j = s.indexOf(z); if (i < 0 || j < i) throw new Error('schema.sql 找不到 ' + a); return s.slice(i, j + z.length) }
const sec = block('-- @opsdata-begin', '-- @opsdata-end')
const defs = (src) => {
    const o = new Map()
    for (const m of src.matchAll(/^create or replace function public\.([a-z_0-9]+)\(/gm)) {
        const i = m.index, j = src.indexOf('\nend $$;', i), k = src.indexOf('\n$$;', i), q = src.indexOf('\nend $ops$;', i)
        const e = Math.min(j < 0 ? Infinity : j + '\nend $$;'.length, k < 0 ? Infinity : k + '\n$$;'.length, q < 0 ? Infinity : q + '\nend $ops$;'.length)
        if (e === Infinity) throw new Error(m[1] + ' 沒有結尾')
        o.set(m[1], src.slice(i, e))
    }
    return o
}
const A = defs(s), B = defs(base)
const NEW = [...A.keys()].filter((k) => !B.has(k)), GONE = [...B.keys()].filter((k) => !A.has(k))
const CHG = [...A.keys()].filter((k) => B.has(k) && A.get(k) !== B.get(k))
if (GONE.length) throw new Error('有函式被移除了：' + GONE.join(' '))
const inSec = (k) => sec.includes(`create or replace function public.${k}(`)
const stray = NEW.filter((k) => !inSec(k)); if (stray.length) throw new Error('@opsdata 段落以外的新函式：' + stray.join(' '))
const EXPECT = ['account_bootstrap', '_asset_prune']
const body = CHG.filter((k) => !inSec(k))
if (body.join() !== EXPECT.join() && [...body].sort().join() !== [...EXPECT].sort().join()) throw new Error('預期只改 account_bootstrap、_asset_prune，實際：' + body.join(' '))
const sig = (d) => d.slice(0, d.indexOf(')') + 1)
for (const k of body) if (sig(A.get(k)) !== sig(B.get(k))) throw new Error(k + ' 的參數變了（要先 drop）')
for (const t of [sec, ...body.map((k) => A.get(k))]) for (const m of t.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where（正式服 pg_safeupdate）：' + m[0].slice(0, 120))
// 函式本體（pg_proc.prosrc）＝ as $$ 與結尾 $$ 之間的文字；用 md5 確認正式服現在的版本是 BASE 的版本（或已經套過這份更新檔：可重複執行）
const src = (d) => { const a = d.indexOf(' as $$') + ' as $$'.length, z = d.lastIndexOf('$$;'); return d.slice(a, z) }
const md5 = (t) => crypto.createHash('md5').update(t, 'utf8').digest('hex')
const pre = body.map((k) => `    if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.${sig(B.get(k)).replace(/^create or replace function public\./, '').replace(/\b(p_[a-z_0-9]+) ([a-z\[\]]+)( default [^,)]+)?/g, '$2')}'::regprocedure) not in ('${md5(src(B.get(k)))}', '${md5(src(A.get(k)))}') then
        raise exception '正式服的 public.${k} 和 ${BASE} 不一致：先查明差異再套用（沒有任何變更）';
    end if;`)
const out = `-- 營運數據接口 v1（@opsdata，2026-12-15）的資料庫更新檔：由 tools/gen-patch-opsdata.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：欄位 profiles.ref／utm／ref_at、資料表 seen_day、函式 ${NEW.join('、')}、角色 ops_reader（沒有密碼＝不能登入）
-- 修改：${body.join('、')}（登入時寫一列每日登入紀錄；保留期限清理加 seen_day）
-- 不修改玩家的存檔、資產、裝備與帳號；既有帳號的歸因欄位維持 null（不回填）。可重複執行。還原：patch-opsdata-rollback.sql
-- 套用前先跑 supabase/ops-reader-audit-readonly.sql 的「套用前」段落。
begin;
-- 前置檢查：要改的既有函式必須是 ${BASE}（${execSync(`git rev-parse --short ${BASE}`, { cwd: root, encoding: 'utf8' }).trim()}）的版本或這份更新檔的版本（重複執行）
do $pre$ begin
${pre.join('\n')}
end $pre$;

${sec}

-- ── 修改的既有函式（和 schema.sql 相同）
${body.map((k) => A.get(k)).join('\n\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-opsdata.sql', import.meta.url), out)
const drops = NEW.map((k) => `drop function if exists ${sig(A.get(k)).replace('create or replace function ', '').replace(/\b(p_[a-z_0-9]+) ([a-z\[\]]+)( default [^,)]+)?/g, '$2')};`)
const rb = `-- 還原 patch-opsdata.sql（營運數據接口 v1）：由 tools/gen-patch-opsdata.mjs 產生，不要手改。
-- 改過的函式換回 ${BASE} 的版本；移除 ops_reader、兩個營運函式、account_ref、seen_day 與 profiles 的三個歸因欄位。
-- 注意：會刪除已經記錄的玩家來源與每日登入紀錄（統計資料，不影響存檔與資產）。只想停止營運部連線時，不要跑這份，改用：alter role ops_reader nologin;
begin;
${body.map((k) => B.get(k)).join('\n\n')}

do $$ begin
    if exists (select 1 from pg_roles where rolname = 'ops_reader') then
        execute 'revoke all on schema public from ops_reader';
        execute 'drop owned by ops_reader';
        execute 'drop role ops_reader';
    end if;
end $$;
${drops.join('\n')}
drop table if exists public.seen_day;
alter table public.profiles drop column if exists ref, drop column if exists utm, drop column if exists ref_at;
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-opsdata-rollback.sql', import.meta.url), rb)
const h = (f) => { const b = fs.readFileSync(new URL('../supabase/' + f, import.meta.url)); return `${f} ${b.length} bytes sha256 ${crypto.createHash('sha256').update(b).digest('hex')}` }
console.log('新增：' + NEW.join(' ') + '\n修改：' + body.join(' ') + '\n' + h('patch-opsdata.sql') + '\n' + h('patch-opsdata-rollback.sql'))

// ── 正式服唯讀查核（套用前／套用後）：supabase/ops-reader-audit-readonly.sql。只有 select，不改任何東西；函式指紋由這裡算，和更新檔同步
const body2 = (d) => { const m = d.match(/ as (\$[a-z]*\$)\n?/); const a = m.index + ' as '.length + m[1].length, z = d.lastIndexOf(m[1]); return d.slice(a, z) }
const fp = (k, d) => `('${k}', '${md5(body2(d))}')`
const audit = `-- 營運數據接口 v1（@opsdata）正式服唯讀查核：由 tools/gen-patch-opsdata.mjs 產生，不要手改。只有 select，不改任何資料或設定。
-- 在 Supabase SQL Editor（專案 odnhsczwyzajolgubmgg，不是自由人主站）分段執行：
--   【套用前】確認要改的函式和 ${BASE} 一致、沒有對 PUBLIC 開放的危險函式、資料量（只有數量，不含玩家資料）
--   【套用後】ops_reader 在所有 schema 的實際權限、角色屬性與預設值、函式指紋、登入紀錄是否開始累積、快照耗時

-- ═══ 【套用前】1. 要改的既有函式：期望 base（${BASE}）；new 代表已經套過
select v.f, case md5(p.prosrc) when v.b then 'base' when v.n then 'new' else '不一致：停止' end as state
from (values ${body.map((k) => `('${k}', '${md5(body2(B.get(k)))}', '${md5(body2(A.get(k)))}')`).join(', ')}) v(f, b, n)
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
from (values ${[...body, ...NEW].map((k) => fp(k, A.get(k))).join(', ')}) v(f, h)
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
`
fs.writeFileSync(new URL('../supabase/ops-reader-audit-readonly.sql', import.meta.url), audit)
