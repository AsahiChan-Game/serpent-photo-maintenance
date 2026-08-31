# 摄影库维护 0.1.1（预发布）

这是一个面向存储与维护完整工作流的独立 Serpent 插件，不依赖「摄影归档」插件，也不读取其配置。当前仅实现用户明确填写的两个目录（原片目录、资源库目录）的位置与容量检查；备份核验和其他维护功能尚未实现，不提供未实现的按钮。

## 已实现范围

- 通过 `fs.lstatSync` / `realpathSync` 检查指定目录及各级上级路径，再用 `fs.statfsSync` 查询所在卷容量。
- 不枚举目录内容、不计算照片总大小、不读取照片/数据库、不调用 Python、不复制/移动/删除文件、不清理缓存、不联网。
- 一项失败不会妨碍另一项检查。重复盘符只表示同一卷，容量不能加总。
- 低空间提醒：可用空间少于 20 GiB，或低于所在卷总容量的 10%。这不是导入容量保证。
- 不识别机械盘/固态盘，不读取 SMART，不验证可写性、索引完整性或备份状态。
- 只在点击「检查存储」或工具栏相应命令时检查；打开页面仅加载上次结果。

## 在 Serpent 中使用

公开源码：[serpent-photo-maintenance](https://github.com/AsahiChan-Game/serpent-photo-maintenance)。指定版本的 GitHub 安装入口：[v0.1.1 Release](https://github.com/AsahiChan-Game/serpent-photo-maintenance/releases/tag/v0.1.1)。可将该链接填入 Serpent 的 GitHub 安装入口，或下载 ZIP 解压后本地安装。当前为 alpha，GitHub 标记为 Pre-release，不承诺自动更新渠道已经可用。

1. 打开目标摄影资源库，通过「设置 → 插件 → 安装插件」的目录选择器选择解包后直接包含 `serpent-plugin.json` 的目录，而不是 ZIP 文件。
2. 本插件以 `unrestricted` 运行，因 Node 本地目录容量检查无法在 restricted 模式执行。必须由用户了解权限后手动信任；安全模式会暂停 unrestricted 插件。插件不会替你变更安全设置。
3. 打开独立的「摄影库维护」工作台或插件设置页。首次填写实际原片目录与库目录，再点击「检查存储」。
4. 工具栏也提供检查命令，使用本插件当前库保存的目录；结果在本插件页面读取。未填写目录时各项会提示失败，不自动寻找其他目录。

`unrestricted` 的 Node 能力并非由 manifest 权限强制隔离，因此信任前应检查代码。这里只声明 `library.read`、`storage.read/write`、`ui.workspace/settings`，不需要照片、导入、联网或插件数据目录权限。

## 路径和配置边界

- 只接受盘符绝对目录，例如 `D:\摄影原片`、`C:\摄影库`。拒绝 UNC 网络路径、设备路径、相对路径、`..`、Windows 设备名与不明确的末尾空格/点。
- 逐级拒绝 Node 能识别的符号链接/联接，以及 `realpath` 与输入路径不一致的重定向。此检查不是安全沙箱；Windows 某些 reparse 类型、映射网络盘或检查过程中的目录变化未必能通过 Node 标准接口完全识别。它不会遍历这些目录中的文件。
- `library.inspect()` 的真实 v0.1.4 Guest 投影是 `{id, displayName}`，不会返回库绝对路径。本插件不能证明用户填写的库目录就是当前库，不会读取数据库来猜测。
- 配置键 `storage-config` 和结果键 `storage-report` 均在本插件自身的 `library` scope；Serpent 以插件 ID + 库 ID 隔离。不会读取其他插件的 storage。
- 路径与检查结果属于私人信息；这里只存本地插件配置，但如果用户随后同步整个库，这些记录也可能随库同步。发布插件包不应包含私人配置。
- 数据库不是可随意删除的缓存。本插件没有任何清理按钮。

## 本地验证

```powershell
npm test
node --check entry/main.js
node --check entry/ui/ui.js
```

在公开的独立仓库根目录运行上述命令，使用 Node.js 24。测试仅依赖 Node 内置模块，无需先安装 npm 依赖；不访问实际摄影目录。测试覆盖目录输入、容量数学、缺失目录、单项失败、祖先联接、重定向、库作用域和只读调用约束。真实 Serpent 安装、用户信任、Electron iframe、Windows 磁盘断连/挂载点边界仍需实际验收，单元测试不代表已通过这些项目。

## 对照的接口证据（Serpent v0.1.4）

- `src/scripting/serpent-guest-api.ts`：`projectSerpentGuestLibraryInspectResult`。
- `src/scripting/plugin-trusted-host.ts`：CommonJS `setup` 加载与包含 `.serpent` 的入口上下文。
- `src/shared/plugin-ui-protocol.ts`：ready/mounted、command 和 storage 消息。
- `src/main/plugin-package-ipc.ts`：UI storage 固定绑定本插件的库 scope。

这是一份只读容量检查插件，不应以“硬盘健康检查”或“备份验收”名义使用。

## 构建产物

Release 安装包为 `local.photography.storage-inspector-0.1.1-win32-x64.zip`，SHA-256 见同一 Release 的校验文件。ZIP 根目录直接包含 `serpent-plugin.json`，另含 README、LICENSE 与 `entry/`；不含私人照片、路径、库、凭据或运行日志。

最终维护插件不需要另装 Python 或 Node.js。发布与下载不会自动安装、信任插件或更新任何真实资源库。这是独立社区插件，原创代码使用 MIT License，非 Serpent 官方产品。
