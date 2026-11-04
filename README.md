# SharingAI · LeRobot 子任务标注工作台

本地运行的 LeRobot v3 视频查看与通用子任务标注工具。使用 FastAPI、React 和 TypeScript，支持逐帧定位、单层子任务标注、离线中文翻译，以及完整数据集副本导出。读写格式采用 [LeRobot 子任务接口](https://huggingface.co/docs/lerobot/main/dataset_subtask)：`meta/subtasks.parquet` 词表与逐帧 `subtask_index`。

![单层子任务工作台（测试数据）](docs/images/workbench.png)

## 快速启动

需要 Python 3.10+、Node.js 22.12+。macOS 的原生文件夹选择器还需要 Xcode Command Line Tools，首次使用时自动编译。

首次克隆后，在项目目录安装前端依赖并构建：

```bash
cd frontend
npm ci
npm run build
cd ..
```

然后在 macOS 双击 `启动.command`，或在项目目录执行：

```bash
./start.sh
```

首次运行会创建 `.venv` 并安装 Python 依赖，需要联网。浏览器打开 [本地工作台](http://127.0.0.1:8765)。服务在后台运行，关闭终端不影响使用；只要还有工作台网页保持连接，服务就一直运行。关闭最后一个工作台网页约 5 秒后自动停止，刷新页面或切换标签页不会停止服务。也可手动停止：

```bash
./stop.sh
```

关闭网页前请等待保存成功。网页通过 WebSocket 持续连接保活，不依赖后台标签页的 JavaScript 定时器；浏览器异常退出或连接中断时，检测断线可能额外需要约 40 秒。使用 `--no-browser` 启动后，会等待首次打开网页，再启用关闭检测。直接运行 Uvicorn 的开发模式默认不自动停止。

`frontend/dist/` 是本地构建产物，不随仓库提交；修改前端源码后重新运行 `npm run build`。前端测试使用 Node 内置 TypeScript 支持。

后端仅监听 `127.0.0.1`。原生文件夹选择器支持 macOS；其他系统可使用界面目录列表或粘贴路径。

## 使用流程

1. 点击“打开数据集”，选择包含 `meta/info.json` 的 LeRobot v3 根目录。
2. 选择 episode 和相机。具备头部（或 front / top）与左右腕相机时，打开数据集默认使用三视角同步播放；相机不足时使用数据集默认的单视角。可随时手动切换视角。
3. 播放或拖动时间轴到当前子任务的结束帧。新片段默认从上一段结束帧 + 1 开始，到当前帧结束；也可用数字输入或 I / O 设置边界。
4. 输入英文子任务名称；可用中文离线翻译辅助，再点击“使用此英文”。翻译结果可编辑。
5. 点击“添加 / 更新这段子任务”，应用编辑并自动保存草稿。仅在输入框修改文字不会自动应用。
6. 点击已有片段编辑；拖动片段边缘调整边界。子任务禁止重叠，草稿允许暂时留空。吸附默认开启，按住 Alt 临时关闭。
7. 完整覆盖后可标记 episode 完成；更改标注会撤回完成状态。
8. 点击导出窗口的“选择保存位置…”选择父文件夹，再按需修改路径末尾的新数据集文件夹名称，也可直接输入完整路径。目标须在原数据集之外且**尚不存在**。导出会复制全部视频和数据，需要足够磁盘空间；原始数据集不会被修改。

切换片段或 episode 会丢弃尚未点击“添加 / 更新”的输入。已应用的修改会排队保存；保存失败时点击保存状态重试，成功后再切换数据集或导出。

| 快捷键 | 操作 |
| --- | --- |
| Space | 播放 / 暂停 |
| ← / → | 前后逐帧 |
| Shift + ← / → | 前后移动 30 帧 |
| I / O | 设置开始 / 结束帧 |
| Backspace | 删除选中片段 |
| Cmd / Ctrl + Z | 撤销 |
| Shift + Cmd / Ctrl + Z | 重做 |
| Esc | 取消片段选择 |

输入框内保留正常文字编辑行为。

## 数据与导出约定

支持 LeRobot v3 视频数据集：

```text
dataset/
├── meta/info.json
├── meta/episodes/**/*.parquet
├── data/**/*.parquet
└── videos/...
```

- 使用 `info.json` 的 fps、视频特征和 `video_path` 模板读取视频。
- 通过 `episode_index` 过滤跨分片逐帧数据，按 `frame_index` 排序。局部帧号必须是 `0..length-1`，timestamp 必须非负、有限且严格递增。
- 视频时间为 episode 的 `from_timestamp` 加对应帧的 timestamp。浏览器通过 MP4 Range 请求解码；无法解码时使用 PyAV JPEG 预览。
- 标注采用 **episode 内局部帧号，首尾都包含**：`[0, 29]` 共 30 帧，下一段从 30 开始。全局 `dataset_from_index / dataset_to_index` 使用另一种范围约定，不可混用。

导出写入以下标准内容：

| 文件 / 字段 | 格式 |
| --- | --- |
| `meta/subtasks.parquet` | Pandas DataFrame，以 `subtask` 名称为索引，`subtask_index` 为 `int64`，按行从 0 连续编号 |
| `data/**/*.parquet` 的 `subtask_index` | 每帧一个 `int64`，引用全数据集共享的子任务词表 |
| `meta/info.json` 的 `features.subtask_index` | `{"dtype": "int64", "shape": [1], "names": null}` |

打开已有子任务数据集时，根据逐帧索引还原时间轴；相同名称的连续帧合并为片段。已有词表索引保持不变，新名称按 episode 与片段顺序追加，同名标签复用同一个索引。标注与视频视角无关。

导出以 `episode_index` 和局部 `frame_index` 匹配每一帧，支持 episode 跨多个数据分片、数据行乱序与不连续的 episode 编号。原有动作、状态、任务、视频、时间戳、全局索引、episode metadata 和 stats 保留；逐帧数据会重写子任务列。原始数据集始终不变。

**所有 episode 的每一帧都必须有子任务才能导出。** 草稿可留空，完成标记也要求覆盖整条 episode。导入的 `-1` / null 显示为未标注空白；不会把它当作词表最后一项，也不会自动猜测标签。导出不写负索引。这是本工具按文档所示 LeRobot 读取方式采用的约束；未完成的进度继续保存在本地草稿中。

辅助文件：

- `meta/sharingai/annotations.json`（version 3）：中文辅助文字、编辑片段边界与完成状态，episode 仅包含 `revision`、`segments`、`reviewed`。
- `meta/sharingai/export.json`：标注格式、导出时间和数量统计。

LeRobot 不依赖这些辅助文件。移除它们后仍能读取逐帧子任务，重新打开时相邻同名片段会合并，中文与完成状态不再恢复。辅助标注仅在与标准逐帧标签一致时恢复，避免过时辅助文件覆盖真实标签。

当前版本只接受标准 LeRobot v3 逐帧子任务结构，以及上述 version 3 辅助标注文件。未标注的标准 v3 数据集可从空白开始标注。带有旧双层 episode 标注列、旧应用标注目录或旧阶段占比文件的数据集会直接拒绝；不提供格式转换或草稿迁移。

草稿使用独立的 `.local/workspace.sqlite3`，仅访问 `annotations` 表中的当前 `segments` 结构。浏览器存储统一使用 `sharingai.subtasks.*`。旧项目数据库、旧浏览器存储和旧版本辅助标注不参与当前工作区。

导出保留标准 episode metadata 和用户文件，使用请求时的独立草稿快照；先写临时目录，全部成功后再移至目标路径，失败时清理临时副本。

在支持上述子任务接口的 LeRobot 版本中，可直接使用：

```python
from lerobot.datasets import LeRobotDataset

dataset = LeRobotDataset("local/annotated", root="/path/to/exported-dataset")
sample = dataset[0]
print(sample["subtask_index"])
print(sample["subtask"])
```

本项目不执行模型训练。不支持 LeRobot v2、独立图片帧数据集、云端协作或自动 VLM 标注。

## 本地数据与配置

| 路径 | 用途 |
| --- | --- |
| `.local/workspace.sqlite3` | 按数据集绝对路径及 episode 保存草稿、最近目录和翻译缓存 |
| `.local/models/` | Argos 中文 → 英文离线模型 |
| `.local/server.log` | 后端日志 |
| `.local/server.json` | 后台服务进程记录 |
| 浏览器 localStorage 的 `sharingai.subtasks.*` | 最近数据集、标签历史、颜色分配 |

环境变量统一使用 `SHARINGAI_*`；更新后请重启服务并刷新网页。

建议停止服务后备份 `.local/workspace.sqlite3`。移动数据集后路径 ID 会变化；可打开导出副本恢复已写入的标注。避免用无关数据替换同一路径下的数据集并继续复用草稿。

| 环境变量 | 默认值 / 用途 |
| --- | --- |
| `SHARINGAI_PORT` | `8765`，后端端口 |
| `SHARINGAI_HOME` | 项目内 `.local`，运行数据目录 |
| `SHARINGAI_MODELS` | 运行数据目录内 `models`，模型位置 |
| `SHARINGAI_DATASET` | 空，可选的首次打开建议目录 |
| `SHARINGAI_PYTHON` | 首次创建 `.venv` 使用的解释器，默认 `python3`；已有 `.venv` 时继续使用它 |

示例：`SHARINGAI_PORT=8766 ./start.sh --no-browser`。使用自定义 `SHARINGAI_HOME` 时，停止服务也应传入同一个变量。

翻译通过 CTranslate2 和 SentencePiece 在 CPU 本地运行，不需要付费 API。首次在界面下载模型需要联网。`backend/translation_glossary.json` 可配置常用句和术语；命中常用句时界面明确显示“本地常用句库”。模型翻译可能不准确，请核对后采用。模型许可和归属信息见下载模型附带的 README。

## 开发与检查

仓库结构：

```text
SharingAI/
├── backend/             # FastAPI 后端与标注、导出逻辑
├── frontend/
│   ├── src/             # React / TypeScript 界面
│   ├── public/          # 前端静态资源
│   └── tests/           # 前端逻辑测试
├── native/              # macOS 目录选择器源码与应用元数据
├── tests/               # 后端与启动器测试
├── docs/
│   ├── architecture.md  # 模块职责与数据契约
│   └── images/          # 文档截图
├── launch.py            # 启停管理
├── start.sh / stop.sh   # 命令行入口
└── 启动.command         # macOS Finder 入口
```

`.local/` 保存草稿数据库、备份、离线模型和运行记录，不纳入版本控制。`.venv/`、`frontend/node_modules/`、`frontend/dist/` 和原生可执行文件均在本地生成。依赖清单及 `frontend/package-lock.json` 随源码提交。

```bash
# 安装开发依赖（先运行一次 start.sh 创建虚拟环境）
.venv/bin/python -m pip install -r requirements-dev.txt

# 后端测试与静态检查
.venv/bin/python -m pytest
.venv/bin/ruff check backend tests launch.py
.venv/bin/ruff format --check backend tests launch.py

# 前端测试、类型检查、格式检查及构建
cd frontend
npm ci
npm test
npm run typecheck
npm run format:check
npm run build
```

前端开发：先启动后端，再运行 `cd frontend && npm run dev`，打开 Vite 输出的地址。代理默认连接 8765；自定义后端端口时使用 `SHARINGAI_PORT=8766 npm run dev`。

后端热更新：停止后台实例后运行 `.venv/bin/python -m uvicorn backend.app:app --host 127.0.0.1 --port 8765 --reload`。常规启动下，修改后端需重启服务；修改前端需重新构建后刷新浏览器。

目录职责和维护记录见 [代码结构](docs/architecture.md)。当前自动化测试覆盖标准子任务词表、逐帧标签跨分片读写、当前工作区隔离与旧格式拒绝、负索引与空白处理、标注冲突、导出回读和源文件不变，以及视频偏移、Range 请求、异常数据校验、数据库连接释放及启动器进程识别；前端测试覆盖时间轴边界、吸附、相机识别和视频拖动队列。测试通过不代表已经执行真实数据集上的全部浏览器交互或模型下载验证。

## 参考项目

- [LeRobot 通用子任务接口](https://huggingface.co/docs/lerobot/main/dataset_subtask)
- [LeRobot 子任务读取实现（v0.5.1）](https://github.com/huggingface/lerobot/blob/v0.5.1/src/lerobot/datasets/dataset_reader.py)
- [LeRobot Annotate](https://github.com/huggingface/lerobot-annotate)
- [Argos Translate](https://github.com/argosopentech/argos-translate)
- [UI 风格参考 Dream Labs](https://dreamlabs.ai/)
