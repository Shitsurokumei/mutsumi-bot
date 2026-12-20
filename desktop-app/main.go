// 睦子米 电脑端 —— MyGo 原生 UI 客户端（不是网页嵌壳，不依赖浏览器）。
//
// 启动后连接本机睦子米控制台（127.0.0.1:6702），用原生界面看状态、启停机器人、
// QQ 登录二维码、TTS 试听/模型切换、记忆/插件/设置等。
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
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
	"github.com/egoist/mygo/plugins/updater"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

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

// 与原网页控制台相同的背景图：侧栏 side.jpg，概览 overview.jpg，其它页 other.jpg
//
//go:embed assets/bg-overview.jpg
var bgOverviewJPG []byte

//go:embed assets/bg-other.jpg
var bgOtherJPG []byte

//go:embed assets/bg-side.jpg
var bgSideJPG []byte

func decodeBG(b []byte) *ui.Bitmap {
	bm, err := ui.DecodeBitmap(b)
	if err != nil {
		return nil
	}
	return bm
}

// 应用图标（系统托盘用）
//
//go:embed resources/icon.png
var iconPNG []byte

const appVersion = "1.0.8"

var appTray *mygo.Tray

// ghFallbackTransport 给自动更新加镜像回退：本机直连 github.com / release-assets 常超时，
// 直连失败时改走 gh-proxy.com / ghproxy.net 拉取同一 URL，让更新检查与下载能跑通。
type ghFallbackTransport struct {
	base *http.Transport
}

var ghUpdateMirrors = []string{"https://gh-proxy.com/", "https://ghproxy.net/", "https://ghfast.top/"}

func newGHFallbackTransport() *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = 15 * time.Second
	return t
}

// cancelOnClose 在响应体关闭时释放该次请求的 context 超时。
type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelOnClose) Close() error { c.cancel(); return c.ReadCloser.Close() }

func isMirrorHost(host string) bool {
	for _, m := range ghUpdateMirrors {
		if u, err := url.Parse(m); err == nil && u.Hostname() == host {
			return true
		}
	}
	return host == "ghfast.top" || host == "mirror.ghproxy.com"
}

func (t *ghFallbackTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	host := strings.ToLower(req.URL.Hostname())
	if isMirrorHost(host) || (host != "github.com" && host != "release-assets.githubusercontent.com" && host != "objects.githubusercontent.com") {
		return t.base.RoundTrip(req)
	}
	// 1) 直连，自己手动跟随最多 3 次重定向；响应头超时由 Transport.ResponseHeaderTimeout 控制，
	//    响应体不设总超时（大文件下载慢是正常的，停滞由 mygo 自己的 stall 超时管）
	var directErr error
	cur := req.Clone(req.Context())
	for hop := 0; hop < 4; hop++ {
		r2 := cur.Clone(req.Context())
		resp, err := t.base.RoundTrip(r2)
		if err != nil {
			directErr = err
			break
		}
		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			loc := resp.Header.Get("Location")
			resp.Body.Close()
			nu, perr := cur.URL.Parse(loc)
			if loc == "" || perr != nil {
				directErr = fmt.Errorf("bad redirect")
				break
			}
			cur = req.Clone(req.Context())
			cur.URL = nu
			cur.Host = nu.Host
			continue
		}
		if resp.StatusCode >= 500 {
			resp.Body.Close()
			directErr = fmt.Errorf("HTTP %d", resp.StatusCode)
			break
		}
		return resp, nil
	}
	// 2) 直连失败：只对原始 github.com URL 走镜像（release-assets 的签名地址无法镜像）
	if strings.ToLower(req.URL.Hostname()) != "github.com" {
		return nil, directErr
	}
	for _, pre := range ghUpdateMirrors {
		u, err := url.Parse(pre + req.URL.String())
		if err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(req.Context(), 5*time.Minute)
		mreq := req.Clone(ctx)
		mreq.URL = u
		mreq.Host = u.Host
		resp, err := t.base.RoundTrip(mreq)
		if err != nil {
			cancel()
			continue
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			resp.Body = &cancelOnClose{ReadCloser: resp.Body, cancel: cancel}
			return resp, nil
		}
		resp.Body.Close()
		cancel()
	}
	if directErr == nil {
		directErr = fmt.Errorf("all update mirrors failed")
	}
	return nil, directErr
}

func loadBackground() *ui.Bitmap {
	b, err := ui.DecodeBitmap(bgJPG)
	if err != nil {
		return nil
	}
	return b
}

type app struct {
	host       *ui.Signal[string]
	pass       *ui.Signal[string]
	tab        *ui.Signal[int]
	sub        *ui.Signal[string]
	page       *ui.Signal[string]
	snap       *ui.Signal[snap]
	connErr    *ui.Signal[string]
	busy       *ui.Signal[string]
	hasQR      *ui.Signal[bool]
	qr         *ui.Bitmap
	qrPng      []byte // 最近一次的二维码 PNG，保存到相册时用（锁 a.mu）
	ctx        *ui.Context
	bg         *ui.Bitmap
	bgOverview *ui.Bitmap
	bgOther    *ui.Bitmap
	bgSide     *ui.Bitmap
	bgSrc      *ui.Signal[ui.ImageSource] // 当前背景：默认图或从相册选的图
	d          *data
	lanOn      *ui.Signal[bool]
	pwdOld     *ui.Signal[string]
	pwdNew     *ui.Signal[string]

	canNet   bool
	started  bool
	mu       sync.Mutex
	base     string
	client   *http.Client
	stop     chan struct{}
	qrStamp  float64
	wasLogin bool
	autoGot  bool
}

func newApp() *app {
	a := &app{
		host:       ui.NewSignal(""),
		pass:       ui.NewSignal(""),
		tab:        ui.NewSignal(0),
		sub:        ui.NewSignal(""),
		page:       ui.NewSignal("overview"),
		snap:       ui.NewSignal(snap{}),
		connErr:    ui.NewSignal(""),
		busy:       ui.NewSignal(""),
		hasQR:      ui.NewSignal(false),
		qr:         ui.NewBitmap(image.NewRGBA(image.Rect(0, 0, 1, 1))).Pixelated(),
		bg:         loadBackground(),
		bgOverview: decodeBG(bgOverviewJPG),
		bgOther:    decodeBG(bgOtherJPG),
		bgSide:     decodeBG(bgSideJPG),
		bgSrc:      ui.NewSignal[ui.ImageSource](nil),
		d:          newData(),
		lanOn:      ui.NewSignal(true),
		pwdOld:     ui.NewSignal(""),
		pwdNew:     ui.NewSignal(""),
	}
	if a.bg != nil {
		a.bgSrc.Set(a.bg)
	}
	return a
}

var (
	pageStyle = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Gap(0))
	// 对齐原网页面板：半透明白色玻璃卡片 + 16 圆角 + 细边框
	cardStyle = s.Of(s.Width(s.Fill), s.Padding(16, 18), s.Background(s.LightDark(s.RGBA(255, 255, 255, 0.32), s.RGBA(28, 30, 38, 0.62))), s.Radius(16), s.Gap(10), s.BorderWidth(1), s.BorderColor(s.LightDark(s.RGBA(255, 255, 255, 0.62), s.RGBA(255, 255, 255, 0.1))))
	h2Style   = s.Of(s.FontSize(15), s.FontWeight(s.Bold))
	bigTitle  = s.Of(s.FontSize(18), s.FontWeight(s.Bold))
	muted     = s.Of(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
	good      = s.Of(s.FontSize(16), s.FontWeight(s.Bold), s.TextColor(s.Palette.Success))
	scrollCol = s.Of(s.Gap(12), s.Padding(0, 0, 24, 0))
	// 侧边栏 / 顶部标题栏
	sideStyle      = s.Of(s.Width(214), s.Height(s.Fill), s.Padding(14, 12), s.Gap(6))
	sideOverlay    = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Background(s.LightDark(s.RGBA(255, 255, 255, 0.72), s.RGBA(22, 24, 31, 0.88))))
	mainOverlay    = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Background(s.LightDark(s.RGBA(248, 250, 253, 0.54), s.RGBA(16, 16, 20, 0.84))))
	brandStyle     = s.Of(s.FontSize(15), s.FontWeight(s.Bold))
	navGroupStyle  = s.Of(s.FontSize(11), s.FontWeight(s.Bold), s.TextColor(s.Palette.TextMuted), s.Padding(10, 4, 4, 4))
	navItemStyle   = s.Of(s.Width(s.Fill), s.Padding(8, 11), s.Radius(11), s.Background(s.LightDark(s.RGBA(255, 255, 255, 0.36), s.RGBA(255, 255, 255, 0.05))))
	navItemActive  = s.Of(s.Background(s.LightDark(s.RGBA(255, 255, 255, 1), s.RGBA(255, 255, 255, 0.14))), s.BorderWidth(1), s.BorderColor(s.LightDark(s.RGBA(107, 138, 253, 0.35), s.RGBA(107, 138, 253, 0.5))))
	navTxt         = s.Of(s.FontSize(13), s.TextColor(s.Palette.Text))
	navTxtActive   = s.Of(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(s.LightDark(s.RGBA(107, 138, 253, 1), s.RGBA(150, 176, 255, 1))))
	topbarStyle    = s.Of(s.Width(s.Fill), s.Padding(16, 2, 10, 2), s.Gap(12), s.Align(s.Center))
	pageTitleStyle = s.Of(s.FontSize(17), s.FontWeight(s.Bold))
)

// ---------------- 视图 ----------------

func (a *app) view() {
	c := ui.Current()
	a.ctx = c
	if a.canNet && !a.started && a.host.Peek() != "" {
		a.started = true
		a.startSession(c, a.host.Peek(), a.pass.Peek())
	}
	ui.ZStack().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		// 背景图与原控制台一致：概览用 overview.jpg，其它页用 other.jpg（fill 铺满）
		ui.Dynamic(func() {
			var bm *ui.Bitmap
			if a.page.Get() == "overview" {
				bm = a.bgOverview
			} else {
				bm = a.bgOther
			}
			if bm != nil {
				ui.Image(bm).Fit(ui.Cover).Style(s.Width(s.Fill), s.Height(s.Fill))
			}
		})
		ui.Row().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
			// ---- 左侧导航栏：side.jpg + 白色渐变遮罩，叠分组导航 ----
			ui.ZStack().Style(s.Width(214), s.Height(s.Fill)).Children(func() {
				if a.bgSide != nil {
					ui.Image(a.bgSide).Fit(ui.Cover).Style(s.Width(s.Fill), s.Height(s.Fill))
				}
				ui.Box().Style(sideOverlay)
				ui.Column().Style(sideStyle).Children(func() {
					ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center), s.Padding(2, 6, 10, 6)).Children(func() {
						ui.Text("睦子米 · 控制台").Style(brandStyle)
						ui.Show(func() bool {
							sn := a.snap.Get()
							return sn.at != "" && sn.err == ""
						}, func() {
							ui.Text("● 已连接").Style(s.Of(s.FontSize(11), s.TextColor(s.Palette.Success)))
						}, func() {
							ui.Text("○ 未连接").Style(s.Of(s.FontSize(11), s.TextColor(s.Palette.Danger)))
						})
					})
					ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
						ui.Column().Style(s.Width(s.Fill), s.Gap(3)).Children(func() {
							for _, grp := range panelNav {
								if grp.Label != "" {
									ui.Text(grp.Label).Style(navGroupStyle)
								}
								for _, it := range grp.Items {
									key, title := it.Key, it.Title
									ui.Dynamic(func() {
										active := a.page.Get() == key
										st := navItemStyle
										txt := navTxt
										if active {
											st = s.Of(navItemStyle, navItemActive)
											txt = navTxtActive
										}
										ui.Box().Style(st).OnClick(func() { a.goPage(key) }).Children(func() {
											ui.Text(title).Style(txt)
										})
									})
								}
							}
						})
					})
					ui.Text("v" + appVersion).Style(s.Of(s.FontSize(11), s.TextColor(s.Palette.TextMuted)))
				})
			})
			// ---- 右侧主区域：右侧渐变遮罩 + 顶部标题栏 + 当前页面 ----
			ui.ZStack().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
				ui.Box().Style(mainOverlay)
				ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Padding(0, 22, 12, 0)).Children(func() {
					ui.Row().Style(topbarStyle).Children(func() {
						ui.Text(func() string { return panelPageTitles[a.page.Get()] }).Style(s.Of(pageTitleStyle, s.NoWrap(true), s.Shrink(0)))
						ui.Box().Style(s.Grow(1))
						ui.Text(func() string { return a.connLabel() + " · 更新于 " + orDash(a.snap.Get().at) }).Style(s.Of(muted, s.NoWrap(true), s.Shrink(0)))
					})
					ui.Dynamic(func() { a.renderPage(a.page.Get()) })
				})
			})
		})
	})
}

func (a *app) statusPage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("机器人").Style(h2Style)
				ui.Text("控制台是独立进程，停止后仍能在这里启动").Style(muted)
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
			ui.Row().Style(s.Gap(10), s.Width(s.Fill), s.Wrap(true)).Children(func() {
				ui.PrimaryButton("启动机器人").OnClick(func() { a.botAction("start", "正在启动机器人…") })
				ui.Button("停止机器人").OnClick(func() { a.botAction("stop", "正在停止机器人…") })
				ui.Button("整理记忆").OnClick(func() { a.maintAction("ingest", "", "正在整理记忆…") })
			})
			ui.Text("启动会依次拉起 网关 / 记录器 / NapCat / TTS / ASR / 看门狗；停止会全部关掉（控制台保持运行）。").Style(muted)
			ui.Text(a.busy).Style(muted)
		})
	})
}

func (a *app) qqPage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("QQ 连接").Style(h2Style)
				ui.Text("NapCat 关了或 QQ 掉线时，这里出二维码，不用去看黑窗口").Style(muted)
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

			// 未登录：保存二维码图片 + 打开 QQ 扫一扫 / 刷新 / 复制链接
			ui.Show(func() bool { return !a.snap.Get().isLogin }, func() {
				ui.PrimaryButton("保存二维码到相册").OnClick(func() { a.saveQRToAlbum() })
				ui.PrimaryButton("在浏览器打开登录链接").OnClick(func() { a.openQQScan() })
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

			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("NapCat 日志").Style(h2Style)
				ui.Text("QQ 协议端输出（logs\\napcat.out.log 最近几十行）").Style(muted)
				ui.Button("刷新").OnClick(func() { a.loadQQLog() })
				ui.Dynamic(func() {
					lines := a.d.qqLog.Get()
					if len(lines) == 0 {
						ui.Text("（还没有输出。启动一次 NapCat 后这里就能看到它的日志。）").Style(muted)
						return
					}
					ui.Text(strings.Join(lines, "\n")).Style(monoTxt)
				})
			})
			ui.Text(a.busy).Style(muted)
		})
	})
}

func (a *app) settingsPage() {
	ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Column().Style(scrollCol).Children(func() {
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("连接睦子米控制台").Style(h2Style)
				ui.TextInput(a.host).Placeholder("127.0.0.1:6702").Label("主机地址")
				ui.TextInput(a.pass).Placeholder("见安装目录 panel-data\\panel-password.txt").Label("控制台口令")
				ui.PrimaryButton("保存并连接").OnClick(func() { a.saveAndConnect() })
				ui.Text(func() string { return a.connErr.Get() }).Style(s.Of(s.FontSize(13), s.TextColor(s.Palette.Danger)))
			})
			ui.Text("本机使用保持 127.0.0.1:6702 即可；桌面版会自动读取安装目录下的控制台口令。").Style(muted)
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("电脑端访问范围").Style(h2Style)
				ui.Text("打开后手机才能连到控制台（重启后仍生效）").Style(muted)
				ui.Switch(a.lanOn, "允许局域网访问")
				ui.Button("应用").OnClick(func() { a.applyLan() })
			})
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("应用背景").Style(h2Style)
				ui.Text("桌面版使用内置插画背景").Style(muted)
				ui.Row().Style(s.Gap(8), s.Width(s.Fill)).Children(func() {
					ui.PrimaryButton("内置背景").OnClick(func() { a.pickBackground() })
					ui.Button("恢复默认背景").OnClick(func() { a.resetBackground() })
				})
			})
			ui.Box().Style(cardStyle).Children(func() {
				ui.Text("修改控制台口令").Style(h2Style)
				ui.TextInput(a.pwdOld).Password(true).Placeholder("原口令").Label("原口令")
				ui.TextInput(a.pwdNew).Password(true).Placeholder("新口令（至少 6 位）").Label("新口令")
				ui.Button("修改口令").OnClick(func() { a.changePassword() })
			})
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
	return "用手机 QQ 直接扫窗口里的二维码即可；也可以点「保存二维码图片」或「在浏览器打开登录链接」。"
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

// 桌面版不支持从手机相册选背景，保留函数避免引用报错。
func (a *app) pickBackground() {
	if a.ctx != nil {
		a.ctx.Toast("桌面版使用内置背景")
	}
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
	if preferences.Get(keyHost, &h) && strings.TrimSpace(h) != "" {
		a.host.Set(h)
	} else {
		a.host.Set("127.0.0.1:6702")
	}
	if preferences.Get(keyPass, &p) && strings.TrimSpace(p) != "" {
		a.pass.Set(p)
	} else if pw := localPanelPassword(); pw != "" {
		a.pass.Set(pw)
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
	if !a.autoGot {
		a.autoGot = true
		go a.loadAutoStart()
	}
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

// 保存二维码图片到「图片\\Mutsumi」。
func (a *app) saveQRToAlbum() {
	c := a.ctx
	a.mu.Lock()
	pngBytes := append([]byte(nil), a.qrPng...)
	a.mu.Unlock()
	if len(pngBytes) == 0 {
		c.Toast("还没有二维码，先点「刷新二维码」")
		return
	}
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, "Pictures", "Mutsumi")
	_ = os.MkdirAll(dir, 0o755)
	path := filepath.Join(dir, fmt.Sprintf("mutsumi-qr-%s.png", time.Now().Format("150405")))
	if err := os.WriteFile(path, pngBytes, 0o644); err != nil {
		c.Toast("保存失败：" + err.Error())
		return
	}
	_ = exec.Command("explorer.exe", "/select,", path).Start()
	c.Toast("二维码已保存：" + path)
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

// 打开 QQ 登录链接（桌面版用默认浏览器打开）。
func (a *app) openQQScan() {
	c := a.ctx
	u := a.snap.Peek().qrURL
	if u == "" {
		c.Toast("还没有登录链接，先点「刷新二维码」")
		return
	}
	if err := exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start(); err != nil {
		c.Toast("打不开浏览器：" + err.Error())
		return
	}
	c.Toast("已在浏览器打开登录链接")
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

// panelPort 读取安装目录 panel-data/panel-port.txt（默认 6702）
func panelPort() int {
	exe, err := os.Executable()
	if err != nil {
		return 6702
	}
	dir := filepath.Dir(exe)
	for i := 0; i < 4; i++ {
		p := filepath.Join(dir, "panel-data", "panel-port.txt")
		if b, err := os.ReadFile(p); err == nil {
			var n int
			if _, e := fmt.Sscanf(strings.TrimSpace(string(b)), "%d", &n); e == nil && n > 0 {
				return n
			}
		}
		dir = filepath.Dir(dir)
	}
	return 6702
}

// autoLoginJS 用安装目录里的口令自动登录原控制台（同源 fetch，服务端下 HttpOnly 会话 Cookie）
func autoLoginJS(pw string) string {
	q, _ := json.Marshal(pw)
	return "(function(){try{" +
		"if(sessionStorage.getItem('mutsumi_auto')==='1')return;" +
		"var el=document.getElementById('login');" +
		"if(!el||el.classList.contains('hidden')){sessionStorage.setItem('mutsumi_auto','1');return;}" +
		"sessionStorage.setItem('mutsumi_auto','1');" +
		"fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:" + string(q) + "})})" +
		".then(function(r){return r.json();}).then(function(j){if(j&&j.ok){location.reload();}});" +
		"}catch(e){}})();"
}

func main() {
	mygo.Use(updater.New(updater.Options{Language: "zh-Hans"}))
	// 自动更新请求（清单/安装包）走带镜像回退的 HTTP 客户端
	mygo.Updater.SetHTTPClient(&http.Client{Transport: &ghFallbackTransport{base: newGHFallbackTransport()}})
	a := &app{}
	mygo.App.WhenReady(func() {
		a.ensurePanelHost()
		// 等面板宿主就绪（最多 12 秒）
		port := panelPort()
		addr := fmt.Sprintf("127.0.0.1:%d", port)
		deadline := time.Now().Add(12 * time.Second)
		for time.Now().Before(deadline) {
			if c, err := net.DialTimeout("tcp", addr, 300*time.Millisecond); err == nil {
				c.Close()
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
		// 直接加载原网页控制台（同一套 HTML/CSS/JS）：界面、按钮、功能与原控制台完全相同
		win := mygo.NewWindow(mygo.WindowOptions{
			Title:     "睦子米 · 控制台",
			Width:     1280,
			Height:    880,
			MinWidth:  1000,
			MinHeight: 640,
			StateKey:  "main",
			URL:       fmt.Sprintf("http://%s/", addr),
		})
		// 自动登录（首次加载时打开登录页则用安装目录口令登录）
		if pg := win.Page(); pg != nil {
			pg.OnDOMReady(func() {
				_, _ = pg.Eval(autoLoginJS(localPanelPassword()))
			})
		}
		// 应用菜单：关于 / 检查更新… / 退出
		mygo.App.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
			{Label: "睦子米", Submenu: []*mygo.MenuItem{
				{Role: mygo.RoleAbout},
				updater.MenuItem(),
				{Label: "退出", Click: func(item *mygo.MenuItem, w *mygo.Window) { mygo.App.Quit() }},
			}},
		}))
		// 系统托盘：显示窗口 / 检查更新 / 退出
		tray, terr := mygo.NewTray(mygo.TrayOptions{
			ID:      "main",
			Icon:    iconPNG,
			ToolTip: "睦子米 · 控制台",
			Menu: mygo.NewMenu([]*mygo.MenuItem{
				{Label: "显示睦子米", Click: func(item *mygo.MenuItem, w *mygo.Window) { win.Show(); win.Focus() }},
				updater.MenuItem(),
				{Label: "退出", Click: func(item *mygo.MenuItem, w *mygo.Window) { mygo.App.Quit() }},
			}),
		})
		if terr == nil {
			appTray = tray
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func localPanelPassword() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	dir := filepath.Dir(exe)
	for i := 0; i < 4; i++ {
		p := filepath.Join(dir, "panel-data", "panel-password.txt")
		if b, err := os.ReadFile(p); err == nil {
			for _, line := range strings.Split(string(b), "\n") {
				line = strings.TrimSpace(line)
				// 口令文件行格式："面板口令：xxxx"（兼容旧格式 "口令：xxxx"）→ 取「口令：」后面的内容
				for _, sep := range []string{"口令：", "口令:"} {
					if idx := strings.Index(line, sep); idx >= 0 {
						if v := strings.TrimSpace(line[idx+len(sep):]); v != "" {
							return v
						}
					}
				}
			}
		}
		dir = filepath.Dir(dir)
	}
	return ""
}

func (a *app) ensurePanelHost() {
	if c, err := net.DialTimeout("tcp", "127.0.0.1:6702", 600*time.Millisecond); err == nil {
		_ = c.Close()
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	dir := filepath.Dir(exe)
	for i := 0; i < 4; i++ {
		host := filepath.Join(dir, "tools", "panel-host.js")
		if _, err := os.Stat(host); err == nil {
			node := filepath.Join(dir, "NapCat", "node.exe")
			if _, err := os.Stat(node); err != nil {
				node = "node.exe"
			}
			cmd := exec.Command(node, filepath.Join("tools", "panel-host.js"))
			cmd.Dir = dir
			tryHideWindow(cmd)
			_ = cmd.Start()
			return
		}
		dir = filepath.Dir(dir)
	}
}
