import { assert, test } from 'orca/testing'
import { buildStatusBar, ScopeRuntime, statusSnapshot, STATUS_BAR_ID, type StatusBarUpdate } from './runtime'
import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'

const system: SystemStats = {
  cpuUsagePercent: 12,
  cpuCoreCount: 8,
  memoryUsedBytes: 4 * 1024 ** 3,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsagePercent: 25
}

function gpu(overrides: Partial<GpuInfo> = {}): GpuInfo {
  return {
    index: 0,
    uuid: 'GPU-a',
    name: 'NVIDIA GeForce RTX 3060',
    utilization: 24,
    memoryUsedMiB: 3304,
    memoryTotalMiB: 12288,
    temperature: 48,
    powerDraw: 27.5,
    powerLimit: 170,
    processes: [],
    ...overrides
  }
}

function snapshot(
  gpus: GpuInfo[],
  overrides: Partial<GpuScopeSnapshot> = {}
): GpuScopeSnapshot {
  return {
    gpus,
    system,
    refreshIntervalMs: 1000,
    timestamp: 1765862400000,
    ...overrides
  }
}

test('buildStatusBar shows a starting label before the first sample', () => {
  const update = buildStatusBar(undefined)
  assert.deepEqual(update, {
    id: STATUS_BAR_ID,
    text: 'Local host',
    icon: 'gauge',
    tone: 'neutral',
    tooltip: 'NVIDIA GPU Scope: starting...'
  })
})

test('buildStatusBar summarizes local and remote GPU metrics with host usage', () => {
  const local = buildStatusBar(snapshot([gpu()]))
  assert.equal(local.text, 'Local host')
  assert.equal(local.icon, 'gauge')
  assert.equal(local.tone, 'neutral')
  assert.equal(
    local.tooltip,
    'NVIDIA GPU Scope — Local host\nCPU 12% (8 cores) · RAM 4.0/16.0 GB\nGPU 0 NVIDIA GeForce RTX 3060: 24% · 3.2/12.0 GiB · 48°C · 28/170W\nClick to toggle device details'
  )

  const remote = buildStatusBar(
    snapshot([gpu()], {
      source: {
        kind: 'remote',
        label: 'Remote 22222 · demo',
        alias: '22222',
        path: '/home/ubuntu/project/demo'
      }
    })
  )
  assert.equal(remote.text, '22222')
  assert.ok(remote.tooltip.startsWith('NVIDIA GPU Scope — Remote 22222 · demo\nCPU 12%'))
})

test('buildStatusBar keeps VRAM per card for multiple GPUs instead of summing', () => {
  const multi = buildStatusBar(
    snapshot(
      [
        gpu({ index: 0, uuid: 'GPU-a', utilization: 10, memoryUsedMiB: 1024 }),
        gpu({
          index: 1,
          uuid: 'GPU-b',
          name: 'NVIDIA GeForce RTX 4090',
          utilization: 85,
          memoryUsedMiB: 2048,
          memoryTotalMiB: 24576
        })
      ],
      {
        source: {
          kind: 'remote',
          label: 'Remote 22222 · demo',
          alias: '22222'
        }
      }
    )
  )
  assert.equal(multi.text, '22222')
  assert.match(multi.tooltip, /GPU 0 NVIDIA GeForce RTX 3060: 10% · 1.0\/12.0 GiB/)
  assert.match(multi.tooltip, /GPU 1 NVIDIA GeForce RTX 4090: 85% · 2.0\/24.0 GiB/)
  assert.equal(multi.tone, 'warning')
  assert.equal(multi.icon, 'gauge')

  const danger = buildStatusBar(snapshot([gpu({ utilization: 96 })]))
  assert.equal(danger.tone, 'danger')
})

test('the status bar follows the pinned host and GPU, defaulting to local even in SSH workspaces', async () => {
  const localSample = snapshot([gpu()], { source: { kind: 'local', label: 'Local host' } })
  const local = { snapshot: async () => localSample }
  const current = snapshot([gpu()], {
    source: { kind: 'remote', alias: 'workspace', label: 'Remote workspace' },
    servers: {
      configErrors: [],
      hosts: [{
        id: 'lab', name: 'Training', address: 'gpu-lab', status: 'online',
        system: { ...system, cpuUsagePercent: 51 },
        gpus: [gpu(), gpu({ index: 1, uuid: 'GPU-b', name: 'NVIDIA GeForce RTX 4090' })]
      }]
    }
  })
  assert.equal(await statusSnapshot(current, local), localSample)
  current.pin = { hostId: 'lab' }
  const host = buildStatusBar(await statusSnapshot(current, local))
  assert.equal(host.text, 'Training')
  assert.match(host.tooltip, /CPU 51%/)
  assert.match(host.tooltip, /GPU 0/)
  assert.match(host.tooltip, /GPU 1/)

  current.pin = { hostId: 'lab', gpuUuid: 'GPU-b' }
  const card = buildStatusBar(await statusSnapshot(current, local))
  assert.equal(card.text, 'Training · GPU 1 · RTX 4090')
  assert.ok(!card.tooltip.includes('GPU 0'))
  current.pin = null
  assert.equal(buildStatusBar(await statusSnapshot(current, local)).text, 'Local host')
})

test('buildStatusBar reports empty and error states with bounded lengths', () => {
  const noGpu = buildStatusBar(snapshot([]))
  assert.equal(noGpu.text, 'Local host')
  assert.equal(noGpu.tone, 'neutral')
  assert.match(noGpu.tooltip, /No NVIDIA GPU detected/)
  assert.match(noGpu.tooltip, /CPU 12% \(8 cores\) · RAM 4\.0\/16\.0 GB/)

  const error = buildStatusBar(
    snapshot([], {
      error: 'SSH connection failed\nCheck the SSH alias',
      source: { kind: 'remote', label: 'Remote 22222 · demo', alias: '22222' }
    })
  )
  assert.equal(error.text, '22222')
  assert.equal(error.icon, 'warning')
  assert.equal(error.tone, 'danger')
  assert.match(
    error.tooltip,
    /Remote 22222 · demo\nCPU 12%[^\n]*\nError: SSH connection failed \| Check the SSH alias/
  )

  const errorWithoutSystem = buildStatusBar({
    gpus: [],
    error: 'Remote GPU query failed',
    refreshIntervalMs: 1000,
    timestamp: 1,
    source: { kind: 'remote', label: 'Remote 22222', alias: '22222' }
  })
  assert.equal(errorWithoutSystem.text, '22222')

  const retained = buildStatusBar(
    snapshot([gpu()], { error: 'timed out after 15000 ms' })
  )
  assert.equal(retained.text, 'Local host')
  assert.equal(retained.icon, 'warning')
  assert.equal(retained.tone, 'warning')
  assert.match(retained.tooltip, /Error: timed out after 15000 ms/)

  const huge = buildStatusBar(
    snapshot([gpu()], {
      error: 'x'.repeat(1000),
      source: { kind: 'remote', label: 'Remote', alias: 'a'.repeat(80) }
    })
  )
  assert.ok(huge.tooltip.length <= 256)
  assert.ok(huge.text.length <= 64)
})

test('ScopeRuntime caches the latest snapshot and syncs the status bar', async () => {
  let calls = 0
  const updates: StatusBarUpdate[] = []
  const runtime = new ScopeRuntime({
    source: {
      snapshot: async () => {
        calls += 1
        return snapshot([gpu({ utilization: calls === 1 ? 10 : 90 })])
      }
    },
    updateStatusBar: (update) => {
      updates.push(update)
    },
    now: () => 42
  })

  const first = await runtime.snapshot()
  assert.equal(calls, 1)
  assert.equal(first.gpus[0].utilization, 10)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].text, 'Local host')

  // Panel polls reuse the cached snapshot while the background poller owns sampling.
  const cached = await runtime.snapshot()
  assert.equal(calls, 1)
  assert.equal(cached, first)

  const forced = await runtime.snapshot({ force: true })
  assert.equal(calls, 2)
  assert.equal(forced.gpus[0].utilization, 90)
  assert.equal(updates.length, 2)
  assert.equal(updates[1].tone, 'warning')

  // Unchanged status text does not call statusBar.update again.
  const same = await runtime.snapshot({ force: true })
  assert.equal(calls, 3)
  assert.equal(same.gpus[0].utilization, 90)
  assert.equal(updates.length, 2)

  runtime.stop()
})

test('ScopeRuntime coalesces concurrent snapshot requests', async () => {
  let calls = 0
  let resolveFirst: ((value: GpuScopeSnapshot) => void) | undefined
  const updates: StatusBarUpdate[] = []
  const runtime = new ScopeRuntime({
    source: {
      snapshot: () => {
        calls += 1
        return new Promise<GpuScopeSnapshot>((resolve) => {
          resolveFirst = resolve
        })
      }
    },
    updateStatusBar: (update) => {
      updates.push(update)
    }
  })

  const a = runtime.snapshot()
  const b = runtime.snapshot({ force: true })
  assert.equal(calls, 1)
  resolveFirst?.(snapshot([gpu()]))
  const [first, second] = await Promise.all([a, b])
  assert.equal(first, second)
  assert.equal(updates.length, 1)
  runtime.stop()
})

test('ScopeRuntime keeps last metrics when the source throws and logs status failures', async () => {
  let fail = false
  let updateCalls = 0
  const updates: StatusBarUpdate[] = []
  const logs: string[] = []
  const runtime = new ScopeRuntime({
    source: {
      snapshot: async () => {
        if (fail) throw new Error('workspace lookup failed')
        return snapshot([gpu({ utilization: 40 })])
      }
    },
    updateStatusBar: (update) => {
      updates.push(update)
      updateCalls += 1
      if (updateCalls === 2) throw new Error('status unavailable')
    },
    log: (message) => logs.push(message)
  })

  const ok = await runtime.snapshot()
  assert.equal(ok.gpus[0].utilization, 40)

  fail = true
  const failed = await runtime.snapshot({ force: true })
  assert.equal(failed.error, 'workspace lookup failed')
  assert.equal(failed.gpus[0].utilization, 40)
  assert.equal(updates[updates.length - 1].text, 'Local host')
  assert.ok(logs.some((line) => line.includes('statusBar.update failed')))
  runtime.stop()
})
