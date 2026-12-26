/**
 * Offline integration checks for dsh-project-folders (project-folder behavior).
 *
 * Runs against the real Cordis runtime, real LocalFileSystem and real stock
 * @deepseek-ai/dsh-tool-fs plugin loaded from the running DSH installation,
 * without a model or external network (loopback HTTP server for download_file).
 *
 * Usage: ELECTRON_RUN_AS_NODE=1 node verify/integration.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import * as projectFoldersPlugin from '../lib/index.js'
import { DEFAULT_PROJECT_FOLDER, planProjectPath, projectFolderName } from '../lib/folders.js'

const installDir = process.env.DSH_INSTALL_DIR
if (!installDir) {
  console.error('DSH_INSTALL_DIR is required: point it at the installed @deepseek-ai/dsh package directory.')
  process.exit(2)
}
const sibling = p => pathToFileURL(path.resolve(installDir, '..', p, 'lib', 'index.js')).href

const checks = []
function ok(name) { checks.push(name); console.log(`  ok  ${name}`) }
const exists = p => stat(p).then(() => true).catch(() => false)

// ---------------------------------------------------------------------------
// 1. Pure helpers
// ---------------------------------------------------------------------------
assert.equal(projectFolderName('  旅行计划  '), '旅行计划')
assert.equal(projectFolderName('my   cool/project'), 'my cool_project')
assert.equal(projectFolderName('CON'), '_CON')
assert.equal(projectFolderName('...'), DEFAULT_PROJECT_FOLDER)
assert.equal(planProjectPath('plan.md', 'C:/ws', '旅行计划').target, path.join('C:/ws', '旅行计划', 'plan.md'))
assert.equal(planProjectPath('plan.md', 'C:/ws', '旅行计划').redirected, true)
assert.equal(planProjectPath('assets/a.png', 'C:/ws', '旅行计划').redirected, false)
assert.equal(planProjectPath('../outside.md', 'C:/ws', '旅行计划').outside, true)
assert.equal(planProjectPath('.', 'C:/ws', '旅行计划').reason, 'root-directory')
ok('pure project path helpers')

// ---------------------------------------------------------------------------
// 2. Real runtime integration
// ---------------------------------------------------------------------------
const cordis = await import(sibling('cordis'))
const { LocalFileSystem } = await import(sibling('dsh-fs-local'))
const toolFs = await import(sibling('dsh-tool-fs'))

const ws = await mkdtemp(path.join(os.tmpdir(), 'dsh-ws-project-'))
const outside = await mkdtemp(path.join(os.tmpdir(), 'dsh-ws-outside-'))
let server
let fiberPlugin
let fiberToolFs
try {
  const root = new cordis.Context()
  const registered = new Map()
  const sections = []
  root.provide('tools', {
    register(tool) { registered.set(tool.name, tool); return () => { registered.delete(tool.name) } },
    guard() { return () => {} },
  })
  root.provide('systemPrompt', {
    section(section) { sections.push(section); return () => {} },
    getSectionOrder() { return 800 },
    tools() { return () => {} },
  })
  root.provide('workingDirectory', {
    get() { return ws },
    async ensure() { return ws },
  })
  const realFs = new LocalFileSystem(root, { cwd: ws, diffBasisMaxBytes: 10 * 1024 * 1024 })

  // Mirror the preset group: isolate fs for this preset subtree only.
  const iso = root.isolate('fs')
  fiberPlugin = iso.plugin(projectFoldersPlugin, { mode: 'ptc' })
  await fiberPlugin
  fiberToolFs = iso.plugin(toolFs, {
    read: true, readImage: false, write: true, edit: true, applyPatch: true,
    readLimit: 2000, readMaxLineLength: 2000, readMaxBytes: 51200, readStreamMinSize: 10 * 1024 * 1024,
  })
  await fiberToolFs

  const projectFs = iso.get('fs')
  assert.notEqual(projectFs, realFs, 'isolated fs wrapper shadows host fs inside the group')
  for (const name of ['use_project', 'download_file', 'read', 'write', 'edit', 'apply_patch']) assert.ok(registered.has(name), `${name} registered`)
  assert.ok(sections.some(s => s.name === 'project-folders:policy' && s.text.includes('tools.use_project') && s.text.includes('tools.download_file') && s.text.includes('run_code') && s.text.includes('项目')), 'PTC-mode project policy section registered')
  ok('preset-scoped plugin activates beside stock tool-fs in real Cordis')

  const signal = new AbortController().signal
  const agentA = { session: { id: 'session-A' } }
  const agentB = { session: { id: 'session-B' } }
  const execA = { agent: agentA, signal, callId: 'cA', rootCallId: 'cA' }
  const execB = { agent: agentB, signal, callId: 'cB', rootCallId: 'cB' }

  // Simulate the shared tool pipeline for one tool call (pre-execute -> execute -> post-execute).
  async function call(name, args, exec = execA) {
    const tool = registered.get(name)
    assert.ok(tool, `tool ${name} missing`)
    return await root.waterfall(null, 'tools/pre-execute', exec, async () => {
      const value = await tool.execute(args, exec)
      await root.waterfall(null, 'tools/post-execute', exec, { content: [{ type: 'text', text: `${name} result` }] }, async () => ({ kind: 'accept' }))
      return value
    })
  }

  // --- Step 1: declare project A
  let value = await call('use_project', { name: '旅行计划' })
  const projA = path.join(ws, '旅行计划')
  assert.equal(value.folder, '旅行计划')
  assert.equal(value.path, projA)
  assert.equal(value.created, true)
  assert.equal(await exists(projA), true)
  ok('use_project("旅行计划") creates the project folder in the workspace')

  // --- Step 2: mixed file types written by bare names all land together in project A
  for (const [file, content] of [
    ['plan.md', '# 计划\nhello\n'], ['app.py', 'print("hi")\n'], ['report.xlsx', 'fake xlsx'],
    ['logo.png', 'fake png'], ['bundle.zip', 'fake zip'], ['notes.txt', 'note\n'],
  ]) {
    value = await call('write', { file_path: file, content })
    assert.equal(path.resolve(value.path), path.join(projA, file))
    assert.equal(await readFile(path.join(projA, file), 'utf8'), content)
    assert.equal(await exists(path.join(ws, file)), false)
  }
  for (const oldTypeDir of ['文档与办公', '源代码', '图片与设计', '表格与数据', '下载与压缩包', '其他']) {
    assert.equal(await exists(path.join(ws, oldTypeDir)), false, `no file-type folder ${oldTypeDir}`)
  }
  ok('mixed file types of one project stay together in the same project folder (no file-type folders)')

  // --- Step 3: read/edit with bare name resolve inside active project A
  let read = await call('read', { file_path: 'plan.md' })
  assert.equal(path.resolve(read.path), path.join(projA, 'plan.md'))
  assert.ok(read.lines.some(l => l.text.includes('hello')))
  value = await call('edit', { file_path: 'plan.md', old_string: 'hello', new_string: '你好' })
  assert.equal(path.resolve(value.path), path.join(projA, 'plan.md'))
  assert.ok((await readFile(path.join(projA, 'plan.md'), 'utf8')).includes('你好'))
  ok('read/edit bare names resolve to the active project folder')

  // --- Step 4: project-relative subfolders nest inside active project, not root
  value = await call('write', { file_path: 'assets/logo.png', content: 'png' })
  assert.equal(path.resolve(value.path), path.join(projA, 'assets', 'logo.png'))
  value = await call('write', { file_path: '源代码/demo/main.py', content: 'print(1)\n' })
  assert.equal(path.resolve(value.path), path.join(projA, '源代码', 'demo', 'main.py'))
  value = await call('write', { file_path: '旅行计划/src/util.py', content: 'print(2)\n' })
  assert.equal(path.resolve(value.path), path.join(projA, 'src', 'util.py'))
  assert.equal(await exists(path.join(ws, 'assets')), false)
  assert.equal(await exists(path.join(ws, '源代码')), false)
  ok('project-relative subpaths are nested inside the active project, never new root folders')

  // --- Step 5: explicit existing workspace folders (e.g. plugins/...) are preserved
  await mkdir(path.join(ws, 'plugins'), { recursive: true })
  value = await call('write', { file_path: 'plugins/existing-project/config.json', content: '{}\n' })
  assert.equal(path.resolve(value.path), path.join(ws, 'plugins', 'existing-project', 'config.json'))
  assert.equal(await exists(path.join(projA, 'plugins')), false)
  ok('explicit paths inside an existing top-level workspace folder stay there')

  // --- Step 6: apply_patch Add/Update through active project
  const patch = [
    '*** Begin Patch',
    '*** Add File: notes.csv',
    '+a,b',
    '+1,2',
    '*** Update File: app.py',
    '@@',
    '-print("hi")',
    '+print("updated")',
    '*** End Patch',
  ].join('\n')
  value = await call('apply_patch', { input: patch })
  assert.equal(await readFile(path.join(projA, 'notes.csv'), 'utf8'), 'a,b\n1,2\n')
  assert.equal(await readFile(path.join(projA, 'app.py'), 'utf8'), 'print("updated")\n')
  assert.equal(await exists(path.join(ws, 'notes.csv')), false)
  ok('apply_patch Add/Update files land in the active project folder')

  // --- Step 7: same conversation switches to project B, then back to project A
  let projBResult = await call('use_project', { name: '网站改版' })
  const projB = path.join(ws, '网站改版')
  assert.equal(projBResult.created, true)
  value = await call('write', { file_path: 'index.html', content: '<h1>site</h1>\n' })
  assert.equal(path.resolve(value.path), path.join(projB, 'index.html'))
  value = await call('write', { file_path: 'README.md', content: '# 网站改版\n' })
  assert.equal(path.resolve(value.path), path.join(projB, 'README.md'))
  value = await call('write', { file_path: 'assets/hero.png', content: 'png' })
  assert.equal(path.resolve(value.path), path.join(projB, 'assets', 'hero.png'))
  assert.equal(await exists(path.join(projA, 'index.html')), false)
  assert.equal(await exists(path.join(ws, 'index.html')), false)
  ok('same conversation can switch to another project; new files go to the new project folder')

  let backToA = await call('use_project', { name: '旅行计划' })
  assert.equal(backToA.created, false)
  assert.equal(backToA.path, projA)
  value = await call('write', { file_path: '附录.md', content: '# 附录\n' })
  assert.equal(path.resolve(value.path), path.join(projA, '附录.md'))
  assert.equal(await exists(path.join(projB, '附录.md')), false)
  ok('switching back to an existing project reuses the same folder (created:false)')

  // --- Step 8: another conversation in the same workspace runs the same project -> same folder
  const reuseFromB = await call('use_project', { name: '旅行计划' }, execB)
  assert.equal(reuseFromB.created, false)
  assert.equal(reuseFromB.path, projA)
  value = await call('write', { file_path: '共享资料.md', content: '# shared\n' }, execB)
  assert.equal(path.resolve(value.path), path.join(projA, '共享资料.md'))
  assert.equal(await exists(path.join(ws, '共享资料.md')), false)
  ok('a different conversation running the same project name reuses the same project folder')

  // --- Step 9: two conversations run different projects; per-session project resumes without re-declaring
  const otherProject = await call('use_project', { name: '另一个项目' }, execB)
  assert.equal(otherProject.created, true)
  value = await call('write', { file_path: 'b.md', content: '# B other\n' }, execB)
  assert.equal(path.resolve(value.path), path.join(ws, '另一个项目', 'b.md'))
  // Session A was not re-declared: its own active project must still route to 旅行计划.
  value = await call('write', { file_path: '回到A.md', content: '# back to A\n' }, execA)
  assert.equal(path.resolve(value.path), path.join(projA, '回到A.md'))
  assert.equal(await exists(path.join(ws, '另一个项目', '回到A.md')), false)
  ok('different conversations keep their own active projects; session A resumes 旅行计划 after session B switched')

  // Make sure active workspace project is A for following download checks.
  await call('use_project', { name: '旅行计划' }, execA)

  // --- Step 10: outside-workspace write follows host fs (documented boundary)
  value = await call('write', { file_path: path.join(outside, 'external.txt'), content: 'external\n' })
  assert.equal(path.resolve(value.path), path.join(outside, 'external.txt'))
  assert.ok((await readFile(path.join(outside, 'external.txt'), 'utf8')).includes('external'))
  ok('absolute outside-workspace write is left to host filesystem policy, not silently rewritten')

  // --- Step 11: download_file downloads into active project folder
  const zipBytes = Buffer.from('PK\x03\x04fake-zip-content')
  server = http.createServer((req, res) => {
    if (req.url === '/download/sample.zip') {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="sample.zip"' })
      res.end(zipBytes)
    } else if (req.url === '/report') {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': "attachment; filename*=UTF-8''%E5%B9%B4%E5%BA%A6%E6%8A%A5%E5%91%8A.pdf" })
      res.end('%PDF-fake')
    } else if (req.url === '/custom') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('note text')
    } else if (req.url === '/no-extension') {
      res.writeHead(200, { 'content-type': 'application/pdf' })
      res.end('%PDF-no-ext')
    } else {
      res.writeHead(404); res.end('missing')
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  value = await call('download_file', { url: `http://127.0.0.1:${port}/download/sample.zip` })
  assert.equal(value.project, '旅行计划')
  assert.equal(value.relativePath, '旅行计划/sample.zip')
  assert.equal(value.path, path.join(projA, 'sample.zip'))
  assert.deepEqual(await readFile(value.path), zipBytes)
  assert.equal(value.status, 200)
  assert.equal(value.redirected, true)
  ok('download_file with no path auto-saves into the active project folder')

  const v2 = await call('download_file', { url: `http://127.0.0.1:${port}/download/sample.zip` })
  assert.equal(v2.path, path.join(projA, 'sample (2).zip'))
  assert.equal(v2.redirected, true)
  ok('download_file avoids overwriting existing project files by default')

  value = await call('download_file', { url: `http://127.0.0.1:${port}/report` })
  assert.equal(value.relativePath, '旅行计划/年度报告.pdf')
  assert.equal(await readFile(value.path, 'utf8'), '%PDF-fake')
  ok('download_file honors Content-Disposition (RFC 5987) inside the project folder')

  value = await call('download_file', { url: `http://127.0.0.1:${port}/no-extension` })
  assert.equal(value.relativePath, '旅行计划/no-extension.pdf')
  ok('download_file derives missing extension from Content-Type (still inside the same project folder)')

  value = await call('download_file', { url: `http://127.0.0.1:${port}/custom`, file_path: 'assets/note.txt' })
  assert.equal(value.relativePath, '旅行计划/assets/note.txt')
  assert.equal(value.redirected, true)
  assert.equal(await readFile(value.path, 'utf8'), 'note text')
  ok('download_file with project-relative subpath nests inside the active project')

  value = await call('download_file', { url: `http://127.0.0.1:${port}/custom`, file_path: '旅行计划/explicit.txt' })
  assert.equal(value.relativePath, '旅行计划/explicit.txt')
  assert.equal(value.redirected, false)
  assert.equal(await readFile(value.path, 'utf8'), 'note text')
  ok('download_file keeps an explicit existing "project-folder/file" path')

  value = await call('download_file', { url: `http://127.0.0.1:${port}/custom`, file_path: '网站改版/from-other.txt' })
  assert.equal(value.relativePath, '网站改版/from-other.txt')
  ok('explicit download path into another existing project folder is preserved')

  await assert.rejects(call('download_file', { url: `http://127.0.0.1:${port}/custom`, file_path: path.join(outside, 'evil.txt') }), /inside the current workspace/i)
  assert.equal(await exists(path.join(outside, 'evil.txt')), false)
  ok('download_file rejects destinations outside the workspace')

  await assert.rejects(call('download_file', { url: `http://127.0.0.1:${port}/missing` }), /HTTP 404/)
  ok('download_file rejects on HTTP errors')

  // --- Step 12: root watcher moves new/modified root files into the active project folder
  await call('use_project', { name: '旅行计划' }, execA)
  const watchExec = { ...execA, token: Symbol('watch') }
  const decision = await root.waterfall(null, 'tools/pre-execute', watchExec, async () => {
    const fs = await import('node:fs/promises')
    await fs.writeFile(path.join(ws, 'shell-download.md'), '# shell produced this\n')
    return { kind: 'allow' }
  })
  assert.equal(decision.kind, 'allow')
  const post = await root.waterfall(null, 'tools/post-execute', watchExec, { content: [{ type: 'text', text: 'tool output' }] }, async () => ({ kind: 'accept' }))
  const movedTo = path.join(projA, 'shell-download.md')
  assert.equal(await readFile(movedTo, 'utf8'), '# shell produced this\n')
  assert.equal(await exists(path.join(ws, 'shell-download.md')), false)
  assert.ok(post.content.some(b => b.type === 'text' && b.text.includes('project-folders') && b.text.includes('旅行计划') && b.text.includes('shell-download.md')))
  ok('root watcher relocates a new root-level shell/raw-Node file into the active project folder and reports the new path')

  await writeFile(path.join(ws, 'legacy-script.ps1'), 'Write-Host "old"\n')
  const legacyExec = { ...execA, token: Symbol('legacy') }
  await root.waterfall(null, 'tools/pre-execute', legacyExec, async () => {
    const fs = await import('node:fs/promises')
    await fs.appendFile(path.join(ws, 'legacy-script.ps1'), 'Write-Host "new"\n')
    return { kind: 'allow' }
  })
  await root.waterfall(null, 'tools/post-execute', legacyExec, { content: [{ type: 'text', text: 'tool output' }] }, async () => ({ kind: 'accept' }))
  assert.ok((await readFile(path.join(projA, 'legacy-script.ps1'), 'utf8')).includes('new'))
  assert.equal(await exists(path.join(ws, 'legacy-script.ps1')), false)
  ok('root watcher also moves a modified pre-existing root-level file into the active project folder')

  // --- Step 13: fallback project folder constant for undeclared projects
  assert.equal(DEFAULT_PROJECT_FOLDER, '未命名项目')
  ok('fallback project folder constant is defined for undeclared projects')

  // --- Step 14: standard-mode preset config selects direct-tool policy wording
  const stdRoot = new cordis.Context()
  const stdSections = []
  stdRoot.provide('tools', { register() { return () => {} }, guard() { return () => {} } })
  stdRoot.provide('systemPrompt', { section(section) { stdSections.push(section); return () => {} }, getSectionOrder() { return 800 }, tools() { return () => {} } })
  stdRoot.provide('workingDirectory', { get() { return ws }, async ensure() { return ws } })
  new LocalFileSystem(stdRoot, { cwd: ws, diffBasisMaxBytes: 10 * 1024 * 1024 })
  const stdIso = stdRoot.isolate('fs')
  const stdFiber = stdIso.plugin(projectFoldersPlugin, { mode: 'standard' })
  await stdFiber
  assert.ok(stdSections.some(s => s.name === 'project-folders:policy' && s.text.includes('`use_project({') && s.text.includes('`download_file({') && !s.text.includes('tools.') && !s.text.includes('run_code')), 'standard-mode policy uses direct tool names')
  try { await stdFiber.dispose?.() } catch { /* ignore */ }
  ok('mode-aware policy: standard preset config gets direct-tool wording')

  console.log(`\nAll ${checks.length} integration checks passed.`)
} finally {
  if (server) await new Promise(resolve => server.close(resolve))
  try { await fiberToolFs?.dispose?.() } catch { /* ignore */ }
  try { await fiberPlugin?.dispose?.() } catch { /* ignore */ }
  await rm(ws, { recursive: true, force: true }).catch(() => {})
  await rm(outside, { recursive: true, force: true }).catch(() => {})
}
