# 睦子米 桌面端（MyGo 原生 App）

Go + MyGo 原生 UI（真正的桌面应用程序，不是 WebView / 浏览器网页壳）。

- 启动后连接本机控制台 `127.0.0.1:6702`，自动读取安装目录 `panel-data\panel-password.txt` 的口令
- 6702 没开时自动拉起安装目录的 `tools\panel-host.js`
- 功能：状态 / 启停机器人、QQ 登录二维码、记忆 / 知识 / 插件 / 模型 / 设置、TTS 试听与语音模型切换（睦 / 乐奈）
- 内置自动更新：启动时检查 GitHub Release `desktop-v*`，验签后自动更新
- 安装后的位置：`<安装目录>\desktop-app\睦子米.exe`（安装器的桌面快捷方式与开机自启指向它；没装原生端时退回 `app\睦子米.exe` 旧 WebView2 壳）

## 构建

```powershell
# 需要 go 1.27.5、mygo 工具；自动更新需要签名私钥（panel-data\mygo-update-keys\mygo-update.key）
$env:MYGO_UPDATER_PRIVATE_KEY = Get-Content M:\睦子米\panel-data\mygo-update-keys\mygo-update.key -Raw
cd M:\睦子米\desktop-app
go tool mygo build -platform windows/amd64   # -> build\windows-amd64\睦子米.exe 等
go test .
```

产物 `build\windows-amd64\睦子米.exe` 由 `tools\build-payload.ps1` 打进安装包 payload 的 `desktop-app/睦子米.exe`。
