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
  function navigate(url) {
    const target = new URL(url)
    if (!previewHosts.matches(target) || target.origin + '/' !== home) {
      throw Error('Invalid preview origin')
    }
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox')
    frame.src = url
    frame.removeAttribute('srcdoc')
  }

  const signOut = document.querySelector('#sign-out')
  signOut.addEventListener('click', () => { if (home) navigate(home) })

  return {
    controls: { origins, signOut, dialog: document.querySelector('#basic-auth') },
    open(url) { home = url; markActive(); navigate(url) },
    reset() { home = undefined; markActive() },
    home() { if (home) navigate(home) },
  }
}
