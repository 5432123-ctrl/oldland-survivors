// 正式開服的升級預演：封測版（ce12274，線上 v1.25.13）的資料庫＋玩家資料 → 新版 schema.sql（套兩次）→ loot.sql → 各線 cfg → 和全新安裝逐項比對；
//   再接著跑重置與 cfg-g.sql，看完整的開服順序走不走得完。PGlite，只在記憶體，不連任何線上服務。
//   node tools/test-p0-upgrade.mjs [--base ce12274]
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url), argv = process.argv.slice(2), BASE = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : 'ce12274'
const lf = (s) => s.replace(/\r\n/g, '\n'), rd = (f) => lf(fs.readFileSync(new URL(f, root), 'utf8')), was = (f) => lf(execSync(`git show ${BASE}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }))
let fails = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) fails++; console.log(`${c ? '✓' : '✗'} ${m}`, c || x === undefined ? '' : JSON.stringify(x).slice(0, 1500)) }
const SQL = { // 比對的項目
    '函式（內容與權限）': `select p.oid::regprocedure::text n, md5(pg_get_functiondef(p.oid)) || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') v from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prokind = 'f'`,
    '欄位': `select table_name || '.' || column_name n, data_type || is_nullable || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public'`,
    '索引': `select indexname n, indexdef v from pg_indexes where schemaname = 'public'`,
    '限制條件': `select conrelid::regclass || '.' || conname n, pg_get_constraintdef(oid) v from pg_constraint where connamespace = 'public'::regnamespace`,
    '觸發器': `select tgrelid::regclass || '.' || tgname n, pg_get_triggerdef(oid) v from pg_trigger where not tgisinternal`,
    'RLS 與表權限': `select relname n, relrowsecurity || coalesce(relacl::text, '') v from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    'RLS 規則': `select tablename || '.' || policyname n, coalesce(qual, '') || coalesce(with_check, '') || cmd || roles::text v from pg_policies where schemaname = 'public'`
}
const snap = async (db, q) => Object.fromEntries((await db.query(q)).rows.map((r) => [r.n, r.v])), CL = 'prod.378.1'
const A = await boot(), B = await boot({ sql: [was('supabase/schema.sql'), was('supabase/loot.sql')] }), db = B.db
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], cfg = (k, o) => db.query(`insert into public.game_config (k, v) values ($1, $2::jsonb) on conflict (k) do update set v = game_config.v || excluded.v`, [k, JSON.stringify(o)])
const call = async (u, fn, a = {}, cl = CL) => { const r = await B.rpc(u, fn, a, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
// ── 封測當時的樣子
await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"'), ('site', '"single"') on conflict (k) do update set v = excluded.v`)
for (const k of ['stall', 'xmas', 'wb', 'pvp', 'fin']) await cfg(k, { on: { prod: 'all', beta: 'tester' } })
await cfg('seat', { on: { prod: 'off', beta: 'off' } }); await db.query(`update public.game_config set v = '"all"' where k in ('loot_strict', 'keep')`)
const mk = async (i) => { const u = await B.user(`u${i}@example.test`); await call(u, 'account_bootstrap', {}, 'prod.377.1'); const c = await call(u, 'claim_name', { p_name: '勇者預演' + '甲乙丙丁'[i] }, 'prod.377.1'); if (!c.ok) throw new Error(JSON.stringify(c)); return u }
const U = [await mk(0), await mk(1)]
const bag = Array(48).fill(null); bag[0] = { k: 'g_sword2', u: 1, e: 7 }; bag[1] = { k: 'g_ring1', u: 2 }; bag[2] = { k: 'stone', n: 40, u: 3 }; bag[3] = { k: 'purse', n: 2, u: 4 }
for (const u of U) { const r = await call(u, 'save_put', { p_data: { ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 }, 'prod.377.1'); if (!r.ok) throw new Error(JSON.stringify(r))
    await db.query(`update public.saves set data = data || $2::jsonb where user_id = $1`, [u, JSON.stringify({ gold: 54321, dia: 777, bag, uid: 4, eq: { head: { k: 'g_head1', u: 5, e: 3 } }, wh: [{ k: 'g_body2k', u: 6 }], job: { knight: { lv: 20, xp: 5, xv: 2 } } })]); await db.query(`update public.saves set data = data || '{"uid":6}' where user_id = $1`, [u]) }
await db.query(`insert into public.mails (user_id, to_name, sender, title, body, items) values ($1, 'x', 'x', '未領信', '', '[{"k":"dia","n":50}]')`, [U[0]])
const open = await call(U[0], 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.377.1'); ok(open.ok, '封測版：開一場還沒結算的副本', open)
const keep = async () => JSON.stringify([(await db.query(`select user_id, data, rev from public.saves order by 1`)).rows, (await db.query(`select user_id, items, claimed_at from public.mails order by id`)).rows, (await db.query(`select id, name, banned, role from public.profiles order by 1`)).rows, (await db.query(`select id, user_id, dungeon, diff, loot, settled_at from public.runs order by id`)).rows])
const k0 = await keep()
// ── 升級
const run = async (f) => { try { await db.exec(rd(f)); return '' } catch (e) { try { await db.exec('rollback') } catch (_) { } return String(e.message) } }
{ // 第一次照 SQL Editor 的做法：切成幾段、一段一段執行（tools/split-sql.mjs）
    const t = rd('supabase/schema.sql'), P = split(t); ok(P.length > 1 && P[0][0] === 0 && P.at(-1)[1] === t.length && P.every((x, i) => !i || x[0] === P[i - 1][1]), `schema.sql 切成 ${P.length} 段，接起來＝整份`)
    for (const [i, [x, y]] of P.entries()) { let e = ''; try { await db.exec(t.slice(x, y)) } catch (z) { e = String(z.message) } ok(!e, `套用 schema.sql 第 ${i + 1} 段`, e) }
}
for (const f of ['supabase/schema.sql', 'supabase/loot.sql']) { const e = await run(f); ok(!e, '套用 ' + f, e) }
await B.refresh?.()
ok(await keep() === k0, '升級不動玩家的存檔、信件、角色與未結算的場次')
for (const x of ['a', 'b', 'c', 'd', 'e', 'n']) for (let i = 0; i < 2; i++) { const e = await run(`supabase/launch/cfg-${x}.sql`); ok(!e, `套用 cfg-${x}.sql（第 ${i + 1} 次）`, e) }
ok(await keep() === k0, '各線設定不動玩家資料')
for (const [m, q] of Object.entries(SQL)) { const a = await snap(A.db, q), b = await snap(db, q); const d = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]); ok(!d.length, `升級後和全新安裝相同：${m}（${Object.keys(a).length}）`, d.map((k) => [k, a[k] === undefined ? '只有升級的有' : b[k] === undefined ? '升級的沒有' : '不同', String(a[k]).slice(0, 80), String(b[k]).slice(0, 80)])) }
{ // 設定：逐鍵列出和全新安裝不同的欄位，給人核對
    const g = async (d) => Object.fromEntries((await d.query(`select k, v from public.game_config`)).rows.map((r) => [r.k, r.v])), a = await g(A.db), b = await g(db), out = []
    const walk = (p, x, y) => { if (JSON.stringify(x) === JSON.stringify(y)) return; if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x)) for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(p + '.' + k, x[k], y[k]); else out.push([p, JSON.stringify(x)?.slice(0, 60), JSON.stringify(y)?.slice(0, 60)]) }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(k, a[k], b[k])
    console.log('設定差異（全新安裝 → 升級後）：'); for (const o of out) console.log('   ' + o.join('  |  '))
    ok(['loot', 'enh'].every((k) => !out.some((o) => o[0].split('.')[0] === k)), '掉落與強化設定和全新安裝相同')
}
// ── 升級後老玩家繼續玩
const s = await q1(`select rev from public.saves where user_id = $1`, [U[1]]), sv = (await q1(`select data from public.saves where user_id = $1`, [U[1]])).data
let r = await call(U[1], 'save_put', { p_data: { ...sv, gold: 999999, bag: sv.bag.map((x, i) => (i === 2 ? null : x)) }, p_rev: s.rev })
const af = (await q1(`select data from public.saves where user_id = $1`, [U[1]])).data; ok(r.ok && +af.gold === 54321 && af.bag.some((x) => x && x.k === 'stone' && x.n === 40), '升級後：亂改金幣、弄丟強化石的存檔會改回雲端的', [r, af.gold])
// ── 重置 → 開服設定
await cfg('titles', { on: { prod: 'all', beta: 'tester' } })
const reset = async () => { try { return (await db.query(`select public._season_reset('RESET EPOCH 1') r`)).rows[0].r } catch (e) { return { _err: String(e.message) } } }
await db.query(`insert into public.pets (user_id, env, k) values ($1, 'prod', 'cat')`, [U[0]]); await db.query(`insert into public.seen_day (user_id, day, env) select $1, d, 'prod' from generate_series(date '2026-12-18', date '2026-12-27', '1 day') d on conflict do nothing`, [U[0]])
{ const e = await run('supabase/launch/cfg-z-open.sql'); ok(/還沒有重置/.test(e), '總開關 cfg-z-open：還沒重置就執行會停下來', e) }
{ const early = await reset(); ok(/還沒凍結/.test(early._err || ''), '名單沒凍結就重置：伺服器擋下', early) }
let fz = ''; try { fz = (await db.query(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT') r`)).rows[0].r } catch (x) { fz = String(x.message) } ok(fz.rows >= 1, '重置前：封測名單凍結', fz)
{ let z; for (let i = 0; i < 9 && !(z && z.done); i++) z = (await db.query(`select public._cbt_rec_freeze('FREEZE RECORD', 'prod') r`)).rows[0].r; ok(z.done && z.total >= 1, '重置前：封測紀錄凍結', z) }
{ const z = await reset(); ok(!z._err && (await q1(`select count(*)::int c from public.saves`)).c === 0 && (await q1(`select count(*)::int c from public.profiles`)).c === 2, '重置：存檔清空、帳號保留', z) }
let e = await run('supabase/launch/cfg-g.sql'); ok(!e, '套用 cfg-g.sql', e)
for (const x of ['a', 'b', 'd', 'e', 'n']) { const e2 = await run(`supabase/launch/cfg-${x}.sql`); ok(!e2, `重置後再套 cfg-${x}.sql`, e2) }
{ const z = await call(U[0], 'cbt_record', {}); ok(z.ok && z.final === true && z.rec, '重置後：玩家仍讀得到自己凍結的封測紀錄（冒險紀念碑）', z) }
const ck = (await db.exec(rd('supabase/launch/cfg-g-check.sql'))).find((x) => x.rows && x.rows.length && 'item' in x.rows[0]).rows
ok(ck.every((x) => x.ok !== false), 'cfg-g-check 全部通過', ck.filter((x) => x.ok === false)); for (const x of ck.filter((x) => x.ok == null)) console.log('   ' + x.item + '：' + x.now)
// ── 開服總開關（cfg-z）：其他功能先設成線上目前的狀態（都已開放），再打開這次的新功能，最後整份核對
for (const k of ['awk', 'bless', 'dye', 'friend', 'gearlock', 'nbpack', 'quest', 'raid', 'revive', 'seat', 'tf', 'titles', 'voice']) await db.query(`update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}') || '{"prod":"all"}') where k = $1`, [k])
await db.query(`update public.game_config set v = jsonb_set(v, '{boss,lichlord,on}', '{"prod":"all","beta":"tester"}') where k = 'raid'`)
e = await run('supabase/launch/cfg-c.sql'); ok(!e, '重置後再套 cfg-c.sql', e)
for (let i = 0; i < 2; i++) { e = await run('supabase/launch/cfg-t.sql'); ok(!e, `套用 cfg-t.sql（第 ${i + 1} 次）`, e) }
for (let i = 0; i < 2; i++) { e = await run('supabase/launch/cfg-z-open.sql'); ok(!e, `套用 cfg-z-open.sql（第 ${i + 1} 次）`, e) }
const zc = async () => (await db.exec(rd('supabase/launch/cfg-z-check.sql'))).find((x) => x.rows && x.rows.length && 'item' in x.rows[0]).rows
{ const bad = (await zc()).filter((x) => x.ok !== true).map((x) => Number(x.n)).sort(); ok(JSON.stringify(bad) === '[41,42]', 'cfg-z-check：只剩團本伺服器還沒打開', bad) }
{ const z = rd('supabase/launch/cfg-z-raid.sql'), go = async (t) => { try { await db.exec(t); return '' } catch (x) { try { await db.exec('rollback') } catch (_) { } return String(x.message) } }, z9 = z.replace('integer := 0;', 'integer := 999;')
    e = await go(z); ok(/先把 rv/.test(e), 'cfg-z-raid：沒填版本就停下來', e); e = await go(z9); ok(/沒有在線上/.test(e), 'cfg-z-raid：團本服務不在線上就停下來', e)
    await db.query(`insert into public.raid_keys (label, env, hash, last_at) values ('test', 'prod', sha256('test'::bytea), now())`); e = await go(z9); ok(!e, 'cfg-z-raid：服務在線上、填了版本就打開', e) }
{ const bad = (await zc()).filter((x) => x.ok !== true); ok(!bad.length, 'cfg-z-check 全部通過', bad) }
// 已裁定的數值（cfg-z-numbers.sql，唯讀）：全部相符；改壞任何一項、或整個設定不見，都要抓得到
const zn = async () => (await db.exec(rd('supabase/launch/cfg-z-numbers.sql'))).find((x) => x.rows && x.rows.length && 'item' in x.rows[0]).rows
{ const r = await zn(), bad = r.filter((x) => x.ok !== true); ok(r.length > 28 && !bad.length, `cfg-z-numbers：${r.length} 項已裁定數值全部相符`, bad) }
for (const [t, k, sql, n] of [['地獄金幣倍率', 'loot', `jsonb_set(v, '{dg,forge,gr}', '[1,1,0.75]')`, 14], ['強化費用', 'enh', `jsonb_set(v, '{g,14}', '10000')`, 1], ['小瑪莉紅裝機率', 'vwheel', `jsonb_set(jsonb_set(v, '{pool,5,p}', '0.0002'), '{pool,15,p}', '0.3793')`, 51], ['活躍任務門檻', 'act', `jsonb_set(v, '{gate}', 'false')`, 44], ['設定整個不見', 'clear_min', null, 99]]) {
    await db.exec('begin'); await db.query(sql ? `update public.game_config set v = ${sql} where k = '${k}'` : `delete from public.game_config where k = '${k}'`)
    const r = (await db.exec(rd('supabase/launch/cfg-z-numbers.sql').replace(/^begin transaction read only;|^commit;/gm, ''))).find((x) => x.rows && x.rows.length && 'item' in x.rows[0]).rows; await db.exec('rollback')
    ok(r.some((x) => Number(x.n) === n && x.ok === false), `cfg-z-numbers 抓得到：${t}`, r.filter((x) => x.ok !== true))
}
console.log(`${n - fails}／${n} 通過`); process.exit(fails ? 1 : 0)
