// 開服設定 cfg-g.sql（活動關閉、世界 BOSS 關閉、NPC 競技場下架）與封測 PVP 匯出。PGlite，只在記憶體，不連任何線上服務。node tools/test-p0-g-cfg.mjs
import { boot } from './pg-mock.mjs'
import { verify as judge, P, unpackRep } from './pvp/pvp-verify.mjs'
import { parse, build, write, verify } from './pvp/export-cbt.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 500)) }
const PROD = 'prod.378.1', rd = (f) => fs.readFileSync(new URL('../supabase/launch/' + f, import.meta.url), 'utf8'), lf = (s) => s.replace(/\r\n/g, '\n')
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], qa = async (s, a = []) => (await db.query(s, a)).rows
const raw = async (s, a = []) => (await db.query(s, a)).rows.map((r) => r.x ?? r)
const call = async (U, fn, a = {}, ch = PROD) => { const r = await rpc(U.u, fn, a, ch, U.sid, U.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const cfg = (k, o) => db.query(`insert into public.game_config (k, v) values ($1, $2::jsonb) on conflict (k) do update set v = game_config.v || excluded.v`, [k, JSON.stringify(o)])
const val = async (k) => (await q1(`select v from public.game_config where k = $1`, [k]) || {}).v
const fail = async (sql) => { try { await db.exec(sql); return '' } catch (e) { try { await db.exec('rollback') } catch (_) { } return String(e.message) } }
const APPLY = lf(rd('cfg-g.sql')), BACK = lf(rd('cfg-g-rollback.sql')), CHECK = lf(rd('cfg-g-check.sql'))
const check = async () => (await db.exec(CHECK)).find((r) => r.rows && r.rows.length && 'item' in r.rows[0]).rows
let k = 0
const mk = async (cls) => { const U = { u: await user(`arena${++k}@secret-mail.tw`), sid: crypto.randomUUID(), ctx: 'devaaaaa.tabaaaaa.ldaaaaa' + k, name: '勇者阿' + k }; await rpc(U.u, 'account_bootstrap', {}, PROD, U.sid, U.ctx); await db.query(`update public.profiles set name = $2 where id = $1`, [U.u, U.name]); await rpc(U.u, 'save_put', { p_data: { ep: 1, gold: 1000, dia: 0, cls, bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {} }, p_rev: 0 }, PROD, U.sid, U.ctx); return U }
const key = async (t, pre, h) => { const v = pre + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.${t} (label, hash, env) values ('t', sha256(convert_to($1, 'UTF8')), 'prod')`, [v]); return async (what, arg = {}) => (await rpc(null, h[0], { p_what: what, p_arg: arg }, null, null, null, { [h[1]]: v })).body }

// ── 封測當時的樣子：活動、世界 BOSS、競技場、擺攤都開著
await cfg('seat', { on: { prod: 'off', beta: 'off' } }); await cfg('spec', { key: 'test-spec-key-0123456789' }); await cfg('titles', { on: { prod: 'all', beta: 'tester' } })
await cfg('xmas', { on: { prod: 'all', beta: 'tester' }, t0: '2020-01-01T00:00:00+08:00', t1: '2099-01-01T00:00:00+08:00', t2: '2099-01-02T00:00:00+08:00' })
await cfg('wb', { on: { prod: 'all', beta: 'tester' } }); await cfg('pvp', { on: { prod: 'all', beta: 'tester' }, day: 100 }); await cfg('stall', { on: { prod: 'all', beta: 'tester' } })
await db.query(`update public.game_config set v = v || '{"cv":{"prod":0,"beta":0}}' where k = 'pvp'`)
const T = []; for (const c of ['knight', 'mage', 'archer', 'samurai', 'knight']) T.push(await mk(c))
for (const U of T) await call(U, 'pvp_state')
const SV = await key('pvp_keys', 'olp_', ['pvp_svc', 'x-ol-pvp-key']), WB = await key('wb_keys', 'olw_', ['wb_svc', 'x-ol-wb-key'])
const start = async (U) => { const s = await call(U, 'pvp_state'), c = (s.tg || [])[0]; if (!c) throw new Error(JSON.stringify(s)); const s2 = await call(U, 'pvp_start', { p_name: c.n, p_key: 'k' + crypto.randomBytes(8).toString('hex') }); if (!s2.ok) throw new Error(JSON.stringify(s2)); return s2 }
const inputs = () => { const a = []; for (let i = 0; i < 300; i++) { const c = Math.floor(Math.random() * 17); for (let j = 0; j < 6; j++) a.push(c) } return a }
const fight = async (U, { claim } = {}) => {
    const s = await start(U), inp = P.encInp(inputs()); const b = await call(U, 'pvp_submit', { p_id: s.id, p_inp: inp, p_claim: claim || {} }); if (!b.ok) throw new Error(JSON.stringify(b))
    const v = judge({ init: s.init, seed: s.seed, inp, el: 9999 }); const d = await SV('done', { id: s.id, res: v.res, rep: v.rep, bad: v.bad }); if (!d.ok) throw new Error(JSON.stringify(d)); return { s, v }
}

// ── 一、封測 PVP 匯出
const SQL = lf(fs.readFileSync(new URL('./pvp/export-cbt.sql', import.meta.url), 'utf8'))
const dump = async (label) => { const out = []; for (const r of await db.exec(SQL)) for (const x of r.rows || []) { const v = Object.values(x)[0]; out.push(typeof v === 'string' ? v : JSON.stringify(v)) } return parse(out.join('\n'), label) }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olpvpx-')), out1 = path.join(dir, 'a')
{
    ok(!/\b(insert|update|delete|alter|create|drop|truncate|grant)\b/i.test(SQL.replace(/--.*$/gm, '')) && /read only/.test(SQL), '匯出 SQL：唯讀交易、沒有任何寫入的語句')
    await fight(T[4]); await fight(T[3]); const S1 = await dump('來源 1')
    // 前兩場的配置與回放已經清掉（24 小時），之後又打了兩場、其中一場留有操作紀錄
    await db.query(`update public.pvp_battles set init = null, inp = null`); await db.query(`delete from public.pvp_replays`)
    await fight(T[2]); const F = await fight(T[4]); await db.query(`update public.pvp_battles set inp = $2, res = $3::jsonb where id = $1`, [F.s.id, P.encInp([1, 2, 3]), JSON.stringify(F.v.res)])
    const S2 = await dump('來源 2'); ok(S1.battle.length === 2 && S2.battle.length === 4 && S2.battle.filter((b) => b.init).length === 2, '準備：較舊的來源 2 場有配置、較新的來源 4 場只剩 2 場有配置')
    const one = build([S2]), r = build([S2, S1]); ok(one.manifest.coverage.init === 2 && r.manifest.counts.battles === 4 && r.manifest.coverage.init === 4 && r.manifest.coverage.replay === 4 && r.manifest.missing_init === 0, '合併兩個來源：4 場的配置與回放都齊了', r.manifest.coverage)
    const bad = write(out1, r); ok(!bad.length && verify(out1).length === 0, '寫出後重新核對：校驗碼與筆數正確', bad)
    const all = fs.readdirSync(out1), txt = all.filter((f) => !/\.js$|^replays/.test(f)).map((f) => fs.readFileSync(path.join(out1, f), 'utf8')).join('\n') + fs.readFileSync(path.join(out1, 'replays.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.stringify(unpackRep(JSON.parse(l).data))).join('\n')
    ok(!T.some((U) => txt.includes(U.u) || txt.includes(U.name)) && !txt.includes('secret-mail') && !S2.battle.some((b) => txt.includes(b.id)), '去識別化：沒有帳號編號、名稱、信箱、原本的戰鬥編號', all)
    const rows = fs.readFileSync(path.join(out1, 'battles.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    ok(rows.every((b) => b.init.a.p === b.a && b.init.d.p === b.d && b.init.a.c === b.ac && b.init.a.eq && b.init.a.job && b.init.bal && b.res.s > 0 && b.dmg.a >= 0 && b.dmg.d >= 0 && typeof b.win === 'boolean'), '每場都有雙方配置、裝備、職業、結果、時間、傷害', rows[0].dmg)
    const reps = fs.readFileSync(path.join(out1, 'replays.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); ok(reps.length === 4 && reps.every((x) => P.checkReplay(unpackRep(x.data)) === ''), '回放：遊戲的回放格式檢查通過（可以直接播放）')
    ok(fs.readFileSync(path.join(out1, 'battles.csv'), 'utf8').startsWith('\ufeffid,env,'), '摘要表：試算表可以開')
    fs.appendFileSync(path.join(out1, 'battles.jsonl'), '\n'); ok(verify(out1).join().includes('battles.jsonl'), '檔案被改過：核對會發現')
    let e = ''; try { write(out1, r) } catch (x) { e = x.message } ok(e.includes('不是空的'), '不覆蓋舊的匯出')
    e = ''; try { parse([JSON.stringify(S2.meta), JSON.stringify(S2.battle[0])].join('\n'), 'x') } catch (x) { e = x.message } ok(e.includes('資料庫有 4 筆'), '讀到的筆數和資料庫不同：停止', e)
    e = ''; try { const X = JSON.parse(JSON.stringify(S2)); X.battle[3].init.extra = T[0].u; build([X]) } catch (x) { e = x.message } ok(e.includes('去識別化'), '輸出裡混進帳號編號：停止、不產生檔案', e)
    const RS = JSON.parse(JSON.stringify(S1)); const s = await start(T[4]), inp = P.encInp(inputs()), v = judge({ init: s.init, seed: s.seed, inp, el: 9999 })
    RS.battle = [{ ...RS.battle[0], id: s.id, seed: String(s.seed), init: s.init, inp, res: v.res }]; RS.replay = []; const g = build([RS]); ok(g.manifest.coverage.resim === 1 && g.manifest.coverage.resim_ok === 1 && g.manifest.coverage.replay_made === 1, '保留操作紀錄的場次：可以整場重演，結果和當時相同', g.manifest.coverage)
}
ok(fs.readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').includes('/封測資料/'), '.gitignore 已排除匯出資料夾')

// ── 二、套用 cfg-g.sql
ok((await fail(APPLY)).includes('這不是公開測試服') && (await val('pvp')).on.prod === 'all' && !(await val('cfg_g_prev')), '不是公開測試服的資料庫：停下來、什麼都不改')
await cfg('env_name', '').catch(() => { }); await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`)
const before = Object.fromEntries(await Promise.all(['xmas', 'wb', 'pvp', 'stall', 'cbtrw'].map(async (x) => [x, await val(x)])))
const t = await q1(`select extract(dow from x)::int d, extract(hour from x)::int h, extract(minute from x)::int m from (select (now() + interval '5 minutes') at time zone 'Asia/Taipei' x) y`)
await cfg('wb', { dow: t.d, hh: t.h, mm: t.m }); { const s = await WB('sched'); ok(s.ev && s.ev.kind === 'weekly', '（對照）世界 BOSS 開著：開場前自動建立每週場', s.ev && s.ev.kind) }
await db.query(`delete from public.pvp_weeks`) // 上一週還沒結算的情形
const open1 = (await qa(`select id from public.pvp_battles where st in ('open', 'sub')`)).length
await db.exec(APPLY); const once = JSON.stringify(await qa(`select k, v from public.game_config where k in ('xmas','wb','pvp','stall','cbtrw','cfg_g_prev') order by k`)); await db.exec(APPLY)
ok(JSON.stringify(await qa(`select k, v from public.game_config where k in ('xmas','wb','pvp','stall','cbtrw','cfg_g_prev') order by k`)) === once, '套兩次結果相同')
{
    const c = await check(), b = c.filter((r) => r.ok === false).map((r) => r.n); ok(b.join() === '11,12', '檢查 SQL：除了「還沒重置」「沒有名單」以外全部通過', c.filter((r) => r.n < 90).map((r) => [r.n, r.ok, r.now]))
    await db.query(`insert into public.cbt_roster (user_id, email, google, role, days, frozen_at) values (gen_random_uuid(), 'z@z.tw', true, 'player', 1, now())`).catch(async () => db.query(`insert into public.cbt_roster (user_id, email, google, role, days) values (gen_random_uuid(), 'z@z.tw', true, 'player', 1)`))
    await db.query(`update public.game_config set v = '2' where k = 'epoch'`); const c2 = await check(); ok(c2.every((r) => r.ok !== false), '重置後、名單在：檢查全部通過'); await db.query(`update public.game_config set v = '1' where k = 'epoch'`)
}
// 世界 BOSS：把每週時間設成現在，也不會自動開
{
    ok((await qa(`select 1 from public.wb_events where env = 'prod' and state in ('sched', 'open', 'run')`)).length === 0, '世界 BOSS：已建立、還沒開始的場次作廢')
    await db.query(`delete from public.wb_events where env = 'prod'`); const s = await WB('sched'); ok(s.ok && s.ev === null && (await qa(`select 1 from public.wb_events`)).length === 0, '到了每週的時間（1/3 20:00 的情形）：服務詢問不會建立場次', s.ev)
    await db.query(`insert into public.wb_events (env, kind, t0, cfg) values ('prod', 'weekly', now() + interval '2 minutes', '{}')`); const s2 = await WB('sched'); ok(s2.ev === null && (await q1(`select state from public.wb_events`)).state === 'void', '就算有殘留的排程：作廢、不交給服務')
    const i = await call(T[0], 'wb_info'); ok(i.on === false && !i.ev && !i.next, '玩家查詢：關閉、沒有下一場時間（預告、天色、通知都不會出現）', { on: i.on, next: i.next }); const j = await call(T[0], 'wb_join'); ok(j.ok === false, '不能進場', j)
}
// 競技場
{
    ok((await qa(`select 1 from public.pvp_battles where flag = 'closed' and st = 'void'`)).length === open1, '進行中的戰鬥作廢', open1)
    const s = await call(T[0], 'pvp_state'); ok(s.on === false || s.ok === false, '玩家查詢：關閉', s)
    const rs = [['pvp_start', { p_name: T[1].name, p_key: 'abcdefgh1' }], ['pvp_board', {}], ['pvp_list', { p_kind: 'atk' }]]; for (const [f, a] of rs) { const r = await call(T[0], f, a); ok(r.ok === false && r.reason === 'off', `${f}：伺服器拒絕`, r) }
    const wk = await qa(`select wk::text, note, n from public.pvp_weeks where env = 'prod' order by wk`); ok(wk.length === 2 && wk.every((w) => w.note === 'closed'), '上一週與這一週都記為關閉（不發獎勵）', wk)
    await db.query(`delete from public.pvp_weeks where note = 'closed' and wk < public._raid_wk()`); await db.query(`insert into public.pvp_wk (env, user_id, wk, n) select 'prod', user_id, public._raid_wk() - 7, 20 from public.pvp_ladder where env = 'prod' on conflict (env, user_id, wk) do update set n = 20`)
    await db.query(`select public._pvp_tick('prod')`); await db.query(`insert into public.pvp_weeks (env, wk, n, note) values ('prod', public._raid_wk() - 7, 0, 'closed') on conflict do nothing`); ok((await qa(`select 1 from public.pvp_week_rw`)).length === 0 && (await qa(`select 1 from public.mails where sender like '競技場%'`)).length === 0, '上一週有人符合資格、定時結算跑過：關閉時沒有發出任何獎勵與信件')
    await db.query(`update public.profiles set role = 'gm' where id = $1`, [T[0].u]); const cur = (await q1(`select (public._raid_wk() - 14)::text d`)).d, g = await call(T[0], 'gm_pvp_week', { p_env: 'prod', p_wk: cur, p_dry: false }); ok(g.ok !== true, 'GM 手動結算：關閉時也不發', g); await db.query(`update public.profiles set role = 'player' where id = $1`, [T[0].u])
    ok((await q1(`select count(*)::int c from public.pvp_ladder`)).c > 0 && (await q1(`select count(*)::int c from public.pvp_battles`)).c > 0, '資料表與戰鬥紀錄保留（給之後的真人配對版本）')
    await db.query(`select public._title_grant($1, 'prod', 'pvp3', 7, '測試', 'x1')`, [T[1].u]); const tl = await call(T[1], 'title_list'); ok(tl.on && tl.own.length === 1 && (await call(T[1], 'title_wear', { p_code: 'pvp3' })).ok, '稱號收藏不受影響：看得到、可以佩戴')
    ok((await fail(`select public._arena_close('prod', true, 'CLOSE PVP')`)) === '' && (await fail(`select public._arena_close('prod', false, 'x')`)).includes('確認字串'), '重複關閉不出錯；確認字串不對就停止')
    ok((await rpc(T[0].u, '_arena_close', { p_env: 'prod', p_pay: true, p_confirm: 'CLOSE PVP' }, PROD)).status === 404, '玩家不能呼叫關閉函式')
}
// 聖誕與擺攤
{ const x = await call(T[0], 'xmas_info'); ok(x.on === false && x.pets, '聖誕活動：關閉，只剩寵物資料'); const d = await call(T[0], 'xmas_donate', { p_n: 1 }); ok(d.reason === 'off', '捐贈拒絕', d); const b = await call(T[0], 'stall_list', { p_cfg: true }); ok(b.ok && b.on === false && b.rows.length === 0, '擺攤關閉：伺服器回 on:false', b) }

// ── 三、還原
await db.exec(BACK)
{ const now = Object.fromEntries(await Promise.all(Object.keys(before).map(async (x) => [x, await val(x)]))); ok(Object.keys(before).every((x) => JSON.stringify(now[x].on) === JSON.stringify(before[x].on)) && !(await val('cfg_g_prev')), '還原檔：五個開關回到原值、備份列移除', Object.fromEntries(Object.entries(now).map(([a, b]) => [a, b.on]))) }
ok((await fail(BACK)).includes('沒有執行過'), '沒有備份時再執行還原檔：停止')
{ const r = await q1(`select public._pvp_week_settle('prod', public._raid_wk() - 7) r`); ok(r.r.ok !== true || r.r.dup, '重新開啟後：已關閉的那兩週不會補發', r.r) }

// ── 四、先結算上一週再關閉（如果創辦人要在重置前發完）
{
    await db.query(`delete from public.pvp_weeks`); await db.query(`delete from public.pvp_week_rw`); const r = (await q1(`select public._arena_close('prod', true, 'CLOSE PVP') r`)).r; ok(r.ok && r.prev === 'paid' && r.mode === 'off' && (await q1(`select count(*)::int c from public.pvp_weeks where note = 'closed'`)).c === 1, 'p_pay = true：先結算上一週、再關閉；這一週不結算', r); ok(r.r.n === 5 && r.r.dia > 0 && (await q1(`select count(*)::int c from public.mails where sender = '競技場管理員'`)).c > 0, '上一週符合資格的人收到獎勵信', r.r)
    const m = +(await q1(`select count(*)::int c from public.pvp_week_rw`)).c; await db.query(`select public._arena_close('prod', true, 'CLOSE PVP')`); ok(+(await q1(`select count(*)::int c from public.pvp_week_rw`)).c === m, '重跑：不會再發一次', m)
}
fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
