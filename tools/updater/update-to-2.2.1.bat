@echo off
chcp 65001 >nul
title Mutsumi 2.1.0 to 2.2.1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-to-2.2.1.ps1"
