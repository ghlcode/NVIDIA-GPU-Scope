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
  servers?: ServerOverview;
  pin?: StatusPin | null;
}

export type StatusPin = { hostId: string; gpuUuid?: string }

export function shortGpuName(name: string): string {
  return name.replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+(?=(?:RTX|GTX)\s)/i, '')
}

export function workspaceHostId(source?: ScopeSource): string {
  return source?.kind === 'remote' && source.alias ? `ssh:${source.alias}` : 'local'
}

export interface ServerSnapshot {
  id: string;
  name: string;
  address: string;
  status: 'connecting' | 'online' | 'unavailable';
  gpus: GpuInfo[];
  system?: SystemStats;
  gpuError?: string;
  connectionError?: string;
  lastSampleAt?: number;
}

export interface ServerOverview {
  hosts: ServerSnapshot[];
  configErrors: string[];
}
