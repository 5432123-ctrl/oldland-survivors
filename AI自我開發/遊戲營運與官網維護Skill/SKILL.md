---
name: OLDLAND 遊戲營運與官網維護
description: OLDLAND Survivors 的官網（oldland-web）與遊戲公告的同步維護、大型改版專題頁、遊戲內大型改版公告（popup）、公告分級、實機素材擷取與正式／Beta 隔離。每次正式發布前後都要照〈六〉做官網同步檢查；做大型改版專題、改公告、改官網內容、擷取宣傳畫面時先讀。
---

# OLDLAND 遊戲營運與官網維護

> 先讀〈OLDLAND 共通開發準則〉（`AI自我開發/共通開發準則Skill/SKILL.md`）與〈產品與介面設計〉（`AI自我開發/產品與介面設計Skill/SKILL.md`）。公告文字的規則在準則〈九〉；這份只補「官網、公告分級、改版專題與多通路同步」的做法。
> 2026-12-12 建立（二轉大型改版專題「九誓覺醒」，Beta `?v=182`）。

## 〇、什麼時候用

- **每一次正式發布**（不是每一次程式修改）：發布前後照〈六〉做官網同步檢查。
- 做大型改版的專題頁、遊戲內大型改版公告、首頁改版橫幅。
- 改官網內容、發現官網和遊戲不一致、擷取宣傳用的實機畫面或影片。

## 一、架構：一份內容，多個通路

| 東西 | 唯一來源 | 誰讀 |
| --- | --- | --- |
| 公告（版本、標題、內容、分級） | 遊戲 `src/news.js` 的 `OL_NEWS`（草稿在 `OL_NEWS_DRAFT`） | 遊戲公告板、遊戲內 popup、官網首頁／公告頁（即時讀遊戲站） |
| 大型改版專題（文字＋素材） | 遊戲 `updates/<id>/feature.json`＋`updates/<id>/media/` | 遊戲內大型改版視窗、官網 `updates/<id>.html` |
| 官網的長期介紹（特色、職業、副本、FAQ） | 官網 `index.html`、`js/data.js` | 只有官網 |

- 官網（`5432123-ctrl.github.io/oldland-web/`）和遊戲（`…/oldland-survivors/`）同源，沒有跨網域問題；官網直接讀遊戲站的 `src/news.js` 與 `updates/<id>/feature.json`。
- 讀不到時有備援：`data/news.js`、`data/features.js`（`node tools/sync-news.mjs` 產生，只含**已公開**的）。媒體一律放在遊戲站，不複製第二份。
- 不做 CMS、不手動維護兩份文字。官網的長期介紹和遊戲資料的對應（`js/data.js` ↔ `CINFO`）用程式比對（見〈六〉）。

## 二、正式與 Beta 的隔離

- 遊戲：`/beta/` 讀 `beta/src/news.js`（含草稿）與 `beta/updates/`；正式站根目錄在正式發布前**不會有** `updates/<id>`，`src/news.js` 也沒有草稿。
- 遊戲內已讀紀錄分頻道：公告板 `save.news`（正式）／`save.newsB`（Beta）；改版視窗 `save.ann.p`／`save.ann.b`。測試玩家和正式服共用存檔，Beta 看過不能讓正式服的紅點或 popup 消失。舊版用戶端會原樣保留這些欄位（`useSave` 用 `Object.assign`，`save_put` 只剔除權限欄位）。
- 官網：預覽站在 `/oldland-web/preview/`（`tools/preview.mjs` 產生，只提交在官網 main 的 `preview/`），讀遊戲 Beta 與草稿，每頁 `noindex` 與「預覽版・尚未公開」橫條；正式頁面只讀已公開內容。開發在官網的預覽分支（例：`preview/adv2`）。
- 未公開內容不能出現在正式頁面、正式公告、`data/*.js` 快照或 og 圖。

## 三、公告分級（tier）

| tier | 用途 | 官網 | 遊戲 |
| --- | --- | --- | --- |
| `major` 大型改版 | 新職業、新章節、大型系統 | 「大型改版」標籤；有 `feature` 時首頁橫幅（`MAJOR_DAYS` 天內）、公告頁「閱讀改版專題」 | 公告板標籤＋「✦ 閱讀改版專題」；`popup: true` 才跳窗 |
| `update` 一般更新 | 一般功能、內容追加 | 「更新」標籤、可附截圖 | 不跳窗 |
| `fix` 維護與修正 | BUG、平衡修正、維護 | 「維護」標籤、純文字 | 不跳窗 |

- **跳窗由發布設定明確指定**（`tier:'major'`＋`feature`＋`popup:true`），不是每個版本都跳；一般更新與維護永遠不跳。`popupDays`（預設 14）過後不再主動跳，公告板仍可重看。
- 舊公告沒有 tier 就不顯示標籤；公告頁「主要改版」篩選＝`major` 或舊的 `x.y.0`。

## 四、遊戲內大型改版視窗（`annCheck`／`annShow`，`src/game.js`）

- 只在玩家**正常進到城鎮**後約 2.5 秒檢查；出征、團本、觀戰（`state` 不是 `town`）、轉職儀式（`RIT.on`）、新手引導進行中（`Q.hold()`）、任何視窗或對話開著（`townBusy()`）、二轉提示卡在畫面上時都不跳，稍後重試最多 6 次，之後等下次回城。
- 真的顯示了才記為已讀；可以立即關閉（✕、Esc、點外面、「開始冒險」）。讀不到 `feature.json` 就不跳，不影響進城。
- 內容是真的內容，不只是封面：主視覺、九職業選擇與實機影片、流程、配置、成長、注意事項，加「看完整改版專題 ↗」（Beta 連到預覽站）。
- 影片 `muted playsinline preload="none"`，點了或選了職業才載入；不自動播放有聲影片。版面要驗過桌機、手機直向、手機橫向。

## 五、做大型改版專題

1. **內容**：`updates/<id>/feature.json`（schema 見 `updates/adv2/feature.json`）：`theme`、`en`、`tagline`、`summary`、`hero`、`chapters`、`intro`、`lines`（一轉職業線 id 要和 `CLASSES` 的 base 一致，例：武士是 `swordsman`）、`classes`、`flow`、`panel`、`growth`、`notes`。媒體路徑相對於 JSON。
   - **兩種專題型態**（v1.16.0 起，同一套程式依資料自動切換，不為新專題寫新程式）：
     - **職業型**（`updates/adv2/`）：`lines`／`classes`／`flow`／`panel`／`growth`。官網首頁職業區的「二轉」列只取這一型。
     - **副本型**（`updates/castle/`，`kind:'dungeon'`）：`sections:[{ id（對應 chapters）, en, lead, media:{ img | video, poster, cap }, cards:[{ img, t, d }], points:[{ t, d }] }]`。適合新副本、新系統；主視覺用實機場景截圖（隱藏 HUD 與傷害數字）。
2. **文字**：站在玩家角度、短句，從 `CINFO`／`CLASSES`／`WEAPONS` 取名稱與描述；不寫技能樹全表、數值表、開發過程。**還在調整的數值不寫成承諾**，未完成的內容（例：尚未開放的副本）不寫成已開放。注意事項放在 `notes`。
3. **主視覺**：背景可以自主生成（PixelLab，越少越好，一次一張橫式、一張直式）；**玩家職業角色只用使用者提供的素材**（只裁切、等比整數倍最近鄰放大、加程式光暈，不重畫、不修改）。標題文字放 HTML，不燒進圖裡；og 圖也不放字。
4. **實機畫面**：只用真的遊戲畫面（見〈七〉）；不能出現 GM 工具、測試介面、測試帳號名稱或任何個人資料；不能做假技能演出。
5. **頁面**：官網 `updates/<id>.html`（複製 `adv2.html` 改 `data-id`、title、description、og），排版在 `js/feature.js`／`css/feature.css`，不要為每個專題寫新程式。
6. **節奏與效能**：章節列、一次只載入一支職業影片、媒體進到畫面才載入並靜音播放（省流量或減少動態時只放封面）、媒體框固定比例避免跳動、不要長篇文字牆、不要過多動畫。

## 六、正式發布的官網同步流程（每次正式發布都要做）

**發布前**

0. 先跑 `AI自我開發/OLDLAND 營運待辦與上線檢核清單.md`〈上線檢核〉的「正式部署前」（對外封測、不刪檔公測、PVP 上線用對應的段落）；影響這次範圍的 P0 沒處理就停止並回報（共通準則〈十八〉）。結果寫進發布紀錄，發布後更新清單（這次結案的、新增的觀察項）。
1. 判斷這次的 tier；只有使用者指定的大型改版才設 `feature`／`popup`。
2. 官網內容稽核：跑 `CINFO` ↔ `js/data.js` 比對（範例程式見本 Skill〈附錄〉），並對照這次公告檢查首頁的事實（職業數、JOB 上限、副本節奏、BOSS 描述、FAQ、數字條）。過時、不完整、會誤導的一起修，不只加新內容。
3. 在官網預覽分支改好 → `node tools/preview.mjs <官網 main 工作目錄>` → 只提交 `preview/`；遊戲照準則〈三〉部署 Beta。給使用者預覽網址與 Beta 驗收方式。

**使用者說可以之後（和遊戲正式發布同一個時段）**

4. 遊戲：把 `OL_NEWS_DRAFT` 的那一筆搬到 `OL_NEWS` 最前面（確認 `v`、`date`），草稿清成 `[]`；依準則〈三〉合併、加 `?v=`。`updates/<id>/` 跟著進正式站根目錄。
5. 官網：預覽分支合併回 main、刪掉 `preview/`、`node tools/sync-news.mjs`（更新 `data/news.js`、`data/features.js`）、HTML 的 `?v=` 加一（**包括 `data/news.js`、`data/features.js` 的引用**：快照內容變了，版本號也要變），推送。

**發布後驗證**

6. 正式站：首頁最新消息與標籤、首頁橫幅、公告頁「閱讀改版專題」、專題頁（影片能播、圖都在）、手機直向／橫向；`og:image` 網址回 200。
7. 遊戲正式站：第一次進城跳窗、關閉後不再跳、重新整理與換裝置不再跳、公告板可以重看；一般更新不跳。
8. 連結全檢（頁面上所有 `href`／`src`／`poster`／`data-src` 都要 200；字型的 preconnect 不算）。

## 七、實機素材擷取（`tools/cdp.mjs`、`tools/promo-capture.js`）

- 無頭 Chrome（連接埠 9333）＋本機遊戲（`localhost:5273`）＋本機 PGlite 後端；`src/config.js` 只在本機暫時改指本機後端，**提交前一定還原**。
- 跨指令的視窗大小用環境變數 `CDP_VP=寬x高x倍率x手機`；要在同一個連線裡先捲動或點擊再截圖用 `CDP_PRE`（跨連線時模擬會短暫失效，版面會重排、轉場會重跑）。
- 戰鬥畫面用二轉試玩的演習場次（不掉寶、不寫存檔）：`promoBattle`、`promoCrowd`、`promoUlt`、`promoClean`（藏掉測試列、聊天、GM HUD）。流程畫面用 `advRehearse`（只在記憶體）。
- 錄影 → ffmpeg H.264（`crf 27–29`、`+faststart`、854×480 左右、10 秒內），每支約 1–2 MB；封面用 WebP。
- 角色動畫條：從使用者提供的圖集切站立 8 格＋攻擊格，WebP 無損，不改像素。

## 八、手機與可讀性

- 直向：主視覺用直式圖（角色已排好），章節列可橫向捲動，所有雙欄改單欄，按鈕不換行；橫向矮螢幕：主視覺縮小、隱藏大按鈕。
- 文字：一段不超過三行為原則；標題、短句、圖與影片交替。

## 附錄：官網職業資料比對（節錄）

```js
// node 比對 CINFO（遊戲）與 OL_CLASSES（官網）：desc、pts、role、st、diff、ult
const g = fs.readFileSync('src/game.js', 'utf8'); const i = g.indexOf('const CINFO = {') // 從這裡用大括號配對取出物件，再用 new Function 求值
```

## 修訂紀錄

- 2026-12-13：v1.16.0〈失落的王城〉正式發布。新增副本型專題（`sections`），遊戲內視窗、官網專題頁與首頁橫幅都支援；首頁二轉列改為只取職業型專題（最新大型改版不再是職業型時不會壞掉）。主視覺改用實機截圖：在本機演習戰用 CSS 隱藏 DOM 介面、每幀清空傷害數字、玩家無敵（`p.god`），HUD 一律裁掉。官網首頁同步：副本數 3×3、魂魄 20 種、各副本 2:30 小王名稱、新增王城副本卡（`build-assets.py` 加入王城怪物動畫條與地面）。
- 2026-12-12：v1.15.0 正式發布時照〈六〉做完一次。補上：快照檔（`data/*.js`）的 `?v=` 也要跟著加（第一次發布時漏了，發布後補成 v=3）；遊戲內視窗在 GM 正式站實測會跳、連到官網正式專題頁。
- 2026-12-12：建立。二轉大型改版專題「九誓覺醒」：公告分級、遊戲內大型改版視窗（Beta `?v=182`）、官網預覽站與改版專題頁、一份內容多通路、實機擷取流程。
