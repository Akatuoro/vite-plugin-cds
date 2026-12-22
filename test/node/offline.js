import { warmPreview } from '../../node/runtime/preview.js'
import { sqliteModule } from '../../node/runtime/jobs.js'
import { claimPreviewToken } from './storage.js'

const status = document.getElementById('offline-state')
let registration, runtime
const prepared = new Map()
const reserves = 'playground-offline-vite'

function warm(host) {
  if (!prepared.has(host)) prepared.set(host, warmPreview(host).catch(error => {
    prepared.delete(host)
    throw error
  }))
  return prepared.get(host)
}

// Each Vite worker needs a real, separate origin. A file imported offline
// cannot register a new service worker. Keep two unused origins ready and
// consume them once, under a lock shared by all editor tabs.
function standby() {
  const saved = JSON.parse(localStorage.getItem(reserves) ?? '[]')
  return Array.isArray(saved) ? [...new Set(saved.filter(token =>
    typeof token === 'string' && /^[a-f0-9-]{36}$/.test(token)))].slice(0, 2) : []
}

async function prepareImports() {
  await navigator.locks.request(reserves, async () => {
    const tokens = standby()
    // Revisit the launchers on a new online visit in case the browser
    // evicted a preview origin independently of the editor.
    if (tokens.length === 2 && sessionStorage.getItem(reserves)) return
    while (tokens.length < 2) tokens.push(crypto.randomUUID())
    await Promise.all([4004, 35729, 5173, ...tokens.map(token => 'vite-' + token)].map(warm))
    localStorage.setItem(reserves, JSON.stringify(tokens))
    sessionStorage.setItem(reserves, 'ready')
  })
}

export async function previewToken(db, session, offline = false) {
  if (!session || session.viteToken) return session?.viteToken
  if (offline) {
    // Only spend a reserve when Vite actually starts while disconnected.
    // Reading a bundle, importing plain Node code and failed writes are free.
    return navigator.locks.request(reserves, async () => {
      const tokens = standby()
      const token = tokens.shift()
      if (token) localStorage.setItem(reserves, JSON.stringify(tokens))
      try {
        session.viteToken = await claimPreviewToken(db, session.id, token)
      } finally {
        if (token && token !== session.viteToken) localStorage.setItem(reserves, JSON.stringify([token, ...tokens]))
      }
      if (!session.viteToken) throw Error('Open the playground online once to prepare more Vite previews.')
      return session.viteToken
    })
  }
  session.viteToken = await claimPreviewToken(db, session.id, crypto.randomUUID())
  return session.viteToken
}

async function register() {
  const sw = navigator.serviceWorker
  if (!sw) throw Error('Service workers are unavailable')
  const existing = await sw.getRegistration()
  const cached = existing?.active?.scriptURL === new URL('/offline-worker.js', location.href).href
  if (!navigator.onLine && cached) return existing
  // Registering the same URL can return an older editor, and sw.ready
  // already resolves for that worker. After an IndexedDB upgrade it may no
  // longer be able to open saved sessions. Wait for the new cache.
  const registration = cached ? existing : await sw.register('/offline-worker.js', { updateViaCache: 'none' })
  if (cached && !registration.installing && !registration.waiting) await registration.update()
  const worker = registration.installing ?? registration.waiting ?? registration.active
  if (worker && worker.state !== 'activated') await new Promise((resolve, reject) => {
    function check() {
      if (worker.state === 'activated') resolve()
      if (worker.state === 'redundant') reject(Error('Could not cache the playground runtime'))
    }
    worker.addEventListener('statechange', check)
    check()
  })
  return sw.ready
}

function show(text, state, detail = '') {
  status.textContent = text
  status.dataset.state = state
  status.title = detail
}

export function offlineRuntime() {
  if (!runtime) {
    show('Caching runtime…', 'busy')
    registration = register()
    // An open dev tab uses Vite module URLs. The service worker caches
    // the built URLs for a later reload. Load the driver and WASM that
    // every Node process needs before reporting this tab ready offline.
    const sqlite = import.meta.env.DEV && sqliteModule()
    runtime = Promise.all([registration, sqlite]).then(async ([result]) => {
      try {
        if (navigator.onLine) await prepareImports()
        show(navigator.onLine ? 'Runtime saved offline' : 'Offline', 'ready')
      } catch (error) {
        show('Runtime saved · Preview needs a connection', 'error', error.message)
      }
      return result
    }).catch(error => {
      runtime = undefined
      show('Online only', 'error', error.message)
      throw error
    })
  }
  return runtime
}

// A failed precache (for example a full disk) should not prevent an online
// preview. The smaller worker only handles the virtual HTTP bridge.
export function previewWorker() {
  // An online server needs only the editor worker. A slow or unreachable
  // standby host should never hold up the running application's preview.
  offlineRuntime().catch(() => {})
  return registration.catch(async () => {
    // Keep an existing offline worker if updating it failed.
    const current = await navigator.serviceWorker.getRegistration()
    if (current?.active) return current
    await navigator.serviceWorker.register('/preview-sw.js')
    return navigator.serviceWorker.ready
  })
}

// The editor cannot register a worker on another origin. Visit the standard
// CAP and Vite hosts during installation so first launch can happen offline.
export async function preparePreviews(files, db, session, error) {
  if (error) return show('Packages unavailable offline', 'error', error)
  if (!navigator.onLine) return
  const paths = Object.keys(files)
  const hosts = []
  if (paths.some(path => path.endsWith('node_modules/@sap/cds/package.json'))) hosts.push(4004, 35729)
  if (paths.some(path => path.endsWith('node_modules/vite/package.json'))) hosts.push(5173)
  if (!hosts.length) return
  try {
    hosts.push('vite-' + await previewToken(db, session))
    await Promise.all([offlineRuntime(), ...hosts.map(warm)])
    show('Available offline', 'ready')
  } catch (error) {
    prepared.clear()
    show('Preview needs a connection', 'error', error.message)
  }
}
