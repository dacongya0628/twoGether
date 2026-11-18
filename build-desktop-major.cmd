@echo off
call "%~dp0build-desktop.cmd" --major %*
exit /b %errorlevel%
