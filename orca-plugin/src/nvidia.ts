import { execFile } from 'node:child_process'
import type { GpuInfo } from './types'

export interface CommandOutcome {
  code: number | null
  signal: string | null
  stdout: string
  stderr: string
  timedOut: boolean
  spawnError?: string
}

export interface NvidiaConfig {
  executable: string
  timeoutMs: number
}

export type CommandRunner = (
  config: NvidiaConfig,
  args: readonly string[]
) => Promise<CommandOutcome>

/** Every metric the panel can display. Some drivers reject part of this list
 * ("Field "power.draw" is not a valid field to query."), so the query degrades
 * to {@link BASIC_FIELDS} instead of failing outright. */
export const ALL_FIELDS = [
  'index',
  'uuid',
  'name',
  'utilization.gpu',
  'memory.used',
  'memory.total',
  'temperature.gpu',
  'power.draw',
  'power.limit',
  'clocks.gr',
  'clocks.mem',
  'driver_version'
] as const

/** Metrics every nvidia-smi build supporting --query-gpu understands. */
export const BASIC_FIELDS = [
  'index',
  'uuid',
  'name',
  'utilization.gpu',
  'memory.used',
  'memory.total'
] as const

const CSV_FORMAT = '--format=csv,noheader,nounits'
const MAX_DETAIL_LENGTH = 300

function parseNumber(value?: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined
  }

  const clean = String(value).trim()
  if (!clean || clean === 'N/A' || clean === '[N/A]' || clean === 'Not Supported') {
    return undefined
  }

  const number = Number(clean)
  return Number.isFinite(number) ? number : undefined
}

export function gpuInfoFromRow(
  fields: readonly string[],
  values: readonly string[]
): GpuInfo {
  const read = (field: string): string | undefined => {
    const position = fields.indexOf(field)
    return position >= 0 ? values[position] : undefined
  }

  const index = read('index')
  const uuid = read('uuid')
  const name = read('name')

  return {
    index: parseNumber(index) ?? 0,
    uuid: uuid || `gpu-${index ?? '0'}`,
    name: name || 'NVIDIA GPU',
    utilization: parseNumber(read('utilization.gpu')) ?? 0,
    memoryUsedMiB: parseNumber(read('memory.used')) ?? 0,
    memoryTotalMiB: parseNumber(read('memory.total')) ?? 0,
    temperature: parseNumber(read('temperature.gpu')),
    powerDraw: parseNumber(read('power.draw')),
    powerLimit: parseNumber(read('power.limit')),
    coreClock: parseNumber(read('clocks.gr')),
    memoryClock: parseNumber(read('clocks.mem')),
    driverVersion: read('driver_version') || undefined,
    processes: []
  }
}

export class NvidiaProvider {
  readonly name = 'NVIDIA'

  private workingFields?: readonly string[]
  private cachedForExecutable?: string

  constructor(private readonly runCommand: CommandRunner = runExecFile) {}

  async getGpus(config: NvidiaConfig): Promise<GpuInfo[]> {
    const { fields, rows } = await this.queryGpuRows(config)

    const gpus = rows.map((values): GpuInfo => gpuInfoFromRow(fields, values))

    return gpus
  }

  private async queryGpuRows(config: NvidiaConfig): Promise<{
    fields: readonly string[]
    rows: string[][]
  }> {
    if (this.cachedForExecutable !== config.executable) {
      this.workingFields = undefined
      this.cachedForExecutable = config.executable
    }

    const attempts: readonly (readonly string[])[] = this.workingFields
      ? [this.workingFields]
      : [ALL_FIELDS, BASIC_FIELDS]

    const failures: string[] = []
    let lastOutcome: CommandOutcome | undefined
    let lastDetail = ''

    for (const fields of attempts) {
      const outcome = await this.runCommand(config, [
        `--query-gpu=${fields.join(',')}`,
        CSV_FORMAT
      ])
      lastOutcome = outcome

      if (outcome.code === 0) {
        const rows = parseCsv(outcome.stdout)

        if (rows.length > 0) {
          this.workingFields = fields
          return { fields, rows }
        }

        lastDetail = 'no GPUs reported (exit code 0, empty output)'
        failures.push(lastDetail)
        continue
      }

      lastDetail = describeOutcome(outcome, config.timeoutMs)
      const scope = fields === ALL_FIELDS ? 'full query' : 'basic query'
      failures.push(`${scope} failed: ${lastDetail}`)
    }

    const summary =
      failures.length > 1
        ? `${failures[0]}\nFallback without optional metrics also failed: ${failures[failures.length - 1]}`
        : (failures[0] ?? 'nvidia-smi produced no output')

    const hint = lastOutcome ? hintFor(lastOutcome, lastDetail) : undefined

    throw new Error(
      [summary, hint, `Executable: ${config.executable}`].filter(Boolean).join('\n')
    )
  }

}

function runExecFile(config: NvidiaConfig, args: readonly string[]): Promise<CommandOutcome> {
  return new Promise(resolve => {
    execFile(
      config.executable,
      [...args],
      {
        timeout: config.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: buildChildEnv()
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({
            code: 0,
            signal: null,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            timedOut: false
          })
          return
        }

        resolve({
          code: typeof error.code === 'number' ? error.code : null,
          signal: error.signal ?? null,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut: error.killed === true,
          spawnError: typeof error.code === 'string' ? error.message : undefined
        })
      }
    )
  })
}

/**
 * Orca's plugin worker runs with a trimmed environment that drops Windows
 * variables such as ProgramFiles. NVML refuses to initialize without it
 * ("Failed to initialize NVML: Unknown Error"), so restore the standard
 * Windows locations for the nvidia-smi child process.
 */
export function buildChildEnv(
  platform: string = process.platform,
  base: Record<string, string | undefined> = process.env
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) env[key] = value
  }
  if (platform === 'win32') {
    const read = (name: string): string | undefined => {
      const lower = name.toLowerCase()
      const match = Object.keys(env).find((key) => key.toLowerCase() === lower)
      return match ? env[match] : undefined
    }
    const setIfMissing = (name: string, value: string): void => {
      if (!read(name)) env[name] = value
    }

    const systemRoot = read('SystemRoot') ?? read('windir') ?? 'C:\\Windows'
    const programFiles =
      read('ProgramFiles') ?? read('ProgramW6432') ?? 'C:\\Program Files'
    const programFilesX86 = read('ProgramFiles(x86)') ?? 'C:\\Program Files (x86)'

    setIfMissing('SystemRoot', systemRoot)
    setIfMissing('windir', systemRoot)
    setIfMissing('ProgramFiles', programFiles)
    setIfMissing('ProgramW6432', programFiles)
    setIfMissing('ProgramFiles(x86)', programFilesX86)
    setIfMissing('CommonProgramFiles', `${programFiles}\\Common Files`)
    setIfMissing('CommonProgramFiles(x86)', `${programFilesX86}\\Common Files`)
    setIfMissing('ProgramData', `${read('SystemDrive') ?? 'C:'}\\ProgramData`)
  }
  return env
}

/**
 * nvidia-smi reports query errors on stdout with an empty stderr, so the raw
 * child-process error ("Command failed: ...") hides the only useful detail.
 */
function describeOutcome(outcome: CommandOutcome, timeoutMs: number): string {
  if (outcome.spawnError) {
    return outcome.spawnError
  }

  if (outcome.timedOut) {
    return `timed out after ${timeoutMs} ms`
  }

  const status =
    outcome.code === null
      ? `signal ${outcome.signal ?? 'unknown'}`
      : `exit code ${outcome.code}`

  const detail = outputDetail(outcome)
  return detail ? `${status}: ${detail}` : status
}

function outputDetail(outcome: CommandOutcome): string {
  const lines = `${outcome.stdout}\n${outcome.stderr}`
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

  const unique = [...new Set(lines)]
  const detail = unique.join(' ')

  return detail.length > MAX_DETAIL_LENGTH
    ? `${detail.slice(0, MAX_DETAIL_LENGTH)}...`
    : detail
}

function hintFor(outcome: CommandOutcome, detail: string): string | undefined {
  const lower = detail.toLowerCase()

  if (outcome.spawnError) {
    return 'Check the NVIDIA GPU Scope nvidiaSmiPath setting and set it to the full path of nvidia-smi.'
  }

  if (outcome.timedOut) {
    return 'The GPU may be waking from a low-power state; retry or raise the queryTimeout setting.'
  }

  if (lower.includes('no devices were found') || outcome.code === 6) {
    return 'nvidia-smi cannot see a GPU on this host.'
  }

  if (lower.includes('not a valid field')) {
    return 'This driver does not support every queried metric. NVIDIA GPU Scope retried with the basic metrics.'
  }

  if (lower.includes('insufficient permissions') || lower.includes('permission denied')) {
    return 'The current user cannot access the GPU.'
  }

  if (lower.includes("couldn't find") || lower.includes('failed to initialize')) {
    return 'The driver did not respond. Check that the NVIDIA driver is loaded and matches the GPU.'
  }

  return undefined
}

/** Splits one CSV row, honouring quoted values so names keep their commas. */
export function parseCsvRow(line: string): string[] {
  const values: string[] = []
  let current = ''
  let quoted = false

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]

    if (quoted) {
      if (character === '"') {
        if (line[index + 1] === '"') {
          current += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        current += character
      }
      continue
    }

    if (character === '"') {
      quoted = true
    } else if (character === ',') {
      values.push(current)
      current = ''
    } else {
      current += character
    }
  }

  values.push(current)
  return values.map(value => value.trim())
}

export function parseCsv(output: string): string[][] {
  return String(output)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(parseCsvRow)
}
