# StayOn 0.2.4

0.2.4：依据 0.2.3 实机截图重新布局。presentation preferredColorScheme、独立安全区背景、隐藏空导航栏、等宽固定尺寸按钮、集中控制区域；保留原 PiP 挂载及全部业务回调。新界面待实机验收。

0.2.3：仅界面优化。沿用用户确认可用的 0.2.2 Wake Lock、手动 PiP、最小化及退出链路；深色页面、精简说明、底部双按钮。新界面尚待真机验证。

- 应用内常亮：默认开启，独立控制 Device Wake Lock，退出脚本恢复启动前设置。
- 跨 App 常亮：默认关闭。打开开关直接同步执行 v0.1.2 已实机成功的手动 PiP 请求；关闭时请求停止。用户在系统浮窗内关闭时，原生 onPipStop 同步复位开关。
- 不再使用 scenePhase 自动启动或关闭 PiP。原生前后台自动属性均关闭，浮窗在前台也可能显示；由用户决定启停。没有视频、共享音频或网络依赖。
- 跨 App 防熄屏仍需实机验证，不以请求成功代替原生 didStart 或防锁屏。

此前 0.1.2 手动请求成功；0.1.3 background 请求、0.2.1 inactive 请求均未启动。此次恢复直接用户操作，不再猜测启动时机。使用官方 Toggle value/onChanged 和自定义 PiP isPresented。
https://scriptingapp.github.io/zh/guide/Views/Controls/Toggle/
https://scriptingapp.github.io/zh/guide/View%20Modifiers/Picture%20in%20Pictuer%20View%20Modifiers

## 验收
停止旧版，安装后打开跨 App 开关，确认浮窗实际出现，切换到其他 App，确认超过系统自动锁屏时间仍常亮；返回后关闭开关，确认浮窗停止。独立检查应用内开关和最小化。日志 stayon-diagnostics.log。尚未进行本版真机验收或宿主类型检查。

## 远程更新
https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting
