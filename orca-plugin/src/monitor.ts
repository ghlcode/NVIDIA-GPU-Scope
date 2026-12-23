import type { OrcaWorkerApi } from 'orca/worker'
import { RemoteSampler, type RemoteSamplerLike } from './remote'
import { parseSettings } from './service'
import type { ResolvedTarget } from './targets'
import type { GpuInfo, GpuScopeSnapshot, ScopeSource, SystemStats } from './types'

export interface ScopeMonitorDeps {
  host: OrcaWorkerApi['host']
  readSettings: () => Promise<Record<string, unknown>>
  localSnapshot: () => Promise<GpuScopeSnapshot>
  resolveTarget: (
    host: OrcaWorkerApi['host'],
    workspaceId: string,
    signal?: AbortSignal
  ) => Promise<ResolvedTarget>
  createSampler?: (
    target: { alias: string; path: string },
    smiCommand: string,
    timeoutMs: number
  ) => RemoteSamplerLike
  now?: () => number
}

interface FocusContext {
  workspaceId?: string
  displayName?: string
}

/**
 * Follows the focused Orca workspace. Local workspaces query the local host;
 * SSH and paired-server workspaces query the remote host over a persistent
 * SSH session. Switching workspaces resets the session and cached readings.
 */
export class ScopeMonitor {
  private workspaceId?: string
  private workspaceName = ''
  private target?: ResolvedTarget
  private resolveError?: string
  private resolveRetryAt = 0
  private sampler?: RemoteSamplerLike
  private samplerKey?: string
  private lastRemote?: { gpus: GpuInfo[]; system?: SystemStats }
  private lastRemoteError?: string
  private failures = 0
  private retryAt = 0
  private readonly now: () => number

  constructor(private readonly deps: ScopeMonitorDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  async snapshot(
    options: { force?: boolean } = {},
    signal?: AbortSignal
  ): Promise<GpuScopeSnapshot> {
    const context = (await this.deps.host.call(
      'workspace.readContext',
      {},
      { signal }
    )) as FocusContext | null
    const workspaceId = context?.workspaceId

    if (workspaceId !== this.workspaceId) {
      this.workspaceId = workspaceId
      this.workspaceName = context?.displayName ?? ''
      this.resetTarget()
    }

    if (!this.target) {
      if (!options.force && this.resolveRetryAt > this.now()) {
        return this.failureSnapshot(
          this.resolveError ?? 'Could not resolve the focused workspace host.',
          undefined,
          parseSettings({}).refreshIntervalMs
        )
      }
      try {
        this.resolveError = undefined
        this.resolveRetryAt = 0
        this.target = await this.deps.resolveTarget(
          this.deps.host,
          workspaceId ?? '',
          signal
        )
      } catch (error) {
        if (signal?.aborted) throw error
        const message = error instanceof Error ? error.message : String(error)
        this.failures += 1
        this.resolveError = message
        this.resolveRetryAt = this.now() + this.retryDelay()
        return this.failureSnapshot(message, undefined, parseSettings({}).refreshIntervalMs)
      }
    }

    if (this.target.kind === 'local') {
      const snapshot = await this.deps.localSnapshot()
      return {
        ...snapshot,
        source: { kind: 'local', label: 'Local host' }
      }
    }

    const settings = parseSettings(await this.readSettingsSafely())
    const target = this.target
    const source = this.makeRemoteSource(target)
    const interval = settings.refreshIntervalMs

    if (!options.force && this.retryAt > this.now()) {
      return this.failureSnapshot(
        this.lastRemoteError ?? 'Remote GPU query failed.',
        source,
        interval
      )
    }

    try {
      const key = [
        target.alias,
        target.path,
        settings.remoteExecutable,
        String(settings.timeoutMs)
      ].join('\u0000')
      if (this.sampler && this.samplerKey !== key) {
        this.sampler.stop()
        this.sampler = undefined
        this.samplerKey = undefined
      }
      if (!this.sampler) {
        const createSampler =
          this.deps.createSampler ??
          ((t, smi, timeoutMs) => new RemoteSampler(t, smi, timeoutMs))
        this.sampler = createSampler(
          { alias: target.alias, path: target.path },
          settings.remoteExecutable,
          settings.timeoutMs
        )
        this.samplerKey = key
      }

      const sample = await this.sampler.sample()
      this.failures = 0
      this.retryAt = 0
      this.lastRemoteError = undefined
      const gpus = sample.gpuError ? this.lastRemote?.gpus ?? [] : sample.gpus
      this.lastRemote = { gpus, system: sample.system }
      return {
        gpus,
        system: sample.system,
        error: sample.gpuError,
        source,
        refreshIntervalMs: interval,
        timestamp: this.now()
      }
    } catch (error) {
      this.sampler?.stop()
      this.sampler = undefined
      this.samplerKey = undefined
      this.failures += 1
      this.retryAt = this.now() + this.retryDelay()
      const message = error instanceof Error ? error.message : String(error)
      this.lastRemoteError = message
      return this.failureSnapshot(message, source, interval)
    }
  }

  dispose(): void {
    this.stopSampler()
  }

  private resetTarget(): void {
    this.stopSampler()
    this.target = undefined
    this.resolveError = undefined
    this.resolveRetryAt = 0
    this.lastRemote = undefined
    this.lastRemoteError = undefined
    this.failures = 0
    this.retryAt = 0
  }

  private stopSampler(): void {
    this.sampler?.stop()
    this.sampler = undefined
    this.samplerKey = undefined
  }

  private retryDelay(): number {
    return Math.min(15000, 2000 * 2 ** Math.max(0, this.failures - 1))
  }

  private async readSettingsSafely(): Promise<Record<string, unknown>> {
    try {
      return await this.deps.readSettings()
    } catch {
      return {}
    }
  }

  private makeRemoteSource(target: Extract<ResolvedTarget, { kind: 'remote' }>): ScopeSource {
    const label = this.workspaceName
      ? `Remote ${target.alias} · ${this.workspaceName}`
      : `Remote ${target.alias}`
    return {
      kind: 'remote',
      label,
      alias: target.alias,
      path: target.path,
      hostId: target.hostId,
      workspaceId: this.workspaceId,
      workspaceName: this.workspaceName
    }
  }

  private failureSnapshot(
    message: string,
    source: ScopeSource | undefined,
    refreshIntervalMs: number
  ): GpuScopeSnapshot {
    const snapshot: GpuScopeSnapshot = {
      gpus: this.lastRemote?.gpus ?? [],
      error: message,
      refreshIntervalMs,
      timestamp: this.now()
    }
    if (this.lastRemote?.system) snapshot.system = this.lastRemote.system
    if (source) snapshot.source = source
    return snapshot
  }
}
