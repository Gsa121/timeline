# 小序 · macOS 原生桌宠

这是常驻桌面的角色，不是网页或浏览器通知替代品。使用 AppKit + SwiftUI：透明悬浮窗口、可拖动角色、到点气泡、可选系统通知和声音、完成 / 稍后 5 分钟、菜单栏入口、私有本地日程。macOS 13+，不需要 Node 或 Electron。

## 在 Mac 构建

需要 Xcode Command Line Tools。项目无第三方依赖。

```sh
cd desktop-pet-macos
bash build.sh
open build/$(uname -m)/CarlPet.app
```

分别构建 Apple Silicon 和 Intel（可在同一 Mac 交叉编译）：

```sh
ARCH=arm64 bash build.sh
ARCH=x86_64 bash build.sh
```

输出 `build/CarlPet-arm64.zip` 和 `build/CarlPet-x86_64.zip`。可选 `AGENDA_SEED_FILE=/private/path/agenda.json` 打包私有初始日程，`AGENDA_SYNC_URL=https://…` 预设受登录保护的云端日程页，`PET_ART_DIR=/private/path` 放入私有的桌宠形象图（摇头动画帧 cat-00.png、cat-01.png…；没有时用内置矢量小猫）。真实日程不提交到公开仓库，也不发布到公开 Release。

构建只有本地 ad-hoc 签名，没有 Apple Developer ID 公证。向用户分发前应优先完成 Developer ID 签名与公证；未经公证的下载可能被 Gatekeeper 拦截，必须诚实说明，不能声称双击必定可运行，也不要替用户关闭安全机制。

## 使用与更新

点角色打开气泡，拖动角色移位。菜单栏叶子图标可打开设置、测试提醒、退出。应用不占 Dock；关闭设置窗口不退出桌宠。

`~/Library/Application Support/CarlPet/agenda.json` 保存日程，偏好设置保存提醒开关、完成和已提醒记录。初次运行可读取打包的 `initial-agenda.json`；之后以本机保存的数据为准。支持与 `desktop-agenda` 相同的 `{revision, updatedAt, days:[{date, blocks:[{id,start,end,title,note,kind}]}]}` 格式。

1. 用户可从设置导入 Carl 发来的 JSON，按日期合并，保留其他日期。
2. 也可连接 `desktop-agenda` 的受保护 HTTPS 预览 / App，在内置日程窗口登录 Devin。共享 WebKit Cookie 后，每 30 秒从同源 `/api/agenda` 同步并私有缓存。Carl 只更新云端，无需每天重发应用。
3. 登录过期 / 离线时保留本机日程并明确显示同步失败，不承诺实时飞书连接。云端日程窗口关闭后同步 WebView 仍由进程保留。

所有日程按北京时间计算。休眠不能准时提醒；唤醒只补发开始不超过 10 分钟、仍在进行、未完成的任务。退出应用后不提醒。系统通知需要用户授权；不授权仍有角色气泡。应用不是大模型聊天工具，只回答日程相关的「接下来呢」。

## Mac 验证清单

- 构建两种架构；打开实际 `.app` 验证透明置顶、角色显示、拖动、菜单栏、关闭设置仍常驻。
- 导入临时测试日程，通过真实时间边界观察气泡；验证完成、稍后 5 分钟、暂停、重启去重和时区边界。
- 云端登录 / 同步可能依赖实际 Devin 登录，无法验证时注明；不要把本机气泡测试等同于系统通知送达。
- 不将真实日程或个人信息放进公开 PR 截图或 GitHub Release。
