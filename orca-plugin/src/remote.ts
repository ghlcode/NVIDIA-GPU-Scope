import { spawn } from 'node:child_process'
import { ALL_FIELDS, BASIC_FIELDS, buildChildEnv, gpuInfoFromRow, parseCsvRow } from './nvidia'
import type { GpuInfo, SystemStats } from './types'

export interface SshConnection {
  alias: string
  user?: string
  port?: number
}

export interface RemoteTarget extends SshConnection {
  path?: string
}

export interface RemoteSample {
  gpus: GpuInfo[]
  system?: SystemStats
  gpuError?: string
}

export interface RemoteSamplerLike {
  sample(): Promise<RemoteSample>
  stop(): void
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * POSIX sh loop run on the remote SSH host. It reads one request per line and
 * answers with prefixed lines:
 *   R:<full query row>  or  B:<basic fallback row>
 *   S:<cpu> <cores> <memUsed> <memTotal> <memPercent>
 *   ERR:<nvidia-smi output>  when GPU readings are unavailable
 *   END
 */
export function buildRemoteScript(path: string | undefined, smiCommand: string): string {
  const fullFields = ALL_FIELDS.join(',')
  const basicFields = BASIC_FIELDS.join(',')
  return [
    'export LC_ALL=C',
    ...(path ? [`test -d ${shellQuote(path)} || exit 23`] : []),
    `SMI=${shellQuote(smiCommand)}`,
    'collect_gpus() {',
    '  if ! command -v "$SMI" >/dev/null 2>&1 && [ ! -x "$SMI" ]; then',
    "    printf 'ERR:nvidia-smi was not found on the remote host.\\n'",
    '    return',
    '  fi',
    `  out=$("$SMI" "--query-gpu=${fullFields}" "--format=csv,noheader,nounits" 2>&1)`,
    '  rc=$?',
    '  if [ "$rc" -eq 0 ] && [ -n "$out" ]; then',
    "    printf '%s\\n' \"$out\" | sed 's/^/R:/'",
    '  else',
    `    out2=$("$SMI" "--query-gpu=${basicFields}" "--format=csv,noheader,nounits" 2>&1)`,
    '    rc2=$?',
    '    if [ "$rc2" -eq 0 ] && [ -n "$out2" ]; then',
    "      printf '%s\\n' \"$out2\" | sed 's/^/B:/'",
    '    else',
    '      if [ "$rc2" -eq 0 ] && [ -z "$out2" ]; then',
    "        printf 'no GPUs reported (exit code 0, empty output)\\n' | sed 's/^/ERR:/'",
    '      else',
    '        src="$out2"',
    '        [ -n "$src" ] || src="$out"',
    "        printf '%s\\n' \"$src\" | sed 's/^/ERR:/'",
    '      fi',
    '    fi',
    '  fi',
    '}',
    'prev_idle=',
    'prev_total=',
    'while IFS= read -r _request; do',
    '  collect_gpus',
    '  if [ -r /proc/stat ]; then',
    "    stat=$(awk '/^cpu /{idle=$5; total=0; for(i=2;i<=NF;i++) total+=$i; print idle, total}' /proc/stat 2>/dev/null)",
    '    set -- $stat',
    '    idle=${1:-0}',
    '    total=${2:-0}',
    "    cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null || echo 0)",
    "    mem=$(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{if(t>0){u=t-a; if(u<0)u=0; printf \"%.0f %.0f %.0f\", u*1024, t*1024, (u/t)*100} else printf \"0 0 0\"}' /proc/meminfo 2>/dev/null)",
    '    if [ -n "$prev_idle" ] && [ "$total" -gt "$prev_total" ]; then',
    "      cpu=$(awk -v ti=\"$total\" -v pi=\"$prev_total\" -v id=\"$idle\" -v pid=\"$prev_idle\" 'BEGIN{d=ti-pi; v=(1-(id-pid)/d)*100; if(v<0)v=0; if(v>100)v=100; printf \"%.1f\", v}')",
    '    else',
    '      cpu=0',
    '    fi',
    '    prev_idle=$idle',
    '    prev_total=$total',
    '    set -- $mem',
    "    printf 'S:%s %s %s %s %s\\n' \"$cpu\" \"$cores\" \"${1:-0}\" \"${2:-0}\" \"${3:-0}\"",
    '  else',
    "    printf 'S:0 0 0 0 0\\n'",
    '  fi',
    "  printf 'END\\n'",
    'done'
  ].join('\n')
}

export function buildSshArgs(connection: SshConnection, script: string): string[] {
  return [
    '-T',
    '-oBatchMode=yes',
    '-oClearAllForwardings=yes',
    '-oStrictHostKeyChecking=yes',
    '-oConnectTimeout=6',
    '-oServerAliveInterval=5',
    '-oServerAliveCountMax=2',
    '-oRemoteCommand=none',
    ...(connection.user ? ['-l', connection.user] : []),
    ...(connection.port ? ['-p', String(connection.port)] : []),
    '--',
    connection.alias,
    `sh -c ${shellQuote(script)}`
  ]
}

function remoteErrorText(errors: readonly string[]): string {
  const lines = [...new Set(errors.map((line) => line.trim()).filter(Boolean))]
  const detail = lines.join(' ').slice(0, 500)
  const lower = detail.toLowerCase()
  let hint: string | undefined

  if (lower.includes('nvidia-smi was not found')) {
    hint = 'Check the NVIDIA driver installation or the remoteNvidiaSmiPath setting.'
  } else if (
    lower.includes('failed to initialize nvml') ||
    lower.includes("couldn't find") ||
    lower.includes('failed to initialize') ||
    lower.includes("couldn't communicate") ||
    lower.includes('driver')
  ) {
    hint =
      'The NVIDIA driver on the remote host did not respond. Check that the driver is loaded and matches the GPU.'
  } else if (lower.includes('no devices were found')) {
    hint = 'nvidia-smi cannot see a GPU on the remote host.'
  } else if (lower.includes('insufficient permissions') || lower.includes('permission denied')) {
    hint = 'The remote user cannot access the GPU.'
  } else if (lower.includes('not a valid field')) {
    hint = 'The remote driver does not support every queried metric. Basic metrics were retried.'
  }

  return [
    `Remote nvidia-smi query failed: ${detail || 'unknown error'}`,
    hint
  ]
    .filter(Boolean)
    .join('\n')
}

function parseCount(value: string | undefined): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

export function parseRemoteLines(lines: readonly string[]): RemoteSample {
  const gpus: GpuInfo[] = []
  const errors: string[] = []
  let system: SystemStats | undefined

  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    if (line.startsWith('S:')) {
      const parts = line.slice(2).trim().split(/\s+/)
      const memoryTotalBytes = parseCount(parts[3])
      if (memoryTotalBytes > 0) {
        system = {
          cpuUsagePercent: Number(parts[0]) || 0,
          cpuCoreCount: parseCount(parts[1]),
          memoryUsedBytes: Number(parts[2]) || 0,
          memoryTotalBytes,
          memoryUsagePercent: Number(parts[4]) || 0
        }
      }
    } else if (line.startsWith('R:') || line.startsWith('B:')) {
      const fields = line.startsWith('R:') ? ALL_FIELDS : BASIC_FIELDS
      const output = line.slice(2).trim()
      const row = parseCsvRow(output)
      if (row.length === fields.length && /^\d+$/.test(row[0])) {
        gpus.push(gpuInfoFromRow(fields, row))
      } else if (output) {
        errors.push(output)
      }
    } else if (line.startsWith('ERR:')) {
      const message = line.slice(4).trim()
      if (message) errors.push(message)
    }
  }

  const sample: RemoteSample = { gpus }
  if (system) sample.system = system
  if (errors.length > 0) sample.gpuError = remoteErrorText(errors)
  else if (gpus.length === 0) sample.gpuError = 'nvidia-smi reported no GPUs on the remote host.'
  return sample
}

/**
 * Keeps one non-interactive SSH session open and requests one sample at a time.
 * Persistent shell variables on the remote side make CPU usage a delta between
 * samples, like the local SystemMonitor.
 */
export class RemoteSampler implements RemoteSamplerLike {
  private readonly child
  private readonly alias: string
  private readonly path?: string
  private readonly timeoutMs: number
  private buffer = ''
  private lines: string[] = []
  private stderr = ''
  private pending = false
  private pendingPromise?: Promise<RemoteSample>
  private resolvePending?: (sample: RemoteSample) => void
  private rejectPending?: (error: Error) => void
  private timer?: ReturnType<typeof setTimeout>
  private failure?: Error
  private stopped = false

  constructor(target: RemoteTarget, smiCommand: string, timeoutMs: number) {
    this.alias = target.alias
    this.path = target.path
    this.timeoutMs = timeoutMs
    const script = buildRemoteScript(target.path, smiCommand)
    this.child = spawn('ssh', buildSshArgs(target, script), {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildChildEnv()
    })

    this.child.stdout?.setEncoding('utf8')
    this.child.stderr?.setEncoding('utf8')
    this.child.stdout?.on('data', (chunk: string) => this.onStdout(chunk))
    this.child.stderr?.on('data', (chunk: string) => {
      if (this.stderr.length < 4000) this.stderr += chunk
    })
    this.child.stdin?.on('error', () => this.fail(new Error(this.exitMessage(1))))
    this.child.once('error', (error: { code?: string; message?: string }) => {
      if (this.stopped) return
      const message =
        error.code === 'ENOENT'
          ? 'The OpenSSH ssh executable was not found on the Orca host.'
          : `Could not start ssh: ${error.message ?? String(error)}`
      this.fail(new Error(message))
    })
    this.child.once('close', (code: number | null) => {
      if (this.stopped) return
      this.fail(new Error(this.exitMessage(code ?? 0)))
    })
  }

  sample(): Promise<RemoteSample> {
    if (this.failure) {
      return Promise.reject(this.failure)
    }
    if (this.stopped) {
      return Promise.reject(new Error('Remote GPU session is closed.'))
    }
    if (this.pending && this.pendingPromise) {
      return this.pendingPromise
    }

    this.pending = true
    this.lines = []
    this.pendingPromise = new Promise<RemoteSample>((resolve, reject) => {
      this.resolvePending = resolve
      this.rejectPending = reject
    })
    this.timer = setTimeout(() => {
      this.fail(new Error(`Remote GPU query timed out after ${this.timeoutMs} ms.`))
    }, this.timeoutMs)

    try {
      this.child.stdin?.write('sample\n')
    } catch {
      this.fail(new Error(this.exitMessage(1)))
    }
    return this.pendingPromise
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer !== undefined) clearTimeout(this.timer)
    const error = new Error('Remote GPU session stopped.')
    if (this.pending) this.rejectPending?.(error)
    this.pending = false
    try {
      this.child.stdin?.destroy()
    } catch {
      // already closed
    }
    if (!this.child.killed) {
      try {
        this.child.kill()
      } catch {
        // already exited
      }
    }
  }

  private onStdout(chunk: string): void {
    if (this.stopped) return
    this.buffer += chunk
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      let line = this.buffer.slice(0, newline)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      this.buffer = this.buffer.slice(newline + 1)
      if (line === 'END') {
        this.finishSample()
      } else if (this.pending) {
        this.lines.push(line)
      }
      newline = this.buffer.indexOf('\n')
    }
  }

  private finishSample(): void {
    if (!this.pending) return
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const sample = parseRemoteLines(this.lines)
    this.pending = false
    this.resolvePending?.(sample)
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.pending) {
      this.pending = false
      this.rejectPending?.(error)
    }
    this.stopChildQuietly()
  }

  private stopChildQuietly(): void {
    this.stopped = true
    try {
      this.child.stdin?.destroy()
    } catch {
      // ignore
    }
    if (!this.child.killed) {
      try {
        this.child.kill()
      } catch {
        // ignore
      }
    }
  }

  private exitMessage(code: number): string {
    if (code === 23) {
      return `Workspace directory does not exist on remote host ${this.alias}: ${this.path}`
    }
    const stderrLine = this.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-1)[0]
    const detail = stderrLine ? ` (${stderrLine.slice(0, 240)})` : ''
    if (code === 255) {
      return `SSH connection to ${this.alias} failed. Check the SSH alias, host key, and non-interactive login.${detail}`
    }
    return `Remote GPU session on ${this.alias} exited with code ${code}.${detail}`
  }
}
