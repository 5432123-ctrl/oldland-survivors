// 營運數據接口 v1（@opsdata）的資料庫更新檔：node tools/gen-patch-opsdata.mjs → supabase/patch-opsdata.sql（＋ patch-opsdata-rollback.sql）
//   patch-opsdata.sql ＝ 前置檢查（正式服的 account_bootstrap／_asset_prune 必須是 BASE 的版本（或已經套過這份），否則整份失敗，避免蓋掉沒記錄的修改）
//                       ＋ schema.sql 的 @opsdata-begin～end（新欄位、account_ref、seen_day、ops_snapshot／ops_attribution、ops_keys、ops_api 與權限檢查）
//                       ＋ 和 BASE（預設 origin/main）不同的既有函式（從 schema.sql 原樣擷取最後一次定義：account_bootstrap、_asset_prune）。
//   不改玩家的存檔、資產、帳號；既有帳號的歸因欄位維持 null。可重複執行。
//   patch-opsdata-rollback.sql：改過的函式換回 BASE 的版本、移除新增的函式、資料表與欄位（歸因與登入紀錄一併刪除，見檔頭）。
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
-- 新增：欄位 profiles.ref／utm／ref_at、資料表 seen_day、ops_keys（營運部 API 憑證，只存雜湊；套用時是空的＝沒有人能取數）、函式 ${NEW.join('、')}
-- 修改：${body.join('、')}（登入時寫一列每日登入紀錄；保留期限清理加 seen_day）
-- 不修改玩家的存檔、資產、裝備與帳號；既有帳號的歸因欄位維持 null（不回填）。可重複執行。還原：patch-opsdata-rollback.sql
-- 套用前先跑 supabase/ops-data-audit-readonly.sql 的「套用前」段落。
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
-- 改過的函式換回 ${BASE} 的版本；移除 ops_api、兩個營運函式、account_ref、ops_keys、seen_day 與 profiles 的三個歸因欄位。
-- 注意：會刪除已經記錄的玩家來源與每日登入紀錄（統計資料，不影響存檔與資產），刪除前要經營者確認。
-- 只想停止營運部取數時不要跑這份，改用（可逆）：update public.ops_keys set revoked_at = now() where revoked_at is null;
begin;
${body.map((k) => B.get(k)).join('\n\n')}

${drops.join('\n')}
drop table if exists public.ops_keys;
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
--   【套用前】要改的函式和 ${BASE} 一致、沒有對 PUBLIC 開放而且能直接呼叫的函式、API 角色的逾時設定、資料量（只有數量）
--   【套用後】新函式與資料表的實際權限、函式指紋、憑證清單（不含雜湊）、登入紀錄是否開始累積、快照耗時
--   callable：trigger／event_trigger 函式不能直接呼叫（例如平台的 rls_auto_enable），標成 false；其他一律 true，不排除

-- ═══ 【套用前】1. 要改的既有函式：期望 base（${BASE}）；new 代表已經套過
select v.f, case md5(p.prosrc) when v.b then 'base' when v.n then 'new' else '不一致：停止' end as state
from (values ${body.map((k) => `('${k}', '${md5(body2(B.get(k)))}', '${md5(body2(A.get(k)))}')`).join(', ')}) v(f, b, n)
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
from (values ${[...body, ...NEW].map((k) => fp(k, A.get(k))).join(', ')}) v(f, h)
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
`
fs.writeFileSync(new URL('../supabase/ops-data-audit-readonly.sql', import.meta.url), audit)
