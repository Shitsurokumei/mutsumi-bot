@echo off
chcp 65001 >nul
title 睦子米 打包检查
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\check-package.ps1" %*
echo.
pause
