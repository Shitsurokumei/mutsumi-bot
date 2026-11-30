@echo off
rem NapCat WebUI in an app-mode window
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\open-webui.ps1"
if errorlevel 1 pause