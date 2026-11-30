@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "URL=%~1"
if "%URL%"=="" set /p URL=粘贴网页链接后回车：
if "%URL%"=="" goto :end

echo.
node "tools\gallery-fetch.js" "%URL%" %2 %3 %4 %5 %6 %7
echo.

:end
pause
