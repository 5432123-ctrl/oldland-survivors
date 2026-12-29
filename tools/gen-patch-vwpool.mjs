// 產生並驗證 supabase/launch/internal/7-vwpool.sql（與復原檔）：node tools/gen-patch-vwpool.mjs [--check]（PGlite，只在記憶體）
//   內測服＋Beta 已套過 5-fix1229（基準 f949d11 的 schema.sql）；這一份只換 P0-11O 的獎池設定與設定檢查函式 _vw_bad，不停機、不動存檔。
//   驗證：基準＋更新檔＝現在的 schema.sql；重複執行、公開測試服、獎池已被改過都會停下來；復原檔回到原本；開放對象不變。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const lf = (s) => s.replace(/\r\n/g, '\n'), P = (f) => new URL('../supabase/' + f, import.meta.url), rd = (f) => lf(fs.readFileSync(P(f), 'utf8')), F = 'launch/internal/7-vwpool.sql', R = 'launch/internal/7-vwpool-rollback.sql'
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 600))) }
const old = lf(execSync('git show f949d11:supabase/schema.sql', { encoding: 'utf8', maxBuffer: 64 << 20 }))
const [A, B] = await Promise.all([boot({ sql: [old, rd('loot.sql')] }), boot({ sql: [rd('schema.sql'), rd('loot.sql')] })])
const look = async (db) => { const q = async (s) => (await db.query(s)).rows; return { fn: Object.fromEntries((await q(`select p.oid::regprocedure::text s, pg_get_functiondef(p.oid) d, md5(p.prosrc) m, p.proacl::text a from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`)).map((r) => [r.s, r])), pool: (await q(`select v -> 'pool' p, md5((v -> 'pool')::text) m, v - 'pool' r from public.game_config where k = 'vwheel'`))[0], cfg: JSON.stringify(await q(`select k, v from public.game_config where k not in ('vwheel', 'spec') order by k`)) } }
const a = await look(A.db), b = await look(B.db), chg = Object.keys(b.fn).filter((k) => !a.fn[k] || a.fn[k].d !== b.fn[k].d || a.fn[k].a !== b.fn[k].a)
ok(chg.join() === '_vw_bad(jsonb)' && Object.keys(a.fn).length === Object.keys(b.fn).length && a.cfg === b.cfg && JSON.stringify(a.pool.r) === JSON.stringify(b.pool.r), '和線上版只差獎池與 _vw_bad 這一個函式', chg)
const make = (x, y, why) => `-- 內測服＋Beta 共用資料庫：${why}。由 tools/gen-patch-vwpool.mjs 產生，不要手改。
-- 不停機、不動玩家存檔、不改開放對象。公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
do $guard$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if (select md5((g.v -> 'pool')::text) from public.game_config g where g.k = 'vwheel' for update) is distinct from '${x.pool.m}' or (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._vw_bad(jsonb)')) is distinct from '${x.fn['_vw_bad(jsonb)'].m}' then raise exception '獎池或檢查函式和預期的版本不同（可能已經套過）：停止，什麼都沒有改'; end if;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '${why}', true);
${y.fn['_vw_bad(jsonb)'].d.trimEnd()};
update public.game_config set v = jsonb_set(v, '{pool}', '${JSON.stringify(y.pool.p)}'::jsonb), updated_at = now() where k = 'vwheel';
commit;
select v -> 'on' as on_, jsonb_array_length(v -> 'pool') as n, public._vw_bad(v) as bad, public._vw_theory(v -> 'pool') as theory from public.game_config where k = 'vwheel';
`
const fwd = make(a, b, '村莊小瑪莉換成 16 種獎項的獎池（P0-11O）'), rev = make(b, a, '村莊小瑪莉復原成 9 種獎項的獎池')
if (process.argv.includes('--check')) ok(rd(F) === fwd && rd(R) === rev, '檔案和產生結果相同'); else { fs.writeFileSync(P(F), fwd); fs.writeFileSync(P(R), rev) }
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return e.message } }
await A.db.query(`update public.game_config set v = v || '{"on":{"prod":"tester","beta":"tester"}}' where k = 'vwheel'`)
ok(await run(fwd) === '', '更新檔套用成功'); let c = await look(A.db); ok(chg.every((k) => c.fn[k].d === b.fn[k].d && c.fn[k].a === b.fn[k].a) && c.pool.m === b.pool.m && c.cfg === a.cfg && c.pool.r.on.prod === 'tester', '基準＋更新檔＝現在的 schema；開放對象不變')
ok(/已經套過/.test(await run(fwd)), '重複執行會停下來');
{ const T = await A.user('vwt@example.com'); await A.rpc(T, 'account_bootstrap', {}, 'prod.381.0'); await A.rpc(T, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {} }, p_rev: 0 }, 'prod.381.0'); await A.db.query(`update public.profiles set name = '測試員', role = 'tester' where id = $1`, [T])
    const all = async () => JSON.stringify((await A.db.query('select user_id, data, rev from public.saves order by 1')).rows) + (await A.db.query('select count(*) from public.vw_ops')).rows[0].count, s0 = await all(), m = await run(rd('launch/internal/8-vwpool-check.sql')); let o = {}; try { o = JSON.parse(m.replace('VWCHECK ', '')) } catch { }
    ok(o.n === 16 && o.bad === null && o.th.dia === 4 && [o.prod.gold, o.prod.dia, o.prod.stone, o.beta.gold, o.beta.dia].every((x) => +x === 0) && o.prod.bound && o.beta.save_same, '線上核對檔：三種資產差額都是 0、Beta 不動存檔', m); ok(await all() === s0, '線上核對之後資料完全回復') }
 ok(await run(rev) === '', '復原檔套用成功'); c = await look(A.db); ok(c.pool.m === a.pool.m && c.fn['_vw_bad(jsonb)'].d === a.fn['_vw_bad(jsonb)'].d, '復原後和原本相同')
await A.db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`); ok(/公開測試服/.test(await run(fwd)), '公開測試服的資料庫會停下來')
let e = ''; try { await B.db.query(`update public.game_config set v = jsonb_set(v, '{pool}', (v -> 'pool') || '[{"k":"gold","n":5,"p":0.0001}]') where k = 'vwheel'`) } catch (x) { e = x.message } ok(/2～16/.test(e), '超過 16 種獎項存不進去（盤面放不下）', e)
console.log(bad ? `失敗 ${bad}` : '全部通過'); process.exit(bad ? 1 : 0)
