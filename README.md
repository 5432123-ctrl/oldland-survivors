# OLDLAND Survivors　奧蘭德：倖存者

OLDLAND 世界觀的倖存者類（survivors-like）網頁遊戲。獨立專案，不依賴也不修改原本的 OLDLAND（LineageWeb）。

## 執行

```
node server.mjs        # 或 npm start，然後開 http://localhost:5273
```

沒有相依套件、沒有建置步驟（純 HTML + Canvas 2D + JS）。任何靜態伺服器都能跑。

## 玩法

- 移動：WASD／方向鍵／在畫面上拖曳（手機可用）
- 翻滾：空白鍵（無敵閃避，2.2 秒冷卻）　暫停：Esc　靜音：M
- 攻擊全自動。撿經驗寶石升級，三選一：7 種武器（各 6 級）＋ 8 種被動（各 5 級），最多各帶 5 種
- 5:00 哥布林王、10:00 終焉・哥布林霸王——擊敗牠即勝利，可續玩無盡模式
- 金幣帶回主畫面，在「王國強化」買永久加成（存在 localStorage）

## 結構

- `index.html`、`src/style.css`：畫面與 UI
- `src/game.js`：全部遊戲邏輯。內容是資料表：`WEAPONS`、`PASSIVES`、`ET`（怪物）、`waveAt`（出怪節奏）、`EVENTS`（定時事件）、`META`（永久強化）
- `assets/`：從 OLDLAND 複製的素材，來源見 `ASSETS.md`
