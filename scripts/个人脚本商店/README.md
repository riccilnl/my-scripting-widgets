# 个人脚本商店

只读取 riccilnl/my-scripting-widgets 的 main 分支根目录中已经发布的 .scripting 安装包。首次读取实际包内清单，按 Git blob SHA 缓存元数据。不会下载或执行源码目录里的未发布脚本。安装及更新走 Scripting 原生导入流程，保留系统确认；本地状态在重新打开或刷新时重新读取。
