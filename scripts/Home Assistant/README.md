# Home Assistant

iPhone Scripting 原生 Home Assistant 客户端，使用现有 HA REST API 和 WebSocket，不需要重新配置 HA。

## 安装与更新

[Home Assistant.scripting](https://github.com/riccilnl/my-scripting-widgets/raw/main/Home%20Assistant.scripting)

脚本分发身份不变，连接地址和令牌保存在钥匙串。本机收藏、显示偏好、布局按服务器隔离；更新不主动修改这些数据。

## 功能

- 家庭、房间、收藏、实体、管理五个入口；按 HA 区域组织设备。
- 普通设备双列，热水器及滚筒洗衣机通栏。根据同一设备注册表及区域归属聚合温湿度计电量、功率、照度等，保留低电量和安全告警。
- 设备控制与参数调节按实际支持的服务展示；写前核实实体、注册表及能力，写后回读；未确认操作保留安全记录，禁止盲目重试。
- 实时状态共享连接、断线轮询和重连；稳定卡片键及局部订阅。
- 历史记录、设备与实体管理、自动化、集成、本机仪表盘布局、故障诊断及配置备份。
- HA 复杂集成配置、OAuth、自定义 Lovelace 卡片及复杂选择器仍需原生 HA 界面。

## 开发

生产入口为 `index.tsx`。测试和历史审计模式保留在 `tests/`，历史版本说明见 `docs/RELEASE_HISTORY.md`，两者不进入正式安装包。应用内故障诊断和配置备份不是开发测试，保留在正式版本。

在仓库根目录准备 Node.js 22 和 TypeScript 5.9.3（可在独立工具目录安装，不将 node_modules 提交或打包）：

```sh
NODE_PATH=/path/to/tooling/node_modules node "scripts/Home Assistant/tests/run.cjs"
node scripts/update_links.js --project "Home Assistant"
python3 scripts/catalog.py
python3 scripts/catalog.py --check
```

离线回归使用隔离的 Keychain 内存模拟，禁止真实网络请求；不代表 Scripting 原生 SDK 类型检查、UI 交互或 HA 真实写入验收。原生诊断入口位于 `tests/index.test.tsx`，仅用于开发测试副本。

## 1.7.0

- 家庭页按房间展示，可切换全屋、已开启和不可用。数字统计主控制项与组合家电，已开启沿用原有开关、运行模式和家电电源状态判断。告警、告警状态未知和低电量始终独立显示。
- 点设备名称或状态看详情，右侧圆形按钮执行可用的快捷操作。组合家电点标题进入详情，点电源读数打开电源控制。房间内部分独立读数可展开查看。
- 首页放大镜进入全部实体，支持用空格组合房间、名称和 ID，例如“客厅 灯”。实体页可展开筛选选择类型和房间。设备详情中可收藏、控制和查看历史。
- 更新保留连接、收藏、显示偏好和远程更新地址。

## 1.6.13

将 34 个测试/基准函数与 20 个开发诊断入口移出生产包，保留全部 252 项回归；移除未引用的旧函数和导入，规范 TS/TSX 排版。保留原有操作保护、布局、存储身份和远程更新地址。不改变 HA 服务端。
