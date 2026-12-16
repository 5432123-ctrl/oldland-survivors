// OLDLAND Survivors — 公開測試服（https://play.oldland.tw/）的後台設定。
// tools/play.mjs 部署時把這個檔案寫成公開測試服的 src/config.js；內測服／Beta 開發服用的是 src/config.js（另一套資料庫）。
// supabaseUrl / supabaseKey：公開測試服「專用」Supabase 專案的網址與 publishable key（公開值；service_role / secret key 絕對不能放進來）。
//   專案 oldland-public（hgtxlzpjnnsxakbiwycr，OLDLAND Survivors 組織，Free，Seoul；2026-12-16 建立）。絕對不能填內測服的專案，tools/play.mjs 也會擋。
window.OL_CONFIG = {
    supabaseUrl: 'https://hgtxlzpjnnsxakbiwycr.supabase.co',
    supabaseKey: 'sb_publishable_BKeYA4OggIG3uJbAovr1rQ_Leiq1Siy',
    accountsPublic: true,
    // epoch：這套資料庫的資料世代（game_config.epoch）。七日刪檔封測結束、執行 supabase/reset-season.sql 之後改成新的世代。
    epoch: 1,
    // env／lobby／label／beta：見 src/config.js 的說明。公開測試服：自己的大廳頻道 pub1、沒有 /beta/ 開發服。
    env: 'public',
    lobby: 'pub1',
    label: '',
    beta: false,
    // mqtt／mqttOn：自架大廳中繼（見 src/config.js 的說明）。公開測試服整個環境都用自架。
    mqtt: 'wss://mqtt.oldland.tw/pub',
    mqttOn: 'all'
}
