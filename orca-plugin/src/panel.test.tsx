// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'

const system: SystemStats = {
  cpuUsagePercent: 25,
  cpuCoreCount: 8,
  memoryUsedBytes: 8 * 1024 ** 3,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsagePercent: 50
}

function gpu(overrides: Partial<GpuInfo> & { uuid: string }): GpuInfo {
  return {
    index: 0,
    name: 'NVIDIA GeForce RTX 3060',
    utilization: 55,
    memoryUsedMiB: 2048,
    memoryTotalMiB: 12288,
    temperature: 54,
    powerDraw: 60,
    powerLimit: 115,
    processes: [],
    ...overrides
  }
}

function snapshot(
  gpus: GpuInfo[],
  error?: string
): GpuScopeSnapshot {
  const value: GpuScopeSnapshot = {
    gpus,
    system,
    refreshIntervalMs: 1000,
    timestamp: 1765862400000
  }
  if (error) value.error = error
  return value
}

test('renders host and GPU metrics from the worker', async () => {
  const host = mockHost({
    requests: { 'gpu.snapshot': snapshot([gpu({ uuid: 'GPU-a' })]) }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'RTX 3060' }))
  assert.ok(view.find({ text: /55%/ }))
  assert.ok(view.find({ text: '2.0/12 GiB' }))
  assert.ok(view.find({ text: '54°C' }))
  assert.ok(view.find({ text: '60/115 W' }))
  assert.ok(view.find({ text: /8 cores/ }))
  assert.ok(view.find({ text: '8.0/16 GB' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('status bar toggles full readings on an already visible panel and handles late delivery', async () => {
  const primary = snapshot([gpu({ uuid: 'GPU-a', coreClock: 1425, memoryClock: 7000, driverVersion: '566.36' })])
  const host = mockHost({
    requests: { 'gpu.snapshot': {
      ...primary,
      detailsRequest: 1,
      servers: {
        configErrors: [],
        hosts: [{
          id: 'lab', name: 'Lab', address: 'lab', status: 'online',
          gpus: [gpu({ uuid: 'GPU-b', driverVersion: '570.01' })]
        }]
      }
    } }
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: 'GPU details' }))
    assert.ok(view.find({ text: '1425 MHz · 7000 MHz' }))
    assert.ok(view.find({ text: '570.01' }))
    await view.post('gpu.details', 1)
    assert.ok(view.find({ text: '566.36' }))
    await view.post('gpu.details', 2)
    assert.equal(view.find({ text: '566.36' }), null)
    await view.post('gpu.details', 3)
    assert.ok(view.find({ text: '566.36' }))
    await view.press({ label: 'Show compact view' })
    assert.ok(view.find({ text: 'GPU Scope' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('pins a GPU to the top and unpins it', async () => {
  const host = mockHost({
    requests: {
      'gpu.snapshot': snapshot([
        gpu({ uuid: 'GPU-a', index: 0, name: 'Primary GPU' }),
        gpu({ uuid: 'GPU-b', index: 1, name: 'Secondary GPU' })
      ])
    }
  })
  const view = await mount(panel, { host })

  const initialTree = JSON.stringify(view.tree())
  assert.ok(initialTree.indexOf('Primary GPU') < initialTree.indexOf('Secondary GPU'))

  await view.press({ label: 'Pin GPU 1 to top' })
  assert.equal(view.persisted.plugin.pinnedGpuUuid, 'GPU-b')
  const pinnedTree = JSON.stringify(view.tree())
  assert.ok(pinnedTree.indexOf('Secondary GPU') < pinnedTree.indexOf('Primary GPU'))

  await view.press({ label: 'Unpin GPU 1' })
  assert.equal(view.persisted.plugin.pinnedGpuUuid, null)
  const restoredTree = JSON.stringify(view.tree())
  assert.ok(restoredTree.indexOf('Primary GPU') < restoredTree.indexOf('Secondary GPU'))

  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows nvidia-smi errors while keeping the last GPU readings', async () => {
  const host = mockHost({
    requests: {
      'gpu.snapshot': snapshot([gpu({ uuid: 'GPU-a' })], 'timed out after 15000 ms')
    }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /Refresh error/ }))
  assert.ok(view.find({ text: 'timed out after 15000 ms' }))
  assert.ok(view.find({ text: 'RTX 3060' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an empty state when no GPU is detected', async () => {
  const host = mockHost({
    requests: { 'gpu.snapshot': snapshot([]) }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /No NVIDIA GPU detected/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('refresh button asks the worker again', async () => {
  let requests = 0
  const host = mockHost({
    requests: {
      'gpu.snapshot': () => {
        requests += 1
        return snapshot([gpu({ uuid: 'GPU-a' })])
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(requests, 1)

  await view.press({ label: 'Refresh GPU metrics' })
  assert.equal(requests, 2)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the remote host label for a remote workspace', async () => {
  const remote = {
    ...snapshot([gpu({ uuid: 'GPU-r', name: 'NVIDIA GeForce RTX 4090' })]),
    source: {
      kind: 'remote' as const,
      label: 'Remote 22222 · demo',
      alias: '22222',
      path: '/home/ubuntu/project/demo',
      workspaceName: 'demo'
    }
  }
  const host = mockHost({
    requests: { 'gpu.snapshot': remote }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: 'Remote 22222 · demo' }))
  assert.ok(view.find({ text: 'RTX 4090' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
