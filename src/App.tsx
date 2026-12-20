import { useCallback, useState } from 'react'
import { HomeScreen } from './screens/HomeScreen'
import { CaptureScreen } from './screens/CaptureScreen'
import { EditScreen } from './screens/EditScreen'
import { createProject, getProject } from './storage/projects'
import { MIN_SHOTS, type Project } from './types'

type Route = { name: 'home' } | { name: 'capture'; project: Project } | { name: 'edit'; projectId: string }

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' })

  const goHome = useCallback(() => setRoute({ name: 'home' }), [])

  const openProject = useCallback(async (id: string) => {
    const project = await getProject(id)
    if (!project) return
    setRoute(project.shots.length >= MIN_SHOTS ? { name: 'edit', projectId: id } : { name: 'capture', project })
  }, [])

  switch (route.name) {
    case 'home':
      return (
        <HomeScreen
          onNew={() => setRoute({ name: 'capture', project: createProject() })}
          onOpen={openProject}
        />
      )
    case 'capture':
      return (
        <CaptureScreen
          key={route.project.id}
          initialProject={route.project}
          onClose={goHome}
          onDone={(id) => setRoute({ name: 'edit', projectId: id })}
        />
      )
    case 'edit':
      return (
        <EditScreen
          key={route.projectId}
          projectId={route.projectId}
          onClose={goHome}
          onReshoot={(project) => setRoute({ name: 'capture', project })}
        />
      )
  }
}
