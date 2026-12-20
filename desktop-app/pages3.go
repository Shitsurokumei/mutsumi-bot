package main

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// ---------------- 群聊主动回复（按群开关） ----------------

func (a *app) groupActivePage() {
	ui.Box().Style(cardStyle).Children(func() {
		h2("群聊主动回复", "勾选的群不用 @ 也会回")
		ui.Row().Style(s.Gap(10)).Children(func() {
			ui.Text("开启群聊主动回复").Style(bodyTxt)
			ui.Switch(a.d.gaEnable, "")
		})
		ui.TextInput(a.d.gaCool).Placeholder("20").Label("冷却秒数")
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("保存").OnClick(func() { a.saveGroupActive() })
			ui.Button("刷新群列表").OnClick(func() { a.loadGroupActive(true) })
		})
		ui.Text(func() string { return a.d.gaMsg.Get() }).Style(muted)
		ui.Text("群列表（点击切换勾选）").Style(rowTitle)
		ui.Dynamic(func() {
			gs := a.d.gaGroups.Get()
			if len(gs) == 0 {
				ui.Text("（没有群列表：QQ 未登录时拿不到；登录后点「刷新群列表」）").Style(smallTxt)
				return
			}
			for _, g := range gs {
				id, name, on := g.ID, g.Name, g.On
				label := "未选"
				if on {
					label = "✓ 已选"
				}
				ui.Box().Style(rowStyle).OnClick(func() { a.toggleGroup(id) }).Children(func() {
					ui.Row().Style(s.Width(s.Fill), s.Gap(10), s.Align(s.Center)).Children(func() {
						ui.Text(label).Style(rowTitle)
						ui.Text(name).Style(bodyTxt)
						ui.Text(id).Style(smallTxt)
					})
				})
			}
		})
	})
}

func (a *app) loadGroupActive(force bool) {
	a.goLoad(func() error {
		var g struct {
			Ok       bool     `json:"ok"`
			Enabled  bool     `json:"enabled"`
			Groups   []string `json:"groups"`
			Cooldown float64  `json:"cooldown"`
			Error    string   `json:"error"`
		}
		if err := a.apiGet("/api/group-active", &g); err != nil {
			return err
		}
		if !g.Ok {
			return fmt.Errorf("%s", g.Error)
		}
		sel := map[string]bool{}
		for _, id := range g.Groups {
			sel[id] = true
		}
		var r struct {
			Ok     bool          `json:"ok"`
			Groups []gaGroupInfo `json:"groups"`
			Error  string        `json:"error"`
		}
		path := "/api/groups"
		if force {
			path += "?force=1"
		}
		lerr := a.apiGet(path, &r)
		list := make([]gaGroup, 0, len(r.Groups))
		have := map[string]bool{}
		if lerr == nil && r.Ok {
			for _, gi := range r.Groups {
				have[gi.ID] = true
				list = append(list, gaGroup{ID: gi.ID, Name: gi.Name, On: sel[gi.ID]})
			}
		}
		// 已勾选但不在当前群列表里的也保留，避免保存时被清掉
		for _, id := range g.Groups {
			if !have[id] {
				list = append(list, gaGroup{ID: id, Name: "（不在当前群列表）", On: true})
			}
		}
		msg := fmt.Sprintf("群列表：%d 个（已选 %d 个）", len(list), len(g.Groups))
		if lerr != nil {
			msg += "；群列表读取失败：" + friendlyErr(lerr)
		} else if !r.Ok && r.Error != "" {
			msg += "；" + r.Error
		}
		a.ctx.Post(func() {
			a.d.gaEnable.Set(g.Enabled)
			a.d.gaCool.Set(strconv.Itoa(int(g.Cooldown)))
			a.d.gaGroups.Set(list)
			a.d.gaMsg.Set(msg)
		})
		return nil
	})
}

func (a *app) toggleGroup(id string) {
	gs := append([]gaGroup(nil), a.d.gaGroups.Peek()...)
	for i := range gs {
		if gs[i].ID == id {
			gs[i].On = !gs[i].On
			break
		}
	}
	a.d.gaGroups.Set(gs)
	sel := []string{}
	for _, g := range gs {
		if g.On {
			sel = append(sel, g.ID)
		}
	}
	a.d.gaMsg.Set(fmt.Sprintf("已选 %d 个群（记得点「保存」）", len(sel)))
}

func (a *app) saveGroupActive() {
	groups := []string{}
	for _, g := range a.d.gaGroups.Peek() {
		if g.On {
			groups = append(groups, g.ID)
		}
	}
	cool := 20
	if v, err := strconv.Atoi(strings.TrimSpace(a.d.gaCool.Peek())); err == nil && v >= 0 {
		cool = v
	}
	enabled := a.d.gaEnable.Peek()
	body := map[string]any{"enabled": enabled, "groups": groups, "cooldown": cool}
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok       bool     `json:"ok"`
			Enabled  bool     `json:"enabled"`
			Groups   []string `json:"groups"`
			Cooldown float64  `json:"cooldown"`
			Error    string   `json:"error"`
		}
		if err := a.apiPost("/api/group-active", body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		st := "关闭"
		if r.Enabled {
			st = "开启"
		}
		return fmt.Sprintf("已保存：%s，%d 个群，冷却 %d 秒", st, len(r.Groups), int(r.Cooldown)), nil
	})
}

// ---------------- 桌宠 ----------------

func (a *app) petPage() {
	ui.Box().Style(cardStyle).Children(func() {
		h2("桌宠", "透明窗口，常驻桌面，不占托盘")
		ui.Text(func() string { return "当前状态：" + a.d.petStat.Get() }).Style(bodyTxt)
		ui.Text("两种桌宠二选一：睦子米（150×220，只露上半身）或猫娘（320×560，全身）。切换前先停止。").Style(smallTxt)
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("启动睦子米桌宠").OnClick(func() {
				a.petAction("/api/pet/start", map[string]any{"model": "mutsumi"}, "正在启动睦子米桌宠…")
			})
			ui.PrimaryButton("启动猫娘桌宠").OnClick(func() {
				a.petAction("/api/pet/start", map[string]any{"model": "nizima"}, "正在启动猫娘桌宠…")
			})
			ui.Button("停止桌宠").OnClick(func() { a.petAction("/api/pet/stop", map[string]any{}, "正在停止桌宠…") })
			ui.Button("刷新").OnClick(func() { a.loadPet() })
		})
	})
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("桌宠选项").Style(h2Style)
		ui.Row().Style(s.Gap(10), s.Align(s.Center)).Children(func() {
			ui.Text("开机自启桌宠").Style(bodyTxt)
			ui.Switch(a.d.petAuto, "")
			ui.Text("点击穿透").Style(bodyTxt)
			ui.Switch(a.d.petPass, "")
			ui.Button("应用选项").OnClick(func() { a.savePetOptions() })
		})
		ui.Text("点击穿透开启后如果想取消，在控制台把这个勾去掉；双击桌宠可以打开控制台。").Style(smallTxt)
		ui.Text(func() string { return a.d.petMsg.Get() }).Style(muted)
	})
}

func (a *app) loadPet() {
	a.goLoad(func() error {
		var st struct {
			Ok   bool `json:"ok"`
			Data struct {
				Running bool   `json:"running"`
				PID     int    `json:"pid"`
				Model   string `json:"model"`
			} `json:"data"`
			Error string `json:"error"`
		}
		stat := "未启动"
		if err := a.apiGet("/api/pet/status", &st); err == nil && st.Ok {
			if st.Data.Running {
				m := "睦子米"
				if st.Data.Model == "nizima" {
					m = "猫娘"
				}
				stat = fmt.Sprintf("运行中（%s，PID %d）", m, st.Data.PID)
			}
		} else if err != nil {
			return err
		}
		var au struct {
			Ok   bool `json:"ok"`
			Data struct {
				On bool `json:"on"`
			} `json:"data"`
		}
		_ = a.apiGet("/api/pet/autostart", &au)
		var pa struct {
			Ok   bool `json:"ok"`
			Data struct {
				ClickThrough bool `json:"clickThrough"`
			} `json:"data"`
		}
		_ = a.apiGet("/api/pet/passthrough", &pa)
		a.ctx.Post(func() {
			a.d.petStat.Set(stat)
			a.d.petAuto.Set(au.Ok && au.Data.On)
			a.d.petPass.Set(pa.Ok && pa.Data.ClickThrough)
		})
		return nil
	})
}

func (a *app) petAction(path string, body map[string]any, msg string) {
	a.runAsync(msg, func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost(path, body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		a.loadPet()
		return "已执行", nil
	})
}

func (a *app) savePetOptions() {
	auto := a.d.petAuto.Peek()
	pass := a.d.petPass.Peek()
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok    bool   `json:"ok"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/pet/autostart", map[string]any{"on": auto}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("开机自启：%s", r.Error)
		}
		if err := a.apiPost("/api/pet/passthrough", map[string]any{"on": pass}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("点击穿透：%s", r.Error)
		}
		a.ctx.Post(func() {
			a.d.petMsg.Set("已保存：" + map[bool]string{true: "开机自启开", false: "开机自关"}[auto])
		})
		a.loadPet()
		return "桌宠选项已保存", nil
	})
}

// ---------------- TTS 语音模型切换 ----------------

func (a *app) loadTTSModel() {
	a.goLoad(func() error {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Current string         `json:"current"`
				Name    string         `json:"name"`
				Msg     string         `json:"msg"`
				Models  []ttsModelItem `json:"models"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiGet("/api/tts/model", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		a.ctx.Post(func() {
			a.d.ttsModel.Set(r.Data.Current)
			a.d.ttsModels.Set(r.Data.Models)
			a.d.ttsModelMsg.Set(r.Data.Msg)
		})
		return nil
	})
}

func (a *app) switchTTSModel(id string) {
	a.runAsync("正在切换模型（加载权重，约 5~15 秒）…", func() (string, error) {
		var r struct {
			Ok   bool `json:"ok"`
			Data struct {
				Name string `json:"name"`
				Msg  string `json:"msg"`
			} `json:"data"`
			Error string `json:"error"`
		}
		if err := a.apiPost("/api/tts/model", map[string]any{"model": id}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		a.loadTTSModel()
		if r.Data.Msg != "" {
			return r.Data.Msg, nil
		}
		return "已切换到 " + r.Data.Name, nil
	})
}

// ---------------- 审计日志 ----------------

func fmtAuditTime(t string) string {
	if tt, err := time.Parse(time.RFC3339Nano, t); err == nil {
		return tt.Local().Format("01-02 15:04:05")
	}
	return t
}

func (a *app) auditPage() {
	ui.Box().Style(cardStyle).Children(func() {
		h2("审计", "")
		ui.Button("刷新").OnClick(func() { a.loadAudit() })
		ui.Dynamic(func() {
			items := a.d.audits.Get()
			if len(items) == 0 {
				ui.Text("还没有审计记录").Style(smallTxt)
				return
			}
			for _, it := range items {
				t, act, target, detail, result, ip := fmtAuditTime(it.T), it.Action, it.Target, it.Detail, it.Result, it.IP
				ui.Box().Style(rowStyle).Children(func() {
					ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
						ui.Text(t).Style(smallTxt)
						ui.Text(act).Style(rowTitle)
						if result != "" {
							ui.Text(result).Style(smallTxt)
						}
						if ip != "" {
							ui.Text(ip).Style(smallTxt)
						}
					})
					line := target
					if detail != "" {
						if line != "" {
							line += " · "
						}
						line += truncate(detail, 120)
					}
					if line != "" {
						ui.Text(line).Style(smallTxt)
					}
				})
			}
		})
	})
}

func (a *app) loadAudit() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool        `json:"ok"`
			Items []auditItem `json:"items"`
			Error string      `json:"error"`
		}
		if err := a.apiGet("/api/audit", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		a.ctx.Post(func() { a.d.audits.Set(r.Items) })
		return nil
	})
}

// ---------------- 维护（整理记忆 / 索引 / 缓存） ----------------

func (a *app) maintPage() {
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("记忆与索引").Style(h2Style)
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.PrimaryButton("整理记忆").OnClick(func() { a.maintAction("ingest", "", "正在整理记忆…") })
			ui.Button("重建曲库索引").OnClick(func() { a.maintAction("index", "", "正在重建曲库索引…") })
		})
		ui.Text("整理记忆会把对话存档归并进记忆小本子；重建曲库索引会重新扫描音乐目录。").Style(smallTxt)
	})
	ui.Box().Style(cardStyle).Children(func() {
		ui.Text("清理缓存").Style(h2Style)
		ui.Row().Style(s.Gap(8)).Children(func() {
			ui.Button("清 TTS 缓存").OnClick(func() { a.maintAction("cache", "tts", "正在清理 TTS 缓存…") })
			ui.Button("清搜索图缓存").OnClick(func() { a.maintAction("cache", "search-img", "正在清理搜索图缓存…") })
			ui.Button("清歌曲 silk").OnClick(func() { a.maintAction("cache", "music-silk", "正在清理歌曲 silk 缓存…") })
		})
		ui.Text("清理后需要时会自动重新生成。").Style(smallTxt)
		ui.Text(func() string { return a.d.maintMsg.Get() }).Style(muted)
	})
}

func (a *app) maintAction(kind, cache, msg string) {
	a.runAsync(msg, func() (string, error) {
		var r struct {
			Ok     bool   `json:"ok"`
			Error  string `json:"error"`
			Result struct {
				Output  string  `json:"output"`
				Removed int     `json:"removed"`
				MB      float64 `json:"mb"`
			} `json:"result"`
		}
		var path string
		var body map[string]any
		switch kind {
		case "ingest":
			path, body = "/api/action/ingest", map[string]any{}
		case "index":
			path, body = "/api/action/index", map[string]any{}
		default:
			path, body = "/api/action/cache", map[string]any{"kind": cache}
		}
		if err := a.apiPost(path, body, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		var out string
		if kind == "cache" {
			out = fmt.Sprintf("已清理：删除 %d 个文件，释放 %.1f MB", r.Result.Removed, r.Result.MB)
		} else {
			out = strings.TrimSpace(r.Result.Output)
			if out == "" {
				out = "已完成"
			}
		}
		a.ctx.Post(func() { a.d.maintMsg.Set(out) })
		return truncate(out, 80), nil
	})
}

// ---------------- 开机自启（控制台） ----------------

func (a *app) loadAutoStart() {
	if a.ctx == nil {
		return
	}
	go func() {
		var r struct {
			Ok      bool   `json:"ok"`
			Enabled bool   `json:"enabled"`
			Target  string `json:"target"`
			Error   string `json:"error"`
		}
		if err := a.apiGet("/api/autostart", &r); err != nil || !r.Ok {
			return
		}
		a.ctx.Post(func() {
			a.d.autoStart.Set(r.Enabled)
			if r.Enabled {
				a.d.autoStartInfo.Set("已开启 · " + r.Target)
			} else {
				a.d.autoStartInfo.Set("未开启")
			}
		})
	}()
}

func (a *app) applyAutoStart() {
	on := a.d.autoStart.Peek()
	a.runAsync("保存中…", func() (string, error) {
		var r struct {
			Ok      bool   `json:"ok"`
			Enabled bool   `json:"enabled"`
			Target  string `json:"target"`
			Error   string `json:"error"`
		}
		if err := a.apiPost("/api/autostart", map[string]any{"enabled": on}, &r); err != nil {
			return "", err
		}
		if !r.Ok {
			return "", fmt.Errorf("%s", r.Error)
		}
		a.ctx.Post(func() {
			a.d.autoStart.Set(r.Enabled)
			if r.Enabled {
				a.d.autoStartInfo.Set("已开启 · " + r.Target)
			} else {
				a.d.autoStartInfo.Set("未开启")
			}
		})
		if r.Enabled {
			return "已开启开机自启", nil
		}
		return "已关闭开机自启", nil
	})
}

// ---------------- NapCat 日志 ----------------

func (a *app) qqLogPage() {
	ui.Row().Style(s.Gap(8)).Children(func() {
		ui.Button("刷新").OnClick(func() { a.loadQQLog() })
	})
	ui.Dynamic(func() {
		lines := a.d.qqLog.Get()
		if len(lines) == 0 {
			ui.Text("（还没有输出。从控制台点「启动机器人」重启一次 NapCat 后，这里就能看到它的日志。）").Style(smallTxt)
			return
		}
		ui.Text(strings.Join(lines, "\n")).Style(monoTxt)
	})
}

func (a *app) loadQQLog() {
	a.goLoad(func() error {
		var r struct {
			Ok    bool     `json:"ok"`
			Lines []string `json:"lines"`
			Error string   `json:"error"`
		}
		// 注意：/api/qq/log 不在登录鉴权范围内时也能取，但统一走 apiGet
		if err := a.apiGet("/api/qq/log", &r); err != nil {
			return err
		}
		if !r.Ok {
			return fmt.Errorf("%s", r.Error)
		}
		lines := r.Lines
		if len(lines) > 80 {
			lines = lines[len(lines)-80:]
		}
		a.ctx.Post(func() { a.d.qqLog.Set(lines) })
		return nil
	})
}
