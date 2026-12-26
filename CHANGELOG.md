# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.3.0] - 2026-12-26

### Added

- One bundle now provides **two presets** that share the same project-folder implementation:
  - `ptc-workspace` / **PTC 项目文件夹** — mirrors the shipped PTC preset (updated against DSH `0.3.0-rc.5`).
  - `standard-folders` / **标准项目文件夹** — mirrors the shipped standard preset of DSH `0.3.0-rc.5` (direct tool calls, workflow tools enabled, `tool-cordis`).
- Mode-aware system prompt policy selected by per-preset `config.mode` (`ptc` uses `tools.*` / `run_code` wording; `standard` uses direct tool names).
- Integration check for both policy flavors; total 26 checks.

### Changed

- Raised `engines.dsh` to `^0.3.0-rc.5`.
- PTC preset's `skill-filesystem` path expression synced with the rc.5 shipped preset.
- Documentation now covers both presets in one repository and one plugin package.

### Removed

- Separate `dsh-standard-project-folders` plugin/repository; standard mode now lives in this single bundle.

## [1.2.0] - 2026-12-19

### Changed

- Renamed the project, npm package, GitHub repository, display name and documentation to focus on its actual purpose: **organizing workspace folders by project** (`dsh-project-folders`, preset display name「PTC 项目文件夹」).
- Replaced wording that suggested archiving with plain save/organize terminology throughout the prompt, tool descriptions, notices and docs.
- Moved helper module to `lib/folders.js`; exported subpath is now `./folders`.
- Public documentation now covers only the general workspace folder-organization feature; personal environment setup notes were removed.
- Broadened `engines.dsh` to `^0.3.0-rc.1`.

## [1.1.0] - 2026-12-15

### Changed

- **Breaking policy change:** reorganized the folder policy from **file-type folders** to **project folders**. One project now maps to one folder under the workspace; all files of that project (documents, code, images, tables, downloads, logs, temporary files) are saved together, regardless of extension.
- `download_file` now saves downloads into the active project folder (or a project-relative/explicit project subpath) and returns `{ path, relativePath, project, bytes, url, status, redirected }`.
- Root watcher now moves new/modified root-level files into the active project folder rather than a type directory.

### Added

- `tools.use_project({ name })` PTC SDK binding to declare or switch the current project per conversation; same folder name is reused across conversations; different names create separate folders.
- Project-relative subpaths are saved inside the active project instead of creating new top-level folders.
- Per-session active-project tracking with workspace-level synchronization in `tools/pre-execute`.

### Removed

- File-type classification folders (`文档与办公`, `源代码`, `表格与数据`, `图片与设计`, `下载与压缩包`, `其他`) and their classifier.

## [1.0.0] - 2026-12-15

### Added

- Initial DSH bundle adding the `ptc-workspace` Agent preset modeled on the shipped PTC preset.
- Isolated `fs` service wrapper redirecting root-level file writes/edits/patches into file-type folders.
- `tools.download_file` HTTP(S) download tool confined to the workspace.
- `tools/pre-execute` / `tools/post-execute` root-directory guard for shell and direct Node writes.
- Workspace policy system prompt section and 17 offline integration checks.

[1.3.0]: https://github.com/st4awber/dsh-project-folders/releases/tag/v1.3.0
[1.2.0]: https://github.com/st4awber/dsh-project-folders/releases/tag/v1.2.0
