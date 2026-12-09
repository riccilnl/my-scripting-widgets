# 爱快 0.3.3

适用于 iPhone Scripting 的局域网管理客户端。首次运行请配置自己的 HTTPS 管理地址、账号及密码。凭据仅保存于本机钥匙串；安装包不含用户配置。概览及终端页面支持前台自动刷新。

功能：概览、WAN/LAN、IPv4/IPv6 在线与离线终端、DHCP 地址池与租约、静态绑定、终端名称、DNS 规则与全局配置、IPv6 内外网、VLAN、DDNS、端口映射、NAT、DMZ、UPnP、IP/MAC 限速、ACL、MAC 访问控制。

端口映射、DNS 规则与 DHCP 静态绑定支持启停、删除，需确认，操作前核对规则，操作后回读，不自动重试写入。真实配置写入尚未验收；其他管理页面为只读。

本地诊断：verify=1（读取接口）、metrics=1（概览）、polltest=1（连续采样）。诊断不执行生产配置写入。请勿将诊断输出公开发布。

开发测试：`node --test scripts/iKuai/tests/runtime.test.ts`（Node.js 26），不进入安装包。

尚待验证：空列表接口的非空记录展示、完整 TypeScript 检查、界面交互与真实写入。
