const main = document.querySelector('main')
const nav = document.querySelector('nav')
const editor = document.querySelector('.editor-panel')
const preview = document.querySelector('.preview-panel')
const footer = document.querySelector('footer')
const bar = document.querySelector('.terminal-heading')
const consoleBody = document.querySelector('.terminal-body')
const input = footer.querySelector('form input')
const minimize = document.querySelector('#minimize')
const restore = document.querySelector('#restore-terminal')
const terminalLabel = document.querySelector('#toggle')
const clear = document.querySelector('#clear')
const openEditorButton = document.querySelector('#open-editor')
const reopen = document.querySelector('#reopen')
const collapse = document.querySelector('#collapse')
export const compact = matchMedia('(max-width: 760px)')
const topbar = document.querySelector('.topbar')
const actions = document.querySelector('.file-actions')
const heading = document.querySelector('.editor-heading')
const shade = document.querySelector('#shade')
let mode = 'normal'
let showingPreview = false
let hasPreview = false

export function scrollOutput() {
  consoleBody.scrollTop = consoleBody.scrollHeight
}

// Keep the prompt in view when a virtual keyboard reduces the available height.
new ResizeObserver(() => {
  if (document.activeElement === input) scrollOutput()
}).observe(consoleBody)
input.addEventListener('focus', scrollOutput)

function layout(next = mode) {
  if (compact.matches && next === 'min' && editor.hidden && preview.hidden) editor.hidden = false
  const empty = editor.hidden && preview.hidden
  main.classList.toggle('show-preview', showingPreview && !preview.hidden)
  mode = empty && next === 'max' ? 'normal' : next
  const mini = mode === 'min'
  main.hidden = mode === 'max' || (empty && !mini)
  document.querySelector('#empty').hidden = !empty
  footer.classList.toggle('full', main.hidden)
  if (mini && document.activeElement === input) input.blur()
  consoleBody.hidden = minimize.hidden = clear.hidden = mini
  openEditorButton.hidden = !main.hidden && !editor.hidden && !(compact.matches && showingPreview)
  reopen.hidden = !hasPreview || (!main.hidden && !preview.hidden && (!compact.matches || showingPreview))
  restore.hidden = !mini
  terminalLabel.title = mode !== 'normal' || (empty && compact.matches)
    ? 'Restore terminal' : empty ? 'Focus terminal' : 'Maximize terminal'
  scrollOutput()
}

function toggle() {
  if (compact.matches && main.hidden) {
    if (preview.hidden) editor.hidden = false
    layout('normal')
  } else layout(mode === 'normal' ? 'max' : 'normal')
  if (!compact.matches) input.focus()
}

export function setCollapsed(value) {
  nav.hidden = value
  shade.hidden = !compact.matches || value
  collapse.setAttribute('aria-expanded', String(!value))
  if (!compact.matches) (value ? heading : nav.querySelector('.panel-heading')).prepend(collapse)
}

function adapt() {
  // Keep the live iframe in place. Only the explorer and file actions move.
  if (compact.matches) {
    topbar.prepend(collapse)
    topbar.append(actions)
    shade.after(nav)
  } else {
    heading.append(actions)
    main.insertBefore(nav, editor)
  }
  setCollapsed(compact.matches || editor.hidden)
  layout()
}
compact.addEventListener('change', adapt)
collapse.onclick = () => setCollapsed(!nav.hidden)
shade.onclick = document.querySelector('#close-drawer').onclick = () => setCollapsed(true)
document.addEventListener('keydown', event => {
  if (compact.matches && event.key === 'Escape' && !nav.hidden && !event.defaultPrevented &&
      !event.target.matches('input') && !document.querySelector('dialog[open], :popover-open')) setCollapsed(true)
})

document.querySelector('#menu-files').onclick = () => setCollapsed(false)
openEditorButton.onclick = openEditor
document.querySelector('#project-menu').addEventListener('beforetoggle', event => {
  if (event.newState === 'open') document.querySelector('#examples').open = false
})
document.querySelector('#menu-terminal').onclick = () => layout('max')
document.querySelector('#current-file').onclick = () => {
  editor.hidden = false
  showingPreview = false
  layout(main.hidden ? 'normal' : mode)
}

const resize = document.querySelector('#resize')
function width(value) {
  const size = Math.min(520, Math.max(160, value))
  nav.style.setProperty('--width', size + 'px')
  resize.setAttribute('aria-valuenow', size)
}
try {
  const saved = Number(localStorage.getItem('explorer-width'))
  if (saved) width(saved)
} catch {}
function rememberWidth() {
  try { localStorage.setItem('explorer-width', nav.offsetWidth) } catch {}
}
resize.onpointerdown = event => {
  if (event.button) return
  resize.setPointerCapture(event.pointerId)
  resize.onpointermove = move => width(move.clientX - nav.getBoundingClientRect().left)
  resize.onlostpointercapture = () => {
    resize.onpointermove = null
    rememberWidth()
  }
}
resize.onkeydown = event => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  width(nav.offsetWidth + (event.key === 'ArrowLeft' ? -16 : 16))
  rememberWidth()
}
document.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'b' || document.querySelector('dialog[open]')) return
  event.preventDefault()
  if (!compact.matches && (editor.hidden || main.hidden)) {
    openEditor()
    setCollapsed(false)
  } else collapse.click()
})

export function showOutput() {
  if (compact.matches && mode === 'min') layout('normal')
}

export function focusTerminal() {
  if (compact.matches) setCollapsed(true)
  layout('normal')
  input.focus()
}

export function openEditor() {
  if (editor.hidden || compact.matches) setCollapsed(compact.matches)
  editor.hidden = false
  showingPreview = false
  layout(compact.matches && mode === 'min' ? 'min' : 'normal')
}

export function showPreviewPanel() {
  preview.hidden = false
  hasPreview = showingPreview = true
  if (compact.matches) setCollapsed(true)
  layout(compact.matches ? 'min' : 'normal')
}

export function removePreview() {
  hasPreview = showingPreview = false
  preview.hidden = true
  if (compact.matches && mode === 'min') return layout('normal')
  layout()
}

document.querySelector('#close-editor').onclick = () => {
  nav.hidden = editor.hidden = true
  showingPreview = !preview.hidden
  layout()
  input.focus()
}
document.querySelector('#close-preview').onclick = () => {
  showingPreview = false
  preview.hidden = true
  if (compact.matches) editor.hidden = false
  layout()
  if (!compact.matches) input.focus()
}
reopen.onclick = showPreviewPanel
minimize.onclick = () => layout('min')
restore.onclick = terminalLabel.onclick = toggle
document.querySelector('#restore').onclick = toggle
bar.ondblclick = event => { if (!compact.matches && event.target === bar) toggle() }

// On phones the header follows the finger, then snaps to one of three heights.
function dragDrawer(event) {
  const start = event.clientY
  const height = footer.offsetHeight
  const previous = main.hidden ? 'max' : mode
  const minimum = bar.offsetHeight
  const maximum = main.offsetHeight + height
  const wasEmpty = editor.hidden && preview.hidden
  let moved = false
  function move(pointer) {
    const delta = start - pointer.clientY
    if (!moved && Math.abs(delta) < 6) return
    if (!moved) {
      moved = true
      footer.classList.add('dragging')
      bar.setPointerCapture(event.pointerId)
      if (wasEmpty) editor.hidden = false
      main.hidden = consoleBody.hidden = false
    }
    const size = Math.max(minimum, Math.min(maximum, height + delta))
    footer.style.setProperty('--drag-height', size + 'px')
    scrollOutput()
  }
  function finish(pointer) {
    bar.onpointermove = bar.onpointerup = bar.onpointercancel = bar.onlostpointercapture = null
    if (!moved) return
    footer.classList.remove('dragging')
    footer.style.removeProperty('--drag-height')
    const delta = pointer.type === 'pointerup' ? start - pointer.clientY : 0
    const steps = ['min', 'normal', 'max']
    let next = previous
    if (Math.abs(delta) > 24) {
      const distance = Math.abs(delta) > maximum * .55 ? 2 : 1
      next = steps[Math.max(0, Math.min(2, steps.indexOf(previous) + Math.sign(delta) * distance))]
    }
    if (wasEmpty && next === 'max') editor.hidden = true
    layout(next)
  }
  bar.onpointermove = move
  bar.onpointerup = bar.onpointercancel = finish
  bar.onlostpointercapture = pointer => { if (pointer.target === bar) finish(pointer) }
}
bar.onpointerdown = event => {
  if (compact.matches && !event.button && event.isPrimary) {
    event.target.setPointerCapture(event.pointerId)
    return dragDrawer(event)
  }
  if (event.target !== bar || mode !== 'normal' || main.hidden || event.button) return
  const offset = event.clientY - footer.getBoundingClientRect().top
  bar.setPointerCapture(event.pointerId)
  bar.onpointermove = move => {
    footer.style.setProperty('--height', innerHeight - move.clientY + offset + 'px')
    scrollOutput()
  }
  bar.onlostpointercapture = () => { bar.onpointermove = null }
}
consoleBody.onclick = event => {
  if (!event.target.closest('button, input') && !getSelection().toString()) input.focus()
}
for (const menu of document.querySelectorAll('[popover]:not(#point-history, #sessions)')) {
  menu.onclick = event => { if (event.target.closest('button')) menu.hidePopover() }
}
adapt()

// Some mobile browsers shrink only the visual viewport for the keyboard.
function fitKeyboard() {
  const viewport = window.visualViewport
  if (compact.matches && viewport?.scale === 1) {
    document.body.style.setProperty('--visible-height', viewport.height + 'px')
  } else document.body.style.removeProperty('--visible-height')
}
window.visualViewport?.addEventListener('resize', fitKeyboard)
compact.addEventListener('change', fitKeyboard)
fitKeyboard()
