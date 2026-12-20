# Meerkat

[English](README.md) · [简体中文](README.zh-CN.md)

[![CI](https://github.com/tzzs/meerkat/actions/workflows/ci.yml/badge.svg)](https://github.com/tzzs/meerkat/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/tzzs/meerkat?label=release)](https://github.com/tzzs/meerkat/releases/latest)

Meerkat 是一个 Windows 系统监控工具，按应用展示资源占用，而不是铺开一长列进程。它把每个辅助进程归到启动它的应用下，每个应用只有一个处理器、内存和磁盘数字，历史记录保留 30 天。托盘读数、下拉面板和完整窗口共用同一份实时数据。

<img src="docs/pr-16/gpu-after.png" width="1000" alt="Meerkat 的 GPU 标签页，显示占用、显存、温度、适配器、最忙的应用和历史">

GPU 标签页。截图是中文界面。Meerkat 跟随 Windows 显示语言，也提供英文界面。

## 功能

### 按应用，而不是按进程

辅助进程会归到启动它们的应用下。每个应用显示一个处理器、内存和磁盘数字，以及进程数、连接数、监听端口、窗口和 Windows 服务。对于开发服务器，Meerkat 还会显示它服务的项目文件夹。

应用列表支持搜索、排序、置顶、结束任务和强制结束。应用规则会记住效率模式、优先级和提醒静音。效率模式和优先级会对应用之后启动的进程继续生效。暂停是一次性操作，只作用于当前进程。

### 存储与资源分布图

磁盘标签页用矩形树图显示一块磁盘的空间被什么占用。只有你点击扫描时它才运行，会显示进度，也可以取消。空闲空间画在文件夹旁边，读不到的部分标为未知。这张图只读。

内存分布图按工作集决定方块大小。处理器分布图取最近 5 个样本的平均值。较小的应用会合并成一个方块，可以打开查看。

### 托盘、面板和窗口

托盘可以显示处理器、内存、磁盘、网络、GPU、电池和温度的读数，每项可以是数值、图形或两者。点击托盘图标打开面板，面板里有你选择的读数、最忙的应用和结束任务的操作。窗口还提供概览、回顾、处理器、内存、磁盘、网络、GPU、电池或温度、声音、蓝牙、性能和工具标签页。

### 历史、提醒和系统事件

Meerkat 保存 1 小时到 30 天的整机历史：最近 2 小时为 1 分钟一个点，最近 1 天为 5 分钟一个点，30 天内为 1 小时一个点。它也为每个应用保存历史：1 天内为 1 分钟一行，30 天内为 10 分钟一行。打开一个应用，可以看到它的进程、命令行、窗口、端口、服务和磁盘读写。

回顾标签页把 Windows 事件日志和指标画在同一条时间线上：崩溃、无响应、蓝屏、断电、睡眠与唤醒、显卡驱动重置、硬件错误和已安装的更新。值得关注记录持续的高 CPU 占用（按整机比例）、内存增长、磁盘或网络流量过高，以及整机温度。网络提醒会点名连接数最多的应用，因为 Windows 不提供每应用的网络字节数。失控的进程只列出看起来卡住的开发进程，从不替你结束它们。

### 声音、蓝牙和电源

声音标签页控制输出设备、每个应用的音量和静音，并显示实时电平。Meerkat 另外保存一份设置，所以应用音量在重启或音频服务重启后仍然有效。蓝牙显示已连接和已配对的设备，以及每个设备能上报的电量。阻止电脑睡眠默认关闭。开启后，Meerkat 请求 Windows 在它运行期间不要睡眠，并在退出时取消请求。

### 性能会话

录制一个应用或前台窗口，用来观察游戏或工作负载。Ctrl+Alt+P 可以开关前台窗口录制。报告给出结论、发现，以及处理器、GPU、内存、显存、GPU 温度和帧率的图表。帧率需要 PresentMon 把 `presentmon.csv` 写进数据目录。没有这个文件时，报告把帧率标为不可用。Meerkat 保留最新 30 个会话。

### 工具与启动项

工具里有声音混音器、蓝牙、性能会话、屏幕时间和启动项管理器。启动项管理器读取当前用户的 Run 键、所有用户的两个 Run 视图，以及两个启动文件夹。它可以禁用、启用、删除和恢复启动项。注册表值保存在 `startup-backups.json`，快捷方式文件会被复制或改名，以便恢复。风险提示只报告实际观察到的事实。

### AI 助手

MCP 服务默认关闭。开启后，设置里会显示把 Meerkat 接入 Claude Code 和其他 MCP 客户端的命令。服务在本机通过 stdin/stdout 和一个只允许当前 Windows 用户打开的命名管道运行，且只读。结束应用是一个请求，需要你在 Meerkat 里确认。

Meerkat 不会编造数字。Windows 不提供的读数，界面会标为不可用。常见问题会说明处理器封装温度和每应用的网络字节数，蓝牙一节会说明使用私有协议的电池。

## 系统要求

- Windows 10 或 Windows 11，64 位。
- Microsoft Edge WebView2 运行时。安装程序会在缺少它时下载。便携版要求系统已经安装。
- 正常使用不需要管理员权限。

## 安装

从 [GitHub Releases](https://github.com/tzzs/meerkat/releases/latest) 下载最新版本。

- 安装包：`Meerkat_<version>_x64-setup.exe`，为当前用户安装。
- 便携版：`Meerkat-<version>-portable-x64.zip`，里面有 `Meerkat\meerkat.exe`。解压后直接运行，不走安装程序。

Meerkat 默认注册为登录时启动。可以在设置里关掉。从登录项启动时它留在托盘。手动启动时它会打开窗口。

## 使用说明

### 概览

窗口默认停在概览。用标签栏切换视图，用搜索框（Ctrl+F）查找应用，或用 Ctrl+1 到 Ctrl+9 按标签在栏中的位置选择。关闭窗口会把 Meerkat 收进托盘，采样继续。点击托盘图标打开面板，需要它常驻时，可以点保持打开。要停止 Meerkat，用托盘菜单里的退出。

### 回顾

回顾标签页在一条时间线上显示一项整机指标。可以选择处理器、内存、磁盘写入或 GPU，以及最近 1 小时到最近 30 天的范围。点击图表选中某一刻。再点一次或按 Esc 取消。Windows 事件日志和指标在同一条轴上，所以一次崩溃或驱动重置能和当时的处理器、内存对上。

### 性能

打开性能，选择要监控的应用，或跟随前台窗口。开始游戏前按开始，结束后按停止。标签页会显示实时读数，下面列出已完成的会话。会话在每个指标采样周期记录一个样本。窗口可见且使用交流电时为 1 秒，没有窗口可见或使用电池时为 2 秒，两者同时成立时为 4 秒。

帧率来自数据目录里的 PresentMon CSV，文件名为 `presentmon.csv`。请在会话开始前启动采集。没有这个文件时，报告把帧率标为不可用，也不生成帧率相关的发现。Meerkat 不会拿显示器刷新率代替实测帧率。

### 声音

从标签栏或工具中心打开声音。这里显示输出设备音量、输入设备、每个应用的音量和静音，以及实时电平。Windows 会告诉你哪些应用打开了麦克风，但不提供每个应用的输入音量。

### 蓝牙

已连接设备会列出它能通过标准电池服务上报的电量。使用私有协议的设备，例如 AirPods 和多数耳机，不显示数字，而不是编一个 0。

### 工具中心

打开标签栏里的工具，或按 Ctrl+0。卡片分别进入声音混音器、蓝牙、性能会话、屏幕时间和启动项。按 Escape 或返回箭头回到卡片。

### 屏幕时间

在「工具 → 屏幕时间」里选择「开启应用统计」才开始记录。可以按日、周、月、年查看前台使用时间。周一为一周的开始。年度总结列出使用最久的一天、应用和网站。日均值只统计有记录的日期。

网站统计需要另行同意。先在「数据与隐私」开启网站统计，再在 Chrome 或 Edge 的扩展页手动加载随附的[扩展](browser/screen-time/README.md)，并在扩展中开启。每款浏览器只选择一个用户配置。网站时长已计入浏览器用量。已识别的浏览器如果没有经过确认的普通前台站点，将跳过这一段时间。

可随时暂停、关闭、修改保留期，单独清除网站记录或清除全部记录。关闭后已存数据仍按保留期清理。如需清除后停止记录，请先暂停。详见[统计口径与隐私说明](docs/screen-time.md)。

### 启动项

启动项管理器读取五个位置：

| 来源 | 位置 |
| --- | --- |
| 当前用户 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |
| 所有用户，64 位视图 | `HKLM\Software\Microsoft\Windows\CurrentVersion\Run` |
| 所有用户，32 位视图 | 同一个键的 WOW64 32 位视图 |
| 当前用户启动文件夹 | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` |
| 所有用户启动文件夹 | `%ProgramData%\Microsoft\Windows\Start Menu\Programs\Startup` |

搜索会匹配名称、命令、参数、位置或目标路径。来源和状态筛选可以和搜索一起使用。用开关启用或禁用一项。禁用注册表值会把它从 Run 中删除，并把原始名称、类型和文本写入备份。禁用快捷方式会把它改名为 `.lnk.disabled`。

删除前会弹出确认框。注册表值会记录到 `startup-backups.json`，快捷方式会复制到 `startup/backups/`，然后才移除原项目。已删除的备份会列出这些备份，并可以把原项目写回。如果目标位置之后出现了不同的项目，恢复会拒绝覆盖。

所有用户的启动项可能需要管理员权限。Windows 会返回访问错误，Meerkat 不做任何改动，也不会自行提权。Meerkat 自己的登录项在这里只读，请到设置里修改。

## 常见问题

### 需要管理员权限吗？

正常使用不需要。Meerkat 以当前登录用户的身份运行，从不自行提权。所有用户的启动项可能需要管理员权限。Windows 会返回访问错误，Meerkat 不做任何改动。

### 数据存在哪里？

屏幕时间单独保存在 `%LOCALAPPDATA%\com.tzz.meerkat\screen-time`。其他数据的位置如下。

`%APPDATA%\com.tzz.meerkat\`。

| 文件 | 内容 |
| --- | --- |
| `settings.json` | 设置。无法读取的文件会保留为 `settings.json.bad`，迁移过的文件会保留一份备份 `settings.v<N>.json.bak`。 |
| `history.json` | 整机历史：最近 2 小时为 1 分钟一个点，最近 1 天为 5 分钟一个点，30 天内为 1 小时一个点。 |
| `apps.db` | 每应用使用情况，SQLite 格式：1 天内为 1 分钟一行，30 天内为 10 分钟一行。 |
| `daily.json` | 每个本地日的网络字节数，用于 7 天和 30 天合计。 |
| `insights.json` | 值得关注的列表。 |
| `perf-sessions.json` | 性能会话和报告。保留最新 30 个。 |
| `perf-samples/<id>.jsonl` | 正在录制的性能会话的采样日志。会话结束后删除。 |
| `rules.json` | 每个应用的效率模式、优先级和提醒静音设置。 |
| `paused.json` | 手动暂停的进程。没有暂停项时删除；下次启动会读取它，释放上次遗留的暂停。 |
| `audio-volumes.json` | 记住的每应用音量和静音状态。 |
| `startup-backups.json` | 启动项的原始注册表值和备份记录。快捷方式副本放在 `startup/backups/`。 |
| `logs/meerkat.log` | 诊断日志。超过 512 KiB 后轮转为 `meerkat.log.1`。 |
| `app-icons/` | 从 Windows Shell 提取并缓存的应用图标，用于应用列表。 |
| `icons/` | 通知使用的应用图标缓存。 |

改名前的版本（`com.tzz.pulse`）留下的文件夹会在第一次启动时被采用，只复制当前版本还没有的文件。原文件夹不会被覆盖，也不会被删除。

### 采集什么，上传什么？

Meerkat 读取进程名、命令行、窗口标题、服务名、监听端口、存储地图里的文件路径，以及 Windows 事件日志。它只在本地读取这些内容。正常使用时，保存的数据就是上面列出的文件。

Meerkat 没有账号，没有遥测，也不发起网络请求。它不上传任何内容。只有系统缺少 WebView2 时，安装程序才会从 Microsoft 下载运行时。

MCP 服务默认关闭。开启后，一个本地进程通过 stdin/stdout 和一个只允许当前 Windows 用户打开的命名管道回答 AI 助手的问题。它只读。遮掉密钥的命令行和窗口标题会交给助手，助手可能把它们发给自己的模型。Meerkat 不发送这些内容。

### 为什么没有处理器温度？

Windows 没有给普通进程读取处理器封装温度的接口。有些机器的 ACPI 热区只报告一个固定的机箱温度读数，满载时也不变。Meerkat 把它显示为不可用，而不是当成处理器温度。GPU 的温度、风扇转速和功耗来自厂商库，不需要提权。

### 为什么没有每个应用的网络字节数？

Windows 只向提权的监听器报告每个应用的网络字节数。Meerkat 不提权，所以显示整机网络速率，以及每个应用的连接数和监听端口。

### 需要联网吗？

不需要。Meerkat 可以离线使用。只有系统缺少 WebView2 时，安装程序才需要联网。

## 开发

### 前置依赖

- Windows 10 或 Windows 11，64 位。
- Node.js 24 和 pnpm 10.25.0。CI 使用这两个版本。
- Rust stable，1.85 或更新。CI 使用默认的 MSVC 工具链。GNU 工具链也可以构建。
- WebView2 运行时。
- 使用 MSVC 构建时需要 Microsoft C++ 生成工具。

### 本地运行

```powershell
pnpm install
pnpm tauri dev
```

要让调试版本把数据放到别的文件夹，在启动前设置 `MEERKAT_DATA_DIR`。这样测试实例可以和日常使用的实例并存。

```powershell
$env:MEERKAT_DATA_DIR = "<dir>"
pnpm tauri dev
```

### 检查

```powershell
pnpm build          # 类型检查并打包前端
pnpm test           # Vitest 单元测试
pnpm check:css      # CSS token 检查
cargo test --manifest-path src-tauri/Cargo.toml
```

执行 `pnpm tauri build` 之后，`node scripts/release-check.mjs` 会启动打包后的程序，检查页面能否在 CSP 下正常渲染。

### 构建

```powershell
pnpm tauri build          # NSIS 安装包
pnpm package:portable     # 便携版 zip
```

要把已签名的安装包发布到 Microsoft Store，见[应用商店发布](docs/store-publishing.md)。

## 贡献

发现 bug 或有功能建议，请开 issue。欢迎提交 pull request，请让每个 PR 只做一件事。提 PR 前请运行 `pnpm build`、`pnpm test`、`pnpm check:css`，以及 `cargo test --manifest-path src-tauri/Cargo.toml`。

## 许可证

Meerkat 基于 [MIT 许可证](LICENSE)开源。

## 语言

[English](README.md) · [简体中文](README.zh-CN.md)
