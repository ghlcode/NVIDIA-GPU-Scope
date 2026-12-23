// Runs the worker's activate(orca) over a mock host, plus the nvidia-smi parser/service logic.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildChildEnv,
  NvidiaProvider,
  parseCsv,
  type CommandOutcome,
  type CommandRunner
} from './nvidia'
import { GpuService, parseSettings } from './service'
import { ServerMonitor } from './servers'
import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'
import * as main from './worker'

const system: SystemStats = {
  cpuUsagePercent: 12,
  cpuCoreCount: 4,
  memoryUsedBytes: 4 * 1024 ** 3,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsagePercent: 25
}

function outcome(partial: Partial<CommandOutcome>): CommandOutcome {
  return {
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    ...partial
  }
}

test('answers gpu.snapshot through the worker protocol', async () => {
  const expected: GpuScopeSnapshot = {
    gpus: [],
    system,
    refreshIntervalMs: 1000,
    timestamp: 1765862400000
  }
  const module = {
    default: (orca: OrcaWorkerApi) =>
      main.activateWith(orca, { snapshot: async () => expected })
  }
  const host = mockHost({
    results: { 'statusBar.update': { ok: true } }
  })
  const worker = await mountWorker(module, { host })
  assert.deepEqual(await worker.request('gpu.snapshot', { force: false }), expected)
  assert.equal(host.callsOf('statusBar.update').length, 1)
  await worker.command('nvidia-gpu-scope.refresh')
  assert.equal(host.callsOf('statusBar.update').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('status bar command opens the live details panel independently of sampling', async () => {
  const calls: string[][] = []
  const source = { snapshot: async () => ({ gpus: [], refreshIntervalMs: 1000, timestamp: 42 }) }
  const module = {
    default: (orca: OrcaWorkerApi) =>
      main.activateWith(orca, source, undefined, async (args) => {
        calls.push([...args])
        return {
          plugins: [
            { pluginKey: 'example.other', status: 'running', panels: [] },
            { pluginKey: 'example.nvidia-gpu-scope', status: 'running', panels: [{ id: 'nvidia-gpu-scope' }] }
          ]
        }
      })
  }
  const worker = await mountWorker(module, {
    host: mockHost({ results: { 'statusBar.update': { ok: true } } })
  })
  try {
    await worker.command('nvidia-gpu-scope.open')
    assert.equal(worker.posts[0].event, 'gpu.details')
    const first = await worker.request('gpu.snapshot', {})
    assert.equal(first.detailsRequest, worker.posts[0].payload)
    const next = await worker.request('gpu.snapshot', {})
    assert.equal(next.detailsRequest, undefined)
    assert.deepEqual(calls, [
      ['plugin', 'list'],
      ['plugin', 'open', 'example.nvidia-gpu-scope', '--panel', 'nvidia-gpu-scope']
    ])
  } finally {
    await worker.deactivate()
  }
})

test('returns configured server health alongside the focused workspace snapshot', async () => {
  const servers = new ServerMonitor(() => ({
    sample: async () => ({ gpus: [], system }),
    stop: () => {}
  }))
  servers.configure({ monitoredServers: 'Build = ci@192.0.2.15:2200' })
  const primary: GpuScopeSnapshot = {
    gpus: [], system, refreshIntervalMs: 1000, timestamp: 42,
    source: { kind: 'local', label: 'Local host' }
  }
  const module = {
    default: (orca: OrcaWorkerApi) =>
      main.activateWith(orca, { snapshot: async () => primary }, servers),
    deactivate: () => { servers.dispose(); main.deactivate() }
  }
  const worker = await mountWorker(module, {
    host: mockHost({ results: { 'statusBar.update': { ok: true } } })
  })
  try {
    const current = await worker.request('gpu.snapshot', { force: true })
    assert.deepEqual(current.source, primary.source)
    assert.equal(current.servers?.hosts[0].name, 'Build')
    assert.equal(current.servers?.hosts[0].status, 'online')
    assert.deepEqual(current.servers?.hosts[0].system, system)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('clicking Local host in an SSH workspace includes the local readings without polling twice', async () => {
  const servers = new ServerMonitor()
  servers.configure({})
  const remote: GpuScopeSnapshot = {
    source: { kind: 'remote', label: 'Remote lab', alias: 'lab' },
    gpus: [], error: undefined, refreshIntervalMs: 1000, timestamp: 42
  }
  let samples = 0
  const local = { snapshot: async () => {
    samples++
    return { gpus: [], system, refreshIntervalMs: 1000, timestamp: 42 }
  } }
  const worker = await mountWorker({
    default: (orca: OrcaWorkerApi) =>
      main.activateWith(orca, { snapshot: async () => remote }, servers, undefined, local),
    deactivate: () => { servers.dispose(); main.deactivate() }
  }, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  try {
    const response = await worker.request('gpu.snapshot', {})
    assert.deepEqual(response.source, remote.source)
    assert.equal('error' in response, false)
    assert.equal(response.servers?.hosts[0].id, 'local')
    assert.deepEqual(response.servers?.hosts[0].system, system)
    const next = await worker.request('gpu.snapshot', {})
    assert.equal(next.servers?.hosts.length, 1)
    assert.equal(samples, 1)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('parses nvidia-smi CSV with quoted commas and numeric fallbacks', () => {
  assert.deepEqual(parseCsv('1, "RTX, Pro", 45\n'), [['1', 'RTX, Pro', '45']])
  assert.deepEqual(parseCsv('0,"a""b",N/A'), [['0', 'a"b', 'N/A']])
})

test('NvidiaProvider queries full metrics', async () => {
  const calls: string[][] = []
  const runner: CommandRunner = async (_config, args) => {
    calls.push([...args])
    return outcome({
      stdout:
        '0, GPU-aaa, NVIDIA GeForce RTX 3060, 45, 2048, 12288, 54, 60.5, 115.0, 1800, 7000, 566.36\n'
    })
  }

  const provider = new NvidiaProvider(runner)
  const gpus = await provider.getGpus({ executable: 'nvidia-smi', timeoutMs: 15000 })

  assert.equal(gpus.length, 1)
  assert.deepEqual(gpus[0], {
    index: 0,
    uuid: 'GPU-aaa',
    name: 'NVIDIA GeForce RTX 3060',
    utilization: 45,
    memoryUsedMiB: 2048,
    memoryTotalMiB: 12288,
    temperature: 54,
    powerDraw: 60.5,
    powerLimit: 115,
    coreClock: 1800,
    memoryClock: 7000,
    driverVersion: '566.36',
    processes: []
  })
  assert.equal(calls.length, 1)
  assert.ok(calls[0][0].includes('power.draw'))
})

test('NvidiaProvider falls back to basic fields when optional ones are rejected', async () => {
  const calls: string[][] = []
  const runner: CommandRunner = async (_config, args) => {
    calls.push([...args])
    if (args[0].startsWith('--query-gpu=') && args[0].includes('power.draw')) {
      return outcome({
        code: 1,
        stdout: 'Field "power.draw" is not a valid field to query.'
      })
    }
    return outcome({
      stdout: '0, GPU-basic, NVIDIA GPU, 10, 1024, 8192\n'
    })
  }

  const provider = new NvidiaProvider(runner)
  const gpus = await provider.getGpus({ executable: 'nvidia-smi', timeoutMs: 15000 })

  assert.equal(gpus.length, 1)
  assert.equal(gpus[0].uuid, 'GPU-basic')
  assert.equal(gpus[0].utilization, 10)
  assert.equal(gpus[0].temperature, undefined)
  assert.deepEqual(gpus[0].processes, [])
  // The working basic field list is reused on the next query.
  await provider.getGpus({ executable: 'nvidia-smi', timeoutMs: 15000 })
  assert.ok(!calls[2][0].includes('power.draw'))
})

test('NvidiaProvider reports the real nvidia-smi failure detail', async () => {
  const runner: CommandRunner = async () =>
    outcome({ code: 6, stdout: 'No devices were found' })

  const provider = new NvidiaProvider(runner)
  await assert.rejects(
    () => provider.getGpus({ executable: 'nvidia-smi', timeoutMs: 15000 }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      return (
        message.includes('full query failed: exit code 6: No devices were found') &&
        message.includes('basic query failed') &&
        message.includes('nvidia-smi cannot see a GPU on this host')
      )
    }
  )
})

test('buildChildEnv restores ProgramFiles stripped by the Orca worker', () => {
  const env = buildChildEnv('win32', {
    PATH: 'C:\\Windows\\system32',
    SystemRoot: 'D:\\Windows'
  })
  assert.equal(env.ProgramFiles, 'C:\\Program Files')
  assert.equal(env.ProgramW6432, 'C:\\Program Files')
  assert.equal(env['ProgramFiles(x86)'], 'C:\\Program Files (x86)')
  assert.equal(env.SystemRoot, 'D:\\Windows')
  assert.equal(env.windir, 'D:\\Windows')
  assert.equal(env.ProgramData, 'C:\\ProgramData')

  const custom = buildChildEnv('win32', {
    programfiles: 'E:\\Apps',
    SystemDrive: 'E:'
  })
  assert.equal(custom.programfiles, 'E:\\Apps')
  assert.equal(custom.ProgramFiles, undefined)
  assert.equal(custom.ProgramData, 'E:\\ProgramData')

  const posix = buildChildEnv('linux', { PATH: '/usr/bin' })
  assert.deepEqual(posix, { PATH: '/usr/bin' })
})

test('parseSettings applies defaults and clamps ranges', () => {
  assert.deepEqual(parseSettings({}), {
    executable: 'nvidia-smi',
    remoteExecutable: 'nvidia-smi',
    timeoutMs: 15000,
    refreshIntervalMs: 1000
  })
  assert.deepEqual(
    parseSettings({
      nvidiaSmiPath: '  C:/tools/nvidia-smi.exe  ',
      remoteNvidiaSmiPath: '  /opt/nvidia/bin/nvidia-smi ',
      queryTimeout: 999999,
      refreshInterval: 100
    }),
    {
      executable: 'C:/tools/nvidia-smi.exe',
      remoteExecutable: '/opt/nvidia/bin/nvidia-smi',
      timeoutMs: 60000,
      refreshIntervalMs: 500
    }
  )
})

test('GpuService keeps last good metrics after a provider error', async () => {
  const gpu: GpuInfo = {
    index: 0,
    uuid: 'GPU-a',
    name: 'Test GPU',
    utilization: 20,
    memoryUsedMiB: 1024,
    memoryTotalMiB: 8192,
    processes: []
  }
  let shouldFail = false
  let seenTimeout = 0
  const service = new GpuService({
    provider: {
      async getGpus(config) {
        seenTimeout = config.timeoutMs
        if (shouldFail) throw new Error('driver not responding')
        return [gpu]
      }
    },
    system: { sample: () => system },
    readSettings: async () => ({ queryTimeout: 2500, refreshInterval: 1500 }),
    now: () => 42
  })

  const first = await service.snapshot()
  assert.equal(seenTimeout, 2500)
  assert.equal(first.gpus.length, 1)
  assert.equal(first.error, undefined)
  assert.equal(first.refreshIntervalMs, 1500)
  assert.equal(first.timestamp, 42)

  shouldFail = true
  const second = await service.snapshot()
  assert.equal(second.gpus.length, 1)
  assert.equal(second.error, 'driver not responding')
  assert.deepEqual(second.system, system)
})
