@echo off
rem Double-click on Windows.
cd /d "%~dp0"
if not exist start.mjs (
  echo Extract the whole zip first, then double-click Start.bat in the extracted folder.
  pause
  exit /b 1
)
set "NODE=node"
if exist "tools\node.exe" set "NODE=%~dp0tools\node.exe"
"%NODE%" start.mjs %*
if errorlevel 1 pause
