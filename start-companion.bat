@echo off
title Companion
cd /d "%~dp0pet"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is needed. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist "node_modules\electron\package.json" (
  echo First run: downloading the window framework. This takes a minute.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo The download failed. Check your internet connection and run this again.
    pause
    exit /b 1
  )
)
rem Newer versions of the framework fetch their program file separately.
if not exist "node_modules\electron\dist\electron.exe" call node node_modules\electron\install.js
start "" "node_modules\electron\dist\electron.exe" .
