# My Scripting Widgets

Scripting App 小组件集合

## 包含的小组件

### 1. 财联社电报 📰
实时显示财联社电报新闻，支持小号/中号/大号三种尺寸。
- 自动缓存，离线可查看
- HTML实体解码
- 智能过滤电报前缀

### 2. IP检测 🌐
智能IP检测与代理识别小组件。
- 多源IP对比检测分流代理
- VPN状态识别
- 风险评分系统
- 国旗显示

### 3. 新浪美股 📈
实时美股行情小组件。
- 支持多股显示
- 价格区间可视化
- 红涨绿跌渐变背景
- 自动刷新缓存

### 4. 金投行情 🪙
金投行情报价小组件，支持自选品种与组件配置。
- 小号/中号组件可选品种并带预览
- 支持品种分类筛选
- 自动刷新间隔设置
- 实时行情与涨跌显示

## Rime 输入法：戴尔 → GitHub → iPhone

- 唯一开发目录：戴尔 ~/Work/scripting/scripts/rime输入法；Git 根目录：~/Work/scripting。
- 在戴尔完成测试后，仅暂存 Rime 项目范围的文件并提交 main。
- GitHub Actions Build Scripting Rime 在 Rime 源码及打包工具变化后测试、生成根目录 rime输入法.scripting 并提交安装包。
- 手机使用下方快速安装中的 rime输入法.scripting 链接在 Scripting 中更新，不依赖戴尔到手机的文件同步。
- 正式 Rime 0.3.52 配置 remoteResource 自动更新订阅：https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/rime%E8%BE%93%E5%85%A5%E6%B3%95.scripting（每 3600 秒请求检查一次，实际由 Scripting 调度）。旧安装若无订阅元数据，需使用固定链接重新安装一次并在 iPhone 验证。
- 安装包排除 tests/、docs/、.cora/ 等开发目录。
- 注意：源码提交不等于安装包发布，必须等 Actions 的发布提交成功后再在手机安装。

单独打包：node scripts/update_links.js --project rime输入法

本地验收：
    node --test scripts/update_links.test.js
    node --test scripts/rime输入法/tests/runtime.test.cjs

## 云邮管家：GitHub → iPhone

- 源码目录：`scripts/云邮管家/`；固定更新包：`云邮管家.scripting`。
- 保持脚本名称不变；每次发布提升 `script.json` 的版本号，将源码与经过逐文件校验、中文路径使用 UTF-8 的安装包一并提交，不能只更新源码。
- 远程更新订阅使用固定的 raw.githubusercontent.com 地址（见安装包 `script.json` 的 `remoteResource`）；不上传私有部署配置、凭据、测试数据或备份。

## 发布脚本说明

项目根目录提供了自动打包脚本 `scripts/update_links.js`。

- 自动扫描 `scripts/<项目名>/` 下包含 `script.json` 的源码项目。
- 校验 `script.json` 中的 `entry` 入口文件。
- 在根目录生成对应的 `<项目名>.scripting` 文件。
- 保留没有对应源码目录的手动 `.scripting` 文件。
- 根据根目录全部 `.scripting` 文件更新快速安装区。

使用方式：

```bash
node scripts/update_links.js
```

<!-- INSTALL_LINKS_START -->

## 快速安装

点击下方链接直接下载安装：

- [12306余票](https://github.com/riccilnl/my-scripting-widgets/raw/main/12306%E4%BD%99%E7%A5%A8.scripting)
- [Arcane](https://github.com/riccilnl/my-scripting-widgets/raw/main/Arcane.scripting)
- [CASIO WATCHES](https://github.com/riccilnl/my-scripting-widgets/raw/main/CASIO%20WATCHES.scripting)
- [Home Assistant](https://github.com/riccilnl/my-scripting-widgets/raw/main/Home%20Assistant.scripting)
- [IP检测](https://github.com/riccilnl/my-scripting-widgets/raw/main/IP%E6%A3%80%E6%B5%8B.scripting)
- [Navidrome播放器](https://github.com/riccilnl/my-scripting-widgets/raw/main/Navidrome%E6%92%AD%E6%94%BE%E5%99%A8.scripting)
- [ScriptingPlus](https://github.com/riccilnl/my-scripting-widgets/raw/main/ScriptingPlus.scripting)
- [Send to BOOX](https://github.com/riccilnl/my-scripting-widgets/raw/main/Send%20to%20BOOX.scripting)
- [Terminal](https://github.com/riccilnl/my-scripting-widgets/raw/main/Terminal.scripting)
- [Z-Library](https://github.com/riccilnl/my-scripting-widgets/raw/main/Z-Library.scripting)
- [rime输入法](https://github.com/riccilnl/my-scripting-widgets/raw/main/rime%E8%BE%93%E5%85%A5%E6%B3%95.scripting)
- [云邮管家](https://github.com/riccilnl/my-scripting-widgets/raw/main/%E4%BA%91%E9%82%AE%E7%AE%A1%E5%AE%B6.scripting)
- [快乐谱](https://github.com/riccilnl/my-scripting-widgets/raw/main/%E5%BF%AB%E4%B9%90%E8%B0%B1.scripting)
- [新浪美股](https://github.com/riccilnl/my-scripting-widgets/raw/main/%E6%96%B0%E6%B5%AA%E7%BE%8E%E8%82%A1.scripting)
- [财联社](https://github.com/riccilnl/my-scripting-widgets/raw/main/%E8%B4%A2%E8%81%94%E7%A4%BE.scripting)
- [金投行情](https://github.com/riccilnl/my-scripting-widgets/raw/main/%E9%87%91%E6%8A%95%E8%A1%8C%E6%83%85.scripting)

**安装步骤：**
1. 点击上方链接
2. 在 Safari 中打开链接
3. 点击 "在 Scripting 中打开"
4. 自动导入完成

或者复制链接地址，在 Scripting App 中点击 "+" → "从 GitHub 安装"，粘贴链接即可。

<!-- INSTALL_LINKS_END -->

## 更新日志

### v1.0.1
- 新增金投行情小组件
### v1.0.0
- 新增财联社、IP检测、新浪美股

## License

MIT
