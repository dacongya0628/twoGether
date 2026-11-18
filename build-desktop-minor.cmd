@echo off
call "%~dp0build-desktop.cmd" --minor %*
exit /b %errorlevel%
