import { previewAuth } from './preview.js'

export function httpFrame(frame) {
  let home
  const origins = document.querySelector('#origins')
  function markActive() {
    for (const link of origins.querySelectorAll('a')) {
      if (link.href === home) link.setAttribute('aria-current', 'location')
      else link.removeAttribute('aria-current')
    }
  }
  new MutationObserver(markActive).observe(origins, { childList: true })
  const dialog = document.querySelector('#basic-auth')
  const form = dialog.querySelector('form')
  const signOut = document.querySelector('#sign-out')
  dialog.querySelector('button[type=button]').onclick = () => dialog.close()
  dialog.onclose = () => form.reset()
  function signIn(base, port, path, authorize) {
    if (home !== base || !frame.src.startsWith(base) || dialog.open) return
    const url = new URL(base + path.slice(1)).href
    if (!url.startsWith(home)) return
    dialog.querySelector('strong').textContent = port
    form.onsubmit = event => {
      event.preventDefault()
      authorize(form.elements.username.value, form.elements.password.value)
      dialog.close()
      signOut.hidden = false
      navigate(url)
    }
    dialog.showModal()
  }
  function clearAuth() {
    previewAuth(signIn)
    signOut.hidden = true
    dialog.close()
  }
  signOut.onclick = () => {
    clearAuth()
    navigate(home)
  }

  function navigate(url) {
    const target = new URL(url)
    if (target.origin === location.origin || target.protocol !== location.protocol || target.port !== location.port ||
        !/^\d{1,5}-[0-9a-f]{32}\.localhost$/.test(target.hostname) || target.origin + '/' !== home) {
      throw Error('Invalid preview origin')
    }
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox')
    frame.src = url
    frame.removeAttribute('srcdoc')
  }

  return {
    open(url) { clearAuth(); home = url; markActive(); navigate(url) },
    reset() { clearAuth(); home = undefined; markActive() },
    home() { if (home) navigate(home) },
  }
}
