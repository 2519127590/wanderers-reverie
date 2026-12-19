@echo off
setlocal EnableExtensions
chcp 65001 >nul

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PYW="
if defined HJ_PYTHON if exist "%HJ_PYTHON%" set "PYW=%HJ_PYTHON%"
if not defined PYW if exist "D:\python\pythonw.exe" set "PYW=D:\python\pythonw.exe"
if not defined PYW for /f "delims=" %%P in ('where pythonw.exe 2^>nul') do if not defined PYW set "PYW=%%P"
if not defined PYW for /f "delims=" %%P in ('where python.exe 2^>nul') do if not defined PYW set "PYW=%%P"
set "HOST=%ROOT%\desktop\host.pyw"

if /I "%~1"=="--dry-run" (
  echo [DRY-RUN] PYW=%PYW%
  echo [DRY-RUN] HOST=%HOST%
  if not defined PYW (
    echo [ERROR] 未找到 Python（已检查 HJ_PYTHON、D:\python 与 PATH）
    exit /b 1
  )
  if not exist "%HOST%" (
    echo [ERROR] 未找到 %HOST%
    exit /b 1
  )
  echo [DRY-RUN] OK: start "" "%PYW%" "%HOST%"
  exit /b 0
)

if not defined PYW (
  echo [错误] 未找到 Python。请先安装 Python 3.11+ 并执行：pip install -r requirements.txt
  echo        本脚本依次尝试：环境变量 HJ_PYTHON、D:\python\pythonw.exe、PATH 中的 pythonw.exe / python.exe
  pause
  exit /b 1
)

"%PYW%" -c "import webview, win32api" >nul 2>&1
if errorlevel 1 (
  echo [错误] 当前 Python 缺少桌面宿主依赖（pywebview / pywin32）。
  echo         请先执行：pip install -r requirements.txt
  pause
  exit /b 1
)

if not exist "%HOST%" (
  echo [错误] 未找到桌面宿主脚本：%HOST%
  pause
  exit /b 1
)

start "" /D "%ROOT%" "%PYW%" "%HOST%" %*
exit /b 0
