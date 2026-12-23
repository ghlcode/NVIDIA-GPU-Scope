// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { GpuInfo, GpuProcess, GpuScopeSnapshot, ScopeSource, SystemStats } from './types'

export type { GpuInfo, GpuProcess, GpuScopeSnapshot, ScopeSource, SystemStats }

declare module 'orca' {
  interface PluginPanelEvents {
    'gpu.details': number
  }

  interface PluginRequests {
    /** Returns the latest GPU and host metrics, querying nvidia-smi as needed. */
    'gpu.snapshot': {
      input: { force?: boolean }
      output: GpuScopeSnapshot & { detailsRequest?: number }
    }
  }
}
