const get = id => document.getElementById(id)
const source = get('db-source')
const tables = get('db-table')
const message = get('db-message')
const sql = get('db-sql')
const grid = get('db-data').querySelector('table')
const previous = get('db-prev')
const next = get('db-next')
const dialog = get('db-edit')
const quote = name => '"' + name.replaceAll('"', '""') + '"'
const equal = (a, b) => a === b || a.length === b.length && a.every((byte, i) => byte === b[i])

export function databaseExplorer(execute, { files, save }) {
  let db, table, revision = 0, customSQL = false
  const pages = [0]
  const offset = () => pages.at(-1)
  let choices = []
  const copies = new Map()

  function status(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }
  function clear() {
    grid.replaceChildren()
    previous.hidden = next.hidden = true
    status('')
  }

  async function action(callback) {
    const id = ++revision
    const buttons = document.querySelectorAll('#database-view button, #database-view select')
    for (const button of buttons) button.disabled = true
    try { await callback(() => id === revision) }
    catch (error) { if (id === revision) status(error.message, true) }
    finally {
      if (id === revision) for (const button of buttons) button.disabled = false
    }
  }

  function edit(row, index, columns, keys) {
    const target = db, selected = table, value = row[index]
    const input = get('db-value')
    const empty = get('db-null')
    const alert = dialog.querySelector('[role=alert]')
    get('db-caption').textContent = 'Edit ' + columns[index]
    input.value = value ?? ''
    empty.checked = input.disabled = value === null
    empty.onchange = () => { input.disabled = empty.checked }
    alert.textContent = ''
    dialog.onsubmit = async event => {
      if (event.submitter?.value !== 'save') return
      event.preventDefault()
      const fields = [...new Set([...keys, index])]
      const where = fields.map(i => quote(columns[i]) + ' IS ?').join(' AND ')
      try {
        event.submitter.disabled = true
        const update = 'UPDATE ' + quote(selected) + ' SET ' + quote(columns[index]) + ' = ? WHERE ' + where
        const result = await target.query(update, [empty.checked ? null : input.value, ...fields.map(i => row[i])])
        if (!result.changes) throw Error('This row changed. Refresh the table before editing.')
        dialog.close()
        await browse()
      } catch (error) { alert.textContent = error.message }
      finally { event.submitter.disabled = false }
    }
    dialog.showModal()
  }

  function render({ rows, columns, elapsed, changes, more }, primary = []) {
    clear()
    const keys = primary.map(name => columns.indexOf(name))
    const editable = keys.length && !keys.includes(-1)
    if (columns.length) {
      const header = grid.createTHead().insertRow()
      for (const name of columns) {
        const th = document.createElement('th')
        th.textContent = name
        if (primary.includes(name)) th.title = 'Primary key'
        header.append(th)
      }
      const body = grid.createTBody()
      for (const row of rows) {
        const tr = body.insertRow()
        for (const [i, value] of row.entries()) {
          const td = tr.insertCell()
          const blob = value instanceof Uint8Array
          const text = blob ? 'BLOB · ' + value.length + ' B' : value === null ? 'NULL' : String(value)
          const canEdit = editable && !blob && keys.every(k => row[k] !== null)
          const content = canEdit ? document.createElement('button') : td
          content.textContent = text
          content.title = canEdit ? 'Edit ' + columns[i] + ' · ' + text : text
          if (value === null) content.classList.add('null')
          if (canEdit) {
            content.onclick = () => edit(row, i, columns, keys)
            td.append(content)
          }
        }
      }
    }
    const count = columns.length ? (offset() ? (offset() + 1) + '–' + (offset() + rows.length) : rows.length) +
      (more ? '+' : '') + ' rows' : changes + ' changes'
    status(more && !rows.length ? 'A row exceeds 1 MiB. Select fewer columns.' :
      count + ' · ' + elapsed + ' ms' + (editable && rows.length ? ' · Click a cell to edit' : ''))
    previous.hidden = !table || !offset()
    next.hidden = !table || !more || !rows.length
    get('db-data').scrollTop = 0
  }

  async function list(active) {
    const items = []
    let batch
    do {
      batch = await db.query("SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 101 OFFSET ?", [items.length])
      if (!active()) return
      items.push(...batch.rows)
    } while (batch.more && batch.rows.length && items.length < 5000)
    tables.replaceChildren(new Option('Tables and views (' + items.length + ')', ''))
    for (const [name, type] of items) tables.add(new Option(name + (type === 'view' ? ' · view' : ''), name))
    if (table) tables.value = table
    if (!tables.value) table = ''
  }

  async function load(active) {
    clear()
    if (!table) {
      get('db-editor').open = true
      status(tables.length > 1 ? 'Choose a table or run a query.' : 'No tables yet. Create one with SQL.')
      return
    }
    const name = quote(table)
    const info = await db.query('PRAGMA table_info(' + name + ')')
    if (!active()) return
    const query = 'SELECT * FROM ' + name + ' LIMIT 101 OFFSET ' + offset()
    const result = await db.query(query)
    if (!active()) return
    if (!customSQL) sql.value = query
    const primary = info.more ? [] : info.rows.filter(row => row[5]).map(row => row[1])
    render(result, primary)
  }

  const browse = () => action(load)
  function select(index, retain, reload) {
    return action(async active => {
      clear()
      tables.replaceChildren()
      const choice = choices[index]
      if (!retain) {
        customSQL = false
        sql.value = ''
        table = ''
        pages.length = 1
      }
      let copy = copies.get(choice.name)
      let stale = false
      if (!choice.pid && copy && !equal(choice.bytes, copy.bytes)) {
        // A script can update a file while its private copy is open. Refresh
        // clean copies immediately, and protect any edits in the SQL editor.
        const edited = !equal(await copy.db.export(), copy.bytes)
        if (!active()) return
        if (edited && !(reload && confirm('Discard edits in this copy and reload ' + choice.name + '?'))) stale = true
        else {
          copy.db.close()
          copies.delete(choice.name)
          copy = undefined
        }
      }
      if (!choice.pid && !copy) {
        const opened = await execute.openDatabase(choice.bytes)
        if (!active()) return opened.close()
        copy = { db: opened, bytes: choice.bytes }
        copies.set(choice.name, copy)
      }
      db = choice.pid ? choice : copy.db
      get('db-scope').textContent = choice.pid
        ? 'Live connection · Edits and SQL affect the running app.'
        : stale ? 'The file changed. Save your edits as a copy or refresh to reload the file.'
        : 'Private copy · Save a .sqlite file to keep edits with your project.'
      await list(active)
      if (active()) await load(active)
    })
  }
  function refresh(reload = false) {
    const selected = choices[source.selectedIndex]
    choices = execute.databases()
    for (const [name, bytes] of files()) {
      if (/\.(?:sqlite3?|db)$/i.test(name) && bytes instanceof Uint8Array) choices.push({ name, bytes })
    }
    choices.push({ name: 'New in-memory database', bytes: new Uint8Array() })
    source.replaceChildren(...choices.map(({ pid, name }, i) => new Option(pid ? 'PID ' + pid + ' · ' + name : name, i)))
    const prior = choices.findIndex(item => item === selected || (!item.pid && !selected?.pid && selected?.name === item.name))
    source.selectedIndex = Math.max(0, prior)
    return select(source.selectedIndex, prior >= 0, reload)
  }
  source.onchange = () => select(source.selectedIndex, false)
  tables.onchange = () => {
    table = tables.value
    pages.length = 1
    customSQL = false
    browse()
  }
  previous.onclick = () => { pages.pop(); browse() }
  next.onclick = () => { pages.push(offset() + grid.tBodies[0].rows.length); browse() }
  sql.oninput = () => { customSQL = true }
  get('db-refresh').onclick = () => refresh(true)
  get('db-run').onclick = () => action(async active => {
    if (!sql.value.trim()) throw Error('Enter some SQL first.')
    table = ''
    pages.length = 1
    clear()
    const result = await db.query(sql.value)
    if (!active()) return
    await list(active)
    if (active()) render(result)
  })
  sql.onkeydown = event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      get('db-run').click()
    }
  }
  get('db-save').onclick = () => action(async active => {
    const bytes = await db.export()
    if (!active()) return
    const name = await save(bytes, 'database', 'sqlite')
    if (active()) status('Saved ' + name)
  })
  get('db-download').onclick = () => action(async active => {
    const bytes = await db.export()
    if (!active()) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.sqlite3' }))
    link.download = 'database.sqlite'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  })

  return {
    refresh,
    reset() {
      revision++
      for (const copy of copies.values()) copy.db.close()
      copies.clear()
      choices = []
      db = undefined
      source.replaceChildren()
      tables.replaceChildren()
      sql.value = ''
      if (dialog.open) dialog.close()
      clear()
    },
  }
}
