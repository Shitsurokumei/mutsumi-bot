package main

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// 不联网也能把界面画出来：入口在「状态」，三个页签都能切。
func TestView(t *testing.T) {
	a := newApp()
	tt := ui.NewTester(a.view, 420, 760)

	if !tt.HasText("睦子米") {
		t.Fatalf("标题没画出来，texts=%q", tt.Texts())
	}
	if !tt.HasText("机器人状态") {
		t.Fatalf("默认页不是「状态」，texts=%q", tt.Texts())
	}

	if err := tt.Click("QQ 登录"); err != nil {
		t.Fatalf("切到 QQ 登录页失败: %v", err)
	}
	if !tt.HasText("用手机 QQ 登录") {
		t.Fatalf("QQ 登录页没显示，texts=%q", tt.Texts())
	}

	if err := tt.Click("设置"); err != nil {
		t.Fatalf("切到设置页失败: %v", err)
	}
	if !tt.HasText("主机地址") {
		t.Fatalf("设置页没显示，texts=%q", tt.Texts())
	}

	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("有信号在绑定之外被读了一次: %v", u)
	}
}

func TestNormalizeBase(t *testing.T) {
	cases := map[string]string{
		"192.168.1.5":           "http://192.168.1.5:6702",
		"192.168.1.5:6702/":     "http://192.168.1.5:6702",
		"http://100.64.0.9:6702": "http://100.64.0.9:6702",
		"100.64.0.9:7000":       "http://100.64.0.9:7000",
	}
	for in, want := range cases {
		if got := normalizeBase(in); got != want {
			t.Errorf("normalizeBase(%q) = %q, want %q", in, got, want)
		}
	}
}
