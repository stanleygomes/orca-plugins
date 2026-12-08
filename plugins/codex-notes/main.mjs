import { mkdir, readFile, rename as fsRename, stat, unlink, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const directory = join(homedir(), '.codex-notes')
const digest = (content) => createHash('sha256').update(content).digest('hex')

function sanitizeFileName(title) {
  const normalized = title
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/ /g, '-')
    .toLowerCase()
  return `${normalized || 'note-' + Date.now()}.md`
}

export function createNotes(dir = directory) {
  const indexPath = join(dir, 'notes.json')
  const statePath = join(dir, '.orca-state.json')

  async function readMetadata({ allowMissing = true } = {}) {
    try {
      const metadata = JSON.parse(await readFile(indexPath, 'utf8'))
      if (!Array.isArray(metadata.notes)) throw new Error('Invalid notes.json: notes must be an array.')
      return metadata
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') {
        return {
          description: `Codex Notes Metadata file. You can copy this file and your notes to another machine. Your notes are stored in the same folder: ${dir}`,
          notes: [],
        }
      }
      if (error.message.startsWith('Invalid notes.json')) throw error
      throw new Error('Could not read notes.json: ' + error.message)
    }
  }

  async function writeMetadata(metadata) {
    await mkdir(dir, { recursive: true })
    await writeFile(indexPath, JSON.stringify(metadata, null, 2) + '\n', 'utf8')
  }

  async function state() {
    try {
      const parsed = JSON.parse(await readFile(statePath, 'utf8'))
      return { lastPath: typeof parsed.lastPath === 'string' ? parsed.lastPath : null }
    } catch {
      return { lastPath: null }
    }
  }

  async function setState(input = {}) {
    const lastPath = input?.lastPath ?? null
    if (lastPath !== null && typeof lastPath !== 'string') throw new Error('Invalid state.')
    await mkdir(dir, { recursive: true })
    await writeFile(statePath, JSON.stringify({ lastPath }, null, 2) + '\n', 'utf8')
    return { lastPath }
  }

  function toSummary(note) {
    return {
      id: note.id,
      title: note.title,
      path: note.filePath,
      favorite: !!note.isFavorite,
      color: note.color || 'NONE',
      updatedAt: note.updatedAt || 0,
    }
  }

  async function list() {
    const metadata = await readMetadata()
    return metadata.notes
      .filter((note) => typeof note.filePath === 'string' && typeof note.title === 'string')
      .map(toSummary)
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.title.localeCompare(b.title))
  }

  async function find(path) {
    if (typeof path !== 'string') throw new Error('Invalid note path.')
    const note = (await list()).find((item) => item.path === path)
    if (!note) throw new Error('Note is no longer in notes.json. Refresh the list.')
    return note
  }

  async function open({ path }) {
    const note = await find(path)
    const content = await readFile(note.path, 'utf8')
    await setState({ lastPath: note.path }).catch(() => {})
    return { note, content, revision: digest(content) }
  }

  async function save({ path, content, revision }) {
    if (typeof content !== 'string' || typeof revision !== 'string') throw new Error('Invalid save request.')
    const note = await find(path)
    const current = await readFile(note.path, 'utf8')
    if (digest(current) !== revision) throw new Error('This note changed on disk. Copy your edits, then reload the note before saving.')
    await writeFile(note.path, content, 'utf8')
    return { revision: digest(content) }
  }

  async function create({ title, content = '' } = {}) {
    const metadata = await readMetadata()
    const existingTitles = new Set(metadata.notes.map((n) => n.title))
    let nextTitle = typeof title === 'string' ? title.trim() : ''
    if (!nextTitle) {
      let idx = 1
      nextTitle = 'Untitled'
      while (existingTitles.has(nextTitle)) {
        nextTitle = `Untitled ${idx++}`
      }
    }
    const fileName = sanitizeFileName(nextTitle)
    const filePath = join(dir, fileName)
    const exists = await stat(filePath).then(() => true, () => false)
    if (exists || metadata.notes.some((n) => n.filePath === filePath)) {
      throw new Error(`A note with the filename "${fileName}" already exists.`)
    }
    await mkdir(dir, { recursive: true })
    await writeFile(filePath, typeof content === 'string' ? content : '', 'utf8')
    const now = Date.now()
    const entry = {
      id: randomUUID(),
      title: nextTitle,
      filePath,
      createdAt: now,
      updatedAt: now,
      isFavorite: false,
      color: 'NONE',
    }
    metadata.notes.push(entry)
    await writeMetadata(metadata)
    await setState({ lastPath: filePath }).catch(() => {})
    return { note: toSummary(entry), content: typeof content === 'string' ? content : '', revision: digest(typeof content === 'string' ? content : '') }
  }

  async function rename({ path, title }) {
    if (typeof path !== 'string' || typeof title !== 'string' || !title.trim()) {
      throw new Error('Title cannot be empty.')
    }
    const nextTitle = title.trim()
    const metadata = await readMetadata({ allowMissing: false })
    const entry = metadata.notes.find((item) => item.filePath === path)
    if (!entry) throw new Error('Note is no longer in notes.json. Refresh the list.')
    if (entry.title === nextTitle) return { note: toSummary(entry) }

    const parent = dirname(entry.filePath)
    const nextFileName = sanitizeFileName(nextTitle)
    const nextPath = join(parent, nextFileName)
    if (nextPath !== entry.filePath) {
      const exists = await stat(nextPath).then(() => true, () => false)
      if (exists || metadata.notes.some((n) => n.filePath === nextPath)) {
        throw new Error(`A note with the filename "${nextFileName}" already exists.`)
      }
      await fsRename(entry.filePath, nextPath)
    }
    entry.title = nextTitle
    entry.filePath = nextPath
    entry.updatedAt = Date.now()
    await writeMetadata(metadata)

    const currentState = await state()
    if (currentState.lastPath === path) {
      await setState({ lastPath: nextPath }).catch(() => {})
    }
    return { note: toSummary(entry) }
  }

  async function favorite({ path }) {
    if (typeof path !== 'string') throw new Error('Invalid note path.')
    const metadata = await readMetadata({ allowMissing: false })
    const entry = metadata.notes.find((item) => item.filePath === path)
    if (!entry) throw new Error('Note is no longer in notes.json. Refresh the list.')
    entry.isFavorite = !entry.isFavorite
    entry.updatedAt = Date.now()
    await writeMetadata(metadata)
    return { note: toSummary(entry) }
  }

  async function remove({ path }) {
    if (typeof path !== 'string') throw new Error('Invalid note path.')
    const metadata = await readMetadata({ allowMissing: false })
    const idx = metadata.notes.findIndex((item) => item.filePath === path)
    if (idx === -1) throw new Error('Note is no longer in notes.json. Refresh the list.')
    const [removed] = metadata.notes.splice(idx, 1)
    await unlink(removed.filePath).catch((err) => {
      if (err.code !== 'ENOENT') throw err
    })
    await writeMetadata(metadata)
    const currentState = await state()
    if (currentState.lastPath === path) {
      await setState({ lastPath: null }).catch(() => {})
    }
    return { removedPath: path }
  }

  return { list, open, save, create, rename, favorite, remove, state, setState }
}

export default function activate(orca) {
  const notes = createNotes()
  orca.panels.handle('notes.list', () => notes.list())
  orca.panels.handle('notes.open', (input) => notes.open(input))
  orca.panels.handle('notes.save', (input) => notes.save(input))
  orca.panels.handle('notes.create', (input) => notes.create(input))
  orca.panels.handle('notes.rename', (input) => notes.rename(input))
  orca.panels.handle('notes.favorite', (input) => notes.favorite(input))
  orca.panels.handle('notes.remove', (input) => notes.remove(input))
  orca.panels.handle('notes.state', () => notes.state())
  orca.panels.handle('notes.setState', (input) => notes.setState(input))
}
