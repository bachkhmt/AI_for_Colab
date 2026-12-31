@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required.
  pause
  exit /b 1
)
node -e "require.resolve('ws'); require.resolve('yauzl'); require.resolve('pdfjs-dist/legacy/build/pdf.mjs'); require.resolve('@opencode-ai/sdk/v2/client')" >nul 2>nul
if errorlevel 1 (
  call npm.cmd install
  if errorlevel 1 (pause & exit /b 1)
)
node scripts\setup.mjs
if errorlevel 1 (pause & exit /b 1)
node bridge\server.mjs
if errorlevel 1 pause
