export type ShareResult = 'shared' | 'cancelled' | 'unsupported'

export function exportFileName() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `Clone ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.jpg`
}

/**
 * Opens the system share sheet with just the image file. On iOS this offers "Save Image",
 * which puts it in Photos. Sharing only the file (no text or title) keeps that option available.
 */
export async function shareImage(blob: Blob, name = exportFileName()): Promise<ShareResult> {
  const file = new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() })
  if (!navigator.canShare?.({ files: [file] })) return 'unsupported'
  try {
    await navigator.share({ files: [file] })
    return 'shared'
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
    return 'unsupported'
  }
}

export function downloadImage(blob: Blob, name = exportFileName()) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
