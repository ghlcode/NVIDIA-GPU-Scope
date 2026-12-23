// `orca plugin check` renders the panel once per scenario against stand-in worker answers.
import { defineCheck } from 'orca/testing'
import type { GpuInfo, GpuScopeSnapshot, SystemStats } from './types'

const host: SystemStats = {
  cpuUsagePercent: 23.4,
  cpuCoreCount: 16,
  memoryUsedBytes: 9.2 * 1024 ** 3,
  memoryTotalBytes: 32 * 1024 ** 3,
  memoryUsagePercent: 28.75
}

const rtx3060: GpuInfo = {
  index: 0,
  uuid: 'GPU-3060',
  name: 'NVIDIA GeForce RTX 3060',
  utilization: 45,
  memoryUsedMiB: 2048,
  memoryTotalMiB: 12288,
  temperature: 54,
  powerDraw: 60,
  powerLimit: 115,
  processes: []
}

const rtx4090: GpuInfo = {
  index: 1,
  uuid: 'GPU-4090',
  name: 'NVIDIA GeForce RTX 4090',
  utilization: 88,
  memoryUsedMiB: 18432,
  memoryTotalMiB: 24576,
  temperature: 76,
  powerDraw: 312,
  powerLimit: 450,
  processes: []
}

function snapshot(
  gpus: GpuInfo[],
  system: SystemStats,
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

export default defineCheck({
  'single GPU': {
    requests: { 'gpu.snapshot': snapshot([rtx3060], host) }
  },
  'dual GPUs': {
    requests: { 'gpu.snapshot': snapshot([rtx3060, rtx4090], host) }
  },
  'monitored servers': {
    requests: {
      'gpu.snapshot': {
        ...snapshot([rtx3060], host),
        source: { kind: 'local', label: 'Local host' },
        servers: {
          configErrors: [],
          hosts: [
            { id: 'lab', name: 'Training', address: 'ubuntu@192.0.2.10:2222', status: 'online', gpus: [rtx4090], system: host },
            { id: 'cpu', name: 'Build', address: 'build', status: 'online', gpus: [], system: host, gpuError: 'nvidia-smi was not found on the remote host.' },
            {
              id: 'failed', name: 'Backup', address: 'backup', status: 'unavailable',
              gpus: [], system: host, lastSampleAt: 1765862400000,
              connectionError: 'SSH connection timed out.'
            }
          ]
        }
      }
    }
  },
  'pinned GPU': {
    requests: { 'gpu.snapshot': snapshot([rtx3060, rtx4090], host) },
    persisted: { plugin: { pinnedGpuUuid: 'GPU-4090' } }
  },
  'no GPU': {
    requests: { 'gpu.snapshot': snapshot([], host) }
  },
  'nvidia-smi error': {
    requests: {
      'gpu.snapshot': snapshot(
        [],
        host,
        'nvidia-smi is not usable: spawn nvidia-smi ENOENT\nCheck the NVIDIA GPU Scope nvidiaSmiPath setting.'
      )
    }
  },
  'keeps last metrics after error': {
    requests: {
      'gpu.snapshot': snapshot(
        [rtx3060],
        host,
        'basic query failed: timed out after 15000 ms'
      )
    }
  },
  'remote SSH workspace': {
    requests: {
      'gpu.snapshot': {
        ...snapshot([rtx4090], {
          ...host,
          cpuUsagePercent: 41,
          cpuCoreCount: 32,
          memoryUsedBytes: 24 * 1024 ** 3,
          memoryTotalBytes: 64 * 1024 ** 3,
          memoryUsagePercent: 37.5
        }),
        source: {
          kind: 'remote' as const,
          label: 'Remote 22222 · demo',
          alias: '22222',
          path: '/home/ubuntu/project/demo',
          hostId: 'ssh:ssh-target',
          workspaceId: 'ws-remote',
          workspaceName: 'demo'
        }
      }
    }
  }
})
