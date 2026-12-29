// 開服第 3、7、14 天的副本金幣檢查 supabase/launch/econ-watch-readonly.sql、經濟健康檢查 audit-econ-readonly.sql：跑得動、數字對、不混到 GM／測試頻道、不寫資料。node tools/test-econ-watch.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import crypto from 'node:crypto'
const { db, user, rpc } = await boot(); let n = 0, fail = 0
const ok = (c, m, x) => { n++; if (!c) fail++; console.log(`${c ? '✓' : '✗'} ${m}`, c || x === undefined ? '' : JSON.stringify(x).slice(0, 600)) }
const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const rep = async (f) => JSON.parse((await db.exec(rd(f))).find((r) => r.rows && r.rows[0] && 'report' in r.rows[0]).rows[0].report)
const U = []; for (let i = 0; i < 4; i++) { const u = await user(`e${i}@x.test`); await db.query(`insert into public.profiles (id) values ($1) on conflict do nothing`, [u]); await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, '玩家' + i, i === 3 ? 'gm' : 'player']); U.push(u) }
for (const [i, g, d] of [[0, 1000, 50], [1, 3000, 10], [2, 9000, 0], [3, 9e6, 9e6]]) await db.query(`insert into public.saves (user_id, data, rev) values ($1, $2::jsonb, 1) on conflict (user_id) do update set data = excluded.data`, [U[i], JSON.stringify({ ep: 1, gold: g, dia: d })])
const obs = async (u, o) => { const id = crypto.randomUUID(), x = { dg: 'forge', df: 2, s: 1800, g: 20000, c: 2000, p: 4000, l: 1, out: 'win', ago: 1, env: 'prod', role: u === U[3] ? 'gm' : 'player', ...o }
    await db.query(`insert into public.run_obs (run, user_id, env, role, dungeon, diff, cls, started_at, outcome, play_s, lords, gold, clear, potgold) values ($1,$2,$3,$4,$5,$6,'knight', now() - make_interval(days => $7), $8, $9, $10, $11, $12, $13)`, [id, u, x.env, x.role, x.dg, x.df, x.ago, x.out, x.s, x.l, x.g, x.c, x.p])
    if (x.hunt) await db.query(`insert into public.hunt_runs (run, user_id, day, free) values ($1, $2, current_date, false)`, [id, u]); return id }
await obs(U[0], {}); await obs(U[1], { g: 10000, c: 0, p: 1000, l: 0, out: 'dead', ago: 12 }); await obs(U[0], { hunt: true, g: 5000, c: 0, p: 0 })
await obs(U[3], { g: 9e6 }); await obs(U[2], { env: 'beta', g: 9e6 }); await obs(U[2], { ago: 20, g: 9e6 }) // GM、Beta、超過期間：都不算
const J = await rep('launch/econ-watch-readonly.sql'), all = J.runs.filter((r) => r[0] === 'all'), man = all.find((r) => !r[3]), hunt = all.find((r) => r[3])
ok(all.length === 2 && man[4] === 2 && man[5] === 2 && man[6] === 50 && man[7] === 1 && man[13] === 50, '手動：2 場 2 人、通關率 50%、1 小時、死亡率 50%；GM、Beta、過期的不算', J.runs)
ok(man[8] === 32000 && man[9] === 5000 && man[10] === 27000, '手動：金幣 32,000－藥水 5,000＝每小時淨收益 27,000', man)
ok(man[11] === 27000 && hunt[10] === 10000 && hunt[3] === true, '每人中位數；自動狩獵分開列', [man, hunt])
ok(J.gold.total === 13000 && J.gold.median === 3000 && J.dia.total === 60 && J.gold.n === 3, '金幣與鑽石存量：不含 GM', [J.gold, J.dia]); ok(JSON.stringify(J.spec.forge) === '[1,1,0.7]' && !JSON.stringify(J).includes('玩家'), '附上目前的地獄倍率；沒有玩家名稱')
// 村莊小瑪莉（P0-11O）：真的轉，和逐筆結果重算的數字相同；GM、Beta 不算
await db.query(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"}}' where k = 'vwheel'`); await db.query(`update public.saves set data = data || $1::jsonb where user_id = any($2)`, [JSON.stringify({ gold: 5e7, bag: Array(48).fill(null), box: [], eq: {}, uid: 50, gift: {}, meta: {}, cls: 'knight' }), U])
const T = { n: 0, gold: 0, dia: 0, stone: 0, gear: 0, cell: {} }
for (const [i, k] of [[0, 30], [1, 10], [3, 5]]) for (let j = 0; j < k; j++) { const rv = (await db.query('select rev from public.saves where user_id = $1', [U[i]])).rows[0].rev, r = (await rpc(U[i], 'vw_spin', { p_n: 10, p_rev: rv, p_key: crypto.randomUUID() }, 'prod.381.1')).body; if (!r.ok) { ok(false, '轉動失敗', r); break } if (i !== 3) for (const [c, kk, m] of r.res) { T.n++; T.cell[c] = (T.cell[c] || 0) + 1; if (kk in T) T[kk] += +m; else T.gear++ } }
await db.query(`select public._res_roll()`); const V = await rep('launch/econ-watch-readonly.sql'), va = V.vw.day.find((x) => x[0] === 'all'), fl = V.flow.filter((x) => x[1] === 'vw_spin')
ok(va[1] === 2 && va[2] === 400 && T.n === 400 && va[3] === 4e6 && va[4] === T.gold && va[5] === T.dia && va[6] === T.stone && va[7] + va[8] + va[9] === T.gear && va[10] === 300 && va[11] === 100, '小瑪莉：人數、次數、投入、退回、鑽石、強化石、裝備和逐筆相同；GM 不算', [va, T])
ok(V.vw.th.gold === 1299.4 && V.vw.th.dia === 4 && V.vw.th.stone === 0.43 && V.vw.th.only_gold === 0.6294 && V.vw.old === 0 && Math.abs(V.vw.all_z) < 5, '小瑪莉理論值：退回 1,299.4、鑽石 4、強化石 0.43、只拿到金幣 62.94%', V.vw.th)
ok(V.vw.cells.length === 16 && V.vw.cells.every((c, i) => c[3] === (T.cell[i] || 0) && Math.abs(c[4] - c[2] * 400) < 0.06), '小瑪莉：16 種獎的實際與理論次數', V.vw.cells)
{ const g = fl.find((x) => x[0] === 'gold'), s = fl.find((x) => x[0] === 'stone'), d = fl.find((x) => x[0] === 'dia'); ok(g[3] - g[2] === 4e6 - T.gold && (d ? d[2] : 0) === T.dia && (s ? s[2] : 0) === T.stone, '收支來源：小瑪莉的金幣淨回收、鑽石、強化石和逐筆相同（沒有放進信箱的情況）', fl) }
const w = await obs(U[0], { ago: 2 }); await db.query(`insert into public.run_arc (id, user_id, started_at, settled_at, dungeon, diff) values ($1, $2, now() - interval '2 days', now(), 'forge', 2), (gen_random_uuid(), $2, now() - interval '2 days', now(), 'forge', 2)`, [w, U[0]])
ok((await rep('launch/econ-watch-readonly.sql')).missing === 1, '沒有摘要的場次會列出來（封存的也算）')
await db.query(`insert into public.runs (user_id, dungeon, diff, cls, started_at, settled_at, outcome, pots) values ($1, 'forge', 2, 'knight', now() - interval '1 hour', now() - interval '50 minutes', 'win', '{"pot_r":1,"pot_o":1,"pot_w":1}')`, [U[0]])
const A = await rep('audit-econ-readonly.sql'); ok(A.runs['forge@2'].pot_avg === 220, '經濟健康檢查：藥水用商店現價（20＋50＋150）', A.runs['forge@2'])
ok(!/\b(insert|update|delete|alter|create|drop|truncate|grant)\b/i.test(rd('launch/econ-watch-readonly.sql').replace(/--.*$/gm, '')), '查詢裡沒有任何寫入')
console.log(`\n${n - fail}/${n} 通過`); process.exit(fail ? 1 : 0)
