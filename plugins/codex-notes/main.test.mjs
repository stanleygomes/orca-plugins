import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNotes } from './main.mjs'

test('reads the Codex Notes index and saves shared Markdown while detecting external changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-notes-orca-'))
  try {
    const path = join(dir, 'hello.md')
    await writeFile(path, 'original')
    const metadata = { notes: [{ id: '1', title: 'Hello', filePath: path, isFavorite: true, color: 'red' }] }
    await writeFile(join(dir, 'notes.json'), JSON.stringify(metadata))
    const notes = createNotes(dir)
    assert.equal((await notes.list())[0].favorite, true)
    const opened = await notes.open({ path })
    await notes.save({ path, content: 'edited in Orca', revision: opened.revision })
    assert.equal(await readFile(path, 'utf8'), 'edited in Orca')
    await assert.rejects(notes.save({ path, content: 'stale', revision: opened.revision }), /changed on disk/)
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'notes.json'), 'utf8')), metadata)
    await assert.rejects(notes.open({ path: join(dir, 'other.md') }), /no longer/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('persists and clears the last opened note without touching notes.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-notes-orca-'))
  try {
    const path = join(dir, 'hello.md')
    await writeFile(path, 'original')
    const metadata = { notes: [{ id: '1', title: 'Hello', filePath: path }] }
    await writeFile(join(dir, 'notes.json'), JSON.stringify(metadata))
    const notes = createNotes(dir)
    assert.deepEqual(await notes.state(), { lastPath: null })
    await notes.open({ path })
    assert.deepEqual(await notes.state(), { lastPath: path })
    await notes.setState({ lastPath: null })
    assert.deepEqual(await notes.state(), { lastPath: null })
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'notes.json'), 'utf8')), metadata)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('creates, favorites, renames, and deletes notes compatibly with notes.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-notes-orca-'))
  try {
    const notes = createNotes(dir)
    const created = await notes.create({ title: 'My Note' })
    assert.equal(created.note.title, 'My Note')
    assert.equal(created.note.path, join(dir, 'my-note.md'))
    assert.equal((await notes.state()).lastPath, created.note.path)

    const fav = await notes.favorite({ path: created.note.path })
    assert.equal(fav.note.favorite, true)

    const renamed = await notes.rename({ path: created.note.path, title: 'Renamed Note' })
    assert.equal(renamed.note.path, join(dir, 'renamed-note.md'))
    assert.equal((await notes.state()).lastPath, renamed.note.path)

    const second = await notes.create({ title: 'Second' })
    await assert.rejects(notes.rename({ path: renamed.note.path, title: 'Second' }), /already exists/)

    await notes.remove({ path: renamed.note.path })
    assert.deepEqual((await notes.list()).map((n) => n.title), ['Second'])
    await notes.remove({ path: second.note.path })
    assert.equal((await notes.state()).lastPath, null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('missing index is empty and invalid index reports an error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-notes-orca-'))
  try {
    const notes = createNotes(dir)
    assert.deepEqual(await notes.list(), [])
    await writeFile(join(dir, 'notes.json'), '{')
    await assert.rejects(notes.list(), /Could not read notes.json/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
