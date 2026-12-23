@echo off
rem Klik dua kali di Windows.
cd /d "%~dp0"
if not exist mulai.mjs (
  echo Ekstrak dulu seluruh isi zip, lalu klik Mulai.bat di folder hasil ekstrak.
  pause
  exit /b 1
)
set "NODE=node"
if exist "alat\node.exe" set "NODE=%~dp0alat\node.exe"
"%NODE%" mulai.mjs %*
if errorlevel 1 pause
