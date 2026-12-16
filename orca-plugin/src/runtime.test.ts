import { assert, test } from 'orca/testing'
import { buildStatusBar, ScopeRuntime, STATUS_BAR_ID, type StatusBarUpdate } from './runtime'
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
    text: 'GPU ...',
    icon: 'gauge',
    tone: 'neutral',
    tooltip: 'NVIDIA GPU Scope: starting...'
  })
})

test('buildStatusBar summarizes local and remote GPU metrics with host usage', () => {
  const local = buildStatusBar(snapshot([gpu()]))
  assert.equal(local.text, 'CPU 12% RAM 4/16G · GPU 24% 3.2/12G')
  assert.equal(local.icon, 'gauge')
  assert.equal(local.tone, 'neutral')
  assert.equal(
    local.tooltip,
    'NVIDIA GPU Scope — Local host\nCPU 12% (8 cores) · RAM 4.0/16.0 GB\nGPU 0 NVIDIA GeForce RTX 3060: 24% · 3.2/12.0 GiB · 48°C · 28/170W'
  )

  const remote = buildStatusBar(
    snapshot([gpu()], {
      source: {
        kind: 'remote',
        label: 'Remote 26700 · impro',
        alias: '26700',
        path: '/home/ubuntu/project/impro'
      }
    })
  )
  assert.equal(remote.text, '26700 · CPU 12% RAM 4/16G · GPU 24% 3.2/12G')
  assert.ok(remote.tooltip.startsWith('NVIDIA GPU Scope — Remote 26700 · impro\nCPU 12%'))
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
          label: 'Remote 26700 · impro',
          alias: '26700'
        }
      }
    )
  )
  assert.equal(
    multi.text,
    '26700 · CPU 12% RAM 4/16G · G0 10% 1/12G G1 85% 2/24G'
  )
  assert.ok(!multi.text.includes('3/36G'))
  assert.equal(multi.tone, 'warning')
  assert.equal(multi.icon, 'gauge')

  const danger = buildStatusBar(snapshot([gpu({ utilization: 96 })]))
  assert.equal(danger.tone, 'danger')
})

test('buildStatusBar reports empty and error states with bounded lengths', () => {
  const noGpu = buildStatusBar(snapshot([]))
  assert.equal(noGpu.text, 'CPU 12% RAM 4/16G · No GPU')
  assert.equal(noGpu.tone, 'neutral')
  assert.match(noGpu.tooltip, /No NVIDIA GPU detected/)
  assert.match(noGpu.tooltip, /CPU 12% \(8 cores\) · RAM 4\.0\/16\.0 GB/)

  const error = buildStatusBar(
    snapshot([], {
      error: 'SSH connection failed\nCheck the SSH alias',
      source: { kind: 'remote', label: 'Remote 26700 · impro', alias: '26700' }
    })
  )
  assert.equal(error.text, '26700 · CPU 12% RAM 4/16G · GPU error')
  assert.equal(error.icon, 'warning')
  assert.equal(error.tone, 'danger')
  assert.match(
    error.tooltip,
    /Remote 26700 · impro\nCPU 12%[^\n]*\nError: SSH connection failed \| Check the SSH alias/
  )

  const errorWithoutSystem = buildStatusBar({
    gpus: [],
    error: 'Remote GPU query failed',
    refreshIntervalMs: 1000,
    timestamp: 1,
    source: { kind: 'remote', label: 'Remote 26700', alias: '26700' }
  })
  assert.equal(errorWithoutSystem.text, '26700 · GPU error')

  const retained = buildStatusBar(
    snapshot([gpu()], { error: 'timed out after 15000 ms' })
  )
  assert.equal(retained.text, 'CPU 12% RAM 4/16G · GPU 24% 3.2/12G !')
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
  assert.equal(updates[0].text, 'CPU 12% RAM 4/16G · GPU 10% 3.2/12G')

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
  assert.equal(updates[updates.length - 1].text, 'CPU 12% RAM 4/16G · GPU 40% 3.2/12G !')
  assert.ok(logs.some((line) => line.includes('statusBar.update failed')))
  runtime.stop()
})
