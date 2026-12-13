# 云邮管家

Scripting 原生 iOS 邮件客户端，基于 Cloud Mail Manager 修改。原项目许可证见 LICENSE。

## 使用

在「邮箱 → 高级设置 → 私有邮件服务」填写自行控制的 HTTPS Worker 根地址及独立访问密钥（RELAY_CLIENT_SECRET）。保存后添加 Gmail，完成 Google 官方授权并授予邮件访问权限。

支持多账号收件箱、智能分类/时间排列切换、单邮箱/未读/星标筛选、已加载邮件搜索、列表验证码复制、正文查看、用户主动翻译、附件信息及邮件操作。Gmail 支持服务端全邮箱搜索（含归档邮件）、双向滑动标记已读/未读、星标/取消星标、归档和移入垃圾箱。其他邮箱服务及实际支持的操作取决于对应服务端配置。

- Gmail：使用 gmail.modify 授权，通过自有 Worker 交换及刷新 OAuth 令牌；正文通过 Google Gmail API 获取。
- Microsoft 365：需要独立配置 Entra OAuth 及 Worker 对应路由。
- QQ、网易 163/126、Yeah：使用自有 Worker 的受限 IMAP 接口及客户端授权码。
- Cloud Mail：支持连接管理及服务端邮箱地址管理。

服务地址或邮箱身份变更后，旧凭据不得直接发送到新连接。凭据保存在本机 Keychain；iCloud 仅备份账号配置。可选后台通知需要管理员密钥及通知订阅密钥，启用后自有 Worker 保存用于后台同步的 OAuth 刷新令牌。关闭通知或删除连接前须处理远端订阅。

## 模块职责

| 文件 | 职责 |
| --- | --- |
| index.tsx | 收件箱、筛选、分页、刷新及通知唤醒 |
| account-views.tsx | 账号设置、Cloud Mail 邮箱管理、通知、备份 |
| message-detail.tsx | 邮件详情、正文加载、翻译及操作 |
| mail-presentation.ts | 日期、排序及显示格式 |
| mail-inbox.ts / mail-row.tsx | 本地智能分类及复用邮件行 |
| mail-search.tsx | 独立的 Gmail 全邮箱搜索与分页 |
| mail-renderer.ts | HTML 正文渲染及内存文档缓存 |
| mail-translation.ts | 系统翻译及明确选择的 Google 翻译 |
| mail-ui-state.ts | 详情更新订阅、已读请求与快照防抖 |
| api.ts | 邮箱统一操作和单封邮件请求去重 |
| gmail.ts / microsoft.ts / imap.ts | 各服务协议实现 |
| store.ts | 账号、绑定凭据、分页及缓存 |
| gmail-config.ts / microsoft-config.ts / mail-gateway-config.ts | 私有服务配置 |
| background-push.ts | 后台通知配置及撤销 |
| models.ts / verification.ts / unsubscribe.ts | 类型、验证码及退订处理 |

## 数据边界

邮件身份使用账号 ID 与服务端邮件 ID；不根据主题和发件人猜测邮件。通知只触发同步，不直接注入正文、账号或验证码。增量续跑只请求尚未完成的账号；启动和前台恢复短时合并，手动刷新及通知仍可触发全账号同步。已取得的完整正文复用现有受限正文缓存。

Gmail 使用独立的 History API 游标，和邮件快照一起保存，兼容旧快照；游标失效或变更规模超过安全上限时重建最近 20–100 封邮件的收件箱基线，更早邮件通过分页加载。历史邮件分页游标仅在当前运行会话内有效，重启后从头跳过已加载 ID。全邮箱搜索结果不进入收件箱快照。智能分类优先采用 Gmail 官方标签及本地规则，不发送邮件给第三方分类服务。

本地邮件快照上限 240 条（所有账号合计），正文缓存上限 200 份、20 MiB，单项上限 2 MiB，缓存有效期 7 天。快照写入不会延长正文缓存有效期。正文使用限制外部资源的 WebView；外部链接由用户主动打开。选择 Google 翻译会将需要翻译的正文文本发送至外部翻译服务。

## 验收

源码结构检查和离线测试不能替代真实 iPhone 授权、同步、渲染及操作测试。Worker 独立维护，不包含在手机脚本目录内。
