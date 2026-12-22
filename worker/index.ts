import type { Env } from './env'
import { login, logout, requireSession } from './auth'
import { checkOrigin, HttpError, json, protectResponse } from './http'
import { mediaRoute } from './media'
import { cleanup } from './cleanup'
import { notesRoute } from './notes'
import { littleUsChatRoute } from './little-us-chat'
import { pushRoute, sendPush, type Notify } from './push'
import littleUs from './little-us.svg'

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname
    const background: Promise<void>[] = []
    const isApi = path === '/api' || path.startsWith('/api/')
    try {
      if (!isApi) return protectResponse(await env.ASSETS.fetch(request), request, false)
      let response: Response
      if (path === '/api/login-hint' && request.method === 'GET') {
        response = json({ hint: env.PASSWORD_HINT?.trim() || null })
      } else if (path === '/api/login' && request.method === 'POST') {
        checkOrigin(request)
        response = await login(request, env)
      } else {
        const session = await requireSession(request, env)
        if (!['GET', 'HEAD'].includes(request.method)) checkOrigin(request)
        // Notifications go out after the response so saving never waits on push services.
        const notify: Notify = event => {
          const task = sendPush(env, session, event).catch(error => {
            console.error('Push notifications failed.', { name: error instanceof Error ? error.name : 'UnknownError' })
          })
          if (ctx) ctx.waitUntil(task)
          else background.push(task)
        }
        if (path === '/api/session' && request.method === 'GET') {
          response = json({ authenticated: true })
        } else if (path === '/api/little-us/characters.svg' && ['GET', 'HEAD'].includes(request.method)) {
          response = new Response(request.method === 'HEAD' ? null : littleUs, {
            headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
          })
        } else if (path === '/api/logout' && request.method === 'POST') {
          response = await logout(request, env)
        } else if (path.startsWith('/api/push/')) {
          response = await pushRoute(request, env, session)
        } else if (path.startsWith('/api/little-us/')) {
          response = await littleUsChatRoute(request, env, notify)
        } else if (path === '/api/notes' || path.startsWith('/api/notes/')) {
          response = await notesRoute(request, env, notify)
        } else {
          response = await mediaRoute(request, env, notify)
        }
      }
      await Promise.all(background)
      return protectResponse(response, request, true)
    } catch (error) {
      if (!(error instanceof HttpError)) {
        console.error('Worker request failed.', { name: error instanceof Error ? error.name : 'UnknownError' })
      }
      return protectResponse(json({
        error: error instanceof HttpError ? error.message : 'Something went wrong. Please retry; if it continues, contact the site operator.',
      }, error instanceof HttpError ? error.status : 500), request, true)
    }
  },
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await cleanup(env)
  },
}
