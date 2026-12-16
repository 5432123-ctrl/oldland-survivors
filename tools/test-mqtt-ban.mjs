// v1.18.5 T-A29：MQTT 連線停權檢查 mqtt_ok()（PGlite）。  node tools/test-mqtt-ban.mjs
//   一般帳號 true、停權 false、沒登入不能呼叫、沒有個人資料的新帳號 true；更新檔套在部署中的 schema（git HEAD）兩次＝現在的 schema；還原檔兩次＝拿掉。
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x !== undefined ? JSON.stringify(x).slice(0, 400) : '') } else console.log('✓ ' + m) }
const { db, rpc, anon } = await boot(); const P = 'prod.300.0'
const a = await anon(); await rpc(a, 'account_bootstrap', {}, P)
let r = await rpc(a, 'mqtt_ok', {}, P); ok(r.status === 200 && r.body === true, '一般帳號：可以連線', r)
await db.query(`update public.profiles set banned = true where id = $1`, [a])
r = await rpc(a, 'mqtt_ok', {}, P); ok(r.status === 200 && r.body === false, '停權帳號：不能連線', r)
await db.query(`update public.profiles set banned = false where id = $1`, [a])
r = await rpc(a, 'mqtt_ok', {}, P); ok(r.body === true, '解除停權：可以連線', r)
const n = await anon(); r = await rpc(n, 'mqtt_ok', {}, P); ok(r.status === 200 && r.body === true, '還沒建立個人資料的新帳號：可以連線', r)
const pr = (await db.query(`select has_function_privilege('anon', 'public.mqtt_ok()', 'execute') a, has_function_privilege('authenticated', 'public.mqtt_ok()', 'execute') b, has_function_privilege('public', 'public.mqtt_ok()', 'execute') c`)).rows[0]
ok(!pr.a && pr.b && !pr.c, '權限：只有登入的玩家能呼叫（anon、PUBLIC 不行）', pr)
const ret = (await db.query(`select pg_get_function_result('public.mqtt_ok()'::regprocedure) t`)).rows[0].t
ok(ret === 'boolean', '只回傳是或否，不回傳其他資料', ret)
// 更新檔與還原檔
const old = execFileSync('git', ['show', (process.env.BASE || 'HEAD') + ':supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const O = await boot({ sql: [old, rd('../supabase/loot.sql')] })
const has = async () => (await O.db.query(`select count(*)::int c from pg_proc where proname = 'mqtt_ok'`)).rows[0].c
const fdef = async (d) => (await d.query(`select md5(replace(pg_get_functiondef('public.mqtt_ok()'::regprocedure), chr(13), '')) h, array_to_string(proacl, ',') a from pg_proc where proname = 'mqtt_ok'`)).rows[0]
ok(await has() === 0 || process.env.BASE, 'BASE 還沒有 mqtt_ok')
const patch = rd('../supabase/patch-mqtt-ban.sql'), rb = rd('../supabase/patch-mqtt-ban-rollback.sql')
await O.db.exec(patch); await O.db.exec(patch)
ok(JSON.stringify(await fdef(O.db)) === JSON.stringify(await fdef(db)), 'BASE ＋ 更新檔（兩次）：函式與權限和 schema.sql 相同')
await O.db.exec(rb); await O.db.exec(rb); ok(await has() === 0, '還原檔（兩次）：函式移除')
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
