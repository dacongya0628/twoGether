# TwoGether 文档中心

从 **2026-11-15** 开始，项目说明、部署入口、当前交接状态和每日变更统一从这里查阅。本文档随源码提交到 Git，供更换电脑、开发人员或 AI 时接手使用。2026-12-07桌面源码版本为**1.0.6**，根项目 / server / say / shared仍为1.0.0；本次包含留言回执与图片留言，需要先更新服务器，再发布桌面安装包，步骤见 [当前版本发布](../deploy/DESKTOP_RELEASE.md#当前版本发布)。主 / 次 / 补丁版本打包入口见 [桌面发布](../deploy/DESKTOP_RELEASE.md#本机打包)，实际验证 / 提交状态见 [最新交接](HANDOFF.md)，下一步见 [版本计划](PRODUCT_EVOLUTION.md#下一步优先级)。

## 接手顺序

1.0.6接入留言已读回执，以及图片选择 / 粘贴发送、桌面自动悬浮和独立点赞回执；留言详情已统一粉色样式，自动悬浮遵守勿扰且不触发已读。图片详情和悬浮窗口均支持保存图片、主动设为桌面壁纸。涉及两份服务端迁移、留言网页和桌面；旧1.0.5产物不含这些功能。当前验证与产物状态见[交接记录](HANDOFF.md)，线上部署由维护者执行。

1. 阅读根目录 [AGENTS.md](../AGENTS.md)，遵守项目修改规则。
2. 阅读 [当前交接状态](HANDOFF.md)，确认版本、已完成事项和待验证事项。
3. 阅读 [每日变更目录](changelog/)，按文件名日期倒序先读最近一天，再按任务需要查看历史记录。
4. 按任务查阅 [项目说明](PROJECT.md)、[部署导航](DEPLOYMENT.md) 和对应源码。
5. 先执行 `git status --short`、`git log -5 --oneline` 核对实际工作区，再继续修改；聊天记录不作为唯一依据。

## 文档目录

| 文档 | 用途 |
| --- | --- |
| [PROJECT.md](PROJECT.md) | 当前项目结构、数据边界、本地启动和验证命令 |
| [DEPLOYMENT.md](DEPLOYMENT.md) | 服务器更新、桌面打包、数据库管理等操作入口 |
| [HANDOFF.md](HANDOFF.md) | 最新工作状态、待验收事项、换电脑迁移清单 |
| [changelog/](changelog/) | 每日记录；按日期倒序阅读，`2026-11-15.md` 为起始记录 |
| [changelog/TEMPLATE.md](changelog/TEMPLATE.md) | 每日记录模板 |
| [产品规划](PRODUCT_EVOLUTION.md) | 当前下一步优先级、候选功能、素材规格与性能验收建议 |
| [本地角色导入教程](LOCAL_CHARACTERS.md) | 图片与ZIP准备、导入 / 预览、编辑删除、离线保存和常见问题；桌面内也有离线教程 |

## 专项与历史资料

- [可选Apple正式签名教程](../deploy/MACOS_SIGNING.md)：当前未启用，不属于日常发布步骤。
- [0.0.4历史验收](ACCEPTANCE_0.0.4.md)：仅覆盖2026-11-17记录基线。
- [历史交接快照](archive/HANDOFF_2026-11-19.md)、[早期产品评估](archive/PRODUCT_EVALUATION_2026-11-15.md)：归档资料，旧版本与待办不代表当前状态。

## 维护约定

按 [AGENTS.md 第 7 节](../AGENTS.md) 维护每日记录与交接状态；格式使用 [每日模板](changelog/TEMPLATE.md)。项目事实在 PROJECT.md、产品建议在 PRODUCT_EVOLUTION.md、部署操作在 `deploy/`，索引只链接正文，不重复维护操作步骤。当天记录追加任务，不覆盖既有历史。
