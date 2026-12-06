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
    epoch: 2
}
