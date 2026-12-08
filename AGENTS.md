# Scripting 项目协作规则（所有新对话先读）

## GitHub-first 开发与商店发布规范（2026-12-08，优先于下方历史流程）

- 唯一正式源码和发布基准：`riccilnl/my-scripting-widgets` 的 GitHub `main`。后续所有 ChatGPT 脚本开发直接读取、修改、测试并提交 GitHub 项目，不直接编辑、覆盖或生成手机端源码；手机只通过 Scripting 原生「远程资源」更新，除非用户明确授权临时实机诊断或本地修复。Fedora/Cora 可作为测试或打包工作区，不是另一个正式源码来源。
- 每个正式脚本保留一个 `scripts/<固定项目名>/` 源码目录和根目录一个同名 `<固定项目名>.scripting` 安装包；项目名/包名是稳定分发身份，不随显示名称变化。旧的仅安装包项目继续保留，未正式发布的源码项目不得擅自打包发布。
- 修改正式脚本必须递增 `script.json.version`，保留原有存储身份及稳定的 `remoteResource.url`，默认自动更新间隔 3600 秒；已有兼容 URL 不可直接移除。
- 每次正式发布先验证源码、生成安装包，再从**实际安装包**生成商店索引：`node scripts/update_links.js --project "<固定项目名>"`，`python3 scripts/catalog.py`，`python3 scripts/catalog.py --check`。索引包含稳定 ID、安装包 Git blob SHA、大小、包内版本和历史名称别名，不读取尚未发布的源码版本。
- 同一发布提交应包含对应源码、安装包、`catalog.json` 和必要的 README 安装链接；若由现有 GitHub Actions 负责打包，则必须等制品及索引均已落到 main 并核实。禁止只提交源码就声称已发布；禁止顺手重打包无关项目。
- 发布后重新读取远端提交、校验安装包与源码、索引 SHA 和实际版本。其他聊天可能同时维护项目，提交必须基于最新 main，使用非强制 ref 更新和旧 head 检查，遇到冲突重新核对。
- 个人脚本商店只展示根目录正式安装包。索引滞后时允许按实际包 SHA 回退读取，不能显示未发布的版本。新增正式安装包后刷新自动发现，无需修改商店源码。
- 新项目发布前应记录 README/必要使用说明，不将测试、临时备份、凭据、私有配置打入安装包。自动测试通过不等同真机验收。


## 历史 Fedora 工作区（可选测试环境）
- Cora 项目 ID：`scripting`；Fedora 节点：`node_8f19a246f47907a8b4837c1ffc511a7d`。
- Git 根目录：`/home/ricci/Work/scripting`；Rime 源码：`scripts/rime输入法`。
- GitHub 远端：`origin = https://github.com/riccilnl/my-scripting-widgets.git`。先运行 `git status -sb` / `git branch -vv`，不要猜测当前分支。
- Rime 0.3.44 是历史冻结基线；正式 main 当前版本以 scripts/rime输入法/script.json 和 CI 实际打包制品为准。预览开发使用独立分支，未经真机验收不得移入正式版。

## Git 执行的已验证事实（2026-10-13）
- **Git 不是不能用！** Cora 的 `project_native_run` 可以执行本地 Git、提交与读远端。联网 Git 命令必须传 `network_enabled: true`。
- 实测 `GIT_TERMINAL_PROMPT=0 git ls-remote origin HEAD` 在联网授权下成功。
- 实测 `GIT_TERMINAL_PROMPT=0 git push --dry-run origin HEAD:refs/heads/perf/rime-startup-trace` 失败：`could not read Username for 'https://github.com'`，原因是本机 HTTPS Git 没有推送凭据，**不是 Cora 或 Git API 不能推送**。本机没有已验证的 GitHub SSH 身份；`use_git_ssh: true` 不是免登录开关。
- **历史备用推送路线**：Cora 读取源码／测试／本地提交 → 已连接的 GitHub 插件创建远端 tree/commit 并用 `expected_sha` 更新分支 → GitHub Actions 打包 → Cora 联网 fetch 后有条件地对齐本地。
- 操作顺序、实际调用参数、禁忌和失败恢复见 **`scripts/rime输入法/docs/GIT_WORKFLOW.md`**；任何新对话遇到“git 不能用/不能推送”必须先阅读该文件并区分网络、认证与平台执行入口。
- **禁止**在尚有未推送本地提交或未保存工作区时盲目 `git reset --hard`、`git pull`、`git push --force`；禁止未经审计将预览分支推向 `main`。

## 开发 / 发布约束
- 先读 `README.md`、`scripts/rime输入法/docs/STARTUP_DIAGNOSTICS_2026-10-13.md` 与相关审计报告。
- 最低回归：`node --test scripts/rime输入法/tests/runtime.test.cjs`、`node --test scripts/update_links.test.js`、`git diff --check`。
- 预览更新 URL 必须同时维护 `Rime-startup-trace-latest.zip` 与用户手机旧配置固定指向的 `Rime-startup-trace-0.3.46-preview.scripting` 兼容入口；实际更新以手机 `script.json` 确认为准。
- 记录失败经验和当前可运行命令；不得把 GitHub 插件的授权误认为戴尔 `git push` 已自动拥有认证凭据。

## Scripting 脚本开发与发布闭环（2026-11-05，所有脚本适用）
- **每次创建或修改脚本，必须按顺序完成：创建/修改源码 → 验证 → 发布 GitHub → 核实线上版本。** 用户要求修复即默认授权发布，不得只修改本地或只提出发布方案；无需用户重复提醒。
- 验证包含相关测试、打包校验、`git diff --check`；有条件时进行 TypeScript/TSX 构建检查。没有真机验收必须明确标注，不能把构建通过当成手机功能通过。
- 发布时同步维护 `scripts/<项目>/script.json` 版本号和 `remoteResource.url`，使用项目既定打包命令生成 `<项目>.scripting`，确保 GitHub 上的源码和安装包一致、稳定安装 URL 不变，兼容后续更新。
- 本机 Git 无推送认证时，使用已连接 GitHub 插件更新远端 Git tree/commit/ref，并由 GitHub Actions 构建发布；不得因直接 `git push` 失败就停止。工作流如需更新，应注意 Actions 默认 token 缺少 `workflows` 权限；避免让自动化提交包含工作流文件。
- **验收门槛是线上事实**：检查远端 `main` 的 `script.json` 版本、实际发布的 `.scripting` 包及 CI 发布结果；确认后才向用户报告“已发布/可更新”。如远端未发布成功，继续排障并重试，不能把本地完成表述为交付。
- 检查本地未提交/未推送改动，避免覆盖用户或其他任务的工作；远端发布后安全地同步 Fedora 工作区，禁止盲目强制重置。

## 远程更新配置（所有脚本发布必检）
- 新建或修改 Scripting 脚本时，必须在 script.json 中设置正确的 remoteResource.url，指向 GitHub main 分支该脚本稳定的 .scripting 安装包 URL；不使用临时链接或 commit 固定链接。
- 默认配置 remoteResource.autoUpdateInterval 为 3600 秒；如有不同更新策略，须记录理由。手机端全局自动更新开关与脚本自身配置是两个独立条件。
- 每次发布须验证版本号、远程更新 URL、更新间隔，并检查线上 .scripting ZIP 包内的 script.json 与源码一致。只有线上安装包与固定 URL 验证通过，才可报告“可远程更新”。
