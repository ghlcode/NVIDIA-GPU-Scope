import { shortGpuName, workspaceHostId, type GpuInfo, type GpuScopeSnapshot, type SystemStats } from './types'
import type { SnapshotSource } from './service'

export const STATUS_BAR_ID = 'gpu-scope-status'

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type StatusBarIcon = 'gauge' | 'warning' | 'error'

export interface StatusBarUpdate {
  id: string
  text: string
  icon: StatusBarIcon
  tone: StatusBarTone
  tooltip: string
  visible?: boolean
}

export interface ScopeRuntimeDeps {
  source: SnapshotSource
  statusSnapshot?: (current: GpuScopeSnapshot) => Promise<GpuScopeSnapshot>
  updateStatusBar: (update: StatusBarUpdate) => unknown | Promise<unknown>
  log?: (message: string) => void
  now?: () => number
}

const MAX_TEXT = 64
const MAX_TOOLTIP = 256
const DETAILS_HINT = '\nClick to toggle device details'
const MIN_INTERVAL_MS = 500
const MAX_INTERVAL_MS = 10000

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function fmtPercent(value: number): string {
  return `${Math.round(Number.isFinite(value) ? value : 0)}%`
}

function fmtGiB(mib: number): string {
  return (mib / 1024).toFixed(1)
}

function gpuLine(gpu: GpuInfo): string {
  const parts = [
    `GPU ${gpu.index} ${gpu.name}: ${fmtPercent(gpu.utilization)} · ${fmtGiB(gpu.memoryUsedMiB)}/${fmtGiB(gpu.memoryTotalMiB)} GiB`
  ]
  if (Number.isFinite(gpu.temperature)) parts.push(`${Math.round(gpu.temperature as number)}°C`)
  if (Number.isFinite(gpu.powerDraw)) {
    parts.push(
      Number.isFinite(gpu.powerLimit)
        ? `${Math.round(gpu.powerDraw as number)}/${Math.round(gpu.powerLimit as number)}W`
        : `${Math.round(gpu.powerDraw as number)}W`
    )
  }
  return parts.join(' · ')
}

export async function statusSnapshot(
  current: GpuScopeSnapshot,
  local: SnapshotSource
): Promise<GpuScopeSnapshot> {
  const pin = current.pin
  const hostId = pin?.hostId ?? 'local'
  let selected = current
  if (hostId !== workspaceHostId(current.source) || !current.source) {
    const server = current.servers?.hosts.find((host) => host.id === hostId)
    if (!server) {
      selected = await local.snapshot()
    } else {
      selected = {
        source: { kind: 'remote', alias: server.name, label: server.name },
        gpus: server.status === 'online' ? server.gpus : [],
        system: server.status === 'online' ? server.system : undefined,
        error: server.connectionError ?? server.gpuError,
        refreshIntervalMs: current.refreshIntervalMs,
        timestamp: server.lastSampleAt ?? current.timestamp
      }
      if (server.status !== 'online') {
        selected.error = server.connectionError ?? 'Connecting'
        return selected
      }
    }
  }
  if (!pin?.gpuUuid) return selected
  const gpu = selected.gpus.find((candidate) => candidate.uuid === pin.gpuUuid)
  return gpu
    ? { ...selected, gpus: [gpu], pin }
    : { ...selected, gpus: [], error: selected.error ?? 'Pinned GPU unavailable' }
}

function hostLine(system: SystemStats | undefined): string | undefined {
  if (!system) return undefined
  const cores = Math.round(Number(system.cpuCoreCount) || 0)
  const coresLabel = cores > 0 ? ` (${cores} ${cores === 1 ? 'core' : 'cores'})` : ''
  return `CPU ${fmtPercent(system.cpuUsagePercent)}${coresLabel} · RAM ${(system.memoryUsedBytes / 1073741824).toFixed(1)}/${(system.memoryTotalBytes / 1073741824).toFixed(1)} GB`
}

export function buildStatusBar(snapshot: GpuScopeSnapshot | undefined): StatusBarUpdate {
  if (!snapshot) {
    return {
      id: STATUS_BAR_ID,
      text: 'Local host',
      icon: 'gauge',
      tone: 'neutral',
      tooltip: 'NVIDIA GPU Scope: starting...'
    }
  }

  const gpus = snapshot.gpus ?? []
  const system = snapshot.system
  const source = snapshot.source
  const sourceLabel = source?.label ?? 'Local host'
  const errorText = snapshot.error
    ? snapshot.error.replace(/\s*\n\s*/g, ' | ').trim()
    : undefined

  const hostName = source?.alias || sourceLabel
  const pinned = snapshot.pin?.gpuUuid ? gpus[0] : undefined
  const text = pinned
    ? `${cap(hostName, 30)} · GPU ${pinned.index} · ${shortGpuName(pinned.name)}`
    : hostName

  const maxUtil = gpus.reduce(
    (max, gpu) => Math.max(max, Number(gpu.utilization) || 0),
    0
  )
  let tone: StatusBarTone = maxUtil >= 95 ? 'danger' : maxUtil >= 80 ? 'warning' : 'neutral'
  let icon: StatusBarIcon = 'gauge'
  if (errorText) {
    icon = 'warning'
    if (gpus.length === 0) tone = 'danger'
    else if (tone === 'neutral') tone = 'warning'
  }

  const lines = [`NVIDIA GPU Scope — ${sourceLabel}`]
  const hLine = hostLine(system)
  if (hLine) lines.push(hLine)
  for (const gpu of gpus) lines.push(gpuLine(gpu))
  if (errorText) lines.push(`Error: ${errorText}`)
  else if (gpus.length === 0) lines.push('No NVIDIA GPU detected.')

  return {
    id: STATUS_BAR_ID,
    text: cap(text, MAX_TEXT),
    icon,
    tone,
    tooltip: cap(lines.join('\n'), MAX_TOOLTIP - DETAILS_HINT.length) + DETAILS_HINT
  }
}

function clampIntervalMs(value: number): number {
  return Math.min(
    MAX_INTERVAL_MS,
    Math.max(MIN_INTERVAL_MS, Number.isFinite(value) ? value : 1000)
  )
}

/**
 * Single poller behind both the panel requests and the status bar item.
 * Keeping it in one place means the top bar and the panel show the same
 * snapshot, and the worker samples once per interval even with both active.
 */
export class ScopeRuntime {
  private readonly now: () => number
  private latest?: GpuScopeSnapshot
  private inFlight?: Promise<GpuScopeSnapshot>
  private timer?: ReturnType<typeof setTimeout>
  private started = false
  private stopped = false
  private lastStatusSignature = ''

  constructor(private readonly deps: ScopeRuntimeDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  start(): void {
    if (this.started || this.stopped) return
    this.started = true
    void this.pushStatus(undefined)
    this.scheduleNext(0)
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  snapshot(options: { force?: boolean } = {}): Promise<GpuScopeSnapshot> {
    if (options.force) return this.refresh(true)
    if (this.latest) return Promise.resolve(this.latest)
    return this.refresh(false)
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.tick()
    }, delayMs)
  }

  private async tick(): Promise<void> {
    if (this.stopped) return
    try {
      const snapshot = await this.refresh(false)
      this.scheduleNext(clampIntervalMs(snapshot.refreshIntervalMs))
    } catch {
      this.scheduleNext(2000)
    }
  }

  private refresh(force: boolean): Promise<GpuScopeSnapshot> {
    if (this.inFlight) return this.inFlight
    const pending = (async () => {
      try {
        const snapshot = await this.deps.source.snapshot({ force })
        this.latest = snapshot
        await this.pushStatus(snapshot)
        return snapshot
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const failed: GpuScopeSnapshot = {
          gpus: this.latest?.gpus ?? [],
          error: message,
          refreshIntervalMs: 1000,
          timestamp: this.now()
        }
        if (this.latest?.system) failed.system = this.latest.system
        if (this.latest?.source) failed.source = this.latest.source
        this.latest = failed
        await this.pushStatus(failed)
        return failed
      } finally {
        this.inFlight = undefined
      }
    })()
    this.inFlight = pending
    return pending
  }

  private async pushStatus(snapshot: GpuScopeSnapshot | undefined): Promise<void> {
    const selected = snapshot && this.deps.statusSnapshot
      ? await this.deps.statusSnapshot(snapshot)
      : snapshot
    const update = buildStatusBar(selected)
    const signature = [
      update.text,
      update.icon,
      update.tone,
      update.tooltip,
      String(update.visible ?? true)
    ].join('\u0000')
    if (signature === this.lastStatusSignature) return
    this.lastStatusSignature = signature
    try {
      await this.deps.updateStatusBar(update)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.log?.(`statusBar.update failed: ${message}`)
    }
  }
}
