# StayOn

自动常亮工具，适用于支持原生 Wake Lock、PiP（PRO）和脚本最小化的 Scripting。

## 使用
打开即开启常亮。最小化后可以运行其他脚本。离开 Scripting 时请求开启原生 PiP，返回时请求关闭。停止常亮会关闭页面并恢复启动前的 Wake Lock 状态。手动关闭系统浮窗会结束本次跨 App 常亮；下次离开 Scripting 时再次尝试启动。请勿通过强制结束脚本或 App 来代替正常停止。

## 远程资源
https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting

## 实现与验收边界
0.1.1 使用自定义原生 PiP，不播放音视频、不改变音频会话、不联网、不修改系统自动锁屏设置。修正当前 SDK 拒绝的 PiP 内容视图专用属性以及 secondary 颜色值；改用 AppEvents.scenePhase 驱动 pip.isPresented，inactive 不触发切换。日志记录的是请求而非实际 PiP 启动成功。该方式仍须验证最小化后观察器、PiP 源视图与后台事件是否有效。正常退出还原原先的锁状态；其他脚本同时修改全局 Wake Lock 时无法保证独立所有权。

尚未在 iPhone 验收：最小化后原生 PiP 源视图是否仍然有效，自定义 PiP 是否阻止系统自动锁屏、边缘隐藏后是否有效、返回前台是否关闭浮窗、退出是否恢复锁屏。不能仅凭 PiP 显示判定跨 App 常亮有效。若自定义 PiP 无效，需要实测后改用视频 PiP，而非宣称已经实现全局常亮。

建议先将系统自动锁屏设为 30 秒，分别在 Scripting、其他脚本、Safari/微信和浮窗边缘隐藏状态下静置至少 60 秒，再检查恢复与停止行为。
