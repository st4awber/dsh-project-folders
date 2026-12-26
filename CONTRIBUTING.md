# Contributing

感谢关注 `dsh-project-folders`！欢迎提交 Issue 反馈问题或 Pull Request 改进实现。

## 开发流程

1. Fork 并克隆仓库。
2. 修改 `lib/`、`cordis.patch.yml` 或相关文件。
3. 运行集成测试（需要本机已安装 DSH，详见 README 的「开发与测试」）：

   ```powershell
   $env:DSH_INSTALL_DIR = "<DSH install dir>\node_modules\@deepseek-ai\dsh"
   $env:ELECTRON_RUN_AS_NODE = "1"
   & $env:DSH_NODE_EXECUTABLE ".\verify\integration.mjs"
   ```

4. 在 Pull Request 中说明测试环境的 DSH 版本、Node 版本与操作系统，以及你修改或新增的行为。

## 提交 Issue 时请附上

- DSH 版本与操作系统；
- 复现步骤、期望结果与实际结果；
- 相关工具调用参数、返回路径及必要日志（请先移除密钥、令牌与个人隐私信息）。

## 约定

- 保持 `ptc-workspace` 与内置 PTC、`standard-folders` 与内置标准模式的插件组成同步；如 DSH 升级导致预设声明需要更新，请在 PR 说明上游版本并重新运行测试。
- 新增路径规则时同步更新 README、`docs/ARCHITECTURE.md` 与集成测试。
- 不要在仓库中提交 `dist/`、`*.tgz`、`node_modules/`、本机路径或凭据。
- 文档与工具描述保持“按项目整理文件夹/保存文件”的表述，避免使用会让人误解为备份或离线存放的词汇。
