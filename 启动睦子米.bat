@echo off
chcp 65001>nul
title QQ 机器人启动器
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-bot.ps1"
if errorlevel 1 pause
