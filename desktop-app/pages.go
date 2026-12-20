package main

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// ---------------- 数据类型 ----------------

type memUser struct {
	ID    string  `json:"id"`
	Count int     `json:"count"`
	Last  string  `json:"last"`
	Mtime float64 `json:"mtime"`
}

type memNote struct {
	Raw  string `json:"raw"`
	Text string `json:"text"`
	T    int64  `json:"t"`
}

type memHit struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	T    int64  `json:"t"`
	Raw  string `json:"raw"`
}

type knowFile struct {
	Name  string  `json:"name"`
	KB    float64 `json:"kb"`
	Mtime float64 `json:"mtime"`
}

type remindItem struct {
	ID      string `json:"id"`
	UserID  string `json:"userId"`
	GroupID string `json:"groupId"`
	At      int64  `json:"at"`
	Text    string `json:"text"`
}

type pluginItem struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Enabled bool   `json:"enabled"`
	Hits    int    `json:"hits"`
}

type providerItem struct {
	ID      string   `json:"id"`
	Label   string   `json:"label"`
	Note    string   `json:"note"`
	Base    string   `json:"base"`
	HasKey  bool     `json:"hasKey"`
	KeyTail string   `json:"keyTail"`
	Models  []string `json:"models"`
	Local   bool     `json:"local"`
}

type provData struct {
	Current     string         `json:"current"`
	CurrentName string         `json:"currentName"`
	GroupModel  string         `json:"groupModel"`
	Providers   []providerItem `json:"providers"`
}

type diagItem struct {
	Level  string `json:"level"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Action string `json:"action"`
}

type diagSnap struct {
	Ports     map[string]bool `json:"-"`
	PortNums  map[string]int  `json:"-"`
	DiskFree  float64
	DiskTotal float64
	Items     []diagItem
	Sum       map[string]int
	Gateway   string // 网关状态一句话
	Faults    []string
}

type usageRow struct {
	Name string
	N    int64
	In   int64
	Out  int64
}

type usageSnap struct {
	Rows       []usageRow
	N, In, Out int64
}

type chatItem struct {
	T    string `json:"t"`
	Role string `json:"role"`
	Text string `json:"text"`
}

type searchItem struct {
	Ts     int64  `json:"ts"`
	Kind   string `json:"kind"`
	Q      string `json:"q"`
	N      int    `json:"n"`
	Ms     int    `json:"ms"`
	Mode   string `json:"mode"`
	Target int64  `json:"target"`
}

type pokeCfg struct {
	Enable      bool `json:"enable"`
	PokeBack    bool `json:"pokeBack"`
	CooldownSec int  `json:"cooldownSec"`
	Lines       struct {
		Stranger []string `json:"stranger"`
		Friend   []string `json:"friend"`
		Master   []string `json:"master"`
	} `json:"lines"`
	Stats struct {
		Stranger int `json:"stranger"`
		Friend   int `json:"friend"`
		Master   int `json:"master"`
	} `json:"stats"`
}

type gaGroup struct {
	ID   string
	Name string
	On   bool
}

type gaGroupInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ttsModelItem struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Desc      string `json:"desc"`
	Available bool   `json:"available"`
}

type auditItem struct {
	T      string `json:"t"`
	Who    string `json:"who"`
	IP     string `json:"ip"`
	Action string `json:"action"`
	Target string `json:"target"`
	Detail string `json:"detail"`
	Result string `json:"result"`
}

type stats7Row struct {
	Day    string `json:"day"`
	Msg    int    `json:"msg"`
	Model  int    `json:"model"`
	Plugin int    `json:"plugin"`
}

// data 是各个功能页的状态。
type data struct {
	// 操作台
	opKind   *ui.Signal[int]
	opTarget *ui.Signal[string]
	opText   *ui.Signal[string]

	// 记忆库
	memUsers *ui.Signal[[]memUser]
	memSel   *ui.Signal[string]
	memNotes *ui.Signal[[]memNote]
	memNew   *ui.Signal[string]
	memQ     *ui.Signal[string]
	memHits  *ui.Signal[[]memHit]

	// 人格与知识
	knowFiles *ui.Signal[[]knowFile]
	knowSel   *ui.Signal[string]
	knowText  *ui.Signal[string]

	// 提醒
	reminds *ui.Signal[[]remindItem]
	rKind   *ui.Signal[int]
	rTarget *ui.Signal[string]
	rText   *ui.Signal[string]
	rAfter  *ui.Signal[string]

	// 插件
	plugins *ui.Signal[[]pluginItem]

	// 模型与 API
	provs *ui.Signal[provData]

	// 运行参数
	pChars, pCool, pHist, pTemp, pMaxTok, pGroup *ui.Signal[string]

	// 日志 / 诊断 / 用量 / 存档 / 搜索 / 互动
	logs     *ui.Signal[[]string]
	diag     *ui.Signal[diagSnap]
	usage    *ui.Signal[usageSnap]
	chats    *ui.Signal[[]chatItem]
	searches *ui.Signal[[]searchItem]
	pokeOn   *ui.Signal[bool]
	pokeBack *ui.Signal[bool]
	pokeCool *ui.Signal[string]
	pokeS    *ui.Signal[string]
	pokeF    *ui.Signal[string]
	pokeM    *ui.Signal[string]
	pokeStat *ui.Signal[string]

	// 天气
	wxCountry *ui.Signal[int]
	wxQuery   *ui.Signal[string]
	wxHits    *ui.Signal[[]regionHit]
	wxLabel   *ui.Signal[string]
	wxCities  *ui.Signal[[]string]
	wxNewCity *ui.Signal[string]
	wxCard    *ui.Signal[bool]
	wxPreview *ui.Signal[string]

	// 协作
	clOn    *ui.Signal[bool]
	clPeers *ui.Signal[string]
	clJit   *ui.Signal[string]
	clWin   *ui.Signal[string]
	clTake  *ui.Signal[string]

	// 搜索源
	spBocha, spSerper, spTavily, spGKey, spGCx *ui.Signal[string]
	spQ, spRes                                 *ui.Signal[string]

	// 服务商 Key / 中转站
	provEditID  *ui.Signal[string]
	provKey     *ui.Signal[string]
	provBase    *ui.Signal[string]
	provModels  *ui.Signal[string]
	relays      *ui.Signal[[]relayItem]
	relayID     *ui.Signal[string]
	relayLabel  *ui.Signal[string]
	relayBase   *ui.Signal[string]
	relayKey    *ui.Signal[string]
	relayModels *ui.Signal[string]

	// 抓图
	glURL  *ui.Signal[string]
	glOut  *ui.Signal[int]
	glName *ui.Signal[string]
	glDry  *ui.Signal[bool]
	glLog  *ui.Signal[[]string]

	// 音乐入库 / TTS 试听
	muURL, muTitle, muBand *ui.Signal[string]
	ttsText                *ui.Signal[string]

	// 群聊主动回复
	gaEnable *ui.Signal[bool]
	gaCool   *ui.Signal[string]
	gaGroups *ui.Signal[[]gaGroup]
	gaMsg    *ui.Signal[string]

	// 桌宠
	petStat *ui.Signal[string]
	petAuto *ui.Signal[bool]
	petPass *ui.Signal[bool]
	petMsg  *ui.Signal[string]

	// TTS 语音模型切换
	ttsModel    *ui.Signal[string]
	ttsModels   *ui.Signal[[]ttsModelItem]
	ttsModelMsg *ui.Signal[string]

	// 主人 QQ / 称呼
	mainQQ   *ui.Signal[string]
	mainName *ui.Signal[string]

	// 审计 / 开机自启 / NapCat 日志 / 维护
	audits        *ui.Signal[[]auditItem]
	stats7        *ui.Signal[[]stats7Row]
	autoStart     *ui.Signal[bool]
	autoStartInfo *ui.Signal[string]
	qqLog         *ui.Signal[[]string]
	maintMsg      *ui.Signal[string]
}

func newData() *data {
	return &data{
		opKind: ui.NewSignal(0), opTarget: ui.NewSignal(""), opText: ui.NewSignal(""),

		memUsers: ui.NewSignalFunc[[]memUser](nil, func(a, b []memUser) bool { return false }),
		memSel:   ui.NewSignal(""),
		memNotes: ui.NewSignalFunc[[]memNote](nil, func(a, b []memNote) bool { return false }),
		memNew:   ui.NewSignal(""),
		memQ:     ui.NewSignal(""),
		memHits:  ui.NewSignalFunc[[]memHit](nil, func(a, b []memHit) bool { return false }),

		knowFiles: ui.NewSignalFunc[[]knowFile](nil, func(a, b []knowFile) bool { return false }),
		knowSel:   ui.NewSignal(""),
		knowText:  ui.NewSignal(""),

		reminds: ui.NewSignalFunc[[]remindItem](nil, func(a, b []remindItem) bool { return false }),
		rKind:   ui.NewSignal(0), rTarget: ui.NewSignal(""), rText: ui.NewSignal(""), rAfter: ui.NewSignal(""),

		plugins: ui.NewSignalFunc[[]pluginItem](nil, func(a, b []pluginItem) bool { return false }),

		provs: ui.NewSignalFunc[provData](provData{}, func(a, b provData) bool { return false }),

		pChars: ui.NewSignal(""), pCool: ui.NewSignal(""), pHist: ui.NewSignal(""),
		pTemp: ui.NewSignal(""), pMaxTok: ui.NewSignal(""), pGroup: ui.NewSignal(""),

		logs:     ui.NewSignalFunc[[]string](nil, func(a, b []string) bool { return false }),
		diag:     ui.NewSignalFunc[diagSnap](diagSnap{}, func(a, b diagSnap) bool { return false }),
		usage:    ui.NewSignalFunc[usageSnap](usageSnap{}, func(a, b usageSnap) bool { return false }),
		chats:    ui.NewSignalFunc[[]chatItem](nil, func(a, b []chatItem) bool { return false }),
		searches: ui.NewSignalFunc[[]searchItem](nil, func(a, b []searchItem) bool { return false }),
		pokeOn:   ui.NewSignal(false), pokeBack: ui.NewSignal(true), pokeCool: ui.NewSignal("3"),
		pokeS: ui.NewSignal(""), pokeF: ui.NewSignal(""), pokeM: ui.NewSignal(""),
		pokeStat: ui.NewSignal(""),

		wxCountry: ui.NewSignal(0), wxQuery: ui.NewSignal(""),
		wxHits:    ui.NewSignalFunc[[]regionHit](nil, func(a, b []regionHit) bool { return false }),
		wxLabel:   ui.NewSignal(""),
		wxCities:  ui.NewSignalFunc[[]string](nil, func(a, b []string) bool { return false }),
		wxNewCity: ui.NewSignal(""),
		wxCard:    ui.NewSignal(true),
		wxPreview: ui.NewSignal(""),

		clOn: ui.NewSignal(false), clPeers: ui.NewSignal(""), clJit: ui.NewSignal(""), clWin: ui.NewSignal(""), clTake: ui.NewSignal(""),

		spBocha: ui.NewSignal(""), spSerper: ui.NewSignal(""), spTavily: ui.NewSignal(""),
		spGKey: ui.NewSignal(""), spGCx: ui.NewSignal(""), spQ: ui.NewSignal(""), spRes: ui.NewSignal(""),

		provEditID: ui.NewSignal(""), provKey: ui.NewSignal(""), provBase: ui.NewSignal(""), provModels: ui.NewSignal(""),
		relays:  ui.NewSignalFunc[[]relayItem](nil, func(a, b []relayItem) bool { return false }),
		relayID: ui.NewSignal(""), relayLabel: ui.NewSignal(""), relayBase: ui.NewSignal(""), relayKey: ui.NewSignal(""), relayModels: ui.NewSignal(""),

		glURL: ui.NewSignal(""), glOut: ui.NewSignal(0), glName: ui.NewSignal(""), glDry: ui.NewSignal(false),
		glLog: ui.NewSignalFunc[[]string](nil, func(a, b []string) bool { return false }),

		muURL: ui.NewSignal(""), muTitle: ui.NewSignal(""), muBand: ui.NewSignal(""),
		ttsText: ui.NewSignal(""),

		gaEnable: ui.NewSignal(false), gaCool: ui.NewSignal("20"),
		gaGroups: ui.NewSignalFunc[[]gaGroup](nil, func(a, b []gaGroup) bool { return false }),
		gaMsg:    ui.NewSignal(""),

		petStat: ui.NewSignal("未启动"), petAuto: ui.NewSignal(false), petPass: ui.NewSignal(false), petMsg: ui.NewSignal(""),

		ttsModel:    ui.NewSignal(""),
		ttsModels:   ui.NewSignalFunc[[]ttsModelItem](nil, func(a, b []ttsModelItem) bool { return false }),
		ttsModelMsg: ui.NewSignal(""),

		mainQQ: ui.NewSignal(""), mainName: ui.NewSignal(""),

		audits:        ui.NewSignalFunc[[]auditItem](nil, func(a, b []auditItem) bool { return false }),
		stats7:        ui.NewSignalFunc[[]stats7Row](nil, func(a, b []stats7Row) bool { return false }),
		autoStart:     ui.NewSignal(false),
		autoStartInfo: ui.NewSignal(""),
		qqLog:         ui.NewSignalFunc[[]string](nil, func(a, b []string) bool { return false }),
		maintMsg:      ui.NewSignal(""),
	}
}

// ---------------- 通用小工具 ----------------

var (
	rowStyle  = s.Of(s.Width(s.Fill), s.Padding(12), s.Background(s.LightDark(s.RGBA(255, 255, 255, 0.5), s.RGBA(28, 30, 38, 0.55))), s.BorderWidth(1), s.BorderColor(s.LightDark(s.RGBA(255, 255, 255, 0.7), s.RGBA(255, 255, 255, 0.06))), s.Radius(12), s.Gap(4))
	subHeader = s.Of(s.Width(s.Fill), s.Gap(8), s.Align(s.Center))
	rowTitle  = s.Of(s.FontSize(15), s.FontWeight(s.Bold))
	bodyTxt   = s.Of(s.FontSize(14))
	smallTxt  = s.Of(s.FontSize(13), s.TextColor(s.Palette.TextMuted))
	monoTxt   = s.Of(s.FontSize(12), s.Font("monospace"))
	dangerTxt = s.Of(s.FontSize(13), s.TextColor(s.Palette.Danger))
	okTxt     = s.Of(s.FontSize(13), s.TextColor(s.Palette.Success))
	warnTxt   = s.Of(s.FontSize(13), s.TextColor(s.Palette.Warning))
)

func (a *app) runAsync(msg string, fn func() (string, error)) {
	c := a.ctx
	if c == nil {
		return
	}
	if msg != "" {
		a.busy.Set(msg)
	}
	go func() {
		out, err := fn()
		c.Post(func() {
			a.busy.Set("")
			if err != nil {
				c.Toast(friendlyErr(err))
				return
			}
			if out != "" {
				c.Toast(out)
			}
		})
	}()
}

func (a *app) goLoad(fn func() error) {
	c := a.ctx
	if c == nil {
		return
	}
	go func() {
		if err := fn(); err != nil {
			c.Post(func() { c.Toast("加载失败：" + friendlyErr(err)) })
		}
	}()
}

func fmtTime(ts int64) string {
	if ts <= 0 {
		return "—"
	}
	return time.UnixMilli(ts).Format("01-02 15:04")
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// ---------------- 「更多」入口 ----------------

var hubItems = []struct{ Key, Title, Desc string }{
	{"console", "操作台", "以机器人身份发私聊 / 群消息"},
	{"groupactive", "群聊主动回复", "勾选的群不用 @ 也会回（按群开关 + 冷却）"},
	{"memory", "记忆库", "每人一本小本子：查看、添加、删除、搜索"},
	{"know", "人格与知识", "查看 / 编辑人设与知识文件"},
	{"remind", "提醒", "到点让机器人主动发消息"},
	{"plugins", "插件", "发图 / 发歌 的启用与停用"},
	{"models", "模型与 API 服务", "当前模型、服务商、一键切换"},
	{"params", "运行参数", "回复长度、冷却、历史轮数、温度、tokens"},
	{"logs", "实时日志", "机器人最近日志"},
	{"diag", "诊断", "端口、自检、重启 NapCat、失败记录"},
	{"usage", "用量统计", "各模型调用次数与 token"},
	{"chatlog", "对话存档", "用户与机器人的对话记录"},
	{"searchlog", "搜索记录", "联网搜索 / 天气记录"},
	{"interact", "戳一戳互动", "开关、冷却与三类台词；主人 QQ / 称呼"},
	{"pet", "桌宠", "桌面透明挂件：启动 / 停止 / 开机自启 / 点击穿透"},
	{"audit", "审计日志", "控制台登录与各项操作记录"},
	{"maint", "维护", "整理记忆、重建曲库索引、清理缓存"},
	{"qqlog", "NapCat 日志", "QQ 协议端（NapCat）输出"},
	{"weather", "天气", "默认地区、常用城市、天气图卡"},
	{"collab", "群内协作", "两台睦子米同群时只让一台执行"},
	{"searchsrc", "搜索源", "博查 / Serper / Tavily / Google 的 Key 与测试"},
	{"gallery", "抓图", "网页图集 → 表情包 / 素材库"},
	{"music", "音乐入库", "填音频链接 → 下载入库（转 mp3 + silk）"},
	{"tts", "TTS 试听", "输入台词，手机直接试听合成"},
}

func (a *app) morePage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.DynamicOn(func() string { return a.sub.Get() }, func(key string) {
				if key == "" {
					for _, it := range hubItems {
						k := it.Key
						ui.Box().Style(rowStyle).OnClick(func() { a.openSub(k) }).Children(func() {
							ui.Text(it.Title).Style(rowTitle)
							ui.Text(it.Desc).Style(smallTxt)
						})
					}
					return
				}
				a.subView(key)
			})
		})
	})
}

func (a *app) openSub(key string) {
	a.sub.Set(key)
	switch key {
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
	case "models":
		a.loadProviders()
		a.loadRelays()
	case "params":
		a.loadParams()
	case "logs":
		a.loadLogs()
	case "diag":
		a.loadDiag()
	case "usage":
		a.loadUsage()
	case "chatlog":
		a.loadChatlog()
	case "searchlog":
		a.loadSearchlog()
	case "interact":
		a.loadInteract()
	case "weather":
		a.loadWeather()
	case "collab":
		a.loadCollab()
	case "searchsrc":
		a.loadSearchProviders()
	case "gallery":
		a.loadGalleryLog()
	case "groupactive":
		a.loadGroupActive(false)
	case "pet":
		a.loadPet()
	case "audit":
		a.loadAudit()
	case "qqlog":
		a.loadQQLog()
	case "tts":
		a.loadTTSModel()
	}
}

var subTitles = map[string]string{
	"console": "操作台", "memory": "记忆库", "know": "人格与知识", "remind": "提醒",
	"plugins": "插件", "models": "模型与 API 服务", "params": "运行参数", "logs": "实时日志",
	"diag": "诊断", "usage": "用量统计", "chatlog": "对话存档", "searchlog": "搜索记录",
	"interact": "戳一戳互动",
	"weather":  "天气", "collab": "群内协作", "searchsrc": "搜索源",
	"gallery": "抓图", "music": "音乐入库", "tts": "TTS 试听",
	"groupactive": "群聊主动回复", "pet": "桌宠", "audit": "审计日志", "maint": "维护", "qqlog": "NapCat 日志",
}

func (a *app) subView(key string) {
	ui.Row().Style(subHeader).Children(func() {
		ui.Button("← 返回").OnClick(func() { a.sub.Set("") })
		ui.Text(subTitles[key]).Style(h2Style)
	})
	switch key {
	case "console":
		a.consolePage()
	case "memory":
		a.memoryPage()
	case "know":
		a.knowPage()
	case "remind":
		a.remindPage()
	case "plugins":
		a.pluginsPage()
	case "models":
		a.modelsPage()
	case "params":
		a.paramsPage()
	case "logs":
		a.logsPage()
	case "diag":
		a.diagPage()
	case "usage":
		a.usagePage()
	case "chatlog":
		a.chatlogPage()
	case "searchlog":
		a.searchlogPage()
	case "interact":
		a.interactPage()
	case "weather":
		a.weatherPage()
	case "collab":
		a.collabPage()
	case "searchsrc":
		a.searchSrcPage()
	case "gallery":
		a.galleryPage()
	case "music":
		a.musicPage()
	case "tts":
		a.ttsPage()
	case "groupactive":
		a.groupActivePage()
	case "pet":
		a.petPage()
	case "audit":
		a.auditPage()
	case "maint":
		a.maintPage()
	case "qqlog":
		a.qqLogPage()
	}
	ui.Text(a.busy).Style(smallTxt)
}

// ---------------- 操作台 ----------------

func (a *app) consolePage() {
	ui.Box().Style(cardStyle).Children(func() {
		h2("操作台", "调试用，会真的发出消息")
		ui.Tabs(a.d.opKind, "私聊", "群聊")
		ui.TextInput(a.d.opTarget).Placeholder("QQ 号 / 群号，例如 3335338661").Label("目标")
		ui.TextInput(a.d.opText).Placeholder("要发出去的话").Label("内容")
		ui.PrimaryButton("发送").OnClick(func() {
			kind := "private"
			if a.d.opKind.Peek() == 1 {
				kind = "group"
			}
			target := strings.TrimSpace(a.d.opTarget.Peek())
			text := strings.TrimSpace(a.d.opText.Peek())
			if target == "" || text == "" {
				a.ctx.Toast("目标和内容都要填")
				return
			}
			a.runAsync("发送中…", func() (string, error) {
				var r struct {
					Ok    bool   `json:"ok"`
					Error string `json:"error"`
				}
				if err := a.apiPost("/api/action/send", map[string]any{"kind": kind, "target": target, "text": text}, &r); err != nil {
					return "", err
				}
				if !r.Ok {
					return "", fmt.Errorf("%s", r.Error)
				}
				return "已发送", nil
			})
		})
		ui.Row().Style(s.Gap(8), s.Wrap(true)).Children(func() {
			ui.Button("清 TTS 缓存").OnClick(func() { a.maintAction("cache", "tts", "正在清理 TTS 缓存…") })
			ui.Button("清搜索图缓存").OnClick(func() { a.maintAction("cache", "search-img", "正在清理搜索图像存…") })
			ui.Button("清歌曲 silk").OnClick(func() { a.maintAction("cache", "music-silk", "正在清理歌曲 silk 缓存…") })
			ui.Button("重建曲库索引").OnClick(func() { a.maintAction("index", "", "正在重建曲库索引…") })
			ui.Button("整理记忆").OnClick(func() { a.maintAction("ingest", "", "正在整理记忆…") })
		})
		ui.Text(func() string { return a.d.maintMsg.Get() }).Style(muted)
	})
	ui.Text("调试用：会以机器人身份真的发出消息，需要 QQ 已接入。").Style(muted)
}

// ---------------- 记忆库 ----------------

func (a *app) memoryPage() {
	ui.Dynamic(func() {
		sel := a.d.memSel.Get()
		if sel != "" {
			ui.Row().Style(subHeader).Children(func() {
				ui.Button("← 用户列表").OnClick(func() { a.d.memSel.Set("") })
				ui.Text("用户 " + sel).Style(rowTitle)
			})
			ui.TextInput(a.d.memNew).Placeholder("给 TA 加一条记忆…").Label("新笔记")
			ui.Row().Style(s.Gap(8)).Children(func() {
				ui.PrimaryButton("添加").OnClick(func() { a.doMemAdd() })
				ui.Button("刷新").OnClick(func() { a.loadMemNotes(sel) })
			})
			notes := a.d.memNotes.Get()
			if len(notes) == 0 {
				ui.Text("还没有笔记").Style(smallTxt)
				return
			}
			for _, n := range notes {
				raw, text, t := n.Raw, n.Text, n.T
				ui.Box().Style(rowStyle).Children(func() {
					ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Text(fmtTime(t)).Style(smallTxt)
						ui.Button("删除").OnClick(func() { a.doMemDel(sel, raw) })
					})
					ui.Text(text).Style(bodyTxt)
				})
			}
			return
		}

		ui.TextInput(a.d.memQ).Placeholder("搜索所有记忆…").Label("搜索")
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("搜索").OnClick(func() { a.doMemSearch() })
			ui.Button("刷新").OnClick(func() { a.loadMemUsers() })
		})
		hits := a.d.memHits.Get()
		if len(hits) > 0 {
			ui.Text("搜索结果").Style(rowTitle)
			for _, h := range hits {
				ui.Box().Style(rowStyle).OnClick(func() { a.d.memSel.Set(h.ID); a.loadMemNotes(h.ID) }).Children(func() {
					ui.Text("用户 " + h.ID).Style(smallTxt)
					ui.Text(h.Text).Style(bodyTxt)
				})
			}
			return
		}
		ui.Text("用户列表（按最近更新）").Style(rowTitle)
		users := a.d.memUsers.Get()
		if len(users) == 0 {
			ui.Text("还没有记忆记录").Style(smallTxt)
			return
		}
		for _, u := range users {
			id, cnt, last := u.ID, u.Count, u.Last
			ui.Box().Style(rowStyle).OnClick(func() { a.d.memSel.Set(id); a.loadMemNotes(id) }).Children(func() {
				ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
					ui.Text(id).Style(rowTitle)
					ui.Text(fmt.Sprintf("%d 条", cnt)).Style(smallTxt)
				})
				ui.Text(truncate(last, 40)).Style(smallTxt)
			})
		}
	})
}

func (a *app) loadMemUsers() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Users []memUser `json:"users"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/memory/users", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.memUsers.Set(r.Data.Users) })
		return nil
	})
}

func (a *app) loadMemNotes(id string) {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Items []memNote `json:"items"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/memory/notes?id="+url.QueryEscape(id)+"&limit=200", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.memNotes.Set(r.Data.Items) })
		return nil
	})
}

func (a *app) doMemAdd() {
	id := a.d.memSel.Peek()
	text := strings.TrimSpace(a.d.memNew.Peek())
	if text == "" {
		a.ctx.Toast("先写内容")
		return
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/memory/add", map[string]any{"id": id, "text": text}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已添加", nil
	})
	a.ctx.Post(func() { a.d.memNew.Set("") })
	a.loadMemNotes(id)
	a.loadMemUsers()
}

func (a *app) doMemDel(id, raw string) {
	a.runAsync("删除中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/memory/del", map[string]any{"id": id, "raw": raw}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已删除", nil
	})
	a.loadMemNotes(id)
}

func (a *app) doMemSearch() {
	q := strings.TrimSpace(a.d.memQ.Peek())
	if q == "" {
		a.ctx.Toast("先填搜索词")
		return
	}
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Items []memHit `json:"items"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/memory/search?q="+url.QueryEscape(q), &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() {
			if len(r.Data.Items) == 0 {
				c.Toast("没有找到")
			}
			a.d.memHits.Set(r.Data.Items)
		})
		return nil
	})
}

// ---------------- 人格与知识 ----------------

func (a *app) knowPage() {
	ui.Dynamic(func() {
		sel := a.d.knowSel.Get()
		if sel != "" {
			ui.Row().Style(subHeader).Children(func() {
				ui.Button("← 文件列表").OnClick(func() { a.d.knowSel.Set(""); a.d.knowText.Set(""); a.loadKnow() })
				ui.Text(sel).Style(rowTitle)
			})
			ui.TextArea(a.d.knowText).Style(s.Width(s.Fill), s.MinHeight(220))
			ui.PrimaryButton("保存").OnClick(func() { a.doKnowSave(sel) })
			ui.Text("保存后下一条消息就生效，旧版本会自动备份。").Style(smallTxt)
			return
		}
		files := a.d.knowFiles.Get()
		ui.Text(fmt.Sprintf("共 %d 个文件", len(files))).Style(smallTxt)
		for _, f := range files {
			name, kb := f.Name, f.KB
			ui.Box().Style(rowStyle).OnClick(func() { a.d.knowSel.Set(name); a.loadKnowFile(name) }).Children(func() {
				ui.Text(name).Style(rowTitle)
				ui.Text(fmt.Sprintf("%.1f KB", kb)).Style(smallTxt)
			})
		}
	})
}

func (a *app) loadKnow() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Files []knowFile `json:"files"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/knowledge/list", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.knowFiles.Set(r.Data.Files) })
		return nil
	})
}

func (a *app) loadKnowFile(name string) {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Text string `json:"text"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/knowledge/file?name="+url.QueryEscape(name), &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.knowText.Set(r.Data.Text) })
		return nil
	})
}

func (a *app) doKnowSave(name string) {
	text := a.d.knowText.Peek()
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/knowledge/save", map[string]any{"name": name, "content": text}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
}

// ---------------- 提醒 ----------------

func (a *app) remindPage() {
	ui.Dynamic(func() {
		items := a.d.reminds.Get()
		ui.Text(fmt.Sprintf("已登记 %d 条", len(items))).Style(smallTxt)
		if len(items) == 0 {
			ui.Text("还没有提醒").Style(smallTxt)
		}
		for _, it := range items {
			id, at, text, uid, gid := it.ID, it.At, it.Text, it.UserID, it.GroupID
			who := "私聊 " + uid
			if gid != "" {
				who = "群 " + gid
			}
			ui.Box().Style(rowStyle).Children(func() {
				ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
					ui.Text(fmtTime(at)).Style(smallTxt)
					ui.Text(who).Style(smallTxt)
					ui.Button("删除").OnClick(func() { a.doRemindDel(id) })
				})
				ui.Text(text).Style(bodyTxt)
			})
		}
	})
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("新增提醒").Style(rowTitle)
		ui.Tabs(a.d.rKind, "私聊", "群聊")
		ui.TextInput(a.d.rTarget).Placeholder("QQ 号 / 群号").Label("目标")
		ui.TextInput(a.d.rText).Placeholder("到点要说的话").Label("内容")
		ui.TextInput(a.d.rAfter).Placeholder("例如 30（表示 30 分钟后）").Label("多久之后（分钟）")
		ui.PrimaryButton("添加").OnClick(func() { a.doRemindAdd() })
	})
}

func (a *app) loadReminds() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Items []remindItem `json:"items"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/reminders", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.reminds.Set(r.Data.Items) })
		return nil
	})
}

func (a *app) doRemindAdd() {
	kind := "private"
	if a.d.rKind.Peek() == 1 {
		kind = "group"
	}
	target := strings.TrimSpace(a.d.rTarget.Peek())
	text := strings.TrimSpace(a.d.rText.Peek())
	after := strings.TrimSpace(a.d.rAfter.Peek())
	if target == "" || text == "" {
		a.ctx.Toast("目标和内容都要填")
		return
	}
	var mins int
	if _, err := fmt.Sscanf(after, "%d", &mins); err != nil || mins <= 0 {
		a.ctx.Toast("「多久之后」填正整数分钟")
		return
	}
	at := time.Now().Add(time.Duration(mins) * time.Minute).UnixMilli()
	a.runAsync("登记中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/reminders/add", map[string]any{"kind": kind, "target": target, "at": at, "text": text}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已登记", nil
	})
	a.ctx.Post(func() { a.d.rText.Set(""); a.d.rAfter.Set("") })
	a.loadReminds()
}

func (a *app) doRemindDel(id string) {
	a.runAsync("删除中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/reminders/del", map[string]any{"id": id}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已删除", nil
	})
	a.loadReminds()
}

// ---------------- 插件 ----------------

func (a *app) pluginsPage() {
	ui.Dynamic(func() {
		ui.Button("刷新").OnClick(func() { a.loadPlugins() })
		items := a.d.plugins.Get()
		if len(items) == 0 {
			ui.Text("没有插件（或还没连上）").Style(smallTxt)
			return
		}
		for _, p := range items {
			id, label, on, hits := p.ID, p.Label, p.Enabled, p.Hits
			st := "已停用"
			btn := "启用"
			if on {
				st = "已启用"
			} else {
				btn = "启用"
			}
			if on {
				btn = "停用"
			}
			ui.Box().Style(rowStyle).Children(func() {
				ui.Text(label + "（" + id + "）").Style(rowTitle)
				ui.Text(fmt.Sprintf("%s　命中 %d 次", st, hits)).Style(smallTxt)
				ui.Button(btn).OnClick(func() { a.togglePlugin(id, !on) })
			})
		}
	})
}

func (a *app) loadPlugins() {
	a.goLoad(func() error {
		var r struct {
			Ok      bool         `json:"ok"`
			Plugins []pluginItem `json:"plugins"`
			Error   string       `json:"error"`
		}
		if err := a.apiGet("/api/plugins", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.plugins.Set(r.Plugins) })
		return nil
	})
}

func (a *app) togglePlugin(id string, on bool) {
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/plugins/"+url.PathEscape(id)+"/toggle", map[string]any{"enabled": on}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		if on {
			return "已启用", nil
		}
		return "已停用", nil
	})
	a.loadPlugins()
}

// ---------------- 模型与 API ----------------

func (a *app) modelsPage() {
	ui.Dynamic(func() {
		pd := a.d.provs.Get()
		editID := a.d.provEditID.Get()
		relays := a.d.relays.Get()
		ui.Box().Style(cardStyle).Children(func() {
			h2("当前模型", "切换后下一条消息就生效")
			ui.Text("私聊：" + orDash(pd.Current)).Style(bodyTxt)
			ui.Text("群聊：" + orDash(pd.GroupModel)).Style(bodyTxt)
			ui.Button("刷新").OnClick(func() { a.loadProviders() })
		})
		ui.Box().Style(cardStyle).Children(func() {
			h2("API 服务", "填 Key → 保存 → 测试 → 切换")
			for _, pv := range pd.Providers {
				p := pv
				ui.Box().Style(rowStyle).Children(func() {
					ui.Text(p.Label).Style(rowTitle)
					key := "未配置 Key"
					if p.Local {
						key = "本地"
					} else if p.HasKey {
						key = "Key " + p.KeyTail
					}
					ui.Text(key + "　" + orDash(p.Base)).Style(smallTxt)
					if len(p.Models) == 0 {
						ui.Text("没有可用模型").Style(smallTxt)
					}
					for _, m := range p.Models {
						modelID := m
						ui.Button(modelID).OnClick(func() { a.switchModel(p.ID, modelID) })
					}
				})
			}
		})
		a.provExtras(pd, editID, relays)
	})
}

func (a *app) loadProviders() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool     `json:"ok"`
			Data  provData `json:"data"`
			Error string   `json:"error"`
		}
		if err := a.apiGet("/api/providers", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.provs.Set(r.Data) })
		return nil
	})
}

func (a *app) switchModel(id, model string) {
	if model == "" {
		a.ctx.Toast("模型为空")
		return
	}
	group := model
	if id == "ollama" {
		group = "mutsumi-9b"
	}
	a.runAsync("切换中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/model/switch", map[string]any{"model": id + "/" + model, "groupModel": group}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已切到 " + model, nil
	})
	a.loadProviders()
}

// ---------------- 运行参数 ----------------

func (a *app) paramsPage() {
	ui.Box().Style(cardStyle).Children(func() {
		h2("运行参数", "覆盖 config.yaml，立即生效")
		ui.TextInput(a.d.pChars).Placeholder("250").Label("回复字数上限")
		ui.TextInput(a.d.pCool).Placeholder("1.5").Label("冷却秒数")
		ui.TextInput(a.d.pHist).Placeholder("15").Label("历史轮数")
		ui.TextInput(a.d.pTemp).Placeholder("0.55").Label("温度")
		ui.TextInput(a.d.pMaxTok).Placeholder("500").Label("最大 tokens")
		ui.TextInput(a.d.pGroup).Placeholder("mutsumi-9b").Label("群聊模型")
		ui.PrimaryButton("保存").OnClick(func() { a.doSaveParams() })
	})
	ui.Text("保存后立即生效（覆盖 config.yaml 的这几个值）。").Style(muted)
}

func (a *app) loadParams() {
	a.goLoad(func() error {
		var r struct {
			Ok        bool           `json:"ok"`
			Overrides map[string]any `json:"overrides"`
			Error     string         `json:"error"`
		}
		if err := a.apiGet("/api/overrides", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		get := func(k string, def string) string {
			if v, ok := r.Overrides[k]; ok && v != nil {
				if f, ok2 := v.(float64); ok2 {
					return strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.4f", f), "0"), ".")
				}
				return fmt.Sprintf("%v", v)
			}
			return def
		}
		c := a.ctx
		c.Post(func() {
			a.d.pChars.Set(get("chat.max_reply_chars", ""))
			a.d.pCool.Set(get("chat.cooldown_seconds", ""))
			a.d.pHist.Set(get("chat.history_turns", ""))
			a.d.pTemp.Set(get("defaults.temperature", ""))
			a.d.pMaxTok.Set(get("defaults.max_tokens", ""))
			a.d.pGroup.Set(get("chat.group_model", ""))
		})
		return nil
	})
}

func (a *app) doSaveParams() {
	ov := map[string]any{}
	num := func(val string) (float64, bool) {
		val = strings.TrimSpace(val)
		if val == "" {
			return 0, false
		}
		var f float64
		if _, err := fmt.Sscanf(val, "%f", &f); err != nil {
			return 0, false
		}
		return f, true
	}
	if f, ok := num(a.d.pChars.Peek()); ok {
		ov["chat.max_reply_chars"] = f
	}
	if f, ok := num(a.d.pCool.Peek()); ok {
		ov["chat.cooldown_seconds"] = f
	}
	if f, ok := num(a.d.pHist.Peek()); ok {
		ov["chat.history_turns"] = f
	}
	if f, ok := num(a.d.pTemp.Peek()); ok {
		ov["defaults.temperature"] = f
	}
	if f, ok := num(a.d.pMaxTok.Peek()); ok {
		ov["defaults.max_tokens"] = f
	}
	if g := strings.TrimSpace(a.d.pGroup.Peek()); g != "" {
		ov["chat.group_model"] = g
	}
	if len(ov) == 0 {
		a.ctx.Toast("没有可保存的数值")
		return
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/overrides", map[string]any{"overrides": ov}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
}

// ---------------- 日志 ----------------

func (a *app) logsPage() {
	ui.Button("刷新").OnClick(func() { a.loadLogs() })
	ui.Dynamic(func() {
		lines := a.d.logs.Get()
		if len(lines) == 0 {
			ui.Text("没有日志").Style(smallTxt)
			return
		}
		for _, l := range lines {
			ui.Text(l).Style(monoTxt)
		}
	})
}

func (a *app) loadLogs() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool     `json:"ok"`
			Lines []string `json:"lines"`
			Error string   `json:"error"`
		}
		if err := a.apiGet("/api/logs?tail=150", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.logs.Set(r.Lines) })
		return nil
	})
}

// ---------------- 诊断 ----------------

var portNames = map[string]string{
	"gateway": "网关 6700", "logger": "记录器 6701", "panel": "面板 6702", "internal": "内部 6799",
	"tts": "TTS 9880", "asr": "ASR 9881", "napcat": "NapCat 6099", "ollama": "Ollama 11434",
}

var diagOrder = []string{"gateway", "logger", "panel", "internal", "tts", "asr", "napcat", "ollama"}

func (a *app) diagPage() {
	ui.Dynamic(func() {
		dg := a.d.diag.Get()
		ui.Box().Style(cardStyle).Children(func() {
			h2("诊断", "")
			ui.Text("端口").Style(rowTitle)
			for _, k := range diagOrder {
				state := "未响应"
				if dg.Ports[k] {
					state = "在线"
				}
				ui.Text(portNames[k] + "：" + state).Style(bodyTxt)
			}
			ui.Text(fmt.Sprintf("磁盘剩余 %.1f / %.1f GB", dg.DiskFree, dg.DiskTotal)).Style(smallTxt)
			if dg.Gateway != "" {
				ui.Text(dg.Gateway).Style(smallTxt)
			}
		})
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.Button("重新检查").OnClick(func() { a.loadDiag() })
			ui.Button("重启 NapCat").OnClick(func() { a.restartNapcat() })
		})
		if len(dg.Items) > 0 {
			ui.Text(fmt.Sprintf("自检（致命 %d / 错误 %d / 提醒 %d / 正常 %d）", dg.Sum["blocker"], dg.Sum["error"], dg.Sum["warn"], dg.Sum["ok"])).Style(rowTitle)
			for _, it := range dg.Items {
				it := it
				ui.Box().Style(rowStyle).Children(func() {
					ui.Text(it.Title).Style(rowTitle)
					ui.Text(it.Detail).Style(smallTxt)
					if it.Action != "" {
						ui.Text("→ " + it.Action).Style(smallTxt)
					}
				})
			}
		}
		if len(dg.Faults) > 0 {
			ui.Text("最近失败").Style(rowTitle)
			for _, f := range dg.Faults {
				ui.Text(f).Style(smallTxt)
			}
		}
	})
}

func (a *app) loadDiag() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Ports    map[string]bool `json:"ports"`
				PortNums map[string]int  `json:"portNumbers"`
				Disk     struct {
					FreeGB  float64 `json:"freeGB"`
					TotalGB float64 `json:"totalGB"`
				} `json:"disk"`
				Gateway struct {
					Online bool   `json:"online"`
					Conns  int    `json:"conns"`
					Model  string `json:"model"`
				} `json:"gateway"`
				Doctor struct {
					Summary map[string]int `json:"summary"`
					Items   []diagItem     `json:"items"`
				} `json:"doctor"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/diag", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		var fl struct {
			Ok   bool `json:"ok"`
			List []struct {
				Kind  string `json:"kind"`
				Name  string `json:"name"`
				OK    bool   `json:"ok"`
				Error string `json:"error"`
			} `json:"list"`
		}
		faults := []string{}
		if err := a.apiGet("/api/faults", &fl); err == nil && fl.Ok {
			n := 0
			for i := len(fl.List) - 1; i >= 0 && n < 8; i-- {
				f := fl.List[i]
				if f.OK {
					continue
				}
				faults = append(faults, fmt.Sprintf("%s / %s：%s", f.Kind, f.Name, f.Error))
				n++
			}
		}
		snap := diagSnap{
			Ports: r.Data.Ports, PortNums: r.Data.PortNums,
			DiskFree: r.Data.Disk.FreeGB, DiskTotal: r.Data.Disk.TotalGB,
			Items: r.Data.Doctor.Items, Sum: r.Data.Doctor.Summary, Faults: faults,
		}
		if r.Data.Gateway.Online {
			snap.Gateway = fmt.Sprintf("网关在线：%d 个连接，模型 %s", r.Data.Gateway.Conns, r.Data.Gateway.Model)
		}
		c := a.ctx
		c.Post(func() { a.d.diag.Set(snap) })
		return nil
	})
}

func (a *app) restartNapcat() {
	a.runAsync("正在重启 NapCat…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/diag/restart-napcat", nil, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已请求重启 NapCat", nil
	})
}

// ---------------- 用量统计 ----------------

func (a *app) usagePage() {
	ui.Button("刷新").OnClick(func() { a.loadUsage() })
	ui.Dynamic(func() {
		u := a.d.usage.Get()
		s7 := a.d.stats7.Get()
		if len(s7) > 0 {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("最近 7 天统计").Style(h2Style)
				for _, row := range s7 {
					d, m, md, pl := row.Day, row.Msg, row.Model, row.Plugin
					ui.Text(fmt.Sprintf("%s　消息 %d　模型调用 %d　插件命中 %d", d, m, md, pl)).Style(bodyTxt)
				}
			})
		}
		// 审计（原控制台统计页顺序：7 天统计 → 审计 → 用量与花费）
		a.auditPage()
		ui.Box().Style(cardStyle).Children(func() {
			ui.Text("用量与花费").Style(h2Style)
			ui.Text(fmt.Sprintf("累计调用 %d 次", u.N)).Style(bodyTxt)
			ui.Text(fmt.Sprintf("输入 %d token　输出 %d token", u.In, u.Out)).Style(muted)
			if len(u.Rows) == 0 {
				ui.Text("还没有用量记录").Style(smallTxt)
				return
			}
			for _, row := range u.Rows {
				r := row
				ui.Box().Style(rowStyle).Children(func() {
					ui.Text(r.Name).Style(rowTitle)
					ui.Text(fmt.Sprintf("%d 次　输入 %d　输出 %d", r.N, r.In, r.Out)).Style(muted)
				})
			}
		})
	})
}

func (a *app) loadUsage() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				ByModel map[string]struct {
					N   int64 `json:"n"`
					In  int64 `json:"in"`
					Out int64 `json:"out"`
				} `json:"byModel"`
				Total struct {
					N   int64 `json:"n"`
					In  int64 `json:"in"`
					Out int64 `json:"out"`
				} `json:"total"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/usage", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		snap := usageSnap{N: r.Data.Total.N, In: r.Data.Total.In, Out: r.Data.Total.Out}
		for name, v := range r.Data.ByModel {
			snap.Rows = append(snap.Rows, usageRow{Name: name, N: v.N, In: v.In, Out: v.Out})
		}
		for i := 0; i < len(snap.Rows); i++ {
			for j := i + 1; j < len(snap.Rows); j++ {
				if snap.Rows[j].N > snap.Rows[i].N {
					snap.Rows[i], snap.Rows[j] = snap.Rows[j], snap.Rows[i]
				}
			}
		}
		c := a.ctx
		// 同时拉最近 7 天统计（/api/status 里的 stats7）
		var st struct {
			Status struct {
				Stats7 []stats7Row `json:"stats7"`
			} `json:"status"`
		}
		_ = a.apiGet("/api/status", &st)
		c.Post(func() {
			a.d.usage.Set(snap)
			a.d.stats7.Set(st.Status.Stats7)
		})
		return nil
	})
}

// ---------------- 对话存档 ----------------

func (a *app) chatlogPage() {
	ui.Button("加载最近 50 条").OnClick(func() { a.loadChatlog() })
	ui.Dynamic(func() {
		items := a.d.chats.Get()
		if len(items) == 0 {
			ui.Text("点上面按钮加载").Style(smallTxt)
			return
		}
		for i := len(items) - 1; i >= 0; i-- {
			it := items[i]
			who := "用户"
			if it.Role == "assistant" {
				who = "睦子米"
			}
			ui.Box().Style(rowStyle).Children(func() {
				ui.Text(who + "　" + strings.Replace(it.T, "T", " ", 1)).Style(smallTxt)
				ui.Text(truncate(it.Text, 300)).Style(bodyTxt)
			})
		}
	})
}

func (a *app) loadChatlog() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Items []chatItem `json:"items"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/chatlog?limit=50", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.chats.Set(r.Data.Items) })
		return nil
	})
}

// ---------------- 搜索记录 ----------------

func (a *app) searchlogPage() {
	ui.Button("刷新").OnClick(func() { a.loadSearchlog() })
	ui.Dynamic(func() {
		items := a.d.searches.Get()
		if len(items) == 0 {
			ui.Text("还没有搜索记录").Style(smallTxt)
			return
		}
		for _, it := range items {
			kind := "搜索"
			if it.Kind == "weather" {
				kind = "天气"
			}
			ui.Box().Style(rowStyle).Children(func() {
				ui.Text(fmt.Sprintf("%s　%s　%d 条　%d ms", fmtTime(it.Ts), kind, it.N, it.Ms)).Style(smallTxt)
				ui.Text(it.Q).Style(bodyTxt)
			})
		}
	})
}

func (a *app) loadSearchlog() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Items []searchItem `json:"items"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/searchlog", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		items := r.Data.Items
		if len(items) > 50 {
			items = items[:50]
		}
		c := a.ctx
		c.Post(func() { a.d.searches.Set(items) })
		return nil
	})
}

// ---------------- 戳一戳互动 ----------------

func (a *app) interactPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("主人 QQ").Style(h2Style)
		ui.Text("决定「戳一戳 · 主人」台词；记忆记录器也只记这个号的私聊").Style(muted)
		ui.TextInput(a.d.mainQQ).Placeholder("例如 3335338661").Label("主人 QQ")
		ui.PrimaryButton("保存主人 QQ").OnClick(func() { a.saveMainQQ() })
		ui.Text("主人称呼").Style(h2Style)
		ui.TextInput(a.d.mainName).Placeholder("她叫你什么").Label("主人称呼")
		ui.Button("保存称呼").OnClick(func() { a.saveMainName() })
	})
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("戳一戳互动").Style(h2Style)
		ui.Text("被戳就回一句，并且戳回去").Style(muted)
		ui.Text(func() string { return a.d.pokeStat.Get() }).Style(smallTxt)
		ui.Row().Style(s.Gap(10)).Children(func() {
			ui.Text("启用戳一戳").Style(bodyTxt)
			ui.Switch(a.d.pokeOn, "")
			ui.Text("被戳时戳回去").Style(bodyTxt)
			ui.Switch(a.d.pokeBack, "")
		})
		ui.TextInput(a.d.pokeCool).Placeholder("3").Label("冷却（秒）")
		ui.Text("陌生人台词（A 不在好友列表里的人，每行一句）").Style(smallTxt)
		ui.TextArea(a.d.pokeS).Style(s.Width(s.Fill), s.MinHeight(90))
		ui.Text("好友台词（B 好友列表里的其他人，每行一句）").Style(smallTxt)
		ui.TextArea(a.d.pokeF).Style(s.Width(s.Fill), s.MinHeight(90))
		ui.Text("主人台词（C main-qq.txt 里的那个号，每行一句）").Style(smallTxt)
		ui.TextArea(a.d.pokeM).Style(s.Width(s.Fill), s.MinHeight(90))
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("保存").OnClick(func() { a.doSaveInteract() })
			ui.Button("刷新").OnClick(func() { a.loadInteract() })
		})
	})
}

func (a *app) loadInteract() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool    `json:"ok"`
			Cfg   pokeCfg `json:"cfg"`
			Error string  `json:"error"`
		}
		if err := a.apiGet("/api/interaction", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		st := fmt.Sprintf("被戳次数：陌生人 %d / 好友 %d / 主人 %d", r.Cfg.Stats.Stranger, r.Cfg.Stats.Friend, r.Cfg.Stats.Master)
		cfg := r.Cfg
		c.Post(func() {
			a.d.pokeOn.Set(cfg.Enable)
			a.d.pokeBack.Set(cfg.PokeBack)
			a.d.pokeCool.Set(fmt.Sprintf("%d", cfg.CooldownSec))
			a.d.pokeS.Set(strings.Join(cfg.Lines.Stranger, "\n"))
			a.d.pokeF.Set(strings.Join(cfg.Lines.Friend, "\n"))
			a.d.pokeM.Set(strings.Join(cfg.Lines.Master, "\n"))
			a.d.pokeStat.Set(st)
		})
		return nil
	})
	// 主人 QQ / 称呼（失败不影响戳一戳）
	a.goLoad(func() error {
		var q struct {
			Ok bool   `json:"ok"`
			QQ string `json:"qq"`
		}
		if err := a.apiGet("/api/main-qq", &q); err == nil && q.Ok {
			a.ctx.Post(func() { a.d.mainQQ.Set(q.QQ) })
		}
		return nil
	})
	a.goLoad(func() error {
		var n struct {
			Ok   bool   `json:"ok"`
			Name string `json:"name"`
		}
		if err := a.apiGet("/api/master-name", &n); err == nil && n.Ok {
			a.ctx.Post(func() { a.d.mainName.Set(n.Name) })
		}
		return nil
	})
}

func (a *app) saveMainQQ() {
	qq := strings.TrimSpace(a.d.mainQQ.Peek())
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			QQ    string `json:"qq"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/main-qq", map[string]any{"qq": qq}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		a.ctx.Post(func() { a.d.mainQQ.Set(r.QQ) })
		if r.QQ == "" {
			return "已清空主人 QQ", nil
		}
		return "已保存主人 QQ：" + r.QQ, nil
	})
}

func (a *app) saveMainName() {
	name := strings.TrimSpace(a.d.mainName.Peek())
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Name  string `json:"name"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/master-name", map[string]any{"name": name}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		a.ctx.Post(func() { a.d.mainName.Set(r.Name) })
		return "已保存称呼：" + r.Name, nil
	})
}

func (a *app) doSaveInteract() {
	cool := 0
	fmt.Sscanf(strings.TrimSpace(a.d.pokeCool.Peek()), "%d", &cool)
	body := map[string]any{
		"enable":      a.d.pokeOn.Peek(),
		"pokeBack":    a.d.pokeBack.Peek(),
		"cooldownSec": cool,
		"stranger":    a.d.pokeS.Peek(),
		"friend":      a.d.pokeF.Peek(),
		"master":      a.d.pokeM.Peek(),
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/interaction", body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
}
