@echo off
REM Windows: double-click this file. Requires Docker Desktop to be running.
cd /d "%~dp0.."
where docker >nul 2>nul
if errorlevel 1 goto nodocker
docker info >nul 2>nul
if errorlevel 1 goto notrunning
set NEWENV=
if exist .env.local goto haveenv
powershell -NoProfile -Command "$c='0123456789abcdef'; function R($n){-join(1..$n|ForEach-Object{$c[(Get-Random -Maximum 16)]})}; ('DB_PASSWORD='+(R 32)),('CRON_SECRET='+(R 40)),'SMTP_URL=','MAIL_FROM=' | Out-File -Encoding ascii .env.local"
set NEWENV=1
:haveenv
docker compose -f docker-compose.local.yml --env-file .env.local up -d --build
if errorlevel 1 goto fail
echo Waiting for the app...
:wait
timeout /t 4 /nobreak >nul
docker compose -f docker-compose.local.yml --env-file .env.local exec -T app node -e "fetch('http://localhost:3000/api/me').then(r=>process.exit(r.status==401?0:1)).catch(()=>process.exit(1))"
if errorlevel 1 goto wait
if not defined NEWENV goto reseed
for /f %%p in ('powershell -NoProfile -Command "$c='0123456789abcdef'; -join(1..16|ForEach-Object{$c[(Get-Random -Maximum 16)]})"') do set PW=%%pAa#1
docker compose -f docker-compose.local.yml --env-file .env.local exec -T -e ADMIN_EMAIL=owner@tboo.local -e ADMIN_PASSWORD=%PW% app npm run seed
> OWNER-LOGIN.txt echo Email: owner@tboo.local
>> OWNER-LOGIN.txt echo Password: %PW%
echo.
echo Sign in with:  owner@tboo.local  /  %PW%
echo (saved in OWNER-LOGIN.txt - change the password after first login, then delete that file)
goto open
:reseed
docker compose -f docker-compose.local.yml --env-file .env.local exec -T app npm run seed
:open
start http://localhost:3000
pause
exit /b 0
:nodocker
echo Install Docker Desktop first: https://www.docker.com/products/docker-desktop
pause
exit /b 1
:notrunning
echo Docker Desktop is not running. Start it and run this again.
pause
exit /b 1
:fail
echo Build failed. See messages above.
pause
exit /b 1
