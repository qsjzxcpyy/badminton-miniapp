# 绿色赛程卡片拖动

本次只调整小程序「赛程 → 调整赛程」的显示和触摸交互；未修改云函数、自动排赛逻辑或真实比赛数据。

2026-11-19 已成功上传版本 `2026.11.19.2`，上传任务终态为 `success`（`execution_success`），代码包大小为 152700 字节。上传记录保存在 `.local/manual-schedule-20261119/frontend-upload-green-drag.json`。上传成功已确认；微信公众平台当前选用的体验版尚未确认，需在「版本管理」将该版本设为体验版。

每局仍占 74px，内部为绿色边框卡片。拖动时保留稳定的物理节点，选中卡片按手指位移移动；相邻未记分小局通过位移和轻微收缩让出位置。虚线槽显示目标位置，松手用 150ms 动画落位后保存一次。拖动卡片受可调整范围及可见区域约束，边缘自动滚动保留。

已记分小局保持原槽位。取消手势、关闭编辑器或收到新版本时恢复草稿并清理滚动与落位计时器；落位动画期间退出不会发送写入。平滑位移只在拖动模式启用，避免落位后 keyed 节点重排时重复播放位移动画。

验证命令：

```text
node --test tests/manual-schedule-ui.test.cjs tests/miniapp-page.test.cjs tests/miniapp-interactions.test.cjs tests/miniapp-view-model.test.cjs tests/miniapp-visual.test.cjs
111 passed; 0 failed

node --check miniprogram/pages/index/schedule-editor.js
node --check scripts/verify-wechat-manual.cjs
passed

node scripts/verify-wechat-manual.cjs
passed; anonymous simulator fixture; no real cloud writes; page and API restored
```

完整原生回归完成于 2026-11-19 16:35（Asia/Shanghai）：跟手、邻居让位、边缘真实滚动、取消还原、一次准确换序保存、换人保存及已记分比赛保护全部通过。

模拟器证据保存在被忽略的 `.local/manual-schedule-20261119/ui/`，仅使用匿名球友和临时接口响应。截图覆盖静止边框、18px 跟手和邻居让位；实际测量为选中卡片移动 18px、邻居移动 -74px。

自动化工具注意事项：本机工具使用 identifier=1 注入下移 82px 时会额外发出 scrollTop=235 的组件滚动事件。独立匿名对照将两个拖动处理器临时替换为空函数后仍可复现，说明额外滚动不依赖本次排序处理。相同流程改用 identifier=2 后没有额外滚动，顺序为预期的一格交换。因此验证脚本使用 identifier=2，保留实际滚动位置断言。此结论仅说明已复现的工具行为，不等同于覆盖所有真机手势环境。

验证脚本限制调用间隔为至少 1500ms，为开发者工具共享的 60 次/分钟限制预留空间。
