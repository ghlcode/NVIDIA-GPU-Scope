import { assert, test } from 'orca/testing'
import type { RemoteSample } from './remote'
import { parseServers, ServerMonitor } from './servers'

test('accepts SSH aliases and explicit destinations and reports invalid lines', () => {
  const { hosts, errors } = parseServers([
    'gpu-lab',
    '',
    'Training = ubuntu@192.0.2.10:2222',
    'IPv6 = admin@[2001:db8::1]:2200',
    'Invalid = -oProxyCommand=some-command',
    'ubuntu@host:65536',
    'Duplicate = gpu-lab'
  ].join('\r\n'))
  assert.deepEqual([...hosts.values()].map(({ name, connection }) => [name, connection]), [
    ['gpu-lab', { alias: 'gpu-lab', user: undefined, port: undefined }],
    ['Training', { alias: '192.0.2.10', user: 'ubuntu', port: 2222 }],
    ['IPv6', { alias: '2001:db8::1', user: 'admin', port: 2200 }]
  ])
  assert.deepEqual(errors.map((error) => error.slice(0, 7)), ['Line 5:', 'Line 6:', 'Line 7:'])
})

test('samples hosts independently, keeps last readings after disconnect, and stops removed hosts', async () => {
  const stopped: string[] = []
  const created: string[] = []
  let rejectSlow!: (error: Error) => void
  let cpuDisconnected = false
  let now = 6000
  const sample: RemoteSample = {
    gpus: [],
    gpuError: 'nvidia-smi was not found',
    system: {
      cpuUsagePercent: 25, cpuCoreCount: 8, memoryUsedBytes: 1024,
      memoryTotalBytes: 4096, memoryUsagePercent: 25
    }
  }
  const monitor = new ServerMonitor(({ alias }) => {
    created.push(alias)
    return {
      sample: async () => {
        if (alias === 'slow') return new Promise((_resolve, reject) => { rejectSlow = reject })
        if (cpuDisconnected) throw new Error('SSH disconnected')
        return sample
      },
      stop: () => { stopped.push(alias) }
    }
  }, () => now)
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

  try {
    monitor.configure({ monitoredServers: 'slow\ncpu', refreshInterval: 10000 })
    await flush()
    const [slow, cpu] = monitor.snapshot().hosts
    assert.equal(slow.status, 'connecting')
    assert.equal(cpu.status, 'online')
    assert.deepEqual(cpu.system, sample.system)
    assert.equal(cpu.gpuError, sample.gpuError)

    rejectSlow(new Error('SSH timed out'))
    cpuDisconnected = true
    monitor.refresh(true)
    await flush()
    const failed = monitor.snapshot().hosts[1]
    assert.equal(failed.status, 'unavailable')
    assert.equal(failed.lastSampleAt, 6000)
    assert.deepEqual(failed.system, sample.system)

    now += 100
    monitor.refresh()
    assert.deepEqual(created, ['slow', 'cpu'])
    cpuDisconnected = false
    monitor.configure({ monitoredServers: 'Renamed = cpu', refreshInterval: 10000 })
    monitor.refresh(true)
    await flush()
    const [recovered] = monitor.snapshot().hosts
    assert.equal(monitor.snapshot().hosts.length, 1)
    assert.equal(recovered.status, 'online')
    assert.equal(recovered.name, 'Renamed')
    assert.equal(recovered.connectionError, undefined)
    assert.deepEqual(created, ['slow', 'cpu', 'cpu'])
  } finally {
    monitor.dispose()
  }
  assert.deepEqual(stopped.sort(), ['cpu', 'cpu', 'slow'])
})
