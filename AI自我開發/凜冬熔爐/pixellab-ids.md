# 凜冬熔爐（第四章）：PixelLab 素材 ID（2026-12-21 起）

開工 2026-12-21 23:4x（本機），起始額度 2000.99 generations（本期 5000，12-30 重置）。

| 用途 | 鍵 | 角色 ID | 尺寸 |
|---|---|---|---|
| 霜原掠奪者（雜兵） | fraid | c180fb5c-a999-4db7-a5fe-221e42301fa1 | 96 |
| 霜牙狼人（狼群） | fwolf | aec38c9c-6b95-4be2-978b-4f3aa75e2f4d | 96 |
| 熔岩投彈手（拋射） | fbomb | 966593cb-8802-4113-8bfd-03a4401a7b0a | 96 |
| 霜咒薩滿（冰甲連結） | fsham | 849a358c-0787-4e7f-8d38-2144fb1ac006 | 96 |
| 冰甲巨魔（重裝） | ftroll | 2a281751-e034-4936-8e1f-a7985750abb1 | 128 |
| 凜冬獵首者（小王） | fhunt | d1323a8d-016f-440a-b1b5-0b97c1c7c8c6 | 128 |
| 熔心巨人（終局王） | fgiant | e067444b-d5e8-40c0-a97d-e52052336c2a | 192 |

地面（create_image_pro 512）：
- 雪原 forge-snow：46685dd6-9296-49b6-be1a-d8abfd621327
- 冰湖 forge-ice：fa5246f7-b7de-407d-999e-e86bbc22702e
- 熔岩灰地 forge-ash：9d3977f7-7521-4e00-88c0-cc5375468c9c

## 美術產線（2026-12-21～22，美術子代理）

額度：開始 1901.99 → 結束 1604.99，共用 297 generations（主產線 287／上限 420；裝備圖示 10／上限 90）。

### 怪物動作（pixminimax，keep_first_frame=false；動作群組 ID）
雜兵只做 S、SE、E、NE、N，西側三向在組圖時鏡像；BOSS（fhunt、fgiant）做滿 8 向。重做的方向放在 *2／*3 群組，組圖時覆蓋原方向（素材包/凜冬熔爐/staged/）。

| 鍵 | idle | walk | attack | hurt | death | 重做群組（覆蓋了哪些方向） |
|---|---|---|---|---|---|---|
| fraid | 9d03ea87-f824-45b8-8974-c58fc50f3e4b | 2f8bcc76-97d5-4393-a4bd-bfb212446466 | e082fba4-e858-49b9-bef5-265f858ab906 | bd228971-b8e5-403c-bffe-67157a900aa8 | e5255466-87d4-474a-8b07-8a736cc115f2 | walk2 aab25df0-4ca1-48f5-aa11-9a7258120563（E） |
| fwolf | e3f72dc3-dbd1-4f67-aaa0-ac0129ebd970 | 58f0956e-dcc3-448f-b2cd-1718e0206e9d | efd54ae4-14b6-4a79-9289-926b52dfe365 | 901fff8a-403d-495a-ab49-c912ae4125ab | fc9dfebc-3e49-4ac2-aaf0-8314f1d8dc97 | — |
| fbomb | ca77b232-78eb-4121-8ac0-91f8eedc5217 | 63d0b294-ffc1-437a-8316-dbb30c033b4b | 55eca0b6-c87a-4690-966d-16e01e78c1f8 | 30d1f5b4-9f32-47e6-9e46-677286167ea0 | 8d715a02-9edc-4a8a-8388-746cd70651dd | attack2 5de2b955-3111-40e3-bd9a-a8e67837d51b（N、NE；第 0–1 格換成 idle 第 0–1 格）；hurt2 e9d0759f-8d2e-4ad3-a058-04205ef109af（N，未採用；hurt N 第 3 格換成 idle N 第 0 格） |
| fsham | 8b451f1a-6ca7-4b01-8ae2-cce4ff3780b6 | 8d8a697d-dd6f-4bc7-a0c2-f41f025680a7 | 556fe3d8-1925-4007-9101-4f3c0fd5a832 | 42152076-ad1c-46d4-b492-9856b598b005 | 872ab2d7-8bcf-48a1-b53a-933b7f2a81c5 | attack2 4d189286-9941-4064-9b4f-09000e589833（S）；hurt2 da05dd6d-2e1e-4dd3-a786-d6df45e4ec8f（NE 拼接：hurt2 0–1＋原 hurt 3＋idle 0） |
| ftroll | 5bfbf17f-4171-47e4-ad41-551bcbc180bf | b86049a6-c51e-4470-9990-7c0dfda2caaf | fcea2d78-f395-4cd5-91ed-abbce81806e3 | 6059208c-cc54-4ab9-96f5-e2df5d495a4c | cc073414-1764-4c03-9f5c-07ce017c1fe9 | attack2 f1f04699-ed20-47a2-9bee-36a6c345177f（E）；walk2 10903e29-c8ab-47ca-a55a-b2831c26d2e6（未採用）；walk3 4a3d1b1e-a724-471f-ad75-8866e53d277b（E、SE，end_frame＝角色旋轉圖） |
| fhunt | 22c236eb-0cfb-433b-8b59-fd55fd6c2736 | b952fb97-36db-4f38-a1a1-7d123e48ce3b | 7987c40e-305e-4803-9ba2-63bc7fb133d1 | bbb8b663-af30-444f-a4fc-904135e41b36 | 89630486-384e-42e1-8d5d-32ca9ef90d14 | 無重做；E、NE 全部動作改用 W、NW 鏡像（旋轉圖的 E／NE 看不到標槍） |
| fgiant | 217e9a9c-f447-4b5a-8646-0acd707780cf | 0e098995-a98d-4f6a-b484-318f2eaebc02 | 33927cab-8ff2-440d-ace1-02f34cff0af4 | 2ca57bc7-c9a1-44c2-9d64-aa7f26d1f766 | 502ecce2-5aba-43dc-adb0-a830c0398096 | idle2 1814d121-b910-40f5-b758-f454caddb8eb（N 第 3–4 格換成 2、5；NW 用第 4–7 格來回播）；walk2 c3321864-0ded-4161-8c88-88ef83d55d24（N、NW、NE、E）；attack2 d1e15aef-0baf-4be7-88dd-2ca2d6700a4a（N 第 6 格換成 7；NW） |

### 地圖物件（create_map_object basic）
- 雕像 statue：e760dfc0-69f0-487c-b488-59c65e777c70（v1 aefc5532-10aa-490e-b7e6-6dac0fe7c18e 不用）
- 冰晶 crystal：7a4cd5bc-3120-4133-a5da-5123fa7b9286
- 鍛爐鐵砧 anvil：19db4420-59cc-4dba-9c40-e6256f351c1a
- 雪松 pine：805275da-f9e4-4052-bd2c-5bfa7fe40e95
- 熔岩噴口 vent：bd6ac5ac-3368-483d-a1fc-6fb40dc53a59
- 巨骨 bones：b3048a2f-90a3-4572-86c7-0f667f942eda（v1 a7cafc99-c4d0-46b8-9b7e-64d77624ecbe 不用）
- 方尖碑 obelisk：422923f2-c735-4c2d-83a1-af1d205a04cf
- 斷鏈 chain：fe0074bb-3457-43bd-9a48-76771ae99038（v1 01dd4eda-7348-4b36-b8dc-febc03c44b75 不用）
- 營帳 tent：ec10448a-c694-481b-b88d-65800be3751b
- 火盆 brazier：2a465880-d27a-4c74-b7ba-b4ddd11d2fcc
- 岩石 rocks：c30b1f50-d5b3-4626-8e6d-6fcb7f337aab
- 廢墟 ruin：5c2ed9f8-541f-449b-928b-b4e5410f73b9

### 地面細節（forge-floor.png）
- puddle 428fcda5-e12d-4d86-8ec5-2ed21302afb4
- drift 990207d9-48e1-44a3-8112-79893eaa8613（v1 2175b0ef-95a7-4c33-94dc-f80984c31f82 像海浪，不用）
- scorch fd33aed9-006d-4a63-84ca-298c5de84066（v1 17c3a8df-218e-48e2-83a2-ad03e220094e 像爆炸、v2 46c154b0-41db-4483-a4eb-c5270eebca25 像煙團，不用）
- shield b1f373ac-3b61-4499-bc1d-8d281eaba256
- tracks 760ccbbd-1132-45b6-b234-951212de46b0（v1 9371b719-faee-4817-bb7f-bde1ae1822fe 只有一個腳印、v2 2866c6a8-51bc-49ba-aac5-4ace28c526fe 方形色帶，不用）

### 章節圖示
- create_image_pro dc8ce9e7-5241-4b3b-b244-6f16e6a8b12d（素材庫 asset 887fb5ab-363c-5cbf-b38d-a5baaa685b77），16 張候選，採用第 7 張 → assets/ui/chap-forge.png

### 音樂
- 戰鬥 create_music：take1 a32e9cac-8bee-46bf-8c52-05eeff7a45e4、take2 8356657c-09cd-463a-9fe9-1a670b49cbe9（採用）→ make_music_loop 6fb0b1ca-cce1-4d6d-b55f-4e11ae65b262（採用，迴圈 56.169–164.777 s）／7d12bae5-9488-499b-94c1-c04dfc9955bc
- BOSS create_music：take1 d258710d-e39a-43f3-b592-9c694dbf6a3a（採用）、take2 e6ba1c5a-bcef-4f6c-bad6-608536edc69f → make_music_loop 0eae65b9-4f42-4125-86a4-7c610fa393c4（採用，迴圈 57.075–174.740 s）／e3322173-d3fc-4597-8f21-ea613fc4194f
- assets/audio/forge-battle.mp3、forge-boss.mp3 只有迴圈本體（loop-files 的 loop.ogg 轉 192 kbps MP3），可直接 loop=true 播放

### 第四章裝備圖示（loot2.png li 170–200）
- create_1_direction_object d05a7a16-bd1e-49c7-8a1e-d03a18043434（32×32，64 張候選，每件裝備 2 張：候選 2k、2k+1 對應 li 170+k；風格參考 loot2 第 161、166、140 格；10 generations）
- 採用的候選（li→候選編號）：170→0、171→2、172→4、173→7、174→8、175→10、176→12、177→15、178→16、179→18、180→20、181→22、182→24、183→26、184→28、185→30、186→33、187→34、188→36、189→38、190→40、191→43、192→44、193→47、194→48、195→50、196→52、197→54、198→56、199→58、200→61；全部候選在 素材包/凜冬熔爐/icons/candA/
