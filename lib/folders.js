/**
 * Workspace project-folder policy helpers (project-based, NOT file-type based).
 *
 * All files belonging to one project are saved together in one folder directly
 * inside the Session workspace: <workspace>/<project-folder>/...
 * Mixed file kinds (docs, code, images, data, downloads) intentionally share
 * that project folder. Different projects use different project folders.
 */

import path from 'node:path'

/** Fallback project folder when the model has not declared a project yet. */
export const DEFAULT_PROJECT_FOLDER = '未命名项目'

const MIME_EXT = {
  'application/pdf': '.pdf', 'text/html': '.html', 'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv', 'application/json': '.json', 'application/xml': '.xml', 'text/xml': '.xml',
  'application/zip': '.zip', 'application/x-zip-compressed': '.zip', 'application/x-rar-compressed': '.rar', 'application/x-7z-compressed': '.7z', 'application/gzip': '.gz', 'application/x-tar': '.tar',
  'application/msword': '.doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg', 'image/bmp': '.bmp', 'image/avif': '.avif',
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/flac': '.flac', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-msvideo': '.avi', 'video/x-matroska': '.mkv',
  'application/wasm': '.wasm', 'application/x-msdownload': '.exe', 'application/x-msi': '.msi', 'application/vnd.android.package-archive': '.apk', 'application/octet-stream': '.bin',
}

const RESERVED_WINDOWS = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

function basenameOf(value) {
  return String(value ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
}

/** Remove characters Windows forbids in file/folder names; keep Chinese, spaces and inner dots. */
export function sanitizeComponent(value, { maxLength = 120, fallback = 'file' } = {}) {
  let s = String(value ?? '').normalize('NFC')
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '')
  if (s.length > maxLength) {
    const ext = path.extname(s)
    const keep = ext.length > 1 && ext.length <= 16 ? ext : ''
    s = s.slice(0, maxLength - keep.length).replace(/[. ]+$/g, '') + keep
  }
  if (s === '' || s === '.' || s === '..') s = fallback
  if (RESERVED_WINDOWS.test(s)) s = `_${s}`
  return s
}

/** Folder name for a project; same normalized name resolves to the same directory. */
export function projectFolderName(name) {
  const cleaned = String(name ?? '').replace(/\s+/g, ' ').trim()
  return sanitizeComponent(cleaned, { maxLength: 80, fallback: DEFAULT_PROJECT_FOLDER })
}

/** Filename from a URL path; falls back to a host-based name. */
export function filenameFromUrl(rawUrl) {
  let u
  try { u = new URL(String(rawUrl)) } catch { return 'download.bin' }
  let last = ''
  for (const seg of u.pathname.split('/')) if (seg.trim() !== '') last = seg
  try { last = decodeURIComponent(last) } catch { /* keep raw */ }
  last = basenameOf(last)
  if (!last || last === '.' || last === '..') {
    for (const [k, v] of u.searchParams) {
      if (/^(?:filename|name|file)$/i.test(k) && v.trim() !== '') { last = basenameOf(v); break }
    }
  }
  if (!last || last === '.' || last === '..') {
    const host = u.hostname.replace(/^www\./, '').replace(/[^a-zA-Z0-9.-]/g, '_') || 'download'
    last = `${host}${u.pathname === '/' ? '.html' : '.bin'}`
  }
  return sanitizeComponent(last, { maxLength: 120, fallback: 'download.bin' })
}

/** Filename from a Content-Disposition header (filename* takes precedence). */
export function filenameFromContentDisposition(header) {
  const raw = String(header ?? '')
  if (!raw) return undefined
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(raw)
  if (star) {
    try { return sanitizeComponent(basenameOf(decodeURIComponent(star[2].trim().replace(/^"|"$/g, '')))) } catch { /* fall through */ }
  }
  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(raw)
  if (quoted) return sanitizeComponent(basenameOf(quoted[1].replace(/\\(.)/g, '$1')))
  const bare = /filename\s*=\s*([^;]+)/i.exec(raw)
  if (bare) return sanitizeComponent(basenameOf(bare[1].trim().replace(/^"|"$/g, '')))
  return undefined
}

/** Extension (with dot) suggested by a Content-Type, or undefined. */
export function extensionForContentType(contentType) {
  const mime = String(contentType ?? '').toLowerCase().split(';')[0].trim()
  return MIME_EXT[mime]
}

/**
 * Pure planner: where would `rawPath` be saved relative to `workspace` given `projectFolder`?
 * - root-level single file name -> <workspace>/<projectFolder>/<fileName>
 * - explicit nested path -> kept (it is already inside a subfolder; callers may treat
 *   a first segment that is not an existing workspace directory as project-relative).
 * - workspace root itself / outside workspace -> flagged, never silently rewritten here.
 */
export function planProjectPath(rawPath, workspace, projectFolder = DEFAULT_PROJECT_FOLDER) {
  const ws = path.resolve(workspace)
  const original = String(rawPath ?? '')
  const absolute = path.resolve(ws, original)
  const info = { original, absolute, workspace: ws, projectFolder, target: absolute, redirected: false, outside: false, reason: 'keep' }
  const rel = path.relative(ws, absolute)
  if (rel === '') return { ...info, reason: 'root-directory' }
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { ...info, outside: true, reason: 'outside-workspace' }
  const segs = rel.split(path.sep).filter(Boolean)
  if (segs.length !== 1) return info
  const target = path.join(ws, projectFolder, sanitizeComponent(segs[0]))
  return { ...info, target, redirected: true, reason: 'redirected-to-project' }
}

/** Relative POSIX path of a file inside the workspace, or undefined if outside. */
export function workspaceRelative(workspace, absolute) {
  const rel = path.relative(path.resolve(workspace), path.resolve(absolute))
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined
  return rel.split(path.sep).join('/')
}

/** Build a unique candidate path `name (2).ext`, `name (3).ext`, ... using an async existence probe. */
export async function uniqueFilePath(probeExists, candidate, max = 5000) {
  if (!(await probeExists(candidate))) return candidate
  const dir = path.dirname(candidate)
  const ext = path.extname(candidate)
  const stem = path.basename(candidate, ext)
  for (let i = 2; i < max; i++) {
    const next = path.join(dir, `${stem} (${i})${ext}`)
    if (!(await probeExists(next))) return next
  }
  return path.join(dir, `${stem} (${Date.now()})${ext}`)
}
