# 羽球开场

羽毛球双打比赛管理项目，包含两个运行形态：

- `frontend/`：Vue 3 + Vite 的移动端优先网页原型，适合本地演示和规则验证。
- `miniprogram/` + `cloudfunctions/`：原生微信小程序与云开发版本，比赛数据由云函数访问云数据库。
- `backend/`：排赛和数据模型的 Python 代码，供后续服务化接入使用。

## 本地网页原型

```powershell
cd frontend
npm install
npm run dev
```

浏览器打开终端显示的本地地址。生产构建：

```powershell
npm run build
```

## 微信小程序与云开发

使用微信开发者工具导入仓库根目录，先阅读 [微信云开发部署说明](README-wechat-cloud.md)，再按目标环境配置云数据库和部署 `cloudfunctions/match`。云环境、AppID、数据库权限和体验成员应在本地开发环境中配置，不要把凭证提交到仓库。

## 验证

常用本地回归命令：

```powershell
node --test tests/*.test.cjs cloudfunctions/match/tests/*.test.cjs frontend/tests/scheduler.test.mjs
```

页面验证和云函数部署验证脚本位于 `scripts/`，运行前请先确认微信开发者工具和目标环境配置正确。

## 数据边界

网页原型使用浏览器本地数据；小程序版本使用配置的云开发环境。请不要把真实比赛记录、用户信息、云端密钥或本机配置文件提交到公开仓库。

## 示例数据与本地配置

公开版本使用编号球友、匿名测试名单及示例比赛标识。真实参赛名单、比赛快照、数据库、截图、个人配置及运行结果不随仓库分发。示例值不能用于连接生产账号。

使用前请在自己的电脑配置小程序 AppID 和云开发环境 ID，并创建自己的参赛名单。凭据和授权缓存放在被忽略的本地目录；提交前请检查 `git diff --cached`，避免把真实姓名、邀请码或比赛记录写入源码、测试或说明文档。
