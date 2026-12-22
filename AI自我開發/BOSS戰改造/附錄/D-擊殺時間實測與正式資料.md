# 擊殺時間模擬（2026-12-22，ch4 15014df，本機記憶體演習 drill、mech A、操作 avg、Lv70 二轉）
欄位：mbSec 小王階段秒數、lordSec 終局王階段秒數（含地獄雙王）、bossMax＝終局王最大生命、dpsB＝王出現後對所有敵人的總傷害/秒（不是只打王）
castle 困難 purple7：paladin 35/22, archmage 11/19, sharpshooter 死在小王(9s), kensei 26/31, cleric 22/71 ；bossMax 60000
castle 地獄 red10+覺醒：paladin 31/28, archmage 6/13, sharpshooter 20/11, kensei 9/10, cleric 11/40 ；bossMax 120000
castle 普通 purple7：paladin 14/13；bossMax 30000
crypt 地獄 purple7：paladin 13/49, archmage 8/37；bossMax 93600
forge 普通 purple7：paladin 14/17；bossMax 36000
forge 困難 purple7：sharpshooter 13/2 死, kensei 22/54 ；bossMax 72000
forge 地獄 red10+覺醒：paladin 18/29, kensei 15/29；archmage、sharpshooter、cleric 在終局王前陣亡；bossMax 144000
goblin 地獄 purple7：paladin 75/82；bossMax 81600

# 真實資料（run_obs b0→b1：終局王登場到倒下秒數；勝場；cv≥195；env prod；role player）2026-12-22 查詢
欄位：dungeon | diff | 自動狩獵 | 場數 | p25 | 中位數 | p75 | <15秒場數 | 平均JOB
內測服 odnhsczwyzajolgubmgg:
castle | 0 | f | 7 | 25 | 33 | 59.5 | 0 | 21
castle | 1 | f | 60 | 23 | 44.5 | 70.25 | 4 | 15
castle | 2 | f | 139 | 34.5 | 58 | 83 | 3 | 23
castle | 2 | t | 11 | 26 | 31 | 51 | 0 | 26
crypt | 1 | f | 6 | 65.25 | 100 | 164 | 0 | 25
crypt | 2 | f | 343 | 42.5 | 62 | 97.5 | 3 | 26
goblin | 0 | f | 14 | 74 | 109 | 138.5 | 0 | 11
goblin | 2 | f | 41 | 23 | 32 | 114 | 0 | 26
公開測試服 hgtxlzpjnnsxakbiwycr:
castle | 0 | f | 12 | 81 | 131 | 181 | 0 | 16
castle | 0 | t | 249 | 17 | 23 | 31 | 38 | 34
castle | 1 | f | 13 | 39 | 63 | 88 | 0 | 21
castle | 1 | t | 90 | 24 | 30 | 38 | 3 | 36
castle | 2 | f | 76 | 22 | 31 | 74 | 1 | 31
castle | 2 | t | 458 | 19 | 26 | 35.75 | 54 | 27
crypt | 0 | f | 38 | 87.5 | 115 | 156.75 | 0 | 13
crypt | 0 | t | 54 | 22 | 32 | 46 | 1 | 19
crypt | 1 | f | 67 | 90.5 | 129 | 199 | 0 | 19
crypt | 1 | t | 368 | 43 | 59 | 87.25 | 0 | 26
crypt | 2 | f | 200 | 27.75 | 38 | 106.25 | 4 | 27
crypt | 2 | t | 831 | 33 | 48 | 86 | 5 | 24
