# 睦子米 手机端（MyGo 原生 App）

Go + MyGo 原生 UI（不是 WebView 网页壳），Android APK。

- `main.go`：原生界面（状态 / QQ 登录 / 设置 三个页签）、HTTP 客户端、2 秒轮询、二维码位图更新
- `modules/qqopen`：Kotlin 原生模块，把 QQ 登录链接交给手机 QQ 打开（没装 QQ 退回浏览器）
- `mygo.json`：应用配置（包名 com.mutsumi.pocket，Gradle 用腾讯镜像）

构建（Android SDK/NDK + JDK17 + Go1.27 已在本机配好）：

    go tool mygo build -platform android      # build/android/mutsumi-<ver>.apk + .aab
    go test .                                 # 无窗口跑界面测试
    go tool mygo vet .

联调（模拟器）：adb reverse tcp:6702 tcp:6702，App 里填 127.0.0.1:6702 + 控制台口令。
真机：控制台设置打开「允许局域网访问」，App 里填电脑 IP:6702。
