@echo off
rem Mutsumi console: launch the standalone window silently
cd /d "%~dp0"
start "" /b powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0tools\open-panel.ps1"