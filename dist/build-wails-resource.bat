@echo off
setlocal
cd /d "%~dp0.."

echo Building obfuscated Wails resource into dist\Wails ...
call npm run build:resource
if errorlevel 1 (
    echo.
    echo Build failed - see errors above.
    pause
    exit /b 1
)

echo.
echo Done. Obfuscated resource is in dist\Wails\
echo Reminder: the Lua files are still verbatim - upload disturaph-v15*.lua to Luraph v15.1 (manual),
echo see dist\Wails\OBFUSCATION-TODO.txt before deploying.
pause
