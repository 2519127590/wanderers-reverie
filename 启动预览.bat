@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

set "ROOT=%~dp0"
set "INDEX=%ROOT%index.html"

if not exist "%INDEX%" (
  echo [错误] 未找到 "%INDEX%"，请确认脚本位于《幻境行记》工程根目录。
  pause
  exit /b 1
)

rem 将本地路径转为标准 file:/// URI（兼容中文与空格路径）
set "URL="
for /f "usebackq delims=" %%U in (`powershell -NoProfile -Command "[System.Uri]::new((Resolve-Path -LiteralPath $env:INDEX).Path).AbsoluteUri" 2^>nul`) do (
  set "URL=%%U"
)
if not defined URL (
  set "TMP_PATH=%INDEX:\=/%"
  set "URL=file:///!TMP_PATH!"
)

rem 查找 Microsoft Edge
set "EDGE="
for %%P in (
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
) do (
  if not defined EDGE if exist %%~P set "EDGE=%%~P"
)
if not defined EDGE (
  for /f "delims=" %%E in ('where msedge.exe 2^>nul') do (
    if not defined EDGE set "EDGE=%%E"
  )
)

if /i "%~1"=="--dry-run" (
  echo EDGE=!EDGE!
  echo URL=!URL!
  endlocal
  exit /b 0
)

if defined EDGE (
  start "" "!EDGE!" --app="!URL!" --window-size=1920,1080
) else (
  start "" "%INDEX%"
)

endlocal
exit /b 0
