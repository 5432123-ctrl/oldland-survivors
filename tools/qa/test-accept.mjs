// 驗收帳號配置的本機測試（PGlite 記憶體）。node tools/qa/test-accept.mjs
import { boot } from '../pg-mock.mjs'
import '../../src/loot.js'
import { ACCOUNTS, build } from './presets.mjs'
import { sql } from './gen-sql.mjs'
const { db, rpc, user } = await boot(); let bad = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c || x === undefined ? '' : JSON.stringify(x).slice(0, 900)) }
const call = async (u, fn, a = {}) => (await rpc(u, fn, a, 'prod.400.0')).body, q = async (s, a = []) => (await db.query(s, a)).rows
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await db.query(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}'::jsonb where k = 'nbpack'`)
const U = {}; for (const [nm] of ACCOUNTS) { const u = await user('q' + n++ + '@x'); U[nm] = u; await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 0, name: nm, cls: 'knight' }, p_rev: 0 }); const r = await call(u, 'claim_name', { p_name: nm }); if (!r.ok) ok(false, '取名 ' + nm, r) }
const S = sql(ACCOUNTS.map((x) => build(...x))); console.log('SQL 長度', S.length)
await db.exec(S)
const B = Object.fromEntries(ACCOUNTS.map((x) => [x[0], build(...x)]))
for (const [nm, u] of Object.entries(U)) {
    const [s] = await q('select data, rev from public.saves where user_id = $1', [u]), d = s.data, b = B[nm]
    ok(Object.keys(d.eq).length === 10 && Object.entries(b.eq).every(([k, v]) => d.eq[k].u === v && d.eq[k].e === b.items.find((x) => x.u === v).e) && d.gold === 500000 && d.dia === b.give[1].n, nm + '：10 件裝備、金幣、鑽石', [d.eq, d.gold, d.dia])
    const r = await call(u, 'save_put', { p_data: d, p_rev: s.rev }); ok(r.ok && !r.fixed, nm + '：遊戲存檔不會被修正', { ...r, data: 0 })
}
const f = await q(`select kind, sev, count(*)::int n, min(detail::text) d from public._asset_check() group by 1, 2`); ok(f.every((x) => ['job_fast', 'gear_count', 'lucky'].includes(x.kind)), '資產檢查只有預期的註記（JOB 太快、紫紅裝件數）', f); console.log(f.map((x) => x.kind + ':' + x.n).join(' '))
let e = ''; try { await db.exec(S) } catch (x) { e = x.message } await db.exec('rollback').catch(() => { }); ok(/已經配置過/.test(e), '不能重複套', e)
const u = U['驗收交易乙'], [s] = await q('select rev from public.saves where user_id = $1', [u]); const r = await call(u, 'nbpack_claim', { p_stage: 5, p_pick: null, p_rev: s.rev }); ok(r.ok, '交易帳號可以領新手禮包測綁定', { ...r, data: 0 })
{ // 核對報表：花掉金幣與強化石之後差額仍是 0；直接改存檔少了金幣要看得出來
    const fs = await import('node:fs'), R = fs.readFileSync(new URL('./report.sql', import.meta.url), 'utf8'), bal = (x) => Object.values(x['資產差額（要全 0）']).every((v) => +v === 0); let rep = await q(R)
    ok(rep.length === ACCOUNTS.length && rep.every(bal), '核對報表：全部差額 0（交易乙已領 10 顆強化石）', rep.filter((x) => !bal(x)))
    const v = U['驗收初期藍裝'], [z] = await q('select data, rev from public.saves where user_id = $1', [v]), g = z.data.bag.find((o) => o && o.e != null && /_sword|_staff|_body/.test(o.k)), en = await call(v, 'enhance_item', { p_uid: g.u, p_rev: z.rev })
    rep = await q(R); const me = rep.find((x) => x['帳號'] === '驗收初期藍裝'); ok(+me['現在持有']['金幣'] < 500000 && bal(me), '強化一次之後差額仍是 0，來源有列出', [en.reason || en.code, me])
    const [n0] = await q('select count(*)::int n from public.res_log'); await q('select public._res_roll()'); const [n1] = await q('select count(*)::int n from public.res_log'); rep = await q(R); ok(n1.n < n0.n && rep.every(bal), '逐筆紀錄併入每日彙總之後差額仍是 0', [n0.n, n1.n, rep.filter((x) => !bal(x))])
}
await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`); e = ''; try { await db.exec(S) } catch (x) { e = x.message } ok(/公開測試服/.test(e), '公開服資料庫會停下', e)
console.log(bad ? `失敗 ${bad}` : '全部通過'); process.exit(bad ? 1 : 0)
