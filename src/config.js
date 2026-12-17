// OLDLAND Survivors — 後台設定
// supabaseUrl / supabaseKey：OLDLAND Survivors 專用 Supabase 專案的網址與 publishable（anon）key。
//   這兩個值本來就是公開的（資料靠 RLS 保護），可以放在原始碼；service_role / secret key 絕對不能放進來。
//   兩個都必須設定：v1.0.6 起沒有本機訪客模式，連不上帳號伺服器就無法進入遊戲。
// accountsPublic：false 時只有測試模式的瀏覽器看得到登入按鈕（已登入的人不受影響）；使用者確認後才改成 true 並發公告。
window.OL_CONFIG = {
    supabaseUrl: 'https://odnhsczwyzajolgubmgg.supabase.co',
    supabaseKey: 'sb_publishable_1JHk3BQxq09rIn_TOEjMMw_pkrHYN9X',
    accountsPublic: true,
    // epoch：資料世代（封測換版重置用）。和伺服器 game_config.epoch 一致；執行 supabase/reset-season.sql 重置之後改成新的世代。
    //   這台裝置上世代不同的訪客存檔與帳號快取會被封存（留在 localStorage 的 …-ep<舊世代>，遊戲不再讀取），不能轉移成新角色。
    epoch: 2,
    // 環境（2026-12-16 起三套：Beta 開發服／內測服／公開測試服）。同一份程式部署到不同站台時，只有這個檔案不同：
    //   env：'internal' 內測服（原正式服：原網址、原帳號與資料；/beta/ 開發服共用這份設定與資料庫）／'public' 公開測試服（play.oldland.tw，獨立資料庫；設定在 env/public.config.js，由 tools/play.mjs 寫進部署）。
    //   lobby：大廳即時頻道代號（城鎮、聊天、提示、觀戰、團本都走它）。每一套資料庫要用不同的代號，玩家才不會看到另一套伺服器的人；/beta/ 固定用 beta1。
    //   label：標題畫面版本號後面顯示的伺服器名稱（空字串＝不顯示）。
    //   beta：這一站有沒有 /beta/ 開發服（GM 的全服提示要不要同時送到 beta1）。公開測試服沒有。
    //   之後增加正式伺服器或同服分流：每一台伺服器＝一份這樣的設定（資料庫＋頻道代號）；選服介面與分流系統尚未開發。
    env: 'internal',
    lobby: 'town1',
    label: '內測服',
    beta: true,
    // mqtt：自架大廳中繼的入口（2026-12-16，tools/mqtt/；要登入憑證、每個環境一個入口）。mqttOn：'beta'＝只有 /beta/ 與本機開發用自架／'all'＝整個環境都用（內測服 2026-12-17 起 all，?v=247；之前用公共 broker）。
    mqtt: 'wss://mqtt.oldland.tw/int',
    mqttOn: 'all'
}
