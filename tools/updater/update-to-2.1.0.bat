@echo off
chcp 65001 >nul
title Mutsumi 2.0.2 to 2.1.0
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-to-2.1.0.ps1"
