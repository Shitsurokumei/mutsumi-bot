@echo off
chcp 65001>nul
title QQ 机器人 - 停止
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-bot.ps1"
echo.
pause
