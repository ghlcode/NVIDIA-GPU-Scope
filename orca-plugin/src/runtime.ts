import type { GpuInfo, GpuScopeSnapshot, ScopeSource, SystemStats } from './types'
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
  updateStatusBar: (update: StatusBarUpdate) => unknown | Promise<unknown>
  log?: (message: string) => void
  now?: () => number
}

const MAX_TEXT = 64
const MAX_TOOLTIP = 256
const MIN_INTERVAL_MS = 500
const MAX_INTERVAL_MS = 10000
const BAR_WIDTH = 5
const BAR_EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉']

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function fmtPercent(value: number): string {
  return `${Math.round(Number.isFinite(value) ? value : 0)}%`
}

function fmtGiB(mib: number): string {
  return (mib / 1024).toFixed(1)
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
}

function progressBar(percent: number): string {
  const eighths = Math.round((clampPercent(percent) / 100) * BAR_WIDTH * 8)
  const full = Math.floor(eighths / 8)
  const partial = BAR_EIGHTHS[eighths % 8]
  const empty = BAR_WIDTH - full - (partial ? 1 : 0)
  return '█'.repeat(full) + partial + '░'.repeat(empty)
}

function memoryPercent(gpu: GpuInfo): number {
  return gpu.memoryTotalMiB > 0 ? (gpu.memoryUsedMiB / gpu.memoryTotalMiB) * 100 : 0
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

function sourceAlias(source: ScopeSource | undefined): string | undefined {
  if (source?.kind === 'remote' && source.alias) {
    return source.alias
  }
  return undefined
}

function hostSummary(system: SystemStats | undefined): string | undefined {
  if (!system) return undefined
  return `CPU ${progressBar(system.cpuUsagePercent)} RAM ${progressBar(system.memoryUsagePercent)}`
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
      text: 'GPU ...',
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

  const hostPart = hostSummary(system)
  const alias = sourceAlias(source)
  const head = [alias, hostPart].filter(Boolean).join(' · ')

  if (gpus.length === 0) {
    const gpuText = errorText ? 'GPU error' : 'No GPU'
    const text = head ? `${head} · ${gpuText}` : gpuText
    const lines = [`NVIDIA GPU Scope — ${sourceLabel}`]
    const hLine = hostLine(system)
    if (hLine) lines.push(hLine)
    if (errorText) lines.push(`Error: ${errorText}`)
    else lines.push('No NVIDIA GPU detected.')
    return {
      id: STATUS_BAR_ID,
      text: cap(text, MAX_TEXT),
      icon: errorText ? 'warning' : 'gauge',
      tone: errorText ? 'danger' : 'neutral',
      tooltip: cap(lines.join('\n'), MAX_TOOLTIP)
    }
  }

  let gpuText: string
  if (gpus.length === 1) {
    const gpu = gpus[0]
    gpuText = `GPU ${progressBar(gpu.utilization)} VRAM ${progressBar(memoryPercent(gpu))}`
  } else {
    // Keep VRAM per GPU: summing different cards' capacity is misleading.
    gpuText = gpus
      .map(
        (gpu) =>
          `G${gpu.index} ${progressBar(gpu.utilization)} ${progressBar(memoryPercent(gpu))}`
      )
      .join(' ')
  }
  let text = head ? `${head} · ${gpuText}` : gpuText
  if (errorText) text = `${text} !`

  const maxUtil = gpus.reduce(
    (max, gpu) => Math.max(max, Number(gpu.utilization) || 0),
    0
  )
  let tone: StatusBarTone = maxUtil >= 95 ? 'danger' : maxUtil >= 80 ? 'warning' : 'neutral'
  let icon: StatusBarIcon = 'gauge'
  if (errorText) {
    icon = 'warning'
    if (tone === 'neutral') tone = 'warning'
  }

  const lines = [`NVIDIA GPU Scope — ${sourceLabel}`]
  const hLine = hostLine(system)
  if (hLine) lines.push(hLine)
  for (const gpu of gpus) lines.push(gpuLine(gpu))
  if (errorText) lines.push(`Error: ${errorText}`)

  return {
    id: STATUS_BAR_ID,
    text: cap(text, MAX_TEXT),
    icon,
    tone,
    tooltip: cap(lines.join('\n'), MAX_TOOLTIP)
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
    const update = buildStatusBar(snapshot)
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
