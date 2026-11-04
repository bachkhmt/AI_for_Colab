@echo off
setlocal
cd /d "%~dp0"
node scripts\install-autostart.mjs --uninstall
pause
