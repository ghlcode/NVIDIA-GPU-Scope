// The plugin's own worker. Orca keeps it running while the plugin is enabled
// when a status bar item is contributed: one poller updates the top bar and
// answers panel requests. Local workspaces query nvidia-smi on this host;
// SSH and paired-server workspaces query the remote host over SSH.
import type { OrcaWorkerApi } from 'orca/worker'
import { ScopeMonitor } from './monitor'
import { NvidiaProvider } from './nvidia'
import { ScopeRuntime, statusSnapshot } from './runtime'
import { ServerMonitor } from './servers'
import { GpuService, type SnapshotSource } from './service'
import { SystemMonitor } from './system'
import { resolveWorkspaceTarget, runOrcaCli, type CliRunner } from './targets'
import { workspaceHostId, type GpuScopeSnapshot } from './types'

const PANEL_ID = 'nvidia-gpu-scope'

interface InstalledPlugin {
  pluginKey: string
  status: string
  panels?: { id: string }[]
}

async function openDetails(runCli: CliRunner, signal: AbortSignal): Promise<void> {
  // The plugin key depends on the install source. The panel ID is stable.
  const { plugins }: { plugins: InstalledPlugin[] } = await runCli(['plugin', 'list'], signal)
  const matches = plugins.filter(
    (plugin) => plugin.status === 'running' && plugin.panels?.some((panel) => panel.id === PANEL_ID)
  )
  if (matches.length !== 1) {
    throw new Error('Could not identify the running GPU Scope plugin. Open GPU Scope from the sidebar.')
  }
  await runCli(['plugin', 'open', matches[0].pluginKey, '--panel', PANEL_ID], signal)
}

export function activateWith(
  orca: OrcaWorkerApi,
  source: SnapshotSource,
  servers?: ServerMonitor,
  runCli: CliRunner = runOrcaCli,
  local?: SnapshotSource
): ScopeRuntime {
  function withServers(current: GpuScopeSnapshot): GpuScopeSnapshot {
    if (!servers) return current
    const overview = servers.snapshot()
    const activeHostId = workspaceHostId(current.source)
    overview.hosts = overview.hosts.filter((host) => host.id !== activeHostId)
    const snapshot = { ...current, servers: overview }
    if (servers.pin !== undefined) snapshot.pin = servers.pin
    return snapshot
  }
  // Reuse the status bar's local sample when the workspace is remote. Opening
  // details should include the selected device without another nvidia-smi call.
  let localSample: GpuScopeSnapshot | undefined
  const localForStatus = local && {
    async snapshot() {
      localSample = await local.snapshot()
      return localSample
    }
  }
  const runtime = new ScopeRuntime({
    source,
    statusSnapshot: localForStatus ? (current) => statusSnapshot(withServers(current), localForStatus) : undefined,
    updateStatusBar: (update) => orca.host.call('statusBar.update', update),
    log: (message) => orca.log(message)
  })
  let pendingDetails: number | undefined
  orca.panels.handle('gpu.snapshot', async (input) => {
    if (input.force) servers?.refresh(true)
    const current = await runtime.snapshot(input)
    const snapshot = withServers(current)
    if (localSample && current.source?.kind === 'remote' &&
        (snapshot.pin?.hostId ?? 'local') === 'local') {
      snapshot.servers?.hosts.unshift({
        id: 'local', name: 'Local host', address: 'Local host', status: 'online',
        gpus: localSample.gpus, system: localSample.system, gpuError: localSample.error
      })
    }
    // Orca rejects explicit undefined fields, including missing optional GPU metrics.
    const response: GpuScopeSnapshot & { detailsRequest?: number } = JSON.parse(JSON.stringify(snapshot))
    if (pendingDetails !== undefined) response.detailsRequest = pendingDetails
    pendingDetails = undefined
    return response
  })
  orca.commands.register('nvidia-gpu-scope.open', async (_args, context) => {
    // A mounted panel can react immediately. A newly opened panel receives the
    // same request in its first snapshot, even if it missed the post.
    const request = Date.now()
    pendingDetails = request
    orca.panels.post('gpu.details', request)
    try {
      await openDetails(runCli, context.signal)
    } catch (error) {
      if (pendingDetails === request) pendingDetails = undefined
      orca.log(`Could not open GPU Scope: ${String(error)}`)
      throw error
    }
  })
  orca.commands.register('nvidia-gpu-scope.refresh', async () => {
    servers?.refresh(true)
    await runtime.snapshot({ force: true })
  })
  activeRuntime = runtime
  return runtime
}

let activeRuntime: ScopeRuntime | undefined
let activeMonitor: ScopeMonitor | undefined
let activeServers: ServerMonitor | undefined
let settingsSubscription: { dispose(): void } | undefined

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
  const servers = new ServerMonitor()
  activeServers = servers

  let settingsRevision = 0
  async function loadServerSettings(): Promise<void> {
    const revision = ++settingsRevision
    try {
      const settings = await orca.settings.get()
      if (revision === settingsRevision) servers.configure(settings)
    } catch (error) {
      orca.log(`Could not read server monitoring settings: ${String(error)}`)
    }
  }

  settingsSubscription = orca.settings.onDidChange(() => { void loadServerSettings() })
  void loadServerSettings()
  const runtime = activateWith(orca, monitor, servers, runOrcaCli, local)
  runtime.start()
}

export function deactivate(): void {
  settingsSubscription?.dispose()
  settingsSubscription = undefined
  activeServers?.dispose()
  activeServers = undefined
  activeRuntime?.stop()
  activeRuntime = undefined
  activeMonitor?.dispose()
  activeMonitor = undefined
}
