/**
 * Project registry: local folders the agent may edit, and cloud projects
 * cloned from GitHub under a managed root.
 *
 * A cloud project is just a folder with a `.git` origin under PROJECTS_ROOT.
 * Keeping that simple means the run loop, tools and checks need no special
 * cases: they see a normal working directory.
 */
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

export const PROJECTS_ROOT = resolve(
  process.env.ANNEAL_PROJECTS_DIR ?? join(homedir(), 'anneal-projects'),
)

export type ProjectInfo = {
  name: string
  path: string
  mode: 'cloud'
  remote: string | null
  branch: string | null
}

async function gitConfig(projectPath: string): Promise<{ remote: string | null; branch: string | null }> {
  const file = join(projectPath, '.git', 'config')
  if (!existsSync(file)) return { remote: null, branch: null }
  const text = await readFile(file, 'utf8').catch(() => '')
  const remoteMatch = text.match(/\[remote "origin"\][\s\S]*?url = (\S+)/)
  const branchMatch = text.match(/\[branch "([^"]+)"\]/)
  return {
    remote: remoteMatch ? remoteMatch[1].replace(/^https:\/\/[^@]+@/, 'https://') : null,
    branch: branchMatch ? branchMatch[1] : null,
  }
}

/** Every git workspace under the projects root, newest first. */
export async function listCloudProjects(): Promise<ProjectInfo[]> {
  if (!existsSync(PROJECTS_ROOT)) return []
  const names = readdirSync(PROJECTS_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
  const projects: ProjectInfo[] = []
  for (const name of names) {
    const path = join(PROJECTS_ROOT, name)
    if (!existsSync(join(path, '.git'))) continue
    const { remote, branch } = await gitConfig(path)
    projects.push({ name, path, mode: 'cloud', remote, branch })
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name))
}

/** A cloud project must resolve to a direct child of the projects root. */
export function resolveCloudProject(nameOrPath: string): string | null {
  const candidate = resolve(nameOrPath)
  if (!candidate.startsWith(PROJECTS_ROOT + '/')) return null
  if (candidate.split('/').length !== PROJECTS_ROOT.split('/').length + 1) return null
  return existsSync(join(candidate, '.git')) ? candidate : null
}

export function isCloudPath(path: string): boolean {
  return resolve(path).startsWith(PROJECTS_ROOT + '/')
}

export async function ensureProjectsRoot() {
  await mkdir(PROJECTS_ROOT, { recursive: true })
  return PROJECTS_ROOT
}
