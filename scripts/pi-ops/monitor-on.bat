@echo off
rem Turn the MIMO kiosk screen ON. Double-click, or: monitor-on.bat [SV-003]
rem Needs: Tailscale signed in, Python 3, and pi-hosts.env next to this file.
setlocal
chcp 65001 >nul
set PYTHONUTF8=1
set "PY=python"
where py >nul 2>nul && set "PY=py -3"
%PY% -c "import paramiko" >nul 2>nul || %PY% -m pip install -r "%~dp0requirements.txt"
%PY% "%~dp0monitor_on.py" %*
set "RC=%ERRORLEVEL%"
pause
exit /b %RC%
