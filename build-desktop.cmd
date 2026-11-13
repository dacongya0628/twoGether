@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node "%~dp0deploy\build-desktop.cjs" %*
set "build_exit_code=%errorlevel%"
echo.
if not "%build_exit_code%"=="0" echo Build failed. See the error above and deploy/DESKTOP_RELEASE.md.
pause
exit /b %build_exit_code%
