@echo off
title Disconnect RDP ^& Keep Desktop GUI Alive (OutLaws ALP)
:: Transfers the active Remote Desktop session to the local virtual console so
:: headed Playwright Chromium keeps rendering 24/7 after closing your RDP window.

net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

for /f "skip=1 tokens=3" %%s in ('query user %USERNAME%') do (
    echo Disconnecting RDP session %%s to active console (GUI stays alive)...
    %windir%\System32\tscon.exe %%s /dest:console
)
