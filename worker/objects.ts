import { isPhotoMime, PREVIEW_LIMIT } from '../shared/media'
import type { Env, MediaRow } from './env'
import { HttpError } from './http'

function matchesSignature(bytes: Uint8Array, mime: string): boolean {
  const text = (start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end))
  if (mime === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (mime === 'image/png') return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)
  if (mime === 'image/webp') {
    return text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(text(12, 16))
  }
  if (mime === 'video/mp4') {
    return bytes.length >= 16 && text(4, 8) === 'ftyp' &&
      ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'MSNV'].includes(text(8, 12))
  }
  if (mime === 'video/webm') {
    return [26, 69, 223, 163].every((byte, i) => bytes[i] === byte) && text(4, bytes.length).includes('webm')
  }
  return false
}

export function uploadHeaders(request: Request, row: MediaRow, role: 'media' | 'preview') {
  const type = request.headers.get('Content-Type')?.split(';')[0].trim()
  const length = request.headers.get('Content-Length')
  if (!length || !/^[0-9]+$/.test(length)) throw new HttpError(411, 'Upload a file with a known length.')
  const size = Number(length)
  if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(400, 'The file is empty or has an invalid length.')
  if (role === 'preview') {
    if (size > PREVIEW_LIMIT) throw new HttpError(413, 'The preview must be 1 MB or smaller.')
    if (!isPhotoMime(type)) throw new HttpError(415, 'Use a JPEG, PNG, or WebP preview.')
  } else {
    if (size !== row.size) throw new HttpError(400, 'The upload length differs from the selected file.')
    if (type !== row.mime) throw new HttpError(415, 'The upload type differs from the selected file.')
  }
  if (!request.body) throw new HttpError(400, 'The upload is empty.')
  return { size, type: type! }
}

export async function storeObject(
  request: Request, env: Env, key: string, id: string, role: 'media' | 'preview', size: number, type: string,
): Promise<void> {
  const reader = request.body!.getReader()
  const initial: Uint8Array[] = []
  let count = 0
  let ended = false
  while (count < Math.min(size, 1024)) {
    const result = await reader.read()
    if (result.done) { ended = true; break }
    initial.push(result.value)
    count += result.value.byteLength
    if (count > size) {
      await reader.cancel()
      throw new HttpError(400, 'The upload is larger than its declared length.')
    }
  }
  const signature = new Uint8Array(Math.min(count, 1024))
  let offset = 0
  for (const chunk of initial) {
    const part = chunk.subarray(0, signature.byteLength - offset)
    signature.set(part, offset)
    offset += part.byteLength
    if (offset === signature.byteLength) break
  }
  if (!matchesSignature(signature, type)) {
    await reader.cancel()
    throw new HttpError(415, 'The file contents do not match a supported format.')
  }
  // R2 requires a known-length stream even after validation transforms the body.
  const fixed = new FixedLengthStream(size)
  const source = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (initial.length) {
        controller.enqueue(initial.shift()!)
        return
      }
      const result = ended ? { done: true as const, value: undefined } : await reader.read()
      if (result.done) {
        if (count !== size) controller.error(new HttpError(400, 'The upload ended before the complete file arrived.'))
        else controller.close()
        return
      }
      count += result.value.byteLength
      if (count > size) {
        await reader.cancel()
        controller.error(new HttpError(400, 'The upload exceeds its declared length.'))
      } else {
        controller.enqueue(result.value)
      }
    },
    cancel(reason) { return reader.cancel(reason) },
  })
  await Promise.all([
    source.pipeTo(fixed.writable),
    env.MEDIA.put(key, fixed.readable, {
      httpMetadata: { contentType: type, cacheControl: 'private, no-store' },
      customMetadata: { validated: '1', mediaId: id, role },
    }),
  ])
}

function byteRange(header: string, size: number): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null
    const length = Math.min(suffix, size)
    return { offset: size - length, length }
  }
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null
  return { offset: start, length: Math.min(end, size - 1) - start + 1 }
}

export async function serveObject(request: Request, env: Env, row: MediaRow, preview: boolean): Promise<Response> {
  const key = preview ? row.preview_key : row.media_key
  if (!key) throw new HttpError(503, 'This media is temporarily unavailable.')
  const object = await env.MEDIA.head(key)
  if (!object) throw new HttpError(503, 'This media is temporarily unavailable. Ask the site operator to check storage.')
  const headers = new Headers({
    'Content-Type': object.httpMetadata?.contentType ?? row.mime,
    'Content-Length': String(object.size),
    'Accept-Ranges': 'bytes',
    ETag: object.httpEtag,
    'Content-Disposition': `inline; filename="${row.id}.${preview ? 'preview' : 'media'}"`,
  })
  const rangeHeader = request.method === 'GET' ? request.headers.get('Range') : null
  const ifRange = request.headers.get('If-Range')
  const useRange = rangeHeader && (!ifRange || ifRange === object.httpEtag)
  const range = useRange ? byteRange(rangeHeader, object.size) : undefined
  if (range === null) {
    headers.set('Content-Range', `bytes */${object.size}`)
    headers.set('Content-Length', '0')
    return new Response(null, { status: 416, headers })
  }
  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`)
    headers.set('Content-Length', String(range.length))
  }
  if (request.method === 'HEAD') return new Response(null, { headers })
  const contents = await env.MEDIA.get(key, range ? { range } : undefined)
  if (!contents) throw new HttpError(503, 'This media became unavailable. Please refresh.')
  return new Response(contents.body, { status: range ? 206 : 200, headers })
}
