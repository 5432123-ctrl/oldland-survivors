// 團本無獎勵參與（v3，2026-12-16 Beta）的伺服器規則測試（PGlite，schema.sql＋loot.sql）
//   node tools/test-raid-norw.mjs
// 驗證：「能不能參加」與「有沒有獎勵」分開——
//   次數用完的人仍可建立／代碼加入／接受邀請／隨機匹配／開戰；解鎖門檻不變；
//   獎勵資格在開戰當下由伺服器決定並記錄（free／paid／none），之後重送、斷線、隊長交接、週重置都不改變；
//   無獎勵挑戰不發戰利品與金幣袋、不扣次數、不扣鑽石；追加獎勵只在玩家自己選擇時扣鑽石（不自動扣）；
//   混合隊伍（免費／追加／無獎勵／舊規則）互不影響；開關關閉的站別＝舊規則；內部函式不對外；正式站（Google＋訪客同規則）。
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.231.0', PROD = 'prod.231.0'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const ep0 = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1, ep = typeof ep0 === 'number' ? ep0 : 1
const mk = async (name, role, guest, noHell) => {
    const u = guest ? await anon() : await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ ep }), p_rev: 0 })
    await setSave(u, mkSave({ name, cls: 'knight', ep }))
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role || 'tester'])
    if (!noHell) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1), ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
const back = (room, s) => db.query(`update public.raid_rooms set started_at = now() - make_interval(secs => $2) where id = $1`, [room, s])
// 本週已用次數（env：beta／prod）
const used = (u, free, paid, env = 'beta') => db.query(`insert into public.raid_week (user_id, env, wk, free, paid) values ($1, $4, public._raid_wk(), $2, $3) on conflict (user_id, env, wk) do update set free = $2, paid = $3`, [u, free, paid, env])
const tdia = (u, v) => db.query(`insert into public.soul_tdia (user_id, n) values ($1, $2) on conflict (user_id) do update set n = $2`, [u, v])
const tdiaOf = async (u) => +((await one(`select n from public.soul_tdia where user_id = $1`, [u]))?.n ?? 0)
const wk = async (u, env = 'beta') => (await one(`select free, paid, spent from public.raid_week where user_id = $1 and env = $2 and wk = public._raid_wk()`, [u, env])) || { free: 0, paid: 0, spent: 0 }
const win = (u, room, slots, cl = BETA, rev = 0) => call(u, 'raid_end', { p_room: room, p_res: 'win', p_t: 200, p_act: slots, p_rev: rev }, cl)
const leaveAll = async (us, cl = BETA) => { for (const u of us) await call(u, 'raid_set', { p_op: 'leave' }, cl) }

const A = await mk('na'), B = await mk('nb'), C = await mk('nc'), D = await mk('nd'), G = await mk('ng', 'tester', true), NH = await mk('nh', 'tester', false, true)
await used(B, 5, 5); await used(G, 5, 5) // B、G（訪客）：本週 10 次全用完
await used(C, 5, 0); await tdia(C, 1000) // C：免費用完、有鑽石，會選擇追加
await used(D, 5, 0); await tdia(D, 1000) // D：免費用完、有鑽石，不選擇追加

// ── 1. 開關與狀態 ──
let r = await call(B, 'raid_state')
ok(r.ok && r.cfg.norw === true && r.week.left === 0 && r.week.cost === null, 'Beta 測試玩家：無獎勵參與開啟、本週次數 0', { norw: r.cfg.norw, week: r.week })
ok((await one(`select v -> 'norw' -> 'on' j from public.game_config where k = 'raid'`)).j.prod === 'off', '預設設定：正式站 off（正式站規則不變）')
r = await rpc(A, '_raid_norw', { p_uid: A }); ok(r.status === 404, '內部函式 _raid_norw 不對外', r.status)
r = await rpc(A, '_raid_rw', { p_uid: A, p_pay: true }); ok(r.status === 404, '內部函式 _raid_rw 不對外', r.status)
r = await db.query(`select has_function_privilege('authenticated', 'public._raid_rw(uuid, boolean)', 'execute') a, has_function_privilege('anon', 'public.raid_match(text, boolean)', 'execute') b, has_function_privilege('authenticated', 'public.raid_match(text, boolean)', 'execute') c, to_regprocedure('public.raid_match(text)') d`)
ok(!r.rows[0].a && !r.rows[0].b && r.rows[0].c && r.rows[0].d === null, '權限：內部函式與未登入都不能用；raid_match 只剩新版（舊用戶端只送 p_boss 也能呼叫）', r.rows[0])

// ── 2. 參與資格：次數用完照樣能組隊、匹配、開戰；解鎖門檻不變 ──
r = await call(NH, 'raid_match', { p_boss: 'gobking' }); ok(r.reason === 'need', '解鎖門檻不變：沒通關地獄仍然不能匹配', r)
r = await call(B, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room && r.room.auto && r.room.mem[0].w === 'none', '次數用完：可以隨機匹配，狀態顯示無獎勵（w none）', r.room && r.room.mem)
r = await call(G, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room.mem.length === 2 && r.room.mem.every((m) => m.w === 'none'), '訪客帳號同規則：配進同一個房間', r.room && r.room.mem)
await leaveAll([B, G])
r = await call(B, 'raid_create', { p_boss: 'gobking', p_pub: false }); ok(r.ok && r.room.lead && r.room.mem[0].w === 'none' && r.room.mem[0].pay === false, '次數用完：可以建立隊伍（當隊長）', r.room && r.room.mem)
const room1 = r.room.id, code1 = r.room.code
r = await call(A, 'raid_join', { p_room: null, p_code: code1 }); ok(r.ok && r.room.mem[1].w === 'free', '有免費次數的人用代碼加入：w free', r.room && r.room.mem)
await call(A, 'raid_set', { p_op: 'ready' })
r = await call(B, 'raid_invite', { p_name: 'nc' }); ok(r.ok, '無獎勵的隊長可以邀請')
r = await call(C, 'raid_state'); r = await call(C, 'raid_inv', { p_id: r.inv[0].id, p_yes: true }); ok(r.ok && r.room.mem.length === 3, '接受邀請加入')
const cm = r.room.mem.find((m) => m.me); ok(cm.w === 'none' && cm.pay === false, '免費用完但沒選擇追加：預設無獎勵（不會自動扣鑽石）', cm)
r = await call(C, 'raid_set', { p_op: 'pay' }); ok(r.ok && r.room.mem.find((m) => m.me).w === 'paid' && r.room.mem.find((m) => m.me).pay === true, 'C 自己選擇用鑽石追加：w paid', r.room.mem)
r = await call(A, 'raid_state'); ok(r.room.mem.find((m) => m.n === 'nc').w === 'paid' && r.room.mem.find((m) => m.n === 'nc').pay == null, '隊友看得到 C 的獎勵狀態，但看不到他的選擇細節（pay 只給本人）', r.room.mem)
await call(C, 'raid_set', { p_op: 'ready' })
r = await call(D, 'raid_join', { p_room: null, p_code: code1 }); await call(D, 'raid_set', { p_op: 'ready' })
ok(r.ok && r.room.mem.length === 4 && r.room.mem.find((m) => m.me).w === 'none', 'D 加入（有鑽石但沒選擇追加）：w none', r.room.mem)
const t0 = { C: await tdiaOf(C), D: await tdiaOf(D) }
r = await call(B, 'raid_start'); ok(r.ok && r.room.state === 'run' && r.room.mem.length === 4, '無獎勵的隊長開戰：不被次數擋下', r)
ok(JSON.stringify(r.room.mem.map((m) => m.w)) === JSON.stringify(['none', 'free', 'paid', 'none']), '開戰當下記下獎勵資格：B none、A free、C paid、D none', r.room.mem.map((m) => [m.n, m.w]))
r = await db.query(`select m.user_id, m.rw, m.rwc from public.raid_members m where m.room = $1 order by m.slot`, [room1])
ok(r.rows.map((x) => x.rw).join() === 'none,free,paid,none' && +r.rows[2].rwc === 200 && r.rows[0].rwc === null, '伺服器紀錄：raid_members.rw／rwc（C 的追加價格 200）', r.rows)
ok(await tdiaOf(C) === t0.C && await tdiaOf(D) === t0.D, '開戰時不扣鑽石（成功才扣）')

// ── 3. 開戰後獎勵資格不變：改選擇、斷線重連、重新整理都不會變 ──
r = await call(D, 'raid_set', { p_op: 'pay' }); ok(r.reason === 'busy', '開戰後不能改追加選擇', r)
r = await call(C, 'raid_state'); ok(r.room.state === 'run' && r.room.mem.find((m) => m.me).w === 'paid', '重新整理／斷線重連後讀到的還是開戰時的資格', r.room && r.room.mem)
await used(B, 0, 0) // 戰鬥中 B 的本週紀錄被清掉（例如週重置）：這一場仍是開戰時決定的無獎勵
r = await call(D, 'raid_state'); ok(r.room.mem.find((m) => m.n === 'nb').w === 'none', '戰鬥中次數變化：顯示仍是開戰時的資格')

// ── 4. 混合隊伍結算 ──
await back(room1, 200)
const sB0 = await getSave(B), wB0 = await wk(B), wA0 = await wk(A), wC0 = await wk(C), wD0 = await wk(D)
r = await win(B, room1, [0, 1, 2, 3]); ok(r.ok && r.wait, '4 人：第 1 票等待（無獎勵的人的票照樣算）', r)
r = await win(D, room1, [0, 1, 2, 3]); ok(r.ok && r.wait, '第 2 票等待', r)
const rA = await win(A, room1, [0, 1, 2, 3])
ok(rA.ok && rA.win && !rA.norw && Array.isArray(rA.bag) && rA.bag.length >= 1 && rA.cost === 0 && rA.week.fu === wA0.free + 1, 'A（免費）：通關有獎勵（金幣袋至少一樣）、扣 1 次免費', rA)
const rB = await call(B, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: 0 })
ok(rB.ok && rB.win && rB.norw && rB.items.length === 0 && !rB.bag && !rB.cost, 'B（無獎勵）：挑戰成功、沒有戰利品與金幣袋（重送拿到同一份）', rB)
const wB1 = await wk(B); ok(wB1.free === wB0.free && wB1.paid === wB0.paid && +wB1.spent === +wB0.spent, 'B：不扣次數', [wB0, wB1])
const sB1 = await getSave(B); ok(sB1.rev === sB0.rev && JSON.stringify(sB1.data) === JSON.stringify(sB0.data), 'B：存檔完全沒動')
const rC = await win(C, room1, [0, 1, 2, 3])
ok(rC.ok && rC.win && !rC.norw && rC.cost === 200 && rC.cur === 'tdia' && rC.week.pu === wC0.paid + 1 && await tdiaOf(C) === t0.C - 200, 'C（自己選擇追加）：有獎勵、扣 200 測試鑽石、扣 1 次追加', rC)
const rD = await call(D, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: 0 })
ok(rD.ok && rD.win && rD.norw && rD.items.length === 0 && await tdiaOf(D) === t0.D, 'D（有鑽石但沒選擇追加）：無獎勵、一顆鑽石都沒扣', rD)
const wD1 = await wk(D); ok(wD1.free === wD0.free && wD1.paid === wD0.paid, 'D：不扣次數', [wD0, wD1])
// 重送：不重複發、不重複扣
r = await win(C, room1, [0, 1, 2, 3]); ok(r.dup && r.cost === 200 && await tdiaOf(C) === t0.C - 200 && (await wk(C)).paid === wC0.paid + 1, '重送結算：C 不重複扣鑽石、不重複扣次數', r)
r = await win(B, room1, [0, 1, 2, 3]); ok(r.dup && r.norw && r.items.length === 0, '重送結算：B 還是無獎勵', r)
r = await win(A, room1, [0, 1, 2, 3]); ok(r.dup && JSON.stringify(r.bag) === JSON.stringify(rA.bag) && (await wk(A)).free === wA0.free + 1, '重送結算：A 同一份獎勵、不重複扣次數', r)
r = await one(`select count(*)::int c, count(*) filter (where detail ->> 'rw' = 'paid')::int p from public.audit_log where action = 'raid_end' and detail ->> 'room' = $1`, [room1])
ok(r.c === 2 && r.p === 1, '結算紀錄只有實際發獎的 2 人（A、C），並記下獎勵資格', r)
r = await call(B, 'raid_state'); ok(r.room === null, '結算後離開房間')

// ── 5. 失敗、隊長離開（主控交接）、斷線 ──
const fight = async (lead, mates, pay = {}) => {
    let q = await call(lead, 'raid_create', { p_boss: 'gobking', p_pub: false }); const id = q.room.id, cd = q.room.code
    if (pay[lead]) await call(lead, 'raid_set', { p_op: 'pay' })
    for (const u of mates) { await call(u, 'raid_join', { p_room: null, p_code: cd }); if (pay[u]) await call(u, 'raid_set', { p_op: 'pay' }); await call(u, 'raid_set', { p_op: 'ready' }) }
    q = await call(lead, 'raid_start'); if (!q.ok) throw new Error('start ' + JSON.stringify(q)); await back(id, 200); return id
}
let rm = await fight(B, [A])
r = await call(B, 'raid_end', { p_room: rm, p_res: 'fail', p_t: 480, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win === false, '無獎勵的人回報失敗：房間判定失敗（2 人過半）', r)
r = await call(A, 'raid_end', { p_room: rm, p_res: 'fail', p_t: 480, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win === false && (await wk(A)).free === wA0.free + 1, '失敗：A 不扣次數', r)
// 隊長（無獎勵）戰鬥中離開：其他人的資格與獎勵不受影響
const wA1 = await wk(A)
rm = await fight(B, [A, C], { [C]: true })
r = await call(B, 'raid_set', { p_op: 'leave' }); ok(r.ok, '無獎勵的隊長戰鬥中離開')
r = await call(A, 'raid_state'); ok(r.room && r.room.state === 'run' && r.room.mem.find((m) => m.n === 'nc').w === 'paid' && r.room.mem.find((m) => m.me).w === 'free', '隊長換人後，隊員的獎勵資格不變', r.room && r.room.mem)
r = await win(A, rm, [1, 2]); ok(r.wait, '剩 2 人：1 票等')
const tC1 = await tdiaOf(C)
r = await win(C, rm, [1, 2]); ok(r.ok && r.win && r.cost === 200 && await tdiaOf(C) === tC1 - 200, 'C：照開戰時的追加資格結算', r)
r = await win(A, rm, [1, 2]); ok(r.ok && r.win && !r.norw && r.week.fu === wA1.free + 1, 'A：照開戰時的免費資格結算', r)
r = await win(B, rm, [0, 1, 2]); ok(r.reason === 'left', '離開的人不能結算', r)

// ── 6. 開戰時的資格不會被結算時的變化改寫 ──
// 6a. 開戰時用免費次數，結算前免費次數被用完：不會自動改扣鑽石
await used(A, 4, 0); await tdia(A, 1000)
rm = await fight(A, [B])
await used(A, 5, 0)
r = await win(A, rm, [0, 1]); r = await win(B, rm, [0, 1]); r = await win(A, rm, [0, 1])
ok(r.ok && r.win && r.quota && !r.cost && await tdiaOf(A) === 1000, '開戰時是免費資格：結算時免費次數不夠也不會自動扣鑽石（沒有獎勵、不扣）', r)
// 6b. 開戰時是無獎勵，結算前有了次數（例如週重置）：仍是無獎勵
await used(B, 5, 5)
rm = await fight(B, [A])
await used(B, 0, 0)
r = await win(B, rm, [0, 1]); r = await win(A, rm, [0, 1]); r = await win(B, rm, [0, 1])
ok(r.ok && r.win && r.norw && (await wk(B)).free === 0, '開戰時是無獎勵：結算時有了次數也不會補發、不扣次數', r)
// 6c. 選擇追加但開戰時付不起：自動變成無獎勵（不會開戰後才扣）
await used(D, 5, 0); await tdia(D, 100)
rm = await fight(D, [A], { [D]: true })
r = await call(A, 'raid_state'); ok(r.room.mem.find((m) => m.n === 'nd').w === 'none', '選擇追加但鑽石不夠：開戰時判定為無獎勵', r.room.mem)
await tdia(D, 1000)
r = await win(D, rm, [0, 1]); r = await win(A, rm, [0, 1]); r = await win(D, rm, [0, 1])
ok(r.ok && r.norw && await tdiaOf(D) === 1000, '開戰後補足鑽石也不會改成有獎勵、不扣鑽石', r)
// 6d. 追加資格：開戰後鑽石被花掉 → 沒有獎勵、不扣、不變負數（原規則）
await used(C, 5, 1); await tdia(C, 1000)
rm = await fight(C, [A], { [C]: true })
await tdia(C, 5)
r = await win(C, rm, [0, 1]); r = await win(A, rm, [0, 1]); r = await win(C, rm, [0, 1])
ok(r.ok && r.nodia && r.items.length === 0 && await tdiaOf(C) === 5 && (await wk(C)).paid === 1, '追加資格但開戰後鑽石被花掉：沒有獎勵、不扣、不變負數', r)

// ── 7. 隨機匹配時一起送出追加選擇 ──
await leaveAll([A, B, C, D, G]); await used(C, 5, 0); await tdia(C, 1000)
r = await call(C, 'raid_match', { p_boss: 'gobking', p_pay: true }); ok(r.ok && r.room.auto && r.room.mem[0].w === 'paid' && r.room.mem[0].pay === true, '匹配時選擇追加：w paid', r.room && r.room.mem)
r = await call(C, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room.mem[0].w === 'none', '重按匹配（沒有選擇追加）：改回無獎勵', r.room && r.room.mem)
r = await call(C, 'raid_set', { p_op: 'pay' }); ok(r.ok && r.room.mem[0].w === 'paid', '匹配房間裡也能切換追加選擇', r.room && r.room.mem)
r = await call(C, 'raid_set', { p_op: 'nopay' }); ok(r.ok && r.room.mem[0].w === 'none', '取消追加選擇', r.room && r.room.mem)
await call(C, 'raid_set', { p_op: 'leave' })
r = await call(C, 'raid_match', { p_boss: 'gobking', p_pay: true }); await call(C, 'raid_set', { p_op: 'leave' })
r = await call(C, 'raid_create', { p_boss: 'gobking', p_pub: false }); ok(r.ok && r.room.mem[0].pay === false, '重新入隊時追加選擇歸零（每一場都要自己選）', r.room.mem)
await call(C, 'raid_set', { p_op: 'leave' })

// ── 8. 開關關閉的玩家＝舊規則；同一隊可以混合 ──
// Beta 開放給一般玩家（role player），但無獎勵參與只開給測試玩家：P 走舊規則
await db.query(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"all"') where k = 'raid'`)
const P = await mk('np', 'player')
r = await call(P, 'raid_state'); ok(r.ok && r.cfg.norw === false, '開關沒開給這位玩家：cfg.norw false（舊規則）', r.cfg)
await used(P, 5, 5)
r = await call(P, 'raid_match', { p_boss: 'gobking' }); ok(r.reason === 'quota', '舊規則：次數用完不能匹配', r)
r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: false }); const room8 = r.room.id
r = await call(P, 'raid_join', { p_room: null, p_code: r.room.code }); await call(P, 'raid_set', { p_op: 'ready' })
ok(r.ok && r.room.mem.find((m) => m.me).w === null, '舊規則的玩家：獎勵狀態 null（用戶端顯示舊介面）', r.room.mem)
r = await call(A, 'raid_start'); ok(r.reason === 'quota' && r.who === 'np', '舊規則的隊員次數用完：照舊擋下開戰並指出是誰', r)
// 舊規則：免費用完、有鑽石 → 用完免費後自動扣追加（原本的行為）
await used(P, 5, 0); await tdia(P, 500); await used(A, 0, 0)
r = await call(A, 'raid_start'); ok(r.ok, '舊規則隊員付得起追加：可以開戰'); await back(room8, 200)
r = await one(`select rw from public.raid_members where room = $1 and user_id = $2`, [room8, P]); ok(r.rw === null, '舊規則隊員的 rw 是 null', r)
r = await win(A, room8, [0, 1]); r = await win(P, room8, [0, 1])
ok(r.ok && r.win && r.cost === 200 && await tdiaOf(P) === 300, '舊規則：通關後照舊自動扣追加鑽石（行為與修改前相同）', r)
r = await win(A, room8, [0, 1]); ok(r.ok && r.win && !r.norw && r.cost === 0, '同隊的新規則玩家照常領自己的獎勵', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"') where k = 'raid'`)

// ── 9. 正式站：預設 off＝舊規則；開啟後（將來由經營者決定）存檔鑽石只在自己選擇時扣 ──
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'raid'`)
const Q1 = await mk('nq', 'player'), Q2 = await mk('nr', 'player', true)
await used(Q1, 5, 5, 'prod')
r = await call(Q1, 'raid_state', {}, PROD); ok(r.ok && r.env === 'prod' && r.cfg.norw === false, '正式站預設：無獎勵參與關閉', r.cfg)
r = await call(Q1, 'raid_match', { p_boss: 'gobking' }, PROD); ok(r.reason === 'quota', '正式站預設：次數用完照舊不能匹配（與修改前相同）', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{norw,on,prod}', '"all"') where k = 'raid'`)
r = await call(Q1, 'raid_state', {}, PROD); ok(r.cfg.norw === true, '正式站開啟後（Google 帳號）：cfg.norw true')
r = await call(Q2, 'raid_state', {}, PROD); ok(r.cfg.norw === true, '正式站開啟後（訪客帳號）：同規則')
await used(Q2, 5, 0, 'prod'); { const s = await getSave(Q2); await setSave(Q2, { ...s.data, dia: 500 }) }
r = await call(Q1, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD); const pr = r.room.id
r = await call(Q2, 'raid_join', { p_room: null, p_code: r.room.code }, PROD); await call(Q2, 'raid_set', { p_op: 'ready' }, PROD)
ok(r.room.mem.find((m) => m.me).w === 'none', '正式站：有 500 鑽但沒選擇追加 → 無獎勵（不自動扣存檔鑽石）', r.room.mem)
r = await call(Q1, 'raid_start', {}, PROD); ok(r.ok, '正式站：次數用完的隊長可以開戰'); await back(pr, 200)
const s1 = await getSave(Q1), s2 = await getSave(Q2)
r = await win(Q1, pr, [0, 1], PROD, s1.rev); ok(r.wait, '正式站：等隊友')
r = await win(Q2, pr, [0, 1], PROD, s2.rev); ok(r.ok && r.norw && (await getSave(Q2)).data.dia === 500 && (await getSave(Q2)).rev === s2.rev, '正式站無獎勵：存檔鑽石不變、存檔不寫入', r)
r = await win(Q1, pr, [0, 1], PROD, s1.rev); ok(r.ok && r.norw && (await getSave(Q1)).rev === s1.rev, '正式站無獎勵（次數用完）：存檔不寫入', r)
// 正式站：自己選擇追加 → 扣存檔鑽石
r = await call(Q2, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD); const pr2 = r.room.id
await call(Q2, 'raid_set', { p_op: 'pay' }, PROD)
await call(Q1, 'raid_join', { p_room: null, p_code: r.room.code }, PROD); await call(Q1, 'raid_set', { p_op: 'ready' }, PROD)
r = await call(Q2, 'raid_start', {}, PROD); ok(r.ok && r.room.mem.find((m) => m.me).w === 'paid', '正式站：自己選擇追加 → paid'); await back(pr2, 200)
await win(Q1, pr2, [0, 1], PROD, (await getSave(Q1)).rev)
const s2b = await getSave(Q2)
r = await win(Q2, pr2, [0, 1], PROD, s2b.rev); ok(r.ok && r.win && r.cost === 200 && r.cur === 'dia' && r.data.dia === 300, '正式站：通關才扣存檔鑽石 200', r)
r = await win(Q2, pr2, [0, 1], PROD, s2b.rev + 1); ok(r.dup && (await getSave(Q2)).data.dia === 300, '正式站重送：不重複扣', r)
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{norw,on,prod}', '"off"'), '{on,prod}', '"off"') where k = 'raid'`)

console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 項失敗` : ''}`)
process.exit(fails ? 1 : 0)
