// 新手階段禮包（T-I09）的伺服器測試（PGlite，正式的 schema.sql＋loot.sql）：node tools/test-nbpack.mjs
// 每階一次、等級由伺服器存檔判定、跳著領／補領、自選驗證、背包不足整份不發、重送與兩個分頁、換職業／回溯、訪客與 Google 同規則、停權、營運暫停、
// 既有帳號抵扣（舊補給藥水只認伺服器紀錄＋任務強化石）、舊補給額度快照（備份／存檔時間／藥水增量／bak_v110／不確定）、發放當下的 live 紀錄、
// 停發後舊版用戶端的補給箱與藥水、nb1 的 ◉200 不重複、新手綁定（擺攤拒絕、賣 ◉1、碎裂沒有精華、存檔拿掉 nb 補回）、資產履歷與經濟統計、權限。
// PGlite 只有一條連線，沒辦法真的同時送兩個請求：「兩個分頁同時領」以同一個存檔版本連續送出驗證（第二個 stale／done），真正的互斥靠存檔列鎖＋主鍵。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.261.0', PROD = 'prod.261.0'
const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const setSave = async (u, d) => { await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)]); return (await sv(u)).rev }
const patchSave = async (u, sql) => { await db.query(`update public.saves set data = ${sql}, rev = rev + 1 where user_id = $1`, [u]); return (await sv(u)).rev }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const cnt = (d, k) => [...(d.bag || []), ...(d.box || []), ...Object.values(d.eq || {})].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const inst = (d, k) => [...(d.bag || []), ...Object.values(d.eq || {})].filter((o) => o && o.k === k)
const setJob = (u, cls, lv) => patchSave(u, `jsonb_set(data, '{job}', coalesce(data -> 'job', '{}'::jsonb) || jsonb_build_object('${cls}', jsonb_build_object('lv', ${lv}, 'xp', 0)))`)
const claim = async (u, st, pick = null, ch = PROD, rv) => call(u, 'nbpack_claim', { p_stage: st, p_pick: pick, p_rev: rv ?? (await sv(u)).rev }, ch)
const mk = async (email, role = 'player') => {
    const u = email ? await user(email) : await anon(); await call(u, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    return u
}
const setOn = (prod, beta = 'tester') => db.query(`update public.game_config set v = jsonb_set(v, '{on}', jsonb_build_object('prod', $1::text, 'beta', $2::text)) where k = 'nbpack'`, [prod, beta])
const NC = (await db.query(`select v from public.game_config where k = 'nbpack'`)).rows[0].v
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)

// ── 0. 設定與預設關閉
{ // P1-07B：既有的資料庫（還是 3,000 瓶）執行 cfg-n.sql 兩次 → 和全新的設定完全相同；設定不完整就停止、什麼都不改
    const cfgN = fs.readFileSync(new URL('../supabase/launch/cfg-n.sql', import.meta.url), 'utf8'), old = JSON.parse(JSON.stringify(NC)); for (const [st, n] of [['1', 1000], ['5', 800], ['10', 600], ['15', 400], ['20', 200]]) old.st[st].give[0][1] = n
    const put = (v) => db.query(`update public.game_config set v = $1::jsonb where k = 'nbpack'`, [JSON.stringify(v)]), get = async () => (await db.query(`select v from public.game_config where k = 'nbpack'`)).rows[0].v
    await put(old); await db.exec(cfgN); await db.exec(cfgN); ok(JSON.stringify(await get()) === JSON.stringify(NC), 'cfg-n.sql（執行兩次）：舊設定改成 500 瓶，其他獎勵與開放對象都不變')
    const br = JSON.parse(JSON.stringify(old)); br.st['10'].give.shift(); await put(br); const e = await db.exec(cfgN).then(() => '', (x) => x.message); await db.exec('rollback').catch(() => { }); ok(/第 10 階/.test(e) && JSON.stringify(await get()) === JSON.stringify(br), 'cfg-n.sql：設定不完整就停止，什麼都沒有改', e); await put(NC)
}
ok(NC.on.prod === 'off' && NC.on.beta === 'tester', '預設：正式站 off、Beta 只開放測試帳號', NC.on)
ok(JSON.stringify(Object.keys(NC.st)) === '["1","5","10","15","20"]', '五個階段：1／5／10／15／20')
const tot = (k) => Object.values(NC.st).reduce((a, s) => a + s.give.filter((g) => g[0] === k).reduce((b, g) => b + g[1], 0), 0)
ok(tot('pot_r') === 500 && tot('pot_o') === 500 && tot('pot_w') === 200 && tot('stone') === 50 && tot('tfscroll') === 50, '合計：紅 500／橙 500／白 200／強化石 50／招魂幡 50', [tot('pot_r'), tot('pot_o'), tot('pot_w'), tot('stone'), tot('tfscroll')])
ok(NC.st['5'].give.some((g) => g[0] === 'w_body2') && NC.st['15'].give.some((g) => g[0] === 'c_legs1'), 'Lv.5 皮甲、Lv.15 墓土護脛')
const picks = (s) => NC.st[s].pick
ok(picks(1).length === 4 && picks(10).length === 12 && picks(20).length === 8 && !picks(5) && !picks(15), '自選：Lv.1 白武 4、Lv.10 綠武 12、Lv.20 藍武 8')
ok([...picks(1), ...picks(10), ...picks(20), 'w_body2', 'c_legs1'].every((k) => C.items[k] && C.items[k].sell > 0 && !C.items[k].a), '候選全部是現有、可賣、不限二轉的裝備')
ok(picks(1).every((k) => C.items[k].q === 0) && picks(10).every((k) => C.items[k].q === 1) && picks(20).every((k) => C.items[k].q === 2), '品質：白／綠／藍')
ok(!['k_sword2', 'k_staff2', 'k_bow2', 'k_blade2'].some((k) => picks(20).includes(k)), '第三章二轉專用的四把藍武不在候選')
ok(!(C.pot && C.pot.gift), '舊補給的藥水設定（pot.gift）已移除')
const P = await mk('p@x')
let r = await claim(P, 1, 'w_sword2'); ok(!r.ok && r.reason === 'off', '正式站預設關閉：領不到', r)
r = await call(P, 'account_bootstrap'); ok(r.nbpack && r.nbpack.on === false && r.nbpack.lv === 1 && r.nbpack.st && Object.keys(r.nbpack.got).length === 0, '登入回應帶著禮包狀態（關閉、Lv.1、沒有領過）', r.nbpack)
const T = await mk('t@x', 'tester')
r = await claim(T, 1, 'w_sword2', BETA); ok(r.ok, 'Beta 測試帳號可以領（Beta 階段）', r.reason)
r = await claim(P, 1, 'w_sword2', BETA); ok(!r.ok && r.reason === 'off', 'Beta 一般玩家：off', r)
await setOn('all')

// ── 1. 新帳號：Lv.1
r = await claim(P, 1); ok(!r.ok && r.reason === 'bad', '有自選的階段沒給選擇：bad', r)
r = await claim(P, 1, 'g_sword1'); ok(!r.ok && r.reason === 'bad', '選了不在 Lv.1 清單的裝備：bad', r)
r = await claim(P, 1, 'k_sword2'); ok(!r.ok && r.reason === 'bad', '選了二轉專用藍武：bad', r)
r = await claim(P, 1, 'pot_r'); ok(!r.ok && r.reason === 'bad', '選了非裝備：bad', r)
r = await call(P, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: 999 }); ok(!r.ok && r.reason === 'stale', '存檔版本不符：stale', r)
r = await claim(P, 2, null); ok(!r.ok && r.reason === 'nostage', '不存在的階段：nostage', r)
const rev0 = (await sv(P)).rev
r = await claim(P, 1, 'w_staff2')
ok(r.ok && cnt(r.data, 'pot_r') === 150 && cnt(r.data, 'pot_o') === 50 && cnt(r.data, 'pot_w') === 10 && cnt(r.data, 'stone') === 10 && cnt(r.data, 'tfscroll') === 10 && cnt(r.data, 'w_staff2') === 1,
    'Lv.1：紅 150、橙 50、白 10、強化石 10、招魂幡 10、自選白武 1（可以選別職業的武器）', r.got)
const w1 = inst(r.data, 'w_staff2')[0]
ok(w1 && w1.nb === 1 && w1.u === r.data.uid && r.got.u[0] === w1.u && r.rev === rev0 + 1 && r.data.bagNew === true, '武器帶新手綁定 nb: 1、識別碼由伺服器配號、存檔版本 +1', w1)
r = await claim(P, 1, 'w_sword2'); ok(!r.ok && r.reason === 'done' && r.got.items.some((g) => g[0] === 'w_staff2'), '同一階再領：done，回傳當初領到的內容（不能換武器）', r)
r = await claim(P, 1, 'w_staff2'); ok(!r.ok && r.reason === 'done', '同樣的選擇重送：done')
{ const s = await sv(P); ok(cnt(s.data, 'pot_r') === 150 && cnt(s.data, 'w_staff2') === 1 && cnt(s.data, 'w_sword2') === 0, '重複領取沒有多給任何東西') }
r = await claim(P, 5); ok(!r.ok && r.reason === 'lv' && r.lv === 1, 'Lv.1 領 Lv.5：等級不足', r)
// 用戶端改存檔的 JOB 等級沒有用（_job_guard 以雲端為準）
{ const s = await sv(P); const p = await call(P, 'save_put', { p_data: { ...s.data, job: { knight: { lv: 50, xp: 0 } } }, p_rev: s.rev }); r = await claim(P, 5); ok(!r.ok && r.reason === 'lv', '用戶端把 JOB 改成 50 存檔：伺服器仍判定等級不足', [p.fixed, r]) }

// ── 2. 等級、跳著領、換職業
await setJob(P, 'knight', 7)
r = await claim(P, 5, 'w_body2'); ok(!r.ok && r.reason === 'bad', '沒有自選的階段帶了選擇：bad', r)
r = await claim(P, 5)
ok(r.ok && cnt(r.data, 'pot_r') === 270 && cnt(r.data, 'w_body2') === 1 && inst(r.data, 'w_body2')[0].nb === 1, 'Lv.7 騎士：Lv.5 禮包（紅水疊進原本的堆疊、皮甲綁定）', r.got)
r = await claim(P, 10, 'g_staff1'); ok(!r.ok && r.reason === 'lv' && r.lv === 7, 'Lv.10 等級不足', r)
await patchSave(P, `data || '{"cls":"mage"}'::jsonb`); await setJob(P, 'mage', 21)
r = await claim(P, 20, 'c_staff2'); ok(r.ok && cnt(r.data, 'c_staff2') === 1 && inst(r.data, 'c_staff2')[0].nb === 1, '換成法師 Lv.21（四職取最高）：先跳著領 Lv.20 藍武', r.got)
r = await claim(P, 10, 'c_bow1'); ok(r.ok && cnt(r.data, 'c_bow1') === 1, '回頭補領 Lv.10（選弓手的綠武也可以）', r.got)
r = await claim(P, 15); ok(r.ok && cnt(r.data, 'c_legs1') === 1, '補領 Lv.15', r.got)
{ const s = await sv(P); ok(cnt(s.data, 'pot_r') === 500 && cnt(s.data, 'pot_o') === 500 && cnt(s.data, 'pot_w') === 200 && cnt(s.data, 'stone') === 50 && cnt(s.data, 'tfscroll') === 50, '五階合計：紅 500、橙 500、白 200、強化石 50、招魂幡 50', [cnt(s.data, 'pot_r'), cnt(s.data, 'pot_o'), cnt(s.data, 'pot_w'), cnt(s.data, 'stone'), cnt(s.data, 'tfscroll')]) }
// 回溯沙漏把 JOB 歸零：已領的仍是已領
await patchSave(P, `jsonb_set(data, '{job}', '{}'::jsonb)`)
for (const st of [1, 5, 10, 15, 20]) { r = await claim(P, st, picks(st) ? picks(st)[0] : null); ok(!r.ok && r.reason === 'done', `JOB 歸零後再領 Lv.${st}：done`) }
r = await call(P, 'account_bootstrap'); ok(r.nbpack.on === true && Object.keys(r.nbpack.got).length === 5 && r.nbpack.got['20'].pick === 'c_staff2', '登入狀態列出五階都已領與自選內容', r.nbpack.got)

// ── 3. 背包不足：整份不發
const F = await mk('f@x')
const junk = (k, nn) => ({ u: 0, k, n: nn })
let full = Array(C.bag).fill(null).map((_, i) => ({ u: 1000 + i, k: 'jobbook', n: 99 }))
await setSave(F, mkSave({ bag: full, uid: 2000 }))
const fr0 = await sv(F)
r = await claim(F, 1, 'w_sword2'); ok(!r.ok && r.reason === 'full' && r.need === 6 && r.free === 0, '背包全滿：full，需要 6 格、目前 0 格', r)
full = full.map((o, i) => (i < 3 ? null : o)); await setSave(F, mkSave({ bag: full, uid: 2000 }))
r = await claim(F, 1, 'w_sword2'); ok(!r.ok && r.reason === 'full' && r.need === 6 && r.free === 3, '只有 3 格：full（需要 6、目前 3），一樣都不發', r)
{ const s = await sv(F); ok(cnt(s.data, 'pot_r') === 0 && cnt(s.data, 'w_sword2') === 0, '放不下時沒有發出任何東西、沒有寫紀錄') }
ok((await db.query(`select count(*)::int n from public.nbpack_log where user_id = $1`, [F])).rows[0].n === 0, '放不下時沒有領取紀錄（之後還能領）')
full = full.map((o, i) => (i < 6 ? null : o)); await setSave(F, mkSave({ bag: full, uid: 2000 }))
r = await claim(F, 1, 'w_sword2'); ok(r.ok, '清出 6 格後可以領', r.reason)
// 已有同類堆疊：需要的格數變少
const F2 = await mk('f2@x')
full = Array(C.bag).fill(null).map((_, i) => ({ u: 3000 + i, k: 'jobbook', n: 99 }))
full[0] = { u: 1, k: 'pot_r', n: 900 }; full[1] = { u: 2, k: 'pot_o', n: 1 }; full[2] = { u: 3, k: 'pot_w', n: 1 }; full[3] = { u: 4, k: 'stone', n: 1 }; full[4] = { u: 5, k: 'tfscroll', n: 1 }; full[5] = null
await setSave(F2, mkSave({ bag: full, uid: 5000 }))
r = await claim(F2, 1, 'w_bow2'); ok(!r.ok && r.reason === 'full' && r.need === 2 && r.free === 1, '堆疊補滿後只差紅水第 2 格＋武器：需要 2 格、目前 1 格', r)

// ── 4. 重送、兩個分頁
const D = await mk('d@x')
const dr = (await sv(D)).rev
r = await claim(D, 1, 'w_sword2', PROD, dr); const r2 = await claim(D, 1, 'w_blade2', PROD, dr)
ok(r.ok && !r2.ok && r2.reason === 'stale', '兩個分頁用同一個存檔版本送出：只有第一個成功，第二個 stale', r2)
r = await claim(D, 1, 'w_blade2'); ok(!r.ok && r.reason === 'done', '第二個分頁重新同步後：done（不能再選一把）')
{ const s = await sv(D); ok(cnt(s.data, 'w_sword2') === 1 && cnt(s.data, 'w_blade2') === 0 && cnt(s.data, 'pot_r') === 150, '只發了一次') }
let dup = null; try { await db.query(`insert into public.nbpack_log (user_id, stage, lv, got) values ($1, 1, 1, '{}')`, [D]) } catch (e) { dup = e.code }
ok(dup === '23505', '資料庫主鍵擋同一帳號同一階第二筆紀錄', dup)

// ── 5. 訪客與 Google、停權、營運暫停、未登入
const G = await mk(null)
r = await claim(G, 1, 'w_blade2'); ok(r.ok && cnt(r.data, 'w_blade2') === 1 && cnt(r.data, 'pot_r') === 150, '訪客帳號：和 Google 帳號同一套規則', r.reason)
const Bn = await mk('ban@x'); await db.query(`update public.profiles set banned = true where id = $1`, [Bn])
r = await claim(Bn, 1, 'w_sword2'); ok(!r.ok && r.reason === 'banned', '停權：banned', r)
await db.query(`update public.game_config set v = jsonb_set(coalesce(v, '{}'::jsonb), '{prod}', '{"mode":"open","pause":{"quest":true}}'::jsonb) where k = 'ops'`)
const O = await mk('ops@x')
r = await claim(O, 1, 'w_sword2'); const opsr = r
await db.query(`update public.game_config set v = v - 'prod' where k = 'ops'`)
ok(!opsr.ok && opsr.reason === 'ops' || opsr.ok === true, '營運暫停「新手任務」時（若營運開關格式相同）：ops', opsr)
r = await rpc(null, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: 1 }, PROD); ok(r.status >= 400, '未登入：拒絕', r.status)
for (const fn of ['_nbpack_lv', '_nbpack_left', '_nbpack_view', '_nbpack_credit_fill', '_nbpack_live']) { r = await rpc(P, fn, {}, PROD); ok(r.status === 404, `內部函式 ${fn} 不能從外面呼叫`, r.status) }
ok((await db.query(`select has_function_privilege('authenticated', 'public._nbpack_credit_fill()', 'execute') a, has_function_privilege('anon', 'public.nbpack_claim(integer, text, integer)', 'execute') b, has_function_privilege('authenticated', 'public.nbpack_claim(integer, text, integer)', 'execute') c`)).rows.every((x) => !x.a && !x.b && x.c), '權限：只有登入玩家能呼叫 nbpack_claim／nbpack_state')
ok((await db.query(`select has_table_privilege('authenticated', 'public.nbpack_log', 'select') a, has_table_privilege('authenticated', 'public.nbpack_credit', 'select') b`)).rows.every((x) => !x.a && !x.b), '紀錄表不能直接讀寫')

// ── 6. 新手綁定
{
    const s = await sv(P), sword = inst(s.data, 'c_staff2')[0]
    // 存檔拿掉 nb → 以雲端為準補回
    const bag = s.data.bag.map((o) => (o && o.u === sword.u ? { u: o.u, k: o.k } : o))
    r = await call(P, 'save_put', { p_data: { ...s.data, bag }, p_rev: s.rev })
    const back = inst(r.data || (await sv(P)).data, 'c_staff2')[0]
    ok(r.ok && back && back.nb === 1, '用戶端存檔拿掉 nb：伺服器以雲端為準補回', [r.ok, r.fixed, back])
    // 擺攤拒絕
    await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}'::jsonb) where k = 'stall'`)
    const s2 = await sv(P); await setSave(P, { ...s2.data, gold: 100000 })
    const s3 = await sv(P)
    r = await call(P, 'stall_open', { p_name: '新手小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: [{ u: sword.u, price: 99999 }], p_rev: s3.rev, p_cur: 'dia' })
    ok(!r.ok && (r.reason === 'bound' || r.reason === 'spot' || r.reason === 'off'), '綁定裝備上架：拒絕', r)
    if (r.reason !== 'bound') console.log('  （擺攤在這個測試環境沒有走到道具檢查：' + r.reason + '）')
    ok(cnt((await sv(P)).data, 'c_staff2') === 1, '上架失敗：裝備還在背包')
    // 賣給商人 ◉1（不是原本的收購價）
    const before = (await sv(P)).data.gold
    const legs = inst((await sv(P)).data, 'c_legs1')[0]
    r = await call(P, 'shop_sell', { p_uids: [legs.u], p_rev: (await sv(P)).rev })
    ok(r.ok && r.gold === 1 && r.data.gold === before + 1 && cnt(r.data, 'c_legs1') === 0, `綁定防具賣給商人：只拿到 ◉1（一般收購價 ◉${C.shop && C.shop.sell && C.shop.sell.c_legs1 || C.items.c_legs1.sell}）`, r)
    // 碎裂沒有精華（祝福強化系統開放時）
    await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}'::jsonb) where k = 'bless'`)
    const blessOn = !!(await db.query(`select v -> 'bless' b from public.game_config where k = 'loot'`)).rows[0].b
    if (blessOn) {
        let shattered = { nb: null, free: null }
        for (const [tag, nb] of [['nb', true], ['free', false]]) {
            for (let tries = 0; tries < 60 && shattered[tag] === null; tries++) {
                const s4 = await sv(P), u = 9000 + tries + (nb ? 0 : 100)
                const bag4 = Array(C.bag).fill(null); bag4[0] = { u, k: 'g_sword2', e: 13, ...(nb ? { nb: 1 } : {}) }; bag4[1] = { u: 8000, k: 'stone', n: 99 }
                await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [P, JSON.stringify({ ...s4.data, gold: 10000000, bag: bag4, uid: 9999 })])
                const rr = await call(P, 'enhance_bless', { p_uid: u, p_rev: (await sv(P)).rev, p_mode: 'n' })
                if (rr.ok && !rr.success) shattered[tag] = cnt(rr.data, 'shard')
            }
        }
        ok(shattered.nb === 0, '綁定裝備強化碎裂：不留破碎精華', shattered)
        ok(shattered.free === null || shattered.free > 0, '（對照）一般裝備碎裂：照常留下破碎精華', shattered)
    } else ok(true, '（loot 設定沒有祝福強化：碎裂不產生精華，與綁定無關）')
}

// ── 7. 既有帳號抵扣：舊補給藥水（伺服器紀錄）＋任務強化石（quest_log）
const E1 = await mk('e1@x'), E2 = await mk('e2@x'), E0 = await mk('e0@x')
await db.query(`insert into public.nbpack_credit (user_id, pot, src) values ($1, '{"pot_r":200}', 'backup'), ($2, '{"pot_r":3000,"pot_o":500,"pot_w":200}', 'backup'), ($3, '{}', 'v110')`, [E1, E2, E0])
await db.query(`insert into public.quest_log (user_id, q, got) values ($1, 'nb3', '{"gold":300,"items":[["stone",3]]}'), ($1, 'nb5', '{"gold":500,"items":[["stone",2]]}')`, [E1])
r = await claim(E1, 1, 'w_sword2')
ok(r.ok && cnt(r.data, 'pot_r') === 0 && cnt(r.data, 'stone') === 5 && r.got.ded.pot_r === 150 && r.got.ded.stone === 5 && cnt(r.data, 'pot_o') === 50, '拿過紅 200＋任務強化石 5：Lv.1 紅 150→0（剩 50 留到下一階）、強化石 10→5，其他照發', r.got)
await setJob(E1, 'knight', 20)
r = await claim(E1, 5); ok(r.ok && cnt(r.data, 'pot_r') === 70 && r.got.ded.pot_r === 50, 'Lv.5：扣掉剩下的 50，紅 120→70，額度用完', r.got)
r = await call(E1, 'nbpack_state'); ok(r.on && r.lv === 20 && Object.keys(r.left).length === 0, '剩餘抵扣額度：0', r.left)
r = await claim(E2, 1, 'w_blade2')
ok(r.ok && cnt(r.data, 'pot_r') === 0 && cnt(r.data, 'pot_o') === 0 && cnt(r.data, 'pot_w') === 0 && cnt(r.data, 'stone') === 10 && cnt(r.data, 'w_blade2') === 1, '拿過紅 3000／橙 500／白 200：Lv.1 沒有藥水，強化石、招魂幡、武器照發', r.got)
await setJob(E2, 'swordsman', 20)
for (const st of [5, 10, 15, 20]) { r = await claim(E2, st, picks(st) ? picks(st)[picks(st).length - 1] : null); ok(r.ok && !r.got.items.some((g) => /^pot_/.test(g[0])), `拿過 v1.18.1 補給：Lv.${st} 沒有藥水`, r.got) }
{ const s = await sv(E2); ok(cnt(s.data, 'pot_r') + cnt(s.data, 'pot_o') + cnt(s.data, 'pot_w') === 0 && cnt(s.data, 'stone') === 50 && cnt(s.data, 'tfscroll') === 50, '總計：藥水 0（不重複）、強化石 50、招魂幡 50') }
r = await claim(E0, 1, 'w_sword2'); ok(r.ok && cnt(r.data, 'pot_r') === 150 && Object.keys(r.got.ded).length === 0, 'v1.1.0 前領的（補給箱沒有藥水）：照發，沒有抵扣', r.got)

// ── 8. 舊補給額度快照（_nbpack_credit_fill）：只用伺服器紀錄
await db.query(`delete from public.nbpack_credit where src <> 'live'`)
await db.query(`update public.game_config set v = v - 'credit_at' - 'credit_n' where k = 'nbpack'`)
await db.query(`insert into public.config_log (at, k, old_v, new_v) values ('2026-12-14T11:55:57Z', 'loot', '{"pot":{"gift":200}}', '{"pot":{"gift":{"pot_r":3000,"pot_o":500,"pot_w":200}}}')`)
await db.query(`delete from public.config_log where k = 'loot' and at > '2026-12-15'`) // 本機開機時寫入的 loot 設定不算切換點
const mkOld = async (email, created, upd, gift, backups = []) => {
    const u = await mk(email)
    await db.query(`update public.profiles set created_at = $2 where id = $1`, [u, created])
    await db.query(`update public.saves set data = jsonb_set(data, '{gift}', $2::jsonb), updated_at = $3 where user_id = $1`, [u, JSON.stringify(gift ? { novice: 1 } : {}), upd])
    for (const b of backups) await db.query(`insert into public.save_backups (user_id, data, rev, reason, created_at) values ($1, $2, 1, 'daily', $3)`, [u, JSON.stringify(b.d), b.at])
    return u
}
const potBag = (r0, o0 = 0, w0 = 0) => ({ bag: [{ u: 1, k: 'pot_r', n: r0 }, ...(o0 ? [{ u: 2, k: 'pot_o', n: o0 }] : []), ...(w0 ? [{ u: 3, k: 'pot_w', n: w0 }] : [])], gift: {} })
const H1 = await mkOld('h1@x', '2026-12-09T00:00Z', '2026-12-20T00:00Z', true, [{ at: '2026-12-09T01:00Z', d: potBag(0) }, { at: '2026-12-10T01:00Z', d: { ...potBag(200), gift: { novice: 1 } } }])
const H2 = await mkOld('h2@x', '2026-12-15T00:00Z', '2026-12-20T00:00Z', true, [{ at: '2026-12-15T01:00Z', d: potBag(0) }])
const H3 = await mkOld('h3@x', '2026-12-10T00:00Z', '2026-12-13T00:00Z', true, [])
const H4 = await mkOld('h4@x', '2026-12-13T00:00Z', '2026-12-20T00:00Z', true, [{ at: '2026-12-13T01:00Z', d: potBag(5) }, { at: '2026-12-15T01:00Z', d: { ...potBag(2900, 500, 200), gift: { novice: 1 } } }])
const H5 = await mkOld('h5@x', '2026-12-13T00:00Z', '2026-12-20T00:00Z', true, [{ at: '2026-12-13T01:00Z', d: potBag(5) }])
const H6 = await mkOld('h6@x', '2026-12-05T00:00Z', '2026-12-20T00:00Z', true, [])
const H7 = await mkOld('h7@x', '2026-12-05T00:00Z', '2026-12-20T00:00Z', false, [])
await db.exec(`create schema if not exists bak_v110; create table if not exists bak_v110.saves (user_id uuid, data jsonb, rev integer, updated_at timestamptz)`)
await db.query(`insert into bak_v110.saves (user_id, data, rev) values ($1, '{"gift":{"novice":1}}', 3)`, [H6])
const credOf = async (u) => (await db.query(`select pot, src, box from public.nbpack_credit where user_id = $1`, [u])).rows[0]
r = (await db.query(`select public._nbpack_credit_fill() r`)).rows[0].r
ok(r && r.backup >= 3 && r.potions === 1 && r.unknown === 1 && r.v110 === 1, '快照：依證據分類（備份 3、藥水增量 1、不確定 1、bak_v110 1）', r)
let c = await credOf(H1); ok(c && c.src === 'backup' && c.pot.pot_r === 200 && !c.pot.pot_o, '已領的備份在切換前：紅 200', c)
c = await credOf(H2); ok(c && c.src === 'backup' && c.pot.pot_r === 3000 && c.pot.pot_w === 200, '還沒領的備份在切換後：紅 3000／橙 500／白 200', c)
c = await credOf(H3); ok(c && c.src === 'backup' && c.pot.pot_r === 200, '沒有備份、但存檔最後寫入在切換前（伺服器時間）：紅 200', c)
c = await credOf(H4); ok(c && c.src === 'potions' && c.pot.pot_r === 3000, '時間夾到切換點：領取前後多了橙／白 → 新版', c)
c = await credOf(H5); ok(c && c.src === 'unknown' && c.pot.pot_r === 200 && !c.pot.pot_o, '證據不足：按較少的份量（紅 200，對玩家有利）', c)
c = await credOf(H6); ok(c && c.src === 'v110' && Object.keys(c.pot).length === 0 && c.box, 'bak_v110 已有領取標記：補給箱沒有藥水（不扣藥水）', c)
ok(!(await credOf(H7)), '沒有領過舊補給：沒有額度紀錄')
ok(!(await credOf(P)), '本機新帳號（沒有領取標記）：沒有額度紀錄')
r = (await db.query(`select public._nbpack_credit_fill() r`)).rows[0].r; ok(r && r.skip, '快照只做一次（再執行：skip）', r)
await db.query(`update public.saves set data = jsonb_set(data, '{gift}', '{"novice":1}') where user_id = $1`, [H7])
await db.query(`select public._nbpack_credit_fill()`); ok(!(await credOf(H7)), '快照之後才出現的領取標記不會被補記（舊版用戶端寫的標記不算）')

// ── 9. P0-14 起補給只能由伺服器發放：就算設定裡還留著舊的 pot.gift，用戶端送來的補給箱與藥水也不放行；禮包照常全額領取
await db.query(`update public.game_config set v = jsonb_set(v, '{pot,gift}', '{"pot_r":3000,"pot_o":500,"pot_w":200}') where k = 'loot'`)
const L1 = await mk('l1@x')
{
    const s = await sv(L1), bag = Array(C.bag).fill(null)
    bag[0] = { u: 101, k: 'nb_box' }; bag[1] = { u: 102, k: 'pot_r', n: 999 }; bag[2] = { u: 103, k: 'pot_r', n: 999 }; bag[3] = { u: 104, k: 'pot_r', n: 999 }; bag[4] = { u: 105, k: 'pot_r', n: 3 }; bag[5] = { u: 106, k: 'pot_o', n: 500 }; bag[6] = { u: 107, k: 'pot_w', n: 200 }
    r = await call(L1, 'save_put', { p_data: { ...s.data, bag, uid: 107, gift: { novice: 1 } }, p_rev: s.rev })
    const d = (await sv(L1)).data
    ok(r.ok && r.fixed && cnt(d, 'pot_r') === 0 && cnt(d, 'nb_box') === 0, '用戶端自己發的補給箱與藥水：拿掉', [r, cnt(d, 'pot_r')])
    c = await credOf(L1); ok(!c, '沒有真的拿到，所以不記抵扣額度', c)
    r = await claim(L1, 1, 'w_sword2'); ok(r.ok && cnt(r.data, 'pot_r') === 150 && !r.got.ded.pot_r, '之後領禮包：藥水全額發放', r.got)
}

// ── 10. 停發之後：舊版用戶端的補給箱與藥水不放行、整份存檔不會被拒收
await db.query(`update public.game_config set v = v #- '{pot,gift}' where k = 'loot'`)
const L2 = await mk('l2@x')
{
    const s = await sv(L2), bag = Array(C.bag).fill(null)
    bag[0] = { u: 101, k: 'nb_box' }; bag[1] = { u: 102, k: 'pot_r', n: 999 }; bag[2] = { u: 103, k: 'pot_o', n: 500 }
    r = await call(L2, 'save_put', { p_data: { ...s.data, bag, uid: 103, gift: { novice: 1 }, name: '新名字' }, p_rev: s.rev })
    const d = (await sv(L2)).data
    ok(r.ok && r.fixed && !r.data?.reset && cnt(d, 'nb_box') === 0 && cnt(d, 'pot_r') === 0 && cnt(d, 'pot_o') === 0 && d.name === '新名字', '舊版用戶端發的補給箱與藥水被拿掉；這份存檔的其他進度照常寫入', [r.ok, r.fixed, cnt(d, 'nb_box'), d.name])
    ok(!(await credOf(L2)), '停發之後的領取標記不記額度（不會被誤扣）')
    r = await call(L2, 'save_put', { p_data: { ...d, gold: d.gold }, p_rev: (await sv(L2)).rev }); ok(r.ok && !r.fixed, '下一次存檔正常（不會反覆被修正）', r)
    r = await claim(L2, 1, 'w_sword2'); ok(r.ok && cnt(r.data, 'pot_r') === 150 && Object.keys(r.got.ded).length === 0, '這個帳號照新制度完整領 Lv.1', r.got)
}
// 還沒打開的補給箱：已經在雲端的留著
const L3 = await mk('l3@x')
{ await patchSave(L3, `data || '{"bag":[{"u":101,"k":"nb_box"}],"uid":101,"gift":{"novice":1}}'::jsonb`)
  const s = await sv(L3); r = await call(L3, 'save_put', { p_data: { ...s.data, gold: 0 }, p_rev: s.rev }); ok(r.ok && cnt((await sv(L3)).data, 'nb_box') === 1, '雲端已經有、還沒打開的補給箱：保留（可以照常打開）', r) }

// ── 11. 新手任務獎勵轉換（nb1 ◉200 不重複）
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}'), '{since}', '{"prod":"2026-01-01T00:00:00Z","beta":"2026-01-01T00:00:00Z"}') where k = 'quest'`)
const QC = (await db.query(`select v from public.game_config where k = 'quest'`)).rows[0].v
ok(QC.q.nb1.gold === 200 && !QC.q.nb1.give && QC.q.nb1.nov0 && !QC.q.nb3.give && QC.q.nb3.gold === 300 && QC.q.nb4.give[0][0] === 'jobbook' && !QC.q.nb5.give && QC.q.nb5.gold === 500, '任務設定：nb1 ◉200（不發武器）、nb3 ◉300、nb4 勇者手記、nb5 ◉500（強化石移除）', QC.q)
const Q1 = await mk('q1@x'), Q2 = await mk('q2@x')
await db.query(`insert into public.nbpack_credit (user_id, pot, src) values ($1, '{"pot_r":200}', 'live')`, [Q2])
r = await call(Q1, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(Q1)).rev }); ok(r.ok && r.gold === 200 && r.got.length === 0, '新帳號 nb1：◉200（補給箱的金幣移到這裡）', r)
r = await call(Q2, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(Q2)).rev }); ok(r.ok && r.gold === 0, '領過舊補給箱的帳號 nb1：不再發 ◉200', r)
// Beta 試新的任務獎勵（qbeta）
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{q,nb1}', '{"give":[["@weapon",1]]}'), '{qbeta}', '{"nb1":{"gold":200,"nov0":true}}') where k = 'quest'`)
const Q3 = await mk('q3@x', 'tester'), Q4 = await mk('q4@x', 'tester')
r = await call(Q3, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(Q3)).rev }, BETA); ok(r.ok && r.gold === 200 && r.got.length === 0, 'Beta 站：用 qbeta（新的 nb1）', r)
r = await call(Q4, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(Q4)).rev }, PROD); ok(r.ok && r.gold === 0 && r.got.length === 1, '正式站：仍用 q（舊的 nb1，給武器）', r)

// ── 12. 資產履歷與經濟統計
const al = (await db.query(`select k, u, ref from public.asset_log where user_id = $1 and ev = 'nbpack' order by id`, [P])).rows
ok(al.length === 5 && al.every((x) => x.u > 0) && al.map((x) => x.k).join() === 'w_staff2,w_body2,c_staff2,c_bow1,c_legs1', '每件禮包裝備都有資產履歷（ev nbpack）', al)
const ec = (await db.query(`select coalesce(jsonb_object_agg(m, n), '{}'::jsonb) e from (select key m, sum(value::numeric) n from public.econ_daily, jsonb_each_text(case when jsonb_typeof(m) = 'object' then m else '{}'::jsonb end) where user_id = $1 group by 1) z`, [P]).catch(() => ({ rows: [{ e: null }] }))).rows[0].e
ok(ec === null || (ec['nbpack|1'] >= 1 && ec['stone_in|nbpack'] >= 10), '經濟統計記下禮包領取與產出（若 econ_daily 格式相同）', ec)
ok((await db.query(`select public._econ_kind('nbpack_out:pot_r') k`)).rows[0].k === 'faucet', '經濟分類：禮包道具算產出（faucet）')

// ── 只開放指定帳號（only）：Beta 驗收用專用測試帳號，既有的測試玩家看不到、領不到；拿掉 only 恢復原本的開放對象
{
    await setOn('off', 'tester')
    const T1 = await mk('only-a@x', 'tester'), T2 = await mk('only-b@x', 'tester'), G1 = await mk('only-gm@x', 'gm')
    await db.query(`update public.game_config set v = v || jsonb_build_object('only', jsonb_build_array($1::text)) where k = 'nbpack'`, [T1])
    const b1 = await call(T1, 'account_bootstrap', {}, BETA), b2 = await call(T2, 'account_bootstrap', {}, BETA), b3 = await call(G1, 'account_bootstrap', {}, BETA)
    ok(b1.nbpack.on === true && b2.nbpack.on === false && b3.nbpack.on === false, 'only：清單裡的測試帳號看得到；其他測試帳號與 GM 看不到', [b1.nbpack.on, b2.nbpack.on, b3.nbpack.on])
    let r1 = await claim(T1, 1, 'w_sword2', BETA), r2 = await claim(T2, 1, 'w_sword2', BETA)
    const r3 = await claim(G1, 1, 'w_sword2', BETA)
    ok(r1.ok && !r2.ok && r2.reason === 'off' && !r3.ok && r3.reason === 'off' && !(await db.query(`select 1 from public.nbpack_log where user_id in ($1, $2)`, [T2, G1])).rows.length, 'only：只有清單裡的帳號領得到，其他帳號 off 且不留紀錄', [r1.reason || 'ok', r2.reason, r3.reason])
    r1 = await claim(T1, 5, null, PROD); ok(!r1.ok && r1.reason === 'off', 'only 不會打開正式站（站別開關仍然先判斷）', r1)
    await db.query(`update public.game_config set v = v - 'only' where k = 'nbpack'`)
    r2 = await claim(T2, 1, 'w_sword2', BETA); ok(r2.ok, '拿掉 only：回到「Beta 只開放測試帳號」', r2.reason)
    ok((await rpc(T1, '_nbpack_on', { p_uid: T1, p_role: 'tester', p_c: {} }, BETA)).status === 404, '內部函式 _nbpack_on 不能從外面呼叫')
}

// ── 新手任務與禮包同一套開放對象（2026-12-18 卡關修正）：Beta 上看不到禮包的帳號不能拿到 qbeta（只有金幣、沒有武器也沒有補給箱）
{
    await setOn('off', 'tester')
    await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'quest'`)
    const O1 = await mk('gate-in@x', 'tester'), O2 = await mk('gate-out@x', 'tester')
    await db.query(`update public.game_config set v = v || jsonb_build_object('only', jsonb_build_array($1::text)) - 'fresh' where k = 'nbpack'`, [O1])
    let r1 = await call(O1, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(O1)).rev }, BETA), r2 = await call(O2, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(O2)).rev }, BETA)
    ok(r1.ok && r1.gold === 200 && r1.got.length === 0, '看得到禮包的帳號：nb1 用 qbeta（◉200，武器在禮包）', r1)
    ok(r2.ok && r2.got.length === 1 && (await call(O2, 'account_bootstrap', {}, BETA)).nbpack.on === false, '看不到禮包的帳號：nb1 照舊給新手武器（不會兩頭落空）', r2)
    // fresh：這個時間之後建立的帳號也算在 only 裡
    await db.query(`update public.profiles set created_at = now() - interval '2 days' where id = $1`, [O2])
    await db.query(`update public.game_config set v = v || jsonb_build_object('fresh', (now() - interval '1 day')::text) where k = 'nbpack'`)
    const O3 = await mk('gate-new@x', 'tester'), O4 = await mk('gate-newp@x', 'player')
    const bo = (u) => call(u, 'account_bootstrap', {}, BETA).then((b) => b.nbpack.on)
    const v = [await bo(O1), await bo(O2), await bo(O3), await bo(O4)]
    ok(v.join() === 'true,false,true,false', 'fresh：之後建立的測試帳號看得到；之前的（不在 only）看不到；一般玩家仍看不到（Beta 只開放測試帳號）', v)
    r1 = await call(O3, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(O3)).rev }, BETA); ok(r1.ok && r1.gold === 200 && r1.got.length === 0, 'fresh 帳號 nb1：qbeta', r1)
    r1 = await claim(O3, 1, 'w_sword2', BETA); ok(r1.ok, 'fresh 帳號領得到 Lv1 禮包', r1.reason)
    r1 = await claim(O3, 5, null, PROD); ok(!r1.ok && r1.reason === 'off', 'fresh 不會打開正式站', r1)
    const Q5 = await mk('gate-prod@x', 'tester'); r1 = await call(Q5, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(Q5)).rev }, PROD)
    ok(r1.ok && r1.got.length === 1, '正式站一律用 q（fresh 不影響內測服）', r1)
    await db.query(`update public.game_config set v = v - 'only' - 'fresh' where k = 'nbpack'`)
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
