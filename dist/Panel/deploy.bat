@echo off
setlocal EnableDelayedExpansion

rem ===========================================================================
rem  Wails Panel - one-press production deploy
rem
rem  Ships the committed state of Panel/ to the production host as a new release
rem  directory, applies migrations, replaces the application containers and only
rem  then points `current` at it. Follows Panel/PRODUCTION.md's checklist.
rem
rem  The heavy lifting is in deploy-remote.sh next to this file; it is piped in
rem  over ssh and never stored on the server.
rem ===========================================================================

rem The key never lives in the repo: WAILS_DEPLOY_KEY wins, otherwise the first known location that exists.
set "SSH_KEY=%WAILS_DEPLOY_KEY%"
if not defined SSH_KEY if exist "%USERPROFILE%\Desktop\enigma-secure-server\enigma-secure-server\enigma_deploy" set "SSH_KEY=%USERPROFILE%\Desktop\enigma-secure-server\enigma-secure-server\enigma_deploy"
if not defined SSH_KEY set "SSH_KEY=D:\[ WICHTIG ]\ssh-keys\enigma-secure-server\enigma_deploy"
set "SSH_HOST=root@5.175.192.21"

rem Optional: only these application containers, e.g. `deploy.bat server web`. Without arguments
rem ingress-api, server and web are all replaced (plus coturn).
set "SERVICES=%*"

rem Repo root is two levels up from dist\Panel\
cd /d "%~dp0..\.."

echo.
echo  Wails Panel deploy
echo  ==================
echo.

rem --------------------------------------------------------------- tooling
where git >nul 2>&1 || (echo ERROR: git not found in PATH. & pause & exit /b 1)
where ssh >nul 2>&1 || (echo ERROR: ssh not found in PATH. & pause & exit /b 1)
where scp >nul 2>&1 || (echo ERROR: scp not found in PATH. & pause & exit /b 1)
where tar >nul 2>&1 || (echo ERROR: tar not found in PATH. & pause & exit /b 1)
if not exist "%SSH_KEY%" (
    echo ERROR: SSH key not found:
    echo   %SSH_KEY%
    echo Edit SSH_KEY at the top of this file if it moved.
    pause
    exit /b 1
)
if not exist "%~dp0deploy-remote.sh" (
    echo ERROR: deploy-remote.sh is missing next to this file.
    pause
    exit /b 1
)

rem --------------------------------------------------------------- what are we shipping
for /f "delims=" %%i in ('git rev-parse --short^=12 HEAD') do set "SHA=%%i"
for /f "delims=" %%i in ('git rev-parse --abbrev-ref HEAD') do set "BRANCH=%%i"
for /f "delims=" %%i in ('git log -1 --format^=%%s') do set "SUBJECT=%%i"
for /f "delims=" %%i in ('powershell -NoProfile -Command "(Get-Date).ToUniversalTime().ToString('yyyyMMddHHmmss')"') do set "STAMP=%%i"
set "RELEASE=%SHA%-deploy-%STAMP%"

echo   Host     : %SSH_HOST%
echo   Branch   : %BRANCH%
echo   Commit   : %SHA%  %SUBJECT%
echo   Release  : %RELEASE%
echo.

rem A release directory is named after a commit, so shipping uncommitted work would make that
rem name a lie - and a later deploy from git would silently revert whatever was only local.
rem Scoped to Panel/ because that is all that ships, and deliberately includes untracked files:
rem a new file you forgot to commit is exactly the one that would go missing without a word.
set "DIRTY="
for /f "delims=" %%i in ('git status --porcelain -- Panel') do set "DIRTY=1"
if defined DIRTY (
    echo   WARNING: Panel/ has uncommitted or untracked changes. Only committed work
    echo            is deployed, so these will NOT be on the server:
    echo.
    git status --short -- Panel
    echo.
)

rem Deploying something that is not on the remote makes the release unreproducible later.
git rev-parse --verify --quiet "origin/%BRANCH%" >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%i in ('git rev-list --count "origin/%BRANCH%..HEAD"') do set "AHEAD=%%i"
    if not "!AHEAD!"=="0" (
        echo   WARNING: !AHEAD! commit^(s^) are not pushed to origin/%BRANCH% yet.
        echo.
    )
)

if defined SERVICES (
    echo   This will: stage a new release, back up the database, run migrations,
    echo              rebuild and replace ONLY: %SERVICES%
    echo              `current` is not moved for a partial deploy.
) else (
    echo   This will: stage a new release, back up the database, run migrations,
    echo              rebuild and replace web/server/ingress-api and coturn, then
    echo              point `current` at it once the health checks pass.
    echo.
    echo   Recreating coturn drops any live multistream connection.
)
echo.
echo   While web or server are swapped, wailsac.eu shows the maintenance page.
echo.

choice /c YN /n /m "  Deploy to production now? [Y/N] "
if errorlevel 2 (
    echo.
    echo   Cancelled. Nothing was changed.
    pause
    exit /b 0
)
echo.

rem --------------------------------------------------------------- package
set "TARFILE=%TEMP%\wails-panel-%RELEASE%.tar"
echo [1/3] Packaging committed Panel/ ...
rem map-tiles are 318 MB of static images that never change; the server hardlinks them from the
rem previous release instead, which is why this archive is ~12 MB rather than ~340 MB.
git archive --format=tar -o "%TARFILE%" HEAD Panel ":(exclude)Panel/apps/web/public/map-tiles"
if errorlevel 1 (
    echo ERROR: git archive failed.
    pause
    exit /b 1
)
for %%A in ("%TARFILE%") do echo       %%~zA bytes

rem --------------------------------------------------------------- upload
echo [2/3] Uploading ...
rem Root-owned 0700 directory. A predictable name in the world-writable /tmp let another local
rem account pre-create the file and swap it between upload and extraction.
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=accept-new "%SSH_HOST%" "install -d -m 700 /root/wails-deploy"
if errorlevel 1 (
    echo ERROR: could not create the remote upload directory.
    del /q "%TARFILE%" 2>nul
    pause
    exit /b 1
)
scp -i "%SSH_KEY%" -o StrictHostKeyChecking=accept-new "%TARFILE%" "%SSH_HOST%:/root/wails-deploy/wails-panel-%RELEASE%.tar"
if errorlevel 1 (
    echo ERROR: upload failed.
    del /q "%TARFILE%" 2>nul
    pause
    exit /b 1
)
del /q "%TARFILE%" 2>nul

rem --------------------------------------------------------------- deploy
echo [3/3] Deploying ...
echo.
rem `tr -d '\r'` because this repo is checked out with CRLF on Windows and bash would otherwise
rem choke on the carriage returns in the piped script.
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=accept-new "%SSH_HOST%" ^
    "SERVICES='%SERVICES%' RELEASE='%RELEASE%' TARBALL='/root/wails-deploy/wails-panel-%RELEASE%.tar' bash -c 'tr -d \"\r\" | bash -s'" < "%~dp0deploy-remote.sh"
set "RC=%errorlevel%"

echo.
if not "%RC%"=="0" (
    echo  ============================================
    echo   DEPLOY FAILED - see the output above.
    echo   `current` was only moved if the health
    echo   checks passed, so production is either on
    echo   the new release or untouched.
    echo  ============================================
    pause
    exit /b %RC%
)

echo  ============================================
echo   Deploy complete: %RELEASE%
echo  ============================================
pause
exit /b 0
