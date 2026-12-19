@echo off
setlocal EnableExtensions
chcp 65001 >nul

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT=%STARTUP%\幻境行记桌面壁纸.lnk"
set "LEGACY_VBS=%STARTUP%\幻境行记桌面壁纸.vbs"

if /I "%~1"=="--dry-run" (
  echo [DRY-RUN] STARTUP=%STARTUP%
  echo [DRY-RUN] WILL_REMOVE=%SHORTCUT%
  exit /b 0
)

set "REMOVED=0"
if exist "%SHORTCUT%" (
  del /f /q "%SHORTCUT%"
  if not exist "%SHORTCUT%" (
    echo [完成] 已移除开机自启快捷方式：%SHORTCUT%
    set "REMOVED=1"
  ) else (
    echo [错误] 删除失败：%SHORTCUT%
    pause
    exit /b 1
  )
)

if exist "%LEGACY_VBS%" (
  del /f /q "%LEGACY_VBS%"
  set "REMOVED=1"
)

if "%REMOVED%"=="0" (
  echo [提示] 当前未安装《幻境行记》开机自启项，无需卸载。
)
pause
exit /b 0
