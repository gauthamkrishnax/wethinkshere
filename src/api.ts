export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

function unauthorized(path: string, status: number) {
  if (status === 401 && path !== '/api/login' && path !== '/api/session') {
    window.dispatchEvent(new Event('session-expired'))
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store' })
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    unauthorized(path, response.status)
    throw new ApiError(response.status === 413
      ? 'This file exceeds the server upload limit. Choose a smaller file.'
      : 'The server did not return an API response. Check your connection and Worker setup, then retry.', response.status)
  }
  const result = await response.json() as { error?: string } & T
  if (!response.ok) {
    unauthorized(path, response.status)
    throw new ApiError(result.error ?? `Request failed (${response.status}). Please retry.`, response.status)
  }
  return result
}

export function sendJson(method: string, value: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }
}

export function uploadBlob(path: string, blob: Blob, signal: AbortSignal, onProgress: (sent: number) => void): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    const finish = (error?: Error) => {
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    xhr.open('PUT', path)
    xhr.responseType = 'json'
    xhr.setRequestHeader('Content-Type', blob.type)
    xhr.upload.onprogress = event => onProgress(event.loaded)
    xhr.onload = () => {
      unauthorized(path, xhr.status)
      if (xhr.status >= 200 && xhr.status < 300) finish()
      else finish(new ApiError(xhr.response?.error ?? `Upload failed (${xhr.status}). Please retry.`, xhr.status))
    }
    xhr.onerror = () => finish(new Error('Upload interrupted. Check your connection, then retry.'))
    xhr.onabort = () => finish(new DOMException('Upload cancelled.', 'AbortError'))
    signal.addEventListener('abort', abort, { once: true })
    xhr.send(blob)
  })
}
