package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/egoist/mygo/audio"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 第二批功能页：天气 / 协作 / 搜索源 / 抓图 / 音乐入库 / TTS 试听 / 服务商 Key 与中转站

type regionHit struct {
	Country string `json:"country"`
	Top     string `json:"top"`
	Second  string `json:"second"`
	Third   string `json:"third"`
	Label   string `json:"label"`
}

type relayItem struct {
	ID     string   `json:"id"`
	Label  string   `json:"label"`
	Base   string   `json:"base"`
	HasKey bool     `json:"hasKey"`
	Models []string `json:"models"`
}

func firstModel(ms []string) string {
	if len(ms) > 0 {
		return ms[0]
	}
	return ""
}

// 模型与 API 页的扩展部分：服务商填 Key / 测试，以及中转站（自定义 OpenAI 兼容服务商）。
func (a *app) provExtras(pd provData, editID string, relays []relayItem) {
	for _, pv := range pd.Providers {
		p := pv
		hint := "未配置 Key（留空＝保持原样）"
		if p.Local {
			hint = "本地不需要 Key"
		} else if p.HasKey {
			hint = "已配置 " + p.KeyTail + "（留空＝不改）"
		}
		ui.Box().Style(rowStyle).Children(func() {
			ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
				ui.Text(p.Label + " 配置").Style(rowTitle)
				ui.Button("编辑").OnClick(func() {
					a.d.provEditID.Set(p.ID)
					a.d.provKey.Set("")
					a.d.provBase.Set(p.Base)
					a.d.provModels.Set(strings.Join(p.Models, ","))
				})
				if !p.Local && len(p.Models) > 0 {
					ui.Button("测试").OnClick(func() { a.testProvider(p.ID, firstModel(p.Models)) })
				}
			})
			if editID == p.ID {
				ui.TextInput(a.d.provKey).Password(true).Placeholder(hint).Label("API Key")
				ui.TextInput(a.d.provBase).Placeholder(p.Base).Label("Base URL")
				ui.TextInput(a.d.provModels).Placeholder("逗号分隔，追加到已有模型").Label("模型")
				ui.Row().Style(s.Gap(8)).Children(func() {
					ui.PrimaryButton("保存").OnClick(func() { a.saveProvider(p.ID) })
					ui.Button("取消").OnClick(func() { a.d.provEditID.Set("") })
				})
			}
		})
	}

	// 中转站 / 自定义服务商
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("中转站 / 自定义服务商（OpenAI 兼容）").Style(rowTitle)
		if len(relays) == 0 {
			ui.Text("还没有自定义中转站").Style(smallTxt)
		}
		for _, rl := range relays {
			rl := rl
			ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
				ui.Text(rl.Label + "（" + rl.ID + "）").Style(bodyTxt)
				ui.Button("填入编辑").OnClick(func() {
					a.d.relayID.Set(rl.ID)
					a.d.relayLabel.Set(rl.Label)
					a.d.relayBase.Set(rl.Base)
					a.d.relayKey.Set("")
					a.d.relayModels.Set(strings.Join(rl.Models, ","))
				})
			})
			ui.Text(orDash(rl.Base)).Style(smallTxt)
		}
		ui.TextInput(a.d.relayID).Placeholder("id（字母数字，如 kimi）").Label("ID")
		ui.TextInput(a.d.relayLabel).Placeholder("显示名").Label("名称")
		ui.TextInput(a.d.relayBase).Placeholder("https://.../v1").Label("Base URL")
		ui.TextInput(a.d.relayKey).Password(true).Placeholder("Key（编辑已有中转站时留空＝不改）").Label("API Key")
		ui.TextInput(a.d.relayModels).Placeholder("模型，逗号分隔").Label("模型")
		ui.PrimaryButton("保存中转站").OnClick(func() { a.saveRelay() })
	})
}

func (a *app) saveProvider(id string) {
	key := strings.TrimSpace(a.d.provKey.Peek())
	base := strings.TrimSpace(a.d.provBase.Peek())
	var models []string
	for _, m := range strings.FieldsFunc(a.d.provModels.Peek(), func(r rune) bool { return r == ',' || r == '，' || r == ' ' }) {
		if strings.TrimSpace(m) != "" {
			models = append(models, strings.TrimSpace(m))
		}
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/providers/save", map[string]any{"id": id, "base": base, "key": key, "models": models}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
	a.ctx.Post(func() { a.d.provEditID.Set("") })
	a.loadProviders()
}

func (a *app) testProvider(id, model string) {
	if model == "" {
		model = firstModel(nil)
	}
	a.runAsync("测试中…", func() (string, error) {
		var r struct {
			Ok    bool           `json:"ok"`
			Data  map[string]any `json:"data"`
			Error string         `json:"error"`
		}
		if err := a.apiPost("/api/provider/test", map[string]any{"id": id, "model": model}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		if r.Data != nil {
			if ok, has := r.Data["ok"]; has {
				if b, isB := ok.(bool); isB && !b {
					return "", fmt.Errorf("测试失败：%v", r.Data["error"])
				}
			}
			if ms, has := r.Data["ms"]; has {
				return fmt.Sprintf("测试通过（%v ms）", ms), nil
			}
		}
		return "测试通过", nil
	})
}

func (a *app) loadRelays() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool        `json:"ok"`
			List  []relayItem `json:"list"`
			Error string      `json:"error"`
		}
		if err := a.apiGet("/api/providers/custom", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.relays.Set(r.List) })
		return nil
	})
}

func (a *app) saveRelay() {
	id := strings.TrimSpace(a.d.relayID.Peek())
	label := strings.TrimSpace(a.d.relayLabel.Peek())
	base := strings.TrimSpace(a.d.relayBase.Peek())
	key := strings.TrimSpace(a.d.relayKey.Peek())
	models := strings.TrimSpace(a.d.relayModels.Peek())
	if base == "" || (!strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://")) {
		a.ctx.Toast("Base URL 要以 http(s):// 开头")
		return
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			ID    string `json:"id"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/providers/custom", map[string]any{"id": id, "label": label, "base": base, "key": key, "models": models}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存中转站 " + r.ID, nil
	})
	a.loadRelays()
	a.loadProviders()
}

var weatherCountryNames = []string{"中国", "日本"}

func (a *app) weatherPage() {
	ui.Dynamic(func() {
		label := a.d.wxLabel.Get()
		hits := a.d.wxHits.Get()
		cities := a.d.wxCities.Get()
		pv := a.d.wxPreview.Get()
		ui.Box().Style(cardStyle).Children(func() {
			ui.Text("当前默认地区").Style(rowTitle)
			ui.Text(orDash(label)).Style(bodyTxt)
		})
		ui.Box().Style(cardStyle).Children(func() {
			ui.Text("搜地区（中国到区县，日本到市区町村）").Style(rowTitle)
			ui.Tabs(a.d.wxCountry, "中国", "日本")
			ui.TextInput(a.d.wxQuery).Placeholder("例如：余杭 / 新宿 / 西湖").Label("关键词")
			ui.Row().Style(s.Gap(8)).Children(func() {
				ui.PrimaryButton("搜索").OnClick(func() { a.doRegionSearch() })
				ui.Button("刷新").OnClick(func() { a.loadWeather() })
			})
			for _, h := range hits {
				h := h
				ui.Box().Style(rowStyle).OnClick(func() { a.setRegionDefault(h) }).Children(func() {
					ui.Text(h.Label).Style(bodyTxt)
					ui.Text(h.Top + " / " + h.Second + " / " + h.Third).Style(smallTxt)
				})
			}
		})
		ui.Box().Style(cardStyle).Children(func() {
			ui.Text("常用城市（点一下设为默认）").Style(rowTitle)
			if len(cities) == 0 {
				ui.Text("还没有常用城市").Style(smallTxt)
			}
			for _, c := range cities {
				c := c
				ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
					ui.Button(c).OnClick(func() { a.setCityDefault(c) })
					ui.Button("×").OnClick(func() { a.removeCity(c) })
				})
			}
			ui.TextInput(a.d.wxNewCity).Placeholder("例如：北京 / 东京").Label("添加城市")
			ui.Button("添加").OnClick(func() { a.addCity() })
		})
		ui.Box().Style(cardStyle).Children(func() {
			ui.Text("显示").Style(rowTitle)
			ui.Switch(a.d.wxCard, "查询时发天气图卡")
			ui.Row().Style(s.Gap(8)).Children(func() {
				ui.PrimaryButton("保存图卡开关").OnClick(func() { a.saveWeatherCard() })
				ui.Button("看看现在天气").OnClick(func() { a.previewWeather() })
			})
			if pv != "" {
				ui.Text(pv).Style(smallTxt)
			}
		})
	})
}

func (a *app) loadWeather() {
	a.goLoad(func() error {
		var ov struct {
			Ok        bool           `json:"ok"`
			Overrides map[string]any `json:"overrides"`
		}
		if err := a.apiGet("/api/overrides", &ov); err != nil {
			return err
		}
		label := ""
		if r, ok := ov.Overrides["weather.region"].(map[string]any); ok {
			if v, ok2 := r["label"].(string); ok2 {
				label = v
			}
		}
		var ct struct {
			Ok     bool     `json:"ok"`
			Cities []string `json:"cities"`
		}
		_ = a.apiGet("/api/weather/cities", &ct)
		var card struct {
			Ok bool `json:"ok"`
			On bool `json:"on"`
		}
		_ = a.apiGet("/api/weather/card", &card)
		c := a.ctx
		c.Post(func() {
			a.d.wxLabel.Set(label)
			a.d.wxCities.Set(ct.Cities)
			a.d.wxCard.Set(card.On)
		})
		return nil
	})
}

func (a *app) doRegionSearch() {
	q := strings.TrimSpace(a.d.wxQuery.Peek())
	if q == "" {
		a.ctx.Toast("先填关键词")
		return
	}
	country := "cn"
	if a.d.wxCountry.Peek() == 1 {
		country = "jp"
	}
	a.goLoad(func() error {
		var r struct {
			Ok     bool        `json:"ok"`
			Result []regionHit `json:"result"`
		}
		if err := a.apiGet("/api/region/search?q="+url.QueryEscape(q)+"&country="+country, &r); err != nil {
			return err
		}
		c := a.ctx
		c.Post(func() {
			if len(r.Result) == 0 {
				c.Toast("没有找到这个地区")
			}
			a.d.wxHits.Set(r.Result)
		})
		return nil
	})
}

func (a *app) setRegionDefault(h regionHit) {
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/weather/default", map[string]any{
			"country": h.Country, "top": h.Top, "second": h.Second, "third": h.Third, "label": h.Label,
		}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "默认地区：" + h.Label, nil
	})
	a.loadWeather()
}

func (a *app) setCityDefault(city string) {
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/weather/default", map[string]any{"label": city}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "默认地区：" + city, nil
	})
	a.loadWeather()
}

func (a *app) addCity() {
	city := strings.TrimSpace(a.d.wxNewCity.Peek())
	if city == "" {
		a.ctx.Toast("先填城市名")
		return
	}
	cur := append([]string{}, a.d.wxCities.Peek()...)
	cur = append(cur, city)
	a.saveCities(cur, "已添加")
	a.ctx.Post(func() { a.d.wxNewCity.Set("") })
}

func (a *app) removeCity(city string) {
	next := []string{}
	for _, c := range a.d.wxCities.Peek() {
		if c != city {
			next = append(next, c)
		}
	}
	a.saveCities(next, "已删除")
}

func (a *app) saveCities(cities []string, okMsg string) {
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok     bool     `json:"ok"`
			Cities []string `json:"cities"`
			Error  string   `json:"error"`
		}
		if err := a.apiPost("/api/weather/cities", map[string]any{"cities": cities}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return okMsg, nil
	})
	a.loadWeather()
}

func (a *app) saveWeatherCard() {
	on := a.d.wxCard.Peek()
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/weather/card", map[string]any{"on": on}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
}

func (a *app) previewWeather() {
	label := strings.TrimSpace(a.d.wxLabel.Peek())
	if label == "" {
		a.ctx.Toast("先设一个默认地区")
		return
	}
	a.runAsync("查天气中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Text  string `json:"text"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/weather/preview?label="+url.QueryEscape(label), &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.wxPreview.Set(r.Text) })
		return "", nil
	})
}

// ---------------- 群内多机器人协作 ----------------

func (a *app) collabPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.Switch(a.d.clOn, "启用协作（同群多台睦子米只让一台执行）")
		ui.TextInput(a.d.clPeers).Placeholder("对端 QQ 号，逗号分隔，最多 5 个").Label("对端 QQ")
		ui.TextInput(a.d.clJit).Placeholder("120").Label("随机延迟 jitterMs")
		ui.TextInput(a.d.clWin).Placeholder("2000").Label("仲裁窗口 windowMs")
		ui.TextInput(a.d.clTake).Placeholder("2500").Label("接管 takeoverMs")
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("保存").OnClick(func() { a.saveCollab() })
			ui.Button("刷新").OnClick(func() { a.loadCollab() })
		})
	})
	ui.Text("两台睦子米在同一个群时，同一条指令按这里的参数只让一台执行，避免重复回复。").Style(smallTxt)
}

func (a *app) loadCollab() {
	a.goLoad(func() error {
		var r struct {
			Ok     bool `json:"ok"`
			Collab struct {
				Enabled    bool     `json:"enabled"`
				Peers      []string `json:"peers"`
				JitterMs   int      `json:"jitterMs"`
				WindowMs   int      `json:"windowMs"`
				TakeoverMs int      `json:"takeoverMs"`
			} `json:"collab"`
		}
		if err := a.apiGet("/api/collab", &r); err != nil {
			return err
		}
		c := a.ctx
		cb := r.Collab
		c.Post(func() {
			a.d.clOn.Set(cb.Enabled)
			a.d.clPeers.Set(strings.Join(cb.Peers, ","))
			a.d.clJit.Set(fmt.Sprintf("%d", cb.JitterMs))
			a.d.clWin.Set(fmt.Sprintf("%d", cb.WindowMs))
			a.d.clTake.Set(fmt.Sprintf("%d", cb.TakeoverMs))
		})
		return nil
	})
}

func (a *app) saveCollab() {
	atoi := func(v string, def int) int {
		n := 0
		if _, err := fmt.Sscanf(strings.TrimSpace(v), "%d", &n); err != nil {
			return def
		}
		return n
	}
	body := map[string]any{
		"enabled":    a.d.clOn.Peek(),
		"peers":      strings.TrimSpace(a.d.clPeers.Peek()),
		"jitterMs":   atoi(a.d.clJit.Peek(), 120),
		"windowMs":   atoi(a.d.clWin.Peek(), 2000),
		"takeoverMs": atoi(a.d.clTake.Peek(), 2500),
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/collab", body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
	a.loadCollab()
}

// ---------------- 搜索源 ----------------

func (a *app) searchSrcPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("搜索 API 源的 Key（配了的优先用，没配就抓取保底）").Style(smallTxt)
		ui.TextInput(a.d.spBocha).Placeholder("留空或已配置").Label("博查 bocha")
		ui.TextInput(a.d.spSerper).Placeholder("留空或已配置").Label("Serper")
		ui.TextInput(a.d.spTavily).Placeholder("留空或已配置").Label("Tavily")
		ui.TextInput(a.d.spGKey).Placeholder("留空或已配置").Label("Google Key")
		ui.TextInput(a.d.spGCx).Placeholder("留空或已配置").Label("Google CX")
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("保存").OnClick(func() { a.saveSearchProviders() })
			ui.Button("刷新").OnClick(func() { a.loadSearchProviders() })
		})
		ui.Text("注意：Key 只写不读。本次保存以填写内容为准，没填的源会被清空。").Style(warnTxt)
	})
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("测一下").Style(rowTitle)
		ui.TextInput(a.d.spQ).Placeholder("例如：睦子米 声优").Label("搜索词")
		ui.PrimaryButton("测试搜索").OnClick(func() { a.testSearch() })
		ui.Text(a.d.spRes).Style(smallTxt)
	})
}

func (a *app) loadSearchProviders() {
	a.goLoad(func() error {
		var r struct {
			Ok        bool `json:"ok"`
			Providers struct {
				Bocha  bool `json:"bocha"`
				Serper bool `json:"serper"`
				Tavily bool `json:"tavily"`
				Google bool `json:"google"`
			} `json:"providers"`
		}
		if err := a.apiGet("/api/search/providers", &r); err != nil {
			return err
		}
		c := a.ctx
		st := func(name string, on bool) string {
			if on {
				return "已配置"
			}
			return "未配置"
		}
		c.Post(func() {
			a.d.spRes.Set(fmt.Sprintf("当前：博查 %s｜Serper %s｜Tavily %s｜Google %s",
				st("bocha", r.Providers.Bocha), st("serper", r.Providers.Serper), st("tavily", r.Providers.Tavily), st("google", r.Providers.Google)))
		})
		return nil
	})
}

func (a *app) saveSearchProviders() {
	pick := func(sig *ui.Signal[string]) string { return strings.TrimSpace(sig.Peek()) }
	body := map[string]any{
		"bocha":     pick(a.d.spBocha),
		"serper":    pick(a.d.spSerper),
		"tavily":    pick(a.d.spTavily),
		"googleKey": pick(a.d.spGKey),
		"googleCx":  pick(a.d.spGCx),
	}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/search/providers", body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "已保存", nil
	})
	a.loadSearchProviders()
}

func (a *app) testSearch() {
	q := strings.TrimSpace(a.d.spQ.Peek())
	if q == "" {
		a.ctx.Toast("先填搜索词")
		return
	}
	a.runAsync("搜索中…", func() (string, error) {
		var r struct {
			Ok   bool `json:"ok"`
			Ms   int  `json:"ms"`
			List []struct {
				Title string `json:"title"`
				Host  string `json:"host"`
			} `json:"list"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/search/test?q="+url.QueryEscape(q), &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		lines := []string{fmt.Sprintf("用时 %d ms，%d 条结果", r.Ms, len(r.List))}
		for i, it := range r.List {
			lines = append(lines, fmt.Sprintf("%d. %s（%s）", i+1, it.Title, it.Host))
		}
		c := a.ctx
		c.Post(func() { a.d.spRes.Set(strings.Join(lines, "\n")) })
		return "", nil
	})
}

// ---------------- 抓图 / 音乐入库 ----------------

func (a *app) galleryPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.TextInput(a.d.glURL).Placeholder("B 站动态 / 图集页链接（http 开头）").Label("网页链接")
		ui.Tabs(a.d.glOut, "存到表情包", "存到素材库")
		ui.TextInput(a.d.glName).Placeholder("图集名（可选）").Label("图集名")
		ui.Switch(a.d.glDry, "只预览不下载")
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("开始抓取").OnClick(func() { a.startGallery() })
			ui.Button("刷新日志").OnClick(func() { a.loadGalleryLog() })
		})
	})
	ui.Dynamic(func() {
		lines := a.d.glLog.Get()
		if len(lines) == 0 {
			ui.Text("点「刷新日志」看进度").Style(smallTxt)
			return
		}
		for _, l := range lines {
			ui.Text(l).Style(monoTxt)
		}
	})
}

func (a *app) loadGalleryLog() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool     `json:"ok"`
			Lines []string `json:"lines"`
			Error string   `json:"error"`
		}
		if err := a.apiGet("/api/gallery-log?tail=120", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		c := a.ctx
		c.Post(func() { a.d.glLog.Set(r.Lines) })
		return nil
	})
}

func (a *app) startGallery() {
	u := strings.TrimSpace(a.d.glURL.Peek())
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		a.ctx.Toast("网页链接要 http(s) 开头")
		return
	}
	out := "表情包"
	if a.d.glOut.Peek() == 1 {
		out = "素材库"
	}
	body := map[string]any{"url": u, "out": out, "name": strings.TrimSpace(a.d.glName.Peek()), "dry": a.d.glDry.Peek()}
	a.runAsync("启动抓取…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/action/gallery", body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		return "抓图任务已启动，过一会儿点「刷新日志」看进度", nil
	})
}

// 音乐入库：手机没法选本地文件，改成「填一个音频链接」，App 下载后上传给电脑入库。
func (a *app) musicPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.TextInput(a.d.muURL).Placeholder("http(s) 音频直链（mp3/m4a/flac/wav）").Label("音频链接")
		ui.TextInput(a.d.muTitle).Placeholder("留空＝用文件名").Label("曲名")
		ui.TextInput(a.d.muBand).Placeholder("例如 MyGO!!!!!").Label("乐队（可选）")
		ui.PrimaryButton("下载并入库").OnClick(func() { a.doMusicUpload() })
	})
	ui.Text("流程：App 下载这个链接 → 上传到电脑 → 电脑转 mp3 + silk → 进曲库。电脑端会显示可发歌曲。").Style(smallTxt)
}

func (a *app) doMusicUpload() {
	link := strings.TrimSpace(a.d.muURL.Peek())
	if !strings.HasPrefix(link, "http://") && !strings.HasPrefix(link, "https://") {
		a.ctx.Toast("音频链接要 http(s) 开头")
		return
	}
	title := strings.TrimSpace(a.d.muTitle.Peek())
	band := strings.TrimSpace(a.d.muBand.Peek())
	cl, base := a.conn()
	if cl == nil || base == "" {
		a.ctx.Toast("还没连上控制台")
		return
	}
	a.runAsync("下载音频中…", func() (string, error) {
		resp, err := http.Get(link)
		if err != nil {
			return "", fmt.Errorf("下载失败：%v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return "", fmt.Errorf("下载失败：HTTP %d", resp.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, 80<<20))
		if err != nil {
			return "", fmt.Errorf("下载失败：%v", err)
		}
		if len(data) == 0 {
			return "", fmt.Errorf("下载到的是空文件")
		}
		name := path.Base(resp.Request.URL.Path)
		if name == "" || name == "/" || name == "." {
			name = "upload.mp3"
		}
		req, err := http.NewRequest("POST", base+"/api/music/upload", bytes.NewReader(data))
		if err != nil {
			return "", err
		}
		req.Header.Set("Content-Type", "application/octet-stream")
		req.Header.Set("x-filename", url.QueryEscape(name))
		req.Header.Set("x-title", url.QueryEscape(title))
		req.Header.Set("x-band", url.QueryEscape(band))
		r2, err := cl.Do(req)
		if err != nil {
			return "", fmt.Errorf("上传失败：%v", err)
		}
		defer r2.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(r2.Body, 1<<20))
		var out struct {
			Ok     bool   `json:"ok"`
			Error  string `json:"error"`
			Result struct {
				File string  `json:"file"`
				Sec  float64 `json:"sec"`
				MB   float64 `json:"mb"`
				Silk bool    `json:"silk"`
			} `json:"result"`
		}
		_ = json.Unmarshal(b, &out)
		if r2.StatusCode != 200 || !out.Ok {
			if out.Error != "" {
				return "", fmt.Errorf("%s", out.Error)
			}
			return "", fmt.Errorf("上传失败（HTTP %d）", r2.StatusCode)
		}
		return fmt.Sprintf("已入库：%s（%.0f 秒 / %.1f MB）", out.Result.File, out.Result.Sec, out.Result.MB), nil
	})
}

// ---------------- TTS 试听 ----------------

func (a *app) ttsPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("语音模型").Style(h2Style)
		ui.Text(func() string { return a.d.ttsModelMsg.Get() }).Style(smallTxt)
		ui.Dynamic(func() {
			cur := a.d.ttsModel.Get()
			ms := a.d.ttsModels.Get()
			if len(ms) == 0 {
				ui.Text("（没有读到语音模型列表，点下方「刷新」）").Style(smallTxt)
				return
			}
			ui.Row().Style(s.Gap(8), s.Wrap(true)).Children(func() {
				for _, m := range ms {
					id := m.ID
					label := m.Name
					if id == cur {
						label = "✓ " + label + "（当前）"
					}
					if !m.Available {
						label += "（不可用）"
					}
					if id == cur || !m.Available {
						ui.Button(label).OnClick(func() { a.switchTTSModel(id) })
					} else {
						ui.PrimaryButton(label).OnClick(func() { a.switchTTSModel(id) })
					}
				}
			})
		})
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.Button("刷新模型状态").OnClick(func() { a.loadTTSModel() })
		})
		ui.Text("切换模型会热加载权重（约 5~15 秒）；乐奈模型只支持日语。").Style(smallTxt)
	})
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("试听合成").Style(h2Style)
		ui.Text("走本地 9880 合成，不发给任何人").Style(smallTxt)
		ui.TextArea(a.d.ttsText).Placeholder("输入要试听的台词…").Style(s.Width(s.Fill), s.MinHeight(90))
		ui.PrimaryButton("合成并试听").OnClick(func() { a.doTTSPreview() })
		ui.Text("CPU 推理，可能要 10~40 秒；合成后直接播放。相同句子命中缓存会很快。").Style(smallTxt)
	})
}

func (a *app) doTTSPreview() {
	text := strings.TrimSpace(a.d.ttsText.Peek())
	if text == "" {
		a.ctx.Toast("先写一句话")
		return
	}
	a.runAsync("合成中（CPU，可能要 10~40 秒）…", func() (string, error) {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				KB int `json:"kb"`
				Ms int `json:"ms"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/tts", map[string]any{"text": text}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		cl, base := a.conn()
		wav, err := getBytes(cl, fmt.Sprintf("%s/api/tts/audio?t=%d", base, time.Now().UnixMilli()))
		if err != nil {
			return "", fmt.Errorf("取音频失败：%v", err)
		}
		snd, err := audio.DecodeSound(wav)
		if err != nil {
			return "", fmt.Errorf("解码失败：%v", err)
		}
		snd.Play()
		return fmt.Sprintf("已合成 %d KB，正在播放…", r.Data.KB), nil
	})
}
