import { useEffect, useMemo, useState } from 'react'
import { downloadImage, shareImage } from '../export/share'
import { Icon } from '../ui/Icon'

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent)

interface Props {
  blob: Blob
  onClose: () => void
  onHome: () => void
}

export function ExportSheet({ blob, onClose, onHome }: Props) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  const [status, setStatus] = useState<'idle' | 'saved' | 'hold' | 'downloaded'>('idle')

  const save = async () => {
    const result = await shareImage(blob)
    if (result === 'shared') setStatus('saved')
    else if (result === 'unsupported') {
      if (isIOS()) setStatus('hold')
      else {
        downloadImage(blob)
        setStatus('downloaded')
      }
    }
  }

  const message = {
    idle: 'Tap Save, then choose “Save Image” to add it to Photos.',
    saved: 'Done. It’s waiting for you in Photos.',
    hold: 'Press and hold the photo, then tap “Save to Photos”.',
    downloaded: 'Downloaded.',
  }[status]

  return (
    <div className="export-sheet">
      <div className="export-image">
        <img src={url} alt="Your blended photo" className="callout" />
      </div>
      <div className="export-actions">
        <p className={`export-msg ${status}`}>{message}</p>
        <button className="new-btn" onClick={save}>
          <Icon name={status === 'saved' ? 'check' : 'share'} size={22} stroke={2} />
          {status === 'saved' ? 'Save again' : 'Save to Photos'}
        </button>
        <div className="export-secondary">
          <button className="pill-btn" onClick={onClose}>
            Keep editing
          </button>
          <button className="pill-btn" onClick={onHome}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
