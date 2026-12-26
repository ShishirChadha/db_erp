// The pen drive's repair menu, db\fix.cmd (2026-12-26): for a customer's Windows
// that won't start. Two ways in:
//   - Windows' own recovery (Troubleshoot > Advanced options > Command Prompt):
//     type  D:\db\fix  (the pen drive's letter).
//   - booting the DB pen drive: R on the install screen (deploy.ts) calls it.
//
// It never erases anything. A change is made only after the person picks it
// and types Y, and the registry file is backed up first (SYSTEM.dbbak, never
// overwritten), so option 3 can put it back. A registry file left loaded by an
// earlier hand-typed try is unloaded first (it is locked while loaded). Everything it sees and does is
// appended to db\fix-log.txt on the pen drive, to be read back at the shop.
//
// Plain cmd.exe batch (no PowerShell in recovery / Setup), ASCII only. It is
// also CALLed from deploy.cmd, which runs with delayed expansion on, hence
// DisableDelayedExpansion below. Keep the DB-FIX-V1 marker: the menu's stick
// refresh (launcher.ts STICK_FILES) checks for it.

const FIX_CMD = String.raw`@echo off
rem DB-FIX-V1 -- DB pen drive: repair a Windows that won't start.
setlocal EnableExtensions DisableDelayedExpansion
set "STICK=%~d0"
set "LOG=%~d0\db\fix-log.txt"
if not defined TEMP set "TEMP=X:\Windows\Temp"
if not exist "%TEMP%\" mkdir "%TEMP%" >nul 2>&1
set "MAKER=" & set "MODEL="
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v SystemManufacturer 2^>nul ^| find "REG_SZ"') do set "MAKER=%%b"
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v SystemProductName 2^>nul ^| find "REG_SZ"') do set "MODEL=%%b"

:menu
call :findwin
cls
echo.
echo   DB pen drive - repair a Windows that won't start
echo   -------------------------------------------------
echo   Laptop : %MAKER% %MODEL%
if defined WINDRV echo   Windows: found on %WINDRV%
if not defined WINDRV echo   Windows: NOT found on any drive
echo.
echo     1 = Collect info only, nothing is changed
echo     2 = Blue screen INACCESSIBLE_BOOT_DEVICE after switching the BIOS
echo         from RAID On to AHCI: turn on Windows' own AHCI / NVMe driver
echo     3 = Undo 2: put back the registry backup, then set the BIOS back to RAID On
echo     0 = Exit
echo.
set "A="
set /p "A=  Your choice: "
if "%A%"=="1" goto collect
if "%A%"=="2" goto ahci
if "%A%"=="3" goto undo
if "%A%"=="0" goto done
goto menu

:collect
call :head "1 collect info"
call :diag
goto finished

:ahci
if not defined WINDRV goto nowin
echo.
echo   First set the BIOS to AHCI (Dell: F2 ^> System Configuration ^> SATA Operation).
echo   The registry file is backed up before anything is changed.
set "A="
set /p "A=  Type Y to go ahead: "
if /i not "%A%"=="Y" goto menu
call :head "2 AHCI driver"
call :freehive
if not exist "%WINDRV%\Windows\System32\config\SYSTEM.dbbak" copy "%WINDRV%\Windows\System32\config\SYSTEM" "%WINDRV%\Windows\System32\config\SYSTEM.dbbak" >> "%LOG%" 2>&1
if not exist "%WINDRV%\Windows\System32\config\SYSTEM.dbbak" (
  echo ERROR: backup failed, nothing changed >> "%LOG%"
  echo   Backup failed - nothing was changed.
  goto finished
)
echo Backup: %WINDRV%\Windows\System32\config\SYSTEM.dbbak >> "%LOG%"
reg load HKLM\DBOFF "%WINDRV%\Windows\System32\config\SYSTEM" >> "%LOG%" 2>&1
if errorlevel 1 (
  echo ERROR: reg load failed, nothing changed >> "%LOG%"
  echo   Could not open the registry - nothing was changed.
  goto finished
)
echo --- Select --- >> "%LOG%"
reg query HKLM\DBOFF\Select >> "%LOG%" 2>&1
echo --- BEFORE --- >> "%LOG%"
call :drivers
for %%c in (001 002 003) do reg query HKLM\DBOFF\ControlSet%%c\Services >nul 2>&1 && call :setahci %%c
echo --- AFTER --- >> "%LOG%"
call :drivers
reg unload HKLM\DBOFF >> "%LOG%" 2>&1
call :diag
echo.
echo   Done. Keep the BIOS on AHCI, type  exit  and choose Continue
echo   (or just restart if you came from the pen drive's install screen).
goto finished

:undo
set "UDRV="
for %%d in (C D E F G H I J K L M N O P) do if not defined UDRV if /i not "%%d:"=="%STICK%" if exist "%%d:\Windows\System32\config\SYSTEM.dbbak" set "UDRV=%%d:"
if not defined UDRV (
  echo.
  echo   No backup found - nothing to undo.
  goto finished
)
call :head "3 undo"
call :freehive
copy /y "%UDRV%\Windows\System32\config\SYSTEM.dbbak" "%UDRV%\Windows\System32\config\SYSTEM" >> "%LOG%" 2>&1
echo Restored %UDRV%\Windows\System32\config\SYSTEM from SYSTEM.dbbak >> "%LOG%"
echo.
echo   Registry put back. Set the BIOS back to RAID On, then restart.
goto finished

:nowin
echo.
echo   Windows was not found on this laptop's disks, so there is nothing to repair.
call :head "Windows not found"
call :diag
goto finished

:finished
echo ==== end %time% ==== >> "%LOG%"
echo.
echo   Log saved on the pen drive: db\fix-log.txt
echo   Still not starting? Bring the pen drive back to the shop.
echo.
pause
goto menu

:done
endlocal
goto :eof

rem ---------------- helpers ----------------
:findwin
set "WINDRV="
for %%d in (C D E F G H I J K L M N O P) do if not defined WINDRV if /i not "%%d:"=="%STICK%" if exist "%%d:\Windows\System32\config\SYSTEM" set "WINDRV=%%d:"
goto :eof

:head
echo. >> "%LOG%"
echo ==== DB fix %~1 - %date% %time% ==== >> "%LOG%"
echo Laptop: %MAKER% %MODEL% >> "%LOG%"
echo Windows drive: %WINDRV%   Pen drive: %STICK% >> "%LOG%"
goto :eof

:freehive
rem A registry file still loaded from an earlier try (e.g. a hand-typed
rem "reg load HKLM\OFF ...") is locked: copy then fails with "being used by
rem another process". Unload every HKLM key that isn't recovery's own.
echo --- loaded registry keys --- >> "%LOG%"
reg query HKLM >> "%LOG%" 2>&1
for /f "tokens=2 delims=\" %%k in ('reg query HKLM 2^>nul ^| find /i "HKEY_LOCAL_MACHINE"') do call :unloadone "%%k"
goto :eof

:unloadone
if "%~1"=="" goto :eof
for %%s in (BCD00000000 HARDWARE SAM SECURITY SOFTWARE SYSTEM COMPONENTS DRIVERS SCHEMA ELAM) do if /i "%~1"=="%%s" goto :eof
echo Unloading leftover HKLM\%~1 >> "%LOG%"
reg unload "HKLM\%~1" >> "%LOG%" 2>&1
goto :eof

:drivers
for %%c in (001 002) do for %%s in (storahci stornvme iaStorAC iaStorAVC iaStorV iaStorVD) do (
  echo [ControlSet%%c %%s] >> "%LOG%"
  reg query HKLM\DBOFF\ControlSet%%c\Services\%%s /v Start >> "%LOG%" 2>&1
  reg query HKLM\DBOFF\ControlSet%%c\Services\%%s\StartOverride >> "%LOG%" 2>&1
)
goto :eof

:setahci
echo Fixing ControlSet%1 >> "%LOG%"
reg add HKLM\DBOFF\ControlSet%1\Services\storahci /v Start /t REG_DWORD /d 0 /f >> "%LOG%" 2>&1
reg delete HKLM\DBOFF\ControlSet%1\Services\storahci\StartOverride /f >> "%LOG%" 2>&1
reg query HKLM\DBOFF\ControlSet%1\Services\stornvme >nul 2>&1 && reg add HKLM\DBOFF\ControlSet%1\Services\stornvme /v Start /t REG_DWORD /d 0 /f >> "%LOG%" 2>&1
reg query HKLM\DBOFF\ControlSet%1\Services\stornvme\StartOverride >nul 2>&1 && reg delete HKLM\DBOFF\ControlSet%1\Services\stornvme\StartOverride /f >> "%LOG%" 2>&1
goto :eof

:diag
echo --- volumes --- >> "%LOG%"
echo list vol> "%TEMP%\dbfixdp.txt"
diskpart /s "%TEMP%\dbfixdp.txt" >> "%LOG%" 2>&1
echo --- boot config --- >> "%LOG%"
bcdedit /enum >> "%LOG%" 2>&1
if not defined WINDRV goto :eof
echo --- storage driver files, oldest first --- >> "%LOG%"
dir /od "%WINDRV%\Windows\System32\drivers\iaStor*" >> "%LOG%" 2>&1
dir /od "%WINDRV%\Windows\System32\drivers\stor*.sys" >> "%LOG%" 2>&1
dir /od /ad "%WINDRV%\Windows\System32\DriverStore\FileRepository\iastor*" >> "%LOG%" 2>&1
echo --- pending update --- >> "%LOG%"
dir "%WINDRV%\Windows\WinSxS\pending.xml" >> "%LOG%" 2>&1
echo --- SrtTrail --- >> "%LOG%"
type "%WINDRV%\Windows\System32\Logfiles\Srt\SrtTrail.txt" >> "%LOG%" 2>&1
goto :eof
`

const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')
export function buildFixCmd(): string { return crlf(FIX_CMD) }
