import { del, get, set } from 'idb-keyval'
import type { Project, ShotMeta } from '../types'

const INDEX = 'cc:index'
const projectKey = (id: string) => `cc:project:${id}`
const shotKey = (id: string) => `cc:shot:${id}`
const shotThumbKey = (id: string) => `cc:shot-thumb:${id}`
const projectThumbKey = (id: string) => `cc:project-thumb:${id}`
const maskKey = (projectId: string, shotId: string) => `cc:mask:${projectId}:${shotId}`

export const newId = () =>
  (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`)

export function createProject(): Project {
  const now = Date.now()
  return {
    id: newId(),
    createdAt: now,
    updatedAt: now,
    shots: [],
    lightMatch: true,
    autoAlign: true,
  }
}

async function readIndex(): Promise<string[]> {
  return (await get<string[]>(INDEX)) ?? []
}

export async function listProjects(): Promise<Project[]> {
  const ids = await readIndex()
  const projects = await Promise.all(ids.map((id) => get<Project>(projectKey(id))))
  return projects
    .filter((p): p is Project => !!p && p.shots.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function getProject(id: string): Promise<Project | undefined> {
  return get<Project>(projectKey(id))
}

export async function saveProject(project: Project): Promise<void> {
  project.updatedAt = Date.now()
  await set(projectKey(project.id), project)
  const ids = await readIndex()
  if (!ids.includes(project.id)) await set(INDEX, [project.id, ...ids])
}

export async function deleteProject(id: string): Promise<void> {
  const project = await getProject(id)
  if (project) {
    await Promise.all(
      project.shots.flatMap((s) => [del(shotKey(s.id)), del(shotThumbKey(s.id)), del(maskKey(id, s.id))]),
    )
  }
  await Promise.all([del(projectKey(id)), del(projectThumbKey(id))])
  const ids = await readIndex()
  await set(
    INDEX,
    ids.filter((x) => x !== id),
  )
}

export async function putShot(meta: ShotMeta, full: Blob, thumb: Blob): Promise<void> {
  await Promise.all([set(shotKey(meta.id), full), set(shotThumbKey(meta.id), thumb)])
}

export async function deleteShot(projectId: string, shotId: string): Promise<void> {
  await Promise.all([del(shotKey(shotId)), del(shotThumbKey(shotId)), del(maskKey(projectId, shotId))])
}

export const getShotBlob = (id: string) => get<Blob>(shotKey(id))
export const getShotThumb = (id: string) => get<Blob>(shotThumbKey(id))

export const getProjectThumb = (id: string) => get<Blob>(projectThumbKey(id))
export const putProjectThumb = (id: string, blob: Blob) => set(projectThumbKey(id), blob)

export const getMask = (projectId: string, shotId: string) => get<Blob>(maskKey(projectId, shotId))
export const putMask = (projectId: string, shotId: string, blob: Blob) => set(maskKey(projectId, shotId), blob)
export const deleteMask = (projectId: string, shotId: string) => del(maskKey(projectId, shotId))
