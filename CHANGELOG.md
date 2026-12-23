# Changelog

All notable changes to NVIDIA GPU Scope are documented in this file.

## Orca Plugin 1.0.0

- Added **Monitored servers** to track multiple SSH hosts alongside the current workspace. Each host refreshes independently.
- Added host and GPU pinning. The status bar shows an icon and the pinned name, defaulting to **Local host**.
- Made the status bar open device details with native usage bars, clock speeds, and driver versions. Click again to return to the compact view.

## Orca Plugin 0.3.2

- Made Orca CLI discovery cross-platform for remote workspace resolution: bundled `orca.exe` or `orca` on Windows, `orca` on macOS, and `orca`/`orca-ide` on Linux, with `ORCA_CLI_COMMAND` as an override.
- Updated installation and packaging documentation with Windows PowerShell, macOS, and Linux commands.

## Orca Plugin 0.3.1

- Added host CPU and RAM usage to the Orca status bar text and tooltip.
- Showed per-GPU VRAM separately for multi-GPU systems on the status bar instead of summing cards together.
- Compactly formatted status bar numbers to keep the item short.

## Orca Plugin 0.3.0

- Added a top status bar item synced with the panel; hovering shows per-GPU utilization, VRAM, temperature, and power, and clicking it refreshes immediately.
- Added the `NVIDIA GPU Scope: Refresh` command used by the status bar item.
- Kept the status bar updating while the plugin is enabled, even with the panel closed, using one shared background poller for the status bar and panel.

## Orca Plugin 0.2.0

- Added a native Orca plugin in `orca-plugin/` with a `GPU Scope` sidebar panel and trusted worker.
- Added local NVIDIA GPU, host CPU, and memory monitoring using `nvidia-smi`.
- Added remote monitoring that follows the focused Orca workspace: SSH targets and paired Remote Orca Server workspaces query the remote host over a persistent SSH session and show the active source label.
- Added GPU pinning, manual refresh, error retention on failed queries, and `refreshInterval`, `nvidiaSmiPath`, `remoteNvidiaSmiPath`, and `queryTimeout` settings.
- Restored Windows variables such as `ProgramFiles` for the worker's `nvidia-smi` child process so NVML initializes inside Orca.
- Requested `settings:own` and `workspace:read` access.

## 1.1.1

- Reported the actual `nvidia-smi` failure text instead of a bare `Command failed` message.
- Fell back to the basic metrics when a driver rejects optional query fields such as `power.draw`.
- Raised the `nvidia-smi` query timeout to 15 seconds and added the `gpuScope.queryTimeout` setting.
- Used the detailed probe result in the startup warning and added a shortcut to the settings.
- Displayed multi-line dashboard errors without collapsing them onto one line.

## 1.1.0

- Added a host CPU and memory monitor at the top of the dashboard.
- Showed CPU load with core count, plus used and total memory with live progress bars.
- Highlighted CPU or memory load at or above 90% in the warning color.
- Kept the host monitor visible when no GPU is detected or `nvidia-smi` fails.
- Reported memory from `MemAvailable` on Linux so page cache is not counted as used.

## 1.0.0

- Renamed the extension and Marketplace package to NVIDIA GPU Scope.
- Added a compact multi-GPU sidebar dashboard.
- Focused dashboard cards on utilization, VRAM, temperature, and power.
- Displayed current and rated power together, for example `10W/250W`.
- Added recent utilization history and GPU pinning.
- Added a compact status-bar entry with a throttled utilization and VRAM tooltip.
- Preserved existing `gpuScope.*` settings and command identifiers.
- Added Remote SSH, WSL, and Dev Container workspace-extension support.

## 0.2.8

- Added separators between GPUs in the status-bar tooltip.
- Kept thin GPU and VRAM progress indicators in the tooltip.
- Reduced hover flicker by throttling tooltip reconstruction.
- Displayed all detected GPUs simultaneously in the dashboard.

## 0.2.7

- Replaced block-style tooltip progress bars with thin line-style bars.

## 0.2.5

- Added GPU and VRAM progress indicators to the hover tooltip.

## 0.2.4

- Kept the status bar compact with an icon and `GPU Scope` label.

## 0.2.0

- Added simultaneous multi-GPU dashboard rendering.
