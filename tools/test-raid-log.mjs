// 團本結算紀錄與異常標記的自動測試（PGlite，schema.sql）
//   node tools/test-raid-log.mjs
// 驗證：回報統計存進 raid_members.st、舊版用戶端（不帶統計）照常結算、太大／格式不對的統計不存、
//       各種異常標記、標記不影響通關與獎勵、gm_raid_log 只有 GM 能看、更新檔可重複執行、還原檔把 raid_end 還原成套用前的版本。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.227.0' // Beta 的團本最低用戶端版本 raid.cv.beta = 227（v1.18.3 封包簽章；團本 1.20 時是 213）
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const ep = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1
const mk = async (name, role) => {
    const u = await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: typeof ep === 'number' ? ep : 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 })
    await db.query(`update public.saves set data = data || $2::jsonb, rev = rev + 1 where user_id = $1`, [u, JSON.stringify({ name, cls: 'knight' })])
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role || 'tester'])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u]) // v2 入場資格：曾經通關哥布林之夜・地獄
    return u
}
const back = (room, s) => db.query(`update public.raid_rooms set started_at = now() - make_interval(secs => $2) where id = $1`, [room, s])
const fight = async (us, sec = 300) => {
    await db.query(`delete from public.raid_week where true`) // 每場都從 0 次開始算
    let q = await call(us[0], 'raid_create', { p_boss: 'gobking', p_pub: false }); if (!q.room) throw new Error('create ' + JSON.stringify(q)); const id = q.room.id, cd = q.room.code
    for (const u of us.slice(1)) { await call(u, 'raid_join', { p_room: null, p_code: cd }); await call(u, 'raid_set', { p_op: 'ready' }) }
    q = await call(us[0], 'raid_start'); if (!q.ok) throw new Error('start ' + JSON.stringify(q)); await back(id, sec); return id
}
// 用戶端回報的統計：pl＝{ 位置: [傷害, 合作次數, 倒地次數, 走位量] }
const st = (o = {}) => ({ v: 1, me: 0, h: 0, ep: 1, n: 2, ph: 3, hp: 0, mx: 195000, en: 1, why: '', mc: [2, 1, 1], mf: [0, 1, 0], d: 90000, lv: 20, pl: { 0: [100000, 4, 1, 5000], 1: [95000, 3, 0, 4200] }, ...o })
const end = (u, room, res, t, act) => call(u, 'raid_end', { p_room: room, p_res: res, p_t: t, p_act: act, p_rev: 0 })
const flags = async (room) => (await one(`select public._raid_flags($1) f`, [room])).f
const A = await mk('la'), B = await mk('lb'), C = await mk('lc'), GM = await mk('lg', 'gm'), P = await mk('lp', 'player')

// ── 1. 正常場次：統計存下來、沒有異常 ──
let rm = await fight([A, B], 300)
let r = await end(A, rm, 'win', 300, [0, 1, st()]); ok(r.ok && r.wait, '帶統計的回報：照常等隊友', r)
r = await end(B, rm, 'win', 301, [0, 1, st({ me: 1 })]); ok(r.ok && r.win && r.week.fu === 1, '帶統計的回報：照常通關、扣一次免費次數', r)
r = await end(A, rm, 'win', 300, [0, 1, st()]); ok(r.ok && r.win && !r.afk, 'A 拿到自己的結果（有參與）', r)
let m = await one(`select st, act from public.raid_members where room = $1 and user_id = $2`, [rm, A])
ok(m.st && m.st.ct === 300 && m.st.mc[0] === 2 && m.st.pl['1'][0] === 95000 && m.st.pl['0'][2] === 1 && JSON.stringify(m.act) === '[0,1]', 'st 存了戰鬥秒數、機制次數、傷害與倒地次數；act 只留位置', m)
ok(JSON.stringify(await flags(rm)) === '[]', '正常場次沒有異常標記', await flags(rm))

// ── 2. 舊版用戶端（不帶統計）照常結算，標記 nostat ──
rm = await fight([A, B], 300)
await end(A, rm, 'win', 300, [0, 1]); r = await end(B, rm, 'win', 300, [0, 1])
ok(r.ok && r.win && r.week.fu === 1, '舊版用戶端：照常通關', r)
ok((await flags(rm)).includes('nostat'), '舊版用戶端：標記 nostat', await flags(rm))

// ── 3. 太大或格式不對的統計不存，結算不受影響 ──
rm = await fight([A, B], 300)
r = await end(A, rm, 'win', 300, [0, 1, st({ junk: 'x'.repeat(3000) })]); ok(r.ok, '超大的統計：回報照常', r)
r = await end(B, rm, 'win', 300, [0, 1, 'abc', null, [1], 9, -1, 1.7, st({ me: 1, mc: 'x', pl: { 0: ['a'], 1: 5 } })]); ok(r.ok && r.win && !r.afk, '格式亂七八糟的回報：照常通關', r)
m = await one(`select (select st from public.raid_members where room = $1 and user_id = $2) a, (select act from public.raid_members where room = $1 and user_id = $3) b`, [rm, A, B])
ok(m.a && !m.a.pl && m.a.ct === 300 && JSON.stringify(m.b) === '[0,1]', '超大的統計不存（只留秒數）；位置只收 0～7 的數字', m)
r = await flags(rm); ok(Array.isArray(r) && r.includes('nostat') && r.includes('nomech'), '格式不對：算標記時不出錯', r)

// ── 4. 各種異常標記（都不影響通關與獎勵） ──
rm = await fight([A, B], 100)
await end(A, rm, 'win', 100, [0, 1, st({ mc: [1, 0, 1] })]); r = await end(B, rm, 'win', 100, [0, 1, st({ me: 1, mc: [1, 0, 1] })])
ok(r.ok && r.win && r.week.fu === 1, '100 秒通關、第二階段機制 0 次：照常通關與扣次數（不處罰）', r)
r = await flags(rm); ok(r.includes('fast') && r.includes('nomech') && !r.includes('lowdmg'), '標記 fast、nomech', r)
rm = await fight([A, B], 300)
await end(A, rm, 'win', 300, [0, 1, st({ pl: { 0: [30000, 4, 0, 5000], 1: [20000, 3, 0, 4000] } })]); await end(B, rm, 'win', 200, [0, 1, st({ me: 1 })])
r = await flags(rm); ok(r.includes('lowdmg') === false && r.includes('mismatch') && r.includes('timegap'), '兩人回報的傷害差很多 → mismatch；秒數差 100 → timegap', r)
rm = await fight([A, B], 300)
await end(A, rm, 'win', 300, [0, 1, st({ pl: { 0: [30000, 4, 0, 5000], 1: [20000, 3, 0, 4000] } })]); await end(B, rm, 'win', 300, [0, 1, st({ me: 1, pl: { 0: [30000, 4, 0, 5000], 1: [20000, 3, 0, 4000] } })])
r = await flags(rm); ok(r.includes('lowdmg') && !r.includes('mismatch'), '全隊傷害不到王生命的七成 → lowdmg', r)
rm = await fight([A, B, C], 300)
await end(A, rm, 'win', 300, [0, 1, 2, st({ n: 3 })]); await end(B, rm, 'fail', 300, [0, 1, 2, st({ me: 1 })]); await end(C, rm, 'win', 300, [0, 1, 2, st({ me: 2 })])
r = await flags(rm); ok(r.includes('split') && !r.includes('minority'), '有人回報通關、有人回報失敗 → split', r)
rm = await fight([A, B], 300)
await end(A, rm, 'fail', 300, [st({ ph: 2, hp: 50000, why: 'wipe' })]); r = await end(B, rm, 'fail', 300, [st({ me: 1, ph: 2, hp: 50000, why: 'wipe' })])
ok(r.ok && r.win === false && JSON.stringify(await flags(rm)) === '[]', '失敗的場次也存統計，沒有異常標記', await flags(rm))
ok((await one(`select st -> 'ph' p, st ->> 'why' w from public.raid_members where room = $1 and user_id = $2`, [rm, A])).w === 'wipe', '失敗場次的統計：倒在第幾階段、原因')
rm = await fight([A, B], 300); await back(rm, 900); await call(A, 'raid_state')
r = await one(`select result from public.raid_rooms where id = $1`, [rm]); ok(r.result === 'fail' && (await flags(rm)).includes('abandon'), '沒有人回報就逾時 → abandon', await flags(rm))

// ── 5. GM 查詢 ──
r = await call(A, 'gm_raid_log'); ok(r._err, '測試玩家不能看結算紀錄', r)
r = await call(P, 'gm_raid_log'); ok(r._err, '一般玩家不能看結算紀錄', r)
r = await call(GM, 'gm_raid_log', { p_env: 'beta' })
ok(r.rows && r.rows.length === 9 && r.log.fast === 150 && r.rows.every((x) => x.mem.length >= 2 && Array.isArray(x.flags) && x.n >= 2), 'GM：9 場紀錄，含人數、結果、隊員、標記', r.rows && r.rows.map((x) => [x.result, x.sec, x.flags]))
const row = r.rows.find((x) => x.flags.includes('fast'))
ok(row && row.result === 'win' && row.mem[0].st.mc[1] === 0 && row.mem[1].vote === 'win' && row.mem[1].res.win === true && !('data' in row.mem[1].res), 'GM：看得到隊員回報的統計與結算結果（不含存檔內容）', row && row.mem[0])
r = await call(GM, 'gm_raid_log', { p_env: 'all', p_limit: 50, p_offset: 0, p_flag: true }); ok(r.rows.length === 7 && r.rows.every((x) => x.flags.length), 'GM：只看有異常標記的場次', r.rows.map((x) => x.flags))
r = await call(GM, 'gm_raid_log', { p_env: 'prod' }); ok(r.rows.length === 0, 'GM：正式站沒有紀錄')
r = await one(`select has_function_privilege('authenticated', 'public._raid_flags(uuid)', 'execute') a, has_function_privilege('anon', 'public.gm_raid_log(text, integer, integer, boolean)', 'execute') b, has_table_privilege('authenticated', 'public.raid_members', 'select') c`)
ok(!r.a && !r.b && !r.c, '內部函式與資料表不對玩家開放', r)

// ── 5a. fast 標記扣掉安全時間（timegap 仍比對含安全時間的經過秒數）──
{
    let rm = await fight([A, B], 200); await end(A, rm, 'win', 200, [0, 1, st({ pz: 90, ft: 110 })]); await end(B, rm, 'win', 200, [0, 1, st({ me: 1, pz: 90, ft: 110 })])
    r = await flags(rm); ok(r.includes('fast') && !r.includes('timegap'), '開戰 200 秒通關、其中 90 秒是安全時間（實戰 110 秒）→ fast；兩邊秒數一致 → 沒有 timegap', r)
    rm = await fight([A, B], 260); await end(A, rm, 'win', 260, [0, 1, st({ pz: 90, ft: 170 })]); await end(B, rm, 'win', 260, [0, 1, st({ me: 1, pz: 90, ft: 170 })])
    r = await flags(rm); ok(JSON.stringify(r) === '[]', '開戰 260 秒、安全時間 90 秒（實戰 170 秒）→ 沒有標記', r)
    rm = await fight([A, B], 200); await end(A, rm, 'win', 200, [0, 1, st({ pz: 9999 })]); await end(B, rm, 'win', 200, [0, 1, st({ me: 1, pz: 9999 })])
    r = await flags(rm); ok(r.includes('fast'), '回報的安全時間超過結算緩衝時只算到緩衝為止', r)
    rm = await fight([A, B], 600); await end(A, rm, 'win', 600, [0, 1, st({ pz: 95, ft: 505 })]); await end(B, rm, 'win', 600, [0, 1, st({ me: 1, pz: 95, ft: 505 })])
    r = await flags(rm); ok(JSON.stringify(r) === '[]', '用滿時限＋完整安全時間（開戰 600 秒）才通關：照常通關、沒有 fast／timegap', r)
}

// ── 5b. 結算緩衝（安全選卡時間不計入時限）──
{
    const g = (await one(`select v #>> '{boss,gobking,grace}' g from public.game_config where k = 'raid'`)).g; ok(g === '140', '設定：哥布林王的結算緩衝 140 秒', g)
    let rm = await fight([A, B], 600); await end(A, rm, 'win', 600, [0, 1, st({ pz: 77, ft: 470 })]); r = await end(B, rm, 'win', 600, [0, 1, st({ me: 1, pz: 77, ft: 470 })])
    ok(r.ok && r.win && JSON.stringify(await flags(rm)) === '[]', '開戰後 600 秒（含安全時間）回報通關：算通關、沒有異常標記', [r, await flags(rm)])
    rm = await fight([A, B], 630); await end(A, rm, 'win', 630, [0, 1, st()]); r = await end(B, rm, 'win', 630, [0, 1, st({ me: 1 })])
    ok(r.ok && r.win === false, '超過時限＋140 秒才回報的通關不算', r)
    await db.query(`update public.game_config set v = v #- '{boss,gobking,grace}' where k = 'raid'`)
    rm = await fight([A, B], 545); await end(A, rm, 'win', 545, [0, 1, st()]); r = await end(B, rm, 'win', 545, [0, 1, st({ me: 1 })])
    ok(r.ok && r.win === false, '沒有設定緩衝時維持原本的 60 秒（545 秒不算通關）', r)
    rm = await fight([A, B], 530); await end(A, rm, 'win', 530, [0, 1, st()]); r = await end(B, rm, 'win', 530, [0, 1, st({ me: 1 })])
    ok(r.ok && r.win, '沒有設定緩衝時 530 秒仍算通關（和現在一樣）', r)
    const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'), def = async () => (await one(`select pg_get_functiondef('public.raid_end(uuid, text, integer, jsonb, integer)'::regprocedure) d`)).d
    const others = async () => (await one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and p.proname <> 'raid_end'`)).h
    const cfg = async () => (await one(`select md5((v #- '{boss,gobking,grace}')::text) h, v #>> '{boss,gobking,grace}' g from public.game_config where k = 'raid'`))
    const d0 = await def(), o0 = await others(), c0 = await cfg()
    await db.exec(rd('patch-raid-grace.sql')); await db.exec(rd('patch-raid-grace.sql')); await db.exec(rd('patch-raid-v2.sql')); await db.exec(rd('patch-raidnorw.sql')) /* 再疊上無獎勵參與（v3） */ // v2 之後的 schema 才是現行版本：歷史更新檔再疊上 v2
    let c1 = await cfg(); ok((await def()) === d0 && (await others()) === o0 && c1.g === '140' && c1.h === c0.h, '緩衝更新檔：和 schema.sql 一致、可重複執行，只多一個 grace，其他設定與函式不變', c1)
    await db.query(`update public.game_config set v = jsonb_set(v, '{boss,gobking,grace}', '100') where k = 'raid'`); await db.exec(rd('patch-raid-grace.sql'))
    ok((await cfg()).g === '100', '重複執行不會蓋掉已經調過的緩衝')
    await db.exec(rd('patch-raid-grace-rollback.sql')); await db.exec(rd('patch-raid-grace-rollback.sql'))
    const old = execSync('git show 8dc947f:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r\n/g, '\n')
    const i = old.indexOf('create or replace function public.raid_end('), oldFn = old.slice(i, old.indexOf('end $$;', i) + 7)
    const cur = await def(); await db.exec(oldFn); const ref = await def(); c1 = await cfg()
    ok(cur === ref && c1.g === null && c1.h === c0.h && (await others()) === o0, '緩衝還原檔：raid_end 回到套用前、grace 移除，其他不變', c1)
    rm = await fight([A, B], 300); await end(A, rm, 'win', 300, [0, 1, st()]); r = await end(B, rm, 'win', 300, [0, 1, st({ me: 1 })]); ok(r.ok && r.win, '還原後照常結算', r)
    await db.exec(rd('patch-raid-grace.sql')); await db.exec(rd('patch-raid-v2.sql')); await db.exec(rd('patch-raidnorw.sql')) /* 再疊上無獎勵參與（v3） */ // v2 之後的 schema 才是現行版本：歷史更新檔再疊上 v2
}
{
    const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
    const def = async () => (await one(`select pg_get_functiondef('public._raid_flags(uuid)'::regprocedure) d`)).d
    const others = async () => (await one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and p.proname <> '_raid_flags'`)).h
    const d0 = await def(), o0 = await others()
    await db.exec(rd('patch-raid-fast.sql')); await db.exec(rd('patch-raid-fast.sql'))
    ok((await def()) === d0 && (await others()) === o0, 'fast 更新檔：和 schema.sql 一致、可重複執行、只改 _raid_flags')
    await db.exec(rd('patch-raid-fast-rollback.sql'))
    const old = execSync('git show bcf3c53:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r\n/g, '\n')
    const i = old.indexOf('create or replace function public._raid_flags('), oldFn = old.slice(i, old.indexOf('end $$;', i) + 7)
    const cur = await def(); await db.exec(oldFn); ok(cur === (await def()) && (await others()) === o0, 'fast 還原檔：_raid_flags 回到套用前，其他不變')
    r = await one(`select has_function_privilege('authenticated', 'public._raid_flags(uuid)', 'execute') a`); ok(!r.a, '還原後 _raid_flags 仍不對玩家開放')
    await db.exec(rd('patch-raid-fast.sql'))
}

// ── 6. 更新檔與還原檔 ──
{
    const fdef = () => one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h, count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`)
    const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
    const patch = rd('patch-raid-log.sql'), rb = rd('patch-raid-log-rollback.sql')
    const others = () => one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and p.proname not in ('raid_end', '_raid_st', '_raid_flags', 'gm_raid_log')`)
    const f0 = await fdef(), o0 = await others(), wk = (await one(`select md5(string_agg(t::text, '' order by t::text)) h from public.raid_week t`)).h
    await db.exec(patch); await db.exec(patch); await db.exec(rd('patch-raid-v2.sql')); await db.exec(rd('patch-raidnorw.sql')) /* 再疊上無獎勵參與（v3） */ // v2 之後的 schema 才是現行版本：歷史更新檔再疊上 v2
    const f1 = await fdef()
    ok(f0.h === f1.h && f0.c === f1.c, '更新檔和 schema.sql 一致、可重複執行', [f0, f1])
    await db.query(`update public.game_config set v = jsonb_set(v, '{log,fast}', '99') where k = 'raid'`); await db.exec(patch)
    ok((await one(`select v -> 'log' ->> 'fast' f from public.game_config where k = 'raid'`)).f === '99', '重複執行不會蓋掉已經調過的門檻')
    await db.exec(rb); await db.exec(rb)
    const old = execSync('git show b5cda73:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r\n/g, '\n')
    const i = old.indexOf('create or replace function public.raid_end('), oldFn = old.slice(i, old.indexOf('end $$;', i) + 7)
    const cur = (await one(`select pg_get_functiondef('public.raid_end(uuid, text, integer, jsonb, integer)'::regprocedure) d`)).d
    await db.exec(oldFn); const ref = (await one(`select pg_get_functiondef('public.raid_end(uuid, text, integer, jsonb, integer)'::regprocedure) d`)).d
    const col = (await one(`select count(*)::int c from information_schema.columns where table_schema = 'public' and table_name = 'raid_members' and column_name = 'st'`)).c
    ok(cur === ref && col === 0 && !(await one(`select v ? 'log' l from public.game_config where k = 'raid'`)).l && (await one(`select count(*)::int c from pg_proc where proname in ('_raid_st', '_raid_flags', 'gm_raid_log')`)).c === 0, '還原：raid_end 回到套用前的版本，欄位、函式、設定都移除')
    ok((await others()).h === o0.h && (await one(`select md5(string_agg(t::text, '' order by t::text)) h from public.raid_week t`)).h === wk, '更新與還原都不動其他函式與每週次數')
    const rm2 = await fight([A, B], 300); await end(A, rm2, 'win', 300, [0, 1]); r = await end(B, rm2, 'win', 300, [0, 1]); ok(r.ok && r.win, '還原後團本照常結算', r)
    const rm3 = await fight([A, B], 300); await end(A, rm3, 'win', 300, [0, 1, st()]); r = await end(B, rm3, 'win', 300, [0, 1, st({ me: 1 })]); ok(r.ok && r.win && !r.afk, '套用前的 raid_end 遇到新版用戶端（回報裡多帶統計）也照常結算', r)
}
// ── 7. v2 更新檔（入場資格＋通關道具）與還原檔 ──
{
    const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
    const fdef = () => one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h, count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`)
    const gk = async () => (await one(`select v -> 'boss' -> 'gobking' g from public.game_config where k = 'raid'`)).g
    await db.exec(rd('patch-raid-log.sql')); await db.exec(rd('patch-raid-grace.sql')); await db.exec(rd('patch-raid-v2.sql')); await db.exec(rd('patch-raidnorw.sql')) /* 再疊上無獎勵參與（v3） */ // 上一段還原過結算紀錄：依上線順序疊回現行版本
    const f0 = await fdef(), g0 = await gk()
    await db.exec(rd('patch-raid-v2-rollback.sql')); await db.exec(rd('patch-raid-v2-rollback.sql'))
    const g1 = await gk(), f1 = await fdef()
    ok(!('need' in g1) && !('bag' in g1) && g1.grace === 140 && f1.c === f0.c - 2 && !(await one(`select to_regprocedure('public._raid_need(uuid, text)') x`)).x, 'v2 還原檔：need／bag 移除、兩個新函式移除、其他設定保留（可重複執行）', g1)
    const rm4 = await fight([A, B], 300); await end(A, rm4, 'win', 300, [0, 1, st()]); r = await end(B, rm4, 'win', 300, [0, 1, st({ me: 1 })]); ok(r.ok && r.win && !('bag' in r), '還原後照舊結算（只有裝備）', r)
    await db.exec(rd('patch-raid-v2.sql')); await db.exec(rd('patch-raid-v2.sql')); await db.exec(rd('patch-raidnorw.sql'))
    const f2 = await fdef(), g2 = await gk()
    ok(f2.h === f0.h && JSON.stringify(g2) === JSON.stringify(g0) && g2.need.df === 2 && g2.bag[0][0] === 100, 'v2 更新檔重新套用（兩次）：和 schema.sql 一致', g2)
    const rm5 = await fight([A, B], 300); await end(A, rm5, 'win', 300, [0, 1, st()]); r = await end(B, rm5, 'win', 300, [0, 1, st({ me: 1 })]); ok(r.ok && r.win && r.bag.length >= 1, '套用後通關有道具', r.bag)
}
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
