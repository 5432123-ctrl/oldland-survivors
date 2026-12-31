// patch-goldcap.sql／rollback：node tools/test-patch-goldcap.mjs（產生 SQL：加 --gen）
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const lf = (s) => s.replace(/\r/g, ''), rd = (f) => lf(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const fn = (s) => { const i = s.indexOf('create or replace function public._gold_cap('); return s.slice(i, s.indexOf('end $$;', i) + 7) }
const OLD = fn(lf(execSync('git show 3412d54:supabase/schema.sql', { maxBuffer: 1 << 28, cwd: new URL('..', import.meta.url) }).toString())), NEW = fn(rd('schema.sql'))
const S = await boot(), db = S.db, one = async (q, a) => (await db.query(q, a)).rows[0]
const MD = `md5(replace(p.prosrc, chr(13), ''))`, src = async () => (await one(`select ${MD} m from pg_proc p where p.oid = 'public._gold_cap(jsonb,integer,numeric,numeric,integer,numeric,jsonb)'::regprocedure`)).m
await db.exec(NEW); const mNew = await src(); await db.exec(OLD); const mOld = await src()
const make = (from, to, body, cfg, chk) => `begin;
set local lock_timeout = '3s';
do $chk$ begin
    if (select ${MD} from pg_proc p where p.oid = 'public._gold_cap(jsonb,integer,numeric,numeric,integer,numeric,jsonb)'::regprocedure) not in ('${from}', '${to}') then raise exception '線上的 _gold_cap 和預期不同，停止'; end if;
    if (select v #>> '{dg,goblin,pre}' from public.game_config where k = 'loot') is distinct from 'g_' then raise exception '掉落設定和預期不同，停止'; end if;
end $chk$;
${body}
${cfg}
do $chk$ begin
    if ${chk} then raise exception '套用後核對失敗，全部還原'; end if;
end $chk$;
commit;
select ${MD} as fn, (select v #> '{dg,goblin,lc}' from public.game_config where k = 'loot') as lc from pg_proc p where p.oid = 'public._gold_cap(jsonb,integer,numeric,numeric,integer,numeric,jsonb)'::regprocedure;
`
const LC = `(select v #>> '{dg,goblin,lc}' from public.game_config where k = 'loot')`
const patch = '-- 哥布林之夜的單場金幣上限：終局王登場後怪潮照常全速，上限原本當成四成（創辦人 2026-12-31 同意修正）。可重複執行。\n' + make(mOld, mNew, NEW, `update public.game_config set v = jsonb_set(v, '{dg,goblin,lc}', '1'::jsonb) where k in ('loot', 'loot_beta') and v #> '{dg,goblin}' is not null;`, `${LC} is distinct from '1'`)
const back = '-- 還原 patch-goldcap.sql\n' + make(mNew, mOld, OLD, `update public.game_config set v = v #- '{dg,goblin,lc}' where k in ('loot', 'loot_beta');`, `${LC} is not null`)
if (process.argv.includes('--gen')) { fs.writeFileSync(new URL('../supabase/patch-goldcap.sql', import.meta.url), patch); fs.writeFileSync(new URL('../supabase/patch-goldcap-rollback.sql', import.meta.url), back) }
let fail = 0; const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x))) }
ok(rd('patch-goldcap.sql') === patch && rd('patch-goldcap-rollback.sql') === back, 'SQL 檔和產生結果相同')
await db.query(`update public.game_config set v = v #- '{dg,goblin,lc}' where k = 'loot'`)
const cfg0 = JSON.stringify((await one(`select v from public.game_config where k='loot'`)).v), acl = async () => JSON.stringify(await one(`select proacl::text a, prosecdef d, provolatile v from pg_proc where proname='_gold_cap'`))
const acl0 = await acl(), grid = async () => (await db.query(`with c as (select v c from public.game_config where k='loot') select d.dg, f df, t, g, public._gold_cap((c->'dg'->d.dg)||coalesce(c->'dg'->d.dg->'p2','{}'), f, t, t, 8, g, c) n from c, (values ('goblin'),('crypt'),('castle'),('forge')) d(dg), generate_series(0,2) f, (values (2::numeric),(60),(300),(301),(450),(702),(1200)) t(t), (values (1::numeric),(1.62)) g(g) order by 1,2,3,4`)).rows
const a = await grid(); await db.exec(rd('patch-goldcap.sql')); const b = await grid()
ok(a.every((x, i) => x.dg === 'goblin' && +x.t > 300 ? +b[i].n > +x.n : +b[i].n === +x.n), '只有哥布林之夜終局王登場後的上限變高，其他副本與時間完全不變')
console.log(b.filter((x) => x.dg === 'goblin' && +x.g === 1 && +x.t >= 450).map((x) => `  難度${x.df} ${+x.t} 秒：${a[b.indexOf(x)].n} → ${x.n}`).join('\n'))
await db.exec(rd('patch-goldcap.sql')); ok(JSON.stringify(await grid()) === JSON.stringify(b), '重複執行結果相同'); ok(await acl() === acl0, '權限與函式屬性不變', [acl0, await acl()])
await db.exec(rd('patch-goldcap-rollback.sql')); ok(JSON.stringify(await grid()) === JSON.stringify(a) && await src() === mOld && JSON.stringify((await one(`select v from public.game_config where k='loot'`)).v) === cfg0, '還原後和原本完全相同')
await db.exec(OLD.replace('return ceil(s', 'return 1 + ceil(s')); let stop = ''; try { await db.exec(rd('patch-goldcap.sql')) } catch (e) { stop = e.message; await db.exec('rollback') } ok(/預期不同/.test(stop), '線上函式不同時會停止', stop)
console.log('舊', mOld, '新', mNew); process.exit(fail ? 1 : 0)
