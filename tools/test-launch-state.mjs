// 正式開服的設定組合（公開測試服、一般玩家與訪客）：node tools/test-launch-state.mjs
//   各功能自己的測試都是單獨開自己的開關；這支把「開服要用的全部打開＋cfg-a／b／d／e／g 都套過」放在一起，確認該開的真的能用、該關的真的關、彼此不擋
//   公開測試服初始化 → 線上已經開放的功能（各次上線檔開的）→ 開服才開的新功能 → 開服設定檔。沒有連任何線上資料庫；線上實際的開關狀態由 cfg-g-check.sql 在開服當天列出
import fs from 'node:fs'
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot(), C = globalThis.OL_LOOT.CFG, CL = 'prod.400.9'
let n = 0, fail = 0
const ok = (c, m, x) => { n++; if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const one = async (q, a) => (await db.query(q, a)).rows[0], sql = (f) => db.exec(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const call = async (u, f, a = {}) => { const r = await rpc(u, f, a, CL); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const LIVE = ['dye', 'revive', 'gearlock', 'nbpack', 'titles'], NEW = ['act', 'vwheel', 'trade'] // LIVE：公開測試服已經開放、但全新安裝預設關閉的；NEW：正式開服才開
await sql('env-public-init.sql')
for (const k of [...LIVE, ...NEW]) { const r = await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = $1 returning k`, [k]); if (r.rows.length !== 1) throw new Error('沒有這個設定 ' + k) }
for (const x of ['a', 'b', 'd', 'e', 'g']) await sql(`launch/cfg-${x}.sql`)
{ const g = await user('gm@x'); await call(g, 'account_bootstrap'); await db.query(`update public.profiles set role = 'gm' where id = $1`, [g]) // 初始化後是停機維護：照開服流程由 GM 結束維護
  const r = await call(g, 'gm_maint_end', { p_id: (await one('select id from public.restarts order by id desc limit 1')).id, p_reason: '正式開服' }); ok(r.ok === true, 'GM 結束停機維護（開服）', r) }

const mk = async (u, name) => {
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, job: {} }, p_rev: 0 })
    const bag = Array(C.bag).fill(null); bag[0] = { u: 11, k: 'g_sword1' }
    await db.query(`update public.saves set data = data || $2::jsonb, rev = rev + 1 where user_id = $1`, [u, JSON.stringify({ gold: 100000, dia: 1000, bag, job: { knight: { lv: 50, xp: 0 } } })])
    await db.query('update public.profiles set name = $2 where id = $1', [u, name]); await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 2)`, [u]); return u
}
const clock = (t) => db.exec(`create or replace function public._act_now() returns timestamptz language sql stable set search_path = '' as $$ select ${t ? `timestamptz '${t}'` : 'now()'} $$;`) // 測試用時鐘
const rev = async (u) => (await one('select rev from public.saves where user_id = $1', [u])).rev
for (const [who, u] of [['一般帳號', await mk(await user('open1@x'), '開服甲')], ['訪客', await mk(await anon(), '開服乙')]]) {
    let r = await call(u, 'run_start', { p_dungeon: 'crypt', p_diff: 0, p_cls: 'paladin' }); ok(r.ok, `${who}：滿級騎士用聖騎士進副本`, r)
    await db.query(`update public.runs set started_at = now() - interval '200 seconds' where id = $1`, [r.run])
    r = await call(u, 'run_revive', { p_run: r.run, p_n: 1, p_rev: await rev(u) }); ok(r.ok && r.cost === 20 && r.cur !== 'tdia', `${who}：死亡復活扣 20 鑽石`, r)
    r = await call(u, 'gear_lock', { p_uid: 11, p_on: true, p_rev: await rev(u) }); ok(r.ok, `${who}：裝備上鎖`, r)
    r = await call(u, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: await rev(u), p_key: 'launch-state-01' }); ok(r.ok && r.res.length === 1, `${who}：普通招魂`, r)
    for (const [f, a, t, m] of [['dye_state', {}, (x) => x.on === true, '染色'], ['title_list', {}, (x) => x.on === true, '稱號'], ['friend_list', {}, (x) => x.on !== false && x.ok !== false, '戰友'], ['nbpack_state', {}, (x) => x.on !== false && x.ok !== false, '新手禮包'],
        ['hunt_state', {}, (x) => x.on !== false && x.ok !== false, '自動狩獵']]) {
        r = await call(u, f, a); ok(!r._err && t(r), `${who}：${m}開放`, r) }
    // 活躍度：開關打開後，從設定的第一個星期一（from）才開始；村莊小瑪莉：獎池還沒填就算打開開關也不會開（填好以後這裡自動改驗「有開」）
    const af = (await one(`select v -> 'from' f from public.game_config where k = 'act'`)).f, from = af.prod || af, pool = (await one(`select jsonb_typeof(v -> 'pool') = 'array' p from public.game_config where k = 'vwheel'`)).p
    for (const [t, want] of [[from + ' 00:00+08', true], [`${from} 00:00+08'::timestamptz - interval '1 second`, false]]) { await clock(t); r = await call(u, 'act_sync'); ok(r.ok && r.on === want, `${who}：活躍度${want ? `從 ${from} 開始` : '在那之前不開'}`, r) } await clock()
    r = await call(u, 'vw_state'); ok(r.ok && r.on === !!pool, `${who}：村莊小瑪莉${pool ? '開放' : '還沒有獎池設定，保持關閉'}`, r)
    r = await call(u, 'raid_create', { p_boss: 'gobking', p_pub: false }); ok(r.ok && r.room, `${who}：開團本隊伍`, r); await call(u, 'raid_set', { p_op: 'leave' })
    r = await call(u, 'hunt_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok, `${who}：開始自動狩獵`, r)
    for (const [f, a, m] of [['pvp_state', {}, '競技場'], ['wb_info', {}, '世界 BOSS'], ['xmas_info', {}, '聖誕活動']]) { r = await call(u, f, a); ok(!r._err && (r.on === false || r.ok === false), `${who}：${m}關閉`, r) }
    r = await call(u, 'stall_open', { p_name: '小攤', p_x: 1104, p_y: 872, p_tint: 0, p_items: [{ u: 11, price: 500 }], p_rev: await rev(u), p_cur: 'dia' }); ok(!r.ok, `${who}：擺攤關閉`, r)
}
console.log(`\n${n - fail}/${n} 通過`); process.exit(fail ? 1 : 0)
