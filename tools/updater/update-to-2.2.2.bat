@echo off
chcp 65001 >nul
title Mutsumi 2.2.1 to 2.2.2
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-to-2.2.2.ps1"
