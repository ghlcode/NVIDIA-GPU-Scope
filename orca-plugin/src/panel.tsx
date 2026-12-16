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
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Text,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'

/** Latest answer from the worker; null until the first one arrives. */
const snapshot = atom<GpuScopeSnapshot | null>('snapshot', null)
/** Error reaching the worker itself (nvidia-smi errors come inside the snapshot). */
const requestError = atom<string | null>('requestError', null)
/** Pinned GPU UUID, kept across panel runs. */
const pinnedGpuUuid = atom<string | null>('pinnedGpuUuid', null, { persist: 'plugin' })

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

function fmtGiB(mib: number | undefined): string {
  return Number.isFinite(mib) ? ((mib as number) / 1024).toFixed(1) : 'N/A'
}

function fmtGB(bytes: number | undefined): string {
  return Number.isFinite(bytes) ? ((bytes as number) / 1073741824).toFixed(1) : 'N/A'
}

function utilizationTone(value: number): Tone {
  if (value >= 95) return 'danger'
  if (value >= 80) return 'warning'
  return 'accent'
}

function togglePin(uuid: string): void {
  update(pinnedGpuUuid, (current) => (current === uuid ? null : uuid))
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

function systemCard(system: SystemStats) {
  const cpu = clampPercent(system.cpuUsagePercent)
  const memory = clampPercent(system.memoryUsagePercent)
  const cores = Math.round(Number(system.cpuCoreCount) || 0)
  const coresLabel = cores > 0 ? `${cores} ${cores === 1 ? 'core' : 'cores'}` : ''

  return (
    <Box key="system" border radius="md" padding="sm" background="card">
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Text size="xs" weight="semibold">
            Host
          </Text>
          <Text muted size="xs">
            {coresLabel}
          </Text>
        </Row>
        <Stack gap="xs">
          <Row justify="between">
            <Text muted size="xs">
              CPU
            </Text>
            <Text size="xs" weight="medium">
              {fmtNumber(cpu, '%')}
            </Text>
          </Row>
          <Progress label="CPU usage" labelHidden value={cpu} />
        </Stack>
        <Stack gap="xs">
          <Row justify="between">
            <Text muted size="xs">
              Memory
            </Text>
            <Text size="xs" weight="medium">
              {fmtGB(system.memoryUsedBytes)} / {fmtGB(system.memoryTotalBytes)} GB
            </Text>
          </Row>
          <Progress label="Memory usage" labelHidden value={memory} />
        </Stack>
      </Stack>
    </Box>
  )
}

function gpuCard(gpu: GpuInfo, pinned: boolean) {
  const utilization = clampPercent(gpu.utilization)
  const memoryPercent =
    gpu.memoryTotalMiB > 0
      ? clampPercent((gpu.memoryUsedMiB / gpu.memoryTotalMiB) * 100)
      : 0

  return (
    <Box
      key={gpu.uuid}
      border={pinned ? 'accent' : true}
      radius="md"
      padding="sm"
      background="card"
    >
      <Stack gap="sm">
        <Row justify="between" align="start" gap="sm">
          <Stack gap="none">
            <Text muted size="xs">
              GPU {gpu.index}
            </Text>
            <Text weight="semibold" truncate>
              {gpu.name}
            </Text>
          </Stack>
          <Row gap="xs" align="center">
            <Badge tone={utilizationTone(gpu.utilization)}>
              {fmtNumber(gpu.utilization, '%')}
            </Badge>
            <IconButton
              icon="star"
              variant="ghost"
              size="xs"
              label={pinned ? `Unpin GPU ${gpu.index}` : `Pin GPU ${gpu.index} to top`}
              tooltip={pinned ? 'Unpin' : 'Pin to top'}
              onPress={() => togglePin(gpu.uuid)}
            />
          </Row>
        </Row>
        <Stack gap="xs">
          <Row justify="between">
            <Text muted size="xs">
              Utilization
            </Text>
            <Text size="xs" weight="medium">
              {fmtNumber(gpu.utilization, '%')}
            </Text>
          </Row>
          <Progress label={`GPU ${gpu.index} utilization`} labelHidden value={utilization} />
        </Stack>
        <Stack gap="xs">
          <Row justify="between">
            <Text muted size="xs">
              VRAM
            </Text>
            <Text size="xs" weight="medium">
              {fmtGiB(gpu.memoryUsedMiB)} / {fmtGiB(gpu.memoryTotalMiB)} GiB
            </Text>
          </Row>
          <Progress label={`GPU ${gpu.index} memory usage`} labelHidden value={memoryPercent} />
        </Stack>
        <Separator />
        <Row justify="between" gap="sm">
          <Stack gap="none">
            <Text muted size="xs">
              Temperature
            </Text>
            <Text size="sm" weight="medium">
              {fmtNumber(gpu.temperature, '°C')}
            </Text>
          </Stack>
          <Stack gap="none">
            <Text muted size="xs">
              Power
            </Text>
            <Text size="sm" weight="medium">
              {fmtNumber(gpu.powerDraw, 'W')} / {fmtNumber(gpu.powerLimit, 'W')}
            </Text>
          </Stack>
        </Row>
      </Stack>
    </Box>
  )
}

function content(
  current: GpuScopeSnapshot | null,
  errorFromRequest: string | null,
  pinned: string | null
) {
  const error = errorFromRequest ?? current?.error
  const gpus = current?.gpus ?? []
  const ordered = orderGpus(gpus, pinned)

  return (
    <Stack gap="md">
      {current?.system ? systemCard(current.system) : null}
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
      {gpus.length > 1 ? (
        <Text key="summary" muted size="xs">
          {gpus.length} GPUs detected
        </Text>
      ) : null}
      {ordered.map((gpu) => gpuCard(gpu, gpu.uuid === pinned))}
    </Stack>
  )
}

/** Runs once before the first render; polling stops when the panel closes or reloads. */
export function setup(ctx: PanelContext): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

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
      set(snapshot, next)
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
  const pinned = read(pinnedGpuUuid)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="none">
          <Heading level={3}>GPU Scope</Heading>
          <Text muted size="xs" truncate>
            {current?.source?.label ?? 'NVIDIA GPU monitor'}
          </Text>
        </Stack>
        <IconButton
          icon="refresh"
          variant="ghost"
          size="sm"
          label="Refresh GPU metrics"
          tooltip="Refresh"
          onPress={refreshButton}
        />
      </Row>
      {content(current, errorFromRequest, pinned)}
    </Stack>
  )
}
