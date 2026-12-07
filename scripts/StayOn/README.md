# StayOn

自动常亮实验版本 0.2.0。Scripting 内 Wake Lock，离开 App 时使用系统视频 PiP，返回前台明确调用原生 stop。无需联网。

## 远程资源
https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting

## 故障依据与修改
0.1.3 实机日志确认 scene.background 到达且自定义 PiP observable 已变 true，仍没有 didStart。保持脚本页面可见也失败，手动自定义 PiP 则曾启动。不能据此断言宿主内部拒绝原因。

改为 TF 3.2.2+ 官方 VideoPictureInPictureController + AVPlayerView layer 模式。该模式没有系统自动启动开关，因此在 active→inactive 尝试启动，background 再根据 isPossible/isActive/pending 判断是否需要请求；返回 active 调用 stop，迟到 didStart 同样关闭。记录 isPossible、isActive、isSuspended、lastError、实际回调及播放状态。inactive 也可能由控制中心等短暂中断触发，返回 active 会请求关闭。

本地 160×90、2fps、4秒 H.264 无音轨视频无限循环。原生 PiP 需要提前播放，故应用内也会准备低帧率视频但不显示浮窗。layer 模式不管理 Now Playing；共享音频会话使用 playback + mixWithOthers，退出时尽力还原原配置，不主动停用 App 共用会话。不能保证其他脚本音频完全不受影响。

尚未进行宿主类型检查及真机验收。若最小化后 isPossible=false，需要宿主提供持久化 PiP 源或真正支持的系统自动 PiP 入口；不以反复试错掩盖。更新前正常停止旧版。测试从 StayOn 页面直接切出、返回、最小化后再切出、返回，并验证是否持续常亮。