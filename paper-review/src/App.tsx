import { useCallback, useEffect, useState } from 'react'
import { isBusy, type Project } from '../shared/types.ts'
import { ApiError, getProject } from './api.ts'
import { FolderProject } from './FolderProject.tsx'
import { Review } from './Review.tsx'
import { Setup } from './Setup.tsx'

const LAST_PROJECT = 'paper-review:last-project'
const POLL_INTERVAL = 1000
const FOLDER = 'folder/'

const idFromUrl = () => location.hash.replace(/^#\/?/, '')

/**
 * The open project, or `folder/` and the key of a paper folder, is named in the URL and remembered, so a reload or a new
 * visit returns to it.
 */
export function App() {
  const [id, setId] = useState(() => idFromUrl() || localStorage.getItem(LAST_PROJECT) || '')
  const [project, setProject] = useState<Project | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const onHashChange = () => setId(idFromUrl())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const openFolder = (key: string) => {
    location.hash = `#/${FOLDER}${key}`
  }

  const open = useCallback((next: Project | null) => {
    setError('')
    setProject(next)
    setId(next?.id ?? '')
    if (idFromUrl() !== (next?.id ?? '')) history.pushState(null, '', next ? `#/${next.id}` : location.pathname)
    if (!next) localStorage.removeItem(LAST_PROJECT)
  }, [])

  useEffect(() => {
    if (!id) {
      setProject(null)
      return
    }
    localStorage.setItem(LAST_PROJECT, id)
    if (idFromUrl() !== id) history.replaceState(null, '', `#/${id}`)
    if (id.startsWith(FOLDER) || (project?.id === id && !isBusy(project.status))) return

    let current = true
    const load = () =>
      getProject(id).then(
        (loaded) => {
          if (!current) return
          setError('')
          setProject(loaded)
        },
        (reason: ApiError) => {
          if (!current) return
          if (reason.status === 404) open(null)
          setError(reason.message)
          if (reason.status !== 404) window.setTimeout(() => current && load(), 3 * POLL_INTERVAL)
        },
      )
    const timer = window.setTimeout(load, project?.id === id ? POLL_INTERVAL : 0)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [id, project, open])

  if (id.startsWith(FOLDER)) {
    return <FolderProject key={id} folderKey={id.slice(FOLDER.length)} onLeave={() => open(null)} onFolder={openFolder} />
  }
  if (id && project?.id !== id) return <p className="splash">{error || '작업을 불러오는 중…'}</p>
  if (project?.status === 'ready') return <Review key={project.id} project={project} onLeave={() => open(null)} />
  return <Setup key={project?.id ?? 'new'} project={project} notice={error} onChange={open} onFolder={openFolder} />
}
