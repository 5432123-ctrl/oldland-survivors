// OLDLAND Survivors — 角色名稱規則（window.OLNames）
// 規則：只能用中文、英文字母、數字；長度以「寬度」計算（中文 2、英數 1），4–14（= 2–7 個中文字或 4–14 個英數字）；
// 不能只有數字；不能包含不雅字詞或系統保留字（GM、官方、NPC 名字…）。
// 伺服器（supabase/schema.sql 的 name_problem）用同一套規則再檢查一次，帳號角色名稱全服唯一。
// 改這裡的字詞清單時，記得同步 schema.sql 的 banned_words（insert 那一段）。
(() => {
'use strict'
// 不雅字詞：比對時會轉小寫，並把常見的數字替代字（0→o、1→i、3→e、4→a、5→s、7→t、8→b）還原再比一次
const BAD = [
    // 中文（繁簡都列）
    '幹你', '幹妳', '幹您', '幹拎', '幹林', '干你', '操你', '操妳', '肏', '屌', '屄', '雞巴', '鸡巴', '機巴', '机巴', '雞掰', '機掰', '鸡掰', '雞歪', '機歪',
    '懶趴', '懒趴', '卵葩', '懶覺', '婊', '賤人', '贱人', '賤貨', '贱货', '妓女', '去死', '他媽', '他妈', '你媽', '你妈', '妳媽', '媽的', '妈的', '馬的',
    '白癡', '白痴', '智障', '腦殘', '脑残', '王八', '混蛋', '狗娘', '傻逼', '傻屄', '傻比', '煞筆', '傻b', '三小', '靠北', '靠杯', '靠腰', '靠夭',
    '淫', '色情', '陰莖', '阴茎', '陰道', '阴道', '強姦', '强奸', '強暴', '强暴', '做愛', '做爱', '性交', '自慰', '口交', '肛交', '屁眼', '吸毒', '毒品',
    '納粹', '纳粹', '希特勒',
    // 英文（只放不容易誤判的完整字）
    'fuck', 'fuk', 'shit', 'bitch', 'cunt', 'asshole', 'bastard', 'whore', 'slut', 'pussy', 'penis', 'vagina', 'porn', 'rape', 'nigger', 'nigga',
    'faggot', 'retard', 'nazi', 'hitler', 'motherf', 'wtf', 'stfu'
]
// 系統保留字：避免冒充官方或 NPC
const RESERVED = [
    '管理員', '管理员', '管理者', '官方', '客服', '系統', '系统', '營運', '运营', '公告', '測試員', '测试员', '奧蘭德', '巴洛克', '葛倫', '雷恩', '莉娜',
    'admin', 'system', 'moderator', 'official', 'oldland', 'support'
]
const isCJK = (c) => /[㐀-䶿一-鿿豈-﫿]/.test(c)
const width = (s) => Array.from(s).reduce((w, c) => w + (isCJK(c) ? 2 : 1), 0)
const leet = (s) => s.replace(/[0134578]/g, (d) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' })[d] || d)

function check(raw) {
    const s = String(raw == null ? '' : raw).normalize('NFKC').trim()
    const no = (msg) => ({ ok: false, msg })
    if (!s) return no('請輸入角色名稱')
    if (/\s/.test(s)) return no('名稱不能有空白')
    if (!/^[A-Za-z0-9㐀-䶿一-鿿豈-﫿]+$/.test(s)) return no('只能使用中文、英文字母與數字')
    const w = width(s)
    if (w < 4) return no('名稱太短：至少 2 個中文字或 4 個英數字')
    if (w > 14) return no('名稱太長：最多 7 個中文字或 14 個英數字')
    if (/^\d+$/.test(s)) return no('名稱不能只有數字')
    const n = s.toLowerCase(), l = leet(n)
    if (/^gm|gm$/.test(n)) return no('名稱不能以 GM 開頭或結尾')
    for (const r of RESERVED) if (n.includes(r)) return no('名稱包含系統保留字')
    for (const b of BAD) if (n.includes(b) || l.includes(b)) return no('名稱包含不雅或不當的字詞')
    return { ok: true, name: s }
}
window.OLNames = { check, width, BAD, RESERVED }
})()
