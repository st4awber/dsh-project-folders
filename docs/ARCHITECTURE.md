# Architecture & Design Notes

This document explains how `dsh-project-folders` keeps files organized in project folders inside DSH, for both the **PTC** and **standard** presets.

## 1. What gets installed

The npm package is a standard DSH **bundle** providing two Agent presets from one plugin:

```json
{
  "name": "dsh-project-folders",
  "type": "module",
  "engines": { "dsh": "^0.3.0-rc.5" },
  "dsh": {
    "manifestVersion": 1,
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

`cordis.patch.yml` inserts two preset declarations under one `- insert:`:

| Row id | Preset id | Display name | Order | Mirrors |
|---|---|---|---|---|
| `preset-ptc-workspace` | `ptc-workspace` | PTC 项目文件夹 | 6 | shipped `ptc.patch.yml` |
| `preset-standard-folders` | `standard-folders` | 标准项目文件夹 | 7 | shipped `standard.patch.yml` |

For each preset the plugin list is copied from the corresponding shipped preset at DSH `0.3.0-rc.5`. The only structural differences per preset are:

- `@deepseek-ai/dsh-tool-fs` is moved into a `cordis:group` with `isolate: { fs: true }`;
- `dsh-project-folders` is mounted in the same group with `config.mode` set to `ptc` or `standard`;
- the custom presets declare `name` and `description` for the mode picker.

Everything else is preserved: PTC includes `tool-registry-ptc` with `workflow-ptc` / `tool-workflow` disabled; standard includes `tool-cordis` with `workflow-ptc` / `tool-workflow` enabled. The shipped `ptc` / `standard` presets and the profile's selected default are untouched.

## 2. Project model

```
<workspace>/
├─ 项目A/                 # one project = one folder, mixed file types
│  ├─ plan.md
│  ├─ report.xlsx
│  ├─ app.py
│  └─ assets/cover.png    # optional subdirectories inside the project
├─ 项目B/
│  ├─ index.html
│  └─ notes.md
└─ existing-top-level-dir/ # existing workspace folders stay usable
```

- A project is identified by its normalized folder name (`projectFolderName(name)` in `lib/folders.js`: NFC, whitespace collapsed, Windows-forbidden characters replaced, trailing dots/spaces stripped, reserved device names prefixed, max 80 characters).
- `use_project` scans the workspace root case-insensitively and reuses an existing directory with the same name, returning `created: false`. This makes the folder itself the registry, so reuse works across conversations and after host restarts.
- The fallback folder for undeclared projects is `未命名项目`.

## 3. Host plugin lifecycle and state

`lib/index.js` exports `name`, `inject: ['tools', 'systemPrompt', 'workingDirectory']`, and `apply(ctx, config)`.

Inside `apply`:

- `mode` comes from `config.mode` (`'standard'` selects direct-tool wording; anything else defaults to `'ptc'`). It only affects the policy prompt text.
- `realFs` is obtained from `ctx[Symbol.for('cordis.root')].fs` (the Host filesystem service).
- `sessionProjects`: `WeakMap<Session, { name, folder }>` — each conversation's active project.
- `workspaceProjects`: `Map<workspaceKey, { name, folder }>` — most recently synchronized project for a workspace; used by `fs.resolve()` which receives only `cwd`.
- `projectFs`: Proxy facade provided with `ctx.provide('fs', projectFs)` inside the isolated preset group.

### 3.1 `tools/pre-execute`

For each tool execution (PTC outer `run_code` / nested bindings, or standard direct tools):

1. Resolve the calling session's current workspace with `ctx.workingDirectory.get(session)`.
2. If the session has an active project, copy it to `workspaceProjects` so the upcoming tool body uses the correct project in `fs.resolve()`.
3. Snapshot regular files in the workspace root: `name -> "version|size"`, stored in `WeakMap<exec, Map>`.

### 3.2 `tools/post-execute`

1. Read the snapshot and drop it from the WeakMap.
2. If the session has no active project, fall back to the workspace current project, then to `未命名项目`.
3. Re-scan root regular files. Any file that is new or whose `version|size` changed is moved with `realFs.moveFile` into `<workspace>/<projectFolder>/`; on name collision `uniqueFilePath` picks `name (2).ext`, etc.
4. After calling `next()`, append a text notice `[project-folders] ...` to the tool result content, reporting moved paths or failures.

## 4. `projectFs.resolve()` mapping

The wrapper delegates every method except `resolve` to the bound real `fs`. `resolve(filePath, opts)`:

1. Resolve via the real filesystem with the original `opts` (`cwd`, `signal`).
2. If no absolute `cwd`, the resolved path is outside the workspace, or it is the workspace root itself, return the real target unchanged.
3. Split the workspace-relative path into segments.
4. **Single segment (root-level name):**
   - If the real target is an existing directory, keep it (so listing/reading a project folder works).
   - Otherwise redirect to `<workspace>/<activeProject.folder>/<sanitized name>` (`DEFAULT_PROJECT_FOLDER` when no active project).
5. **Nested path and no active project:** keep the explicit path as-is.
6. **Nested path with an active project:**
   - first segment equals active project folder (case-insensitive) → keep;
   - first segment is an existing directory directly under the workspace (e.g. `plugins`, another existing project folder) → keep;
   - otherwise treat the path as project-relative and redirect to `<workspace>/<activeProject.folder>/<all segments>`, ensuring no new top-level folders are created accidentally.

Because stock `tool-fs` calls `files.fs.resolve(path, resolveOptions)` for read/write/edit/apply-patch and then reports `files.fs.processPath(target)` and emits `fs/observed` events, the wrapper preserves the native observation/versioning pipeline without duplicating tool implementations.

## 5. `use_project` tool

Registered once per preset instance (PTC exposes it as `tools.use_project` through the PTC registry; standard exposes it directly as `use_project`). Parameters: `{ name: string }` (required, non-empty after normalization).

Execution:

- Require a calling session and workspace.
- Normalize the folder name.
- `readdir(workspace, { withFileTypes: true })`; match case-insensitively.
  - existing non-directory entry with that name → throw a descriptive error;
  - existing directory → reuse its actual name (`created: false`);
  - otherwise `mkdir(..., { recursive: true })` (`created: true`).
- Update `sessionProjects` and `workspaceProjects`.
- Return `{ name, folder, path, relativePath, created }`.

## 6. `download_file` tool

Registered once per preset instance (PTC: `tools.download_file`; standard: direct `download_file`). Parameters: `{ url: string, file_path?: string, overwrite?: boolean }`.

- Requires `http://` or `https://`; uses global `fetch` with `redirect: 'follow'`, caller abort signal combined with a 300 s timeout (`AbortSignal.any` / `AbortSignal.timeout`).
- Rejects non-2xx status and responses over 256 MiB (declared `content-length` or actual bytes).
- Derives a suggested filename from `Content-Disposition` (RFC 5987 `filename*` first), then final URL, then original URL; appends an extension from `Content-Type` only when there is no extension and no explicit `file_path`.
- Destination resolution:
  - no `file_path`: `<active project>/<suggested>`;
  - explicit directory (trailing slash or existing directory): append suggested filename;
  - explicit path: pass to `projectFs.resolve`, so bare names enter the active project, new relative subpaths nest inside it, existing project-folder paths are preserved, and outside paths are rejected by `realFs.contains(wsTarget, target)`.
- Existing file and `overwrite !== true`: choose `uniqueFilePath` (`name (2).ext`, ...).
- Ensures parent directory exists, writes bytes via `projectFs.writeBytes`, emits best-effort `fs/observed`.
- Returns `{ path, relativePath, project, bytes, url, status, redirected }`.

## 7. System prompt policy

A `project-folders:policy` section is registered at prompt order 801. The text depends on `config.mode`:

- **PTC mode** references the SDK bindings `tools.use_project({...})`, `tools.download_file({...})`, `tools.pwsh` / `tools.bash` and `run_code`.
- **Standard mode** references the direct tools `use_project({...})`, `download_file({...})`, `pwsh` / `bash`.

Both variants tell the model:

- files are organized into project folders, not split by file type;
- one project = one folder under current workspace, all file kinds together;
- same project name reuses across sessions; different projects use different names;
- declare/switch the project before every project/task and when switching;
- use bare/project-relative paths or explicit returned folder path;
- use `download_file` for downloads;
- shell/script writes must target the project folder; root guard moves root-level files afterward;
- use real returned paths for presentation and follow-up edits.

## 8. Cross-platform notes

- Code uses only Node built-ins (`node:fs/promises`, `node:path`) and standard Web APIs (`fetch`, `AbortSignal`, `URL`).
- `workspaceKey` lowercases paths only on `process.platform === 'win32'`; other platforms use the resolved path as-is.
- Paths are handled with `path.sep` / `path.relative`.
- Both presets enable `bash` on non-Windows hosts and `pwsh` on Windows (same conditional as shipped presets).
- Integration tests run offline against a real DSH installation; set `DSH_INSTALL_DIR` to `<...>/node_modules/@deepseek-ai/dsh` before running `verify/integration.mjs`.

## 9. Boundary and concurrency caveats

- Not an OS-level sandbox: explicit outside-workspace absolute paths passed to `write`/`edit` are not rewritten; host file policy decides. `download_file` alone hard-rejects outside targets.
- Existing root-level legacy files are not auto-moved; bare root names are interpreted through project-folder semantics.
- Host in-memory state can be lost on restart; the prompt requires calling `use_project` at task/project start. Without declaration, root-level files go to `未命名项目/`.
- `projectFs.resolve` sees only the workspace `cwd`, so concurrent tool calls from multiple sessions with different active projects rely on the last `pre-execute` synchronization; normal sequential usage (including switching projects within one session) is deterministic. Actual returned paths are authoritative.
- Root watcher snapshots only regular files directly in workspace root; files created in subdirectories are untouched.
- `download_file` buffers the response in memory; HTTP(S) GET only, no authentication/cookie/proxy handling beyond process environment.
