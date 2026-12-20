package main

import (
	"os/exec"
	"syscall"
)

// tryHideWindow 让启动的控制台窗口隐藏（仅 Windows 生效）。
func tryHideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}
