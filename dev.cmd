@echo off
setlocal
cd /d "%~dp0"
node "%~dp0scripts\dev-runner.js"
exit /b %ERRORLEVEL%
