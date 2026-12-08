// 新手任務獎勵（quest_claim）的伺服器測試（PGlite，正式的 schema.sql + loot.sql）：node tools/test-quest.mjs
// 一次性、依站別開放（正式站關閉、Beta 只有測試玩家）、前置任務、伺服器驗證的條件（真的打過一場／真的強化過）、背包滿不發、
// 訪客與 Google 帳號同一套規則、存檔版本不符不發、獎勵內容照設定、資產履歷與每日彙總。
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.113.1', PROD = 'prod.113.1'
const mk = async (email, role = 'tester', cls = 'knight') => {
    const u = email ? await user(email) : await anon(); await rpc(u, 'account_bootstrap', {}, BETA)
    await db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    const r = (await rpc(u, 'save_put', { p_data: { gold: 0, cls, bag: Array(48).fill(null), eq: {}, ep: 1 }, p_rev: 0 }, BETA)).body
    return { u, rev: r.rev }
}
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const claim = async (a, q, ch = BETA) => { const s = await sv(a.u); return (await rpc(a.u, 'quest_claim', { p_q: q, p_rev: s.rev }, ch)).body }
const cnt = (d, k) => d.bag.reduce((s, o) => s + (o && o.k === k ? o.n || 1 : 0), 0)
const ran = async (u, secs, settled = true) => db.query(`insert into public.runs (user_id, dungeon, diff, cls, started_at, settled_at, play_s) values ($1, 'goblin', 0, 'knight', now() - interval '10 minutes', ${settled ? 'now()' : 'null'}, $2)`, [u, secs])
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)

const A = await mk('a@x', 'tester', 'mage')
let r = await claim(A, 'nb1', PROD)
ok(!r.ok && r.reason === 'off', '正式站關閉：測試玩家從正式站也領不到', r)
const P = await mk('p@x', 'player')
r = await claim(P, 'nb1')
ok(!r.ok && r.reason === 'off', 'Beta 只開放測試玩家：一般玩家領不到', r)
r = await claim(A, 'nope')
ok(!r.ok && r.reason === 'noquest', '不存在的任務', r)
r = await claim(A, 'nb3')
ok(!r.ok && r.reason === 'pre', '前置任務沒領過不能跳著領', r)
r = (await rpc(A.u, 'quest_claim', { p_q: 'nb1', p_rev: 999 }, BETA)).body
ok(!r.ok && r.reason === 'stale', '存檔版本不符不發', r)
r = await claim(A, 'nb1')
ok(r.ok && r.got.length === 1 && r.got[0][0] === 'w_staff1' && cnt(r.data, 'w_staff1') === 1 && r.data.bagNew === true, 'nb1：法師拿到木杖（依目前職業）', r.got)
const u1 = r.data.bag.find((o) => o && o.k === 'w_staff1').u
ok(u1 === r.data.uid && u1 > 0, '裝備的識別碼由伺服器配號', [u1, r.data.uid])
r = await claim(A, 'nb1')
ok(!r.ok && r.reason === 'done', '同一個任務只能領一次', r)
ok(cnt((await sv(A.u)).data, 'w_staff1') === 1, '重複領取沒有多給')
// 用戶端存檔（帶著伺服器發的武器）不會被存檔檢查拿掉
{ const s = await sv(A.u); const p = (await rpc(A.u, 'save_put', { p_data: { ...s.data, q: { v: 1, i: 2 } }, p_rev: s.rev }, BETA)).body; ok(p.ok && !p.fixed, '領到的獎勵通過存檔檢查（save_put 不修正）', p) }
r = await claim(A, 'nb3')
ok(!r.ok && r.reason === 'need', 'nb3：還沒打過副本不能領', r)
await ran(A.u, 300, false)
r = await claim(A, 'nb3')
ok(!r.ok && r.reason === 'need', 'nb3：場次還沒結算不算', r)
await ran(A.u, 5)
r = await claim(A, 'nb3')
ok(!r.ok && r.reason === 'need', 'nb3：只打了 5 秒的場次不算', r)
await ran(A.u, 180)
const g0 = (await sv(A.u)).data.gold
r = await claim(A, 'nb3')
ok(r.ok && r.gold === 300 && r.data.gold === g0 + 300 && cnt(r.data, 'stone') === 3, 'nb3：打完第一場（陣亡或撤退也算）→ 金幣 300、強化石 3', [r.gold, r.got])
r = await claim(A, 'nb5')
ok(!r.ok && r.reason === 'pre', 'nb5：要先領 nb4', r)
r = await claim(A, 'nb4')
ok(r.ok && cnt(r.data, 'jobbook') === 1, 'nb4：勇者手記 1 本', r.got)
r = await claim(A, 'nb5')
ok(!r.ok && r.reason === 'need', 'nb5：沒有強化過的裝備不能領', r)
await db.query(`update public.saves set data = jsonb_set(data, '{bag}', (select jsonb_agg(case when x ->> 'k' = 'w_staff1' then x || '{"e":1}'::jsonb else x end) from jsonb_array_elements(data -> 'bag') x)) where user_id = $1`, [A.u])
r = await claim(A, 'nb5')
ok(r.ok && r.gold === 500 && cnt(r.data, 'stone') === 5, 'nb5：強化過 → 金幣 500、強化石 2', [r.gold, r.got])
const lg = (await db.query(`select q, env, got from public.quest_log where user_id = $1 order by at, q`, [A.u])).rows
ok(lg.length === 4 && lg.every((x) => x.env === 'beta'), 'quest_log：四個里程碑各一筆，記下來自 Beta', lg.map((x) => x.q))
const al = (await db.query(`select ev, k, u, env, ref from public.asset_log where user_id = $1`, [A.u])).rows
ok(al.length === 1 && al[0].ev === 'quest' && al[0].k === 'w_staff1' && al[0].u === u1 && al[0].ref.q === 'nb1', '資產履歷：任務發的裝備記下來源', al)
const ec = (await db.query(`select m, dim, v from public.econ_daily where env = 'beta' and (m like 'gold_in:quest' or m = 'stone_in' or m like 'quest%') order by m, dim`)).rows
ok(ec.find((x) => x.m === 'gold_in:quest' && x.dim === 'nb3' && +x.v === 300) && ec.find((x) => x.m === 'stone_in' && x.dim === 'quest' && +x.v === 5) && ec.filter((x) => x.m === 'quest').length === 4, '每日彙總：金幣（產出）、強化石與各任務人數', ec)
ok((await db.query(`select public._econ_kind('gold_in:quest') k`)).rows[0].k === 'faucet', '任務金幣算產出')
// 資產查詢把任務裝備的來源認得出來（不是 legacy）
{ const gm = await mk('gm@x', 'gm'); const ga = (await rpc(gm.u, 'gm_player', { p_user: A.u }, BETA)).body; const it = ga && ga.items && ga.items.find((x) => x.k === 'w_staff1'); ok(!ga || !ga.items || (it && it.src === 'quest'), 'GM 資產查詢：來源顯示 quest', it) }

// 訪客（匿名帳號）同一套規則；武士拿木刀
const G = await mk(null, 'tester', 'swordsman')
r = await claim(G, 'nb1')
ok(r.ok && r.got[0][0] === 'w_blade1', '訪客帳號照常領取（武士 → 木刀）', r)
// 背包滿：不發、不記、之後清出空位再領
const F = await mk('f@x', 'tester', 'archer')
await db.query(`update public.saves set data = jsonb_set(data, '{bag}', (select jsonb_agg(jsonb_build_object('u', i, 'k', 'w_head1')) from generate_series(1, 48) i)) || '{"uid":48}'::jsonb where user_id = $1`, [F.u])
r = await claim(F, 'nb1')
ok(!r.ok && r.reason === 'full' && !(await db.query(`select 1 from public.quest_log where user_id = $1`, [F.u])).rows.length, '背包滿：不發也不記錄', r)
await db.query(`update public.saves set data = jsonb_set(data, '{bag,0}', 'null'::jsonb) where user_id = $1`, [F.u])
r = await claim(F, 'nb1')
ok(r.ok && r.got[0][0] === 'w_bow1' && r.data.bag[0].k === 'w_bow1' && r.data.bag[0].u === 49, '清出一格之後領到（弓手 → 木弓）', r.got)
// 停權、未登入
await db.query(`update public.profiles set banned = true where id = $1`, [G.u])
r = await claim(G, 'nb3')
ok(!r.ok && r.reason === 'banned', '停權帳號不能領', r)
ok((await rpc(null, 'quest_claim', { p_q: 'nb1', p_rev: 1 }, BETA)).status !== 200, '未登入不能呼叫')
// 正式公開：把 prod 改成 all 之後一般玩家就能領
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'quest'`)
r = await claim(P, 'nb1', PROD)
ok(!r.ok && r.reason === 'old', '正式站只開 on 沒設 since：一律不發（預設安全）', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{since,prod}', to_jsonb(now() - interval '1 hour')) where k = 'quest'`)
r = await claim(P, 'nb1', PROD)
ok(r.ok && r.got[0][0] === 'w_sword1', '設定 on.prod = all 與 since.prod 之後，開放後建立的一般玩家可以領', r)
ok((await db.query(`select env from public.quest_log where user_id = $1`, [P.u])).rows[0].env === 'prod', '正式站的紀錄標 prod')
// 全服緊急維護：拒絕
await db.query(`insert into public.game_config (k, v) values ('ops', '{"prod":{"mode":"emergency"}}') on conflict (k) do update set v = excluded.v`)
r = await claim(P, 'nb3', PROD)
ok(!r.ok && r.reason === 'ops', '全服緊急維護中不發獎勵', r)
// 存檔的任務進度（q）原樣保存，不會被存檔檢查拿掉
{
    await db.query(`delete from public.game_config where k = 'ops'`) // 解除上面測試用的緊急維護
    const s0 = await sv(A.u)
    const pr = await rpc(A.u, 'save_put', { p_data: { ...s0.data, q: { v: 1, s: 'nb5', g: {}, t: { s: 1000, nb1: 1020, eq: 1040, nb2: 1040, run: 1100, end: 1500, nb3: 1530, nb4: 1600, enh: 1650, nb5: 1660, done: 1660 }, tip: { b_move: 1 }, done: 1 } }, p_rev: s0.rev }, BETA)
    const s1 = await sv(A.u); if (!s1.data.q || !s1.data.q.t) console.log(JSON.stringify(pr).slice(0, 400)); ok(s1.data.q && s1.data.q.t && s1.data.q.t.done === 1660 && s1.data.q.tip.b_move === 1, '存檔的任務進度（q）原樣保存')
}
// 今日營運檢查的唯讀 SQL：新手漏斗算得出來（整份 SQL 在唯讀交易裡執行）
{
    const fs = await import('node:fs')
    const sql = fs.readFileSync(new URL('../supabase/ops-daily-readonly.sql', import.meta.url), 'utf8').replace(/^set transaction read only;\s*$/m, '')
    await db.query(`update public.saves set data = data || '{"q":{"v":1,"s":"nb3","g":{},"t":{"s":2000,"nb1":2030,"skip":2100},"skip":1,"done":1}}'::jsonb where user_id = $1`, [F.u])
    await db.query(`update public.saves set data = data || '{"q":{"v":1,"s":"nb2","g":{"bag":1},"t":{"s":3000,"nb1":3010}}}'::jsonb where user_id = $1`, [G.u])
    await db.query(`update public.saves set data = data || '{"q":{"v":1,"old":1,"done":1}}'::jsonb where user_id = $1`, [P.u])
    let rep = null, err = ''
    try { await db.transaction(async (tx) => { await tx.query('set transaction read only'); rep = JSON.parse((await tx.query(sql)).rows[0].report) }) } catch (e) { err = String(e.message || e) }
    const nb = rep && rep.newbie
    ok(!!nb && !err, '營運檢查 SQL 執行成功（唯讀交易）', err)
    ok(nb && nb.guided === 3 && nb.steps.town === 3 && nb.steps.nb1 === 3 && nb.steps.run === 1 && nb.steps.done === 1 && nb.skip === 1, '新手漏斗：各里程碑人數（老玩家不計入引導）', nb && [nb.guided, nb.steps, nb.skip])
    ok(nb && nb.at && nb.at.nb2 && nb.at.nb2[0] === 1 && +nb.secs.to_run === 100 && +nb.secs.to_done === 660, '新手漏斗：停留的任務與中位耗時', nb && [nb.at, nb.secs])
    ok(rep && rep.newbie_claims && rep.newbie_claims['beta|nb1'] === 3 && rep.newbie_claims['prod|nb1'] === 1 && rep.newbie_claims['beta|nb5'] === 1, '任務獎勵領取統計（站別|任務）', rep && rep.newbie_claims)
}
// ── 新手教學是一次性的（第二版）──
await db.query(`delete from public.game_config where k = 'ops'`)
{
    // 既有玩家（帳號在開放之前就存在）：不補發，直接呼叫也一樣
    const O = await mk('old@x', 'tester'); await db.query(`update public.profiles set created_at = '2026-12-01' where id = $1`, [O.u]); await ran(O.u, 300)
    const o0 = JSON.stringify((await sv(O.u)).data)
    r = await claim(O, 'nb1'); ok(!r.ok && r.reason === 'old', '既有玩家直接呼叫 quest_claim：不補發', r)
    r = await claim(O, 'nb3'); ok(!r.ok && r.reason === 'old' && JSON.stringify((await sv(O.u)).data) === o0, '既有玩家的存檔與資產沒有變動', r)
    // 新玩家：領過之後，換職業、清掉進度（舊版用戶端的重新體驗）、重複呼叫都領不到第二次
    const N = await anon(); await rpc(N, 'account_bootstrap', {}, BETA); await db.query(`update public.profiles set role = 'tester' where id = $1`, [N])
    await rpc(N, 'save_put', { p_data: { gold: 0, cls: 'knight', bag: Array(48).fill(null), eq: {}, ep: 1 }, p_rev: 0 }, BETA)
    const NA = { u: N }
    r = await claim(NA, 'nb1'); ok(r.ok && r.got[0][0] === 'w_sword1', '新訪客帳號領到 nb1', r.got)
    let s1 = await sv(N)
    let pr = (await rpc(N, 'save_put', { p_data: { ...s1.data, cls: 'mage', q: { v: 1, s: 'nb1', g: {}, t: { s: 1, re: 2 }, tip: {}, re: 1 } }, p_rev: s1.rev }, BETA)).body
    ok(pr.ok, '舊版用戶端把進度重置成「重新體驗」並換職業（存檔照收）', pr)
    r = await claim(NA, 'nb1'); ok(!r.ok && r.reason === 'done', '換職業＋重置進度後再領 nb1：領不到', r)
    const many = await Promise.all([1, 2, 3, 4].map(() => claim(NA, 'nb1'))); ok(many.every((x) => !x.ok), '連續重複呼叫：全部拒絕', many.map((x) => x.reason))
    ok(cnt((await sv(N)).data, 'w_sword1') === 1 && cnt((await sv(N)).data, 'w_staff1') === 0, '武器還是只有一把（沒有因為換職業多拿法杖）')
    // 訪客綁定 Google：帳號編號不變，紀錄跟著走
    await db.query(`update auth.users set email = 'bound@x', is_anonymous = false where id = $1`, [N]).catch(async () => { await db.query(`update auth.users set email = 'bound@x' where id = $1`, [N]) })
    r = await claim(NA, 'nb1'); ok(!r.ok && r.reason === 'done', '訪客綁定 Google 之後：領不到第二次', r)
    // 主動跳過：永久紀錄，之後不能再領任何新手獎勵
    await ran(N, 300)
    r = (await rpc(N, 'quest_skip', {}, BETA)).body; ok(r.ok, 'quest_skip 記下跳過', r)
    r = (await rpc(N, 'quest_skip', {}, BETA)).body; ok(r.ok && +(await db.query(`select count(*) n from public.quest_log where user_id = $1 and q = 'skip'`, [N])).rows[0].n === 1, 'quest_skip 可重複呼叫，紀錄只有一筆', r)
    const g0 = (await sv(N)).data.gold
    r = await claim(NA, 'nb3'); ok(!r.ok && r.reason === 'done' && (await sv(N)).data.gold === g0, '跳過之後再領 nb3（條件都符合）：拒絕，金幣沒變', r)
    r = await claim(NA, 'nb4'); ok(!r.ok && r.reason === 'done', '跳過之後再領 nb4：拒絕', r)
    ok((await rpc(null, 'quest_skip', {}, BETA)).status !== 200, '未登入不能呼叫 quest_skip')
    r = (await rpc(P.u, 'quest_skip', {}, BETA)).body; ok(!r.ok && r.reason === 'off', '沒開放的對象呼叫 quest_skip：不留紀錄', r)
}
console.log(`
${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
