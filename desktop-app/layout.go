package main

import (
	"github.com/egoist/mygo/plugins/updater"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 导航与原网页控制台一致：顶部三个 + 会话 / 内容 / 系统 三组
type panelNavGroup struct {
	Label string
	Items []panelNavItem
}

type panelNavItem struct{ Key, Title string }

var panelNav = []panelNavGroup{
	{Label: "", Items: []panelNavItem{
		{"overview", "概览"}, {"qq", "QQ 连接"}, {"pet", "桌宠"},
	}},
	{Label: "会话", Items: []panelNavItem{
		{"console", "操作台"}, {"search", "搜索记录"}, {"chat", "对话存档"},
	}},
	{Label: "内容", Items: []panelNavItem{
		{"memory", "记忆库"}, {"know", "人格与知识"}, {"remind", "提醒"}, {"plugins", "插件"},
		{"media", "抓图 / 音乐"}, {"interact", "互动"},
	}},
	{Label: "系统", Items: []panelNavItem{
		{"api", "API 服务"}, {"settings", "运行参数"}, {"logs", "实时日志"}, {"collab", "协作"},
		{"weather", "天气"}, {"stats", "统计 / 用量"}, {"diag", "诊断"},
	}},
}

var panelPageTitles = map[string]string{
	"overview": "概览", "qq": "QQ 连接", "pet": "桌宠",
	"console": "操作台", "search": "搜索记录", "chat": "对话存档",
	"memory": "记忆库", "know": "人格与知识", "remind": "提醒", "plugins": "插件",
	"media": "抓图 / 音乐", "interact": "互动",
	"api": "API 服务", "settings": "运行参数", "logs": "实时日志", "collab": "协作",
	"weather": "天气", "stats": "统计 / 用量", "diag": "诊断",
}

func (a *app) goPage(key string) {
	a.page.Set(key)
	a.enterPage(key)
}

// enterPage 进入页面时加载数据
func (a *app) enterPage(key string) {
	switch key {
	case "qq":
		a.loadQQLog()
	case "pet":
		a.loadPet()
	case "search":
		a.loadSearchlog()
		a.loadSearchProviders()
	case "chat":
		a.loadChatlog()
	case "memory":
		a.d.memSel.Set("")
		a.d.memNotes.Set(nil)
		a.d.memHits.Set(nil)
		a.loadMemUsers()
	case "know":
		a.d.knowSel.Set("")
		a.loadKnow()
	case "remind":
		a.loadReminds()
	case "plugins":
		a.loadPlugins()
	case "media":
		a.loadGalleryLog()
	case "interact":
		a.loadInteract()
	case "api":
		a.loadProviders()
		a.loadRelays()
	case "settings":
		a.loadParams()
		a.loadGroupActive(false)
		a.loadAutoStart()
	case "logs":
		a.loadLogs()
	case "collab":
		a.loadCollab()
	case "weather":
		a.loadWeather()
	case "stats":
		a.loadUsage()
		a.loadAudit()
	case "diag":
		a.loadDiag()
		a.loadTTSModel()
	}
}

// h2 面板标题 + 灰色说明（与原网页面板 h2 > span.muted 一致）
func h2(title, desc string) {
	ui.Row().Style(s.Gap(8), s.Wrap(true), s.Align(s.Center)).Children(func() {
		ui.Text(title).Style(h2Style)
		if desc != "" {
			ui.Text(desc).Style(muted)
		}
	})
}

// pageCard 用一个原控制台风格的玻璃面板包住页面内容
func pageCard(title, desc string, fn func()) {
	ui.Box().Style(cardStyle).Children(func() {
		h2(title, desc)
		fn()
	})
}

// scrollPage 给原本依赖外层滚动的页面统一套上滚动容器
func (a *app) scrollPage(fn func()) {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(fn)
	})
}

// renderPage 按原控制台的页面划分组合内容
func (a *app) renderPage(key string) {
	switch key {
	case "overview":
		a.statusPage()
	case "qq":
		a.qqPage()
	case "pet":
		a.scrollPage(func() { a.petPage() })
	case "console":
		a.scrollPage(func() { a.consolePage() })
	case "search":
		a.scrollPage(func() {
			pageCard("搜索记录", "", func() { a.searchlogPage() })
			a.searchSrcPage()
		})
	case "chat":
		a.scrollPage(func() { pageCard("对话存档", "", func() { a.chatlogPage() }) })
	case "memory":
		a.scrollPage(func() {
			pageCard("记忆库", "每人一份「小本子」，回复时会参考；改动立即生效", func() { a.memoryPage() })
		})
	case "know":
		a.scrollPage(func() {
			pageCard("人格与知识", "保存后下一条消息就生效，旧版本自动备份", func() { a.knowPage() })
		})
	case "remind":
		a.scrollPage(func() {
			pageCard("提醒", "到点由网关主动发消息（需机器人运行）", func() { a.remindPage() })
		})
	case "plugins":
		a.scrollPage(func() { pageCard("插件", "", func() { a.pluginsPage() }) })
	case "media":
		a.scrollPage(func() { a.galleryPage(); a.musicPage() })
	case "interact":
		a.scrollPage(func() { a.interactPage() })
	case "api":
		a.scrollPage(func() { a.modelsPage() })
	case "settings":
		a.scrollPage(func() { a.settingsPane() })
	case "logs":
		a.scrollPage(func() { pageCard("实时日志", "", func() { a.logsPage() }) })
	case "collab":
		a.scrollPage(func() { a.collabPage() })
	case "weather":
		a.scrollPage(func() { a.weatherPage() })
	case "stats":
		a.scrollPage(func() { a.statsPane() })
	case "diag":
		a.scrollPage(func() { a.diagPage(); a.ttsPage() })
	}
}

// statsPane 对应网页「统计 / 用量」：最近 7 天统计 → 审计 → 用量与花费
func (a *app) statsPane() {
	a.usagePage()
}

// maintToolsCard 操作台底部的维护按钮（对应网页操作台里的清缓存 / 重建索引）
func (a *app) maintToolsCard() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("维护").Style(h2Style)
		ui.Text("清理后需要时会自动重新生成；重建曲库索引会重新扫描音乐目录。").Style(muted)
		ui.Row().Style(s.Gap(8), s.Wrap(true)).Children(func() {
			ui.Button("清 TTS 缓存").OnClick(func() { a.maintAction("cache", "tts", "正在清理 TTS 缓存…") })
			ui.Button("清搜索图缓存").OnClick(func() { a.maintAction("cache", "search-img", "正在清理搜索图缓存…") })
			ui.Button("清歌曲 silk").OnClick(func() { a.maintAction("cache", "music-silk", "正在清理歌曲 silk 缓存…") })
			ui.Button("重建曲库索引").OnClick(func() { a.maintAction("index", "", "正在重建曲库索引…") })
			ui.Button("整理记忆").OnClick(func() { a.maintAction("ingest", "", "正在整理记忆…") })
		})
		ui.Text(func() string { return a.d.maintMsg.Get() }).Style(muted)
	})
}

// settingsPane 对应网页「运行参数」页：运行参数 + 群聊主动回复 + 启动方式 + 访问范围 + 登录口令
// 桌面端额外保留：客户端连接（主机地址 / 口令）、应用更新
func (a *app) settingsPane() {
	a.paramsPage()
	a.groupActivePage()

	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("启动方式").Style(h2Style)
		ui.Text("登录 Windows 后自动打开睦子米桌面端（写在本用户注册表 Run 项）").Style(muted)
		ui.Row().Style(s.Gap(10), s.Align(s.Center)).Children(func() {
			ui.Switch(a.d.autoStart, "开机自动启动睦子米")
			ui.Button("应用").OnClick(func() { a.applyAutoStart() })
			ui.Button("刷新").OnClick(func() { a.loadAutoStart() })
		})
		ui.Text(func() string { return a.d.autoStartInfo.Get() }).Style(muted)
	})

	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("访问范围").Style(h2Style)
		ui.Text("默认只绑 127.0.0.1；打开后手机连同一 WiFi 可直接打开控制台，请确保口令足够强。").Style(muted)
		ui.Row().Style(s.Gap(10), s.Align(s.Center)).Children(func() {
			ui.Switch(a.lanOn, "允许局域网访问")
			ui.Button("应用").OnClick(func() { a.applyLan() })
		})
	})

	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("登录口令").Style(h2Style)
		ui.Text("改完立即生效，旧口令作废；口令只存在本机 panel-data\\users.json（加盐哈希）").Style(muted)
		ui.TextInput(a.pwdOld).Password(true).Placeholder("原口令").Label("原口令")
		ui.TextInput(a.pwdNew).Password(true).Placeholder("新口令（至少 6 位）").Label("新口令")
		ui.Button("修改口令").OnClick(func() { a.changePassword() })
	})

	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("客户端连接（桌面端）").Style(h2Style)
		ui.Text("本机使用保持 127.0.0.1:6702 即可；桌面版会自动读取安装目录下的控制台口令。").Style(muted)
		ui.TextInput(a.host).Placeholder("127.0.0.1:6702").Label("主机地址")
		ui.TextInput(a.pass).Placeholder("见安装目录 panel-data\\panel-password.txt").Label("控制台口令")
		ui.PrimaryButton("保存并连接").OnClick(func() { a.saveAndConnect() })
		ui.Text(func() string { return a.connErr.Get() }).Style(s.Of(s.FontSize(13), s.TextColor(s.Palette.Danger)))
	})

	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("应用更新").Style(h2Style)
		ui.Text("当前版本 " + appVersion + "（桌面版，自动检查 GitHub 更新）").Style(muted)
		ui.Text(func() string {
			if v := updater.AvailableVersion(); v != "" {
				return "发现新版本 " + v + "，点击「检查更新」安装"
			}
			if t := updater.LastCheck(); !t.IsZero() {
				return "上次检查：" + t.Format("2006-01-02 15:04") + "，当前已是最新"
			}
			return "尚未检查更新"
		}).Style(muted)
		ui.PrimaryButton("检查更新").OnClick(func() { updater.CheckForUpdates() })
	})
}
