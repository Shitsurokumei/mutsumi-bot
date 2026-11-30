@echo off
chcp 65001>nul
title 睦子米 - 控制台
cd /d "%~dp0"
set "PORT=6702"
if exist "%~dp0panel-data\panel-port.txt" set /p PORT=<"%~dp0panel-data\panel-port.txt"
start "" "http://127.0.0.1:%PORT%"
