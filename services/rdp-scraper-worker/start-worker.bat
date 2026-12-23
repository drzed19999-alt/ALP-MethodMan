@echo off
setlocal EnableDelayedExpansion
title OutLaws ALP - RDP Scraper Worker
color 0E
cd /d "%~dp0"

if not exist "config.json" (
    echo [ERROR] config.json not found in %~dp0
    echo Run remote setup from the ALP Admin Dashboard first.
    pause
    exit /b 1
)

:: Extract scraper_dir from config.json using PowerShell
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "(Get-Content 'config.json' -Raw | ConvertFrom-Json).scraper_dir"`) do (
    set "SCRAPER_DIR=%%P"
)
if "%SCRAPER_DIR%"=="" set "SCRAPER_DIR=C:\ZkStatTion\Scrapers\rocketreach.co"

set "VENV_PY=%SCRAPER_DIR%\.venv\Scripts\python.exe"
if not exist "%VENV_PY%" (
    echo [INFO] Virtualenv not found at "%VENV_PY%", checking system Python...
    where python >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Python is not installed. Run "Setup ^& Provision RDP" from ALP Panel.
        pause
        exit /b 1
    )
    python -m venv "%SCRAPER_DIR%\.venv"
)

:: Ensure lightweight Socket.IO client packages exist
"%VENV_PY%" -c "import socketio, websocket, requests, playwright" >nul 2>&1
if errorlevel 1 (
    echo [INFO] Installing missing Python packages into .venv...
    "%VENV_PY%" -m pip install "playwright>=1.49" "python-socketio[client]>=5.11" "websocket-client>=1.7" "requests>=2.31" --quiet
)

:loop
"%VENV_PY%" "%~dp0worker.py"
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="2" (
    pause
    exit /b 2
)
echo.
echo [WARN] Worker exited (code %EXIT_CODE%). Restarting in 5 seconds...
timeout /t 5 /nobreak >nul
goto loop
