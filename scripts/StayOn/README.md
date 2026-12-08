# StayOn 0.2.1 — 自定义 PiP 启动时机验证版

应用内 Wake Lock；离开 Scripting 自动请求自定义原生 PiP，返回时关闭。无视频、无音频会话修改、无网络依赖。

## 已确认的实机基线
- 0.1.2 手动请求后收到 pip.didStart，证明自定义 PiP 可以启动。
- 0.1.3 在最小化和不最小化情况下，scene.background 事件及 observable=true 均正常，但没有 didStart。
- 原生自动属性也未独立验收通过。不能把这些结果归因于最小化、权限或宿主缺陷。
- ScriptFlix 使用不同接口，其 possible=false 不作为本脚本故障根因。

## 本次变更
以已安装过的 0.1.3 自定义 PiP 源码为基线，保留原生 pipShowOnBackground / pipHideOnForeground 及回调、原有 Wake Lock 和界面。唯一启动链路实验：在 active→inactive 首次请求 true，background 不重复发送同一请求，active 明确请求 false；迟到的 didStart 在 active 时请求关闭。日志区分请求与实际回调。inactive 并不必然意味着切出 App，控制中心或弹窗也可能触发短暂浮窗；这是该实验的已知限制，而非最终方案。暂不认定启动时机就是根因。

官方文档：
https://scriptingapp.github.io/zh/guide/View%20Modifiers/Picture%20in%20Pictuer%20View%20Modifiers
https://scriptingapp.github.io/zh/guide/Utilities/App%20Events

## 验收
正常停止旧脚本后更新。打开并直接切出 Safari，观察是否出现浮窗；返回时观察是否关闭。检查 stayon-diagnostics.log 中 scene.inactive、pip.request=true、pip.didStart 的顺序。若成功，再最小化后重复；验证实际防熄屏与正常停止恢复。无需再做已经通过的手动 PiP 测试。若仍未启动，保留日志，不再无证据修改触发时机。

尚无宿主类型检查或实机验收结论。0.2.0 视频 Layer 方案留存在 Git 历史中，不进入本安装包。

## 远程更新
https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/StayOn.scripting
