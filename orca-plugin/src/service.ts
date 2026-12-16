import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'

export interface GpuSettings {
  executable: string
  remoteExecutable: string
  timeoutMs: number
  refreshIntervalMs: number
}

export interface GpuProvider {
  getGpus(config: { executable: string; timeoutMs: number }): Promise<GpuInfo[]>
}

export interface SnapshotSource {
  snapshot(options?: { force?: boolean }): Promise<GpuScopeSnapshot>
}

export interface GpuServiceDeps {
  provider: GpuProvider
  system: { sample(): SystemStats }
  readSettings: () => Promise<Record<string, unknown>>
  now?: () => number
}

const DEFAULTS: GpuSettings = {
  executable: 'nvidia-smi',
  remoteExecutable: 'nvidia-smi',
  timeoutMs: 15000,
  refreshIntervalMs: 1000
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function finiteNumber(value: unknown, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function parseSettings(raw: Record<string, unknown>): GpuSettings {
  const executableRaw = raw.nvidiaSmiPath
  const executable =
    typeof executableRaw === 'string' && executableRaw.trim()
      ? executableRaw.trim()
      : DEFAULTS.executable
  const remoteRaw = raw.remoteNvidiaSmiPath
  const remoteExecutable =
    typeof remoteRaw === 'string' && remoteRaw.trim()
      ? remoteRaw.trim()
      : DEFAULTS.remoteExecutable

  return {
    executable,
    remoteExecutable,
    timeoutMs: clamp(
      finiteNumber(raw.queryTimeout, DEFAULTS.timeoutMs),
      1000,
      60000
    ),
    refreshIntervalMs: clamp(
      finiteNumber(raw.refreshInterval, DEFAULTS.refreshIntervalMs),
      500,
      10000
    )
  }
}

/**
 * Turns provider queries and host samples into a snapshot for the panel.
 * A failing nvidia-smi query keeps the last successful GPU list and reports
 * the error alongside it, so the panel can keep showing the last readings.
 */
export class GpuService implements SnapshotSource {
  private gpus: GpuInfo[] = []
  private lastError?: string
  private pending?: Promise<GpuScopeSnapshot>
  private readonly now: () => number

  constructor(private readonly deps: GpuServiceDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  snapshot(): Promise<GpuScopeSnapshot> {
    if (!this.pending) {
      this.pending = this.collect().finally(() => {
        this.pending = undefined
      })
    }
    return this.pending
  }

  private async collect(): Promise<GpuScopeSnapshot> {
    let config = DEFAULTS
    try {
      config = parseSettings(await this.deps.readSettings())
    } catch {
      config = DEFAULTS
    }

    try {
      this.gpus = await this.deps.provider.getGpus({
        executable: config.executable,
        timeoutMs: config.timeoutMs
      })
      this.lastError = undefined
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
    }

    const system = this.deps.system.sample()
    const snapshot: GpuScopeSnapshot = {
      gpus: this.gpus,
      system,
      refreshIntervalMs: config.refreshIntervalMs,
      timestamp: this.now()
    }
    if (this.lastError) {
      snapshot.error = this.lastError
    }
    return snapshot
  }
}
