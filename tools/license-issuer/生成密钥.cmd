@echo off
setlocal
chcp 65001 >nul
set "command=keygen"
if "%~1"=="issue" set "command=issue"
where.exe node.exe >nul 2>&1
if not errorlevel 1 (
  set "runtime=node.exe"
  goto run
)
if exist "%ProgramFiles%\nodejs\node.exe" (
  set "runtime=%ProgramFiles%\nodejs\node.exe"
  goto run
)
if exist "%~dp0..\..\node_modules\electron\dist\electron.exe" (
  set "runtime=%~dp0..\..\node_modules\electron\dist\electron.exe"
  set "ELECTRON_RUN_AS_NODE=1"
  if "%command%"=="issue" (
    rem Electron loses console stdin on Windows. Check the original handle before launch.
    "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "exit [int][Console]::IsInputRedirected"
    if not errorlevel 1 set "command=issue --console-input"
  )
  goto run
)
for /f "tokens=2 delims='" %%M in ('findstr.exe /c:"issuerRuntimeMissing:" "%~dp0..\..\src\ui\messages-zh-cn.js"') do echo %%M
set "result=1"
goto finish
:run
"%runtime%" "%~dp0issue.cjs" %command%
set "result=%errorlevel%"
:finish
pause
exit /b %result%
