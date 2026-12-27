# Meerkat

[English](README.md) · [简体中文](README.zh-CN.md)

[![CI](https://github.com/tzzs/meerkat/actions/workflows/ci.yml/badge.svg)](https://github.com/tzzs/meerkat/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/tzzs/meerkat?label=release)](https://github.com/tzzs/meerkat/releases/latest)

Meerkat is a Windows system monitor that shows applications, not a wall of processes. It folds every helper process into the app that started it, gives each app one CPU, memory, and disk figure, and keeps 30 days of history. Tray readouts, a drop-down panel, and a full window share the same live data.

<img src="docs/pr-16/gpu-after.png" width="1000" alt="The GPU tab in Meerkat, with utilization, VRAM, temperature, adapters, busiest apps, and history">

The GPU tab in the earlier layout. This screenshot shows the Chinese interface. Meerkat follows the Windows display language and also ships an English interface.

## Features

### Apps, not processes

Helper processes fold into the application that started them. Each app shows one CPU, memory, and disk figure, its process count, connections, listening ports, windows, and Windows services. For a development server, Meerkat also shows the project folder it serves.

Search, sort, pin, quit, or force quit from the app list. Per-app rules remember efficiency mode, priority, and muted alerts. Efficiency mode and priority also apply to processes the app starts later. Pause is a one-shot action on current processes.

### Storage and resource maps

The Disk tab maps what fills a volume as a treemap. It runs only when you ask, shows progress, and can be cancelled. Free space is drawn beside the folders, and anything it cannot read is shown as unknown. The map is read-only.

The Memory map sizes programs by working set. The CPU map averages the last five samples. Smaller apps fold into one box that you can open.

### Tray, panel, and window

The tray can show CPU, memory, disk, network, GPU, battery, and temperature readouts, each as a value, a graph, or both. Click a tray icon to open the panel with your selected readings, the busiest apps, and quit actions. The sidebar switches between Monitoring, Screen Time, Tools, and Settings. Only Monitoring has a horizontal tab bar, with Overview, History, CPU, Memory, Disk, Network, GPU, and, where available, Battery or Temperature and fans.

### History, insights, and events

Meerkat keeps machine history from one hour to 30 days: one-minute points for two hours, five-minute points for a day, and hourly points for 30 days. It also keeps per-app history, with minute rows for a day and ten-minute rows for 30 days. Open an app to see its processes, command lines, windows, ports, services, and disk reads and writes.

The History tab draws Windows event log entries on the same timeline as the metrics: crashes, hangs, blue screens, power loss, sleep and wake, driver resets, hardware errors, and installed updates. Worth a look records sustained high CPU as a share of the whole machine, growing memory, heavy disk or network traffic, and heat. A network alert names the app with the most connections because Windows does not expose per-app network bytes. Runaway names development processes that look stuck and never ends them.

### Sound, Bluetooth, and power

The sound mixer controls the output device, per-app volume and mute, and live levels. Meerkat keeps its own record so per-app settings survive a reboot or an audio service restart. Bluetooth shows connected and paired devices with the battery each one reports. Keep awake is off by default. When you turn it on, Meerkat asks Windows not to sleep while it runs, and it releases the request on exit.

### Performance sessions

Record one app or the foreground window while you play or work. Ctrl+Alt+P toggles foreground recording. A report shows the verdict, the findings, and a chart for CPU, GPU, memory, VRAM, GPU temperature, and frame rate. FPS needs a PresentMon capture writing `presentmon.csv` to the data directory. Without one, the report marks FPS as unavailable. The newest 30 sessions are kept.

### Tools and startup items

Tools opens the sound mixer, Bluetooth, performance sessions, and a startup manager. The manager reads the current user's Run key, both all-users Run views, and both Startup folders. It can disable, enable, delete, and restore entries. Registry values are kept in `startup-backups.json`, and shortcut files are copied or renamed so they can be restored. Risk labels report observed facts only.

### AI assistants

The MCP server is off by default. When you turn it on, Settings shows the command that connects Meerkat to Claude Code and other MCP clients. The server runs locally over stdio and a named pipe restricted to the current Windows user. It is read-only. Quitting an app is a request that you confirm in Meerkat.

Meerkat does not invent a number. When Windows does not expose a reading, the UI says it is unavailable. The FAQ covers CPU package temperature and per-app network bytes, and the Bluetooth section covers batteries that use private protocols.

## Requirements

- Windows 10 or Windows 11, 64-bit.
- Microsoft Edge WebView2 Runtime. The installer downloads it if it is missing. The portable zip expects it to be installed already.
- No administrator rights for normal use.

## Install

Download the latest release from [GitHub Releases](https://github.com/tzzs/meerkat/releases/latest).

- Installer: `Meerkat_<version>_x64-setup.exe` installs Meerkat for the current user.
- Portable: `Meerkat-<version>-portable-x64.zip` contains `Meerkat\meerkat.exe`. Extract the zip and run the exe. The zip does not run an installer.

Meerkat registers itself to start at sign-in by default. Turn off Start at sign-in in Settings. A start from the login item stays in the tray. A start you make yourself opens the window.

## Usage

### Overview

The window opens on Overview by default. Press Alt+1 for Monitoring, Alt+2 for Screen Time, Alt+3 for Tools, or Alt+4 for Settings. Returning to Monitoring restores the last visible tab you visited. Ctrl+1 through Ctrl+8 select monitoring tabs in their visible order. Hidden tabs take no shortcut. Ctrl+F finds an app in Monitoring.

In narrow windows the sidebar collapses to icons. Hover or focus an icon to see its label and shortcut. Monitoring tabs wrap as needed.

Closing the window hides Meerkat to the tray and sampling continues. Click a tray icon to open the panel, and use Keep open if you want the panel to stay. Quit Meerkat from the tray menu.

### History

The History tab draws one machine metric at a time on a timeline. Pick CPU, memory, disk writes, or GPU, and a range from the last hour to the last 30 days. Click the chart to select a moment. Click again or press Esc to clear it. Windows event log entries sit on the same axis, so a crash or a driver reset lines up with the CPU and memory around it.

### Performance

Open **Tools → Performance sessions** and choose an app or follow the foreground window. Press Start before the game and Stop when you finish. The page shows live readings and a table of past sessions. A session records one sample per metrics tick. The tick is 1 second with a window visible on AC power, 2 seconds with no window visible or on battery, and 4 seconds when both apply.

FPS comes from a PresentMon CSV named `presentmon.csv` in the data directory. Start that capture before the session. Without it, the report marks FPS as unavailable and leaves out FPS findings. Meerkat never substitutes the monitor refresh rate for a measured frame rate.

### Sound

Open **Tools → Sound mixer** to see the output device volume, the input device, per-app volume and mute, and live levels. Windows reports which apps have the microphone open. It does not expose per-app input volume.

### Bluetooth

In **Tools → Bluetooth**, connected devices list the battery each one reports through the standard Battery Service. Devices with a private protocol, such as AirPods and most headsets, show no number instead of a made-up zero.

### Tools center

Select **Tools** in the sidebar or press Ctrl+0. The cards open the sound mixer, Bluetooth, performance sessions, and startup items. Press Esc or choose **Back to tools** to return to the cards.

### Screen Time

Select **Screen Time** in the sidebar or press Alt+2. Recording starts only after you choose **Start recording apps**. Compare days, Monday-based weeks, calendar months, and years. The annual review highlights the busiest recorded day and the most-used app and site. The active-day average excludes days with no samples.

Month and Year include a daily heatmap below the bar chart. Hover over a date or move with the arrow keys to read its duration. Click a recorded day or press Enter to open it. **Back to month** or **Back to year** returns to the same date. Days with no records and future dates have separate markings.

App time is grouped by executable filename. Meerkat stores a static Windows `FileDescription` locally when available. Missing or conflicting descriptions fall back to Google Chrome or Microsoft Edge for their verified browser names, or to a readable filename without `.exe`. Search by display name or filename. Screen Time does not store executable paths.

The app ranking uses icons already cached by the current window and initials for missing or ambiguous matches. Switch to **App cloud** to compare up to eight apps in the selected period. Select an icon to see its full name and recorded time. **View all apps** returns to the searchable ranking.

The [optional Chrome or Edge extension](browser/screen-time/README.md) needs separate approval in Meerkat and in the browser. Use one profile per browser. Verified foreground website time is already part of browser time. Known browsers without a confirmed public site are skipped. The desktop sampler sees the foreground executable name and idle duration. It does not inspect input, window titles, pages or history.

Use **Data & privacy** to change the scope and retention, clear websites while keeping app totals, or clear everything. Pause before clearing to prevent new samples. Turning off recording retains existing totals until they expire. See [measurement and privacy details](docs/screen-time.md).

### Startup items

Open **Tools → Startup items**. The manager reads five locations:

| Source | Location |
| --- | --- |
| Current user | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |
| All users, 64-bit view | `HKLM\Software\Microsoft\Windows\CurrentVersion\Run` |
| All users, 32-bit view | the same key through the WOW64 32-bit view |
| Current user Startup folder | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` |
| All users Startup folder | `%ProgramData%\Microsoft\Windows\Start Menu\Programs\Startup` |

Search matches the name, command, arguments, location, or target path. The source and state filters combine with it. Use the switch to enable or disable an entry. Disabling a registry value removes it from Run and keeps the original name, type, and text in a backup. Disabling a shortcut renames it to `.lnk.disabled`.

Delete asks for confirmation. It records a registry value in `startup-backups.json` or copies a shortcut under `startup/backups/`, and then removes the entry. Deleted backups lists those backups and can restore them. Restore refuses to overwrite a different entry that appeared in the meantime.

All-users entries can need administrator rights. Windows returns an access error and Meerkat changes nothing. Meerkat never elevates itself. Its own login entry is read-only here. Change it in Settings.

## FAQ

### Does Meerkat need administrator rights?

No for normal use. Meerkat runs as the signed-in user and never elevates itself. All-users startup entries may need administrator rights. Windows then returns an access error and Meerkat changes nothing.

### Where does Meerkat store my data?

Screen Time uses the separate non-roaming folder `%LOCALAPPDATA%\com.tzz.meerkat\screen-time`. Other app data follows.

`%APPDATA%\com.tzz.meerkat\`.

| File | Contents |
| --- | --- |
| `settings.json` | Settings. An unreadable file is kept as `settings.json.bad`, and a migrated file keeps one backup as `settings.v<N>.json.bak`. |
| `history.json` | Machine history: one-minute points for two hours, five-minute points for a day, hourly points for 30 days. |
| `apps.db` | Per-app usage in SQLite: minute rows for a day, ten-minute rows for 30 days. |
| `daily.json` | Network bytes per local day, for the 7-day and 30-day totals. |
| `insights.json` | The Worth a look list. |
| `perf-sessions.json` | Performance sessions and their reports. The newest 30 are kept. |
| `perf-samples/<id>.jsonl` | The recording journal for the active performance session. Removed when the session ends. |
| `rules.json` | Per-app efficiency mode, priority, and muted alerts. |
| `paused.json` | Processes paused by hand. Removed when nothing is paused, and read on the next start so a leftover pause is released. |
| `audio-volumes.json` | Remembered per-app volume and mute. |
| `startup-backups.json` | Original registry values and backup records. Shortcut copies are under `startup/backups/`. |
| `logs/meerkat.log` | Diagnostics. Rotated at 512 KiB to `meerkat.log.1`. |
| `app-icons/` | Cached app icons extracted from the Windows shell for app rows. |
| `icons/` | Cached app icons used by notifications. |

A folder left by the pre-rename build (`com.tzz.pulse`) is adopted on first launch for any file this build does not have. It is never overwritten or deleted.

### What does Meerkat collect, and what does it upload?

Meerkat reads process names, command lines, window titles, service names, listening ports, file paths in the storage map, and Windows event log entries. It reads them locally. In normal use, the data it keeps is in the files above.

Meerkat has no account, no telemetry, and makes no network requests. Nothing is uploaded. The installer downloads the WebView2 runtime from Microsoft only when it is missing.

The MCP server is off by default. When you turn it on, a local process answers an AI assistant over stdin and stdout and a named pipe that only your Windows user can open. It is read-only. Command lines with secrets masked and window titles are given to the assistant, and the assistant may send them to its model. Meerkat does not send them.

### Why is CPU temperature unavailable?

Windows has no user-mode API for CPU package temperature. The ACPI thermal zone on some machines reports a fixed chassis reading that does not move under load. Meerkat shows the reading as unavailable instead of passing it off as the processor temperature. GPU temperature, fan speed, and power come from the vendor library without elevation.

### Why are per-app network bytes not shown?

Windows reports per-app network bytes only to an elevated listener. Meerkat does not elevate, so it shows machine-wide network rates and per-app connections and listening ports instead.

### Does Meerkat need an internet connection?

No. Meerkat works offline. The installer needs a connection only when WebView2 is missing.

## Development

See the [Windows architecture and permissions](docs/architecture.md) and the [design system](docs/design/README.md) for theme tokens, component patterns, layout and visual review.

### Prerequisites

- Windows 10 or Windows 11, 64-bit.
- Node.js 24 and pnpm 10.25.0. CI uses these versions.
- Rust stable, 1.85 or newer. CI builds with the default MSVC toolchain. A GNU toolchain build also works.
- WebView2 Runtime.
- Microsoft C++ Build Tools for an MSVC build.

### Run locally

```powershell
pnpm install
pnpm tauri dev
```

To keep a debug build's data in another folder, set `MEERKAT_DATA_DIR` before you start it. This lets a test instance run beside the one you use every day.

```powershell
$env:MEERKAT_DATA_DIR = "<dir>"
pnpm tauri dev
```

### Checks

```powershell
pnpm build          # type-check and bundle the frontend
pnpm test           # Vitest unit tests
pnpm check:css      # CSS token check
cargo test --manifest-path src-tauri/Cargo.toml
```

After `pnpm tauri build`, `node scripts/release-check.mjs` starts the packaged binary and checks that the page renders under the CSP.

### Build

```powershell
pnpm tauri build          # NSIS installer
pnpm package:portable     # portable zip
```

To publish a signed installer to the Microsoft Store, see [Store publishing](docs/store-publishing.md).

## Contributing

Open an issue for a bug or a feature request. Pull requests are welcome. Keep each one focused. Before you open a pull request, run `pnpm build`, `pnpm test`, `pnpm check:css`, and `cargo test --manifest-path src-tauri/Cargo.toml`.

## License

Meerkat is licensed under the [MIT License](LICENSE).

## Languages

[English](README.md) · [简体中文](README.zh-CN.md)
