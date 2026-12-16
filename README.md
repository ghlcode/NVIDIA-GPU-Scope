# NVIDIA GPU Scope

NVIDIA GPU Scope is a lightweight NVIDIA GPU monitor for **Visual Studio Code** and **Orca**. It displays local or remote NVIDIA GPU metrics in a compact sidebar dashboard.

> NVIDIA GPU Scope is an independent community extension and is not affiliated with or endorsed by NVIDIA Corporation.

## Features

- Host CPU and memory usage at the top of the dashboard
- Live GPU utilization
- VRAM used, total capacity, and usage percentage
- GPU temperature
- Current power draw and configured power limit, such as `10W/250W`
- Multiple GPUs displayed simultaneously
- Pin any GPU to the top of the dashboard
- Compact `GPU Scope` status-bar entry (VS Code)
- Compact status-bar hover showing only utilization and VRAM usage (VS Code)
- Works as a workspace extension in Remote SSH, WSL, and Dev Containers (VS Code)
- Works in Orca for local workspaces, SSH targets, and paired Remote Orca Server projects
- Synced GPU status in Orca's top status bar, even when the sidebar panel is closed
- No telemetry or external network requests

## Requirements

The plugin reads metrics through NVIDIA's `nvidia-smi` command. Verify the command before installation:

```bash
nvidia-smi
```

- **VS Code:** `nvidia-smi` must be available in the environment where the extension host runs. For a remote VS Code window, run the command in that remote environment.
- **Orca (local workspace):** `nvidia-smi` must be available on the machine running the Orca host.
- **Orca (remote workspace):**
  - The focused workspace must be an Orca SSH target or a paired Remote Orca Server workspace with an SSH deployment.
  - The Orca SSH target name must match a unique OpenSSH `Host` alias in `~/.ssh/config` (or `%USERPROFILE%\.ssh\config`) with a distinct `HostName`.
  - Non-interactive SSH login must work for that alias, for example `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes <alias> echo ok`.
  - The workspace directory must exist on the remote POSIX host, and `nvidia-smi` must be on the non-login `PATH` (or set `remoteNvidiaSmiPath`).
  - Remote monitoring supports POSIX SSH hosts (Linux/macOS) with `/proc` for CPU and memory stats. Remote Windows SSH targets are not covered.

## VS Code extension

### Installation from the Marketplace

1. Open the Extensions view in VS Code (`Ctrl+Shift+X`).
2. Search for `NVIDIA GPU Scope`.
3. Select the extension published by `ghlcode` and click **Install**.

### Installation from a VSIX file

1. Download the latest `.vsix` package from the repository's Releases page.
2. In VS Code, open the Extensions view.
3. Select **Views and More Actions (...)** and choose **Install from VSIX...**.
4. Reload VS Code if prompted.

### Development build (VS Code)

```bash
npm ci
npm run check
npm run vsix
```

The generated package is written to the repository root.

## Orca plugin

NVIDIA GPU Scope is also available as a native **Orca plugin** in the [`orca-plugin/`](orca-plugin/) folder. It provides the same sidebar dashboard and follows the focused Orca workspace: local projects read the local machine, while SSH targets and paired Remote Orca Server projects read the remote host over SSH. The panel subtitle shows the active source, such as `Local host` or `Remote 26700 · impro`.

### Install in Orca

Requires Orca `1.4.259` or later.

#### Option A: Install from the Orca UI

1. Open **Settings → Plugins**.
2. Open the add-plugin menu (**Add plugin** / **⋯**) and choose **From a folder...**.
3. Enter the full path to the `orca-plugin` folder in your repository checkout:
   - Windows: `<path-to-repo>\orca-plugin`
   - macOS/Linux: `<path-to-repo>/orca-plugin`
4. Review the plugin and click **Install**.
5. Approve the requested access:
   - `trusted-worker`: runs the plugin's own Node.js worker on the Orca host (to run `nvidia-smi`, OpenSSH, and the Orca CLI for host discovery).
   - `settings:own`: reads and changes the plugin's own settings.
   - `workspace:read`: reads the focused workspace and its host so the panel can follow local/remote workspace switches.
6. If Orca shows an approval prompt, confirm it; otherwise open the plugin card and enable it.

#### Option B: Install with the Orca CLI

The Orca CLI ships with the Orca desktop app. Register it under **Settings → General → Orca CLI** so it is on `PATH`, or use the OS-specific command below. On Windows PowerShell, `orca` may not be on `PATH` even when the CLI is registered, so the full path form is the most reliable.

| OS | CLI command |
| --- | --- |
| Windows PowerShell | `& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe"` |
| Windows (cmd or `orca` on `PATH`) | `orca` |
| macOS | `orca` |
| Linux | `orca-ide` (GNOME Orca's screen reader owns `/usr/bin/orca`) |
| Any OS override | Set `ORCA_CLI_COMMAND` to the full CLI path |

Install from the repository root. The first run prints an approval requirement with a fingerprint; then re-run the same command with `--approve <fingerprint>`.

Windows PowerShell:

```powershell
& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe" plugin install ".\orca-plugin"
# Then approve the fingerprint printed above:
& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe" plugin install ".\orca-plugin" --approve <fingerprint>
```

macOS:

```bash
orca plugin install ./orca-plugin
orca plugin install ./orca-plugin --approve <fingerprint>
```

Linux:

```bash
orca-ide plugin install ./orca-plugin
orca-ide plugin install ./orca-plugin --approve <fingerprint>
```

The plugin installs as `local.nvidia-gpu-scope` with version `0.3.2`.

Useful CLI commands (examples use `orca`; replace with `orca-ide` on Linux, or with `& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe"` in Windows PowerShell if `orca` is not on `PATH`):

```bash
# Install into Orca from a folder checkout
orca plugin install ./orca-plugin

# Load the working folder for development (auto-reloads on save)
orca plugin dev load ./orca-plugin
orca plugin dev watch ./orca-plugin

# Refresh an installed from-folder copy after code changes
orca plugin update local.nvidia-gpu-scope

# Check status / logs / open panel
orca plugin list --json
orca plugin logs local.nvidia-gpu-scope
orca plugin open local.nvidia-gpu-scope

# Uninstall
orca plugin uninstall local.nvidia-gpu-scope
```

### Build a distributable Orca plugin package yourself

Orca plugins are folder-based, not single-file installers: there is no `.vsix`, `.exe`, or `.msi` for the Orca plugin. Orca reads `orca-plugin.json` from the folder and transpiles the `.ts`/`.tsx` files itself, so **no compilation step is required**. You can verify the folder and optionally archive it as a zip for offline transfer.

#### 1. Verify the plugin folder

Run from anywhere with the Orca CLI available (use the OS-specific command from the table above; in the examples below, replace `orca` with `orca-ide` on Linux or the full Windows path in PowerShell):

```bash
cd orca-plugin
orca plugin validate .
orca plugin test .
orca plugin check .
```

Optional type check (writes generated typings to `.orca/`, which is not part of the package; TypeScript via `npx` works on Windows, macOS, and Linux):

```bash
orca plugin types .
npx tsc -p .
```

#### 2. Create a zip archive (optional, for copying to another machine)

The zip must contain `orca-plugin.json` at the root of the extracted folder. Do not include the generated `.orca/` folder or `node_modules/`.

PowerShell (from the repository root):

```powershell
Remove-Item -Recurse -Force .\orca-plugin\.orca -ErrorAction SilentlyContinue
Compress-Archive -Path .\orca-plugin\* -DestinationPath .\nvidia-gpu-scope-orca-plugin-0.3.2.zip -Force
```

Git Bash / macOS / Linux (from the repository root):

```bash
rm -rf orca-plugin/.orca
zip -r nvidia-gpu-scope-orca-plugin-0.3.2.zip orca-plugin -x 'orca-plugin/.orca/*' 'orca-plugin/node_modules/*'
```

Install the result:

1. Unzip the archive somewhere on the Orca host.
2. Open **Settings → Plugins → Add plugin → From a folder...** and pick the extracted folder that directly contains `orca-plugin.json`.
3. Approve the requested access (or run the OS-specific install command on the extracted folder, for example `orca plugin install "<path-to-extracted-folder>"` on macOS, `orca-ide plugin install "<path-to-extracted-folder>"` on Linux, or `& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe" plugin install "<path-to-extracted-folder>"` in Windows PowerShell, then approve with the printed fingerprint).

For Git/catalog distribution, commit `orca-plugin/` (or host it as its own repository), tag a version such as `v0.3.2`, and run `orca plugin release-entry ./orca-plugin` to generate the catalog release entry. Orca can install directly from a Git URL/tag or from a custom catalog.

If you meant the **VS Code** installation package, build the `.vsix` with `npm ci && npm run check && npm run vsix` (works in Windows PowerShell, macOS, and Linux shells); the file is written to the repository root and can be installed via **Install from VSIX...**.

### Use the plugin in Orca

1. Open the **GPU Scope** panel in Orca's right sidebar (or run the OS-specific CLI command, for example `orca plugin open local.nvidia-gpu-scope`, `orca-ide plugin open local.nvidia-gpu-scope` on Linux, or the full `orca.exe` path in Windows PowerShell).
2. Orca's top status bar also shows a live synced summary including CPU, RAM, and GPU (for example `CPU 25% RAM 8/16G · GPU 24% 3.2/12G`). For a remote host the alias is prefixed (`26700 · ...`), and for multiple GPUs each card is listed separately with its own VRAM (`G0 10% 1/12G G1 85% 2/24G`) rather than summing capacities. Hover it for per-GPU utilization, VRAM, temperature, and power details plus host CPU/RAM; click it to refresh immediately. The status bar item keeps updating while the plugin is enabled, even if the panel is closed.
3. The panel starts polling automatically while visible:
   - **Local project:** shows the local host's CPU/memory and NVIDIA GPU metrics; subtitle reads `Local host`.
   - **SSH target project or paired Remote Orca Server project:** automatically opens a persistent SSH session to that workspace's host and shows the remote host's GPU and CPU/memory metrics; subtitle reads `Remote <alias> · <workspace>`.
4. Switch projects/workspaces in Orca: the panel and status bar follow the focused workspace and switch between local and remote sources automatically. The first sample after a switch may take a moment while SSH connects; the remote CPU reading updates from the second sample onward.
5. Use the **star** button on a GPU card to pin/unpin that GPU to the top; the pin is remembered across panel runs. The status bar and panel share one poller, so they always show the same reading.
6. Use the **refresh** button (or click the status bar item) to query immediately (it bypasses any remote retry backoff).
7. If a remote query fails, the panel and status bar show the error and keep the last successful readings when available.
8. To change polling or paths, open **Settings → Plugins → NVIDIA GPU Scope**:

| Setting | Default | Description |
| --- | ---: | --- |
| `refreshInterval` | `1000` | Polling interval in milliseconds (500-10000) |
| `nvidiaSmiPath` | `nvidia-smi` | Path to `nvidia-smi` on the local Orca host |
| `remoteNvidiaSmiPath` | `nvidia-smi` | Path to `nvidia-smi` on remote SSH hosts |
| `queryTimeout` | `15000` | Maximum time in milliseconds for a single query (1000-60000) |

To stop or remove the plugin, use **Settings → Plugins → Installed** (disable, remove, roll back) or run `orca plugin disable local.nvidia-gpu-scope` / `orca plugin uninstall local.nvidia-gpu-scope`.

### Develop and verify the Orca plugin

```bash
cd orca-plugin
orca plugin validate .
orca plugin test .
orca plugin check .
npx tsc -p .
```

Use `orca-ide` instead of `orca` on Linux, or `& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe"` in Windows PowerShell if `orca` is not on `PATH`. Orca transpiles the TypeScript/TSX files directly, so there is no build step. See [`orca-plugin/README.md`](orca-plugin/README.md) for the plugin layout and troubleshooting.

## VS Code settings

| Setting | Default | Description |
| --- | ---: | --- |
| `gpuScope.refreshInterval` | `1000` | Polling interval in milliseconds |
| `gpuScope.nvidiaSmiPath` | `nvidia-smi` | Path to the `nvidia-smi` executable |
| `gpuScope.queryTimeout` | `15000` | Maximum time in milliseconds to wait for a single `nvidia-smi` query |
| `gpuScope.historyLength` | `60` | Maximum number of utilization samples retained in memory |

## VS Code commands

- `NVIDIA GPU Scope: Open Dashboard`
- `NVIDIA GPU Scope: Refresh`
- `NVIDIA GPU Scope: Start Monitoring`
- `NVIDIA GPU Scope: Stop Monitoring`

## VS Code development

```bash
npm ci
npm run check
npm run compile
```

Open the project in VS Code and press `F5` to launch an Extension Development Host.

Project layout:

```text
src/           VS Code extension host and GPU provider code
media/         VS Code sidebar JavaScript, CSS, and activity-bar icon
images/        Marketplace extension icon
out/           Generated VS Code extension JavaScript (not committed)
orca-plugin/   Orca plugin (manifest, components panel, worker, tests)
```

Repository maintainers can follow `PUBLISHING.md` for the GitHub and Marketplace release checklist.

## Limitations

- Only NVIDIA GPUs supported by `nvidia-smi` are detected.
- Remote Orca monitoring requires an Orca SSH target with a unique OpenSSH alias and working non-interactive authentication; arbitrary folders not listed by Orca or paired servers without an SSH deployment cannot be matched.
- On some Windows/WDDM systems, `nvidia-smi` cannot expose compute-process information. All other available metrics continue to update.
- Metric availability varies by GPU model, driver, and operating mode; unavailable values are shown as `N/A`.

## License

MIT — see `LICENSE`.
