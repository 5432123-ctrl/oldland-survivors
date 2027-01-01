// OLDLAND Survivors — 典藏錄（統一收藏圖鑑）的收藏內容。這一份是唯一來源：
//   1. 用戶端（src/codex.js）：畫面、永久能力（cxBonus）
//   2. 伺服器：`node tools/gen-patch-codex.mjs` 把它寫進 game_config 'codex'（登錄資格、典藏點數、階級獎勵都由伺服器照這份驗證）
// 之後新增收藏只要在這裡加資料、重跑產生器，不必改核心程式。規則（伺服器以「藏品組代號＋第幾格」記錄，所以）：
//   ・已經上線的藏品組：格子只能往後加，不能改既有格子的裝備或順序、不能刪格子；代號不能重用
//   ・能力總和不能超過 cap（tools/codex-calc.mjs 會檢查）；新增章節時在 cap 以內重新分配，不往上加 cap
//   ・cat：'gear' 裝備（消耗指定裝備登錄）。魂魄收藏沿用招魂系統的 CFG.tf.sets（收服即完成，不消耗），不在這裡；
//     之後的寵物、怪物、BOSS、坐騎各用自己的 cat，伺服器的登錄函式依 cat 分派
;(function (root) {
'use strict'
const W = (id, e) => ['sword', 'staff', 'bow', 'blade'].map((w) => [id.replace('*', w), e || 0])
const L = (ids, e) => ids.split(' ').map((k) => [k, e || 0])
const D = {
    v: 1,
    // 典藏點數：每一格＝品質點數 × 強化條件倍率（白 1、綠 2、藍 4、紫 8、紅 16；需要 +4 以上 ×2、+7 以上 ×3）
    qp: [1, 2, 4, 8, 16], em: [[7, 3], [4, 2]],
    // 裝備收藏的永久能力總上限（和魂魄收藏的上限分開計算）
    cap: { hp: 120, atk: 10, def: 6, crit: 0.03, aspd: 0.03, spd: 0.03 },
    vols: [
        { id: 'base', name: '冒險者的起點', sub: '每位勇者都握過的第一把武器', dg: '' },
        { id: 'goblin', name: '哥布林之夜', sub: '掠奪者留下的戰利品', dg: 'goblin' },
        { id: 'crypt', name: '亡骨墓穴', sub: '長眠者不肯放手的陪葬品', dg: 'crypt' },
        { id: 'castle', name: '失落的王城', sub: '王國最後的軍備', dg: 'castle' },
        { id: 'forge', name: '凜冬熔爐', sub: '冰與火鍛出的兵器', dg: 'forge' }
    ],
    sets: {
        // ───── 冒險者的起點（白裝：副本普通難度掉落，班洛的商店也買得到）
        b1: { vol: 'base', name: '新兵的木製兵器', s: W('w_*1'), b: { hp: 5 } },
        b2: { vol: 'base', name: '木片防具一式', s: L('w_head1 w_body1 w_hand1 w_legs1 w_foot1 w_belt1'), b: { hp: 5 } },
        b3: { vol: 'base', name: '皮革兵器', s: W('w_*2'), b: { atk: 1 } },
        b4: { vol: 'base', name: '皮革防具一式', s: L('w_head2 w_body2 w_hand2 w_legs2 w_foot2 w_belt2'), b: { def: 1 } },
        b5: { vol: 'base', name: '淬鍊・木製兵器', s: W('w_*1', 6), b: { atk: 1 } },
        b6: { vol: 'base', name: '淬鍊・皮革防具', s: L('w_head2 w_body2 w_hand2 w_legs2 w_foot2 w_belt2', 5), b: { hp: 10 } },
        b7: { vol: 'base', name: '千錘百鍊', s: W('w_*2', 8), b: { crit: 0.005 } },
        // ───── 哥布林之夜
        g1: { vol: 'goblin', name: '掠奪者的行頭', s: L('g_head1 g_body1 g_legs1 g_foot1 g_hand1 g_belt1'), b: { hp: 5 } },
        g2: { vol: 'goblin', name: '哥布林的兵器架', s: L('g_sword1 g_sword1b g_staff1 g_bow1 g_blade1 g_blade1b'), b: { atk: 1 } },
        g3: { vol: 'goblin', name: '獸牙飾物', s: L('g_neck1 g_ring1 g_neck2 g_ring2'), b: { spd: 0.005 } },
        g4: { vol: 'goblin', name: '血牙兵器', s: W('g_*2'), b: { hp: 5 } },
        g5: { vol: 'goblin', name: '四族戰衣', s: L('g_body2k g_body2m g_body2a g_body2s'), b: { def: 1 } },
        g6: { vol: 'goblin', name: '狼騎兵裝束', s: L('g_head2 g_legs2 g_foot2 g_hand2 g_belt2'), b: { hp: 5 } },
        g7: { vol: 'goblin', name: '淬鍊・血牙', s: W('g_*2', 7), b: { aspd: 0.005 } },
        g8: { vol: 'goblin', name: '狂嵐兵器', s: W('g_*3'), b: { atk: 1 } },
        g9: { vol: 'goblin', name: '霸王親衛', s: L('g_head3 g_legs3 g_foot3 g_hand3 g_belt3'), b: { hp: 10 } },
        g10: { vol: 'goblin', name: '血月祭儀', s: L('g_body3k g_body3m g_ring3 g_neck3'), b: { crit: 0.005 } },
        g11: { vol: 'goblin', name: '霸王的兵器', s: W('g_*4'), b: { atk: 1 } },
        g12: { vol: 'goblin', name: '哥布林王的寶庫', s: L('g_head4 g_hand4 g_foot4 g_ring4'), b: { hp: 5 } },
        // ───── 亡骨墓穴
        c1: { vol: 'crypt', name: '墓土裹身', s: L('c_head1 c_body1 c_legs1 c_foot1 c_hand1 c_belt1'), b: { hp: 5 } },
        c2: { vol: 'crypt', name: '朽骨兵器', s: L('c_sword1 c_staff1 c_staff1b c_bow1 c_bow1b c_blade1'), b: { atk: 1 } },
        c3: { vol: 'crypt', name: '冥燭飾物', s: L('c_neck1 c_ring1 c_neck2 c_ring2'), b: { spd: 0.005 } },
        c4: { vol: 'crypt', name: '守墓兵器', s: W('c_*2'), b: { hp: 5 } },
        c5: { vol: 'crypt', name: '四族冥衣', s: L('c_body2k c_body2m c_body2a c_body2s'), b: { def: 1 } },
        c6: { vol: 'crypt', name: '守墓人裝束', s: L('c_head2 c_legs2 c_foot2 c_hand2 c_belt2'), b: { hp: 5 } },
        c7: { vol: 'crypt', name: '淬鍊・守墓', s: W('c_*2', 7), b: { aspd: 0.005 } },
        c8: { vol: 'crypt', name: '冥魂兵器', s: W('c_*3'), b: { atk: 1 } },
        c9: { vol: 'crypt', name: '守衛長的重裝', s: L('c_head3 c_legs3 c_hand3 c_belt3 c_foot3 c_foot3b'), b: { hp: 10 } },
        c10: { vol: 'crypt', name: '冥魂祕儀', s: L('c_body3k c_body3m c_ring3 c_neck3'), b: { crit: 0.005 } },
        c11: { vol: 'crypt', name: '亡骨王的兵器', s: W('c_*4'), b: { atk: 1 } },
        c12: { vol: 'crypt', name: '巫妖王的遺物', s: L('c_belt4 c_body4 c_legs4 c_neck4'), b: { def: 1 } },
        // ───── 失落的王城
        k1: { vol: 'castle', name: '王城守軍', s: L('k_head1 k_hand1 k_foot1 k_belt2 k_legs2 k_neck2'), b: { hp: 5 } },
        k2: { vol: 'castle', name: '王城武庫', s: W('k_*2'), b: { hp: 5 } },
        k3: { vol: 'castle', name: '皇家近衛', s: L('k_head3 k_ring3 k_hand3'), b: { def: 1 } },
        k4: { vol: 'castle', name: '誓約兵器', s: W('k_*3'), b: { aspd: 0.005 } },
        k5: { vol: 'castle', name: '宮廷華服', s: L('k_body3k k_body3m'), b: { hp: 10 } },
        k6: { vol: 'castle', name: '淬鍊・王城武庫', s: W('k_*2', 7), b: { crit: 0.005 } },
        k7: { vol: 'castle', name: '墮落之王的遺物', s: L('k_neck4 k_ring4 k_foot4'), b: { spd: 0.005 } },
        k8: { vol: 'castle', name: '誓劍雙璧', s: L('k_pal4 k_dk4'), b: { atk: 1 } },
        k9: { vol: 'castle', name: '三賢之杖', s: L('k_am4 k_wl4 k_cl4'), b: { hp: 5 } },
        k10: { vol: 'castle', name: '天穹雙弓', s: L('k_ss4 k_ba4'), b: { crit: 0.005 } },
        k11: { vol: 'castle', name: '無想雙刀', s: L('k_ks4 k_as4'), b: { aspd: 0.005 } },
        // ───── 凜冬熔爐
        f1: { vol: 'forge', name: '極北部族', s: L('f_head1 f_hand1 f_foot1 f_belt2 f_legs2 f_neck2'), b: { hp: 5 } },
        f2: { vol: 'forge', name: '霜鍛武庫', s: W('f_*2'), b: { hp: 5 } },
        f3: { vol: 'forge', name: '獵首者的裝束', s: L('f_head3 f_ring3 f_hand3'), b: { def: 1 } },
        f4: { vol: 'forge', name: '熔心兵器', s: W('f_*3'), b: { aspd: 0.005 } },
        f5: { vol: 'forge', name: '巨人與極光', s: L('f_body3k f_body3m'), b: { hp: 10 } },
        f6: { vol: 'forge', name: '淬鍊・霜鍛', s: W('f_*2', 7), b: { crit: 0.005 } },
        f7: { vol: 'forge', name: '凜冬之王的遺物', s: L('f_neck4 f_ring4 f_foot4'), b: { spd: 0.005 } },
        f8: { vol: 'forge', name: '凜冬誓劍', s: L('f_pal4 f_dk4'), b: { atk: 1 } },
        f9: { vol: 'forge', name: '極光三杖', s: L('f_am4 f_wl4 f_cl4'), b: { aspd: 0.005 } },
        f10: { vol: 'forge', name: '獵神雙弓', s: L('f_ss4 f_ba4'), b: { spd: 0.005 } },
        f11: { vol: 'forge', name: '雪月雙刀', s: L('f_ks4 f_as4'), b: { spd: 0.005 } }
    },
    // 典藏階級：典藏點數（裝備收藏）達到門檻，典藏官寄一封信（每階每個帳號一次，伺服器 codex_marks）。
    //   獎勵只用帳號綁定、不能交易的招魂道具：不產生金幣、鑽石、強化材料，也不流進市場
    ranks: [
        { id: 'r1', p: 12, name: '見習蒐藏家', rw: [['tfscroll', 5]] },
        { id: 'r2', p: 40, name: '蒐藏家', rw: [['sscn', 1]] },
        { id: 'r3', p: 100, name: '鑑賞家', rw: [['sscn', 2]] },
        { id: 'r4', p: 200, name: '典藏家', rw: [['sscn', 3]] },
        { id: 'r5', p: 360, name: '博物學者', rw: [['ssch', 1]] },
        { id: 'r6', p: 600, name: '典藏大師', rw: [['ssch', 2]] },
        { id: 'r7', p: 900, name: '傳奇典藏師', rw: [['ssch', 3]] },
        { id: 'r8', p: 1200, name: '奧蘭德活史書', rw: [['ssch', 5]] }
    ]
}
for (const id in D.sets) D.sets[id].cat = 'gear'
root.OL_CODEX = D
})(typeof window !== 'undefined' ? window : globalThis)
