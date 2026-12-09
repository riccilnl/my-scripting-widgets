# StayOn

iPhone Scripting 常亮工具。应用内常亮默认开启，使用 Device Wake Lock；跨 App 常亮默认关闭，通过用户操作启动自定义 PiP。关闭浮窗会同步复位跨 App 开关。正常退出恢复启动前的 Wake Lock 设置。

- 需要跨 App 常亮时，打开开关并确认浮窗出现，然后切换到其他 App。浮窗可在 Scripting 内保留，直至用户关闭。
- 支持最小化；不使用视频、共享音频会话或网络服务。
- PiP 启动必须保持直接用户操作链路：此前后台或 inactive 事件驱动的启动尝试均未成功，不应无新证据恢复这些方案。
- 诊断事件输出到 Scripting 控制台，不再创建或反复写入诊断文件。旧版本生成的本地日志不自动删除。
- 系统异常终止、其他脚本同时修改共享 Wake Lock 等情况不保证原值恢复；跨 App 防熄屏及当前版本视觉表现以实机为准。

## 远程更新

https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting
