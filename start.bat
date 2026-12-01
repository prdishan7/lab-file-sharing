@echo off
cd /d "%~dp0"
if "%PORT%"=="" set PORT=7777
echo Starting Lab File Sharing Server on port %PORT%...
start "Lab File Sharing Server" cmd /k "node server.js"
timeout /t 2 /nobreak >nul
start "" http://localhost:%PORT%/teacher
