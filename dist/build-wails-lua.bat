@echo off
setlocal
cd /d "%~dp0.."

echo Assembling Wails\main\** into dist\lua\client.lua and dist\lua\server.lua ...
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
echo Done. The two chunks are NOT written back into Wails\ - that folder holds only
echo hand-maintained files. build-wails-resource.bat runs this step itself and copies
echo the result into dist\Wails\stuff\ at the paths the integrity list expects.
pause
