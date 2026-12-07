---
name: 生成新副本
description: OLDLAND Survivors 新副本美術的自主生成經驗庫。使用者給一個主題（例如「地底墓地 亡骨墓穴」），就用 PixelLab 自行完成地面、地圖物件、怪物與怪物動作，預設不逐階段等確認。內容是累積下來的經驗、已驗證的做法、相容性要求與腳本；副本設計（怪物數量、種類、物件）只是參考，每個副本應該有自己的特色。使用者說「生成新副本」「做一個新地圖／新副本」或給出副本主題時使用。
---

# 生成新副本：經驗庫

> 這份文件是**經驗的累積**，不是固定規格。
> - **必須遵守**的只有〈相容性要求〉——那是遊戲程式與專案慣例真的會依賴的東西。
> - 〈已驗證的做法〉是目前最可靠的工具用法，可以改進，改了就更新這裡。
> - 〈設計參考〉只是過去副本的例子；新副本請依主題自由設計數量、種類與風格。
> - 每做完一個副本，在〈經驗紀錄〉追加一段，必要時回頭修正前面各節。

## 工作模式

- **預設自主生成**：拿到主題就從頭做到尾，不逐階段停下來等確認。使用者想參與美術設計時會主動說，那時再改成照他的指示、在他指定的地方停下來。
- **自己當審稿人**：每一步產出都自己看過（預覽圖、逐方向檢查）。有明顯瑕疵就自己重做或換描述，不必問；重做的理由與次數寫進最後的回報。
- **只在這些情況才問使用者**：主題本身有歧義到會做錯方向、預估花費遠超過平常（見〈額度〉）、或需要改遊戲程式。
- **完成後一次回報**：做了什麼、每樣東西在哪（可點的相對路徑）、花了多少 generations、已知瑕疵、可以接著做的事。
- 預設**只做美術資產**，不改 `src/`；接進遊戲是另一個任務，使用者要求才做。
- 不寫公告（news），除非使用者要求。
- **上線順序（硬性）**：
  1. 接進遊戲的新副本一律先加 `test: true`，只有開通測試模式的帳號（`?tester=<測試碼>`）能玩。
  2. 公告先放在 `src/news.js` 底部的「待公開」區。
  3. 使用者用測試帳號測完、說可以，才開放 `open: true` 並發公告。「更新線上版本」指的是部署測試版，不是對所有玩家開放。

## 相容性要求（必須遵守）

### 地面
- 遊戲的地面是把**一張正方形圖**以 `gi.width` 為間距重複鋪滿鏡頭（`src/game.js` render 的 `// ground` 區段），所以圖**必須正方形、四邊無縫**。
- 不要有一眼就認得出的大型單一地標（會每隔一張圖重複出現）、不要邊框或暗角、整體明暗均勻。
- 難度會在地面上疊 `tint.ground`（color + multiply），底圖不要暗到疊完變全黑。
- 最終邊長落在約 900–1300px（草地 1254、墓穴 896）；太大沒有更清楚，只吃記憶體。

### 角色與怪物 sprite
- 方向順序（全專案一致）：**下、左下、左、左上、上、右上、右、右下**＝ `south, south-west, west, north-west, north, north-east, east, south-east`。
- 遊戲格式 sprite sheet：**列 = 動作 × 8 + 方向，欄 = 格**，每格同樣大小。動作順序沿用 `ROW`：idle、walk、attack、hurt、death（騎士/法師另有 roll）。
- 每格大小、腳底錨點、縮放、每動作格數由 `src/game.js` 的 `SPR`（`cell / ax / ay / s / nf`）描述；新素材的格數跟預設 `NF` 不同時，要用 `nf` 指定。
- 視角：low top-down（約 20° 的 3/4 視角）、黑色單色外框、透明背景——跟現有角色站在一起才不突兀。

### 地圖物件
- 透明背景、high top-down 視角，跟城鎮物件 `assets/props/oldland-central-*` 一致。

### 檔案與版本管理
- `素材包/` 是**原始素材區，被 `.gitignore` 排除**（刻意的）：PixelLab 原始下載、ZIP、預覽圖都放這裡。
  - 地面、物件：`素材包/Map/<副本名>-地面-*.png`、`素材包/Map/<副本名>-物件-<中文名>-<寬>x<高>.png`
  - 怪物：`素材包/角色/<副本名>怪物/`（`Oldland_<怪名>.zip`、`<怪名>/<方向>.png`、`<怪名>/animations/...`）
- **進版本管理的是 `assets/` 裡的遊戲用版本**，並在 `ASSETS.md` 記一列「這裡的路徑 → 素材包來源 → 授權」（PixelLab 使用條款）。命名用英文：
  - `assets/ground/<副本id>-1.png`
  - `assets/props/<副本id>-<物件英文名>-<寬>x<高>.png`
  - `assets/sprites/<副本id>-<怪物英文名>.png`（只有做好動作的怪物才放；只有站姿的先留在素材包）
- 這份 Skill 本身放在 `AI自我開發/生成新副本Skill/`（有進版本管理）；`.claude/skills/new-dungeon/SKILL.md` 只是讓 Claude Code 找得到它的入口。
- Commit 時遵守使用者的 git 習慣；不要 push，除非使用者要求。

## 已驗證的做法

### 額度
- 開工先 `get_balance`。一個完整副本（地面 + 10 物件 + 5 怪 + 5 怪 × 5 動作 × 8 方向）約 **300 generations**。預估明顯超過（例如超過 500）或剩餘額度不夠時，先告訴使用者再做。

### 地面（`create_image_pro` + `scripts/seamless.py`）
- `create_image_pro`，`width=512, height=512, no_background=false`：25 generations、1 張。可以同時開 2 張不同描述來挑。
- prompt 的有效寫法：`Seamless tileable top-down ground texture of <地面>. <材質與散落小物>. Small details evenly distributed over the whole image, no big objects, no walls, no border, no vignette, even lighting, <明暗> muted palette of <色調>. Straight top-down view, soft painterly pixel art, game ground tile.`
- **生成的圖本身不會真的無縫**，一定要處理：
  ```
  python -I scripts/seamless.py in.png out.png 64 2 --preview
  ```
  用最小誤差切線把對邊接起來（不混色、不糊），寬高各減 64，再最近鄰放大 2 倍（512 → 896）。腳本會印出「接縫差異 vs 一般相鄰差異」，兩者接近就是成功；`--preview` 會輸出 2×2 拼接圖，自己看一眼。
- 放大 2 倍是因為遊戲畫地面時開著平滑，原尺寸會糊。

### 地圖物件（`create_map_object`）
- basic 模式，每件 1 張，約 40 秒，費用低；10 件可以一次全開。
- 好用的參數：`view="high top-down"`、`detail="high detail"`、`shading="detailed shading"`。
- 畫布依形狀給長方形並留一點邊（直立物 128×160、176×240；橫躺物 208×160、224×192；小物 112×112）。
- prompt 帶上副本的色調關鍵字，整組才會統一。
- 下載：`https://api.pixellab.ai/mcp/map-objects/<id>/download`（直接是 PNG）。
- 總覽：`python -I scripts/contact_sheet.py out.png a.png b.png ...`

### 怪物（`create_character`，V3）
- `mode="v3"`、`view="low top-down"`、`detail="high detail"`、`outline="single color black outline"`。
- 費用：96px 3 generations、192px 6 generations；約 2–3 分鐘。
- V3 從純文字只能做**人形**。四足或怪形要先用 `create_image_pro_flash` 畫正面圖，再用 reference 轉向。
- prompt 用 `small chibi ...` 起頭最接近現有怪物的比例；`imposing chibi ... boss` 適合王。
- 武器數量要寫死（`holding ONE ...`），不然可能多拿一把。
- **V3 角色幾乎塞滿畫布**（96 格裡約 85px），比哥布林（96 格裡約 50px）大很多；接進遊戲時用 `SPR.s` 縮（一般怪約 0.6、192 的王約 0.75），或生成時就用較小的 size。
- 下載：`https://api.pixellab.ai/mcp/characters/<id>/download`（ZIP：`<state>/rotations/<方向>.png`、`<state>/animations/<動作>/<方向>/frame_NNN.png`、`metadata.json`）。
- 8 方向總覽：`python -I scripts/contact_sheet.py --chars out.png <怪物資料夾> ...`

### 怪物動作（`animate_character`，PixMiniMax）
- `mode="pixminimax"`、`keep_first_frame=false`（才會剛好是指定格數），帶 `subject_description`（一句名詞片語）。`animation_name` 用英文小寫。
- 格數必須是 4 的倍數。目前用過：idle 8、walk 8、attack 8、hurt 4、death 8。
- 費用：96px 的 4 或 8 格每方向 1 generation；一隻怪 5 動作 × 8 方向 = 40。
- 輸出畫布會擴大，而且**同一隻角色不同方向的大小可能不同**：96 的角色會出現 124 / 128 / 132 混用，192 的角色是 256。排 sheet 時一定要以畫布中心對齊（腳本已處理）。
- **帳號同時最多 10 個 job**：一次送 8 方向會佔 8 格。做法是「等到有 N 格空出來就補 N 個方向」：把一個動作拆成幾次送，剩下的方向用同一個 `animation_group_id` + 同一個 `animation_name` 補進同一組。四隻怪 160 個 job 這樣排大約 40 分鐘。
- 每方向約 1 分鐘（偶爾單一方向會拖到 2–7 分鐘）。用 `wait_for_jobs` 等，不要自己輪詢。
- **每個動作描述結尾都加 `Keeps facing the same direction the whole time.`**——加了之後背面方向轉頭的情況大幅減少（160 組只剩 4 組，全是 attack / hurt）。
- **重做單一方向**：同一組再送同一方向會被略過、不會覆蓋。要先 `delete_animation(character_id, animation_group_id, direction=...)` 刪掉那個方向，再用同一組 id 補送。重做時把朝向寫死在描述開頭，例如 `seen from behind with its back and cape to the camera: ... never turns around.` 或 `facing up and to the right, away from the viewer: ... never turns to face the viewer.`
- 檢查（免費、不用下載）：`pixelart_workbench join character:<id>:<方向>:<動作> ... --as rows`。整張不能超過 1024px，132 格的幀一張最多 7×7，大的怪改用下載後的預覽圖檢查。
- 整理：下載 ZIP 解壓後
  ```
  python -I scripts/build_anim_sheets.py <解壓後的 state 資料夾> <輸出資料夾> <怪名> [--trim]
  ```
  產生每個動作的 8 方向預覽，以及遊戲格式 sprite sheet（列 = 動作×8+方向）。大型怪加 `--trim`，格子會依實際用到的範圍對稱裁小、中心錨點不變（巫妖王 256 → 228，sheet 從 2048×10240 變 1824×9120，像素零損失）。**任何一邊超過 8192 就要拆**（手機 GPU 貼圖上限）：巫妖王 1824×9120 依動作拆成 5 張 `<名>-<動作>.png`，`SPR` 標 `split: true`，`drawSpr` 會改讀 `IMG['<key>_<動作>']`、列 = 方向。
- 動作描述的有效寫法（換成這隻怪的武器和特徵）：
  - idle：`idle stance, subtle breathing sway, <特徵> bobbing slightly, <武器> held low, loops back to start`
  - walk：`walking forward in place with <步伐風格> steps, legs alternating, arms swinging slightly, seamless walk cycle loop`
  - attack：`raises the <武器> and swings it forward in a fast <方向> slash, then returns to ready stance`
  - hurt：`gets hit, body jolts and recoils backward, <頭部> snaps back, then recovers to standing`
  - death：`staggers, then collapses <死法>, <裝備> dropping, ends lying still`

### 自我檢查清單
- 地面：腳本印出的接縫差異接近一般差異；2×2 預覽看不到接縫或明顯的重複地標。
- 物件：背景乾淨透明、沒有殘留、色調沒有特別跳出整組。
- 怪物：8 方向是同一隻、沒有破圖；尺寸跟定位相符（王明顯較大）。
- 動作：**背面方向（north / north-east / north-west）的頭有沒有轉向鏡頭**；idle、walk 頭尾接得上；death 最後是靜止倒地；每方向格數一致（`build_anim_sheets.py` 會印出來，缺方向會列 MISSING）。

## 設計參考（不是規格）

以下只是過去副本的做法，給新副本參考。依主題自由決定數量、種類、比例；不同副本有不同特色反而更好。

- **怪物定位**：哥布林之夜和亡骨墓穴都用了「雜兵 / 快速型 / 遠程 / 坦克 / 王」五種，對應 `GOBLIN_DIFFS` 的 `names`。新副本可以更多、更少，或是完全不同的組合（例如自爆型、召喚型、飛行型）。
- **物件組合**：亡骨墓穴是 2–3 個大地標、4–5 個中型、2–3 個小物，其中有光源（火盆、燭台）。光源對暗色地圖很有幫助，但不是必須。
- **色調**：先為副本定一組 3–5 個色調關鍵字，所有 prompt 都帶上，整體會統一。
- **精英與戰地寶箱（長期原則，細節見經濟 Skill 原則 38～44）**：精英要是玩家願意主動追擊的目標；事件表（`EVENTS`）裡固定登場的精英用 `spawnEnemy(type, { elite: true, ev: true })`，必掉戰地寶箱，給玩家穩定的期待；混在怪群的隨機精英照難度的 `ech` 機率掉，保留隨機趣味。戰地寶箱只是單場 BUFF，和裝備、強化石等永久資源分開設計。新副本的時間軸或精英數量和既有副本不同時，要重新算每場期望寶箱數（固定精英數 + 隨機精英期望 × `ech`），對照經濟 Skill 的目前基準。

### 例：亡骨墓穴（第二章・地底，2026-12-05）
- 色調：冷灰藍石、塵土棕、骨白、幽綠光
- 地面：碎石板 + 泥土 + 散落骨頭（896 無縫）
- 物件：騎士石棺、哭泣天使像、斷裂石柱、骸骨木棺、傾倒墓十字群、骷髏墓碑、骷髏堆、冥火火盆、骷髏燭台、骨灰罐
- 怪物：骷髏兵（雜兵）、食屍鬼（快速）、亡靈術士（遠程）、墓穴守衛（坦克）、亡骨巫妖王（王，192）

### 例：亡骨巫妖王（終局王的技能組，2026-12-05）
- 做法：每招都是「起手 → 預警 → 判定」，判定一律照畫出來的範圍。顏色語言全遊戲統一：紅 = 受傷、藍 = 安全、綠 = 凋零（`tgAdd(x, y, R, life, c)`、`hazard(..., { c, spr })`）。
- 招式：慢速扇形彈幕、成排依序爆開的骨刺、召喚（裂隙特效就是預警）、地面持續區域（緩速＋扣血）、鎖鏈拉人（翻滾掙脫）、貼身太久會瞬移。
- 階段：血量門檻觸發，`hitEnemy` 會把血量卡在門檻，一次打不穿，每個階段一定會出現。60% 無敵儀式（打碎 3 個「魂匣」怪 → 破綻 5 秒，受傷 ×1.5），25% 全場大招（只有藍圈安全），第三階段冷卻縮短、招式變形。
- 王在場時怪潮降到 35%（`director` 的 calm），預警才看得清楚，手機也比較順。
- 新的王可以完全不同；可以重用的是 `lichAI` 的骨架：`cds` 個別冷卻 + `gcd` 招式間隔 + 不連放同一招 + `LICH_START`（預警）/`LICH_FIRE`（判定）兩段。

## 腳本（`scripts/`，只依賴 Pillow，用 `python -I` 執行）

| 腳本 | 用途 |
|---|---|
| `seamless.py in out [band=64] [scale=2] [--preview]` | 讓地面四邊無縫，印出接縫檢查數據；`--preview` 另存 `_2x2.png` |
| `contact_sheet.py out.png img1 img2 ...` | 物件總覽圖（自動排兩列、底部對齊） |
| `contact_sheet.py --chars out.png <怪物資料夾> ...` | 每隻怪一列 × 8 方向 |
| `build_anim_sheets.py <state資料夾> <輸出資料夾> <怪名> [--trim]` | 動作預覽 + 遊戲格式 sprite sheet；幀以畫布中心置中（混合尺寸可用）；`--trim` 對稱裁小格子；缺方向會印 MISSING |

腳本可以改進或新增；改了就更新這張表和〈經驗紀錄〉。

## 經驗紀錄（每次實作後追加）

### 2026-12-05 亡骨墓穴（第一次，逐階段人工確認模式）
- 地面：`create_image_pro` 512 生成的圖本身不無縫，跑 `seamless.py` 後接縫差異 14.5，一般相鄰差異也是 14.5。兩張同時生成時，一張約 5 分鐘完成，另一張卡了 15 分鐘以上——不要死等，先處理先完成的。
- 地面細節（頭骨、骨架）比草地顯眼，重複感較強；之後可以疊隨機 decal 或撒物件打散。
- 物件：10 件一次開，約 40 秒全部完成，風格一致。橘色陶罐在暗色地面上偏亮。
- 怪物：V3 一次開 5 隻沒問題。巫妖王描述「一把權杖」，結果拿了兩把法杖 → 之後武器要寫 ONE。
- 動作（只做了骷髏兵）：一次送兩組 8 方向被拒（10 job 上限），改成分批。north-east 的 hurt 中間那格頭轉向鏡頭，其餘 39 組正常。hurt 4 格的幅度偏小。
- 花費：地面 50、物件約 10、怪物 18、骷髏兵動作 40。
- 之後改為預設自主生成，使用者想參與時才會主動提出。

### 2026-12-05 亡骨墓穴：補完其餘 4 隻怪物動作（第一次自主模式）
- 範圍：食屍鬼、亡靈術士、墓穴守衛、亡骨巫妖王，各 5 動作 × 8 方向 = 160 組，PixMiniMax。
- 動作描述依怪物定位調整：食屍鬼用爪擊、亡靈術士用法杖施法（綠色魔法爆發）、墓穴守衛用雙手錘砸地、巫妖王用權杖放魂火；死亡分別是撲倒、法袍塌成一堆、跪倒後前傾、散成骨頭與王袍。
- 每個描述都加了 `Keeps facing the same direction the whole time.`：160 組裡只有 4 組轉身（亡靈術士 north-east 的 attack 與 hurt、墓穴守衛 north 與 north-west 的 attack）。用「刪掉單一方向 + 把朝向寫死在描述開頭」重做，north 與亡靈術士 hurt 完全修好；守衛 north-west attack 砸地時身體仍偏轉約 45°（看不到臉）、亡靈術士 north-east attack 最後一格頭骨稍微轉向鏡頭，判斷為可接受的小瑕疵。
- 發現：同一隻角色不同方向的動作畫布大小不一（124 / 128 / 132），原本的 `build_anim_sheets.py` 用左上對齊會讓角色在不同方向跳位 → 改成以中心對齊，並加 `--trim`。用骷髏兵驗證：改版後輸出跟已提交的 sheet 逐像素相同。
- 巫妖王（192）的動作畫布是 256，原始 sheet 2048×10240、5 MB 等級；`--trim` 後 1824×9120。接進遊戲前要評估要不要拆成多張或縮小 `s`。
- `pixelart_workbench join` 單張上限 1024px，6 列 132 格就超過；大量檢查改用下載後的預覽圖，並把「背面三個方向」單獨裁出來放大看最有效率。
- 花費：動作 160 + 重做 4 = 164 generations；全程約 50 分鐘，主要在排隊。
- 已接進遊戲：見下一段。

### 2026-12-05 亡骨墓穴接進遊戲 + 亡骨巫妖王技能組（自主模式）
- **接進遊戲的清單**：
  - `ET` 加怪，注意觀戰封包的種類只有 4 bits，最多 16 種，目前用了 13。
  - `SPR` 的錨點：`ax` = 格寬一半；`ay` = 所有 idle 幀最低的不透明像素再減 1–2。
  - `DUNGEONS` 要填 `wave`、`events`、`diffs`、`mobs`、`ground`、`props`、`king`、`lord`、`elites`、`set`。
  - `SET_IMAGES[set]` 只在進場或觀戰時下載。
  - 地圖物件不是正方形時，表裡要帶 `h`，`base` 用 bbox 底邊除以圖高。
- **縮放**：V3 怪約 86px 高，哥布林約 50px，所以一般怪 `s` 約 0.72–0.75、坦克 0.95、巫妖王（182px 高）1.05。
- **8 幀動作**：render 的走路、攻擊、死亡幀數原本寫死 6 幀，已改成依 `nf` 換算。蓄力（`state='wind'`）播攻擊前半，出手（`recover`）播後半。
- **VFX 用 `vfx_workbench`，不扣點數**：
  - 流程：`start` → `add_part`（給 colour 5 色 ramp）→ 看圖 → `export`，下載 `https://api.pixellab.ai/mcp/pixel-tools/<image id>/<name>.png|json|gif`。
  - JSON 有 anchor，sheet 是固定格寬、無間距，`FXD` 直接填 `[寬, 高, 每列, 總數, anchor x, anchor y]`。
  - 好用的 part：`magic_orb`（彈道，朝 +x，畫的時候 rotate）、`earth_spike`（改骨白色就是骨刺）、`spawn_rift`（召喚）、`fire_blast` + `shockwave_ring`（爆炸）、`flame_ring`（魂火環 / 護罩）。
  - 爆炸尾端的空白幀不用重做，遊戲裡用 `f1` 截掉就好。
- **觀戰相容**：
  - 新的 fx type 要加進 `FX_TYPES`；新的子彈種類加進 `SHOTK`。
  - 預警圈帶 `c`（顏色），一個快照最多 48 個。
  - 王的旗標（無敵 / 破綻）放在 `head.b[2]`。
  - 驗證方法：
    1. 把 `NET.c` 換成假的、能記下 `pub` 內容的物件，`SPEC.viewers` 一直塞一個觀眾，讓遊戲真的跑幾十秒，把快照存進 localStorage。
    2. 開第二個分頁 `enterTown` → 假 `NET.c` + `NET.others` → `watchStart`。
    3. 每 200ms 餵一個快照給 `specRecv`。
- **平衡測試**：
  - 用 `__game.step` 加自動選升級（`choose` 有 350ms 鎖，要 await），十分鐘大約 25 秒跑完。
  - 一開始巫妖王 9500 血，貼身 24 秒就死，還跳過第二階段 → 改成 30000 + 階段門檻。
  - 用「走向王、儀式時去打魂匣、末日時走進最近藍圈」的簡單機器人跑：約 130 秒，各階段都出現；不閃其他招式會吃到約 2 倍最大生命的傷害，但被回血抵銷 → 攻擊 22 → 26。
- **注意**：在瀏覽器裡用 `javascript_tool` 跑多行時，行首是 `(` 的物件字面值會被接成上一行的函式呼叫，句尾要加分號，或先 `const out = {...}; out`。
- **花費**：VFX 0 generations。巫妖王相關全部用已有素材，沒有新生成角色。
