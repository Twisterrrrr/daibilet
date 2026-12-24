@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "..\daibilet-media-v3-qa\pilot-1-final\recalc.json" set "MEDIA_STUDIO_PILOT_DIR=%CD%\..\daibilet-media-v3-qa\pilot-1-final"
echo DAIBILET Media Studio: http://localhost:4177
start "" cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:4177"
node scripts\media-studio\server.mjs
pause
