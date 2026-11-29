/** A server on this computer takes no account, so the app asks for no key and sends this one. */
export const LOCAL_SERVER_KEY = 'local'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Whether a base URL is a server on this computer, which needs no API key. */
export function isLoopbackURL(baseURL: string): boolean {
  try {
    const { protocol, hostname } = new URL(baseURL.trim())
    return (protocol === 'http:' || protocol === 'https:') && LOOPBACK_HOSTS.has(hostname)
  } catch {
    return false
  }
}
