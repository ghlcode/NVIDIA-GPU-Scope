import { isIP } from 'node:net'
import { RemoteSampler, type RemoteSamplerLike, type SshConnection } from './remote'
import { parseSettings } from './service'
import type { ServerOverview, ServerSnapshot, StatusPin } from './types'

interface ConfiguredServer {
  id: string
  name: string
  address: string
  connection: SshConnection
}

const DESTINATION = /^(?:(?<user>[a-z0-9_][a-z0-9_.-]*)@)?(?<host>[a-z0-9_][a-z0-9_.-]*|\[[0-9a-f:.]+\])(?::(?<port>[0-9]+))?$/i

export function parseServers(raw: unknown) {
  const hosts = new Map<string, ConfiguredServer>()
  const errors: string[] = []
  const lines = typeof raw === 'string' ? raw.split(/\r?\n/) : []

  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    const delimiter = line.indexOf('=')
    const address = line.slice(delimiter + 1).trim()
    const name = delimiter === -1 ? address : line.slice(0, delimiter).trim()
    const parts = DESTINATION.exec(address)?.groups
    const host = parts?.host ?? ''
    const ipv6 = host.startsWith('[')
    const alias = ipv6 ? host.slice(1, -1) : host
    const port = parts?.port ? Number(parts.port) : undefined
    if (!name || !parts || (ipv6 && isIP(alias) !== 6) ||
        (port !== undefined && (port < 1 || port > 65535))) {
      errors.push(`Line ${index + 1}: use an SSH alias or [user@]host[:port], optionally preceded by a name and =.`)
      continue
    }
    const id = JSON.stringify([alias, parts.user, port])
    if (hosts.has(id)) {
      errors.push(`Line ${index + 1}: this SSH destination is already listed.`)
      continue
    }
    hosts.set(id, { id, name, address, connection: { alias, user: parts.user, port } })
  }

  return { hosts, errors }
}

interface ServerEntry {
  config: ConfiguredServer
  snapshot: ServerSnapshot
  sampler?: RemoteSamplerLike
  sampling: boolean
  failures: number
  retryAt: number
}

type SamplerFactory = (connection: SshConnection, command: string, timeout: number) => RemoteSamplerLike

// Each host samples independently so a slow SSH handshake cannot delay healthy hosts.
export class ServerMonitor {
  pin?: StatusPin | null
  private entries = new Map<string, ServerEntry>()
  private configErrors: string[] = []
  private settings = parseSettings({})
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false

  constructor(
    private readonly createSampler: SamplerFactory = (connection, command, timeout) =>
      new RemoteSampler(connection, command, timeout),
    private readonly now = Date.now
  ) {}

  configure(raw: Record<string, unknown>): void {
    if (this.disposed) return
    const settings = parseSettings(raw)
    const { hosts, errors } = parseServers(raw.monitoredServers)
    let saved = raw.statusPin
    if (typeof saved === 'string' && saved) {
      try {
        saved = JSON.parse(saved)
      } catch {
        saved = null
      }
    }
    this.pin = undefined
    if (saved === null || saved === '') this.pin = null
    if (saved && typeof saved === 'object' && 'hostId' in saved && typeof saved.hostId === 'string') {
      this.pin = { hostId: saved.hostId }
      if ('gpuUuid' in saved && typeof saved.gpuUuid === 'string') this.pin.gpuUuid = saved.gpuUuid
    }
    // A pinned workspace alias remains available after switching workspaces.
    const pinnedId = this.pin?.hostId
    if (pinnedId?.startsWith('ssh:')) {
      const alias = pinnedId.slice(4)
      if (/^[a-z0-9_][a-z0-9_.-]*$/i.test(alias)) {
        hosts.set(pinnedId, { id: pinnedId, name: alias, address: alias, connection: { alias } })
      }
    } else if (pinnedId && pinnedId !== 'local' && !hosts.has(pinnedId)) {
      this.pin = null
    }
    const connectionsChanged = settings.remoteExecutable !== this.settings.remoteExecutable ||
      settings.timeoutMs !== this.settings.timeoutMs
    const nextEntries = new Map<string, ServerEntry>()

    for (const [id, config] of hosts) {
      let entry = connectionsChanged ? undefined : this.entries.get(id)
      if (entry) {
        entry.config = config
        entry.snapshot = { ...entry.snapshot, name: config.name, address: config.address }
      } else {
        entry = {
          config,
          snapshot: { id, name: config.name, address: config.address, status: 'connecting', gpus: [] },
          sampling: false,
          failures: 0,
          retryAt: 0
        }
      }
      nextEntries.set(id, entry)
    }

    for (const [id, entry] of this.entries) {
      if (nextEntries.get(id) !== entry) entry.sampler?.stop()
    }
    this.entries = nextEntries
    this.configErrors = errors
    this.settings = settings
    this.tick()
  }

  snapshot(): ServerOverview {
    return {
      hosts: [...this.entries.values()].map((entry) => entry.snapshot),
      configErrors: this.configErrors
    }
  }

  refresh(force = false): void {
    for (const entry of this.entries.values()) {
      if (!entry.sampling && (force || entry.retryAt <= this.now())) void this.sample(entry)
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== undefined) clearTimeout(this.timer)
    for (const entry of this.entries.values()) entry.sampler?.stop()
    this.entries.clear()
  }

  private tick(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    if (this.entries.size === 0) return
    this.refresh()
    this.timer = setTimeout(() => this.tick(), this.settings.refreshIntervalMs)
  }

  private async sample(entry: ServerEntry): Promise<void> {
    entry.sampling = true
    try {
      entry.sampler ??= this.createSampler(
        entry.config.connection,
        this.settings.remoteExecutable,
        this.settings.timeoutMs
      )
      const sample = await entry.sampler.sample()
      entry.failures = 0
      entry.retryAt = 0
      entry.snapshot = {
        id: entry.config.id,
        name: entry.config.name,
        address: entry.config.address,
        status: 'online',
        ...sample,
        lastSampleAt: this.now()
      }
    } catch (error) {
      entry.sampler?.stop()
      entry.sampler = undefined
      entry.failures += 1
      entry.retryAt = this.now() + Math.min(15000, 2000 * 2 ** (entry.failures - 1))
      entry.snapshot = {
        ...entry.snapshot,
        status: 'unavailable',
        connectionError: error instanceof Error ? error.message : String(error)
      }
    } finally {
      entry.sampling = false
    }
  }
}
