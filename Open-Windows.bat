@echo off
rem Double-click to open Research Orchestrator on Windows. Everything it needs comes with this folder.
title Research Orchestrator
cd /d "%~dp0"
if not exist scripts\app.mjs (
  echo Extract the whole zip first, then double-click Open-Windows.bat in the extracted folder.
  pause
  exit /b 1
)
if not exist bundled goto open
fc /b bundled\version.txt tools\version.txt >nul 2>nul && goto open
echo Preparing...
if not exist tools mkdir tools
for %%f in (bundled\win-x64\*.zip) do "%SystemRoot%\System32\tar.exe" -xf "%%f" -C tools || goto failed
copy /y bundled\version.txt tools\version.txt >nul
:open
tools\node.exe scripts\app.mjs %*
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
