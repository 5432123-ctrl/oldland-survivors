# 失落的王城：PixelLab 素材 ID（2026-12-13）

開工 09:46:34（本機），起始額度 2782.99 generations。

| 用途 | 鍵 | 角色 ID | 尺寸 |
|---|---|---|---|
| 第一副本小王 哥布林法師（使用者設計，只做動作） | gmage | c95323ee-33f4-4135-ac28-e6947c03ce86 | 96 |
| 第二副本小王 喪鐘守墓人 | knell | 3d1516eb-2422-4b1d-b621-3e7461d95283 | 128 |
| 詛咒步兵 | kfoot | 226b3f39-f66a-4bd9-908e-94657efb173b | 96 |
| 王城弩手 | kxbow | f3400dba-1122-46f1-a0f6-65d2f9012b77 | 96 |
| 突擊槍兵 | klance | 9fe9ab73-b3f5-4bc0-9e3f-3a0dadf8860b | 96 |
| 皇家盾衛 | kshield | 0e9af731-ed2e-4bc0-a884-cd74fea914ca | 96 |
| 詛咒旗手 | kbanner | 21e3e5ae-8a35-48f2-8e27-5950f13025f6 | 96 |
| 王城處刑人（小王） | kexec | ba6ede03-caff-42e2-971a-a4200d032ae4 | 128 |
| 墮落之王（終局王） | fking | 0b5713dc-6c38-44a3-b364-71c99aadd428 | 192 |

重做：詛咒旗手 v2 eb9d860f-dd8f-481a-9c0f-792d8639dd0a（第一版戴王冠，像國王）；喪鐘守墓人 v2 70785aaa-439d-4d1e-b14e-32502ea0bdec（第一版拿兩把鐘錘）。

動作群組（animation_group_id）：
- gmage idle e55617e0-7eb3-40e5-a13e-765858c42480（8 方向）
- gmage walk 1c8709f9-98f3-4173-a9e0-c83d356c1e36
一般怪只做 5 方向（south, south-east, east, north-east, north），西側用 build_anim_sheets.py --mirror 翻轉；王（gmage、knell、kexec、fking）做滿 8 方向。
- gmage attack 227acdf9-a9c9-4aa2-9534-634f1ba90cb9 / hurt 176251fd-7155-4176-b692-b2df2719eb4f / death 1a0110ca-7513-47bf-9470-c2ba485b34a7（全部 8 方向送出）
- knell(v2) idle c01b3c45-c96b-41b3-9403-4ba6c81a184d（已送 S/SE/E）
- knell walk 5bfa7bde-94db-4045-bc6b-e8cd25f183c1 / attack f1049ddb-0fab-42ba-bb1f-e1746f28ec77 / hurt 54e0baf3-0585-4e6c-8f2f-48197ec6cd8f / death aacd2762-abf6-43dd-91f4-0e10c2c8143e
- kexec idle b4c25f34-40e2-451a-8150-def7952f8d2d / walk 840ea594-2fd9-4f0b-8e85-654323b2ae03
- kexec attack e42af323-7304-4f15-87bc-5f7570dbe80e（south-west 待補）
- 裝備圖示 31 件（1-direction 32px 64 格，style = loot2.png 8 格）：ab8c8bf6-2ec4-4006-a7c0-38683e907e40
- 地面 castle-1（create_image_pro 512）：93cb0b90-f28c-43d1-876f-47bbf693b6ca
- 地圖物件：throne cf999d23-4583-4d92-b1d6-2a7c973b8a5f / statue e297bfdc-82e0-4e03-9f19-070668fee214 / pillar d7f4ff4f-5de4-4561-9ce6-56450384707c / banner 725f843e-af36-4152-a2b4-1746b36723fb / brazier c950644f-16d1-4e6a-942b-8a41af939ecb
  armor 91631b29-43d4-4bc3-9050-329da022add9 / fountain 943d8df7-6dc6-47cc-8877-218492a4b62a / wall 30f98f6d-88ae-4cce-84f0-e329bd4877f7 / rubble 91aee2e9-8e63-446d-889b-cadb6f4056e5 / candel fdecdf89-43a3-4ba3-be22-1a21544e9468
- kexec hurt 7e01f8a8-243a-4c26-8b3c-b4a2cd3ec9cc / death a2d4a703-c925-43d1-bf6c-62c7e122b3c5
- kfoot idle ed02171e-6b0a-4b42-ba44-d3ec9ffbc2e9
- kfoot walk 233eb1f6-a0c3-42fd-a105-7800cf6a7518
- kfoot attack 07cfc000-91d1-4899-bb79-1ace8c043b53
- kfoot hurt 60bdf284-e374-42b3-8a56-07c482f6bd05
- kfoot death 9333d699-899e-47bb-b3d1-efebca0d58bf
- kxbow idle af2e89b4-6338-4513-b7bc-e9270365f944
- kxbow walk d2d1aaf1-442b-49a4-88fc-8ecc3882463a
- kxbow attack aa003571-747f-4ba3-b55a-867112334191
- kxbow hurt 7bf089b4-a43d-4eeb-aa0e-f6e8f99ec757
- kxbow death 48593df6-ee50-4928-ac7f-1c2ba5967417
- klance idle 845603c1-2ebe-40b7-857a-a5358f606c2f
- klance walk bb5a8ab2-697e-4093-a8ac-ba1488987219
- klance attack 1e5e220d-5f0c-4bab-8147-d0a5ade93554
- klance hurt f6347275-2eb3-4775-9d0a-80ecd73b3ef5
- klance death 85b45f0d-6ec3-49f7-b754-70044b169d4a
- kshield idle 47a53e18-3e41-49b2-b949-65157011567c
- kshield walk 0f94aeaa-800b-49ee-af6e-1cf8c20e9f2d
- kshield attack 89541b6d-14b6-4104-9880-d505c263db86
- kshield hurt 3ef8e87b-24dd-4f58-aecd-274db3e66aed
- kshield death a788a953-0bd9-479a-9f61-341fe0ec84af
- kbanner idle c1c86fef-13be-4f1f-8981-2b9d64b6c059
- kbanner walk adeb8b1e-7baa-46d7-a9bd-986d2a05c8a2
- kbanner attack bcafef69-fd26-4fee-89ab-b691197c4422
- kbanner hurt c93d69bb-87c7-4e3e-b2b6-c3fbc06a61a5
- kbanner death f1df4eff-677a-44ea-b3c8-181451a81f6b
- fking idle 716de87f-d205-459b-86c9-b90c087d67aa
- fking walk 6858fc7c-aa0a-40b9-bdcb-7ae9f13457fa
- kshield attack2（東／東南重做：盾牌全程在手臂上）cda98cc7-d75c-4c66-931e-6f5b98309c83
- fking attack 2c19135e-ce6a-4461-9eb7-d26bb456902b
- fking hurt 0afc7ed4-98a0-44d5-8bab-e6e76a44e747
- fking death 9ede9358-a235-408a-9ace-6fc4a2ba8747
