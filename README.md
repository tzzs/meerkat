# Meerkat

An Activity-Monitor-style system monitor for Windows. It shows **applications, not a wall of
processes**: every helper process is folded into the app that started it, and each app gets one
CPU, memory, disk, network and GPU figure. Tray readouts, a drop-down panel and a full window
share the same live data, and a 30-day history says what happened while you were away.

简体中文界面与英文界面都有；语言跟随系统，也可以在设置里指定。

## What it does

- **Tray readouts** — one notification-area icon per reading (CPU, memory, disk, network, GPU,
  battery, temperature) as a value, a graph, or both. Click one to open the panel.
- **Panel** — tiles or a list of every reading, the busiest apps, and quit-from-here.
- **Window** — Overview, History, CPU, Memory, Disk, Network, GPU, Power/Temperature, Sound and
  Bluetooth tabs; an application list with search, sort, pins and Quit / Force quit; history from
  one hour to 30 days.
- **Every app's own history** — what each one did, minute by minute, for 30 days. Click a row for
  the processes it is made of, their command lines, its windows, its ports, its services, and what
  it has read and written since it started. A History tab draws the machine on one timeline, and
  Windows' own event log — crashes, hangs, blue screens, driver resets, failed updates, what woke
  the machine — sits on the same axis.
- **How an app runs** — efficiency mode, priority, and pausing it, remembered per app and applied
  again to every process it starts. Paused apps are released when Meerkat exits.
- **Who wrote today's bytes, and what is listening on which port** — asked by name, with the
  project a dev server is serving.
- **Storage map** — a treemap of what is taking a chosen volume's space, walked on demand with a
  progress read and a cancel, the free space drawn beside the folders, and whatever could not be
  read shown as unknown rather than folded into either. Read-only: it names, it never deletes.
- **Memory and CPU maps** — treemaps of the programs holding RAM and using the CPU. The memory
  map is sized by working set and says shared pages count more than once; the CPU map is sized by
  a five-second average. The smaller apps fold into one box you can double-click to open.
- **Runaway** — dev processes stuck long enough to be worth naming (a core pinned for a quarter of
  an hour, a leak past 8 GB and still climbing, a server holding a port whose project is gone),
  each with the evidence and a way to its detail. It never ends anything itself.
- **Keep awake** — an off-by-default switch that asks Windows not to sleep while Meerkat runs, and
  lets go the moment it exits or the switch goes back.
- **Bluetooth** — connected devices with the batteries that can honestly be read: a percentage from
  the standard service for the ones that expose it, and the reason there is no number for the ones
  that do not (AirPods and their private protocol), never a made-up zero.
- **Worth a look** — apps that keep a core busy, grow in memory over half an hour, hammer the disk
  or the network, plus a toast for each (de-duplicated, with a cool-down).
- **Sound mixer** — per-application volume and mute with live level meters, remembered across
  restarts.
- **AI assistants (off until you turn it on)** — Settings → General prints the line that adds
  Meerkat to Claude Code and other MCP clients. They can ask what is using the machine, what
  holds a port, what an app did this week and what Windows logged. It is read-only: the one
  action, quitting an app, is a question the user answers in Meerkat's own window.
- **Game performance sessions.** Record one app or the foreground window while you play. Read a
  report afterwards with the findings and the fluctuation of every metric.
- **Tools and startup items.** One Tools tab opens the sound mixer, Bluetooth, performance
  sessions, and a startup manager. The manager lists HKCU Run, both HKLM Run views, and both
  Startup folders. It can disable, delete, and restore an entry, with a backup written first.

Nothing is faked: a reading Windows does not give an unprivileged process is shown as unavailable
instead of as zero. Processes are read from the kernel's own table, so Defender, Windows Update
and every service host are measured and named without elevation — service hosts for the services
they run, which is what Windows calls them in its own language. Per-app network *bytes* need an
ETW session only an administrator can open. The CPU package temperature is not reachable by any
user-mode Windows API at all — the one ACPI thermal zone this machine exposes reports a static
chassis reading that stays put under a full load, so it is shown as unavailable rather than
passed off as the processor; the GPU's own temperature, fan and live power come from the vendor
library without elevation.

Meerkat has no account, no telemetry and makes no network requests.

## Game performance sessions

Open the Performance tab. Choose the app you want to watch, or leave Meerkat following the
foreground window. Press Start before the game and Stop when you finish. The tab keeps a live
readout while a session runs and lists finished sessions underneath. Open one to see the verdict,
the findings and a chart for every metric.

CPU and GPU usage, memory use, VRAM use and GPU temperature come from Windows and the vendor
library. A reading that cannot be made stays unavailable. Two readings need a source outside
Meerkat.

FPS comes from a PresentMon CSV when PresentMon is writing one to `presentmon.csv` in Meerkat's
data directory. Start that capture before the session. Without it the report marks FPS as
unavailable and leaves out FPS findings. Meerkat never uses the monitor refresh rate as a
substitute for a measured frame rate.

CPU package temperature has no user-mode API on Windows, so the report leaves it unavailable
rather than passing a chassis sensor off as the processor. GPU temperature comes from NVML on
NVIDIA cards.

Sessions are stored in `perf-sessions.json` in the data directory. The newest 30 are kept.

## Tools center and startup items

Open **Tools** in the tab bar, or press Ctrl+0. Its cards lead to the sound mixer, Bluetooth,
performance sessions, and **Startup items**. Escape or the back arrow returns to the cards.

The startup manager reads these five locations:

| Source | Location |
|---|---|
| Current user | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |
| All users, 64-bit view | `HKLM\Software\Microsoft\Windows\CurrentVersion\Run` |
| All users, 32-bit view | the same key through the WOW64 32-bit view |
| Current user Startup folder | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` |
| All users Startup folder | `%ProgramData%\Microsoft\Windows\Start Menu\Programs\Startup` |

Search matches the name, command, arguments, location, or target. The source and state filters
combine with the search, and Refresh reads every location again.

**Enable and disable.** Disabling a registry value deletes it from Run and keeps its original name,
type, and text in Meerkat's backup file. The row stays in the list as disabled, and its switch puts
the exact value back. Disabling a `.lnk` renames it to `.lnk.disabled`; enabling it renames the file
back. Other files in a Startup folder stay visible and read-only.

**Delete and restore.** Delete asks for confirmation, writes a copy under the data directory, and
only then removes the entry. The **Deleted backups** card lists those copies. Restore writes the
original entry back. It refuses to overwrite a different entry that has appeared in the meantime.

Registry modification time is the Run key's last-write time, because Windows does not expose a
timestamp per value. Risk labels report evidence only: all-users location, a missing or unresolved
target, a network or temporary path, a script target, an unreadable shortcut, or both `.lnk` and
`.lnk.disabled` present. Meerkat's own login entry is read-only here; change it in Settings.

All-users entries may need administrator rights. Windows then returns an access error and Meerkat
shows it without changing anything. Meerkat never elevates itself.

## 工具中心与启动项

打开标签栏里的**工具**，或按 Ctrl+0。卡片分别进入声音混音器、蓝牙、性能会话和**启动项**；按
Escape 或左上角返回箭头回到卡片。

启动项管理器读取五个位置：当前用户的 HKCU Run、所有用户的 HKLM Run 64 位与 32 位视图、
当前用户的启动文件夹（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`）和所有用户的
启动文件夹（`%ProgramData%\Microsoft\Windows\Start Menu\Programs\Startup`）。

搜索会同时匹配名称、命令、参数、位置和目标路径，来源与状态筛选可以和搜索一起使用。

**禁用与启用。** 禁用注册表项会从 Run 删除该值，并把原始名称、类型和文本写入 Meerkat 的备份
文件；列表中仍显示这一项为已禁用，开关可以把它原样写回。禁用 `.lnk` 会改名为
`.lnk.disabled`，启用时再改回来。启动文件夹里的其他文件只显示、不可修改。

**删除与恢复。** 删除前会弹出确认框，先复制到数据目录，成功后才移除原项目。**已删除的备份**
卡片列出这些副本，可以把原项目写回。如果目标位置之后出现了不同的项目，恢复会拒绝覆盖。

注册表的修改时间显示的是 Run 键的最后写入时间，因为 Windows 不提供每个值的独立时间戳。
风险提示只报告可以观察到的事实：所有用户位置、目标缺失或无法解析、网络或临时路径、脚本目标、
快捷方式不可读、`.lnk` 和 `.lnk.disabled` 同时存在。Meerkat 自己的登录项在这里只读，请到设置中修改。

所有用户的启动项可能需要管理员权限。Windows 拒绝时 Meerkat 会显示访问错误，并且不做任何改动；
Meerkat 不会自行提权。

## Requirements

- Windows 10/11 x64 with the WebView2 runtime
- Rust, **stable-x86_64-pc-windows-gnu**, with MinGW binutils on `PATH` (`dlltool`, `windres`)
- Node 24 and pnpm 10

## Develop

```bash
pnpm install
pnpm tauri dev
```

Things worth knowing:

- A debug build loads the Vite dev server, so it never registers itself to start at sign-in, and it
  removes a sign-in entry that points at itself (an older build used to leave one behind, which
  opened an empty "localhost refused to connect" window at every sign-in).
- `MEERKAT_DATA_DIR=<dir> pnpm tauri dev` (a debug build only) keeps its data somewhere else, so
  a test instance can run beside the one in daily use.
- `MEERKAT_DEV_MIRROR=1 pnpm tauri dev` makes the debug backend mirror its state into
  `%APPDATA%\com.tzz.meerkat\dev`, so `pnpm dev` in a plain browser shows the same live figures.
- If `cargo` fails once with `dlltool could not create import library … .dll_imports`, it is a
  parallel-build race in some MinGW distributions: re-run with `-j 2`.
- The UI probes in `scripts/*.mjs` talk to the WebView2 debugging port; each file's header says how
  to start the app for it (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`).
- The app icon is `src-tauri/icons/icon-source.png`: the top-left mark from the logo board,
  cut out at its native 420×349 with a transparent background. `python scripts/make_icons.py`
  (Pillow only) redraws `icon.png`, `icon.ico`, `icon-share.png` and `tray.png` from it,
  shrinking for the smaller sizes and never upscaling past the source.

### Checks

```bash
pnpm build          # tsc --noEmit + vite build
pnpm test           # vitest (pure formatting, series, ordering, number parsing, …)
cd src-tauri && cargo test
node scripts/release-check.mjs   # runs the release binary and reads the CSP header off it
```

## Build and package

```bash
pnpm tauri build          # NSIS installer (per-user)
pnpm package:portable     # zip with meerkat.exe and WebView2Loader.dll
```

## Where things live

User data is in `%APPDATA%\com.tzz.meerkat\`:

| File | What |
|---|---|
| `settings.json` | versioned and migrated on load (the previous version is kept once as `settings.v<N>.json.bak`); an unreadable file is kept as `settings.json.bad` |
| `history.json` | the machine as a whole: one-minute points for two hours, five-minute for a day, hourly for 30 days |
| `apps.db` | what each *app* did, per minute for a day and per ten minutes for 30, in SQLite |
| `daily.json` | bytes moved per local day, for the 7- and 30-day totals |
| `insights.json` | the "worth a look" list |
| `perf-sessions.json` | finished game sessions, their samples and their reports, newest 30 kept |
| `rules.json` | how an app should run (efficiency mode, priority, muted alerts) |
| `audio-volumes.json` | remembered per-app volumes |
| `startup-backups.json` | original startup values and copies kept for restore, under `startup/backups/` |
| `logs/meerkat.log` | diagnostics (rotated at 512 KiB); the last lines are in Settings → About → Copy report |

A folder left by the build that was called Pulse (`com.tzz.pulse`) is adopted on the first launch
of this one, for any file this build does not have yet. It is never overwritten, and it is never
deleted.

Source layout:

- `src-tauri/src` — `metrics/` (sampler, `ntproc` (the kernel's process table), `grouping`
  (processes → apps), `services`, `projects`, PDH counters, GPU, battery, network), `history`
  (the machine), `apphistory` (per app, SQLite), `daily`, `events` (Windows' event log), `rules`
  + `control` (how an app runs), `alerts`, `settings`, `startup` (startup items and their backups),
  `audio` (Core Audio), `tray*` / `menu`
  (notification-area icons and the panel), `quit` (what may be closed and how), `toast`, `mcp`,
  `i18n`, `diag`, `ipc`.
- `src` — `App.tsx` (window), `panel/` (tray panel), `components/`, `lib/` (store, IPC, pure
  helpers with tests), `i18n/`.
