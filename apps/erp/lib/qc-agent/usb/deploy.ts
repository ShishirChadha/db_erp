// The install pen drive's boot screen. The pen drive boots the Windows Setup
// environment from Microsoft's own ISO (boot.wim), with one change made on the
// server (scripts/pendrive/build-bundle.sh): winpeshl.ini runs dbstart.cmd
// instead of Windows Setup. dbstart.cmd finds the pen drive and runs
// \db\deploy.cmd from it -- this file.
//
// deploy.cmd shows the laptop and its disk, waits for ONE keypress
// (1 = Windows 11 Pro, 2 = Windows 10 Pro, N = cancel, R = the repair menu
// db\fix.cmd from fix-cmd.ts, which erases nothing), erases the internal
// disk, copies what it needs onto it, says "remove the pen drive", and installs
// from the laptop's own copy with DISM + bcdboot -- the same tools a technician
// uses to install Windows by hand from Setup's command prompt.
//
// Plain cmd.exe batch (the Setup environment has no PowerShell). ASCII only,
// apart from one BEL character (0x07) for the beep.

const BEL = '\u0007'

const DEPLOY_CMD = String.raw`@echo off
rem cmd.exe reads a batch file line by line WHILE it runs. This one is told to
rem pull the pen drive out half way, so it first copies itself into WinPE's RAM
rem disk (X:) and continues from that copy (batch chaining, no "call": the copy
rem on the pen drive is never read again).
set "DBARG=%~1"
if not defined DBARG set "DBARG=%~d0"
if /i "%~d0"=="X:" goto :inram
copy /y "%~f0" "X:\dbdeploy.cmd" >nul
if exist "X:\dbdeploy.cmd" "X:\dbdeploy.cmd" "%DBARG%"
echo   Could not copy the install screen into memory. Restart from the pen drive.
pause
exit /b
:inram
setlocal EnableExtensions EnableDelayedExpansion
set "USB=%DBARG%"
if not defined TEMP set "TEMP=X:\Windows\Temp"
if not exist "%TEMP%\" mkdir "%TEMP%" >nul 2>&1
set "DB=%USB%\db"
title DB pen drive - install Windows
color 0F
cls
echo.
echo   DB pen drive - install Windows
echo   ------------------------------
echo.

rem Storage drivers some newer Intel laptops need (RST / VMD): .inf files in db\drivers
if exist "%DB%\drivers\" for /r "%DB%\drivers" %%f in (*.inf) do drvload "%%f" >nul 2>&1

rem ---- the laptop (Setup's boot system has no wmic: read the BIOS strings from the registry) ----
set "MAKER=" & set "MODEL=" & set "MVER=" & set "SERIAL=(shown in Auto Check)"
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v SystemManufacturer 2^>nul ^| find "REG_SZ"') do set "MAKER=%%b"
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v SystemProductName 2^>nul ^| find "REG_SZ"') do set "MODEL=%%b"
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v SystemVersion 2^>nul ^| find "REG_SZ"') do set "MVER=%%b"

rem ---- the BIOS clock: Windows' files take their dates from it. Installed with
rem a wrong year (a Precision "installed on 9/10/2097", 2026-12-29), licensed
rem software like ANSYS refuses to start for good. Only the year is checked:
rem %date%'s layout depends on the language, but the year is its one 4-digit part.
rem @@YEAR@@ is the year the ERP made this file (buildDeployCmd). ----
set "CLKYEAR=" & set "CLOCKBAD="
set "DT=%date%"
if defined DT set "DT=!DT:/= !"
if defined DT set "DT=!DT:-= !"
if defined DT set "DT=!DT:.= !"
if defined DT for %%t in (!DT!) do if not defined CLKYEAR (
  set "TK=%%t"
  if "!TK:~4!"=="" if not "!TK:~3!"=="" (
    set /a "TN=0"
    set /a "TN=%%t" 2>nul
    if !TN! GEQ 1980 set "CLKYEAR=!TN!"
  )
)
if defined CLKYEAR if !CLKYEAR! LSS @@YEAR@@ set "CLOCKBAD=1"
if defined CLKYEAR if !CLKYEAR! GTR @@YEARMAX@@ set "CLOCKBAD=1"

rem ---- UEFI or legacy BIOS ----
wpeutil UpdateBootInfo >nul 2>&1
set "FW=UEFI"
for /f "tokens=3" %%a in ('reg query HKLM\System\CurrentControlSet\Control /v PEFirmwareType 2^>nul ^| find "PEFirmwareType"') do if "%%a"=="0x1" set "FW=BIOS"

rem ---- images on the pen drive ----
set "HAVE11=" & set "HAVE10="
if exist "%DB%\images\win11pro.swm" set "HAVE11=1"
if exist "%DB%\images\win10pro.swm" set "HAVE10=1"
if not defined HAVE11 if not defined HAVE10 ( set "MSG=No Windows image on the pen drive (db\images). Make the pen drive again." & goto :fail )

rem ---- internal disks: not USB, at least 60 GB ----
:finddisks
set /a NDISK=0
echo list disk> "%TEMP%\dl.txt"
rem (no findstr in Setup's boot system; the header line "Disk ###" is skipped by the GB/TB check)
for /f "tokens=2,4,5" %%a in ('diskpart /s "%TEMP%\dl.txt" ^| find "  Disk "') do (
  set "DN=%%a" & set "DS=%%b" & set "DU=%%c"
  set "OKSIZE="
  if /i "!DU!"=="TB" set "OKSIZE=1"
  if /i "!DU!"=="GB" if !DS! GEQ 60 set "OKSIZE=1"
  if defined OKSIZE (
    (echo select disk !DN!& echo detail disk)> "%TEMP%\dd.txt"
    set "DT="
    for /f "tokens=1,2,*" %%x in ('diskpart /s "%TEMP%\dd.txt" ^| find " : "') do if /i "%%x"=="Type" set "DT=%%z"
    if /i not "!DT!"=="USB" if /i not "!DT!"=="File Backed Virtual" (
      set /a NDISK+=1
      set "DISK!NDISK!=!DN!" & set "DISKDESC!NDISK!=Disk !DN!, !DS! !DU!, !DT!"
    )
  )
)
if !NDISK! EQU 0 (
  echo.
  echo   No internal disk found.
  echo   Newer Intel laptops: in the BIOS set storage to AHCI ^(not RAID / RST / VMD^).
echo   Dell Precision: System Configuration - SATA Operation = AHCI, and Intel VMD Technology OFF
echo   ^(an NVMe in a front bay is hidden behind VMD^),
  echo   or put the Intel RST driver ^(.inf files^) in db\drivers on the pen drive.
  echo.
  set "A="
  set /p "A=  Press Enter to look again, or type R to restart: "
  if /i "!A!"=="R" ( wpeutil reboot & exit /b )
  if exist "%DB%\drivers\" for /r "%DB%\drivers" %%f in (*.inf) do drvload "%%f" >nul 2>&1
  goto :finddisks
)
set "TARGET=!DISK1!" & set "TDESC=!DISKDESC1!"
if !NDISK! EQU 1 goto :showinfo
echo   This laptop has more than one internal disk:
for /l %%i in (1,1,!NDISK!) do echo     %%i  = !DISKDESC%%i!
:pickdisk
set "A="
set /p "A=  Type 1 to !NDISK! for the disk to install Windows on: "
set "TARGET="
for /l %%i in (1,1,!NDISK!) do if "!A!"=="%%i" (set "TARGET=!DISK%%i!" & set "TDESC=!DISKDESC%%i!")
if not defined TARGET goto :pickdisk

:showinfo

echo   Laptop : !MAKER! !MVER! !MODEL!
echo   Serial : !SERIAL!
echo   Disk   : !TDESC!
echo   Boot   : !FW!
if defined CLOCKBAD (
  echo.
  echo   WARNING: the BIOS clock says the year is !CLKYEAR!.
  echo   Set the right date and time in the BIOS first ^(N, then the BIOS key^).
  echo   Installed with a wrong date, Windows' files keep it, and licensed
  echo   software ^(ANSYS and others^) then refuses to start.
)
echo.
echo   THIS ERASES EVERYTHING ON THAT DISK.
echo.
if defined HAVE11 echo     1 = Windows 11 Pro   ^(8th-gen Intel / Ryzen 2000 or newer, TPM 2.0^)
if defined HAVE10 echo     2 = Windows 10 Pro   ^(older laptops^)
echo     N = cancel
if exist "%DB%\fix.cmd" echo     R = repair a Windows that won't start ^(nothing is erased^)
:ask
set "A="
set /p "A=  Your choice: "
set "IMG="
if "!A!"=="1" if defined HAVE11 set "IMG=win11pro"
if "!A!"=="2" if defined HAVE10 set "IMG=win10pro"
if /i "!A!"=="N" ( echo   Cancelled - nothing was changed. Restarting. & ping -n 4 127.0.0.1 >nul & wpeutil reboot & exit /b )
if /i "!A!"=="R" if exist "%DB%\fix.cmd" ( call "%DB%\fix.cmd" & cls & goto :showinfo )
if not defined IMG goto :ask
if defined CLOCKBAD (
  set "B="
  set /p "B=  The BIOS clock is wrong (!CLKYEAR!). Type C to install anyway, or Enter to choose again: "
  if /i not "!B!"=="C" goto :ask
)

rem ---- letters for the new partitions: free ones (not in diskpart's volume list,
rem not visible to cmd), never the pen drive's own ----
echo list volume> "%TEMP%\lv.txt"
set "USED= %USB:~0,1% "
for /f "tokens=3" %%a in ('diskpart /s "%TEMP%\lv.txt" ^| find "  Volume "') do set "USED=!USED! %%a "
set "SL=" & set "WL="
for %%l in (S R Q P O N M) do if not defined SL if "!USED: %%l =!"=="!USED!" if not exist %%l:\ set "SL=%%l"
for %%l in (W V U T L K J) do if not defined WL if "!USED: %%l =!"=="!USED!" if not exist %%l:\ set "WL=%%l"
if not defined SL set "SL=S"
if not defined WL set "WL=W"

rem ---- erase + partition. Fixes what a used laptop's disk often has by itself
rem (offline, read-only flag, slow to appear) and tries 3 times. Same disk the
rem person confirmed above; nothing else is touched. ----
echo.
echo   Preparing the disk...
set /a TRY=0
:dptry
set /a TRY+=1
if "!FW!"=="UEFI" goto :dpuefi
> "%TEMP%\dp.txt" (
  echo rescan
  echo select disk !TARGET!
  echo online disk noerr
  echo attributes disk clear readonly noerr
  echo clean
  echo convert mbr noerr
  echo create partition primary size=500
  echo format quick fs=ntfs label=System
  echo active
  echo assign letter=!SL!
  echo create partition primary
  echo format quick fs=ntfs label=Windows
  echo assign letter=!WL!
  echo exit
)
goto :dprun
:dpuefi
> "%TEMP%\dp.txt" (
  echo rescan
  echo select disk !TARGET!
  echo online disk noerr
  echo attributes disk clear readonly noerr
  echo clean
  echo convert gpt noerr
  echo create partition efi size=260
  echo format quick fs=fat32 label=System
  echo assign letter=!SL!
  echo create partition msr size=16
  echo create partition primary
  echo format quick fs=ntfs label=Windows
  echo assign letter=!WL!
  echo exit
)
:dprun
diskpart /s "%TEMP%\dp.txt" > "%TEMP%\dplog.txt" 2>&1
set /a WAITED=0
:dpwait
if exist !WL!:\ goto :dpok
set /a WAITED+=1
if !WAITED! LSS 5 ( ping -n 2 127.0.0.1 >nul & goto :dpwait )
if !TRY! LSS 3 ( echo   The disk was not ready - trying again ^(!TRY! of 3^)... & ping -n 4 127.0.0.1 >nul & goto :dptry )
echo.
echo   What diskpart said:
echo   -------------------
type "%TEMP%\dplog.txt"
echo.
set "MSG=Could not prepare the disk (diskpart failed, 3 tries)."
find /i "protect" "%TEMP%\dplog.txt" >nul && set "MSG=!MSG! The disk is locked read-only: in the BIOS remove the Hard Disk Password (Security - Password), then try again."
find /i "denied" "%TEMP%\dplog.txt" >nul && set "MSG=!MSG! Access denied: check the BIOS for a Hard Disk Password (Security - Password)."
find /i "I/O device" "%TEMP%\dplog.txt" >nul && set "MSG=!MSG! The disk is not responding: it may be failing - try another disk."
find /i "cyclic" "%TEMP%\dplog.txt" >nul && set "MSG=!MSG! The disk has read errors: it is probably failing - replace it."
rem The erase "succeeds" but nothing sticks (old layout still there, flags can't be
rem changed, or the disk reports read-only): the disk refuses writes.
(echo select disk !TARGET!& echo detail disk)> "%TEMP%\dd.txt"
diskpart /s "%TEMP%\dd.txt" > "%TEMP%\ddlog.txt" 2>&1
set "RO="
for /f "tokens=1,* delims=:" %%a in ('type "%TEMP%\ddlog.txt" ^| find /i "Read-only"') do for /f "tokens=1" %%v in ("%%b") do if /i "%%v"=="Yes" set "RO=1"
find /i "failed to clear disk attributes" "%TEMP%\dplog.txt" >nul && set "RO=1"
find /i "not MBR formatted" "%TEMP%\dplog.txt" >nul && set "RO=1"
find /i "No usable free extent" "%TEMP%\dplog.txt" >nul && set "RO=1"
if defined RO set "MSG=The disk refuses to be written (the erase did not stick). Either a BIOS Hard Disk Password locks it (BIOS - Security - Password - Hard Disk Password: remove it), or the SSD has worn out and locked itself read-only - then replace the SSD."
goto :fail
:dpok

echo   Copying Windows and the setup files to the laptop ^(2-4 minutes^)...
set "S=!WL!:\DBSetup"
mkdir "!S!\images" >nul 2>&1
mkdir "!S!\office" >nul 2>&1
for %%f in ("%DB%\images\!IMG!*.swm") do copy /y "%%f" "!S!\images\" >nul
for %%f in (chrome.msi firstlogon.ps1 unattend.xml chrome-assoc.xml wifi.xml key.txt) do if exist "%DB%\%%f" copy /y "%DB%\%%f" "!S!\" >nul
for %%f in (setup.exe office.xml) do if exist "%DB%\office\%%f" copy /y "%DB%\office\%%f" "!S!\office\" >nul
rem Storage drivers from db\drivers: if Setup's boot system needed them to see this
rem disk, the installed Windows needs them too, or its first start ends in
rem INACCESSIBLE_BOOT_DEVICE (2026-12-24, RAID / RST / VMD machines).
set "HAVEDRV="
if exist "%DB%\drivers\" for /r "%DB%\drivers" %%f in (*.inf) do set "HAVEDRV=1"
if defined HAVEDRV xcopy /e /i /q /y "%DB%\drivers" "!S!\drivers" >nul
if not exist "!S!\images\!IMG!.swm" ( set "MSG=Copying from the pen drive failed. Try another USB port, or make the pen drive again." & goto :fail )

rem ---- this model's drivers from the pen drive's driver library (same model keys
rem as the maker step in Auto Check: Lenovo machine type, HP board ID, Dell system SKU)
set "VND=" & set "MKEY=" & set "BBP=" & set "SKU="
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v BaseBoardProduct 2^>nul ^| find "REG_SZ"') do set "BBP=%%b"
for /f "tokens=2,*" %%a in ('reg query HKLM\HARDWARE\DESCRIPTION\System\BIOS /v SystemSKU 2^>nul ^| find "REG_SZ"') do set "SKU=%%b"
if defined MAKER (
  if /i not "!MAKER:LENOVO=!"=="!MAKER!" ( set "VND=lenovo" & set "MKEY=!MODEL:~0,4!" )
  if /i not "!MAKER:HP=!"=="!MAKER!" ( set "VND=hp" & set "MKEY=!BBP!" )
  if /i not "!MAKER:Hewlett=!"=="!MAKER!" ( set "VND=hp" & set "MKEY=!BBP!" )
  if /i not "!MAKER:Dell=!"=="!MAKER!" ( set "VND=dell" & set "MKEY=!SKU!" )
)
if defined VND if defined MKEY if exist "%DB%\driverlib\models\!VND!-!MKEY!.txt" (
  echo   Copying the drivers this model needed before ^(!VND! !MKEY!^)...
  mkdir "!S!\driverlib\pool\!VND!" >nul 2>&1
  for /f "usebackq delims=" %%f in ("%DB%\driverlib\models\!VND!-!MKEY!.txt") do if exist "%DB%\driverlib\%%f" copy /y "%DB%\driverlib\%%f" "!S!\driverlib\pool\!VND!\" >nul
)

echo ${BEL}${BEL}${BEL}
color 2F
echo.
echo   ==================================================
echo      REMOVE THE PEN DRIVE NOW - it can go to the
echo      next laptop. This one carries on by itself.
echo   ==================================================
echo.
echo   Installing Windows ^(5-10 minutes^)...
dism /Apply-Image /ImageFile:"!S!\images\!IMG!.swm" /SWMFile:"!S!\images\!IMG!*.swm" /Index:1 /ApplyDir:!WL!:\ >nul
if errorlevel 1 ( set "MSG=Installing Windows failed (DISM)." & goto :fail )
if defined HAVEDRV (
  echo   Adding the storage drivers from the pen drive...
  dism /Image:!WL!:\ /Add-Driver /Driver:"!S!\drivers" /Recurse >nul
  rd /s /q "!S!\drivers" >nul 2>&1
)
mkdir !WL!:\Windows\Panther >nul 2>&1
copy /y "!S!\unattend.xml" !WL!:\Windows\Panther\unattend.xml >nul
bcdboot !WL!:\Windows /s !SL!: /f !FW! >nul
if errorlevel 1 ( set "MSG=Could not make the disk bootable (bcdboot failed)." & goto :fail )
rd /s /q "!S!\images" >nul 2>&1
echo.
echo   Done. Restarting into Windows - it finishes by itself ^(Chrome, Microsoft 365, then Auto Check^).
ping -n 6 127.0.0.1 >nul
wpeutil reboot
exit /b

:fail
color 4F
echo.
echo   !MSG!
echo   Fix it, then start this laptop from the pen drive again.
echo.
pause
wpeutil reboot
exit /b
`

/**
 * Put inside boot.wim at Windows\System32 (with winpeshl.ini) by the server's
 * bundle build: finds the pen drive (the drive with \db\deploy.cmd) and runs it.
 */
export const DBSTART_CMD = String.raw`@echo off
wpeinit
powercfg /s 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c >nul 2>&1
set "DBUSB="
for %%d in (C D E F G H I J K L M N O P Q R T U V Y Z) do if exist %%d:\db\deploy.cmd set "DBUSB=%%d:"
if not defined DBUSB (
  echo.
  echo   DB pen drive files not found. Is this the DB pen drive?
  echo.
  cmd /k
)
call %DBUSB%\db\deploy.cmd %DBUSB%
cmd /k
`

export const WINPESHL_INI = '[LaunchApps]\r\n%SYSTEMROOT%\\System32\\cmd.exe, /c %SYSTEMROOT%\\System32\\dbstart.cmd\r\n'

const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')
export function buildDeployCmd(): string {
  // The year only (not the day), so the stick's copy changes once a year, not every day.
  const year = new Date().getUTCFullYear()
  return crlf(DEPLOY_CMD.replace(/@@YEAR@@/g, String(year)).replace(/@@YEARMAX@@/g, String(year + 2)))
}
export function buildDbstartCmd(): string { return crlf(DBSTART_CMD) }
