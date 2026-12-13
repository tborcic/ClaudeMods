@echo off
rem Double-click to install the mods. Pass -Uninstall to remove them.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set result=%errorlevel%
pause
exit /b %result%
