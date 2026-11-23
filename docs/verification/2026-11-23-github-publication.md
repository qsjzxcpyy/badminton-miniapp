# 手动赛程与绿色拖动脱敏发布检查

检查日期：2026-11-23。基于远端 `e4d76ba` 整理本地已验证的手动赛程编辑、绿色卡片拖动及 H1 M3 L2 六人专项限制。

公开代码保留远端的 AppID、云开发环境 ID 占位值，网页演示名单统一使用编号球友，测试采用匿名身份与示例比赛。真实名单、邀请码、比赛快照、截图、本机私人配置和原始验证日志保留在本地。新增忽略规则覆盖原始验证目录及结果文件。

发布内容在独立工作目录中整理，原开发目录的运行配置与源文件保持原样。完整代码隐私扫描、共享排赛源码与云函数包一致性检查、原生产代码对照及独立隐私审查通过；网页演示仅替换姓名文字。

验证命令：

```text
node --test tests/*.test.cjs cloudfunctions/match/tests/*.test.cjs frontend/tests/scheduler.test.mjs
364 passed; 0 failed

npm ci --offline --ignore-scripts --no-audit --no-fund (frontend)
npm run build (frontend)
passed

git diff --check
passed
```

本轮验证不创建或修改云端比赛。绿色拖动的微信模拟器交互证据记录于 `2026-11-19-schedule-drag.md`，不将本次 GitHub 发布等同于重新部署或体验版切换。
