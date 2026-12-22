import { compact, openEditor, focusTerminal, setCollapsed } from './workspace.js'
import { projectRoot } from '../../node/runtime/project-paths.js'

const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const base = path => path.slice(path.lastIndexOf('/') + 1)
const join = (dir, name) => dir ? dir + '/' + name : name
const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function element(tag, text) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  return node
}

export function createExplorer({ selectFile, changeFile, run, dependency, fileType, isBusy, active, folderKey }) {
  const nav = document.querySelector('nav')
  const tree = document.querySelector('#project-files')
  const error = document.querySelector('#file-error')
  const editor = document.querySelector('.source textarea')
  const menu = document.querySelector('#tree-menu')
  const dialog = document.querySelector('#file-dialog')
  const finder = document.querySelector('#finder')
  const search = finder.querySelector('input')
  const matches = document.querySelector('#matches')
  const rows = new Map()
  const populateFolder = new WeakMap()
  let root, names = [], selected, editing, dragged, target
  let expanded = new Map()
  try { expanded = new Map(JSON.parse(localStorage.getItem(folderKey))) } catch {}

  function saveExpansion() {
    try { localStorage.setItem(folderKey, JSON.stringify([...expanded])) } catch {}
  }

  function folder(row) {
    return row?.tagName === 'SUMMARY'
  }

  function directory(row) {
    return !row ? root : folder(row) ? row.dataset.path : parent(row.dataset.path)
  }

  function reveal(path) {
    const ancestors = []
    for (let dir = parent(path); dir && dir !== root; dir = parent(dir)) ancestors.unshift(dir)
    for (const dir of ancestors) {
      const row = rows.get(dir)
      if (row) {
        populateFolder.get(row)()
        row.parentElement.open = true
      }
    }
    return rows.get(path)
  }

  function select(name, changed) {
    selected?.setAttribute('aria-pressed', 'false')
    selected = changed && name ? reveal(name) : rows.get(name)
    selected?.setAttribute('aria-pressed', 'true')
    if (changed) selected?.scrollIntoView({ block: 'nearest' })
  }

  function open(path) {
    openEditor()
    reveal(path)
    selectFile(path)
    if (compact.matches) setCollapsed(true)
  }

  // Build just the visible level of dependencies. A package can contain thousands of files.
  function render(container, dir, paths) {
    const groups = new Map()
    const files = []
    for (const path of paths) {
      const part = path.slice(dir ? dir.length + 1 : 0)
      if (!part) continue
      const slash = part.indexOf('/')
      if (slash < 0) files.push(path)
      else {
        const child = join(dir, part.slice(0, slash))
        if (!groups.has(child)) groups.set(child, [])
        groups.get(child).push(path)
      }
    }
    for (const path of [...groups.keys()].sort(compare.compare)) {
      const details = element('details')
      const row = element('summary', base(path))
      configure(row, path)
      const children = element('div')
      children.className = 'children'
      details.append(row, children)
      container.append(details)
      let loaded = false
      function populate() {
        if (loaded) return
        loaded = true
        render(children, path, groups.get(path))
      }
      populateFolder.set(row, populate)
      details.open = expanded.get(path) ?? !dependency(path)
      if (details.open) populate()
      details.ontoggle = () => {
        if (!details.isConnected) return
        if (details.open) populate()
        if (details.open !== (expanded.get(path) ?? !dependency(path))) {
          expanded.set(path, details.open)
          saveExpansion()
        }
      }
    }
    for (const path of files.sort(compare.compare)) {
      const row = element('button')
      configure(row, path)
      row.setAttribute('aria-label', path)
      row.setAttribute('aria-pressed', String(active() === path))
      if (active() === path) selected = row
      const type = fileType(path)
      const icon = element('span', type === 'JSON' ? '{}' : type.slice(0, 3))
      icon.className = 'file-icon'
      icon.dataset.type = type
      icon.setAttribute('aria-hidden', 'true')
      row.append(icon, element('span', base(path)))
      row.onclick = () => open(path)
      container.append(row)
    }
  }

  function configure(row, path) {
    row.dataset.path = row.title = path
    row.draggable = !compact.matches && !dependency(path)
    rows.set(path, row)
  }

  function update(dir, next) {
    if (dir === root && next.length === names.length && next.every((name, i) => names[i] === name)) return
    closeSwipe()
    root = dir
    names = next
    document.querySelector('#root').textContent = root || 'playground'
    rows.clear()
    tree.replaceChildren()
    render(tree, root, names)
  }

  function cancel() {
    if (editing) {
      const { row, form } = editing
      editing = undefined
      row?.removeAttribute('hidden')
      form.remove()
    }
    error.textContent = ''
  }

  function edit(dir, directory, from) {
    if (isBusy() || dependency(dir)) return
    cancel()
    openEditor()
    setCollapsed(false)
    const row = from ? reveal(from) : undefined
    const form = element('form')
    form.className = 'inline-edit'
    const field = element('input')
    field.setAttribute('aria-label', directory ? 'Folder name' : 'File name')
    field.placeholder = directory ? 'Folder name' : 'File name'
    field.autocomplete = 'off'
    field.spellcheck = false
    field.required = true
    field.value = from ? base(from) : ''
    form.append(field)
    if (row) {
      row.hidden = true
      const anchor = folder(row) ? row.parentElement : row
      anchor.before(form)
    } else if (dir && dir !== root) {
      const details = reveal(dir).parentElement
      details.open = true
      details.lastElementChild.prepend(form)
    } else tree.prepend(form)
    editing = { row, form }
    field.focus()
    field.setSelectionRange(0, !directory && field.value.lastIndexOf('.') > 0 ? field.value.lastIndexOf('.') : field.value.length)
    field.onkeydown = event => {
      if (event.key === 'Escape') { cancel(); row?.focus() }
    }
    field.onblur = () => { if (!field.disabled && editing?.form === form) cancel() }
    form.onsubmit = async event => {
      event.preventDefault()
      const name = field.value.trim()
      if (!name) return cancel()
      const to = join(from && name.includes('/') ? root : dir, name)
      if (from === to) return cancel()
      field.disabled = true
      try {
        await changeFile({ from, to, directory })
        cancel()
        const created = reveal(to)
        if (directory) {
          created.parentElement.open = true
          created.focus()
        } else {
          if (compact.matches) setCollapsed(true)
          editor.focus()
        }
      } catch (reason) {
        field.disabled = false
        error.textContent = reason.message
        field.focus()
      }
    }
  }

  function remove(path, directory) {
    dialog.querySelector('p').textContent = 'Delete “' + path + '”' + (directory ? ' and all its contents' : '') + '? This cannot be undone.'
    dialog.returnValue = ''
    dialog.onclose = async () => {
      if (dialog.returnValue !== 'delete') return
      try { await changeFile({ from: path, directory }) }
      catch (reason) { error.textContent = reason.message }
    }
    dialog.showModal()
  }

  document.querySelector('#collapse-all').onclick = () => {
    cancel()
    for (const row of tree.querySelectorAll('summary')) {
      expanded.set(row.dataset.path, false)
      row.parentElement.open = false
    }
    saveExpansion()
  }
  document.querySelector('#new-file').onclick = () => edit(root, false)
  document.querySelector('#rename-file').onclick = () => edit(parent(active()), false, active())
  document.querySelector('#delete-file').onclick = () => remove(active(), false)

  function context(row, x, y) {
    closeSwipe()
    cancel()
    const path = row?.dataset.path ?? root
    const dir = directory(row)
    const locked = dependency(path)
    for (const button of menu.querySelectorAll('button')) {
      const action = button.dataset.action
      const existing = ['rename', 'delete'].includes(action)
      button.hidden = (existing && !row) || (locked && !['copy','terminal'].includes(action))
      button.disabled = isBusy() && action !== 'copy'
      button.onclick = async () => {
        try {
          if (action === 'file' || action === 'folder') edit(dir, action === 'folder')
          if (action === 'rename') edit(parent(path), folder(row), path)
          if (action === 'delete') remove(path, folder(row))
          if (action === 'copy') await navigator.clipboard.writeText(join(projectRoot, path))
          if (action === 'terminal') {
            focusTerminal()
            await run("cd '" + join(projectRoot, dir).replaceAll("'", "'\\''") + "'")
          }
        } catch (reason) { error.textContent = reason.message }
      }
    }
    menu.showPopover()
    menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 5)) + 'px'
    menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 5)) + 'px'
    menu.querySelector('button:not([hidden]):enabled')?.focus()
  }

  nav.oncontextmenu = event => {
    if (event.target.matches('input')) return
    event.preventDefault()
    const row = event.target.closest('[data-path]')
    const show = () => context(row, event.clientX, event.clientY)
    // On macOS the right button can still be down and its release dismisses a new popover.
    if (event.buttons & 2) document.addEventListener('pointerup', show, { once: true })
    else show()
  }
  tree.onkeydown = event => {
    const row = event.target.closest('[data-path]')
    if (!row || event.altKey || event.metaKey || event.ctrlKey) return
    const key = event.key
    if (key === 'F2' || (key === 'Enter' && navigator.platform.startsWith('Mac'))) {
      if (dependency(row.dataset.path)) return
      event.preventDefault()
      edit(parent(row.dataset.path), folder(row), row.dataset.path)
      return
    }
    if (!key.startsWith('Arrow')) return
    event.preventDefault()
    const visible = [...tree.querySelectorAll('[data-path]')].filter(item => item.getClientRects().length)
    const index = visible.indexOf(row)
    const details = folder(row) && row.parentElement
    if (key === 'ArrowDown') visible[index + 1]?.focus()
    if (key === 'ArrowUp') visible[index - 1]?.focus()
    if (key === 'ArrowLeft') {
      if (details?.open) details.open = false
      else rows.get(parent(row.dataset.path))?.focus()
    }
    if (key === 'ArrowRight' && details) {
      if (details.open) details.querySelector('.children [data-path]')?.focus()
      else details.open = true
    }
  }

  const files = tree.parentElement
  const actions = element('div')
  actions.className = 'swipe-actions'
  const rename = element('button', 'Rename')
  const del = element('button', 'Delete')
  actions.append(rename, del)
  let swipe, revealed, suppressClick

  function closeSwipe() {
    revealed?.style.removeProperty('--reveal')
    actions.remove()
    revealed = swipe = undefined
  }

  actions.onclick = event => {
    const row = revealed
    if (!row || isBusy()) return closeSwipe()
    const path = row.dataset.path
    closeSwipe()
    if (event.target === rename) edit(parent(path), folder(row), path)
    if (event.target === del) remove(path, folder(row))
  }

  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button) return
    suppressClick = false
    if (!compact.matches || actions.contains(event.target)) return
    const row = event.target.closest('#project-files [data-path]')
    if (revealed !== row) closeSwipe()
    if (!row || dependency(row.dataset.path) || isBusy()) return
    swipe = { row, id: event.pointerId, x: event.clientX, y: event.clientY, open: !!revealed }
  })

  tree.onpointermove = event => {
    if (event.pointerId !== swipe?.id) return
    const dx = swipe.x - event.clientX
    const dy = swipe.y - event.clientY
    if (!swipe.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return
      if (Math.abs(dx) <= Math.abs(dy) || (!swipe.open && dx < 0)) return closeSwipe()
      tree.setPointerCapture(event.pointerId)
      swipe.dragging = suppressClick = true
      revealed = swipe.row
      const rect = revealed.getBoundingClientRect()
      actions.style.top = rect.top - files.getBoundingClientRect().top + files.scrollTop + 'px'
      actions.style.height = rect.height + 'px'
      files.append(actions)
      swipe.width = actions.offsetWidth
    }
    const width = swipe.width
    swipe.distance = Math.max(0, Math.min(width, (swipe.open ? width : 0) + dx))
    revealed.style.setProperty('--reveal', swipe.distance + 'px')
    actions.style.translate = width - swipe.distance + 'px'
  }

  tree.onpointerup = event => {
    if (event.pointerId !== swipe?.id) return
    if (swipe.open) suppressClick = true
    if (!swipe.dragging || swipe.distance < swipe.width / 3) return closeSwipe()
    revealed.style.setProperty('--reveal', swipe.width + 'px')
    actions.style.translate = '0px'
    swipe = undefined
  }
  // A swipe can still synthesize a click on the original file or folder.
  tree.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return
    event.preventDefault()
    event.stopPropagation()
  }, true)
  tree.onpointercancel = files.onscroll = closeSwipe
  nav.addEventListener('keydown', event => {
    if (revealed && event.key === 'Escape') event.preventDefault()
    if (!actions.contains(event.target) || event.key === 'Escape') closeSwipe()
  })
  compact.addEventListener('change', () => {
    closeSwipe()
    for (const [path, row] of rows) row.draggable = !compact.matches && !dependency(path)
  })

  function clearDrop() {
    target?.classList.remove('drop')
    target = undefined
  }
  tree.ondragstart = event => {
    const row = event.target.closest('[data-path]')
    if (!row || !row.draggable) return
    dragged = { from: row.dataset.path, directory: folder(row) }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', dragged.from)
  }
  nav.ondragover = event => {
    if (!dragged && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const row = event.target.closest('[data-path]')
    clearDrop()
    const dir = directory(row)
    if (isBusy() || dependency(dir)) {
      event.dataTransfer.dropEffect = 'none'
      return
    }
    event.dataTransfer.dropEffect = dragged ? 'move' : 'copy'
    target = rows.get(dir) ?? nav
    target.classList.add('drop')
  }
  nav.ondragleave = event => { if (!nav.contains(event.relatedTarget)) clearDrop() }
  document.addEventListener('dragend', () => { dragged = undefined; clearDrop() })
  nav.ondrop = async event => {
    event.preventDefault()
    const dir = directory(event.target.closest('[data-path]'))
    clearDrop()
    cancel()
    if (dependency(dir)) return
    try {
      if (dragged) {
        const to = join(dir, base(dragged.from))
        if (to !== dragged.from) await changeFile({ ...dragged, to })
      } else {
        for (const file of [...event.dataTransfer.files]) {
          const content = new Uint8Array(await file.arrayBuffer())
          await changeFile({ to: join(dir, file.name), content })
        }
      }
    } catch (reason) { error.textContent = reason.message }
    finally { dragged = undefined }
  }

  let index = 0
  function highlight(next) {
    const buttons = matches.children
    if (!buttons.length) return
    index = (next + buttons.length) % buttons.length
    for (const button of buttons) button.classList.toggle('highlight', button === buttons[index])
    buttons[index].scrollIntoView({ block: 'nearest' })
  }
  search.oninput = () => {
    matches.replaceChildren()
    const query = search.value.toLowerCase()
    for (const path of names) {
      if (path.endsWith('/') || (dependency(path) && !dependency(root)) || !path.toLowerCase().includes(query)) continue
      const button = element('button', path)
      button.onclick = () => { finder.close(); open(path); editor.focus() }
      matches.append(button)
      if (matches.childElementCount === 50) break
    }
    if (!matches.childElementCount) matches.textContent = 'No matching files'
    highlight(0)
  }
  search.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      matches.children[index]?.click()
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      highlight(index + (event.key === 'ArrowUp' ? -1 : 1))
    }
  }
  function find() {
    cancel()
    finder.showModal()
    search.value = ''
    search.oninput()
    search.focus()
  }
  document.querySelector('#find-file').onclick = find
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p' && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      find()
    }
  })
  return { update, select }
}
