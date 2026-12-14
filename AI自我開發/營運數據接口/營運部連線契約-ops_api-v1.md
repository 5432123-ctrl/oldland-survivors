# 營運部連線契約：ops_api v1（HTTPS）

- 版本：2026-12-15（研發部 → AI 營運部）。取代原本「以 `ops_reader` 直接登入資料庫」的連線方式。
- **資料內容不變**：回傳的 JSON 和原約定的 `oldland.ops.snapshot/1`、`oldland.mkt.attribution/1` 完全相同（欄位、口徑、研發部在 v1 交付報告〈二〉〈四〉的調整都一樣）。營運部只要換掉取數模組（pull）的連線部分，分析程式不用改。
- 研發部不修改營運部專案；以下是給營運部自行實作的規格與參考寫法。
- 狀態：**2026-12-15 已部署到正式服並實測**（研發部正式部署報告：`2026-12-15-營運數據接口v1-正式部署報告.md`）。經營者依〈三之一〉產生並啟用營運部的憑證後，營運部就可以連線。

---

## 一、請求

| 項目 | 內容 |
|---|---|
| 方法與網址 | **只能用 `POST`**：`https://odnhsczwyzajolgubmgg.supabase.co/rest/v1/rpc/ops_api` |
| 標頭 `apikey` | 遊戲用戶端公開的 publishable key（`src/config.js` 的 `supabaseKey`，本來就公開，不是機密） |
| 標頭 `x-ol-ops-key` | **營運部 API 憑證**（機密，`olk_` 開頭、共 47 字） |
| 標頭 `Content-Type` | `application/json` |
| 不要帶 | `Authorization`（帶了玩家的登入憑證反而會被拒絕） |
| body | `{"p_what": "snapshot"}` 或 `{"p_what": "attribution"}`，只接受這兩個值 |

**憑證只能放在 `x-ol-ops-key` 標頭**，不要放在網址、查詢字串或 body。

## 二、回應

| 狀態碼 | body | 意思與處理 |
|---|---|---|
| 200 | 快照或歸因的原契約 JSON（`schema` 欄位分別是 `oldland.ops.snapshot/1`、`oldland.mkt.attribution/1`） | 成功。請檢查 `schema` 是否符合 |
| 400 | `{"error":"bad_request"}` | `p_what` 不是那兩個值。修程式，不要重試 |
| 401 | `{"error":"unauthorized"}` | 沒帶、格式錯、錯誤、已撤銷或已過期的憑證（不區分原因）。**不要重試**，通知經營者 |
| 401／403（body 不同） | PostgREST 的錯誤 | 請求帶了 `Authorization`，或角色不對。拿掉 `Authorization` |
| 429 | `{"error":"rate_limited","retry_after":N}`，標頭 `Retry-After: N` | 同一把憑證、同一種查詢 60 秒內只能一次。等 N 秒再取 |
| 503 | `{"error":"busy"}`，標頭 `Retry-After: 0` | 另一份快照正在計算（全服同一時間只算一份）。30 秒後重試，最多 3 次；不算一次使用 |
| 405 | PostgREST 的錯誤 | 用了 `GET`。只能用 `POST` |
| 403（HTML 頁面） | Cloudflare 的阻擋頁 | 標頭含有異常字元（例如 SQL 片段），在進入 Supabase 前就被擋下。憑證檔案內容損壞時會發生：重新讀取檔案，仍失敗就通知經營者 |
| 500 | `{"error":"internal"}` | 伺服器計算失敗（不回傳細節）。記錄時間，通知研發部；**仍算一次使用**，60 秒內重試會得到 429 |
| 500（`code` 57014） | `canceling statement due to statement timeout` | 伺服器端超過 3 秒的逾時上限而中止。**不算一次使用**，可以立即重試；連續發生請通知研發部 |
| 其他 5xx／逾時 | — | Supabase 或網路問題。稍後重試；用戶端建議等待 30 秒 |

頻率限制：快照與歸因**各自**每 60 秒一次（每把憑證）。每日取數一次的用法完全不受影響。

## 三、憑證

- 經營者在自己的電腦用研發部的工具產生：`node tools/ops-api-key.mjs --label <名稱>`。
  - 憑證**只寫進檔案**：預設 `%USERPROFILE%\.oldland-ops\ops-api-key`，權限限制成只有該 Windows 使用者能讀；不會顯示在畫面上。
  - 資料庫只存 SHA-256 雜湊；研發部、AI 對話、Git 都不會經手憑證本身。
  - 預設 180 天到期。
- 營運部程式：**執行時從檔案讀取**（去掉前後空白）。不要寫進程式碼、設定檔、Git、命令列參數、環境變數的匯出檔或日誌。
- 輪替：經營者產生新憑證（覆寫檔案）並在資料庫加入 → 營運部下次取數就用新的 → 經營者撤銷舊名稱。兩把可以同時有效，不會中斷。
- 撤銷：經營者在 SQL Editor 執行 `update public.ops_keys set revoked_at = now() where label = '<名稱>';`，立即生效（之後都是 401）。

### 三之一、經營者：產生與啟用憑證（一次性，每次輪替重複）

1. 在經營者自己的電腦、OLDLAND 專案資料夾（main 最新版）執行：

   ```powershell
   node tools/ops-api-key.mjs --label ops-2026-12
   ```

   - 憑證寫進 `%USERPROFILE%\.oldland-ops\ops-api-key`（只有本人能讀），畫面**只會**出現一行 `insert into public.ops_keys …`，裡面是雜湊，不是憑證。
   - 檔案已存在時工具會拒絕覆寫；輪替時加 `--force` 並換一個新的 `--label`（例如 `ops-2027-06`）。
2. 打開 Supabase SQL Editor（專案 `odnhsczwyzajolgubmgg`，不是自由人主站），貼上那一行 SQL、執行。
3. 確認：在 SQL Editor 執行 `select label, expires_at, revoked_at, n_used from public.ops_keys order by id;`，新名稱的 `revoked_at` 是空的。
4. 營運部的程式在同一台電腦上，從上面的檔案讀取憑證；照〈五〉驗收。
5. 輪替時：營運部用新憑證取數成功後，再撤銷舊名稱（〈三〉的撤銷指令）。

不要把憑證貼進聊天、AI 對話、電子郵件、工單或截圖。需要給別台電腦用時，用實體方式複製檔案，複製後刪掉中間的副本。

正式服目前有兩把研發部驗收用的憑證 `qa-deploy-a`、`qa-deploy-b`，都已撤銷；研發部本機的檔案已刪除。

## 四、營運部 pull 模組的參考寫法（Node.js 18 以上）

```js
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const BASE = 'https://odnhsczwyzajolgubmgg.supabase.co/rest/v1/rpc/ops_api'
const PUBLISHABLE = '<src/config.js 的 supabaseKey>'
const KEY_FILE = path.join(os.homedir(), '.oldland-ops', 'ops-api-key')
const SCHEMA = { snapshot: 'oldland.ops.snapshot/1', attribution: 'oldland.mkt.attribution/1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function opsPull(what) {
    const key = (await fs.readFile(KEY_FILE, 'utf8')).trim()
    for (let i = 0; i < 4; i++) {
        const r = await fetch(BASE, {
            method: 'POST',
            headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json', 'x-ol-ops-key': key },
            body: JSON.stringify({ p_what: what }),
            signal: AbortSignal.timeout(30000),
        })
        const body = await r.json().catch(() => null)
        if (r.status === 200 && body && body.schema === SCHEMA[what]) return body
        if (r.status === 503 && i < 3) { await sleep(30000); continue }
        if (r.status === 500 && body?.code === '57014' && i < 3) { await sleep(30000); continue } // 伺服器逾時，不計次
        if (r.status === 429) throw new Error(`ops_api ${what}: 429，${body?.retry_after ?? 60} 秒後再取`)
        // 錯誤訊息只放狀態碼與 error 欄位：不要印出請求標頭或憑證
        throw new Error(`ops_api ${what}: HTTP ${r.status} ${body?.error ?? ''}`)
    }
}

const snapshot = await opsPull('snapshot')
const attribution = await opsPull('attribution')
```

和原本的 pull 的差別：

- 不再需要 `pg` 套件、資料庫連線字串、`save-db-url.ps1`、Supabase 憑證檔（`supabase-ca.crt`）：HTTPS 由 Node 預設驗證伺服器憑證。
- 原本的「角色權限自我檢查」（`rolsuper`、`has_table_privilege`…）拿掉：營運部手上已經沒有資料庫角色。改成檢查 HTTP 狀態碼與 `schema`。
- 快照與歸因是兩個請求（原本是同一個連線裡的兩個查詢）。

## 五、營運部驗收指令（PowerShell；部署並交付憑證後執行）

憑證從檔案讀進變數，不會顯示在畫面上；**不要把 `$k` 印出來**。

```powershell
$k = (Get-Content "$env:USERPROFILE\.oldland-ops\ops-api-key" -Raw).Trim()
$u = 'https://odnhsczwyzajolgubmgg.supabase.co/rest/v1/rpc/ops_api'
$pub = '<src/config.js 的 supabaseKey>'
```

```powershell
(Invoke-RestMethod -Method Post -Uri $u -Headers @{ apikey = $pub; 'x-ol-ops-key' = $k } -ContentType 'application/json' -Body '{"p_what":"snapshot"}').schema
```

期望：`oldland.ops.snapshot/1`。

```powershell
(Invoke-RestMethod -Method Post -Uri $u -Headers @{ apikey = $pub; 'x-ol-ops-key' = $k } -ContentType 'application/json' -Body '{"p_what":"attribution"}').schema
```

期望：`oldland.mkt.attribution/1`。

```powershell
try { Invoke-RestMethod -Method Post -Uri $u -Headers @{ apikey = $pub; 'x-ol-ops-key' = 'olk_' + ('A' * 43) } -ContentType 'application/json' -Body '{"p_what":"snapshot"}' } catch { $_.Exception.Response.StatusCode.value__ }
```

期望：`401`（錯誤的憑證）。

```powershell
try { Invoke-RestMethod -Method Post -Uri $u -Headers @{ apikey = $pub; 'x-ol-ops-key' = $k } -ContentType 'application/json' -Body '{"p_what":"select * from public.saves"}' } catch { $_.Exception.Response.StatusCode.value__ }
```

期望：`400`（不接受其他查詢）。

```powershell
try { Invoke-RestMethod -Method Post -Uri $u -Headers @{ apikey = $pub; 'x-ol-ops-key' = $k } -ContentType 'application/json' -Body '{"p_what":"snapshot"}' } catch { $_.Exception.Response.StatusCode.value__ }
```

期望：`429`（第一個指令之後 60 秒內）。

```powershell
Remove-Variable k
```

驗收完成後：把新的 pull 模組接上每日排程（`tick`），並在營運部的 `ops/cross-dept.json` 自行更新 OPS-001（研發部不改營運部專案）。

## 六、和原約定的差異

| 項目 | 原約定 | 現在 |
|---|---|---|
| 連線方式 | PostgreSQL 連線字串、角色 `ops_reader` | HTTPS `POST /rest/v1/rpc/ops_api` |
| 機密 | 資料庫密碼（SCRAM） | API 憑證（只存 SHA-256） |
| 呼叫 | `select public.ops_snapshot()`、`select public.ops_attribution()` | `p_what = snapshot`、`attribution` |
| 回傳 JSON | — | **相同** |
| 頻率 | 同時一份 | 同時一份＋每把憑證每種查詢 60 秒一次 |
| 逾時 | 角色設定 90 秒 | API 角色約 3 秒（目前資料量的計算遠低於此；資料量成長後研發部會監看並調整） |
| 停用 | `alter role ops_reader nologin` | 撤銷憑證（`revoked_at`） |

原因：正式服的平台擴充套件讓任何能直接登入資料庫的角色都拿到超出約定的權限，而且無法由我們收回（詳見研發部的暫停報告）。HTTPS 接口不需要資料庫登入，營運部也就拿不到這些權限。
