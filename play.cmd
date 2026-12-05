@echo off
setlocal
title Alloymarch
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [Alloymarch] Node.js was not found.
  echo  Install Node.js 20.19 or newer from https://nodejs.org/ and run this file again.
  echo.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [Alloymarch] npm was not found.
  echo  Reinstall Node.js with npm included, then run this file again.
  echo.
  pause
  exit /b 1
)

node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>20||(v[0]===20&&v[1]>=19)?0:1)"
if errorlevel 1 (
  echo.
  echo  [Alloymarch] Node.js 20.19 or newer is required. Found:
  node -v
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" goto install
if not exist "node_modules\.package-lock.json" goto install
goto run

:install
echo.
echo  [Alloymarch] Installing dependencies, this only happens on the first run...
echo.
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo  [Alloymarch] npm install failed. Check the output above.
  echo.
  pause
  exit /b 1
)

:run
echo.
echo  ============================================================
echo    ALLOYMARCH
echo    Client : http://localhost:5173
echo    Server : http://localhost:8787
echo    Stop   : press Ctrl+C in this window
echo  ============================================================
echo.
echo  Starting the client and match server. The browser should open
echo  automatically once Vite is ready.
echo.
call npm run play
if errorlevel 1 (
  echo.
  echo  [Alloymarch] The dev server exited with an error.
  echo.
  pause
)
endlocal
