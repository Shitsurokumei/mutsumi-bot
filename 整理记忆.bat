@echo off
chcp 65001>nul
title 整理记忆
cd /d "%~dp0"
echo.
echo   正在把主号私聊整理进长期记忆...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ingest-memory.ps1"
echo.
echo   整理完成。要让新记忆生效，请重启机器人（先停止再启动）。
echo.
pause
