# Changelog

## [0.5.2](https://github.com/tzzs/meerkat/compare/meerkat-v0.5.1...meerkat-v0.5.2) (2026-12-31)


### Bug Fixes

* align Worth a look insight rows, repeat badges, and inline dismiss button ([405a908](https://github.com/tzzs/meerkat/commit/405a908))

## [0.5.1](https://github.com/tzzs/meerkat/compare/meerkat-v0.5.0...meerkat-v0.5.1) (2026-12-31)


### Features

* upgrade Memory and CPU distribution treemaps to WizTree-style aspect-aware tiling with largest single app pinned at top-left, category colors, single-click tail expansion, and a live hover inspector ([835b75f](https://github.com/tzzs/meerkat/commit/835b75f))

## [0.5.0](https://github.com/tzzs/meerkat/compare/meerkat-v0.4.1...meerkat-v0.5.0) (2026-12-31)


### Features

* redesign application UI across all views with isolated overview metric cards and charts, grouped settings, and refined Screen Time/Tools layouts ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))
* redesign left sidebar with direct tool navigation entries, live CPU/Memory pulse card, and expanded/compact/hidden mode toggle (`Ctrl+B`) ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))
* restore Memory usage distribution treemap (`AppTreemap`) in the Memory tab ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))


### Bug Fixes

* resolve Screen Time app icons from running apps, recent app history, and persistent disk icon cache (`app-icons-index.json`) ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))
* format Screen Time app durations as whole seconds without fractional milliseconds ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))
* harden Temperature & Fans (`ThermalReadings` / `BatteryTab`) against malformed or incomplete sensor payloads ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))


### Performance Improvements

* create main and tray panel WebView2 windows on demand and destroy them when closed/blurred so Meerkat holds zero WebView2 processes in the background ([808e0ae](https://github.com/tzzs/meerkat/commit/808e0ae))

## [0.4.1](https://github.com/tzzs/meerkat/compare/meerkat-v0.4.0...meerkat-v0.4.1) (2026-12-28)


### Bug Fixes

* raise the contrast of secondary text and align the window's ink scale ([cb30956](https://github.com/tzzs/meerkat/commit/cb309562adfa49a7e91286c2657105105fb58ae9))

## [0.4.0](https://github.com/tzzs/meerkat/compare/meerkat-v0.3.0...meerkat-v0.4.0) (2026-12-27)


### Features

* complete startup, storage map, bluetooth, sound, GPU VRAM, events, WSL, perf, and UI subsystems ([#26](https://github.com/tzzs/meerkat/issues/26)) ([4fbc730](https://github.com/tzzs/meerkat/commit/4fbc730639ef27b252dbf1357387ce3be1b48791))
* read local LibreHardwareMonitor sensors and firmware zones ([#34](https://github.com/tzzs/meerkat/issues/34)) ([585c8f8](https://github.com/tzzs/meerkat/commit/585c8f8ea490707c1f0e998729667fff019f0371))
* show each app's real icon from the shell, cached on disk ([#21](https://github.com/tzzs/meerkat/issues/21)) ([f0e29fe](https://github.com/tzzs/meerkat/commit/f0e29fe6b11d3df841dad0939560e05c45d72ce5))
* unify the design system, the window's sections and the navigation ([7a6e93c](https://github.com/tzzs/meerkat/commit/7a6e93c0913170128df61d29d065cb05bac6045e))


### Bug Fixes

* bind app rankings to their pages and simplify memory diagnosis ([#29](https://github.com/tzzs/meerkat/issues/29)) ([b869189](https://github.com/tzzs/meerkat/commit/b869189fc061aa1a068d375ddd80eea9bfd3d513))
* identify temperature sources and GPU fan targets ([#30](https://github.com/tzzs/meerkat/issues/30)) ([5a3b373](https://github.com/tzzs/meerkat/commit/5a3b3731d960be8bde578b14492f4819948dc571))
* keep startup columns and tray readings visible in compact windows ([344264b](https://github.com/tzzs/meerkat/commit/344264bd88da17d6f2ee30636deb238fd07b1f51))
* keep system memory totals visible at narrow widths ([#33](https://github.com/tzzs/meerkat/issues/33)) ([674d3fe](https://github.com/tzzs/meerkat/commit/674d3fe104dc2d7408446744380dbd6dc718103c))
* repair core metric bugs, live MCP toggle, and unreachable Disk/Network sections ([#24](https://github.com/tzzs/meerkat/issues/24)) ([a978861](https://github.com/tzzs/meerkat/commit/a97886145c209b78ff4a0a180ec0f4960c5a0a74))
* separate audio levels from volume and show read-only capture sessions ([#31](https://github.com/tzzs/meerkat/issues/31)) ([084a06f](https://github.com/tzzs/meerkat/commit/084a06fe58ba7655b14d85b518a56f881e477c28))
* surface startup permissions and move secondary actions into details ([#32](https://github.com/tzzs/meerkat/issues/32)) ([e600a97](https://github.com/tzzs/meerkat/commit/e600a97dfb3ae2f4f4728c952e131f118b6d9340))


### Performance Improvements

* cache tray renders (581x), async IPC, pause hidden polls, add component tests, and clean repo ([#27](https://github.com/tzzs/meerkat/issues/27)) ([ed4ef29](https://github.com/tzzs/meerkat/commit/ed4ef29aeec704d3f49e110e0f7526ef3ccb20cd))

## [0.3.0](https://github.com/tzzs/meerkat/compare/meerkat-v0.2.0...meerkat-v0.3.0) (2026-11-30)


### Features

* add tools center and safe startup item manager ([#18](https://github.com/tzzs/meerkat/issues/18)) ([efb826b](https://github.com/tzzs/meerkat/commit/efb826b9b6bbda6a8ae4f71dd1c59095a22c3932))
* make GPU readings clearer and toast icons current ([#16](https://github.com/tzzs/meerkat/issues/16)) ([6dccd46](https://github.com/tzzs/meerkat/commit/6dccd46c5a37c2f19c4818d47cd29517f683f0fc))
* make the meerkat mark the app icon ([9a681f2](https://github.com/tzzs/meerkat/commit/9a681f2a53267396c3823c017b6869904dc4af1c))
* make the meerkat mark the app icon ([9160c42](https://github.com/tzzs/meerkat/commit/9160c4244f98643e851fbe8b5080b23aaf3a0aaa))
* make the meerkat mark the app icon ([a89d503](https://github.com/tzzs/meerkat/commit/a89d5036496f5841b989e9b77375e71181618422))
* **perf:** redesign the monitoring console ([#9](https://github.com/tzzs/meerkat/issues/9)) ([8dfc894](https://github.com/tzzs/meerkat/commit/8dfc89497198ff547ad116a763059e545cbc0259))


### Bug Fixes

* **history:** make the review timeline readable, and its selection escapable ([#15](https://github.com/tzzs/meerkat/issues/15)) ([9ef67ba](https://github.com/tzzs/meerkat/commit/9ef67ba253b0e76ede6d632814cc136300b5581b))
* **styles:** draw the hairlines the palette rename stranded ([#11](https://github.com/tzzs/meerkat/issues/11)) ([0be7b82](https://github.com/tzzs/meerkat/commit/0be7b826598587e2f64d9ef5ee4f8e0cfbf019af))
* the tray panel shows its tab strip, and each readout says which metric it is ([#12](https://github.com/tzzs/meerkat/issues/12)) ([7ada755](https://github.com/tzzs/meerkat/commit/7ada755dc612ae24bf1696fb80b8897ee3955def))


### Performance Improvements

* **perf:** the console stops rebuilding its picker and its saved sessions ([#13](https://github.com/tzzs/meerkat/issues/13)) ([0a7b546](https://github.com/tzzs/meerkat/commit/0a7b5467433560162077d55f3730d0abfb1d5499))

## [0.2.0](https://github.com/tzzs/meerkat/compare/meerkat-v0.1.0...meerkat-v0.2.0) (2026-11-23)


### Features

* a Bluetooth tab that reads the batteries it can and says why for the rest ([7a25f28](https://github.com/tzzs/meerkat/commit/7a25f2823894fd4b9654f3a68c3d3e9ba96d16d7))
* a keep-awake switch stops Windows from sleeping while Meerkat runs ([e1b70f9](https://github.com/tzzs/meerkat/commit/e1b70f96eb71d571ef231dbccac7b92213e48871))
* a render error says so instead of blanking the window, and reaches Pulse's log ([c5732d7](https://github.com/tzzs/meerkat/commit/c5732d7cd03de30a31a00006d7e1edd6eeff347e))
* a runaway section names dev processes that are stuck and why ([eb32e29](https://github.com/tzzs/meerkat/commit/eb32e2922122e52f22b81c231a22b41e4aed087a))
* an app opens into its details, rows get a menu, and days are counted ([0bd5649](https://github.com/tzzs/meerkat/commit/0bd5649d19e55a452f0e8e0779872568103360fb))
* dev servers by project, the ports they hold, and Pulse for AI assistants ([5d4e02c](https://github.com/tzzs/meerkat/commit/5d4e02caa0a7239b9ddfc1f60cb31c31c446df87))
* ease the figures, composite the bars, and let dialogs leave ([7af2498](https://github.com/tzzs/meerkat/commit/7af24987e093a8c2ce2014a73c8533827bd5f6b8))
* ease the power tab into what the machine actually has, and let the user ask for elevation ([9b4f2be](https://github.com/tzzs/meerkat/commit/9b4f2beb0834ea47be0e817bf7e2ce039c3c6fa7))
* efficiency mode, priority, pause and quiet, remembered per app ([d325c3d](https://github.com/tzzs/meerkat/commit/d325c3db64007a39a959bb0ee8ba8c27da5ce205))
* five button families become one component with variants ([c32818f](https://github.com/tzzs/meerkat/commit/c32818f7dc4a3dab91f9d33a57cda94e53a71eba))
* lay Tailwind's utilities under the app without letting it reset anything ([f79c249](https://github.com/tzzs/meerkat/commit/f79c249fb88ea320edaf614ce114a0e7c6f9e112))
* let the window's top edge be the app's own header ([96493e8](https://github.com/tzzs/meerkat/commit/96493e804f5c8d4041ececd9d220b951efaf0d6c))
* mix per-application volume from the Sound tab ([93043de](https://github.com/tzzs/meerkat/commit/93043ded3c5d45d160f580b6de614f3ada347816))
* **perf:** add game performance sessions ([#5](https://github.com/tzzs/meerkat/issues/5)) ([5be981e](https://github.com/tzzs/meerkat/commit/5be981e0cb5138f2248734c8c307fa9d5107f563))
* **perf:** polish the monitoring interface ([#6](https://github.com/tzzs/meerkat/issues/6)) ([ea2b9e5](https://github.com/tzzs/meerkat/commit/ea2b9e54f65eec765fbd8de849adb3fa2a3c8889))
* pins that stay, a row menu, and lists that hold still under the pointer ([b8c5c2b](https://github.com/tzzs/meerkat/commit/b8c5c2b1598d6165e53ef41cff2183b04b8bb9dd))
* Pulse keeps a log file, and the report carries its tail without naming the machine ([5dc5c26](https://github.com/tzzs/meerkat/commit/5dc5c265836b176e181c71f93041eefbb679e173))
* put the quit confirmation on a real dialog primitive ([e57acc3](https://github.com/tzzs/meerkat/commit/e57acc3d812b4e0042d2eceb07ffb26fb024edc1))
* put the tab bar on Radix and let each tab keep its own state ([e5d35b1](https://github.com/tzzs/meerkat/commit/e5d35b19f63eb5dc14579cbb62c487e4c8c1a061))
* quitting an app says what happened, and offers force quit when Quit cannot work ([22bd69d](https://github.com/tzzs/meerkat/commit/22bd69db9d35ba07bcfc02150bcc6e72c8dd6db0))
* read GPU temperature, fan and live power through NVML ([fd80f38](https://github.com/tzzs/meerkat/commit/fd80f38052a78b2d2ce4841380ce3e214c9b8cfb))
* release-please keeps the versions and release PRs ([#7](https://github.com/tzzs/meerkat/issues/7)) ([ae7c033](https://github.com/tzzs/meerkat/commit/ae7c033a603a1102300c6557286358b1ce8f5b86))
* sample real Windows metrics and group them by app ([bf7e91b](https://github.com/tzzs/meerkat/commit/bf7e91b10e09e7688ec40fa67ffdeb3b13e20feb))
* Settings → About can save a share card of what the machine is doing now ([3dc7f03](https://github.com/tzzs/meerkat/commit/3dc7f0383a509113c2f351c093e1bc2a8e469afa))
* settings that validate, a confirmed reset, a way to quit, and layout controls that work ([534fe17](https://github.com/tzzs/meerkat/commit/534fe1793e14120507aa3e9f21330c24b1cafcd8))
* show each application's own icon in its row ([8bcbc87](https://github.com/tzzs/meerkat/commit/8bcbc8752841c26915b15b7e988e25b196ca1ff7))
* the app draws its own tooltips now, in both windows ([aca4c85](https://github.com/tzzs/meerkat/commit/aca4c8591de0800dee1838e23e69c320ca3e0987))
* the chip pickers become a radiogroup you can drive with the arrows ([27fbcd3](https://github.com/tzzs/meerkat/commit/27fbcd377f3aea9a31416d89688259836ba1e36d))
* the disk tab maps what is taking a volume's space ([32fe6ca](https://github.com/tzzs/meerkat/commit/32fe6ca4ce5f12c2795926ff2c8a5cee51876900))
* the memory map opens the folded apps on double-click ([#2](https://github.com/tzzs/meerkat/issues/2)) ([a453324](https://github.com/tzzs/meerkat/commit/a453324340a4a10c33353633b2181b3aa096b2b2))
* the Memory tab maps which apps hold the RAM ([#1](https://github.com/tzzs/meerkat/issues/1)) ([1118260](https://github.com/tzzs/meerkat/commit/1118260aa1070a6dd00650d9c23d18fa52c81349))
* the mixer fader becomes a real slider primitive ([4fb08e1](https://github.com/tzzs/meerkat/commit/4fb08e1ff837867a0ec20116b628f075d7e4d153))
* the processor tab gets the app map too ([#3](https://github.com/tzzs/meerkat/issues/3)) ([a29b816](https://github.com/tzzs/meerkat/commit/a29b81625d94a93eb2224dd12cf41880720fab1d))
* the settings dropdowns are drawn by the app now, not by Windows ([7b81564](https://github.com/tzzs/meerkat/commit/7b815644c632b1634835ca206d788ba2cde24b6f))
* the tray panel drops whole app rows so the tab strip stays on a short screen ([0e4aef6](https://github.com/tzzs/meerkat/commit/0e4aef6eab1471ff3eba85f3422358dce505474e))
* what every app did, minute by minute, beside what Windows logged ([352d909](https://github.com/tzzs/meerkat/commit/352d909746aae7849c06f5ff23b981ef24eefce8))
* Windows' own processes get figures and names, without elevation ([6259dbd](https://github.com/tzzs/meerkat/commit/6259dbdfa031ce8cbf6b62727d50f04a7ad60feb))
* worth a look speaks the CPU unit and says over what memory grew, and Overview gets busiest apps by hour ([95d1ccd](https://github.com/tzzs/meerkat/commit/95d1ccd46534a165f9b04ddc0506b339dcd1d3d2))


### Bug Fixes

* "growing memory" toasted on every app start, game load and compile, and one busy core read as high CPU ([abdd373](https://github.com/tzzs/meerkat/commit/abdd373ac198acb1dc7ecd150ef04818dc20553b))
* "Paging file used" showed 0.00 B on every machine ([171369d](https://github.com/tzzs/meerkat/commit/171369d028bff6eed9269542fad29a2cab2338db))
* a chassis thermal zone was shown as the CPU temperature, in the tray included ([011303e](https://github.com/tzzs/meerkat/commit/011303ee983b0c0ae31b3b06251f8a5ad4358b1d))
* a copied component's dark branch now follows the app's theme, not Windows' ([a0e75af](https://github.com/tzzs/meerkat/commit/a0e75afb9dbed3c0566a61948125d8e24d840ffa))
* a hard link is one file, so the map counts it once ([1d638a9](https://github.com/tzzs/meerkat/commit/1d638a93ccd6c97edf5fcb9968e48c5f0793725b))
* a hidden window stops hearing ticks that were sent to the other one ([5575513](https://github.com/tzzs/meerkat/commit/5575513632d1e3ae1012e65db980f4b813a020d4))
* a panel tile that is not a metric took the whole tray panel down ([aff6447](https://github.com/tzzs/meerkat/commit/aff6447ea7e40c66adfae4f083a34de25a260cf4))
* a panic is logged even when another thread has the log open for a moment ([425a7a9](https://github.com/tzzs/meerkat/commit/425a7a94afbb7c684bdf2911457d3f795554ffa5))
* a renamed install adopts the data and the login item the old one left behind ([afd017e](https://github.com/tzzs/meerkat/commit/afd017e1943b3a8fbdfa32fd36e54199aa042a6e))
* a settings file saved with a byte-order mark was thrown away instead of read ([32729e6](https://github.com/tzzs/meerkat/commit/32729e6cbaa7dc685fd7203cbd85a8ac1e5635f1))
* an app's start time was read as its age, so the memory alert never saw a young app ([6e15cc2](https://github.com/tzzs/meerkat/commit/6e15cc221454d6f8951004494f4af5fd1b472293))
* attenuate the level meter by the volume it rides on ([27c1159](https://github.com/tzzs/meerkat/commit/27c115908e24d8a355e95d48ac0b74e39341d208))
* battery health never showed, and reading it froze the sampler for seconds ([7f96845](https://github.com/tzzs/meerkat/commit/7f968458547eb195666796d0af1d104900f2a846))
* Ctrl+8 reaches Sound, and the mixer says when Windows refused a change ([9fa8df6](https://github.com/tzzs/meerkat/commit/9fa8df624d98e7af9d9e0d8c212f3fa468d980c1))
* disk read/write rates were taken against the wrong volume when volume labels repeat ([4adfc38](https://github.com/tzzs/meerkat/commit/4adfc3851c5bac4d08bee034e8f702fbbe1108a1))
* elevated, every Windows service and System32 helper folded into one "wininit" app, and IME windows named apps' windows ([c56c28a](https://github.com/tzzs/meerkat/commit/c56c28ae3c6d73c8f33809a70af8b52e94d5b561))
* every plural in the interface rendered as an empty string ([34265b7](https://github.com/tzzs/meerkat/commit/34265b73e937edcb5e997a39c68e2180de203f2a))
* Force quit refuses what Windows or Pulse depends on, and ends only the process it listed ([0c4fee6](https://github.com/tzzs/meerkat/commit/0c4fee63d7800c75dac70fe1f45946089cbb033f))
* GPU load read lower than the busiest app's own figure, and sat on the wrong adapter of a hybrid laptop ([4267a45](https://github.com/tzzs/meerkat/commit/4267a45ce6ca955489771619a384fd7f9d8ed348))
* history charts draw time, so a gap is a gap and "last 7 days" is seven days wide ([05e88f1](https://github.com/tzzs/meerkat/commit/05e88f1b202a333c2e9a36912aa44d4fcfb43185))
* history charts kept one minute in five, stored missing readings as zero, and the Battery tab had none ([acdaf17](https://github.com/tzzs/meerkat/commit/acdaf1797e295edf0fbbea3a483d1770b9b07c5b))
* make the volume slider follow the hand, and put the level inside it ([5b9bfd9](https://github.com/tzzs/meerkat/commit/5b9bfd917f1188db170dd2148636ae75a097273d))
* name every process and keep the sampler alive ([713c9d7](https://github.com/tzzs/meerkat/commit/713c9d71c985d8a974680736f56dab6fe9d36a0a))
* Pulse always keeps a tray icon, and its icons follow the order in Settings ([cb683de](https://github.com/tzzs/meerkat/commit/cb683de3b848cc733f32a2b821854723494dd3e3))
* remembered app volumes were only restored for apps already playing when Pulse started ([b382df9](https://github.com/tzzs/meerkat/commit/b382df93a8e8dcf2a72c128965b00baa151ff468))
* report adapters, availability and dismissals as they actually are ([06dba8d](https://github.com/tzzs/meerkat/commit/06dba8d96896ba84bf0d7cfd7e6a99b136753e40))
* report real video memory use and label the mixer columns ([0e4bce5](https://github.com/tzzs/meerkat/commit/0e4bce567a5f1795db9ceaa022c526d2a885f8e6))
* saving a setting can no longer freeze the tray and the window, and the mixer, history and report calls stop running on the UI thread ([caafc8a](https://github.com/tzzs/meerkat/commit/caafc8aea0fd04f630292e0dcb955342eeaec336))
* settings from an older version were reset to defaults, new tabs never arrived, and anything the UI sent was stored as is ([7b66b6c](https://github.com/tzzs/meerkat/commit/7b66b6c02868913f641786686e3933832ca8a084))
* signing in no longer opens an empty "localhost refused to connect" window ([a6a6eb7](https://github.com/tzzs/meerkat/commit/a6a6eb7edd1165c767112da0a3b6f57427e972b4))
* stop animating noise, and let each row say what it means ([4e09868](https://github.com/tzzs/meerkat/commit/4e09868ef87727f5406426733d36defd117341e9))
* the history is written when Pulse exits, and a debug build stops rewriting 125 KB every second ([3980837](https://github.com/tzzs/meerkat/commit/39808378dd1fa6090a4f50bb0d9e76f1e4b19d2c))
* the History tab rendered as an empty frame, and only a real run could see it ([69668a0](https://github.com/tzzs/meerkat/commit/69668a079ec65f35293e4c9a5f8657d77c5c6932))
* the keep-awake request lives on the main thread, where Windows can actually clear it ([d61f28b](https://github.com/tzzs/meerkat/commit/d61f28beda6f76e1d067cc9700e563a39c780c81))
* the last English strings in the Chinese window, and durations in the language's own units ([8b9d039](https://github.com/tzzs/meerkat/commit/8b9d0392f1d6e82c541ecc50391aabe472d74686))
* the last two tray locks, and six casts that hid nothing ([4210fc3](https://github.com/tzzs/meerkat/commit/4210fc3bc970d499ebf8747df104dc19b30bdc5a))
* the mcp tools and pipe are named for this app, not the one before it ([cdce97e](https://github.com/tzzs/meerkat/commit/cdce97e03596ee24d4fb6a48e0208447f0949dfd))
* the merged branch's sampler, which the merge had left unwired ([fedfb45](https://github.com/tzzs/meerkat/commit/fedfb45567a4ad3ba9be9e8188b434aee5888c63))
* the panel follows settings changed in the window, and a refused save rolls back ([e1ef40b](https://github.com/tzzs/meerkat/commit/e1ef40ba43a3e205b4df1e5963cf6a16794fd32b))
* the panel's sparklines span their tiles again, and the header names the whole chip ([8af3d1c](https://github.com/tzzs/meerkat/commit/8af3d1ca8751fa6f278f399396ecd037fb815178))
* the portable script parses under the runner's PowerShell ([1bc4d12](https://github.com/tzzs/meerkat/commit/1bc4d12d427bec5b66e274535659a2b5c4873902))
* the release check undoes the login item it causes ([06ab01c](https://github.com/tzzs/meerkat/commit/06ab01ce91033c66fb6e992abe19fc964232fa00))
* the shortcut tooltip goes on a wrapper, so the tab keeps its own state ([85de2ee](https://github.com/tzzs/meerkat/commit/85de2ee6b584620b4ebcd53b0a86c067d7a846d6))
* the storage map counted the same disk twice and hid what was left ([af44d3f](https://github.com/tzzs/meerkat/commit/af44d3f3b62eb0c68897405eca53ea9c15de06ae))
* the sweep could print "no problems found" against a blank window ([143d8bc](https://github.com/tzzs/meerkat/commit/143d8bcc3e763771a148f064d7f342e4cb214928))
* the temperature tab stops offering elevation, and a stopped fan reads as stopped ([a0233f7](https://github.com/tzzs/meerkat/commit/a0233f796d6dc0ef68e653ff93a418ea12f7eb71))
* the tray panel opens beside the icon, on the right monitor, and closes on a second click ([c295aea](https://github.com/tzzs/meerkat/commit/c295aeabb1d319151bce886c4344959dd403d591))
* the tray readouts are legible on a light taskbar, square, honest and quiet ([b2e2627](https://github.com/tzzs/meerkat/commit/b2e26271a2379caa9e2c44d5953a2c42135cb585))
* toasts come from "Pulse" and say what happened, in the user's language ([035b4cc](https://github.com/tzzs/meerkat/commit/035b4cc7beef6b06743cf05415d03ec4a9c50292))
* with both windows on screen a tick is broadcast once, not sent to each ([38de5a7](https://github.com/tzzs/meerkat/commit/38de5a73984c04ade5851f799698ce8fbc9f2b26))


### Performance Improvements

* a tick goes only to a window somebody can see, and a window brought back hears about it ([5527bd4](https://github.com/tzzs/meerkat/commit/5527bd4be85b0097190596bf32855161c114600b))
* NVIDIA's driver was loaded, initialised and shut down every five seconds, waking the discrete GPU ([76dd785](https://github.com/tzzs/meerkat/commit/76dd785684a7e6ac5153bd0dc97bf18609672a2d))
* rows and charts that did not change are not drawn again, and hidden windows do not animate ([26a6caa](https://github.com/tzzs/meerkat/commit/26a6caa59e87438b6bd6704aa5854c46fb44b1bc))
* window the application list and label the folded group ([ce6a818](https://github.com/tzzs/meerkat/commit/ce6a81897fb70726330e62df2698d52df6e635b6))
