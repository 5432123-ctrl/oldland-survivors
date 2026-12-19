// OLDLAND Survivors — 社群安全的共用小工具（2026-12-14 Beta）：聊天簽章、不雅字遮罩、洗頻整理。
// 遊戲本體（game.js）與營運介面（gm-ops.js：檢舉證據驗章）共用；沒有相依套件，Node 測試（tools/test-chat-safety.mjs）直接載入。
//   * 城鎮聊天走公開的 MQTT 中繼，任何人都能送任何東西：每個用戶端開頁時產生自己的 ECDSA P-256 金鑰（私鑰不能匯出），公鑰登記在伺服器
//     （chat_key，綁定帳號、大廳代號、站別），聊天訊息用私鑰簽章；收到的人用伺服器的登記（chat_who）驗章，名字與 GM 標記只看登記。
//   * 簽章的內容：c1｜站別｜kid｜大廳代號｜時間（毫秒）｜文字。站別讓 Beta 的訊息拿到正式站也不成立；時間讓舊訊息不能重播。
(() => {
'use strict'
const W = typeof window !== 'undefined' ? window : globalThis
const enc = new TextEncoder()
const ALG = { name: 'ECDSA', namedCurve: 'P-256' }, SIG = { name: 'ECDSA', hash: 'SHA-256' }
const subtle = () => (W.crypto && W.crypto.subtle) || null
function b64u(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
function ub64u(s) { const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u }
const body = (env, m) => enc.encode(['c1', env, m.k, m.i, m.t, m.m].join('|'))

// 這個瀏覽器能不能簽章（很舊的瀏覽器、非 https 頁面沒有 crypto.subtle）
const ready = () => !!(subtle() && W.isSecureContext !== false)
// 產生這次開頁的金鑰：{ priv（CryptoKey，不能匯出）, pub（公鑰 65 bytes 的 base64url） }
async function genKey() {
    const k = await subtle().generateKey(ALG, false, ['sign', 'verify'])
    return { priv: k.privateKey, pub: b64u(new Uint8Array(await subtle().exportKey('raw', k.publicKey))) }
}
async function sign(priv, env, m) { return b64u(new Uint8Array(await subtle().sign(SIG, priv, body(env, m)))) }
const PUB = new Map() // 公鑰字串 → 匯入後的 CryptoKey（Promise），最多留 300 個
function pubKey(pub) {
    let p = PUB.get(pub)
    if (!p) { p = subtle().importKey('raw', ub64u(pub), ALG, false, ['verify']); PUB.set(pub, p); if (PUB.size > 300) PUB.delete(PUB.keys().next().value) }
    return p
}
async function verify(pub, env, m) { try { return await subtle().verify(SIG, await pubKey(pub), ub64u(m.s), body(env, m)) } catch (_) { return false } }

// 收到的聊天封包格式對不對（還沒驗章）：{ v: 2, k 金鑰代號, i 大廳代號, t 時間, m 文字, s 簽章, n 名字（只給舊版用戶端看，新版不用） }
function shape(m) {
    return !!m && typeof m === 'object' && m.v === 2 && typeof m.k === 'string' && /^k[0-9a-f]{15}$/.test(m.k) && typeof m.i === 'string' && /^[a-z0-9]{1,16}$/.test(m.i)
        && Number.isSafeInteger(m.t) && typeof m.m === 'string' && m.m.length > 0 && m.m.length <= 120 && typeof m.s === 'string' && /^[A-Za-z0-9_-]{40,120}$/.test(m.s)
}
// 登記（chat_who 的一筆）和訊息對得上嗎：同一把金鑰、從登記的大廳代號送出、時間在 ±2 分鐘內（now = 用伺服器時間校正過的本機時鐘）、金鑰還沒過期
function fits(rec, m, now) { return !!rec && rec.k === m.k && rec.i === m.i && Math.abs(m.t - now) <= 120000 && m.t <= rec.x + 60000 }
// 完整檢查一則訊息：格式 → 登記 → 簽章。回傳 true／false
async function check(rec, env, m, now) { return shape(m) && fits(rec, m, now) && verify(rec.p, env, m) }

// ── 不雅字遮罩：比對時忽略大小寫、全形半形、空白與常見的分隔符號（. _ - * ~ · | / \ + ' " ` ^），
//    數字代字同角色名稱的檢查（0→o 1→i 3→e 4→a 5→s 7→t 8→b）；命中的原字元換成＊。中文標點（，。！？）不忽略：避免把句子的前後兩半湊成髒話
const SKIP = /[\s​-‏⁠﻿._\-*~·•|/\\+'"`^]/
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' }
function normCh(ch) { if (SKIP.test(ch)) return ''; let c = ch.normalize('NFKC').toLowerCase(); if (c.length === 1 && LEET[c] !== undefined) c = LEET[c]; return c }
function normWord(w) { return Array.from(String(w)).map(normCh).join('') }
function masker(words) {
    const list = [...new Set((Array.isArray(words) ? words : []).map(normWord).filter((w) => w.length > 0))]
    return (text) => {
        const chars = Array.from(String(text)); if (!list.length || !chars.length) return chars.join('')
        let ns = ''; const at = [] // 正規化後每個 UTF-16 單位對應的原字元位置
        chars.forEach((ch, i) => { const c = normCh(ch); for (let j = 0; j < c.length; j++) at.push(i); ns += c })
        const hit = new Set()
        for (const w of list) for (let p = ns.indexOf(w); p >= 0; p = ns.indexOf(w, p + 1)) for (let j = p; j < p + w.length; j++) hit.add(at[j])
        if (!hit.size) return chars.join('')
        return chars.map((ch, i) => (hit.has(i) ? '＊' : ch)).join('')
    }
}
// 同一個字連續超過 6 個只留 6 個（「啊啊啊啊……」「！！！！！」這類洗版）
function collapse(text) { return Array.from(String(text)).reduce((a, ch) => { const n = a.length; if (n >= 6 && a.slice(n - 6).every((x) => x === ch)) return a; a.push(ch); return a }, []).join('') }

// ── 私訊加密（2026-12-19）：每次開頁另外產生一把 ECDH P-256 金鑰（私鑰不能匯出）。公鑰用聊天簽章背書後交給對方（game.js 的 dmHello），
//    雙方各自算出同一把 AES-GCM 金鑰：私訊只有兩個人解得開，中繼與旁人只看得到「有人傳了一則私訊給某個大廳代號」。
const DH = { name: 'ECDH', namedCurve: 'P-256' }
async function genDh() {
    const k = await subtle().generateKey(DH, false, ['deriveKey'])
    return { priv: k.privateKey, pub: b64u(new Uint8Array(await subtle().exportKey('raw', k.publicKey))) }
}
async function dhKey(priv, pub) {
    const p = await subtle().importKey('raw', ub64u(pub), DH, false, [])
    return subtle().deriveKey({ name: 'ECDH', public: p }, priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
async function seal(key, str) { const iv = W.crypto.getRandomValues(new Uint8Array(12)); return { iv: b64u(iv), c: b64u(new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(str)))) } }
async function unseal(key, iv, c) { try { return new TextDecoder().decode(await subtle().decrypt({ name: 'AES-GCM', iv: ub64u(iv) }, key, ub64u(c))) } catch (_) { return null } }

W.OL_SOC = { ready, genKey, sign, verify, shape, fits, check, masker, normWord, collapse, b64u, ub64u, genDh, dhKey, seal, unseal }
})()
