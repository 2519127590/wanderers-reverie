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
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT=%STARTUP%\幻境行记桌面壁纸.lnk"

if /I "%~1"=="--dry-run" (
  echo [DRY-RUN] 仅作用于当前用户启动目录，不修改 HKLM 注册表
  echo [DRY-RUN] STARTUP=%STARTUP%
  echo [DRY-RUN] SHORTCUT=%SHORTCUT%
  echo [DRY-RUN] TARGET=%PYW%
  echo [DRY-RUN] ARGS="%HOST%"
  echo [DRY-RUN] WORKDIR=%ROOT%
  exit /b 0
)

if not defined PYW (
  echo [错误] 未找到 Python。请先安装 Python 3.11+ 并执行：pip install -r requirements.txt
  pause
  exit /b 1
)

if not exist "%HOST%" (
  echo [错误] 未找到桌面宿主脚本：%HOST%
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:SHORTCUT); $s.TargetPath=$env:PYW; $s.Arguments=('\"'+$env:HOST+'\"'); $s.WorkingDirectory=$env:ROOT; $s.Description='HJWallpaper Desktop Host'; $s.WindowStyle=7; $s.Save()"

if errorlevel 1 (
  echo [错误] 创建开机自启快捷方式失败。
  pause
  exit /b 1
)

echo [完成] 已在当前用户「启动」文件夹创建开机自启快捷方式：
echo        %SHORTCUT%
echo （仅对当前用户生效，未修改任何系统注册表；可随时运行「卸载开机自启.bat」移除。）
pause
exit /b 0
