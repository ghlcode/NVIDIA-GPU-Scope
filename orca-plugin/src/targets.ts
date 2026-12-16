import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { buildChildEnv } from './nvidia'

export type ResolvedTarget =
  | { kind: 'local' }
  | { kind: 'remote'; alias: string; path: string; hostId: string }

export interface SshHostRow {
  kind?: string
  id?: string
  name?: string
}

export interface EnvironmentRow {
  id?: string
  runtimeId?: string
  orcadDeployment?: { sshTargetId?: string }
}

export interface WorktreeRow {
  id?: string
  hostId?: string | null
  path?: string
  identity?: { key?: string }
}

export interface WorkspaceRow {
  id?: string
  hostId?: string | null
  projectId?: string | null
  path?: string
}

export type CliRunner = (args: readonly string[], signal?: AbortSignal) => Promise<any>
export type CommandTextRunner = (
  file: string,
  args: readonly string[],
  options?: { timeout?: number; signal?: AbortSignal }
) => Promise<string>

export interface ResolveDeps {
  runCli?: CliRunner
  runCommand?: CommandTextRunner
}

function execFileText(
  file: string,
  args: readonly string[],
  options: { timeout?: number; signal?: AbortSignal; env?: Record<string, string> } = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: options.timeout ?? 8000,
        maxBuffer: 8 * 1024 * 1024,
        env: options.env,
        signal: options.signal
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr ? `: ${stderr.trim().slice(0, 300)}` : ''
          const wrapped = new Error(`${error.message}${detail}`)
          if (typeof error.code === 'string') {
            ;(wrapped as Error & { code?: string }).code = error.code
          }
          reject(wrapped)
        } else {
          resolve(String(stdout ?? ''))
        }
      }
    )
  })
}

/** Orca CLI command names per OS; Linux uses orca-ide to avoid GNOME Orca's /usr/bin/orca. */
export function orcaCliCandidates(
  platform: string = process.platform,
  execPath: string = process.execPath,
  env: Record<string, string | undefined> = process.env,
  fileExists: (path: string) => boolean = existsSync
): string[] {
  const configured = env.ORCA_CLI_COMMAND
  if (configured) return [configured]
  if (platform === 'win32') {
    const bundled = join(dirname(execPath), 'resources', 'bin', 'orca.exe')
    if (fileExists(bundled)) return [bundled]
    return ['orca.exe', 'orca']
  }
  if (platform === 'linux') return ['orca', 'orca-ide']
  return ['orca']
}

function isCommandNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = (error as { code?: unknown }).code
  if (code === 'ENOENT') return true
  return /ENOENT|not recognized|not found/i.test(String((error as Error).message ?? ''))
}

export async function runOrcaCli(
  args: readonly string[],
  signal?: AbortSignal
): Promise<any> {
  const env = buildChildEnv()
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  let lastError: unknown
  for (const candidate of orcaCliCandidates()) {
    let stdout: string
    try {
      stdout = await execFileText(candidate, [...args, '--json'], {
        env,
        timeout: 15000,
        signal
      })
    } catch (error) {
      if (signal?.aborted) throw error
      if (isCommandNotFound(error)) {
        lastError = error
        continue
      }
      throw error
    }
    let parsed: any
    try {
      parsed = JSON.parse(stdout)
    } catch {
      throw new Error(`Orca CLI returned invalid JSON for "${args.join(' ')}".`)
    }
    if (parsed && parsed.ok === false) {
      throw new Error(parsed.error?.message ?? `Orca CLI request failed: ${args.join(' ')}`)
    }
    return parsed?.result
  }
  const detail = lastError instanceof Error ? ` (${lastError.message})` : ''
  throw new Error(
    `Orca CLI was not found${detail}. Register it in Orca Settings > General > Orca CLI, use orca-ide on Linux, or set ORCA_CLI_COMMAND.`
  )
}

export async function runCommandText(
  file: string,
  args: readonly string[],
  options: { timeout?: number; signal?: AbortSignal } = {}
): Promise<string> {
  return execFileText(file, args, {
    env: buildChildEnv(),
    timeout: options.timeout ?? 5000,
    signal: options.signal
  })
}

export function matchSshAlias(hosts: readonly SshHostRow[], targetId: string): string {
  const target = hosts.find((host) => host.kind === 'ssh' && host.id === targetId)
  const name = target?.name ?? ''
  const aliasPattern = /^[a-z0-9_][a-z0-9_.-]*$/i
  const duplicates = hosts.filter(
    (host) =>
      host.kind === 'ssh' &&
      String(host.name ?? '').toLowerCase() === name.toLowerCase()
  )
  if (!target || !aliasPattern.test(name) || duplicates.length !== 1) {
    throw new Error(
      "Could not match this workspace's host to a unique Orca SSH target alias. Check the SSH target name in Orca."
    )
  }
  return name
}

export function parseSshHostname(output: string): string | undefined {
  return /^hostname (.+)$/mi.exec(output)?.[1]?.trim()
}

export async function resolveWorkspaceTarget(
  host: OrcaWorkerApi['host'],
  workspaceId: string,
  signal?: AbortSignal,
  deps: ResolveDeps = {}
): Promise<ResolvedTarget> {
  if (!workspaceId) {
    return { kind: 'local' }
  }
  const runCli = deps.runCli ?? runOrcaCli
  const runCommand = deps.runCommand ?? runCommandText

  const listResult = await host.call('workspace.list', {}, { signal })
  const row = (listResult.workspaces ?? []).find(
    (workspace: WorkspaceRow) => workspace.id === workspaceId
  ) as WorkspaceRow | undefined
  let hostId = row?.hostId ?? undefined

  if (row?.projectId && !hostId) {
    const projectResult = await host.call('project.list', {}, { signal })
    hostId = projectResult.projects?.find(
      (project: { id?: string; hostId?: string | null }) => project.id === row.projectId
    )?.hostId ?? undefined
  }

  if (row && (hostId === 'local' || !hostId)) {
    return { kind: 'local' }
  }

  let targetId: string | undefined
  let path = row?.path

  if (hostId?.startsWith('ssh:')) {
    targetId = hostId.slice(4)
  } else {
    // The desktop can focus a worktree owned by a paired Orca runtime that is
    // not in workspace.list. Look it up in SSH-backed paired environments.
    let environments: EnvironmentRow[] = []
    try {
      environments = (await runCli(['environment', 'list'], signal))?.environments ?? []
    } catch (error) {
      if (signal?.aborted) throw error
      environments = []
    }
    const candidates = environments.filter(
      (environment) =>
        environment.orcadDeployment?.sshTargetId &&
        (!hostId || hostId === `runtime:${environment.runtimeId}`)
    )
    type FoundServer = { target: string; path?: string }
    const matches = await Promise.all(
      candidates.map(async (environment): Promise<FoundServer | undefined> => {
        try {
          const result = await runCli(
            [
              'worktree',
              'list',
              '--environment',
              String(environment.id),
              '--limit',
              '10000'
            ],
            signal
          )
          const trees = (result?.worktrees ?? []) as WorktreeRow[]
          const tree = trees.find(
            (candidate) =>
              candidate.hostId === 'local' &&
              (candidate.id === workspaceId ||
                (candidate.identity?.key &&
                  `identity:${candidate.identity.key}` === workspaceId))
          )
          const sshTargetId = environment.orcadDeployment?.sshTargetId
          if (tree && sshTargetId) {
            return { target: sshTargetId, path: tree.path }
          }
        } catch {
          if (signal?.aborted) throw new Error('cancelled')
        }
        return undefined
      })
    )
    const found = matches.filter((match): match is FoundServer => Boolean(match))
    if (found.length !== 1) {
      throw new Error(
        "Could not find this workspace on a reachable host. Check that its paired Orca server is connected and has an SSH deployment, or use an SSH target workspace."
      )
    }
    targetId = found[0].target
    path = found[0].path
  }

  const hostResult = await runCli(['host', 'list'], signal)
  const alias = matchSshAlias((hostResult?.hosts ?? []) as SshHostRow[], targetId)
  if (!path?.startsWith('/')) {
    throw new Error(
      `Could not verify a POSIX workspace path on remote host ${alias}. Check the SSH workspace path.`
    )
  }

  let sshConfigOutput: string
  try {
    sshConfigOutput = await runCommand('ssh', ['-G', '-T', alias], {
      timeout: 5000,
      signal
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(
      `Could not resolve OpenSSH settings for alias "${alias}". Check ~/.ssh/config.`
    )
  }
  const hostname = parseSshHostname(sshConfigOutput)
  if (!hostname || hostname.toLowerCase() === alias.toLowerCase()) {
    throw new Error(
      `OpenSSH alias "${alias}" does not map to a distinct HostName. Check ~/.ssh/config.`
    )
  }

  return { kind: 'remote', alias, path, hostId: hostId ?? `ssh:${targetId}` }
}
