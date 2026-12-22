import assert from 'node:assert/strict'
import test from 'node:test'
import { createSqliteDriver } from './sqlite-driver.js'

test('named SQLite images publish committed writes, including pending writes at close, and exclude rollbacks', async () => {
  let image = new Uint8Array()
  const Database = await createSqliteDriver(undefined, undefined, name => ({
    name, bytes: image, write(bytes) { image = bytes },
  })).initialized
  const open = () => new Database('seed.sqlite')
  const rows = db => db.prepare('SELECT * FROM books').all()
  const db = open()
  db.exec("CREATE TABLE books(title TEXT); INSERT INTO books VALUES('Test')")
  await Promise.resolve()
  const initial = open()
  assert.deepEqual(rows(initial), [{ title: 'Test' }])
  initial.close()
  db.exec("BEGIN; UPDATE books SET title='Changed'")
  await Promise.resolve()
  const concurrent = open()
  assert.deepEqual(rows(concurrent), [{ title: 'Test' }])
  concurrent.close()
  db.exec("COMMIT; BEGIN; DELETE FROM books")
  await Promise.resolve()
  db.exec('ROLLBACK')
  await Promise.resolve()
  const committed = open()
  assert.deepEqual(rows(committed), [{ title: 'Changed' }])
  committed.close()
  db.exec("INSERT INTO books VALUES('Another'); BEGIN; DELETE FROM books")
  db.close()
  const reopened = open()
  assert.deepEqual(rows(reopened), [{ title: 'Changed' }, { title: 'Another' }])
  reopened.close()
})
