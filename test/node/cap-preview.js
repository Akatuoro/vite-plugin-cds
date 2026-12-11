// The service worker gets the page's client ID once. The preview URL carries it
// so routing keeps working if the browser suspends and restarts the worker.
let registration
let current

async function previewRegistration() {
  const serviceWorker = navigator.serviceWorker
  if (!serviceWorker) throw Error('CAP preview requires service workers on HTTPS or localhost')
  await serviceWorker.register('./cap-preview-sw.js')
  const { active, scope } = await serviceWorker.ready
  const client = await new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel()
    const timer = setTimeout(() => {
      port1.close()
      reject(Error('CAP preview service worker did not respond'))
    }, 5000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timer)
      port1.close()
      resolve(data)
    }
    active.postMessage({ type: 'cap-client' }, [port2])
  })

  serviceWorker.addEventListener('message', ({ source, data, ports: [reply] }) => {
    if (source?.scriptURL !== active.scriptURL || data?.type !== 'cap-request' || !reply) return
    if (current?.token === data.token) current.session.request(data.request, reply)
    else {
      reply.postMessage({ status: 410, body: 'CAP preview session ended' })
      reply.close()
    }
  })
  return { client, scope }
}

export async function publishCAP(session) {
  try {
    registration ??= previewRegistration().catch(error => {
      registration = undefined
      throw error
    })
    const { client, scope } = await registration
    const token = crypto.randomUUID()
    current?.session.close()
    current = { token, session }
    return new URL('__cap/' + client + '/' + token + '/', scope).href
  } catch (error) {
    session.close()
    throw error
  }
}
