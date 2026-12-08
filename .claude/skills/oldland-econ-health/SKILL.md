---
name: oldland-econ-health
description: OLDLAND 遊戲經濟健康檢查 — 使用者說「執行經濟健康檢查」「經濟回顧」，或掉落／價格／強化／藥水等經濟設定改動、擺攤或交易系統上線前後時使用。用固定的唯讀 SQL（supabase/audit-econ-readonly.sql）在正式服 Supabase SQL Editor 取數，跑 tools/econ-report.mjs 產生統計與 history.csv，再寫分析報告到 AI自我開發/經濟健康報告/。全程唯讀，不改資料與數值；調整只提案。
---

這是入口。完整內容在專案的 `AI自我開發/遊戲經濟健康檢查Skill/SKILL.md`（有進版本管理）：

1. 先照共通準則（`AI自我開發/共通開發準則Skill/SKILL.md`）；評估目標值在經濟設計 Skill（`AI自我開發/韓系遊戲生態與經濟設計Skill/SKILL.md`）。
2. 照那份 SKILL.md 的〈三、執行流程〉直接做完；全程唯讀，數值調整只提案、由使用者決定。
3. 統計口徑或流程有改，更新那份 SKILL.md 與它的〈修訂紀錄〉。不要改這個入口檔，除非路徑變了。
