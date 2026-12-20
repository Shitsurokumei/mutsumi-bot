// 睦子米 手机端 —— MyGo 原生 UI 客户端（不是网页嵌壳）。
//
// 手机连到电脑上跑着的睦子米控制台（6702），用原生界面看状态、启停机器人，
// 重点是 QQ 登录页：
//
//	· 直接把登录二维码画在原生界面上，每 2 秒自动轮询
//	· 「用本机 QQ 一键登录」：把登录链接交给手机 QQ 打开（qqopen 原生模块），
//	  手机上点确认就登好了，不用找第二台设备扫码
//	· 已登录但网关 0 连接时，提供「修复接入」
package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"log"
	"net/http"
	"net/http/cookiejar"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/imagepicker"
	"github.com/egoist/mygo/plugins/preferences"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"mutsumi-mobile/modules/qqopen"
)

const appVersion = "0.6.0"

// ---------------- 状态 ----------------

// snap 是一次轮询拿到的全部状态。字段都是可比较的，直接用普通 Signal。
type snap struct {
	err         string // 连面板本身失败（网络 / 口令）
	gatewayDown bool
	online      bool
	conns       int
	model       string
	groupModel  string
	msgs        int
	msgsPerMin  int

	napcat     bool
	isLogin    bool
	loginPhase string
	qq         int64
	nick       string
	qrURL      string
	autoFixing bool
	repairMsg  string
	qqErr      string
	at         string
}

// 应用背景图：放在所有页面的内容后面，上面盖一层半透明主题底色保证文字可读。
//
//go:embed assets/bg-src.jpg
var bgJPG []byte

func loadBackground() *ui.Bitmap {
	b, err := ui.DecodeBitmap(bgJPG)
	if err != nil {
		return nil
	}
	return b
}

type app struct {
	host    *ui.Signal[string]
	pass    *ui.Signal[string]
	tab     *ui.Signal[int]
	sub     *ui.Signal[string]
	snap    *ui.Signal[snap]
	connErr *ui.Signal[string]
	busy    *ui.Signal[string]
	hasQR   *ui.Signal[bool]
	qr      *ui.Bitmap
	qrPng   []byte // 最近一次的二维码 PNG，保存到相册时用（锁 a.mu）
	ctx     *ui.Context
	bg      *ui.Bitmap
	bgSrc   *ui.Signal[ui.ImageSource] // 当前背景：默认图或从相册选的图
	d       *data
	lanOn   *ui.Signal[bool]
	pwdOld  *ui.Signal[string]
	pwdNew  *ui.Signal[string]

	updVer  *ui.Signal[string]
	updURL  *ui.Signal[string]
	updNote *ui.Signal[string]

	canNet   bool
	started  bool
	mu       sync.Mutex
	base     string
	client   *http.Client
	stop     chan struct{}
	qrStamp  float64
	wasLogin bool
}

func newApp() *app {
	a := &app{
		host:    ui.NewSignal(""),
		pass:    ui.NewSignal(""),
		tab:     ui.NewSignal(0),
		sub:     ui.NewSignal(""),
		snap:    ui.NewSignal(snap{}),
		connErr: ui.NewSignal(""),
		busy:    ui.NewSignal(""),
		hasQR:   ui.NewSignal(false),
		qr:      ui.NewBitmap(image.NewRGBA(image.Rect(0, 0, 1, 1))).Pixelated(),
		bg:      loadBackground(),
		bgSrc:   ui.NewSignal[ui.ImageSource](nil),
		d:       newData(),
		lanOn:   ui.NewSignal(true),
		pwdOld:  ui.NewSignal(""),
		pwdNew:  ui.NewSignal(""),
		updVer:  ui.NewSignal(""),
		updURL:  ui.NewSignal(""),
		updNote: ui.NewSignal("检查更新中…"),
	}
	if a.bg != nil {
		a.bgSrc.Set(a.bg)
	}
	return a
}

var (
	pageStyle = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Padding(14), s.Gap(10))
	cardStyle = s.Of(s.Width(s.Fill), s.Padding(14), s.Background(s.Palette.Surface), s.Radius(14), s.Gap(8))
	h2Style   = s.Of(s.FontSize(17), s.FontWeight(s.Bold))
	bigTitle  = s.Of(s.FontSize(22), s.FontWeight(s.Bold))
	muted     = s.Of(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	good      = s.Of(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(s.Palette.Success))
	scrollCol = s.Of(s.Gap(10), s.Padding(2, 0, 24, 0))
)

// ---------------- 视图 ----------------

func (a *app) view() {
	c := ui.Current()
	a.ctx = c
	if a.canNet && !a.started && a.host.Peek() != "" {
		a.started = true
		a.startSession(c, a.host.Peek(), a.pass.Peek())
	}
	content := func() {
		ui.Column().Style(pageStyle).Children(func() {
			ui.Row().Style(s.Width(s.Fill), s.Gap(10), s.Align(s.Center)).Children(func() {
				ui.Text("睦子米").Style(bigTitle)
				ui.Text(func() string { return a.connLabel() }).Style(muted)
			})
			ui.Tabs(a.tab, "状态", "QQ 登录", "更多", "设置")
			ui.TabPanels(a.tab, a.statusPage, a.qqPage, a.morePage, a.settingsPage)
		})
	}
	// 背景图铺满 + 半透明遮罩（浅色 / 深色主题各自一档），页面内容叠在上面；
	// a.bgSrc 是信号：从相册选新图后会跟着换。
	ui.ZStack().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Image(a.bgSrc).Fit(ui.Cover).Style(s.Width(s.Fill), s.Height(s.Fill))
		ui.Box().Style(s.Width(s.Fill), s.Height(s.Fill), s.Background(s.LightDark(s.RGBA(255, 255, 255, 0.64), s.RGBA(16, 16, 20, 0.74))))
		content()
	})
}

func (a *app) statusPage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("机器人状态").Style(h2Style)
				ui.Text(func() string { return a.statusLine() })
				ui.Text(func() string {
					sn := a.snap.Get()
					if sn.model == "" {
						return "模型：—"
					}
					return "模型：" + sn.model + "　群聊：" + orDash(sn.groupModel)
				}).Style(muted)
				ui.Text(func() string {
					sn := a.snap.Get()
					return fmt.Sprintf("消息 %d 条　最近一分钟 %d 条　更新于 %s", sn.msgs, sn.msgsPerMin, orDash(sn.at))
				}).Style(muted)
			})
			ui.Row().Style(s.Gap(10), s.Width(s.Fill)).Children(func() {
				ui.PrimaryButton("启动机器人").OnClick(func() { a.botAction("start", "正在启动机器人…") })
				ui.Button("停止机器人").OnClick(func() { a.botAction("stop", "正在停止机器人…") })
			})
			ui.Text(a.busy).Style(muted)
		})
	})
}

func (a *app) qqPage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Show(func() bool { return a.snap.Get().isLogin }, func() {
					ui.Text("QQ 已登录").Style(good)
					ui.Text(func() string {
						sn := a.snap.Get()
						if sn.qq == 0 {
							return orDash(sn.nick)
						}
						return fmt.Sprintf("%s（%d）", orDash(sn.nick), sn.qq)
					})
				}, func() {
					ui.Text("用手机 QQ 登录").Style(h2Style)
					ui.Show(a.hasQR, func() {
						ui.Image(a.qr).Fit(ui.Contain).Style(s.Width(250), s.Height(250), s.AlignSelf(s.Center))
					}, func() {
						ui.Text(func() string { return "还没有二维码：" + a.qqOfflineHint() }).Style(muted)
					})
					ui.Text(func() string { return a.qqHint() }).Style(muted)
				})
			})

			// 未登录：保存二维码到相册 + 打开 QQ 扫一扫 / 刷新 / 复制链接
			ui.Show(func() bool { return !a.snap.Get().isLogin }, func() {
				ui.PrimaryButton("保存二维码到相册").OnClick(func() { a.saveQRToAlbum() })
				ui.PrimaryButton("打开手机 QQ 扫一扫").OnClick(func() { a.openQQScan() })
				ui.Row().Style(s.Gap(10), s.Width(s.Fill)).Children(func() {
					ui.Button("刷新二维码").OnClick(func() { a.postAction("正在刷新二维码…", "/api/qq/refresh", nil) })
					ui.Button("复制登录链接").OnClick(func() { a.copyLink() })
				})
			})

			// 已登录但网关 0 连接：修复接入
			ui.Show(func() bool {
				sn := a.snap.Get()
				return sn.isLogin && !sn.online
			}, func() {
				ui.PrimaryButton("修复接入（补写配置并重启 NapCat）").OnClick(func() { a.fixQQ() })
				ui.Text(func() string {
					sn := a.snap.Get()
					if sn.autoFixing {
						return "正在自动修复，稍等十几秒…"
					}
					if sn.repairMsg != "" {
						return "上次修复：" + sn.repairMsg
					}
					return "QQ 已登录，但网关还没接到 NapCat（0 个连接）。点上面按钮，或等它自动修复。"
				}).Style(muted)
			})

			ui.Text(a.busy).Style(muted)
		})
	})
}

func (a *app) settingsPage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("连接电脑上的睦子米").Style(h2Style)
				ui.TextInput(a.host).Placeholder("192.168.1.5:6702 或 100.x.x.x:6702").Label("主机地址")
				ui.TextInput(a.pass).Placeholder("见安装目录 panel-data\\panel-password.txt").Label("控制台口令")
				ui.PrimaryButton("保存并连接").OnClick(func() { a.saveAndConnect() })
				ui.Text(func() string { return a.connErr.Get() }).Style(s.Of(s.FontSize(13), s.TextColor(s.Palette.Danger)))
			})
			ui.Text("手机和电脑连同一 WiFi，或都装了 Tailscale（100.x 地址）；电脑控制台的设置页要打开「允许局域网访问」。").Style(muted)
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("电脑端访问范围").Style(h2Style)
				ui.Text("打开后手机才能连到控制台（重启后仍生效）").Style(muted)
				ui.Switch(a.lanOn, "允许局域网访问")
				ui.Button("应用").OnClick(func() { a.applyLan() })
			})
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("应用背景").Style(h2Style)
				ui.Text("从手机相册选一张图做背景（只存在本机，不上传）").Style(muted)
				ui.Row().Style(s.Gap(8), s.Width(s.Fill)).Children(func() {
					ui.PrimaryButton("从相册选图").OnClick(func() { a.pickBackground() })
					ui.Button("恢复默认背景").OnClick(func() { a.resetBackground() })
				})
			})
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("应用更新").Style(h2Style)
				ui.Text("当前版本 v" + appVersion + "（启动时自动检查 GitHub 更新）").Style(muted)
				ui.Text(func() string { return a.updNote.Get() }).Style(muted)
				ui.Show(func() bool { return a.updURL.Get() != "" }, func() {
					ui.PrimaryButton(func() string { return "下载并安装 v" + a.updVer.Get() }).OnClick(func() { a.openUpdate() })
				})
			})
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("修改控制台口令").Style(h2Style)
				ui.TextInput(a.pwdOld).Password(true).Placeholder("原口令").Label("原口令")
				ui.TextInput(a.pwdNew).Password(true).Placeholder("新口令（至少 6 位）").Label("新口令")
				ui.Button("修改口令").OnClick(func() { a.changePassword() })
			})
		})
	})
}

// ---------------- 文案 ----------------

func orDash(v string) string {
	if strings.TrimSpace(v) == "" {
		return "—"
	}
	return v
}

func (a *app) connLabel() string {
	sn := a.snap.Get()
	switch {
	case sn.err != "":
		return "未连接"
	case sn.at == "":
		return "未连接"
	case sn.gatewayDown:
		return "网关未运行"
	case sn.online:
		return "已接入 QQ"
	default:
		return "已连上控制台"
	}
}

func (a *app) statusLine() string {
	sn := a.snap.Get()
	switch {
	case sn.err != "":
		return "连接失败：" + sn.err
	case sn.gatewayDown:
		return "网关没在运行 —— 点下面「启动机器人」"
	case sn.online:
		return fmt.Sprintf("QQ 已接入（%d 个连接），可以正常收发", sn.conns)
	default:
		return "QQ 还没接入 —— 去「QQ 登录」页"
	}
}

func (a *app) qqHint() string {
	sn := a.snap.Get()
	switch {
	case sn.err != "":
		return "控制台连接断开：" + sn.err
	case sn.qqErr != "":
		return sn.qqErr
	case !sn.napcat:
		return "NapCat 没在运行：先到「状态」页点「启动机器人」"
	}
	switch sn.loginPhase {
	case "waiting_qrcode":
		return "用手机 QQ 扫上面的码；约 2 分钟失效，过期会自动换新码。"
	case "qrcode_scanned":
		return "已扫码，请在手机上点「确认登录」。"
	case "initializing":
		return "正在初始化，马上就好…"
	}
	return "同一部手机：先点「保存二维码到相册」，再点「打开手机 QQ 扫一扫」→ 右上角「相册」选那张图 → 确认登录。有另一台设备的话，直接扫屏幕上的码更快。"
}

func (a *app) qqOfflineHint() string {
	sn := a.snap.Get()
	switch {
	case sn.err != "":
		return "控制台连接断开"
	case !sn.napcat:
		return "NapCat 没在运行，先去「状态」页启动机器人"
	default:
		return "点下面「刷新二维码」试试；刚启动的话等十几秒"
	}
}

// ---------------- 连接与轮询 ----------------

const (
	keyHost = "host"
	keyPass = "password"
	keyBg   = "background"
)

// 从手机相册选一张图做背景（用系统照片选择器，不需要权限）。
func (a *app) pickBackground() {
	c := a.ctx
	a.busy.Set("正在打开相册…")
	go func() {
		paths, err := imagepicker.Pick(context.Background(), imagepicker.Options{Kind: imagepicker.Images, Limit: 1})
		if err != nil {
			c.Post(func() {
				a.busy.Set("")
				c.Toast("打不开相册：" + err.Error())
			})
			return
		}
		if len(paths) == 0 {
			c.Post(func() { a.busy.Set("") })
			return
		}
		p := paths[0]
		data, err := os.ReadFile(p)
		if err != nil {
			c.Post(func() {
				a.busy.Set("")
				c.Toast("读取图片失败：" + err.Error())
			})
			return
		}
		// DecodeImage 会建 GPU 位图，回主线程做
		c.Post(func() {
			defer a.busy.Set("")
			src, err := ui.DecodeImage(data)
			if err != nil {
				c.Toast("这张图解不开（换一张 JPG / PNG 试试）")
				return
			}
			a.bgSrc.Set(src)
			_ = preferences.Set(keyBg, p)
			c.Toast("已换成相册里的这张图")
		})
	}()
}

// 恢复默认背景（内置的那张插画）。
func (a *app) resetBackground() {
	_ = preferences.Delete(keyBg)
	if a.bg != nil {
		a.bgSrc.Set(a.bg)
	}
	a.ctx.Toast("已恢复默认背景")
}

func normalizeBase(h string) string {
	h = strings.TrimSpace(h)
	h = strings.TrimPrefix(h, "http://")
	h = strings.TrimPrefix(h, "https://")
	h = strings.TrimRight(h, "/")
	hostPart := h
	if i := strings.Index(h, "/"); i >= 0 {
		hostPart = h[:i]
	}
	if !strings.Contains(hostPart, ":") {
		h = hostPart + ":6702" + h[len(hostPart):]
	}
	return "http://" + h
}

func (a *app) loadPrefs() {
	var h, p string
	if preferences.Get(keyHost, &h) {
		a.host.Set(h)
	}
	if preferences.Get(keyPass, &p) {
		a.pass.Set(p)
	}
	// 背景：用过相册选图就恢复它，图片还在才用，否则保持默认图
	var bp string
	if preferences.Get(keyBg, &bp) && bp != "" {
		if data, err := os.ReadFile(bp); err == nil {
			if src, err := ui.DecodeImage(data); err == nil {
				a.bgSrc.Set(src)
			}
		}
	}
}

func (a *app) saveAndConnect() {
	h := strings.TrimSpace(a.host.Peek())
	p := a.pass.Peek()
	if h == "" {
		a.connErr.Set("先填主机地址")
		return
	}
	_ = preferences.Set(keyHost, h)
	_ = preferences.Set(keyPass, p)
	a.connErr.Set("正在连接…")
	if a.ctx != nil {
		a.startSession(a.ctx, h, p)
	}
}

func (a *app) startSession(c *ui.Context, host, pass string) {
	a.mu.Lock()
	if a.stop != nil {
		close(a.stop)
	}
	stop := make(chan struct{})
	a.stop = stop
	a.mu.Unlock()

	go func() {
		base, cl, err := loginSession(host, pass)
		if err != nil {
			c.Post(func() {
				a.connErr.Set(err.Error())
				a.snap.Set(snap{err: err.Error()})
				a.hasQR.Set(false)
			})
			return
		}
		a.mu.Lock()
		a.base, a.client = base, cl
		a.mu.Unlock()
		c.Post(func() { a.connErr.Set("") })
		a.pollLoop(c, stop, base, cl)
	}()
}

func (a *app) pollLoop(c *ui.Context, stop chan struct{}, base string, cl *http.Client) {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		a.pollOnce(c, base, cl)
		select {
		case <-stop:
			return
		case <-tick.C:
		}
	}
}

type statusResp struct {
	Ok     bool `json:"ok"`
	Status struct {
		GatewayDown  bool   `json:"gatewayDown"`
		GatewayError string `json:"gatewayError"`
		Online       bool   `json:"online"`
		Conns        int    `json:"conns"`
		Model        string `json:"model"`
		GroupModel   string `json:"groupModel"`
		Msgs         int    `json:"msgs"`
		MsgsPerMin   int    `json:"msgsPerMin"`
	} `json:"status"`
}

type qqStateResp struct {
	Ok    bool   `json:"ok"`
	Error string `json:"error"`
	State struct {
		Online     bool    `json:"online"`
		Conns      int     `json:"conns"`
		Napcat     bool    `json:"napcat"`
		IsLogin    bool    `json:"isLogin"`
		LoginPhase string  `json:"loginPhase"`
		QRURL      string  `json:"qrUrl"`
		QrFileTs   float64 `json:"qrFileTs"`
		QQ         int64   `json:"qq"`
		Nick       string  `json:"nick"`
		Error      string  `json:"error"`
		AutoFixing bool    `json:"autoFixing"`
		RepairMsg  string  `json:"repairMsg"`
	} `json:"state"`
}

func (a *app) pollOnce(c *ui.Context, base string, cl *http.Client) {
	sn := snap{at: time.Now().Format("15:04:05")}

	var st statusResp
	if err := getJSON(cl, base+"/api/status", &st); err != nil {
		sn.err = friendlyErr(err)
		c.Post(func() {
			a.snap.Set(sn)
			a.hasQR.Set(false)
		})
		return
	}
	sn.gatewayDown = st.Status.GatewayDown
	sn.online = st.Status.Online
	sn.conns = st.Status.Conns
	sn.model = st.Status.Model
	sn.groupModel = st.Status.GroupModel
	sn.msgs = st.Status.Msgs
	sn.msgsPerMin = st.Status.MsgsPerMin

	var qr qqStateResp
	if err := getJSON(cl, base+"/api/qq/state", &qr); err != nil {
		if errors.Is(err, errUnauthorized) {
			sn.err = "口令失效，请去「设置」重新连接"
		} else {
			sn.qqErr = friendlyErr(err)
		}
	} else if qr.Ok {
		s := qr.State
		sn.napcat, sn.isLogin, sn.loginPhase = s.Napcat, s.IsLogin, s.LoginPhase
		sn.qq, sn.nick, sn.qrURL = s.QQ, s.Nick, s.QRURL
		sn.autoFixing, sn.repairMsg, sn.qqErr = s.AutoFixing, s.RepairMsg, s.Error
	} else {
		sn.qqErr = qr.Error
	}

	// 二维码：文件时间戳变了才重新拉图
	if qr.Ok && !qr.State.IsLogin && qr.State.QrFileTs > 0 && qr.State.QrFileTs != a.qrStamp {
		u := fmt.Sprintf("%s/api/qq/qr.png?t=%d", base, int64(qr.State.QrFileTs*1000))
		if b, err := getBytes(cl, u); err == nil && len(b) > 0 {
			if img, err := png.Decode(bytes.NewReader(b)); err == nil {
				a.qrStamp = qr.State.QrFileTs
				a.mu.Lock()
				a.qrPng = b
				a.mu.Unlock()
				c.Post(func() {
					a.qr.Update(img)
					a.hasQR.Set(true)
				})
			}
		}
	}
	if qr.Ok && qr.State.IsLogin && a.qrStamp != 0 {
		a.qrStamp = 0
		c.Post(func() { a.hasQR.Set(false) })
	}

	// 登录成功 / 掉线：给一下震动和提示
	if sn.isLogin && !a.wasLogin {
		a.wasLogin = true
		name := sn.nick
		if name == "" {
			name = "QQ"
		}
		c.Post(func() {
			mygo.Haptics.Success()
			c.Toast("登录成功：" + name)
		})
	} else if !sn.isLogin {
		a.wasLogin = false
	}

	c.Post(func() { a.snap.Set(sn) })
}

func (a *app) postAction(busy, path string, body any) {
	c := a.ctx
	a.mu.Lock()
	cl, base := a.client, a.base
	a.mu.Unlock()
	if cl == nil || base == "" {
		c.Toast("还没连上电脑上的睦子米，先去「设置」")
		return
	}
	if busy != "" {
		a.busy.Set(busy)
	}
	go func() {
		err := postJSON(cl, base+path, body, nil)
		c.Post(func() {
			a.busy.Set("")
			if err != nil {
				c.Toast("失败：" + friendlyErr(err))
			} else if busy != "" {
				c.Toast("好的")
			}
		})
		a.pollOnce(c, base, cl)
	}()
}

func (a *app) botAction(op, busy string) {
	a.postAction(busy, "/api/action/bot", map[string]string{"op": op})
}

func (a *app) fixQQ() {
	c := a.ctx
	a.mu.Lock()
	cl, base := a.client, a.base
	a.mu.Unlock()
	if cl == nil || base == "" {
		c.Toast("还没连上电脑上的睦子米，先去「设置」")
		return
	}
	a.busy.Set("正在补写接入配置并重启 NapCat（约 15~20 秒）…")
	go func() {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Msg string `json:"msg"`
			} `json:"data"`
			Error string `json:"error"`
		}
		err := postJSON(cl, base+"/api/qq/fix", nil, &r)
		c.Post(func() {
			a.busy.Set("")
			switch {
			case err != nil:
				c.Toast("修复失败：" + friendlyErr(err))
			case r.Ok:
				c.Toast(r.Data.Msg)
			case r.Error != "":
				c.Toast(r.Error)
			default:
				c.Toast("修复请求已发送")
			}
		})
		a.pollOnce(c, base, cl)
	}()
}

// 保存二维码到相册：同一部手机登录时，QQ 扫一扫可以从相册选图。
func (a *app) saveQRToAlbum() {
	c := a.ctx
	a.mu.Lock()
	pngBytes := append([]byte(nil), a.qrPng...)
	a.mu.Unlock()
	if len(pngBytes) == 0 {
		c.Toast("还没有二维码，先点「刷新二维码」")
		return
	}
	qq, err := qqopen.NewQQ()
	if err != nil {
		c.Toast("这台设备不支持保存到相册")
		return
	}
	// NapCat 的二维码只有 147px，直接存相册可能扫不动；先用最近邻放大 4 倍（保持边缘锐利）。
	toSave := pngBytes
	if img, err := png.Decode(bytes.NewReader(pngBytes)); err == nil {
		var buf bytes.Buffer
		if err := png.Encode(&buf, upscaleNearest(img, 4)); err == nil {
			toSave = buf.Bytes()
		}
	}
	name := fmt.Sprintf("mutsumi-qr-%s.png", time.Now().Format("150405"))
	if _, err := qq.SaveImage(name, toSave); err != nil {
		c.Toast("保存失败：" + err.Error())
		return
	}
	mygo.Haptics.Success()
	c.Toast("已保存到相册（图片/Mutsumi）。现在点「打开手机 QQ 扫一扫」，在 QQ 右上角选「相册」里的这张图")
}

// upscaleNearest 用最近邻把图片放大 f 倍：二维码放大后边缘依旧锐利。
func upscaleNearest(img image.Image, f int) *image.RGBA {
	b := img.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, b.Dx()*f, b.Dy()*f))
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			c := img.At(b.Min.X+x, b.Min.Y+y)
			for dy := 0; dy < f; dy++ {
				for dx := 0; dx < f; dx++ {
					dst.Set(x*f+dx, y*f+dy, c)
				}
			}
		}
	}
	return dst
}

// 打开手机 QQ 的扫一扫（装了就跳 QQ，没装会报错提示）。
func (a *app) openQQScan() {
	c := a.ctx
	qq, err := qqopen.NewQQ()
	if err != nil {
		c.Toast("这台设备上没有手机 QQ")
		return
	}
	if err := qq.OpenScanner(); err != nil {
		c.Toast("打不开 QQ：" + err.Error())
	}
}

func (a *app) copyLink() {
	c := a.ctx
	url := a.snap.Peek().qrURL
	if url == "" {
		c.Toast("还没有登录链接，先点「刷新二维码」")
		return
	}
	c.Clipboard().SetText(url)
	c.Toast("登录链接已复制，在手机 QQ 里粘贴打开即可")
}

// ---------------- HTTP ----------------

var errUnauthorized = errors.New("unauthorized")

func friendlyErr(err error) string {
	switch {
	case errors.Is(err, errUnauthorized):
		return "口令不对或登录已过期"
	case strings.Contains(err.Error(), "refused"):
		return "电脑上的控制台没开（6702 连不上）"
	case strings.Contains(err.Error(), "timeout"), strings.Contains(err.Error(), "deadline"):
		return "连接超时（手机和电脑在同一网络吗？）"
	case strings.Contains(err.Error(), "no such host"):
		return "地址解析不了，检查主机地址"
	}
	return err.Error()
}

func (a *app) apiGet(path string, out any) error {
	cl, base := a.conn()
	if cl == nil || base == "" {
		return errNotConnected
	}
	return getJSON(cl, base+path, out)
}

func (a *app) apiPost(path string, body any, out any) error {
	cl, base := a.conn()
	if cl == nil || base == "" {
		return errNotConnected
	}
	return postJSON(cl, base+path, body, out)
}

var errNotConnected = errors.New("还没连上电脑上的睦子米，先去「设置」")

func (a *app) conn() (*http.Client, string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.client, a.base
}

// 电脑端控制台的访问范围（允许局域网访问）。
func (a *app) applyLan() {
	on := a.lanOn.Peek()
	a.runAsync("正在应用…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/panel/lan", map[string]any{"allowLan": on}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		if on {
			return "已允许局域网访问", nil
		}
		return "已改为仅本机访问（手机将连不上）", nil
	})
}

func (a *app) changePassword() {
	old := a.pwdOld.Peek()
	pw := strings.TrimSpace(a.pwdNew.Peek())
	if len(pw) < 6 {
		a.ctx.Toast("新口令至少 6 位")
		return
	}
	a.runAsync("修改中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/password", map[string]any{"old": old, "new": pw}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "口令已修改，记得同步更新本机保存的口令", nil
	})
	a.ctx.Post(func() { a.pwdOld.Set(""); a.pwdNew.Set("") })
}

func loginSession(host, pass string) (string, *http.Client, error) {
	base := normalizeBase(host)
	jar, _ := cookiejar.New(nil)
	cl := &http.Client{Jar: jar, Timeout: 12 * time.Second}
	body := strings.NewReader(fmt.Sprintf(`{"password":%q}`, pass))
	req, err := http.NewRequest("POST", base+"/api/login", body)
	if err != nil {
		return "", nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := cl.Do(req)
	if err != nil {
		return "", nil, fmt.Errorf("%s 连不上：%v", base, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	var r struct {
		Ok    bool   `json:"ok"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(b, &r)
	if resp.StatusCode != 200 || !r.Ok {
		if r.Error != "" {
			return "", nil, errors.New(r.Error)
		}
		return "", nil, fmt.Errorf("登录失败（HTTP %d）", resp.StatusCode)
	}
	return base, cl, nil
}

func getJSON(cl *http.Client, u string, out any) error {
	b, err := getBytes(cl, u)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, out)
}

func getBytes(cl *http.Client, u string) ([]byte, error) {
	resp, err := cl.Get(u)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 {
		return nil, errUnauthorized
	}
	if resp.StatusCode == 404 {
		return nil, errors.New("还没有二维码")
	}
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 8<<20))
}

func postJSON(cl *http.Client, u string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest("POST", u, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := cl.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == 401 {
		return errUnauthorized
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if out != nil {
		return json.Unmarshal(b, out)
	}
	return nil
}

func main() {
	a := newApp()
	mygo.App.WhenReady(func() {
		a.canNet = true
		a.loadPrefs()
		go a.checkUpdate()
		mygo.NewWindow(mygo.WindowOptions{
			Title:     "睦子米",
			Width:     420,
			Height:    760,
			MinWidth:  320,
			MinHeight: 480,
			StateKey:  "main",
			Content:   ui.View(a.view),
		})
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}


// ---------------- 自动更新（GitHub Releases：mobile-vX.Y.Z） ----------------
type ghAsset struct {
	Name string `json:"name"`
	URL  string `json:"browser_download_url"`
}
type ghRelease struct {
	Tag        string    `json:"tag_name"`
	Draft      bool      `json:"draft"`
	Prerelease bool      `json:"prerelease"`
	Body       string    `json:"body"`
	Assets     []ghAsset `json:"assets"`
}

func parseVer(v string) [3]int {
	var out [3]int
	parts := strings.Split(strings.TrimPrefix(v, "v"), ".")
	for i := 0; i < len(parts) && i < 3; i++ {
		n := 0
		for _, c := range parts[i] {
			if c < '0' || c > '9' { break }
			n = n*10 + int(c-'0')
		}
		out[i] = n
	}
	return out
}
func verCmp(a, b [3]int) int {
	for i := 0; i < 3; i++ {
		if a[i] != b[i] { if a[i] > b[i] { return 1 }; return -1 }
	}
	return 0
}

func (a *app) checkUpdate() {
	cl := &http.Client{Timeout: 12 * time.Second}
	req, err := http.NewRequest("GET", "https://api.github.com/repos/Shitsurokumei/mutsumi-bot/releases?per_page=40", nil)
	if err != nil { a.updNote.Set("检查更新失败"); return }
	req.Header.Set("User-Agent", "mutsumi-mobile")
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := cl.Do(req)
	if err != nil { a.updNote.Set("检查更新失败（网络不可用）"); return }
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode != 200 { a.updNote.Set(fmt.Sprintf("检查更新失败（HTTP %d）", resp.StatusCode)); return }
	var rels []ghRelease
	if err := json.Unmarshal(body, &rels); err != nil { a.updNote.Set("检查更新失败（返回格式异常）"); return }
	cur := parseVer(appVersion)
	bestVer := cur
	var best *ghRelease
	var bestURL string
	for i := range rels {
		r := &rels[i]
		if r.Draft || r.Prerelease || !strings.HasPrefix(r.Tag, "mobile-v") { continue }
		v := parseVer(strings.TrimPrefix(r.Tag, "mobile-v"))
		if verCmp(v, bestVer) <= 0 { continue }
		for _, as := range r.Assets {
			if strings.HasSuffix(strings.ToLower(as.Name), ".apk") {
				bestVer = v; best = r; bestURL = as.URL; break
			}
		}
	}
	if best == nil || bestURL == "" {
		a.updNote.Set("已是最新版本 v" + appVersion)
		a.updURL.Set("")
		return
	}
	ver := strings.TrimPrefix(best.Tag, "mobile-v")
	note := strings.TrimSpace(best.Body)
	if len(note) > 160 { note = note[:160] + "…" }
	msg := "发现新版本 v" + ver + "（当前 v" + appVersion + "）"
	if note != "" { msg += "：" + strings.ReplaceAll(note, "\n", " ") }
	a.updVer.Set(ver)
	a.updURL.Set(bestURL)
	a.updNote.Set(msg)
}

func (a *app) openUpdate() {
	u := a.updURL.Peek()
	if u == "" { return }
	qq, err := qqopen.NewQQ()
	if err == nil {
		if err := qq.OpenURL(u); err == nil { return }
	}
	a.ctx.Clipboard().SetText(u)
	a.ctx.Toast("已复制下载链接，请在浏览器打开")
}
