# 永夜聖所（第二章團本）PixelLab 素材 ID

2026-12-24 生成。原圖與中間檔在 `素材包/永夜聖所/`（不進倉庫）。

| 素材 | 種類 | ID |
|---|---|---|
| 冥魂（巫妖王第二、三型態，192px、8 向） | character | `e792b1d8-327b-40d4-b079-18a28c41e129` |
| 冥魂 idle（8 格） | animation group | `b403f60b-a437-4a42-b2c5-c1885592b951` |
| 冥魂 walk（8 格） | animation group | `f7bcfc29-4047-4dc8-b6f1-18e4f5ea2544` |
| 冥魂 attack（8 格） | animation group | `7a75ee1a-402c-4bd8-8cb4-ab42748d980d` |
| 冥魂 hurt（4 格） | animation group | `c3684dfc-1615-4d6d-84b1-ae7fca852b7c` |
| 冥魂 death（8 格） | animation group | `3a7010b6-1289-45d0-b1ec-f599233c52c7` |
| 聖所地面（512 → seamless 896） | image job | `51c9e23e-0173-44a0-8287-019274135332` |
| 魂燈 96×112 | map object | `e282a1bd-f4e5-4edc-883c-a43d86f9e660` |
| 祭壇（魂燈台）128×176 | map object | `96a5b862-a3e2-4622-80fe-f700f5c9cb18` |
| 方尖碑 128×208 | map object | `59abe371-c4ce-48d7-95b1-243b12c37bb5` |
| 圍牆 144×128 | map object | `735fb4da-04a5-4c1b-a608-cce7ebfe3608` |
| 命匣 128×160 | map object | `57026312-7673-4658-b889-9bf99344041d` |

處理紀錄：

- 動作全部 pixminimax、`keep_first_frame: false`、主體描述 "undead lich wraith in a hooded tattered cloak holding one large scythe"。
- **西向（west）五組動作都不用原圖**：idle／hurt 的鐮刀不見、attack 多了一個圓環。改用東向水平鏡像（`build_anim_sheets.py --trim --mirror`，先把 west 資料夾移開）。原圖留在 `素材包/永夜聖所/wraith/west-orig-*`。
- 格子 256 → trim 254；`SPR.rwraith = { cell: 254, ax: 127, ay: 219, s: 1.05 }`（和巫妖之軀一樣高，不放大）。
- 北向 death 第 4～5 格有黑色色塊（生成瑕疵），目前沒有重做。
- 地面：seamless 後亮度 ×0.8、飽和 ×0.9（聖所要暗）。
- 圖頁：`raid2_wraith`（idle／walk／attack）、`raid2_wraith2`（hurt／death）；`DSETS.raid2`。
