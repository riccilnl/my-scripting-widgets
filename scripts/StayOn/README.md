# StayOn

自动常亮工具，适用于支持 Wake Lock、原生自定义 PiP（PRO）及脚本最小化的 Scripting。

打开即开启 Wake Lock，最小化后可继续使用其他脚本。离开 Scripting 时请求开启原生 PiP，返回时请求关闭。正常停止恢复原有 Wake Lock。跨 App 常亮实际效果尚待验收。

## 远程资源
https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting

## 0.1.3
实机 0.1.2 日志确认最小化成功，scene.background / scene.active 正常到达；唯一明确 didStart 紧随手动请求，后续多次返回未立即收到 didStop。故不能认定原生自动启动已经验收，也不能证明宿主内部停止失败的具体原因。

保留官方原生切换属性，脚本级事件同时驱动 pip.isPresented：background 请求 true，active 恢复 Wake Lock 后请求 false，恢复脚本界面时再次关闭；迟到的 didStart 在 active 状态请求关闭。inactive 不触发切换。手动测试按钮移除，避免手动启动污染自动切换证据。记录实际回调、请求前后 observable 值及原因。无网络、无音视频文件。

stayon-diagnostics.log 最多 100 条，异步落盘，系统挂起时可能延迟。请正常停止旧版本再更新。

验收：保持系统自动锁屏 30 秒，打开后最小化，留在 Scripting 不应出现 PiP；切 Safari 应自动出现，静置至少 60 秒不熄屏；返回 Scripting 不必恢复 StayOn 页面即可自动关闭浮窗。再次切出验证可重复，最后正常停止并验证锁屏恢复。若请求到达却仍无对应回调，需进一步核对原生桥接或评估视频 PiP。
