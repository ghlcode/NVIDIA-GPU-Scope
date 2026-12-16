import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { ScopeMonitor } from './monitor'
import { buildRemoteScript, buildSshArgs, parseRemoteLines } from './remote'
import {
  matchSshAlias,
  orcaCliCandidates,
  parseSshHostname,
  resolveWorkspaceTarget,
  type CliRunner,
  type CommandTextRunner
} from './targets'
import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'

function fakeHost(
  results: Record<string, unknown>
): OrcaWorkerApi['host'] {
  return {
    call: async (method: string) => {
      if (!(method in results)) throw new Error(`unexpected host call ${method}`)
      const value = results[method]
      return typeof value === 'function' ? (value as () => unknown)() : value
    },
    has: () => true
  } as unknown as OrcaWorkerApi['host']
}

function gpu(uuid: string, name: string): GpuInfo {
  return {
    index: 0,
    uuid,
    name,
    utilization: 50,
    memoryUsedMiB: 1024,
    memoryTotalMiB: 8192,
    temperature: 60,
    powerDraw: 100,
    powerLimit: 200,
    processes: []
  }
}

const localSystem: SystemStats = {
  cpuUsagePercent: 10,
  cpuCoreCount: 8,
  memoryUsedBytes: 4 * 1024 ** 3,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsagePercent: 25
}

const remoteSystem: SystemStats = {
  cpuUsagePercent: 35,
  cpuCoreCount: 32,
  memoryUsedBytes: 20 * 1024 ** 3,
  memoryTotalBytes: 64 * 1024 ** 3,
  memoryUsagePercent: 31.25
}

test('parseRemoteLines parses full and basic GPU rows plus system stats', () => {
  const sample = parseRemoteLines([
    'S:23.5 32 12632064000 34359738368 36.8',
    'R:0, GPU-r1, NVIDIA GeForce RTX 4090, 88, 18432, 24576, 76, 312, 450, 2500, 10500, 566.36',
    'B:1, GPU-r2, NVIDIA T4, 12, 512, 15360',
    'END'
  ])

  assert.equal(sample.gpus.length, 2)
  assert.deepEqual(sample.gpus[0], {
    index: 0,
    uuid: 'GPU-r1',
    name: 'NVIDIA GeForce RTX 4090',
    utilization: 88,
    memoryUsedMiB: 18432,
    memoryTotalMiB: 24576,
    temperature: 76,
    powerDraw: 312,
    powerLimit: 450,
    coreClock: 2500,
    memoryClock: 10500,
    driverVersion: '566.36',
    processes: []
  })
  assert.equal(sample.gpus[1].uuid, 'GPU-r2')
  assert.equal(sample.gpus[1].utilization, 12)
  assert.equal(sample.gpus[1].temperature, undefined)
  assert.deepEqual(sample.system, {
    cpuUsagePercent: 23.5,
    cpuCoreCount: 32,
    memoryUsedBytes: 12632064000,
    memoryTotalBytes: 34359738368,
    memoryUsagePercent: 36.8
  })
})

test('parseRemoteLines reports nvidia-smi driver errors with a hint', () => {
  assert.throws(
    () =>
      parseRemoteLines([
        'ERR:Failed to initialize NVML: Unknown Error',
        'S:0 0 0 0 0',
        'END'
      ]),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      return (
        message.includes('Failed to initialize NVML: Unknown Error') &&
        message.includes('NVIDIA driver on the remote host did not respond')
      )
    }
  )
  assert.throws(
    () => parseRemoteLines(['S:0 0 0 0 0', 'END']),
    /no GPUs on the remote host/
  )
})

test('buildRemoteScript quotes the workspace path and nvidia-smi command', () => {
  const script = buildRemoteScript("/home/user/it's project", "nvidia-smi -i 0")
  assert.ok(script.includes("test -d '/home/user/it'\\''s project' || exit 23"))
  assert.ok(script.includes("SMI='nvidia-smi -i 0'"))
  assert.ok(script.includes('while IFS= read -r _request; do'))
  assert.ok(script.includes("printf 'END\\n'"))

  const args = buildSshArgs('26700', script)
  assert.equal(args[0], '-T')
  assert.ok(args.includes('-oBatchMode=yes'))
  assert.ok(args.includes('-oStrictHostKeyChecking=yes'))
  assert.equal(args[args.length - 2], '26700')
  assert.ok(args[args.length - 1].startsWith("sh -c '"))
})

test('matchSshAlias requires a unique valid OpenSSH alias', () => {
  assert.equal(
    matchSshAlias(
      [
        { kind: 'local', id: 'local', name: 'this machine' },
        { kind: 'ssh', id: 'ssh-1', name: '26700' }
      ],
      'ssh-1'
    ),
    '26700'
  )
  assert.throws(
    () => matchSshAlias([{ kind: 'ssh', id: 'ssh-1', name: 'bad name' }], 'ssh-1'),
    /unique Orca SSH target alias/
  )
  assert.throws(
    () =>
      matchSshAlias(
        [
          { kind: 'ssh', id: 'ssh-1', name: '26700' },
          { kind: 'ssh', id: 'ssh-2', name: '26700' }
        ],
        'ssh-1'
      ),
    /unique Orca SSH target alias/
  )
  assert.throws(() => matchSshAlias([], 'ssh-1'), /unique Orca SSH target alias/)
  assert.equal(
    parseSshHostname('user ubuntu\nhostname 10.75.113.232\nport 26700\n'),
    '10.75.113.232'
  )
})

test('orcaCliCandidates picks per-OS Orca CLI names', () => {
  assert.deepEqual(
    orcaCliCandidates(
      'win32',
      'C:\\Apps\\Orca\\Orca.exe',
      {},
      (path) => path.endsWith('orca.exe')
    ),
    ['C:\\Apps\\Orca\\resources\\bin\\orca.exe']
  )
  assert.deepEqual(
    orcaCliCandidates('win32', 'C:\\node\\node.exe', {}, () => false),
    ['orca.exe', 'orca']
  )
  assert.deepEqual(
    orcaCliCandidates('linux', '/usr/bin/node', {}, () => false),
    ['orca', 'orca-ide']
  )
  assert.deepEqual(
    orcaCliCandidates('darwin', '/usr/local/bin/node', {}, () => false),
    ['orca']
  )
  assert.deepEqual(
    orcaCliCandidates(
      'linux',
      '/usr/bin/node',
      { ORCA_CLI_COMMAND: '/opt/orca/bin/orca' },
      () => false
    ),
    ['/opt/orca/bin/orca']
  )
})

test('resolveWorkspaceTarget treats local workspaces as local', async () => {
  const host = fakeHost({
    'workspace.list': {
      workspaces: [{ id: 'w-local', hostId: 'local', path: 'D:/repo' }]
    }
  })
  const cli: CliRunner = async () => {
    throw new Error('CLI should not be called')
  }
  const command: CommandTextRunner = async () => {
    throw new Error('ssh should not be called')
  }
  assert.deepEqual(
    await resolveWorkspaceTarget(host, 'w-local', undefined, {
      runCli: cli,
      runCommand: command
    }),
    { kind: 'local' }
  )
  assert.deepEqual(
    await resolveWorkspaceTarget(host, '', undefined, {
      runCli: cli,
      runCommand: command
    }),
    { kind: 'local' }
  )
})

test('resolveWorkspaceTarget resolves an SSH workspace target alias', async () => {
  const host = fakeHost({
    'workspace.list': {
      workspaces: [
        { id: 'w-ssh', hostId: 'ssh:ssh-target-1', path: '/home/ubuntu/proj' }
      ]
    }
  })
  const cli: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return {
        hosts: [
          { kind: 'ssh', id: 'ssh-target-1', name: 'gpu-box' }
        ]
      }
    }
    throw new Error(`unexpected CLI ${args.join(' ')}`)
  }
  const commands: string[][] = []
  const runCommand: CommandTextRunner = async (file, args) => {
    commands.push([file, ...args])
    return 'user ubuntu\nhostname 10.0.0.5\nport 22\n'
  }

  const target = await resolveWorkspaceTarget(host, 'w-ssh', undefined, {
    runCli: cli,
    runCommand
  })
  assert.deepEqual(target, {
    kind: 'remote',
    alias: 'gpu-box',
    path: '/home/ubuntu/proj',
    hostId: 'ssh:ssh-target-1'
  })
  assert.deepEqual(commands, [['ssh', '-G', '-T', 'gpu-box']])
})

test('resolveWorkspaceTarget finds a paired Orca server workspace over its SSH deployment', async () => {
  const host = fakeHost({ 'workspace.list': { workspaces: [] } })
  const workspaceId = 'repo-1::/home/ubuntu/project/impro'
  const cli: CliRunner = async (args) => {
    if (args[0] === 'environment' && args[1] === 'list') {
      return {
        environments: [
          {
            id: 'env-1',
            runtimeId: 'rt-1',
            orcadDeployment: { sshTargetId: 'ssh-target-1' }
          },
          { id: 'env-2', runtimeId: 'rt-2' }
        ]
      }
    }
    if (args[0] === 'worktree' && args[1] === 'list') {
      if (args.includes('env-1')) {
        return {
          worktrees: [
            {
              id: workspaceId,
              hostId: 'local',
              path: '/home/ubuntu/project/impro',
              identity: { key: 'wt2:local:abc' }
            }
          ]
        }
      }
      return { worktrees: [] }
    }
    if (args[0] === 'host' && args[1] === 'list') {
      return { hosts: [{ kind: 'ssh', id: 'ssh-target-1', name: '26700' }] }
    }
    throw new Error(`unexpected CLI ${args.join(' ')}`)
  }

  const target = await resolveWorkspaceTarget(host, workspaceId, undefined, {
    runCli: cli,
    runCommand: async () => 'user ubuntu\nhostname 10.75.113.232\nport 26700\n'
  })
  assert.deepEqual(target, {
    kind: 'remote',
    alias: '26700',
    path: '/home/ubuntu/project/impro',
    hostId: 'ssh:ssh-target-1'
  })
})

test('resolveWorkspaceTarget rejects unknown or misconfigured remote hosts', async () => {
  const notFoundHost = fakeHost({ 'workspace.list': { workspaces: [] } })
  await assert.rejects(
    () =>
      resolveWorkspaceTarget(notFoundHost, 'missing::/srv/x', undefined, {
        runCli: async (args) => {
          if (args[0] === 'environment') return { environments: [] }
          return { hosts: [] }
        },
        runCommand: async () => ''
      }),
    /Could not find this workspace on a reachable host/
  )

  const sshHost = fakeHost({
    'workspace.list': {
      workspaces: [
        { id: 'w-ssh', hostId: 'ssh:ssh-target-1', path: '/home/ubuntu/proj' }
      ]
    }
  })
  await assert.rejects(
    () =>
      resolveWorkspaceTarget(sshHost, 'w-ssh', undefined, {
        runCli: async () => ({
          hosts: [{ kind: 'ssh', id: 'ssh-target-1', name: '26700' }]
        }),
        runCommand: async () => 'hostname 26700\n'
      }),
    /does not map to a distinct HostName/
  )
  await assert.rejects(
    () =>
      resolveWorkspaceTarget(sshHost, 'w-ssh', undefined, {
        runCli: async () => ({
          hosts: [{ kind: 'ssh', id: 'ssh-target-1', name: '26700' }]
        }),
        runCommand: async () => {
          throw new Error('ssh missing')
        }
      }),
    /Check ~\/\.ssh\/config/
  )
})

class FakeSampler {
  stopped = false
  calls = 0
  fail = false
  constructor(
    readonly target: { alias: string; path: string },
    readonly smiCommand: string,
    readonly timeoutMs: number
  ) {}

  async sample() {
    this.calls += 1
    if (this.fail) throw new Error('ssh connection failed')
    return {
      gpus: [gpu('GPU-remote', 'Remote RTX 4090')],
      system: remoteSystem
    }
  }

  stop() {
    this.stopped = true
  }
}

test('ScopeMonitor follows workspace switches between local and remote hosts', async () => {
  let context: { workspaceId?: string; displayName?: string } | null = {
    workspaceId: 'w-local',
    displayName: 'local-repo'
  }
  let spyNow = 1000
  const samplers: FakeSampler[] = []
  const localSnapshot: GpuScopeSnapshot = {
    gpus: [gpu('GPU-local', 'Local RTX 3060')],
    system: localSystem,
    refreshIntervalMs: 1000,
    timestamp: 1
  }
  const monitor = new ScopeMonitor({
    host: fakeHost({
      'workspace.readContext': () => context
    }),
    readSettings: async () => ({
      refreshInterval: 1000,
      queryTimeout: 5000,
      remoteNvidiaSmiPath: '/usr/bin/nvidia-smi'
    }),
    localSnapshot: async () => localSnapshot,
    resolveTarget: async (_host, workspaceId) =>
      workspaceId === 'w-remote'
        ? {
            kind: 'remote' as const,
            alias: '26700',
            path: '/home/ubuntu/project/impro',
            hostId: 'ssh:t1'
          }
        : { kind: 'local' as const },
    createSampler: (target, smiCommand, timeoutMs) => {
      const sampler = new FakeSampler(target, smiCommand, timeoutMs)
      samplers.push(sampler)
      return sampler
    },
    now: () => spyNow
  })

  const local = await monitor.snapshot()
  assert.equal(local.source?.kind, 'local')
  assert.equal(local.source?.label, 'Local host')
  assert.equal(local.gpus[0].uuid, 'GPU-local')
  assert.equal(samplers.length, 0)

  context = { workspaceId: 'w-remote', displayName: 'impro' }
  const remote = await monitor.snapshot()
  assert.equal(samplers.length, 1)
  assert.deepEqual(samplers[0].target, {
    alias: '26700',
    path: '/home/ubuntu/project/impro'
  })
  assert.equal(samplers[0].smiCommand, '/usr/bin/nvidia-smi')
  assert.equal(samplers[0].timeoutMs, 5000)
  assert.equal(remote.gpus[0].uuid, 'GPU-remote')
  assert.deepEqual(remote.system, remoteSystem)
  assert.equal(remote.source?.kind, 'remote')
  assert.equal(remote.source?.label, 'Remote 26700 · impro')
  assert.equal(remote.source?.alias, '26700')

  await monitor.snapshot()
  assert.equal(samplers.length, 1)
  assert.equal(samplers[0].calls, 2)

  samplers[0].fail = true
  const failed = await monitor.snapshot()
  assert.ok(samplers[0].stopped)
  assert.equal(failed.error, 'ssh connection failed')
  assert.equal(failed.gpus[0].uuid, 'GPU-remote')
  assert.equal(failed.source?.kind, 'remote')

  // Within the retry delay a poll does not open another SSH session.
  spyNow = 2000
  const backedOff = await monitor.snapshot()
  assert.equal(samplers.length, 1)
  assert.equal(backedOff.error, 'ssh connection failed')

  // Manual refresh bypasses the delay and reconnects immediately.
  const forced = await monitor.snapshot({ force: true })
  assert.equal(samplers.length, 2)
  assert.equal(samplers[1].fail, false)
  assert.equal(forced.error, undefined)
  assert.equal(forced.gpus[0].uuid, 'GPU-remote')

  // Switching back to a local workspace stops the remote session.
  context = { workspaceId: 'w-local', displayName: 'local-repo' }
  const backLocal = await monitor.snapshot()
  assert.ok(samplers[1].stopped)
  assert.equal(backLocal.source?.kind, 'local')
  assert.equal(backLocal.gpus[0].uuid, 'GPU-local')

  monitor.dispose()
})

test('ScopeMonitor reports workspace resolution errors and retries with backoff', async () => {
  let resolutionCalls = 0
  let spyNow = 5000
  const monitor = new ScopeMonitor({
    host: fakeHost({
      'workspace.readContext': () => ({ workspaceId: 'w-remote', displayName: 'impro' })
    }),
    readSettings: async () => ({}),
    localSnapshot: async () => ({
      gpus: [],
      system: localSystem,
      refreshIntervalMs: 1000,
      timestamp: 1
    }),
    resolveTarget: async () => {
      resolutionCalls += 1
      throw new Error('Could not find this workspace on a reachable host.')
    },
    createSampler: () => {
      throw new Error('sampler should not be created')
    },
    now: () => spyNow
  })

  const first = await monitor.snapshot()
  assert.equal(resolutionCalls, 1)
  assert.match(first.error ?? '', /Could not find this workspace/)
  assert.equal(first.gpus.length, 0)
  assert.equal(first.source, undefined)

  spyNow = 6000
  const second = await monitor.snapshot()
  assert.equal(resolutionCalls, 1)
  assert.match(second.error ?? '', /Could not find this workspace/)

  const forced = await monitor.snapshot({ force: true })
  assert.equal(resolutionCalls, 2)
  assert.match(forced.error ?? '', /Could not find this workspace/)
  monitor.dispose()
})
