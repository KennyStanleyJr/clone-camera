import { useEffect, useState } from 'react'
import { deleteProject, getProjectThumb, getShotThumb, listProjects } from '../storage/projects'
import type { Project } from '../types'
import { Icon, Logo } from '../ui/Icon'

interface Props {
  onNew: () => void
  onOpen: (id: string) => void
}

interface Card {
  project: Project
  thumb: string | null
}

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent)

function timeAgo(ts: number) {
  const s = (Date.now() - ts) / 1000
  if (s < 60) return 'Just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function HomeScreen({ onNew, onOpen }: Props) {
  const [cards, setCards] = useState<Card[] | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [showInstall, setShowInstall] = useState(
    () => isIOS() && !isStandalone() && localStorage.getItem('cc:install-dismissed') !== '1',
  )

  useEffect(() => {
    let cancelled = false
    const urls: string[] = []
    ;(async () => {
      const projects = await listProjects()
      const next = await Promise.all(
        projects.map(async (project) => {
          const blob = (await getProjectThumb(project.id)) ?? (await getShotThumb(project.shots[0].id))
          const thumb = blob ? URL.createObjectURL(blob) : null
          if (thumb) urls.push(thumb)
          return { project, thumb }
        }),
      )
      if (!cancelled) setCards(next)
    })()
    return () => {
      cancelled = true
      urls.forEach(URL.revokeObjectURL)
    }
  }, [])

  const remove = async (id: string) => {
    setConfirmId(null)
    setCards((c) => c?.filter((x) => x.project.id !== id) ?? null)
    await deleteProject(id)
  }

  return (
    <div className="screen home">
      <header className="home-header">
        <div className="brand">
          <Logo size={30} />
          <span>Clone</span>
        </div>
      </header>

      <main className="home-main">
        {cards && cards.length === 0 && (
          <div className="hero">
            <div className="hero-art" aria-hidden>
              <span className="figure f1" />
              <span className="figure f2" />
              <span className="figure f3" />
            </div>
            <h1>Be in the picture. Twice.</h1>
            <p>
              Keep your phone still, take a shot from a few different spots, then blend them into one photo full of
              you.
            </p>
          </div>
        )}

        {cards && cards.length > 0 && (
          <>
            <h2 className="section-title">Recent</h2>
            <div className="cards">
              {cards.map(({ project, thumb }, i) => (
                <div key={project.id} className="card" style={{ animationDelay: `${i * 40}ms` }}>
                  <button className="card-open" onClick={() => onOpen(project.id)}>
                    {thumb ? <img src={thumb} alt="" draggable={false} /> : <div className="card-empty" />}
                    <div className="card-meta">
                      <span>
                        <Icon name="layers" size={13} stroke={2} /> {project.shots.length}
                      </span>
                      <span>{timeAgo(project.updatedAt)}</span>
                    </div>
                  </button>
                  <button className="card-delete" onClick={() => setConfirmId(project.id)} aria-label="Delete">
                    <Icon name="trash" size={16} />
                  </button>
                  {confirmId === project.id && (
                    <div className="card-confirm glass">
                      <span>Delete?</span>
                      <div>
                        <button onClick={() => setConfirmId(null)}>Keep</button>
                        <button className="danger" onClick={() => remove(project.id)}>
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </main>

      <footer className="home-footer">
        {showInstall && (
          <div className="install glass">
            <Icon name="share" size={18} />
            <span>
              Install: tap <b>Share</b>, then <b>Add to Home Screen</b>
            </span>
            <button
              onClick={() => {
                localStorage.setItem('cc:install-dismissed', '1')
                setShowInstall(false)
              }}
              aria-label="Dismiss"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}
        <button className="new-btn" onClick={onNew}>
          <span className="new-btn-icon">
            <Icon name="camera" size={22} stroke={2} />
          </span>
          New clone photo
        </button>
      </footer>
    </div>
  )
}
