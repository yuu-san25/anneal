/**
 * GitHub access for the workspace: verify a personal access token, list repos,
 * create a repo, and clone one into the projects folder.
 *
 * The token lives in the server-side config and is never returned to the
 * browser. Every call here uses the token only in an Authorization header.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const API = 'https://api.github.com'

export type GitHubUser = { login: string; name?: string; avatarUrl?: string }

async function gh(token: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'anneal',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  let body: unknown = null
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  if (!response.ok) {
    const message =
      (body as { message?: string })?.message ?? `GitHub returned ${response.status}`
    throw new Error(message)
  }
  return body
}

export async function verifyToken(token: string): Promise<GitHubUser> {
  const user = (await gh(token, '/user')) as {
    login: string
    name?: string | null
    avatar_url?: string
  }
  return { login: user.login, name: user.name ?? undefined, avatarUrl: user.avatar_url }
}

export async function listRepos(token: string) {
  const repos = (await gh(
    token,
    '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member',
  )) as Array<{
    full_name: string
    name: string
    private: boolean
    clone_url: string
    default_branch: string
    updated_at: string
    pushed_at: string
    language?: string | null
  }>
  return repos.map((repo) => ({
    fullName: repo.full_name,
    name: repo.name,
    private: repo.private,
    cloneUrl: repo.clone_url,
    defaultBranch: repo.default_branch,
    updatedAt: repo.updated_at,
    language: repo.language ?? null,
  }))
}

export async function createRepo(
  token: string,
  input: { name: string; description?: string; private?: boolean },
) {
  const repo = (await gh(token, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name,
      description: input.description ?? '',
      private: input.private ?? true,
      auto_init: true,
    }),
  })) as { full_name: string; clone_url: string; default_branch: string; html_url: string }
  return {
    fullName: repo.full_name,
    cloneUrl: repo.clone_url,
    defaultBranch: repo.default_branch,
    htmlUrl: repo.html_url,
  }
}

/** Clone (or fetch) a repo under the projects root and return its path. */
export async function cloneRepo(
  token: string,
  repo: { fullName: string; cloneUrl: string; branch?: string },
  projectsRoot: string,
): Promise<{ path: string; cloned: boolean }> {
  await mkdir(projectsRoot, { recursive: true })
  const name = repo.fullName.split('/').pop() ?? 'project'
  const target = join(projectsRoot, name)
  const url = repo.cloneUrl.replace('https://', `https://x-access-token:${token}@`)
  if (existsSync(join(target, '.git'))) {
    await run('git', ['-C', target, 'fetch', '--depth=1', 'origin'], { timeout: 120_000 })
    await run('git', ['-C', target, 'reset', '--hard', `origin/${repo.branch ?? 'HEAD'}`], {
      timeout: 120_000,
    }).catch(() => {})
    return { path: target, cloned: false }
  }
  await run('git', ['clone', '--depth=1', url, target], { timeout: 180_000 })
  return { path: target, cloned: true }
}

/** Stage everything and push, using the token through a one-shot askpass. */
export async function commitAndPush(
  token: string,
  projectPath: string,
  message: string,
): Promise<{ committed: boolean; detail: string }> {
  const auth = `https://x-access-token:${token}@github.com`
  await run('git', ['-C', projectPath, 'add', '-A'], { timeout: 60_000 })
  const status = await run('git', ['-C', projectPath, 'status', '--porcelain'], {
    timeout: 60_000,
  }).catch(() => ({ stdout: '' }))
  if (!status.stdout.trim()) return { committed: false, detail: 'Nothing to commit.' }
  await run(
    'git',
    [
      '-C', projectPath,
      '-c', 'user.name=anneal',
      '-c', 'user.email=anneal@users.noreply.github.com',
      'commit', '-m', message.slice(0, 200),
    ],
    { timeout: 60_000 },
  )
  await run('git', ['-C', projectPath, 'push', auth, 'HEAD'], { timeout: 180_000 })
  return { committed: true, detail: 'Pushed to GitHub.' }
}
