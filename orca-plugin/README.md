# NVIDIA GPU Scope for Orca

A sidebar panel for [Orca](https://orca.dev) that shows live NVIDIA GPU, CPU, and memory metrics for the focused workspace and any additional SSH servers you configure.

> NVIDIA GPU Scope is an independent community plugin and is not affiliated with or endorsed by NVIDIA Corporation.

## Features

- Host CPU and memory usage at the top of the panel
- Live GPU utilization, VRAM used/total, temperature, and power draw/limit
- Multiple GPUs shown simultaneously
- Pin a host or an individual GPU to the top of the panel and the status bar
- Manual refresh button and configurable polling interval
- The status bar shows an icon and the pinned item's name, defaulting to Local host. Hover for readings. Click to show all devices with full GPU names, memory usage, clock speeds and driver versions. Click again to return to compact view.
- Automatically switches between local and remote SSH hosts with the focused workspace, and shows which host is being monitored
- Monitors additional SSH servers in the same sidebar, with per-server connection status and last successful readings on connection failure
- Sends no telemetry. Network connections use the SSH destinations selected by the workspace or entered in plugin settings.

## Requirements

For the local machine, `nvidia-smi` must be available on the machine running the Orca host. Verify it with:

```bash
nvidia-smi
```

For remote workspaces, the plugin resolves the focused workspace's host through Orca:

- SSH workspace targets (`ssh:...`) are mapped to their Orca SSH target name, which must match a unique `Host` alias in your OpenSSH config (`~/.ssh/config`) with a distinct `HostName`.
- Paired Remote Orca Server workspaces are matched to their SSH-backed environment deployment and then to the same OpenSSH alias.
- Non-interactive SSH login (`BatchMode=yes`, trusted host key, working key/agent) must work for that alias, and the workspace directory must exist on the remote POSIX host.
- Remote GPU metrics require `nvidia-smi` on the host's non-login `PATH` (or set `remoteNvidiaSmiPath`). Linux CPU and memory metrics remain available when GPU metrics are unavailable.

If `nvidia-smi` is installed at a non-standard location, set the `nvidiaSmiPath` (local) or `remoteNvidiaSmiPath` (remote) plugin setting.

## Install and use

Requires Orca `1.4.259` or later. Install the release from GitHub and review the requested access in Orca.

```bash
orca plugin install ghlcode/nvidia-gpu-scope-orca@v1.0.0
```

For an offline installation, extract the [1.0.0 release ZIP](https://github.com/ghlcode/nvidia-gpu-scope-orca/releases/download/v1.0.0/nvidia-gpu-scope-orca-1.0.0.zip).

1. Open **Settings → Plugins → Add plugin → From a folder...** and select the folder containing `orca-plugin.json`.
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

## Monitor additional servers

In **Settings → Plugins → NVIDIA GPU Scope → Monitored servers**, enter one SSH destination per line. Use an OpenSSH alias or `[user@]host[:port]`. Prefix a destination with `Name =` to give it a display name. Enclose IPv6 addresses in brackets.

```text
Training = ubuntu@192.0.2.10:2222
gpu-lab
Build = ci@[2001:db8::10]:2200
```

Each host must accept non-interactive SSH login from the machine running Orca. Configure keys, an SSH agent, and any jump hosts through OpenSSH. The server host key must already be trusted. Adding a server here requires no Orca workspace on that server.

Open **GPU Scope** to see these servers alongside the focused workspace. Each server refreshes independently. Select the star beside a host or GPU to pin it. Select it again to return the status bar to Local host. The refresh button in the panel refreshes all hosts.

## Settings

| Setting | Default | Description |
| --- | ---: | --- |
| `monitoredServers` | empty | Additional SSH destinations, one per line |
| `refreshInterval` | `1000` | Polling interval in milliseconds (500-10000) |
| `nvidiaSmiPath` | `nvidia-smi` | Path to the `nvidia-smi` executable on the local Orca host |
| `remoteNvidiaSmiPath` | `nvidia-smi` | Path to `nvidia-smi` on remote SSH hosts |
| `queryTimeout` | `15000` | Local GPU query and remote sampling timeout in milliseconds (1000-60000) |

## Project layout

```text
orca-plugin.json   Plugin manifest (panel, worker, settings, capabilities)
src/panel.tsx      Components panel drawn by Orca
src/worker.ts      Worker entry: panel requests, Show Details and Refresh commands, polling
src/runtime.ts     Shared poller and status bar summary formatting
src/nvidia.ts      Local nvidia-smi invocation, CSV parsing, fallback query
src/system.ts      Local host CPU and memory sampling
src/service.ts     Snapshot assembly, settings parsing, error retention
src/targets.ts     Focused workspace -> local or SSH target resolution
src/remote.ts      Persistent SSH collector for remote GPU and host stats
src/servers.ts     Settings parsing and independent polling for configured servers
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
- Remote monitoring uses a POSIX shell. CPU and memory metrics use Linux `/proc`; they are shown as unavailable on hosts that do not provide it. For workspace-following monitoring, the remote workspace path must start with `/`.
- Remote workspaces must resolve to an Orca SSH target with a unique OpenSSH alias and working non-interactive authentication; arbitrary remote folders not listed by Orca or paired servers without an SSH deployment cannot be matched.
- On some Windows/WDDM systems, `nvidia-smi` cannot expose compute-process information. All other available metrics continue to update.
- Metric availability varies by GPU model, driver, and operating mode; unavailable values are shown as `N/A`.

## License

MIT
