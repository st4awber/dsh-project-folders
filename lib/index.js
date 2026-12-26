/**
 * dsh-project-folders — keeps saved files organized in project folders inside the workspace.
 *
 * One project = one folder directly under the current Session workspace:
 *   <workspace>/<project>/{docs, source, images, data, downloads, ...}  (mixed file types together)
 *
 * Strategy:
 * - `use_project({ name })` declares/switches the active project for the conversation.
 *   Same normalized name (including another conversation in the same workspace) reuses the same folder.
 * - A preset-scoped, `fs`-isolated wrapper maps workspace-root file targets into the ACTIVE PROJECT folder,
 *   so stock/PTC `write`, `edit`, `apply_patch` operate unchanged but all land inside that project.
 *   Project-relative subfolder paths (e.g. `src/app.py` while project is active, provided no such root folder
 *   already exists) are nested INSIDE the active project rather than creating new top-level folders.
 * - `download_file` saves downloads into the active project folder (or an explicit project subfolder).
 * - A root watcher relocates new/modified root-level files created by shell or direct Node fs into the active
 *   project folder after the tool call and reports their real paths.
 * - Works for both presets: PTC (tools.* bindings inside run_code) and standard (direct tool calls).
 *   The per-preset `config.mode` selects wording for the system-prompt policy section.
 */

import { mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_PROJECT_FOLDER, extensionForContentType, filenameFromContentDisposition, filenameFromUrl,
  projectFolderName, sanitizeComponent, uniqueFilePath, workspaceRelative,
} from './folders.js'

export const name = 'project-folders'

/** Host services consumed by this plugin. `fs` is deliberately not injected: this plugin provides it. */
export const inject = ['tools', 'systemPrompt', 'workingDirectory']

const ROOT_SYMBOL = Symbol.for('cordis.root')
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 300_000

function isAbsolutePath(value) {
  return typeof value === 'string' && value.length > 0 && (path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value))
}

function workspaceKey(workspace) {
  const abs = path.resolve(workspace)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/**
 * FileSystem facade for the isolated preset group.
 * hooks.getActiveProject(workspaceAbs) -> { name, folder } | undefined
 */
function createProjectFs(realFs, hooks, logger) {
  const methods = new Map()

  async function projectResolve(filePath, opts) {
    const realTarget = await realFs.resolve(filePath, opts)
    const cwd = opts && typeof opts.cwd === 'string' && isAbsolutePath(opts.cwd) ? opts.cwd : undefined
    if (!cwd) return realTarget
    const abs = realFs.processPath(realTarget)
    if (!isAbsolutePath(abs)) return realTarget
    const wsAbs = path.resolve(cwd)
    const rel = path.relative(wsAbs, abs)
    if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return realTarget
    const segs = rel.split(path.sep).filter(Boolean)
    if (segs.length === 0) return realTarget
    const resolveSignal = opts?.signal ? { signal: opts.signal } : undefined
    const active = hooks.getActiveProject(wsAbs)
    const folder = active?.folder ?? DEFAULT_PROJECT_FOLDER

    if (segs.length === 1) {
      // Existing directories at root (e.g. reading/listing a project folder) are never redirected.
      try {
        const info = await realFs.stat(realTarget, opts?.signal)
        if (info?.type === 'directory') return realTarget
      } catch { /* absent: a new root-level file */ }
      const dest = path.join(wsAbs, folder, sanitizeComponent(segs[0]))
      const target = await realFs.resolve(dest, resolveSignal)
      logger?.debug?.(`project-folders: root file ${abs} -> ${realFs.processPath(target)}`)
      return target
    }

    // Explicit nested path: without an active project, respect the explicit workspace path as-is.
    if (!active) return realTarget
    const first = segs[0]
    if (first.toLowerCase() === active.folder.toLowerCase()) return realTarget
    // An existing top-level directory in the workspace is an explicit existing project/folder (e.g. plugins/...).
    try {
      const firstTarget = await realFs.resolve(path.join(wsAbs, first), resolveSignal)
      const info = await realFs.stat(firstTarget, opts?.signal)
      if (info?.type === 'directory') return realTarget
    } catch { /* not an existing root folder: treat as a project-relative subfolder */ }
    // Project-relative subfolder/file: nest it INSIDE the active project, never create a new root-level folder.
    const dest = path.join(wsAbs, folder, ...segs)
    const target = await realFs.resolve(dest, resolveSignal)
    logger?.debug?.(`project-folders: project-relative ${abs} -> ${realFs.processPath(target)}`)
    return target
  }

  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'resolve') return projectResolve
      if (prop === 'raw') return realFs
      if (prop === 'then') return undefined
      const value = Reflect.get(realFs, prop, realFs)
      if (typeof value !== 'function') return value
      let bound = methods.get(prop)
      if (!bound) {
        bound = value.bind(realFs)
        methods.set(prop, bound)
      }
      return bound
    },
    has(_target, prop) {
      return prop === 'resolve' || prop === 'raw' || prop in realFs
    },
  })
}

function buildPolicyText(mode = 'ptc') {
  const isPtc = mode !== 'standard'
  const useProjectCall = isPtc
    ? 'SDK 绑定 `tools.use_project({ name: "<简短的项目名>" })`'
    : '`use_project({ name: "<简短的项目名>" })` 工具'
  const useProjectAgain = isPtc ? '`tools.use_project`' : '`use_project`'
  const downloadCall = isPtc
    ? '`tools.download_file({ url, file_path?, overwrite? })`'
    : '`download_file({ url, file_path?, overwrite? })` 工具'
  const shellDesc = isPtc
    ? '用 `tools.pwsh` / `tools.bash` 或 `run_code` 里的 Node API 写文件/下载时'
    : '用 `pwsh` / `bash` 或脚本里的 Node API 写文件/下载时'
  return [
    '# 工作区项目文件夹规则（Workspace project-folder policy — 强制）',
    '当前工作区是本会话的 cwd（runtime context 中的工作目录）。本模式按“项目”整理文件夹，不按文件类型分类。',
    '',
    '## 核心规则',
    '1. 一个项目对应当前工作区内的一个独立文件夹：`<workspace>/<项目文件夹>/`。同一项目的所有文件——文档、代码、图片、表格、下载、素材、日志、临时文件——都保存进这同一个项目文件夹（可以按需在项目文件夹内部再建子目录）。',
    '2. 不同的项目使用不同文件夹。不同会话在同一个工作区里运行同一个项目时，用相同的项目名即可复用同一文件夹；运行不同项目时用不同的项目名。',
    '3. 严禁在当前工作区根目录直接创建、写入、修改、移动或下载文件。',
    `4. 开始每个项目/任务、或本会话切换到另一个项目时，必须先调用 ${useProjectCall}。它返回真实的 \`path\`（项目文件夹绝对路径）与 \`folder\`；同名项目复用已有文件夹（created:false）。同一会话中切换到另一个项目时，先再次调用 ${useProjectAgain} 并传新项目名；切回旧项目时传回旧项目名。`,
    '5. 写入时优先用裸文件名/项目内相对路径（脚本会把文件保存到当前激活项目文件夹），或显式使用 `返回的 folder/文件名`、`返回的绝对路径`。本模式不会创建“文档与办公/源代码/图片与设计”等按文件类型的根级目录；请把它们作为同一项目里的文件放在项目文件夹内。',
    `6. 下载到本地使用 ${downloadCall}：默认存入当前激活项目文件夹；\`file_path\` 可以写裸文件名、项目内相对子路径（如 \`assets/报告.pdf\`）或显式 \`项目文件夹/文件名\`。它只允许写入当前工作区。`,
    `7. ${shellDesc}，也必须写入当前项目文件夹：先 \`Set-Location\` 进入项目路径，或使用项目内路径/显式 workdir。不要往工作区根目录写。若工具在根目录新建或修改了文件，根目录守卫会在工具返回前把它移入当前激活项目文件夹，并在结果中报告新路径。`,
    '8. 最终回复、`present` 以及后续 read/edit 使用工具返回的真实项目内路径。',
  ].join('\n')
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger
  const mode = config?.mode === 'standard' ? 'standard' : 'ptc'
  const root = ctx[ROOT_SYMBOL] ?? ctx.root
  const realFs = root.fs
  if (!realFs) throw new Error('project-folders: host fs service is unavailable')

  const workingDirectory = ctx.workingDirectory
  const getWorkspaceOfSession = session => {
    try { return session ? path.resolve(workingDirectory.get(session)) : undefined } catch { return undefined }
  }

  // Per-session active project ({ name, folder }); workspace-wide current project for fs resolution.
  const sessionProjects = new WeakMap()
  const workspaceProjects = new Map()
  const getActiveProject = ws => workspaceProjects.get(workspaceKey(ws))

  const projectFs = createProjectFs(realFs, { getActiveProject }, logger)
  // Provide the wrapper only in the isolated preset group that also mounts tool-fs.
  ctx.provide('fs', projectFs)

  ctx.effect(() => {
    const dispose = ctx.systemPrompt.section({
      name: 'project-folders:policy',
      order: typeof ctx.systemPrompt.getSectionOrder === 'function' ? ctx.systemPrompt.getSectionOrder('PTC_ONLY') + 1 : 801,
      text: buildPolicyText(mode),
      interpolate: false,
    })
    return () => { try { dispose?.() } catch { /* disposed with fiber */ } }
  }, 'project-folders policy section')

  const getWorkspace = exec => getWorkspaceOfSession(exec?.agent?.session)

  // ---------------------------------------------------------------------------
  // use_project: declare or switch the active project for this conversation
  // ---------------------------------------------------------------------------
  const useProjectTool = {
    name: 'use_project',
    description: 'Declare or switch the active PROJECT folder for this conversation (organize files by project, NOT by file type). '
      + 'Call this BEFORE writing or downloading any file, at the start of every project/task, and again with the new project name whenever the conversation switches to another project. '
      + 'All files of the same project (documents, code, images, data, compressed packages, downloads — any type) go into ONE folder <workspace>/<name>/. '
      + 'Same project name in another conversation of the same workspace reuses the same folder; a different project must use a different name.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: {
          type: 'string',
          description: 'Short descriptive project name, e.g. "旅行计划" or "my-website". Reuse the exact same name to continue the same project; choose another name for a different project.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'folder', 'path', 'relativePath', 'created'],
        properties: {
          name: { type: 'string', description: 'Project display name as requested.' },
          folder: { type: 'string', description: 'Project folder name (single top-level directory inside the workspace).' },
          path: { type: 'string', description: 'Absolute path of the project folder.' },
          relativePath: { type: 'string', description: 'Project folder relative to the workspace root.' },
          created: { type: 'boolean', description: 'True when this call created the folder; false when an existing project folder is reused.' },
        },
      },
      render(_args, value) {
        return [{
          type: 'text',
          text: `Project "${value.name}" ${value.created ? 'created' : 'reused'} at ${value.path}\nAll files for this project (any file type) belong inside this folder. Call use_project again to switch when the conversation moves to another project.`,
        }]
      },
    },
    async execute(args, exec) {
      const session = exec?.agent?.session
      if (!session) throw new Error('use_project requires a calling Session')
      const rawName = typeof args?.name === 'string' ? args.name.replace(/\s+/g, ' ').trim() : ''
      if (rawName === '') throw new Error('use_project: name must be a non-empty project name')
      const ws = getWorkspaceOfSession(session)
      if (!ws) throw new Error('use_project requires a Session workspace')
      const folder = projectFolderName(rawName)
      let entries
      try { entries = await readdir(ws, { withFileTypes: true }) } catch (error) {
        throw new Error(`use_project: could not read workspace "${ws}": ${error instanceof Error ? error.message : String(error)}`)
      }
      const found = entries.find(e => e.name.toLowerCase() === folder.toLowerCase())
      let actualFolder = folder
      let exists = false
      if (found) {
        if (!found.isDirectory()) throw new Error(`use_project: the workspace already has a non-folder entry named "${found.name}"; choose another project name`)
        actualFolder = found.name
        exists = true
      }
      const projectPath = path.join(ws, actualFolder)
      if (!exists) await mkdir(projectPath, { recursive: true })
      const state = { name: rawName, folder: actualFolder }
      sessionProjects.set(session, state)
      workspaceProjects.set(workspaceKey(ws), state)
      logger?.debug?.(`project-folders: active project for ${session.id ?? 'session'} -> ${projectPath}`)
      return { name: rawName, folder: actualFolder, path: projectPath, relativePath: actualFolder, created: !exists }
    },
  }
  ctx.tools.register(useProjectTool)

  // ---------------------------------------------------------------------------
  // Root watcher: detect new / modified regular files directly in workspace root
  // ---------------------------------------------------------------------------
  const beforeSnapshots = new WeakMap()

  async function snapshotRoot(workspace, signal) {
    const wsAbs = path.resolve(workspace)
    const wsTarget = await realFs.resolve(wsAbs, signal ? { signal } : undefined)
    const entries = await realFs.listDir(wsTarget, signal)
    const snap = new Map()
    for (const entry of entries) {
      if (entry.type === 'directory') continue
      let sig = `${entry.version ?? ''}|${entry.size ?? ''}`
      try {
        const info = await realFs.stat(entry.target, signal)
        if (info) sig = `${info.version ?? ''}|${info.size ?? ''}`
      } catch { /* vanished while scanning */ }
      snap.set(entry.name, sig)
    }
    return snap
  }

  async function relocateRootChanges(workspace, before, signal, projectFolder) {
    const wsAbs = path.resolve(workspace)
    const wsTarget = await realFs.resolve(wsAbs, signal ? { signal } : undefined)
    const afterEntries = await realFs.listDir(wsTarget, signal)
    const moved = []
    const failed = []
    const folder = projectFolder || DEFAULT_PROJECT_FOLDER
    for (const entry of afterEntries) {
      if (entry.type === 'directory') continue
      let sig
      try {
        const info = await realFs.stat(entry.target, signal)
        if (!info || info.type === 'directory') continue
        sig = `${info.version ?? ''}|${info.size ?? ''}`
      } catch { continue }
      const prior = before.get(entry.name)
      if (prior !== undefined && prior === sig) continue
      const projectDirAbs = path.join(wsAbs, folder)
      try {
        await mkdir(projectDirAbs, { recursive: true })
        const safeName = sanitizeComponent(entry.name)
        const candidate = path.join(projectDirAbs, safeName)
        const finalAbs = await uniqueFilePath(async p => {
          try { await stat(p); return true } catch { return false }
        }, candidate)
        const destTarget = await realFs.resolve(finalAbs, signal ? { signal } : undefined)
        const outcome = await realFs.moveFile(entry.target, destTarget, {}, signal)
        if (outcome.sourceDeleted === false) {
          failed.push(`${entry.name}: destination written but source could not be removed (${outcome.sourceFailure?.message ?? 'unknown'})`)
        } else {
          moved.push(`${entry.name} -> ${workspaceRelative(wsAbs, finalAbs) ?? finalAbs}`)
        }
      } catch (error) {
        failed.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { moved, failed }
  }

  // Stay in preset scope: covers PTC run_code/nested bindings and standard direct tools.
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const session = exec?.agent?.session
      const ws = getWorkspaceOfSession(session)
      if (ws) {
        // Keep the workspace-level current project fresh for this Session's tool body (fs.resolve has only cwd).
        const project = sessionProjects.get(session)
        if (project) workspaceProjects.set(workspaceKey(ws), project)
        beforeSnapshots.set(exec, await snapshotRoot(ws, exec.signal))
      }
    } catch (error) {
      logger?.debug?.(`project-folders: pre-snapshot skipped: ${String(error)}`)
    }
    return next()
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const before = beforeSnapshots.get(exec)
    beforeSnapshots.delete(exec)
    let outcome = { moved: [], failed: [] }
    const ws = getWorkspaceOfSession(exec?.agent?.session)
    const sessionProject = exec?.agent?.session ? sessionProjects.get(exec.agent.session) : undefined
    const project = sessionProject ?? (ws ? getActiveProject(ws) : undefined)
    const folder = project?.folder ?? DEFAULT_PROJECT_FOLDER
    if (before && ws) {
      try { outcome = await relocateRootChanges(ws, before, exec.signal, folder) }
      catch (error) { outcome.failed.push(error instanceof Error ? error.message : String(error)) }
    }
    const decision = await next()
    if (outcome.moved.length === 0 && outcome.failed.length === 0) return decision
    const lines = []
    if (outcome.moved.length > 0) lines.push(`[project-folders] 已把工作区根目录中新建或修改的文件移入当前项目文件夹「${folder}」：${outcome.moved.join('； ')}。请使用这些项目内的新路径。`)
    if (outcome.failed.length > 0) lines.push(`[project-folders] 根目录文件移入项目文件夹「${folder}」失败：${outcome.failed.join('； ')}`)
    const notice = `\n${lines.join('\n')}`
    if (decision && decision.kind === 'accept' && !Object.hasOwn(decision, 'value')) {
      const content = Array.isArray(decision.content) ? decision.content : (Array.isArray(result?.content) ? result.content : [])
      return { ...decision, content: [...content, { type: 'text', text: notice }] }
    }
    return decision
  })

  // ---------------------------------------------------------------------------
  // download_file: workspace/project-confined HTTP(S) download tool for PTC programs
  // ---------------------------------------------------------------------------
  const downloadTool = {
    name: 'download_file',
    description: 'Download an HTTP(S) resource into the ACTIVE PROJECT folder inside the current workspace. '
      + 'Call use_project first. With no file_path the file is saved as <active-project>/<derived-name>; a bare filename is saved into the active project; '
      + 'a project-relative subpath (e.g. "assets/file.bin") is nested inside the active project; an explicit "project-folder/file" path for an existing project folder is kept. '
      + 'Only destinations inside the current workspace are allowed. Returns the real saved path.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'HTTP(S) URL to download.' },
        file_path: { type: 'string', description: 'Optional destination inside the current workspace/project. Bare filename or project-relative subpath lands inside the active project folder; "project-folder/file" is kept when that folder exists.' },
        overwrite: { type: 'boolean', description: 'Replace an existing file at the destination. Defaults to false (a unique "name (2).ext" path is chosen instead).' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'relativePath', 'project', 'bytes', 'url', 'status', 'redirected'],
        properties: {
          path: { type: 'string', description: 'Final absolute path inside the current workspace.' },
          relativePath: { type: 'string', description: 'Final path relative to the workspace root (starts with the project folder).' },
          project: { type: 'string', description: 'Top-level project folder that received the file.' },
          bytes: { type: 'integer', description: 'Number of bytes written.' },
          url: { type: 'string', description: 'Final URL after redirects.' },
          status: { type: 'integer', description: 'HTTP status code.' },
          redirected: { type: 'boolean', description: 'Whether the requested destination was redirected/renamed into a project folder or unique name.' },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: `Downloaded ${value.url} (HTTP ${value.status}, ${value.bytes} bytes) -> ${value.path}` }]
      },
    },
    async execute(args, exec) {
      const url = String(args?.url ?? '').trim()
      if (!/^https?:\/\//i.test(url)) throw new Error('download_file: url must start with http:// or https://')
      const ws = getWorkspace(exec)
      if (!ws) throw new Error('download_file requires a Session workspace')
      const wsAbs = path.resolve(ws)
      const signals = [exec.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)].filter(Boolean)
      const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
      const response = await fetch(url, { redirect: 'follow', signal })
      if (!response.ok) throw new Error(`download_file: HTTP ${response.status} ${response.statusText || ''} for ${url}`.trim())
      const declaredLength = Number(response.headers.get('content-length') ?? '')
      if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
        throw new Error(`download_file: resource is too large (${declaredLength} bytes; limit ${MAX_DOWNLOAD_BYTES})`)
      }
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.byteLength > MAX_DOWNLOAD_BYTES) throw new Error(`download_file: resource is too large (${buffer.byteLength} bytes; limit ${MAX_DOWNLOAD_BYTES})`)
      const contentType = response.headers.get('content-type') ?? ''
      const finalUrl = response.url || url

      let suggested = filenameFromContentDisposition(response.headers.get('content-disposition')) || filenameFromUrl(finalUrl) || filenameFromUrl(url) || 'download.bin'
      if (!path.extname(suggested) && !args?.file_path) {
        const mimeExt = extensionForContentType(contentType)
        if (mimeExt) suggested = `${suggested}${mimeExt}`
      }
      suggested = sanitizeComponent(suggested)

      const explicit = typeof args?.file_path === 'string' && args.file_path.trim() !== ''
      let destinationArg
      if (explicit) {
        destinationArg = args.file_path.trim()
        let existingDir = /[\\/]$/.test(destinationArg)
        if (!existingDir) {
          try {
            const rawAbs = path.resolve(wsAbs, destinationArg)
            existingDir = (await stat(rawAbs)).isDirectory()
          } catch { /* new destination name */ }
        }
        if (existingDir) destinationArg = path.join(destinationArg, suggested)
      } else {
        const active = getActiveProject(wsAbs)
        destinationArg = path.join(active?.folder ?? DEFAULT_PROJECT_FOLDER, suggested)
      }

      let target = await projectFs.resolve(destinationArg, { cwd: wsAbs, signal: exec.signal })
      const wsTarget = await realFs.resolve(wsAbs, { signal: exec.signal })
      if (!realFs.contains(wsTarget, target)) {
        throw new Error('download_file: downloads must stay inside the current workspace')
      }
      let info = await realFs.stat(target, exec.signal)
      if (info?.type === 'directory') {
        destinationArg = path.join(destinationArg, suggested)
        target = await projectFs.resolve(destinationArg, { cwd: wsAbs, signal: exec.signal })
        if (!realFs.contains(wsTarget, target)) throw new Error('download_file: downloads must stay inside the current workspace')
        info = await realFs.stat(target, exec.signal)
      }
      let renamed = false
      if (info && info.type === 'file' && args?.overwrite !== true) {
        const targetAbs = realFs.processPath(target)
        const fresh = await uniqueFilePath(async p => {
          try { await stat(p); return true } catch { return false }
        }, targetAbs)
        if (fresh !== targetAbs) renamed = true
        target = await realFs.resolve(fresh, { signal: exec.signal })
      }
      try { await mkdir(path.dirname(realFs.processPath(target)), { recursive: true }) } catch { /* writeBytes creates parents */ }
      let policy
      try { policy = ctx.get('sandboxPolicy')?.resolve(exec.agent?.session ? { session: exec.agent.session } : {}) } catch { /* backend default */ }
      const outcome = await projectFs.writeBytes(target, buffer, undefined, exec.signal, policy)
      try { ctx.emit('fs/observed', target, { kind: 'present', version: outcome.version }, exec) } catch { /* optional observation */ }
      const finalAbs = realFs.processPath(target)
      const relativePath = workspaceRelative(wsAbs, finalAbs) ?? finalAbs
      const project = relativePath.split('/')[0] ?? DEFAULT_PROJECT_FOLDER
      const requested = explicit ? destinationArg.replace(/\\/g, '/') : null
      return {
        path: finalAbs,
        relativePath,
        project,
        bytes: buffer.byteLength,
        url: finalUrl,
        status: response.status,
        redirected: Boolean(renamed || requested === null || relativePath !== requested),
      }
    },
  }

  ctx.tools.register(downloadTool)
}
