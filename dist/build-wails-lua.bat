@echo off
setlocal
cd /d "%~dp0.."

echo Assembling Wails\main\** into stuff\client\client.lua and stuff\server\server.lua ...
call npm run build:lua
if errorlevel 1 (
    echo.
    echo Assembly failed - see errors above.
    echo Nothing was written: a part is missing from Wails\main\order.json, listed but absent,
    echo or the assembled chunk does not compile.
    pause
    exit /b 1
)

echo.
echo Done. Edit the sources under Wails\main\ and re-run this before building or deploying.
echo build-wails-resource.bat runs this check on its own and refuses a stale artifact.
pause
