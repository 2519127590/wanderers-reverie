@echo off
setlocal EnableExtensions
chcp 65001 >nul

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PY="
if defined HJ_PYTHON if exist "%HJ_PYTHON%" set "PY=%HJ_PYTHON%"
if not defined PY if exist "D:\python\python.exe" set "PY=D:\python\python.exe"
if not defined PY for /f "delims=" %%P in ('where python.exe 2^>nul') do if not defined PY set "PY=%%P"
set "HOST=%ROOT%\desktop\host.pyw"

if /I "%~1"=="--dry-run" (
  echo [DRY-RUN] PY=%PY%
  echo [DRY-RUN] HOST=%HOST%
  echo [DRY-RUN] CMD="%PY%" "%HOST%" --stop
  exit /b 0
)

if not defined PY (
  echo [错误] 未找到 Python。请先安装 Python 3.11+ 并执行：pip install -r requirements.txt
  pause
  exit /b 1
)

if not exist "%HOST%" (
  echo [错误] 未找到桌面宿主脚本：%HOST%
  pause
  exit /b 1
)

"%PY%" "%HOST%" --stop
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [提示] 停止桌面壁纸时返回错误码 %RC%，请查看 desktop\host.log
  pause
)
exit /b %RC%
