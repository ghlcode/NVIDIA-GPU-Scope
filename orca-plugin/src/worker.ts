// The plugin's own worker. Orca keeps it running while the plugin is enabled
// when a status bar item is contributed: one poller updates the top bar and
// answers panel requests. Local workspaces query nvidia-smi on this host;
// SSH and paired-server workspaces query the remote host over SSH.
import type { OrcaWorkerApi } from 'orca/worker'
import { ScopeMonitor } from './monitor'
import { NvidiaProvider } from './nvidia'
import { ScopeRuntime } from './runtime'
import { GpuService, type SnapshotSource } from './service'
import { SystemMonitor } from './system'
import { resolveWorkspaceTarget } from './targets'

export function activateWith(orca: OrcaWorkerApi, source: SnapshotSource): ScopeRuntime {
  const runtime = new ScopeRuntime({
    source,
    updateStatusBar: (update) => orca.host.call('statusBar.update', update),
    log: (message) => orca.log(message)
  })
  orca.panels.handle('gpu.snapshot', (input) => runtime.snapshot(input))
  orca.commands.register('nvidia-gpu-scope.refresh', async () => {
    await runtime.snapshot({ force: true })
  })
  activeRuntime = runtime
  return runtime
}

let activeRuntime: ScopeRuntime | undefined
let activeMonitor: ScopeMonitor | undefined

export default function activate(orca: OrcaWorkerApi): void {
  const local = new GpuService({
    provider: new NvidiaProvider(),
    system: new SystemMonitor(),
    readSettings: () => orca.settings.get()
  })
  const monitor = new ScopeMonitor({
    host: orca.host,
    readSettings: () => orca.settings.get(),
    localSnapshot: () => local.snapshot(),
    resolveTarget: resolveWorkspaceTarget
  })
  activeMonitor = monitor
  const runtime = activateWith(orca, monitor)
  runtime.start()
}

export function deactivate(): void {
  activeRuntime?.stop()
  activeRuntime = undefined
  activeMonitor?.dispose()
  activeMonitor = undefined
}
