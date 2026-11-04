# 代码结构与维护说明

## 模块职责

| 文件 / 目录 | 职责 |
| --- | --- |
| `launch.py` | 后台启动与停止、端口检查、当前应用协议健康检查及失败清理 |
| `start.sh` / `stop.sh` / `启动.command` | 虚拟环境与依赖准备、命令行及 Finder 启停入口 |
| `backend/app.py` | FastAPI API、当前标注 schema、数据集读取、视频解码、SQLite 持久化、导出与翻译服务 |
| `backend/annotations.py` | 单层标注格式常量、包含首尾的区间校验与覆盖率、逐帧标签等价比较 |
| `backend/subtasks.py` | LeRobot 子任务词表校验、逐帧标签还原、Parquet 分批写入与嵌入特征声明同步 |
| `backend/browser_lifetime.py` | 浏览器连接计数、刷新宽限时间和自动停止监测 |
| `backend/folder_picker.py` / `native/` | macOS 原生目录选择器及按需编译 |
| `backend/translation_glossary.json` | 中文常用句与术语映射 |
| `frontend/src/main.tsx` | 单层编辑状态、草稿保存队列、快捷键、工作台和对话框 |
| `frontend/src/types.ts` / `api.ts` | 共享标注类型与同源 JSON 请求 |
| `frontend/src/browserLifetime.ts` | WebSocket 保活与页面离开 / 恢复处理 |
| `frontend/src/Timeline.tsx` / `timelineMath.ts` | 时间轴选择、边界调整、包含首尾的范围与吸附 |
| `frontend/src/VideoPreview.tsx` / `videoSeekQueue.ts` | 原生视频逐帧定位、串行 JPEG 回退与拖动请求合并 |
| `frontend/src/SyncedCamera.tsx` / `cameras.ts` | 多视角识别与同步 |
| `frontend/src/SignalPlot.tsx` | Action / State SVG 曲线 |
| `frontend/src/style.css` | 工作台样式及响应式布局 |
| `tests/` / `frontend/tests/` | 后端数据契约与启动器集成测试、前端逻辑测试 |
| `docs/images/` | README 等文档引用的界面截图 |

## 文件维护

- 仓库保留源码、测试、依赖清单、前端锁文件和文档资源。文档截图统一放在 `docs/images/`；临时调试截图无需提交。
- `frontend/dist/` 由 `npm run build` 生成，克隆仓库后需先构建再启动。原生选择器可执行文件由 `backend/folder_picker.py` 按需编译，`Info.plist` 与 Objective-C 源码随仓库保留。
- `__pycache__/`、`.pytest_cache/`、`.ruff_cache/` 和 `*.tsbuildinfo` 是可再生缓存；清理后会在运行或检查时重新生成。
- `.local/` 包含用户草稿、备份与下载模型，按用户数据保留，不作为缓存清理。`.venv/` 和 `frontend/node_modules/` 为本地依赖环境。

## 数据契约

应用版本为 0.2.0。数据交换格式固定为 `lerobot-subtasks`：

- `meta/subtasks.parquet`：Pandas 的 `subtask` 名称索引与从 0 连续编号的 int64 `subtask_index`。
- `data/**/*.parquet`：每帧的 `subtask_index`，按 episode_index + 局部 frame_index 匹配。
- `meta/info.json`：`features.subtask_index = {"dtype": "int64", "shape": [1], "names": null}`。
- 标注 API：`{revision, segments, reviewed}`；导出 API：`{destination}`。
- 辅助文件 `meta/sharingai/annotations.json`：version 3、format、inclusive 区间、fps 与 episodes。每个 episode 只含 revision、segments 和 reviewed。

API 请求、当前草稿和辅助标注均校验字段与区间，不接受额外的恢复字段。未标注的标准 LeRobot v3 数据集从空白开始；带旧双层标注、旧应用目录或阶段占比文件的数据集直接拒绝。不存在自动迁移、旧路径回退或导出时转换旧字段的逻辑。

标准逐帧标签是导入依据。相邻同名帧合并为区间；当前辅助文件与逐帧标签完全一致时，可恢复编辑边界、中文与完成状态。导入的 -1 / null 显示为空白；草稿允许留空，完成标记和导出要求完整覆盖。

## 工作区与配置

运行数据根目录由 `SHARINGAI_HOME` 指定，默认为项目 `.local`。当前数据库为 `workspace.sqlite3`：

| 表 | 内容 |
| --- | --- |
| `annotations` | 按 dataset 路径哈希与 episode 存储 revision、单层标注 JSON 和更新时间 |
| `recent` | 当前工作区最近打开的数据集 |
| `translations` | 当前工作区的翻译缓存 |

初始化仅创建这三张表，不查询旧项目数据库。浏览器状态使用 `sharingai.subtasks.*`，运行配置统一使用 `SHARINGAI_*`，不回退到以前的命名空间。启动器仅识别当前应用名称与标注协议版本。

## 数据流

打开数据集 → 校验标准目录与字段 → 读取 info、episode 和子任务词表 → 逐帧标签还原区间 → 校验当前辅助信息 → 一次查询载入当前草稿 → 按需加载 timestamp / 视频 → 编辑与区间校验 → 按 revision 排队保存 annotations 表 → 获取独立导出快照并检查覆盖 → 复制源数据到临时目录 → 分批写入逐帧标签、词表和特征声明 → 写当前辅助文件 → 移动到目标目录。

视频定位采用 episode 内 timestamp 加视频偏移。标注区间始终是包含首尾的局部帧号。导出保留视频、动作、状态、任务、episode metadata 和 stats；所有修改只写入副本。

SQLite 连接在上下文退出时关闭。同一数据集的多窗口保存以 revision 检查冲突。导出和概览使用独立快照；后台任务与已打开数据集保存在进程内，重启后需重新打开。

## 浏览器生命周期

启动器为后台子进程设置 `SHARINGAI_AUTO_STOP=1`。每个工作台网页持有同源 WebSocket，最后一个连接断开后等待 5 秒，再正常停止服务；宽限期间重连会取消停止。首次连接前不会自动停止，以支持 `--no-browser`。直接运行 Uvicorn 的开发模式默认不启用自动停止。

## 验证

后端测试覆盖标准词表、跨分片和乱序帧、新格式回读、工作区隔离、旧格式拒绝、无效辅助文件与草稿、标注冲突、源文件不变、视频偏移、Range 请求和启动器协议检查。前端测试覆盖时间轴范围与吸附、相机识别和视频定位队列。未执行完整 LeRobot SDK 或模型训练。
