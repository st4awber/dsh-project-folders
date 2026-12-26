# dsh-project-folders

**项目文件夹预设（PTC + 标准模式）** — 一个面向 DeepSeek Harness（DSH）的插件包（bundle）：同时提供两个与内置模式同构的 Agent 预设，用来**按项目整理工作区文件夹**。

| 预设 | 预设 id | 界面显示名 | 基于内置模式 |
|---|---|---|---|
| PTC 项目文件夹 | `ptc-workspace` | **PTC 项目文件夹** | PTC（`ptc`） |
| 标准项目文件夹 | `standard-folders` | **标准项目文件夹** | 标准（`standard`） |

> **一个项目 = 工作区内的一个文件夹。** 同一项目的文档、代码、图片、表格、下载、素材、日志、临时文件，都直接保存进同一个项目文件夹；不同项目使用不同文件夹；不在工作区根目录直接创建、写入、修改或下载文件。
>
> 本仓库是 **DSH 插件（bundle）**，不是 Skill 包；它通过 `package.json` 的 `dsh.bundle` 声明预设、隔离文件服务和工具绑定。两个模式共用同一套项目文件夹实现，只有一个插件、一个安装包。

## 为什么做这个插件

如果你也经常让 DSH 处理各种杂七杂八的事情，又不喜欢每件事都新建一个工作区，而是把各种任务都放进同一个工作区（比如 `Default`）里做，很容易遇到两个问题：

1. **工作区根目录越来越乱**：DSH 默认把 `plan.md`、`report.xlsx`、图片、压缩包、各种脚本和临时文件直接丢在工作区根目录。任务一多，`Default` 里堆满文件，分不清哪些文件属于哪件事。
2. **给了完全权限后，模型有时未必老老实实待在工作区里**：它可能把文件写到工作区之外，或者同一个任务的文件散落在不同位置，事后很难找、也很难整理。

这个插件的目的，就是**让同一个工作区（如 `Default`）可以长期承载多个互不相干的项目，同时保持目录整洁**：

- **不需要每个小任务都新建工作区**：继续在 `Default` 里干活即可；
- **一个项目一个文件夹**：每件事在 `Default` 下有自己的文件夹，例如 `Default/旅行计划/`、`Default/网站改版/`；
- **同一项目的所有文件放在一起**：文档、代码、图片、表格、下载、临时文件都直接保存进同一个项目文件夹，不再按文件类型拆散，也不散落在 `Default` 根目录；
- **同一会话可以切换不同项目**，不同会话做同一个项目时复用同一个项目文件夹；
- **文件优先在工作区内落地**：写文件、下载文件默认进入当前工作区的当前项目文件夹，根目录不再越用越乱。

说得直白一点：**工作区还是那一个工作区，但里面的内容按项目分门别类放好。DSH 负责干活，插件负责让它把产物放进对应的“项目抽屉”，而不是随手丢在 `Default` 桌面上。**

### 关于完全权限的边界

插件通过隔离的文件系统包装、根目录守卫和系统提示词，让模型写入和下载的文件默认落进当前工作区的项目文件夹；其中 `download_file` 会硬性拒绝工作区外目标。不过它不是操作系统级沙箱：如果模型显式传入工作区外的绝对路径给原生 `write` / `edit`，插件不会强行改写，仍由 DSH 宿主的权限策略和文件沙箱决定。给完全权限时，避免写到工作区外主要依靠预设规则约束；需要硬性限制时，请在 DSH 主机侧同时收紧文件访问范围。

## 两个预设有什么区别

两个预设的项目文件夹逻辑、`use_project`、`download_file`、隔离 `fs` 包装、根目录守卫完全相同；区别只来自它们各自复制的内置模式：

| | PTC 项目文件夹（`ptc-workspace`） | 标准项目文件夹（`standard-folders`） |
|---|---|---|
| 基础模式 | PTC | 标准模式 |
| 工具调用方式 | 在 `run_code` 里通过 SDK 调用 `tools.use_project` / `tools.download_file` / `tools.write` 等 | 模型直接调用 `use_project` / `download_file` / `write` 等工具 |
| 工具注册 | 含 `tool-registry-ptc` | 含 `tool-cordis`，无 PTC 工具注册表 |
| 工作流工具 | `workflow-ptc` / `tool-workflow` 与内置 PTC 一样禁用 | `workflow-ptc` / `tool-workflow` 与内置标准模式一样启用 |
| 提示词策略 | 说明 `tools.use_project` / `tools.download_file` 等 PTC SDK 写法 | 说明直接调用 `use_project` / `download_file` / `pwsh` 等工具 |
| 模式顺序 | `order: 6` | `order: 7` |

除以上差异外，两个预设的其余插件组成都分别与内置 `ptc` / `standard` 一致，并共用同一份插件代码。

## 功能特性

- **一个插件、两个预设**：安装一次即可在模式下拉框看到 **PTC 项目文件夹** 和 **标准项目文件夹**。
- **与内置模式同构**：分别逐项复制 PTC 与标准模式的插件组成、persona、工具和运行时配置；仅将 `tool-fs` 放进独立 `fs` 隔离组并额外挂载本插件。内置 `ptc` 和 `standard` 预设保持原样。
- **按项目分文件夹，不按文件类型拆顶层目录**：项目 A 的 `plan.md`、`行程.xlsx`、`地图.png`、`app.py`、`bundle.zip` 全部保存在 `<workspace>/项目A/` 内。
- **同一项目复用同一文件夹**：同一会话切回旧项目，或不同会话运行同名项目，都复用已有文件夹。
- **同一会话可运行多个项目**：开始新项目时再次声明项目名即可切换，旧项目文件留在原处。
- **文件工具自动定位保存位置**：原生 `write` / `edit` / `apply_patch` 经隔离 `fs` 包装后自动定位到当前项目，并返回真实路径；裸文件名 `read` / `edit` 可按当前项目查找。
- **根目录守卫兜底**：shell 或脚本直接写到工作区根目录的新文件或被修改的根级旧文件，在工具返回前移入当前项目文件夹，并在结果中给出新路径。
- **下载保存到项目内**：新增 `download_file({ url, file_path?, overwrite? })`，只允许保存到当前工作区内，默认进入当前项目文件夹。

## 环境要求与兼容性

- 适用于 DeepSeek Harness Desktop；`engines.dsh` 为 `^0.3.0-rc.5`。
- 已在 DSH Desktop `0.3.0-rc.5` 的真实运行环境验证，26 项离线集成检查通过。

## 安装

### 从 GitHub 安装 bundle

在 DSH 插件管理中将本仓库作为 bundle 安装：

```text
https://github.com/st4awber/dsh-project-folders
```

或先克隆到本地后安装本地目录：

```sh
git clone https://github.com/st4awber/dsh-project-folders.git
```

安装完成后，打开 DSH 的「新会话」，在模式下拉框中选择：

- **PTC 项目文件夹**（预设 id：`ptc-workspace`），或
- **标准项目文件夹**（预设 id：`standard-folders`）。

> 安装或修改插件后建议重启 DSH / 重新加载 profile；已打开的旧会话不会自动切换预设，请新建会话。

### 从源码打包

```sh
git clone https://github.com/st4awber/dsh-project-folders.git
cd dsh-project-folders
npm pack --pack-destination dist
```

产物为 `dist/dsh-project-folders-<version>.tgz`，可用于本地/手动安装或附加到 GitHub Releases。

## 使用

### PTC 项目文件夹

工具在 `run_code` 里通过 SDK 调用，和内置 PTC 模式一样：

```js
const project = await tools.use_project({ name: '旅行计划' })
// { name: '旅行计划', folder: '旅行计划', path: '<workspace>/旅行计划', relativePath: '旅行计划', created: true }

await tools.write({ file_path: 'plan.md', content: '# 旅行计划\n' })
await tools.write({ file_path: '行程.xlsx', content: '...' })
const download = await tools.download_file({
  url: 'https://example.com/files/guide.pdf',
  file_path: 'assets/guide.pdf',
})
```

### 标准项目文件夹

工具由模型直接调用：

```json
use_project({ "name": "旅行计划" })
write({ "file_path": "plan.md", "content": "# 旅行计划\n" })
write({ "file_path": "行程.xlsx", "content": "..." })
download_file({ "url": "https://example.com/files/guide.pdf", "file_path": "assets/guide.pdf" })
```

### 保存结果

```text
<workspace>/
└─ 旅行计划/                 ← 一个项目文件夹，混合文件类型放在一起
   ├─ plan.md
   ├─ 行程.xlsx
   └─ assets/
      └─ guide.pdf
```

开始另一个项目时再次声明项目名（PTC 用 `tools.use_project`，标准模式用 `use_project`）：

```js
await tools.use_project({ name: '网站改版' })
await tools.write({ file_path: 'index.html', content: '<h1>Site</h1>' })
```

`网站改版` 成为当前会话的激活项目；`旅行计划` 的文件留在原处。再次声明 `旅行计划` 会复用原来的文件夹（`created: false`）。另一个会话运行同名 `旅行计划` 同样复用该文件夹。

### `use_project({ name })`

- **输入**：`name: string` — 简短、稳定的项目名。
- **行为**：把项目名规范化为安全的单层文件夹名，在当前工作区根目录创建或复用该文件夹，并把它设为该会话的激活项目。
- **返回**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | `string` | 请求的项目显示名 |
| `folder` | `string` | 实际项目文件夹名（匹配已有文件夹的大小写） |
| `path` | `string` | 项目文件夹真实绝对路径 |
| `relativePath` | `string` | 相对工作区的项目文件夹名 |
| `created` | `boolean` | `true` 表示新建；`false` 表示复用已有项目文件夹 |

### `download_file({ url, file_path?, overwrite? })`

- 支持 HTTP(S) GET，跟随重定向；默认超时 300 秒，超过 256 MiB 不会写入。
- 只允许保存到当前工作区；显式指向工作区外的目标会报错。
- 省略 `file_path` 时按 `Content-Disposition`、URL 文件名、`Content-Type` 推导文件名和缺失扩展名，存入当前激活项目文件夹。
- 裸文件名存入当前激活项目文件夹；工作区内不存在的首段子路径（如 `assets/guide.pdf`）嵌套到当前项目内；显式已存在的 `项目文件夹/文件名` 保持原位置。
- 默认不覆盖：重名生成 `name (2).ext`；传 `overwrite: true` 才替换同名文件。

返回对象：

| 字段 | 类型 | 说明 |
|---|---|---|
| `path` | `string` | 最终绝对路径 |
| `relativePath` | `string` | 相对工作区路径，首段为项目文件夹 |
| `project` | `string` | 接收该文件的顶层项目文件夹 |
| `bytes` | `integer` | 写入字节数 |
| `url` | `string` | 跟随重定向后的最终 URL |
| `status` | `integer` | HTTP 状态码 |
| `redirected` | `boolean` | 保存位置是否被调整到项目文件夹、嵌套到项目内或被重命名 |

## 路径解析与保存规则

隔离 `fs` 包装只调整当前工作区范围内的路径（两个模式通用）：

| 目标路径形式 | 行为 |
|---|---|
| 裸文件名 / 工作区根目录单层文件，如 `plan.md` | → `<workspace>/<激活项目>/plan.md` |
| 已存在的工作区根级目录（列举/读取项目文件夹） | 保持原目录 |
| 首段等于激活项目文件夹名，如 `旅行计划/src/util.py` | 保持 |
| 显式已存在的工作区顶层文件夹，如 `plugins/已有项目/config.json` | 保持，不改写到当前项目里 |
| 未声明项目时的显式嵌套路径 | 保持显式路径；提示词要求先声明项目 |
| 激活项目内尚不存在的新相对子路径，如 `assets/logo.png`、`源代码/demo/main.py` | 放进 `<workspace>/<激活项目>/<相对路径>`，不在根目录新建顶层文件夹 |
| 工作区外绝对路径（`write`/`edit` 等） | 不静默改写，交给宿主文件系统策略处理；`download_file` 会直接报错 |
| 已存在的根级历史文件 | 不会被移动；本模式按项目文件夹语义解析裸文件名，历史根文件请先在其它模式或显式项目路径中处理 |

若模型尚未声明项目，裸文件名会保存到工作区的兜底文件夹 `未命名项目/`，仍不会落在工作区根目录。

## 工作原理

```mermaid
flowchart TD
    A["一个 bundle：dsh-project-folders"]
    A --> P["预设 ptc-workspace<br/>PTC 项目文件夹"]
    A --> S["预设 standard-folders<br/>标准项目文件夹"]
    P --> PG["PTC 插件列表（镜像内置 PTC）<br/>fs 隔离组: project-folders(mode=ptc) + tool-fs"]
    S --> SG["标准插件列表（镜像内置标准模式）<br/>fs 隔离组: project-folders(mode=standard) + tool-fs"]
    PG --> E["共用同一份插件代码<br/>fs 包装 / use_project / download_file / 根目录守卫"]
    SG --> E
```

1. **一个 bundle 声明两个预设**：`cordis.patch.yml` 在 `- insert:` 下同时插入 `preset-ptc-workspace`（id `ptc-workspace`）和 `preset-standard-folders`（id `standard-folders`），分别复制内置 PTC 与标准模式的插件列表。
2. **两个隔离组**：每个预设都把 `@deepseek-ai/dsh-tool-fs` 与本插件 `dsh-project-folders` 放进各自的 `isolate: { fs: true }` 的 `cordis:group`；插件实例通过 `config.mode`（`ptc` / `standard`）选择提示词措辞，其余逻辑完全共用。
3. **隔离 `fs` 包装**：插件从根上下文取得真实 Host FileSystem，通过 `ctx.provide('fs', projectFs)` 为该组提供 Proxy facade；只重写 `resolve()`，按当前激活项目调整工作区路径，并把其余方法绑定到真实 `fs`。因此原生文件工具无需改写。
4. **会话项目状态**：`use_project` 将激活项目存入当前会话状态与工作区当前项目表；每次工具 `pre-execute` 时同步该会话的激活项目，让只拿到 `cwd` 的 `fs.resolve()` 获取当前项目。
5. **根目录守卫**：预设作用域监听 `tools/pre-execute` 与 `tools/post-execute`，快照工作区根目录的普通文件。工具执行期间新出现或被修改的根级文件被移入当前项目文件夹，并在工具结果后追加 `[project-folders]` 提示；覆盖 shell 重定向、`curl -o`、脚本直接写文件等绕过文件工具的场景。
6. **系统提示词策略**：`project-folders:policy` 段落说明按项目整理文件夹、先调用 `use_project`、文件工具与 shell 的正确用法，以及切换项目/跨会话复用规则；PTC 模式使用 `tools.*` 写法，标准模式使用直接工具名。

详细设计与边界见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

## 与内置模式的对照

`ptc-workspace` 复制内置 `ptc` 的全部插件组成（含 `tool-registry-ptc`，`workflow-ptc` / `tool-workflow` 禁用）；`standard-folders` 复制内置 `standard` 的全部插件组成（含 `tool-cordis`，`workflow-ptc` / `tool-workflow` 启用）。

两个预设的共同差异仅在于：

- `tool-fs` 移入各自的 `project-folders-fs` 隔离组，并与 `dsh-project-folders` 同组；
- 新增 `use_project` 与 `download_file` 两个工具绑定；
- 新增项目文件夹提示段与根目录守卫。

内置 `ptc` / `standard` 预设不被修改，默认预设选择也不被修改。

## 项目结构

```text
.
├─ package.json                # DSH bundle 清单、engines、npm 元数据
├─ cordis.patch.yml            # 两个新预设声明（PTC + 标准模式，各自隔离 fs 组）
├─ lib/
│  ├─ index.js                 # Host 插件：fs 包装、use_project、download_file、根守卫、按模式生成策略提示
│  └─ folders.js               # 项目路径/文件名校验与下载命名辅助函数
├─ locale/{zh,en}.json         # 插件本地化标题与描述
├─ icon.svg                    # 插件图标
├─ docs/ARCHITECTURE.md        # 设计、路径规则、状态与边界
├─ verify/integration.mjs      # 真实 Cordis + LocalFileSystem + stock tool-fs 集成测试
├─ README.md
├─ CHANGELOG.md
├─ CONTRIBUTING.md
└─ LICENSE                     # MIT
```

## 开发与测试

集成测试使用真实 Cordis 运行时、真实 `LocalFileSystem`、真实 `@deepseek-ai/dsh-tool-fs` 与本插件，不调用模型、不访问外网（下载测试使用 `127.0.0.1` 回环 HTTP 服务器）。

前提：本机已安装 DSH，并定位到其 `@deepseek-ai/dsh` 包目录，设置 `DSH_INSTALL_DIR`。

```powershell
$env:DSH_INSTALL_DIR = "<DSH install dir>\node_modules\@deepseek-ai\dsh"
$env:ELECTRON_RUN_AS_NODE = "1"
& $env:DSH_NODE_EXECUTABLE ".\verify\integration.mjs"
```

当前测试共 26 项，覆盖项目创建、混合文件类型同目录、裸名读写编辑、项目内相对子路径、已有顶层目录保留、`apply_patch`、同一会话切换/切回项目、不同会话同名复用/异名隔离、`download_file` 各路径与错误、根目录守卫对新建与旧文件修改的处理，以及两种 `mode` 对应的策略提示措辞。

## 已知边界

- 这是**工作区文件夹整理策略插件**，不是操作系统级沙箱。显式指向工作区外的 `write`/`edit` 路径不被改写，由宿主权限策略决定；`download_file` 只允许工作区内目标。
- 项目身份基于**项目名**；跨会话复用需要相同项目名，区分项目需要不同项目名。项目文件夹本身是事实来源，不维护额外别名或元数据。
- 工作区根目录已有历史文件不会被自动整理；本模式下根级名称按当前项目文件夹语义解析。
- `run_code`（PTC）或脚本内直接用 Node API 在根目录写文件时，文件在程序执行期间暂存于根目录，外层工具调用结束后由守卫移入项目文件夹并提示；程序中途如需读取请直接用项目内路径写入。
- 激活项目状态保存在 Host 进程内存中；宿主重启或会话恢复后，模型应按策略重新调用 `use_project`。未声明时保存到 `未命名项目/`。
- 同一工作区多个会话并发交叉写入时，`fs.resolve` 只看到公共 `cwd`，归属以每次调用 `pre-execute` 同步的会话项目为准；极端并发冲突时以实际返回路径为准。
- `download_file` 仅支持 HTTP(S) GET，响应整体读入内存后写入（上限 256 MiB），不处理登录态、代理或客户端证书等特殊场景。

## 许可

[MIT](./LICENSE) © 2026 st4awber

## 贡献

欢迎提交 Issue 和 Pull Request。修改后请运行 `verify/integration.mjs`，并说明测试环境的 DSH 版本与操作系统。详见 [CONTRIBUTING.md](./CONTRIBUTING.md)。
