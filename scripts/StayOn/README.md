# StayOn

自动常亮工具。适用于支持 Wake Lock、原生自定义 PiP（PRO）及脚本最小化的 Scripting。

## 使用
打开即开启 Wake Lock；最小化后目标是继续使用其他脚本。离开 Scripting 时由原生 PiP 自动启动，返回时自动关闭。正常停止恢复原有 Wake Lock。自动切换及跨 App 常亮仍待实机验收。

## 远程资源
https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting

## 0.1.2 故障修正与取证
0.1.1 的已确认设计缺陷：删除原生自动 PiP 属性，改为在页面 useEffect 内收到 background 之后请求启动。最小化后是否仍有可用的 PiP 源、事件是否到达、系统是否接受请求均未取证。

恢复官方 PiP 文档定义的内容视图专用属性 pipShowOnBackground、pipHideOnForeground、onPipStart、onPipStop。当前宿主 VStackProps 缺少这些文档属性，故通过独立属性对象展开传递，不使用 any 或类型断言；是否被当前宿主桥接仍需验证。移除与原生机制竞争的 JS 启停逻辑。脚本层 AppEvents、onMinimize、onResume 独立于页面监听，前台恢复 Wake Lock。

本地 stayon-diagnostics.log 每次运行覆盖，最多保留 100 条事件：start、wake.enabled、page.mount/unmount、minimize.request/result、script.minimized/resumed、scene、pip.didStart/didStop、wake.restored。异步写入在系统挂起时可能延迟；返回前台产生的新事件会保存已有内存日志。无网络上传。手动画中画按钮仅用于区分原生 PiP 能否启动与自动触发失败，不作为正常工作模式。请在正常停止后再更新脚本。

## 验收
在系统自动锁屏为 30 秒时测试：
1. StayOn 前台直接离开 App，观察 PiP；返回是否关闭。
2. 最小化后留在 Scripting 使用其他脚本，不应有 PiP。
3. 最小化后切换 Safari，观察 PiP 并静置至少 60 秒；返回 Scripting 后确认浮窗关闭。
4. 正常停止后确认自动锁屏恢复。
5. 如未显示 PiP，使用诊断按钮一次，收集日志。

PiP 回调未出现不代表事件必然没有发生；需要结合页面状态及真实 UI 判断。若原生自定义 PiP 在最小化后不可用或不能防熄屏，则需评估视频 PiP 及宿主支持，不能将本版当作已验收的全局常亮。
