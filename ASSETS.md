# ASSETS

除騎士／法師角色、特效、NPC 與掉落物（來自專案內的 `素材包/`）外，素材複製自 OLDLAND 專案（`LineageWeb`），未修改原檔；授權狀態沿用該專案 `docs/ASSETS.md` 的記錄。

| 這裡的路徑 | OLDLAND 來源 | 來源 / 授權（依 OLDLAND 記錄） |
| --- | --- | --- |
| `assets/sprites/*.png`（slime、scar-rabbit、goblin、goblin-archer、goblin-warrior、goblin-king） | `public/spritesheets/art/` | 使用者以 PixelLab 產生的角色動畫；PixelLab 使用條款，**公開發佈前請確認方案的商業 / 再散佈條件** |
| `assets/sprites/mage.png` | `素材包/角色/法師.zip`（v1.4.5 新造型，戴法帽的完整定裝；`tools/pixellab_sheet.py` 每幀以畫布中心置中排成 136px 圖格，row = action × 8 + direction：Idle、Running、Stand_Attack、Hurt、Death、Flash_in_a_burst…（閃現，roll 列）、Running_Attack（runatk 列）） | 使用者以 PixelLab 產生的法師角色；條款同上 |
| `assets/sprites/archer.png` | `素材包/角色/弓手.zip`（v1.4.5 起加上 Running_Attack；其他動作和之前逐像素相同。`tools/pixellab_sheet.py` 排成 144px 圖格：Idle、Running、Stand_Attack、Hurt、Death、Roll、Running_Attack） | 使用者以 PixelLab 產生的弓手角色；條款同上 |
| `assets/sprites/swordsman.png` | `素材包/角色/武士.zip`（v1.4.5 新造型；`tools/pixellab_sheet.py` 排成 128px 圖格：Idle、Running、Stand_Attack、Hurt、Death、Dash（瞬步，roll 列）、Running_Attack） | 使用者以 PixelLab 產生的武士角色；條款同上 |
| `assets/sprites/deathknight.png` | `素材包/角色/死亡騎士.zip`（PixelLab 角色 `0b69f124-…`，96px 八方向；`tools/pixellab_sheet.py` 每幀置中排成 128px 圖格：Idle、Running、Stand_Attack、Hurt、Death、Roll（6 幀）、Running_Attack；未修改任何像素） | 使用者以 PixelLab 製作提供的變身造型「死亡騎士」（絕境覺醒；圖集 `dknight`、圖頁組 `hero_dknight`，按需載入） |
| `assets/sprites/royal.png` | `素材包/角色/王族.zip`（PixelLab 角色 `95ba02cc-…`，96px 八方向：Idle 來自素材包；run／attack／hurt／death／roll 以 PixMiniMax 各 8 幀補齊） | 王族：GM 專屬的騎士造型（`save.skin = 'royal'`，見 `mySkin`／`sprOf`）。96px 圖格，排法同 `archer.png`；沒有騎士技能圖與頭飾錨點，技能與迴旋斬改播攻擊動作、不顯示頭飾 |
| `assets/sprites/knight.png` | `素材包/角色/騎士.zip`（v1.4.5 起加上 Running_Attack；其他動作和之前逐像素相同。`tools/pixellab_sheet.py` 每幀以畫布中心置中排成 192px 圖格：idle、running、Stand_Attack、Hurt、Death、Roll、Running_Attack） | 使用者以 PixelLab 產生的騎士角色；條款同上 |
| `assets/sprites/paladin.png`、`assets/sprites/darkknight.png` | `素材包/角色/2轉/`（使用者提供的聖騎士／闇騎士定裝與整套動作，v1.15.0 騎士二轉；`tools/pixellab_sheet.py` 每幀置中排成 164px／144px 圖格：Idle、Walk、站立攻擊、受傷、死亡、翻滾、跑步攻擊，八方向；人物本體高約 64px，和一轉騎士相同）。AI 只整合，未生成或修改 | 聖騎士、闇騎士（二轉） |
| `assets/fx/p_*.png`（15 張）、`assets/fx/d_*.png`（16 張；2026-12-12 深化新增 p_slash／p_smite／p_aurora／p_cross、d_cleave／d_burst／d_crescent／d_gate／d_scythe：專屬普攻與終極奧義） | PixelLab VFX 工作台（`vfx_workbench`，不扣生成點數）製作，已存到 PixelLab「My effects」（名稱 `OL p_*`／`DK d_*`）。聖騎士：金白聖光（劍氣、聖盾、法陣、光柱、天槍、領域、天罰之劍、羽毛、聖印）；闇騎士：暗紅黑紫（血斬、血花、深淵之握、噬魂斬、魂火、魔劍、魔人氣焰、血月、血月崩落、詛咒法陣、流血）。圖頁組 `fx_pal`／`fx_dk`，用到時才載入 | 二轉技能特效 |
| `assets/sprites/sharpshooter.png`、`assets/sprites/bloodarcher.png` | `素材包/角色/2轉/神射手.zip`、`血弓使.zip`（使用者提供的定裝與整套動作，弓手二轉；`tools/pixellab_sheet.py` 每幀置中排成 152px 圖格，八方向）。2026-12-12 神射手的站立攻擊補上 east、重做 west：從使用者的 PixelLab 角色（動作組「拉弓射擊」）下載 8 方向原圖，只替換這兩列，`素材包` 的 zip 一併更新。AI 只整合，未生成或修改 | 神射手、血弓使（二轉） |
| `assets/fx/s_*.png`（15 張）、`assets/fx/b_*.png`（26 張；2026-12-12 視覺深化新增 b_orb／b_absorb／b_pay／b_thorns／b_ripe／b_lance／b_splash／b_moon／b_pillar／b_doom） | PixelLab VFX 工作台（`vfx_workbench`，不扣生成點數）製作，已存到 PixelLab「My effects」。神射手：翡翠綠白（箭、穿心箭、暴擊、跳彈、鷹、殘影、天弓、流星）；血弓使：血紅與暗紫黑（血棘箭、血噬箭、血債的精魄與灌入、以血為契、插在身上的血棘、熟成血脈、血槍、血祭法陣、彗星、血河、血獄天穹、血月、天降血柱、萬棘血葬）。圖頁組 `fx_ssh`／`fx_bla`，用到時才載入 | 二轉技能特效 |
| `assets/sprites/kensei.png`、`assets/sprites/asura.png` | `素材包/角色/2轉/劍豪.zip`、`修羅.zip`（使用者提供的定裝與整套動作，武士二轉；`tools/pixellab_sheet.py` 每幀置中排成 160px 圖格，八方向：Idle、Running、站立攻擊、受傷、死亡、瞬步、跑步攻擊；腳底錨點 ay 110，人物比例與一轉武士相同）。武器光效錨點加進 `tools/weapon-anchor-seeds.json`（`AWK_SRC` 劍豪 238bbcbf、修羅 9e106aa8）。AI 只整合，未生成或修改 | 劍豪、修羅（二轉） |
| `assets/fx/k_*.png`（19 張 PixelLab：k_cut／k_wave／k_iai／k_hit／k_crit／k_dodge／k_eye／k_flow／k_deflect／k_ghost／k_swallow／k_flash／k_line／k_mark／k_ring／k_domain／k_aura／k_burst／k_issen）、`assets/fx/r_*.png`（18 張 PixelLab：r_cut／r_spin／r_hit／r_crit／r_aura／r_wisp／r_roar／r_six／r_cross／r_field／r_kill／r_cleave／r_crack／r_arms／r_shard／r_burst／r_ink／r_slam） | PixelLab VFX 工作台（`vfx_workbench`，不扣生成點數）製作，已存到 PixelLab「My effects」（2026-12-12，武士二轉）。劍豪：冷藍白刀光（三連斬、劍閃、居合、心眼、看破、殘像、燕返、斬鐵、劍域、一閃）；修羅：赤紅與墨黑（揮斬、殺氣火、咆哮、六道斬、修羅場、六臂、刀光碎片、裂地、墨暈、終結光柱）。圖頁組 fx_ken（1 頁）、fx_asu（2 頁） | PixelLab 使用條款，同上 |
| `assets/fx/k_txt_issen.png`、`assets/fx/r_txt_{0,1,2,3,mie}.png`（書法字「一閃」「無・間・修・羅」「滅」） | `tools/gen-calli.py` 用 Windows 內建的標楷體（`C:\Windows\Fonts\kaiu.ttf`）描出字形，再程式加上墨暈、刀光與碎裂幀；不是 AI 生成的字形 | 字形來自系統字型（標楷體，Windows 隨附）；**公開發佈前請確認字型授權允許把字形做成遊戲圖檔** |
| `assets/sprites/knight-{fire,giant,gold,spin}.png` | `素材包/特效/騎士/{烈火斬,超巨斬,金身強化,迴旋斬}.zip`（角色連同特效的技能動畫；前三張每個方向一列、裁掉四周空白，迴旋斬只有正面、35 幀排成 7×5）。圖格大小與腳底錨點見 `src/game.js` 的 `KSK` | 使用者以 PixelLab 產生的騎士技能動畫；條款同上 |
| `assets/fx/{bubble,islash}.png` | `素材包/特效/騎士/{保護罩,冰凍斬}.zip` 內的 `whole.png`（未修改，僅改檔名） | 使用者以 PixelLab VFX Creator 製作的特效；條款同上 |
| `assets/fx/*.png`（orb、explosion、lightning、shield、portal、sigil、circle、heal、crystal、chain、laser、poison、shock、blast、hole、holy） | `素材包/特效/法師/*.zip` 內的 `whole.png`（未修改，僅改檔名） | 使用者以 PixelLab VFX Creator 製作的特效；條款同上。圖格資料見 `src/game.js` 的 `FXD` |
| `assets/fx/{lsoul,lspike,lrise,lnova,lfire}.png` | `素材包/特效/巫妖王/lich-{soul-bolt,bone-spikes,raise-dead-rift,death-nova,soul-fire-ring}.png`（未修改，僅改檔名；同資料夾有 GIF 與 JSON） | 以 PixelLab VFX Creator（`vfx_workbench`）製作的亡骨巫妖王特效：冥魂彈、骨刺、亡者裂隙、死亡新星、魂火環；圖格資料見 `src/game.js` 的 `FXD`；條款同上 |
| `assets/fx/{potr,poto,potw}.png` | `素材包/特效/藥水/{閃紅水,閃澄水,閃白水}.zip` 裡的 `whole.png`（未修改，僅改檔名） | 治癒藥水的喝水特效（紅／橙／白），使用者提供（PixelLab VFX Creator 匯出的 Impact burst）：每格 41×42、5 格（每列 3 格）、10 fps 約 0.5 秒，錨點 20,23；遊戲裡以 2 倍整數放大、跟著角色畫在身體中央。2026-12-06 取代先前自製的治癒閃光。 |
| `assets/props/oldland-central-*.png` | `public/props/` | 使用者製作的 OLDLAND 中央村莊物件（AI 生成後處理） |
| `assets/props/oldland-central-{arch,board,church,fountain,hall,house*,shop,stall,well,windmill}-*.png` | `public/props/` | 使用者製作的 OLDLAND 中央村莊建築（AI 生成後處理），城鎮大廳使用 |
| `assets/props/oldland-central-windmill-body-274x274.png` | 由上一列的 `oldland-central-windmill-274x274.png` 改作：`tools/windmill_body.py` 拿掉四片扇葉，被扇葉蓋住的屋頂與塔身用 PixelLab `inpaint_image_pro_flash` 補畫（3 次，18 generations），左上角放一片轉正的原圖扇葉當樣板 | 場景生命感（Beta）：城鎮風車改由程式轉動扇葉；條款同 PixelLab |
| `assets/props/oldland-town-lamps-160x144.png` | PixelLab `create_map_object`（basic，high top-down、high detail、detailed shading）生成的兩款路燈合成一張：左 80×144 鐵製路燈（id 3c2efb7f）、右 80×144 木柱吊燈（id b663e2ca）；同批第三款（已點亮的燈罩，不適合白天）未採用 | 村莊日夜循環（Beta）：廣場 4 盞鐵燈、村道 10 盞木燈，以 0.8 倍繪製；燈火、光暈由程式繪製；條款同 PixelLab |
| `assets/props/player-stall2-6x112x108.png` | PixelLab `create_map_object`（basic，high top-down）生成的中世紀木製小攤位（id 1e3aefde，原圖在 `素材包/擺攤/stall-b.png`；同批另外兩款 stall-a／stall-c 未採用）。第二版由 `tools/stall_sheet.py` 依道具商人莉娜的橘白條紋攤重新上色：布棚改成斜條紋布（橘白、磚紅米白、暖棕米白、暗綠米白、灰藍米白、黃褐亞麻，低彩度），木頭統一調成暖色木材；橫排成一張 672×108（每格 112×108，14.7 KB）。第一版（藍紅綠紫金青單色布棚）的 `player-stall-6x112x108.png` 停用 | 玩家擺攤（Beta）：全村所有攤位共用這一張圖，用來源矩形挑布棚；靜態、沒有動畫與方向；條款同 PixelLab |
| `assets/props/oldland-central-mirror-144x176.png` | `素材包/Map/中央村-物件-千里魔鏡-144x176.png` | v1.4.1 以 PixelLab（create_map_object）生成的「千里魔鏡」（出征情報・觀戰的城鎮地標），勇者榜告示板左邊 |
| `assets/town/ground.jpg` | `art-src/tilesets/central-village-assets/像素草地圓環小徑地圖.png`（轉成 JPEG） | 使用者以 AI 生成的環形小徑地面，城鎮大廳的地圖 |
| `assets/ground/grass-1.png` | `art-src/tilesets/central-village-assets/繁花綠草無盡草地-1.png` | 使用者以 AI 生成的草地 |
| `assets/ground/crypt-2.png` | `素材包/Map/陰森地牢骸骨泥地紋理.png`（原圖 1254px，未修改） | 使用者提供的亡骨墓穴地面（遊戲內地面與討伐委託橫幅都用這張），取代原本 PixelLab 產生的 `crypt-1.png` |
| `assets/ground/hall-1.png` | `素材包/選角畫面/hall-ground-raw.png`（PixelLab create_image_pro 512px 石板地）→ `seamless.py … 64 2`（裁成四邊無縫、最近鄰放大 2 倍 = 896px） | 選角畫面／職業展示廳的訓練場地面（`DEMO_DG`，繪製時再縮 0.5 倍） |
| `assets/props/crypt-*.png`（sarcophagus 騎士石棺、angel 哭泣天使像、pillar 斷裂石柱、coffin 骸骨木棺、crosses 傾倒墓十字群、tombstone 骷髏墓碑、bonepile 骷髏堆、brazier 冥火火盆、candles 骷髏燭台、urns 骨灰罐） | `素材包/Map/亡骨墓穴-物件-*.png`（未修改，僅改檔名） | 以 PixelLab `create_map_object` 產生的亡骨墓穴地圖物件；條款同上 |
| `assets/sprites/crypt-{skeleton,ghoul,necromancer,guardian}.png`、`crypt-lich-{idle,walk,attack,hurt,death}.png` | `素材包/角色/亡骨墓穴怪物/Oldland_{骷髏兵,食屍鬼,亡靈術士,墓穴守衛,亡骨巫妖王}.zip`（V3 角色 + PixMiniMax 動作，以 `AI自我開發/生成新副本Skill/scripts/build_anim_sheets.py` 排版：各幀以畫布中心置中，row = action × 8 + direction，action 依序 idle、walk、attack、hurt、death；每列幀數 idle 8、walk 8、attack 8、hurt 4、death 8。圖格：skeleton 124、ghoul 126、necromancer 132、guardian 132、lich 228（`--trim` 由 256 對稱裁小）。巫妖王整張 1824×9120 超過手機 GPU 的 8192 貼圖上限，依動作拆成 5 張，每張列 = 方向） | 以 PixelLab 產生的亡骨墓穴怪物：骷髏兵、食屍鬼、亡靈術士、墓穴守衛、亡骨巫妖王；條款同上 |
| `assets/ui/oldland-login-bg.png` 等 | `public/ui/login/`、`public/ui/oldland-v1/` | 使用者製作的 OLDLAND UI 圖 |
| `assets/npc/{barok,lina,glen,rayne}.png` | `素材包/NPC/*.zip` 的 `Idle/rotations/`（8 個方向的 64px 站姿橫排成 512×64，順序同角色圖格：下、左下、左、左上、上、右上、右、右下） | 使用者以 PixelLab 產生的 NPC：巴洛克（副本討伐官）、莉娜（道具商人）、葛倫（強化鐵匠）、雷恩（公會會長）；條款同上 |
| `assets/npc/wen.png` | `素材包/NPC/文老爸.zip` 的 `Idle/animations/{Idle,Walking}/`（96px 一格，1536×768：8 列 = 8 個方向，順序同上；欄 0–7 站姿動畫、8–15 走路動畫） | 使用者以 PixelLab 產生的趣味 NPC：強悍哥 文老爸（村莊閒晃，測試中）；條款同上 |
| `assets/npc/{banlo,tiger}.png` | `素材包/NPC/{笑面班洛,酷酷虎}.zip` 的 `Idle/animations/<待機動畫>/<方向>/frame_*.png`，由 `tools/npc_sheet.py` 去掉透明邊後排成一張（列 = 8 個方向，順序同上；欄 = 8 幀待機動畫。班洛 92×91 一格、酷酷虎 72×79 一格），並打包進 `assets/v2/img/npc/` | 使用者以 PixelLab 產生的 NPC：班洛（裝備商人）、酷酷虎（倉庫管理員），v1.0.3；條款同上 |
| `assets/items/potion.png` | `素材包/物品/`（補品，原檔） | 使用者提供的物品圖 |
| `assets/items/{coin,scroll,chest}.png` | 以 PixelLab 產生（金幣 32px、吸收之卷 48px、戰地寶箱 64px，裁邊後置中），風格對齊 `items/loot.png` 背包物品：中世紀暗色寫實像素、黑色外框 | 自行生成，戰鬥中的掉落物；金幣圖也用在信件附件 |
| `assets/items/gear.png` | 以 PixelLab 產生的 32px 道具圖示（17 格橫排：皮帽、手套、皮靴、長褲、腰帶、皮甲、法袍、紅玉戒指、藍玉戒指、護符、長劍、木杖、補給箱、紅色藥水、金幣袋、更名卷軸、強化石；強化石是 PixelLab `create_image_pixflux` 32px，原圖另存 `素材包/強化石-icon32.png`），圖格編號見 `src/game.js` 的 `ITEMS[*].icon` | PixelLab 使用條款，同上 |
| `assets/items/loot.png` | 以 PixelLab（pixflux 32px、透明背景）產生的副本掉落裝備與道具圖示，10 欄 × 8 列、每格 32px：第 0–25 格哥布林之夜裝備、26–52 格亡骨墓穴裝備、53 大金幣袋、54 勇者手記、55 討伐寶箱小圖示、56–75 格白色基礎裝備（木製／皮革，原始單張圖在 `素材包/裝備圖示/white/`）。格號對應 `src/loot.js` 每件道具的 `li`；原始單張圖在 `素材包/裝備圖示/`（不進版控） | 自行生成 | 第 76–78 格是治癒藥水（紅／橙／白；紅色由 PixelLab pixflux 產生，橙、白以同一瓶身換色，原檔在 `素材包/物品/{紅色,橙色,白色}治癒藥水.png`）。
| `assets/items/bchest.png` | 以 PixelLab 產生的討伐寶箱（64px，打倒最終王後掉在地上、轉盤中央也用這張） | 自行生成 |
| `assets/ui/{win,slot,hp-bar,btn-bag,btn-equip}.png` | `素材包/UI/`（character-status、hotbar-slot、hp-bar、buttons/item、buttons/skill；只裁掉四周透明邊）：win 是背包／裝備視窗外框（九宮格）、slot 道具格、hp-bar 戰鬥 HP 條、btn-bag／btn-equip 城鎮按鈕 | 使用者提供的 OLDLAND UI 素材 |
| `assets/ui/{btn-skill,btn-gear}.png` | `素材包/UI/`（buttons/skill、buttons/equip 裁掉透明邊）：btn-skill 是城鎮的「技能」按鈕（職業技能樹）、btn-gear 是技能樹開放後「裝備」按鈕改用的圖示（原本裝備按鈕借用的是 skill 圖示）。技能樹視窗沿用背包／裝備的 win 外框與 slot 格子 | 使用者提供的 OLDLAND UI 素材 |
| `assets/ui/btn-mail.png` | `tools/gen-mail-icon.py`：沿用 `素材包/UI/buttons/setting.png` 的按鈕外框，在中間畫上信封與紅色封蠟（24×24）。城鎮的「郵件」按鈕 | 外框為使用者提供的 OLDLAND UI 素材，信封自行繪製 |
| `assets/ui/btn-stall.png` | `tools/gen-stall-icon.py`：沿用 `素材包/UI/buttons/setting.png` 的按鈕外框，在中間畫上紅白條紋布棚的小攤位（24×24，637 bytes）。城鎮的「擺攤」按鈕（Beta） | 外框為使用者提供的 OLDLAND UI 素材，攤位自行繪製 |
| `assets/items/tfcards.png` | `tools/gen-soul-art.py`：魂魄與招魂幡的道具圖示（7 欄 × 2 列、每格 32px；格序 = `src/loot.js` 的 `TFQ`，第 13 格是招魂幡）。魂魄 = 程式畫的品質色魂火圓框＋既有怪物圖的縮圖；招魂幡 = `assets/ui/soul-banner.png` 縮小。 |
| `assets/items/souls.png` | `tools/gen-soul-art.py`：魂魄待機小圖集（320×880，80px 圖格、每列 4 幀、11 列）。從既有怪物圖（`assets/sprites/`）擷取「左下方向待機」並縮放，原始怪物美術沒有修改；附身靈體、魂魄預覽與招魂祭壇的結果共用這一張。 |
| `assets/ui/altar.png`、`assets/ui/soul-banner.png` | PixelLab `create_image_pixflux` 生成（2026-12-09；祭壇 256×256、招魂幡 64×64 裁邊），未修改。招魂祭壇的魂火、符文、光柱、震動都是程式繪製。條款同上 |
| `assets/audio/soul-{0..4}.mp3` | PixelLab `create_sound_effect` 生成（2026-12-09）：儀式開始、白綠／藍／紫／紅 的結果音效；WAV 以 ffmpeg 轉成 64 kbps 單聲道 mp3。打開招魂師時才下載。條款同上 |
| `assets/npc/greta.png` | PixelLab `create_character`（id ac89a625，2026-12-11）生成的「討伐團長・葛蕾塔」8 方向站姿，橫排成 512×64（順序同其他 NPC）。原圖在 `素材包/NPC/團本-葛蕾塔/`。多人團本的城鎮 NPC（風車旁） | PixelLab 生成，條款同上 |
| `assets/ground/raid-1.png`、`assets/props/raid-{palisade-192x160,totem-128x176,brazier-112x128}.png` | PixelLab 生成（2026-12-11）：團本「王座討伐戰」的地面（896×896，四邊接縫用 seamless 處理）與圍場物件（尖木柵欄、骷髏圖騰、火盆；`create_map_object`）。原圖在 `素材包/Map/`。只在進團本時下載 | PixelLab 生成，條款同上 |
| `assets/ui/btn-set.png` | `素材包/UI/buttons/setting.png`（齒輪按鈕，裁掉透明邊、縮成 24×24）。城鎮與戰鬥中的「設定」按鈕 | 使用者提供的 OLDLAND UI 素材 |
| `assets/items/dia.png` | `tools/gen-dia-icon.py` 程式繪製的鑽石圖示（32×32），郵件附件與背包的鑽石數量使用 | 自行生成 |
| `assets/audio/*.mp3` | `public/audio/bgm/`、`public/audio/sfx/` | OLDLAND 的音樂與音效（該專案 `docs/ASSETS.md` 未逐一列出來源，**公開發佈前請確認**） |

升級、拾取、落雷等其餘音效由 WebAudio 即時合成；劍氣、火海、旋風等其餘特效與經驗寶石由 Canvas 繪製。
