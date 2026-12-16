export interface GpuProcess {
  pid: number;
  name: string;
  memoryUsedMiB?: number;
}

export interface GpuInfo {
  index: number;
  uuid: string;
  name: string;
  utilization: number;
  memoryUsedMiB: number;
  memoryTotalMiB: number;
  temperature?: number;
  powerDraw?: number;
  powerLimit?: number;
  coreClock?: number;
  memoryClock?: number;
  driverVersion?: string;
  processes: GpuProcess[];
}

export interface SystemStats {
  cpuUsagePercent: number;
  cpuCoreCount: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  memoryUsagePercent: number;
}

export interface ScopeSource {
  kind: 'local' | 'remote';
  label: string;
  alias?: string;
  path?: string;
  hostId?: string;
  workspaceId?: string;
  workspaceName?: string;
}

export interface GpuScopeSnapshot {
  gpus: GpuInfo[];
  system?: SystemStats;
  error?: string;
  refreshIntervalMs: number;
  timestamp: number;
  source?: ScopeSource;
}
