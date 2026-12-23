// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Box,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  settings,
  Spinner,
  Stack,
  Text,
  type PanelContext,
  type Tone
} from 'orca'
import {
  shortGpuName,
  workspaceHostId,
  type GpuInfo,
  type GpuScopeSnapshot,
  type ServerOverview,
  type ServerSnapshot,
  type StatusPin,
  type SystemStats
} from './types'

/** Latest answer from the worker; null until the first one arrives. */
const snapshot = atom<GpuScopeSnapshot | null>('snapshot', null)
/** Error reaching the worker itself (nvidia-smi errors come inside the snapshot). */
const requestError = atom<string | null>('requestError', null)
/** Pinned GPU UUID, kept across panel runs. */
const pinnedGpuUuid = atom<string | null>('pinnedGpuUuid', null, { persist: 'plugin' })
const activePin = atom<StatusPin | null>('activePin', null)
const savingPin = atom('savingPin', false)
const pinError = atom<string | null>('pinError', null)
const expanded = atom('expanded', false)

let triggerRefresh: (() => void) | undefined

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
}

function clampIntervalMs(value: number): number {
  return Math.min(10000, Math.max(500, Number.isFinite(value) ? value : 1000))
}

function fmtNumber(value: number | undefined, suffix: string): string {
  return Number.isFinite(value) ? `${Math.round(value as number)}${suffix}` : 'N/A'
}

function memoryReading(used: number, total: number, divisor: number, unit: string): string {
  const amount = Number.isFinite(used) ? (used / divisor).toFixed(1) : 'N/A'
  const capacity = Number.isFinite(total) ? (total / divisor).toFixed(1).replace(/\.0$/, '') : 'N/A'
  return `${amount}/${capacity} ${unit}`
}

function powerReading(gpu: GpuInfo): string {
  if (!Number.isFinite(gpu.powerLimit)) return fmtNumber(gpu.powerDraw, ' W')
  return `${fmtNumber(gpu.powerDraw, '')}/${fmtNumber(gpu.powerLimit, ' W')}`
}

function utilizationTone(value: number): Tone {
  if (value >= 95) return 'danger'
  if (value >= 80) return 'warning'
  return 'accent'
}

async function savePin(next: StatusPin | null): Promise<void> {
  if (read(savingPin)) return
  set(savingPin, true)
  try {
    await settings.set('statusPin', next ? JSON.stringify(next) : '')
    set(activePin, next)
    set(pinnedGpuUuid, next?.gpuUuid ?? null)
    set(pinError, null)
  } catch (error) {
    set(pinError, `Could not save the status bar selection: ${String(error)}`)
  } finally {
    set(savingPin, false)
  }
}

function pinButton(hostId: string, label: string, gpu?: GpuInfo) {
  const pin = read(activePin)
  const selected = pin?.hostId === hostId && pin.gpuUuid === gpu?.uuid
  const next = gpu ? { hostId, gpuUuid: gpu.uuid } : { hostId }
  return (
    <IconButton
      icon="star"
      variant={selected ? 'solid' : 'ghost'}
      tone={selected ? 'warning' : 'neutral'}
      size="xs"
      label={selected ? `Unpin ${label}` : `Pin ${label} to top`}
      tooltip={selected ? 'Unpin from status bar' : 'Pin to status bar'}
      disabled={read(savingPin)}
      onPress={() => savePin(selected ? null : next)}
    />
  )
}

function refreshButton(): void {
  triggerRefresh?.()
}

function orderGpus(gpus: readonly GpuInfo[], pinned: string | null): GpuInfo[] {
  return gpus
    .map((gpu, position) => ({ gpu, position }))
    .sort((left, right) => {
      const leftPinned = left.gpu.uuid === pinned ? 1 : 0
      const rightPinned = right.gpu.uuid === pinned ? 1 : 0
      return rightPinned - leftPinned || left.position - right.position
    })
    .map((entry) => entry.gpu)
}

function usageMeter(label: string, value: number) {
  return (
    <Box direction="row" align="center" gap="xs" shrink={false}>
      <Box width={42}>
        <Progress label={label} labelHidden value={clampPercent(value)} />
      </Box>
      <Box width={34} align="end">
        <Text size="xs" weight="semibold" tone={utilizationTone(value)}>{fmtNumber(value, '%')}</Text>
      </Box>
    </Box>
  )
}

function systemMetrics(system: SystemStats) {
  const cores = Math.round(Number(system.cpuCoreCount) || 0)
  if (read(expanded)) {
    return (
      <Stack key="system" gap="xs">
        <Row justify="between" align="center">
          <Text muted size="xs">CPU{cores > 0 ? ` · ${cores} ${cores === 1 ? 'core' : 'cores'}` : ''}</Text>
          {usageMeter('CPU usage', system.cpuUsagePercent)}
        </Row>
        <Row justify="between" gap="xs" align="center" wrap>
          <Text muted size="xs">RAM · {memoryReading(system.memoryUsedBytes, system.memoryTotalBytes, 1024 ** 3, 'GiB')}</Text>
          {usageMeter('RAM usage', system.memoryUsagePercent)}
        </Row>
      </Stack>
    )
  }
  return (
    <Row key="system" justify="between" gap="xs" align="center" wrap>
      <Row gap="xs" align="center">
        <Text muted size="xs">CPU</Text>
        <Text size="xs" weight="semibold">{fmtNumber(system.cpuUsagePercent, '%')}</Text>
        {cores > 0 ? <Text muted size="xs">· {cores} {cores === 1 ? 'core' : 'cores'}</Text> : null}
      </Row>
      <Row gap="xs" align="center">
        <Text muted size="xs">RAM</Text>
        <Text size="xs" weight="medium">
          {memoryReading(system.memoryUsedBytes, system.memoryTotalBytes, 1024 ** 3, 'GB')}
        </Text>
      </Row>
    </Row>
  )
}

function gpuDetails(gpu: GpuInfo) {
  return (
    <Stack gap="xs">
      <Text size="xs" weight="medium">{gpu.name}</Text>
      <Row justify="between" gap="xs" wrap>
        <Text muted size="xs">VRAM · {memoryReading(gpu.memoryUsedMiB, gpu.memoryTotalMiB, 1024, 'GiB')}</Text>
        {gpu.memoryTotalMiB > 0
          ? usageMeter(`GPU ${gpu.index} memory usage`, gpu.memoryUsedMiB / gpu.memoryTotalMiB * 100)
          : <Text size="xs">N/A</Text>}
      </Row>
      <Row justify="between" gap="xs" wrap>
        <Text muted size="xs">Temp · Power</Text>
        <Text size="xs">{fmtNumber(gpu.temperature, '°C')} · {powerReading(gpu)}</Text>
      </Row>
      <Row justify="between" gap="xs" wrap>
        <Text muted size="xs">Core · Memory</Text>
        <Text size="xs">{fmtNumber(gpu.coreClock, ' MHz')} · {fmtNumber(gpu.memoryClock, ' MHz')}</Text>
      </Row>
      <Row justify="between" gap="xs" wrap>
        <Text muted size="xs">Driver</Text>
        <Text size="xs">{gpu.driverVersion ?? 'N/A'}</Text>
      </Row>
    </Stack>
  )
}

function gpuCard(gpu: GpuInfo, hostId: string, serverName?: string) {
  const detailed = read(expanded)
  const name = shortGpuName(gpu.name)
  return (
    <Stack key={gpu.uuid} gap="xs">
      <Separator />
      <Row justify="between" gap="xs" align="center">
        <Box direction="row" align="center" gap="sm" minWidth={0}>
          <Box shrink={false}>
            <Text size="xs" muted>GPU {gpu.index}</Text>
          </Box>
          {detailed ? null : <Text size="xs" weight="semibold">{name}</Text>}
          {pinButton(hostId, serverName ? `${serverName} GPU ${gpu.index}` : `GPU ${gpu.index}`, gpu)}
        </Box>
        {usageMeter(`GPU ${gpu.index} utilization`, gpu.utilization)}
      </Row>
      {detailed ? gpuDetails(gpu) : (
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center">
            <Text muted size="xs">VRAM</Text>
            <Text size="xs" weight="medium">
              {memoryReading(gpu.memoryUsedMiB, gpu.memoryTotalMiB, 1024, 'GiB')}
            </Text>
          </Row>
          <Row gap="sm" align="center">
            <Text size="xs">{fmtNumber(gpu.temperature, '°C')}</Text>
            <Box width={74} align="end">
              <Text size="xs">{powerReading(gpu)}</Text>
            </Box>
          </Row>
        </Row>
      )}
    </Stack>
  )
}

const SERVER_STATUS = {
  connecting: { label: 'Connecting', tone: 'neutral' },
  online: { label: 'Online', tone: 'success' },
  unavailable: { label: 'Unavailable', tone: 'danger' }
} as const

function serverCard(server: ServerSnapshot, position: number) {
  const status = SERVER_STATUS[server.status]
  const pin = read(activePin)
  const ordered = orderGpus(server.gpus, pin?.hostId === server.id ? pin.gpuUuid ?? null : null)
  return (
    <Box
      key={server.id}
      border
      radius="md"
      padding="sm"
      background={position % 2 === 0 ? 'muted' : 'success'}
    >
      <Stack gap="xs">
        <Stack gap="none">
          <Row gap="xs" justify="between" align="center">
            <Box direction="row" align="center" gap="xs" minWidth={0}>
              <Text size="sm" weight="semibold" truncate>{server.name}</Text>
              {pinButton(server.id, server.name)}
            </Box>
            <Box shrink={false}><Badge tone={status.tone}>{status.label}</Badge></Box>
          </Row>
          {server.name !== server.address ? <Text muted size="xs" truncate>{server.address}</Text> : null}
        </Stack>
        {server.connectionError ? <Text size="xs">{server.connectionError}</Text> : null}
        {server.connectionError && server.lastSampleAt !== undefined ? (
          <Row gap="xs" align="center">
            <Text muted size="xs">Last successful sample</Text>
            <RelativeTime at={server.lastSampleAt} format="short" />
          </Row>
        ) : null}
        {server.system ? systemMetrics(server.system) : null}
        {server.status === 'online' && !server.system ? (
          <Text muted size="xs">CPU and memory metrics unavailable</Text>
        ) : null}
        {server.gpuError ? <Text muted size="xs">{server.gpuError}</Text> : null}
        {ordered.map((gpu) => gpuCard(gpu, server.id, server.name))}
      </Stack>
    </Box>
  )
}

function configuredServers(overview: ServerOverview, first?: ServerSnapshot) {
  return (
    <Stack gap="sm">
      {overview.configErrors.length ? (
        <Callout tone="warning" title="Check Monitored servers in plugin settings">
          <Stack gap="xs">
            {overview.configErrors.map((error) => <Text key={error} size="xs">{error}</Text>)}
          </Stack>
        </Callout>
      ) : null}
      {overview.hosts.length === 0 && overview.configErrors.length === 0 ? (
        <Text muted size="xs">Add SSH servers in the NVIDIA GPU Scope plugin settings.</Text>
      ) : null}
      {overview.hosts.filter((host) => host !== first).map((host, index) =>
        serverCard(host, index + (first ? 2 : 1))
      )}
    </Stack>
  )
}

function workspaceCard(
  current: GpuScopeSnapshot | null,
  errorFromRequest: string | null,
  position: number
) {
  const error = errorFromRequest ?? current?.error
  const gpus = current?.gpus ?? []
  const hostId = workspaceHostId(current?.source)
  const pin = read(activePin)
  const ordered = orderGpus(gpus, pin?.hostId === hostId ? pin.gpuUuid ?? null : null)

  return (
    <Box border radius="md" padding="sm" background={position === 0 ? 'muted' : 'success'}>
      <Stack gap="xs">
        <Row align="center" gap="xs">
          <Text size="sm" weight="semibold" truncate>{current?.source?.label ?? 'Current workspace'}</Text>
          {current?.source ? pinButton(hostId, current.source.label) : null}
        </Row>
        {current?.system ? systemMetrics(current.system) : null}
        {!current && !errorFromRequest ? (
          <Row key="loading" gap="xs" align="center">
            <Spinner label="Loading GPU metrics" labelHidden />
            <Text muted size="xs">
              Reading nvidia-smi...
            </Text>
          </Row>
        ) : null}
        {error ? (
          <Callout key="error" tone="danger" title="Refresh error">
            <Text size="xs">{error}</Text>
          </Callout>
        ) : null}
        {current && gpus.length === 0 && !error ? (
          <EmptyState
            key="empty"
            icon="gauge"
            title="No NVIDIA GPU detected"
            description="Ensure nvidia-smi is available to the Orca host, or set the nvidiaSmiPath setting."
          />
        ) : null}
        {ordered.map((gpu) => gpuCard(gpu, hostId))}
      </Stack>
    </Box>
  )
}

/** Runs once before the first render; polling stops when the panel closes or reloads. */
export function setup(ctx: PanelContext): () => void {
  let stopped = false
  let lastDetailsRequest = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  ctx.subscriptions.push(plugin.on('gpu.details', (request) => {
    if (stopped || request <= lastDetailsRequest) return
    lastDetailsRequest = request
    set(expanded, !read(ctx.visible) || !read(expanded))
  }))

  const refresh = () => {
    void requestSnapshot(true)
  }

  const stop = () => {
    stopped = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (triggerRefresh === refresh) {
      triggerRefresh = undefined
    }
  }

  const schedule = (delayMs: number) => {
    if (stopped) return
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void requestSnapshot(false)
    }, delayMs)
  }

  async function requestSnapshot(force: boolean): Promise<void> {
    if (stopped) return
    if (!read(ctx.visible)) {
      schedule(500)
      return
    }
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }

    try {
      const next = await plugin.request('gpu.snapshot', { force }, { signal: ctx.signal })
      if (stopped) return
      if (next.detailsRequest && next.detailsRequest > lastDetailsRequest) {
        lastDetailsRequest = next.detailsRequest
        set(expanded, true)
      }
      set(snapshot, next)
      if (!read(savingPin)) {
        if (next.pin !== undefined) {
          set(activePin, next.pin)
        } else if (!read(activePin)) {
          const uuid = read(pinnedGpuUuid)
          if (uuid && next.gpus.some((gpu) => gpu.uuid === uuid)) {
            void savePin({ hostId: workspaceHostId(next.source), gpuUuid: uuid })
          }
        }
      }
      set(requestError, null)
      schedule(clampIntervalMs(next.refreshIntervalMs))
    } catch (error) {
      if (stopped || ctx.signal.aborted) return
      set(requestError, error instanceof Error ? error.message : String(error))
      schedule(2000)
    }
  }

  triggerRefresh = refresh
  void requestSnapshot(false)

  ctx.subscriptions.push({
    dispose: () => {
      stopped = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
  })
  return stop
}

export default function Panel() {
  const current = read(snapshot)
  const errorFromRequest = read(requestError)
  const pin = read(activePin)
  const first = current?.servers?.hosts.find((server) => server.id === (pin?.hostId ?? 'local'))
  const detailed = read(expanded)

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={3}>{detailed ? 'GPU details' : 'GPU Scope'}</Heading>
        <Row align="center" gap="xs">
          <IconButton
            icon={detailed ? 'collapse' : 'expand'}
            variant="ghost"
            size="sm"
            label={detailed ? 'Show compact view' : 'Show GPU details'}
            onPress={() => set(expanded, !detailed)}
          />
          <IconButton
            icon="refresh"
            variant="ghost"
            size="sm"
            label="Refresh GPU metrics"
            tooltip="Refresh"
            onPress={refreshButton}
          />
        </Row>
      </Row>
      {read(pinError) ? <Text size="xs" tone="danger">{read(pinError)}</Text> : null}
      {first ? serverCard(first, 0) : null}
      {workspaceCard(current, errorFromRequest, first ? 1 : 0)}
      {current?.servers ? configuredServers(current.servers, first) : null}
    </Stack>
  )
}
