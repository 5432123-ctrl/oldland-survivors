// v1.4.1 社群功能的伺服器測試（PGlite，正式的 schema.sql + loot.sql）：node tools/test-social.mjs
// 世界廣播（掉寶、小瑪莉、+8 以上強化；GM／測試帳號不觸發；正式服與 Beta 分開；重送不重複；不能偽造）、
// JOB 勇者榜（五個分榜排序、總榜每人一次、並列、自己的名次、排除 GM／測試、訪客參與、每小時一份快照、失敗保留舊快照、回溯沙漏後更新）、
// 觀戰金鑰（場次密鑰、觀眾金鑰可由被觀看者自己算出、結束／關閉觀戰／自己 → 拒絕）、舊最速通關榜退場。
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args = {}, client = 'prod.100.0') => { const r = await rpc(uid, fn, args, client); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const cfg = (await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v
const J = cfg.job, need = (l) => { const [a, b, c] = J.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 }
const rec = (cum) => { let lv = 1, xp = cum; while (lv < J.max && xp >= need(lv)) { xp -= need(lv); lv++ } if (lv >= J.max) xp = 0; return { lv, xp, xv: J.xv, n: {}, load: null, rs: 0 } }
const bcs = async () => (await db.query(`select * from public.world_bc order by id`)).rows

const mk = async (email, name, role) => {
    const u = email ? await user(email) : await anon()
    await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave({ name }), p_rev: 0 })
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role || 'player'])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1)`, [u]) // 地獄已解鎖
    return u
}
const A = await mk('a@example.com', '阿明'), B = await mk('b@example.com', '小美'), GM = await mk('gm@example.com', 'GM', 'gm'), T = await mk('t@example.com', '測試員', 'tester')
const G = await mk(null, '訪客勇者')
ok(!!G, '訪客（匿名帳號）建立')

// ── 世界廣播：掉寶
const killKing = async (uid, client = 'prod.100.0') => {
    const r = await call(uid, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }, client)
    await db.query(`update public.runs set started_at = now() - interval '660 seconds' where id = $1`, [r.run]) // 開過的場次移到 10 分鐘前（v1.18.5 起 10 分鐘最多開 12 場）
    return { run: r.run, sk: r.sk, d: await call(uid, 'run_drop', { p_run: r.run, p_src: 'king' }, client) }
}
let got = null, low = null, tries = 0, match = true
while ((!got || !low) && tries++ < 400) {
    const k = await killKing(A)
    const q = (k.d.items || []).map((x) => cfg.items[x].q)
    if (q.some((x) => x >= 2) !== !!k.d.bc) match = false
    if (q.some((x) => x >= 2) && !got) got = k
    if (q.every((x) => x < 2) && !low) low = k
}
ok(got && got.d.bc > 0, '藍色以上裝備掉落：run_drop 回傳廣播編號', got && got.d)
let rows = await bcs()
const byRun = (run) => rows.filter((r) => r.ukey.startsWith('d:' + run))
ok(got && byRun(got.run).length === got.d.items.filter((x) => cfg.items[x].q >= 2).length && byRun(got.run).every((r) => r.kind === 'drop' && r.env === 'prod' && r.data.n === '阿明' && r.data.q >= 2 && r.data.src === 'king'),
    '每件藍色以上的裝備一列（名稱、品質、來源、正式服）', got && byRun(got.run))
ok(match && low && byRun(low.run).length === 0 && !low.d.bc, `白色／綠色（或沒掉）不廣播；${tries} 次掉落判定的廣播與否全部和品質一致`, low && low.d)
const n0 = rows.length
// 重送：同一筆 ukey 不會多一列
await db.query(`select public._bc_add($1, 'drop', $2, '{"k":"x"}'::jsonb)`, [A, rows[0].ukey])
ok((await bcs()).length === n0, '同一件事（同 ukey）重送不會重複廣播')
// GM／測試帳號不觸發
let gmn = 0
for (let i = 0; i < 60; i++) { const k = await killKing(GM); gmn += (k.d.items || []).filter((x) => cfg.items[x].q >= 2).length; await killKing(T) }
ok((await bcs()).filter((r) => r.user_id === GM || r.user_id === T).length === 0, `GM 與測試帳號掉了 ${gmn}＋ 件藍色以上也不廣播`)
// Beta 不污染正式服
await db.query(`update public.game_config set v = jsonb_set(v, '{pk}', '[[0,20,30,25,10,0],[0,20,30,25,10,0],[0,20,30,25,10,0]]') where k = 'loot'`) // Beta 只公告紫色以上（T-BCRULE）：機率調高，樣本才穩定
let beta = null
for (let i = 0; i < 300 && !beta; i++) { const k = await killKing(B, 'beta.100.0'); if (k.d.bc) beta = k }
const lp = await call(B, 'bc_list', { p_after: 0 }), lb = await call(B, 'bc_list', { p_after: 0 }, 'beta.100.0')
ok(beta && lp.rows.every((r) => r.d.n !== '小美') && lb.rows.some((r) => r.d.n === '小美') && lb.rows.every((r) => r.d.n === '小美'), 'Beta 的掉寶只出現在 Beta 的 bc_list，正式服看不到', { lp: lp.rows.length, lb: lb.rows.length })
ok(lp.rows.length <= 8 && lp.max >= lp.rows[lp.rows.length - 1].id, 'bc_list 最多 8 則、回傳 max', lp)
// 一般玩家不能直接寫入或呼叫內部函式
const w1 = await call(A, '_bc_add', { p_uid: A, p_kind: 'drop', p_key: 'fake', p_data: {} })
let w2 = 'ok'; try { await db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true)`, [A]); await tx.exec('set local role authenticated'); await tx.query(`insert into public.world_bc (env, kind, ukey, data) values ('prod','drop','fake2','{}')`) }) } catch (e) { w2 = e.code }
ok(w1._err === 404 && w2 === '42501', '玩家不能呼叫 _bc_add、不能直接寫 world_bc（無法偽造系統公告）', { w1, w2 })
// 舊廣播（2 分鐘以前）不再送
await db.query(`update public.world_bc set at = now() - interval '5 minutes'`)
ok((await call(A, 'bc_list', { p_after: 0 })).rows.length === 0, '2 分鐘以前的廣播不再回傳（剛上線的人不會被洗版）')

// ── 世界廣播：小瑪莉（終局王格子在結算時才公告）
const wheelRun = async (uid, k, n = 1) => {
    const r = await call(uid, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' })
    await db.query(`update public.runs set started_at = now() - interval '700 seconds', lords = 1, loot = $2 where id = $1`, [r.run, JSON.stringify([[k, n, 1], ['g_sword1', 1, 0]])])
    return r.run
}
const blue = Object.keys(cfg.items).find((k) => cfg.items[k].sell && cfg.items[k].q === 3)
const wr = await wheelRun(A, blue), sv = await getSave(A)
const st = await call(A, 'run_settle', { p_run: wr, p_rev: sv.rev, p_t: 600, p_gold: 10, p_kills: 100, p_won: true, p_hp50: false, p_king: false, p_first: false })
rows = await bcs()
const wrow = rows.filter((r) => r.ukey.startsWith('w:' + wr))
ok(st.ok && st.sum.bc > 0 && wrow.length === 1 && wrow[0].kind === 'wheel' && wrow[0].data.k === blue && wrow[0].data.src === 'wheel', '小瑪莉轉到紫裝：結算時公告一次（結算回傳 bc）', { sum: st.sum && st.sum.bc, wrow })
const st2 = await call(A, 'run_settle', { p_run: wr, p_rev: st.rev, p_t: 600, p_gold: 10, p_kills: 100, p_won: true, p_hp50: false, p_king: false, p_first: false })
ok(st2.reason === 'done' && (await bcs()).filter((r) => r.ukey.startsWith('w:' + wr)).length === 1, '重送結算：已結算、不重複廣播')
// 背包與暫存箱都滿 → 折成金幣的小瑪莉獎勵不公告
const full = Array(48).fill(0).map((_, i) => ({ u: 5000 + i, k: 'g_sword1' })), fullBox = Array(200).fill(0).map((_, i) => ({ u: 6000 + i, k: 'g_sword1' }))
await setSave(B, mkSave({ name: '小美', bag: full, box: fullBox, uid: 7000 }))
const wr2 = await wheelRun(B, blue), sv2 = await getSave(B)
const st3 = await call(B, 'run_settle', { p_run: wr2, p_rev: sv2.rev, p_t: 600, p_gold: 0, p_kills: 10, p_won: true, p_hp50: false, p_king: false, p_first: false })
ok(st3.ok && !st3.sum.sold && st3.sum.mail && (await bcs()).filter((r) => r.ukey.startsWith('w:' + wr2)).length === 1, 'v1.4.6：背包滿了寄到信箱的小瑪莉紫裝照常公告一次（取得當下）', st3.sum)
// 補領（run_claim）一樣會公告
await setSave(B, mkSave({ name: '小美' }))
const wr3 = await wheelRun(B, blue), sv3 = await getSave(B)
const cl = await call(B, 'run_claim', { p_rev: sv3.rev })
ok(cl.ok && cl.n >= 1 && (await bcs()).some((r) => r.ukey.startsWith('w:' + wr3)), '斷線後補領的小瑪莉獎勵也公告一次')

// ── 世界廣播：強化
const wk = 'g_sword1'
const enh = async (e) => {
    const d = (await getSave(A)).data; d.bag = Array(48).fill(null); d.bag[0] = { u: 77, k: wk, e }; d.bag[1] = { u: 78, k: 'stone', n: 999 }; d.gold = 999999
    await setSave(A, d); const s = await getSave(A)
    return call(A, 'enhance_item', { p_uid: 77, p_rev: s.rev })
}
const r6 = await enh(6)
ok(r6.ok && !r6.bc, '+6 挑戰 +7：不廣播', r6.bc)
let win = null, lose = null
for (let i = 0; i < 80 && (!win || !lose); i++) { const r = await enh(7); if (r.success) win = win || r; else lose = lose || r }
rows = await bcs()
const eRows = rows.filter((r) => r.kind === 'enh')
ok(win && win.bc && eRows.some((r) => r.id === win.bc && r.data.ok === true && r.data.to === 8 && r.data.gone === false && r.data.k === wk), '+7 挑戰 +8 成功：廣播（ok、到 +8）', win && eRows)
ok(lose && lose.bc && eRows.some((r) => r.id === lose.bc && r.data.ok === false && r.data.gone === true && r.data.to === 8), '+7 挑戰 +8 失敗：廣播（失敗、裝備已消失）', lose && eRows)
const ld = lose && (lose.data.bag || []).some((o) => o && o.u === 77)
ok(lose && !ld, '失敗公告的「裝備消失」和伺服器實際結果一致（裝備已從存檔刪除）')
const r9 = await enh(8)
ok(r9.ok && r9.bc > 0, '+8 挑戰 +9：成功或失敗都廣播', r9)
// 重送同一個強化請求（rev 已用過）→ stale，沒有新廣播
const nb = (await bcs()).length, sv4 = await getSave(A)
await call(A, 'enhance_item', { p_uid: 77, p_rev: sv4.rev - 1 })
ok((await bcs()).length === nb, '網路重送的強化請求（舊 rev）被擋下，不重複廣播')
// 廣播寫入失敗不影響強化：把 world_bc 暫時改名
await db.exec(`alter table public.world_bc rename to world_bc_x`)
const rf = await enh(7)
await db.exec(`alter table public.world_bc_x rename to world_bc`)
ok(rf.ok && rf.bc === null && typeof rf.success === 'boolean', '廣播寫入失敗：強化照常完成（bc = null）', rf)

// ── JOB 勇者榜
const jobs = { [A]: { knight: 9000, mage: 300 }, [B]: { archer: 9000, swordsman: 20000 }, [G]: { mage: 5000 }, [GM]: { knight: 99999 }, [T]: { archer: 99999 } }
for (const [u, j] of Object.entries(jobs)) { const d = (await getSave(u)).data; d.job = {}; for (const [k, c] of Object.entries(j)) d.job[k] = rec(c); await setSave(u, d) }
// 再加 12 個玩家（測試前 10 名與並列）
const extra = []
for (let i = 0; i < 12; i++) { const u = await mk(`p${i}@example.com`, `玩家${i}`); const d = (await getSave(u)).data; d.job = { knight: rec(i < 3 ? 4000 : 100 * (i + 1)) }; await setSave(u, d); extra.push(u) }
let R = await call(A, 'job_rank_get')
const top = R.top
ok(R.at > 0 && Object.keys(top).sort().join() === 'all,archer,knight,mage,swordsman', '五個分榜都有（同一份快照）', Object.keys(top))
ok(Object.values(top).every((l) => l.length <= 10), '每榜最多公開 10 筆')
ok(top.all.length === 10 && new Set(top.all.map((x) => x.n)).size === top.all.length, '總榜每位玩家只出現一次')
ok(top.all[0].n === '小美' && top.all[0].c === 'swordsman', '總榜：小美只用累積經驗最高的武士參與', top.all[0])
const sorted = (l) => l.every((x, i) => !i || l[i - 1].lv > x.lv || (l[i - 1].lv === x.lv && l[i - 1].r <= x.r))
ok(Object.values(top).every(sorted), '排序：JOB 等級高到低、同級依累積經驗')
ok(!JSON.stringify(R).includes('GM') && !JSON.stringify(R).includes('測試員'), 'GM 與測試帳號不上榜')
ok(top.mage.some((x) => x.n === '訪客勇者'), '訪客帳號正常上榜')
const ties = top.knight.filter((x) => x.r === top.knight.find((y) => y.n === '玩家0').r)
ok(ties.length === 3, '三位累積經驗完全相同的玩家名次並列', top.knight)
ok(!JSON.stringify(top).includes('cum') && Object.keys(top.all[0]).sort().join() === 'c,lv,n,r', '公開資料只有名次、名稱、職業、JOB 等級')
// 自己的名次（前 10 以外也看得到）
const last = extra[3]
const Rl = await call(last, 'job_rank_get')
ok(Rl.me.all && Rl.me.all.r > 10 && Rl.me.knight.r > 10, `前 10 名以外也能看到自己的名次（總榜第 ${Rl.me.all && Rl.me.all.r}）`, Rl.me)
ok(Rl.me.mage === undefined, '沒有投入經驗的職業：沒有名次（尚未上榜）')
const Rg = await call(GM, 'job_rank_get'); ok(Rg.ex === true && Object.keys(Rg.me).length === 0, 'GM 開榜：標示不列入排名')
// 同一個整點內：資料變了也不重算（所有人看同一份）
const d0 = (await getSave(A)).data; d0.job.knight = rec(200000); await setSave(A, d0)
const R1 = await call(B, 'job_rank_get'); R = R1 // 若剛好跨過整點，先讓這個整點的快照算好
const R2 = await call(B, 'job_rank_get')
ok(R2.at === R.at && JSON.stringify(R2.top) === JSON.stringify(R.top), '同一小時內反覆開榜：不重算，所有人同一份快照')
// 到了下一個整點：用回溯沙漏後的實際資料重算
await db.query(`update public.job_rank_meta set at = now() - interval '61 minutes', tried = now() - interval '61 minutes'`)
const d1 = (await getSave(A)).data; d1.job = { knight: rec(0) }; d1.bag[5] = { u: 999, k: 'jobbook', n: 50 }; await setSave(A, d1)
const R3 = await call(B, 'job_rank_get')
ok(R3.at > R.at && !JSON.stringify(R3.top).includes('阿明'), '下一個整點重算：回溯沙漏重置後不再上榜，未使用的勇者手記不算經驗', R3.top.knight)
// 重算失敗：保留上一份
await db.query(`update public.job_rank_meta set at = now() - interval '61 minutes', tried = now() - interval '61 minutes'`)
const atOld = (await db.query(`select at from public.job_rank_meta`)).rows[0].at
await db.exec(`create or replace function public._job_sum(p_d jsonb, p_cfg jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$ begin raise exception 'boom'; end $$`)
const R4 = await call(B, 'job_rank_get')
const meta = (await db.query(`select * from public.job_rank_meta`)).rows[0]
ok(R4.top.all && R4.top.all.length === R3.top.all.length && meta.err && +meta.at === +atOld, '重算失敗：保留上一份有效快照，記下錯誤', meta)
const R5 = await call(B, 'job_rank_get'); const meta2 = (await db.query(`select tried from public.job_rank_meta`)).rows[0]
ok(+meta2.tried === +meta.tried && R5.top.all.length === R4.top.all.length, '失敗後 10 分鐘內不重試（不因反覆開榜一直重算）')

// ── 觀戰金鑰
const { run, sk } = await killKing(B)
ok(/^[0-9a-f]{64}$/.test(sk || ''), 'run_start 回傳這一場的觀戰密鑰 sk', sk)
const j = await call(A, 'spec_join', { p_run: run })
const expect = crypto.createHash('sha256').update(`${sk}|${j.u}|${j.n}`).digest('hex')
ok(j.ok && j.u !== A && /^[0-9a-f-]{36}$/.test(j.u) && j.n === '阿明' && j.k === expect, '觀眾金鑰 = sha256(場次密鑰|觀眾代號|名稱)，被觀看的玩家可以自己算出來驗證；代號不是帳號編號（v1.18.3）', j)
ok((await call(A, 'spec_join', { p_run: run })).u === j.u, '同一場同一位觀眾的代號固定')
const jg = await call(G, 'spec_join', { p_run: run }); ok(jg.ok && jg.n === '訪客勇者', '訪客也能觀戰')
ok((await call(B, 'spec_join', { p_run: run })).reason === 'self', '不能觀看自己')
const dB = (await getSave(B)).data; dB.set = { spec: false }; await setSave(B, dB)
ok((await call(A, 'spec_join', { p_run: run })).reason === 'off', '對方關閉「允許其他玩家觀戰」→ 拒絕')
dB.set = { spec: true }; await setSave(B, dB)
await db.query(`update public.runs set settled_at = now() where id = $1`, [run])
ok((await call(A, 'spec_join', { p_run: run })).reason === 'end', '已結束的場次 → 拒絕')
ok((await call(null, 'spec_join', { p_run: run }))._err, '沒登入不能要觀戰金鑰')
ok((await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).sk !== sk, '每場的密鑰都不同')
const secret = (await call(A, '_spec_rs', { p_run: run }))
ok(secret._err === 404, '玩家不能直接呼叫 _spec_rs 取得別人的場次密鑰')

// ── 舊勇者榜（最速通關榜）退場；首通、通關紀錄不受影響
ok((await call(A, 'dungeon_records'))._err === 404, '最速通關榜的查詢（dungeon_records）已移除')
ok('ok' in (await call(A, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 700, p_cls: 'knight' })), 'submit_clear 保留（秒數由伺服器記錄，見 test-p0-b-run.mjs）')
ok((await db.query(`select count(*)::int c from public.run_firsts`)).rows[0].c > 0, '首通紀錄照常寫入')

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
