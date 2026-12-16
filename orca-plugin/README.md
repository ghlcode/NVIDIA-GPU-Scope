# NVIDIA GPU Scope for Orca

A sidebar panel for [Orca](https://orca.dev) that shows live NVIDIA GPU metrics from `nvidia-smi`, plus host CPU and memory usage in a compact dashboard. It follows the focused workspace: local workspaces read the local machine, while SSH targets and paired Remote Orca Server workspaces read the remote host over SSH.

## Features

- Host CPU and memory usage at the top of the panel
- Live GPU utilization, VRAM used/total, temperature, and power draw/limit
- Multiple GPUs shown simultaneously
- Pin any GPU to the top of the panel
- Manual refresh button and configurable polling interval
- Synced CPU/RAM and GPU summary in Orca's top status bar, updated even when the panel is closed; multi-GPU VRAM is shown per card, hover for details and click to refresh
- Automatically switches between local and remote SSH hosts with the focused workspace, and shows which host is being monitored
- No telemetry or external network requests

## Requirements

For the local machine, `nvidia-smi` must be available on the machine running the Orca host. Verify it with:

```bash
nvidia-smi
```

For remote workspaces, the plugin resolves the focused workspace's host through Orca:

- SSH workspace targets (`ssh:...`) are mapped to their Orca SSH target name, which must match a unique `Host` alias in your OpenSSH config (`~/.ssh/config`) with a distinct `HostName`.
- Paired Remote Orca Server workspaces are matched to their SSH-backed environment deployment and then to the same OpenSSH alias.
- Non-interactive SSH login (`BatchMode=yes`, trusted host key, working key/agent) must work for that alias, and the workspace directory must exist on the remote POSIX host.
- The remote host needs `nvidia-smi` on its non-login `PATH` (or set the `remoteNvidiaSmiPath` setting).

If `nvidia-smi` is installed at a non-standard location, set the `nvidiaSmiPath` (local) or `remoteNvidiaSmiPath` (remote) plugin setting.

## Install and use

The plugin lives in this folder (`orca-plugin/`). In Orca:

1. Open **Settings -> Plugins -> ... -> Development folders...** and add this folder.
2. Approve the plugin when asked. It runs its own Node.js worker to execute `nvidia-smi` and SSH, and requests `settings:own` and `workspace:read`.
3. Open the **GPU Scope** panel from the sidebar.

Or use the CLI from this folder. Register the CLI in Orca under **Settings → General → Orca CLI**, then use the command for your OS:

| OS | CLI command |
| --- | --- |
| Windows PowerShell | `& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe"` |
| macOS | `orca` |
| Linux | `orca-ide` |

```bash
orca plugin dev watch .   # loads this folder into Orca, prints logs/reloads; Ctrl-C unloads
orca plugin open .        # opens the GPU Scope panel in Orca's right sidebar
orca plugin update local.nvidia-gpu-scope   # refresh an installed folder copy
```

Replace `orca` with `orca-ide` on Linux or the full Windows path in PowerShell if `orca` is not on `PATH`.

## Settings

| Setting | Default | Description |
| --- | ---: | --- |
| `refreshInterval` | `1000` | Polling interval in milliseconds (500-10000) |
| `nvidiaSmiPath` | `nvidia-smi` | Path to the `nvidia-smi` executable on the local Orca host |
| `remoteNvidiaSmiPath` | `nvidia-smi` | Path to `nvidia-smi` on remote SSH hosts |
| `queryTimeout` | `15000` | Maximum time in milliseconds to wait for a single `nvidia-smi` query (1000-60000) |

## Project layout

```text
orca-plugin.json   Plugin manifest (panel, worker, settings, capabilities)
src/panel.tsx      Components panel drawn by Orca
src/worker.ts      Worker entry: registers gpu.snapshot and refresh, starts polling
src/runtime.ts     Shared poller and status bar summary formatting
src/nvidia.ts      Local nvidia-smi invocation, CSV parsing, fallback query
src/system.ts      Local host CPU and memory sampling
src/service.ts     Snapshot assembly, settings parsing, error retention
src/targets.ts     Focused workspace -> local or SSH target resolution
src/remote.ts      Persistent SSH collector for remote GPU and host stats
src/monitor.ts     Workspace-following local/remote monitor
src/protocol.ts    Typed panel <-> worker request contract
src/panel.check.ts Scenarios for `orca plugin check`
```

Orca transpiles the TypeScript/TSX files directly, so there is no build step.

## Development

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
```

Use `orca-ide` on Linux, or the full `orca.exe` path in Windows PowerShell.

## Limitations

- Only NVIDIA GPUs supported by `nvidia-smi` are detected.
- Remote monitoring supports POSIX SSH hosts (Linux/macOS) where the workspace path starts with `/` and `/proc` is available for CPU/memory stats. Remote Windows SSH targets are not covered.
- Remote workspaces must resolve to an Orca SSH target with a unique OpenSSH alias and working non-interactive authentication; arbitrary remote folders not listed by Orca or paired servers without an SSH deployment cannot be matched.
- On some Windows/WDDM systems, `nvidia-smi` cannot expose compute-process information. All other available metrics continue to update.
- Metric availability varies by GPU model, driver, and operating mode; unavailable values are shown as `N/A`.

## License

MIT
