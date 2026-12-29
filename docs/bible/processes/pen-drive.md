---
slug: pen-drive
title: Auto Check pen drive (no code to type)
kind: process
audience: [owner, manager, employee]
module: live-stock-qc
routes: [/q/go, /q/usb/start, '/q/pendrive/[ticket]/[os]', '/q/usb-files/[name]', /dashboard/entry/pen-drive, '/qc-test/[code]', /dashboard/entry/auto-check, /dashboard/troubleshoot, /dashboard/settings]
keywords: [pen drive, usb, key, repair, won't start, automatic repair, inaccessible boot device, ahci, raid, fix.cmd, auto check, check only, troubleshoot, brightness, fix by itself, no code, type what you want, option 6, update a pen drive, self-updating, stick refresh]
sources:
  - apps/erp/lib/qc-agent/usb-keys.ts
  - apps/erp/app/q/usb/start/route.ts
  - apps/erp/app/api/settings/usb-keys/route.ts
  - apps/erp/app/api/settings/usb-keys/[id]/route.ts
  - apps/erp/components/qc-agent/UsbKeysManager.tsx
  - apps/erp/lib/qc-agent/launcher.ts
  - apps/erp/app/api/qc-agent/[code]/live/route.ts
  - apps/erp/app/api/qc-agent/[code]/report/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/close/route.ts
  - apps/erp/components/qc-agent/TroubleshootResult.tsx
  - apps/erp/lib/qc-agent/usb/deploy.ts
  - apps/erp/lib/qc-agent/usb/writer.ts
  - apps/erp/lib/qc-agent/usb/bundle.ts
  - apps/erp/app/q/pendrive/[ticket]/[os]/route.ts
  - apps/erp/app/api/pen-drive/make/route.ts
  - apps/erp/app/api/pen-drive/status/route.ts
  - apps/erp/app/dashboard/entry/pen-drive/page.tsx
  - apps/erp/lib/qc-agent/driver-library.ts
  - apps/erp/lib/qc-agent/cleanup.ts
  - apps/erp/lib/qc-agent/usb/firstlogon.ts
  - apps/erp/app/q/drivers/route.ts
  - apps/erp/lib/qc-agent/usb/config-files.ts
  - apps/erp/app/q/usb-files/[name]/route.ts
  - apps/erp/lib/qc-agent/intents.ts
  - apps/erp/lib/qc-agent/usb/fix-cmd.ts
updated: 2026-12-29
---

## What this is

A shop pen drive that lets anyone check a laptop **without typing a code**. The
pen drive only carries a key file (`db\key.txt`). On a laptop that already has
Windows:

1. Plug the pen drive in.
2. Open **Terminal (Admin)** and type the usual line (`irm …/q/go | iex`).
3. The script finds the pen drive and asks:
   - **1 — QC for stock entry.** The normal Auto Check. Review and save on the
     ERP as usual (a partial save is allowed).
   - **2 — Just check this laptop.** No stock entry and nothing installed, e.g.
     a vendor's laptop before buying. On the ERP the run shows as "check only"
     with **Close check (no entry)**, or **Switch to stock entry** if it is one
     to buy.
   - **3 — Troubleshoot a problem.** Type the numbers of what is wrong (e.g.
     8 = Display / brightness). It diagnoses, **fixes the safe things by
     itself**, and shows the result on the laptop's own screen.
   - **4 — Restart from this pen drive** (install pen drives only), to install
     Windows fresh without going into the BIOS. Windows sets the pen drive as the
     laptop's next start-up device **for one start only** (`bcdedit
     bootsequence` on the firmware's USB entry). No BIOS setting is changed. If
     the laptop's firmware offers no such entry, it restarts into Windows' blue
     **Use a device** menu instead, where you pick the pen drive.
   - **0** — type a 6-letter code instead, as before.

The pen drive is Windows only. Macs keep the Terminal line.

## Making a pen drive

**Settings → Auto Check Pen Drives** (owner only). Press **Make key** and give
it a name, e.g. "Pen drive 1". Then download `key.txt` and put it in a folder
named `db` on the pen drive. The key is shown only once. Every pen drive gets
its own key. The list shows when each was last used and how many checks it
started.

**Lost a pen drive?** Press **Revoke** next to it. It stops working at once.

## What the key can and can't do

- It can only **start** a check: QC for entry, check only, or troubleshoot.
- Saving a laptop into stock, saving QC, merging SKUs and linking a repair job
  still need someone logged in to the ERP.
- Nothing on the pen drive is ever run from inside Windows. The script only
  reads the key file, so Windows Defender has nothing to block. The key is
  never copied onto the laptop.
- Only a fingerprint of the key (sha256) is stored, in `qc_usb_keys`, which
  only the server can read.
- At most 40 checks per pen drive per hour.
- The same laptop (same serial **and the same network cards**) and the same
  option get the same open run back, so re-running after a restart doesn't make
  duplicates. Machines whose BIOS all carry one serial never share a run. Update
  older pen drives, since their first sign-in doesn't send the network IDs yet.
- Pen-drive runs stay open for **3 days** (the same as a typed line), so a laptop installed
  in the evening can be finished the next day. Saving ends the run at once.
- Anyone with New Entry access sees pen-drive QC runs in Auto Check. Anyone with
  Repair Jobs or New Entry access sees pen-drive troubleshoot runs. Nobody
  logged in started these runs, so they don't belong to one person.

## Troubleshoot that fixes by itself

Choosing the problem on the laptop is the go-ahead. Once the driver and maker
update scans finish, the server takes **its own diagnosis** and sends only the
safe fixes, by itself:
- drivers from Windows Update or the maker's catalog (checksum-verified, never
  BIOS or firmware);
- switching a device on, or reinstalling it;
- allowing camera or microphone access;
- restarting the audio, Bluetooth, Wi-Fi or camera service;
- switching Wi-Fi on.

**Never automatic:** network reset and installing Windows updates. These show as
"needs the technician's OK" and are done with the Fix button on the ERP's
Troubleshoot page.

**Example, brightness keys not working.** Windows has no brightness control. The
fix installs the graphics driver plus the maker's hotkey utility (Lenovo, HP and
Dell catalogs), then re-checks. If it needs a restart, the laptop says so:
restart, run the line again and choose the same option. The run picks up where
it was, keeps what was already fixed, and diagnoses again. There are up to 3
rounds of automatic fixes per run.

If drivers look healthy but the hands-on test still fails, the card says
**hardware suspected** and names the part, e.g. "screen backlight or inverter".

A command the laptop has already finished is never sent to it again. This also
stops a reconnecting script from repeating fixes.

## Full install pen drive: Windows + Chrome + Microsoft 365, then Auto Check

The same pen drive can also **install Windows** on a blank or wiped laptop.

**Making it: New Entry → Make Pen Drive**, from a Mac or a Windows PC.
1. Choose Microsoft 365 for home users or business, and press **Make a new pen
   drive**.
2. Plug in a pen drive (16 GB or more, USB 3).
3. Paste the line it shows into **Terminal** (Mac) or **Terminal (Admin)**
   (Windows). A web page is not allowed to erase or write a USB disk, which is
   why there is one line to paste.
4. The line lists **USB disks only**, marks any disk that is already a DB pen
   drive, and asks you to type the size before erasing (FAT32).
5. It takes the Windows files from the **fastest place it finds**:
   1. **This computer's own copy** (`~/DBPenDrive/bundle` on a Mac,
      `C:\DBPenDrive\bundle` on Windows): 2–5 minutes.
   2. **Another DB pen drive plugged in at the same time** (copies drive to
      drive): 2–5 minutes. Needs no space on the computer.
   3. **Windows only: Windows ISO files on that PC.** It prepares them with the
      DISM tool built into Windows, takes 20–30 minutes, and keeps a copy for
      next time.
   4. **The office server.** About 35 minutes on the office network, or several
      hours over the internet, so it's for emergencies only and needs a typed Y.
      It offers to keep a copy on the computer when there is room (bundle size +
      5 GB).

   If the server has a newer Windows than the local copy, it asks; pressing Enter
   keeps the fast local copy.
6. It adds this pen drive's own key, the scripts and the shop Wi-Fi, then ejects.

**Update a pen drive** (same page) keeps the drive's key. It replaces the small
files (install screen, first-login script, settings, Wi-Fi) and only the Windows
files that differ from the newest copy, so it usually takes seconds. Stale image
parts are removed. Update lines are signed tokens valid for 2 hours, and they
never make a key.

Each make line works **once**, for 2 hours, and the pen drive it makes appears in
Settings → Auto Check Pen Drives, where the owner can revoke it. The owner sets
the shop Wi-Fi once on the Make Pen Drive page. Every pen drive carries
`db/manifest.txt` (the file list with sizes), which is how a drive is checked as
complete and used as a source for the next one.

**Where the files come from.** The office server keeps them in
`/srv/pendrive/www/bundle`:
- the boot files and Windows Setup's boot system from Microsoft's Windows 11 ISO;
- only the **Pro** edition of Windows 11 and Windows 10;
- Chrome's offline installer;
- Microsoft's Office installer.

`scripts/pendrive/build-bundle.sh` builds the bundle from the ISOs in
`/srv/pendrive/iso`. Microsoft blocks automatic ISO downloads, so new ISOs are
downloaded by hand from microsoft.com when a big Windows version comes out. Each
laptop gets every newer update from Auto Check anyway.

A small nginx (`pendrive-files`, settings in `scripts/pendrive/`) serves the
bundle only through links the ERP signs, valid for 24 hours. It listens on the
server itself and on its Tailscale address, never the LAN, and is reached from
outside at `db.digitalbluez.com/pendrive/…` via the tunnel. The writer uses
Tailscale when the computer has it, because that's faster.

**On each laptop:**
1. Boot from the pen drive (boot-menu key: Lenovo/Dell F12, HP F9). The laptop
   must start in UEFI mode, which is the normal setting.
2. The pen drive starts Windows Setup's own boot system. In place of Setup, it
   runs our screen (`db\deploy.cmd`). The screen shows the laptop, serial and
   disk, and asks **1 = Windows 11 Pro, 2 = Windows 10 Pro, N = cancel**.
   **Nothing is erased without that keypress.**
3. It erases the internal disk and copies the chosen Windows to it (2–4 minutes),
   then beeps **"Remove the pen drive now"**. The stick can go to the next laptop.
   If the disk won't prepare, it fixes what a used disk often has by itself (offline,
   read-only flag, a drive letter in use, slow to appear) and tries 3 times. If it still
   fails it shows diskpart's own message and a hint: a BIOS **Hard Disk Password**
   (Security → Password) or a failing disk needs a person. When the erase "succeeds"
   but nothing sticks (old partitions still there, flags can't be cleared, disk
   read-only), it says the disk refuses writes: remove the BIOS Hard Disk Password,
   or the SSD has worn out into read-only mode and must be replaced.
4. The laptop installs Windows from its own disk with DISM and bcdboot, then
   restarts.
5. It signs in as **DB / 1234** by itself. It installs Chrome as the default
   browser (a Windows policy, removed after it applies) and joins the shop Wi-Fi.
   Then it starts **Microsoft 365** downloading from Microsoft in the background
   (not activated; the customer signs in) and starts **Auto Check (from pen
   drive)**.
6. It deletes the key and every setup file from the laptop. A **DB Auto Check**
   shortcut on the desktop reconnects after a restart.
7. Do the hands-on checks on the laptop, then review and **Save** in the ERP. A
   partial save is fine.

If a BIOS key for Windows Pro is present, Windows activates by itself; first
sign-in also triggers activation once the laptop is online. Windows 11's automatic
drive encryption is blocked, because with the local DB account its recovery key
would be saved nowhere.

**When it can't finish by itself:**
- **No internal disk found:** set storage to AHCI in the BIOS, or put the Intel
  RST/VMD driver files in `db\drivers` on the pen drive. On Dell Precision
  workstations (e.g. a 7920) this is **System Configuration → SATA Operation →
  AHCI**, plus **System Configuration → Intel VMD Technology → off** (untick
  every VMD box), with **Boot List Option → UEFI**. A 7920's NVMe in a front
  bay (BIOS: "Mini-SAS PCIe SSD-0") sits behind Intel VMD when the machine was
  set up for RAID. With VMD on, Windows' own NVMe driver can't see the disk
  (2026-12-24). The drivers in `db\drivers` are
  also added to the installed Windows (2026-12-24). Before that, a disk seen only
  through them installed fine and then crashed at the first start with
  INACCESSIBLE_BOOT_DEVICE.
- **INACCESSIBLE_BOOT_DEVICE right after changing Legacy/RAID in the BIOS** is
  the laptop's *old* Windows, which was installed for the old setting. Ignore it:
  start from the pen drive (F12 → UEFI Boot → the stick) and install over it.
- **No internet at first sign-in:** the Wi-Fi chip may need a driver Windows
  doesn't have. Plug in LAN or turn on USB tethering from a phone; Auto Check
  then installs the Wi-Fi driver.
- **A BIOS password that blocks USB boot** has to be removed first.
- **Shop Wi-Fi left on the laptop:** the shop Wi-Fi profile stays saved on the
  laptop. Forget it before handing the laptop over if that matters.
- **Lost pen drive:** revoke its key. It also carries the shop Wi-Fi password in
  plain text.

## Driver library on the pen drive (2026-12-04)

Pen drives also carry the **driver library**: maker drivers that laptops of each
model needed before, kept on the office server (see **auto-check**).
- Making or updating a pen drive copies new library files. It takes them from
  this computer's copy or the other DB pen drive when it can, otherwise from the
  server, and it removes files the library no longer lists.
- When installing Windows, the pen drive copies **only that model's drivers**
  onto the laptop. Its model key is read from the BIOS: the Lenovo machine type,
  HP board ID or Dell system SKU.
- Auto Check installs them from the laptop's disk, checked against the maker's
  catalog, instead of searching and downloading.

The library grows by itself: the first laptop of a model downloads from the
maker, and every later one of that model gets the drivers from the pen drive.
Press **Update a pen drive** now and then so it picks up new models. Laptops
installed from the pen drive rejoin Auto Check by themselves after a restart,
and clean up their hidden Auto Check files when the run is saved.

## Wrong BIOS clock warning (2026-12-29)

Before installing, `deploy.cmd` reads the year from the BIOS clock. When the
year is before the year the ERP made the file, or more than 2 years after it,
the install screen shows a warning. Choosing 1 or 2 then asks for **C** to
install anyway. Fix the date in the BIOS first: Windows installed with a wrong
date keeps it on its files, and software like ANSYS then refuses to start (a
customer's Precision "installed on 9/10/2097"). Only the year is checked, because
`%date%`'s layout depends on the language. Auto Check's **Date & time correct**
check catches the rest.

## A laptop that won't start from the pen drive (2026-12-22)

**Check the stick first.** The first case (a T460, run JT8HNU) was a **fake pen
drive**. Windows listed it as "VendorCo ProductCode" at exactly 120,000 MiB:
that generic name and round size are the mark of a counterfeit "128 GB" stick,
whose real memory is much smaller. It takes all 12.2 GB of the bundle without
an error and silently loses what doesn't fit. The Windows images are written
before `efi/boot/bootx64.efi`, so the boot file is what gets lost, and F12 → the
stick just returns to the menu. Other (real) pen drives started the same laptop
fine. Buy known brands (SanDisk, HP, Kingston, Samsung), 16–64 GB.

**The writer now refuses such a stick.** After copying, Make Pen Drive and
Update unmount and remount the stick (Windows: flush + `fsutil volume
dismount`), so the read comes from the stick and not the computer's memory. Then
they read every big file back and compare it with the office server's
`sha256.txt`, or with the source copy for a bundle built from ISOs. Files that
differ are copied once more. If they are still wrong, the writer stops with
"fake or faulty", before the key is written. This adds a few minutes per pen
drive. The checksums are also left on the stick as `db/sha256.txt`.
`scripts/pendrive/build-bundle.sh` writes `sha256.txt` with every bundle.

Steps for a laptop that still won't start:
1. Check the stick on any Windows PC:
   `irm https://erp.digitalbluez.com/q/usb-files/boot-check.ps1 | iex`. It shows
   each boot file as **OK** or **WRONG** against the stick's `db\sha256.txt`. An
   older stick without that file shows the first 12 characters of each hash:
   `efi\boot\bootx64.efi` must start `4bb32c300df0`, and `bootmgr.efi`
   `0d2a3be5de6a`. Or type
   `certutil -hashfile D:\efi\boot\bootx64.efi SHA256`. Anything WRONG means
   remake the pen drive on another stick.
2. BIOS (Enter, then F1): **Startup → UEFI/Legacy Boot → UEFI Only**. The pen
   drive boots only in UEFI mode. Also check **Config → USB → USB UEFI BIOS
   Support → Enabled**, and that **USB HDD** isn't under "Excluded from boot
   order".
3. Every Auto Check report also records the boot mode, the BIOS's boot entries,
   and how a plugged-in DB pen drive is made: partition, format, cluster size,
   and the size and SHA-256 of its boot files (`hardware_report.boot`). Running
   **DB Auto Check.cmd → check** from the old Windows is enough to collect it.

## A customer's Windows that won't start: the repair menu (2026-12-26)

Every DB pen drive carries `db\fix.cmd` (`lib/qc-agent/usb/fix-cmd.ts`), a
small repair menu for a laptop stuck in **Automatic Repair** ("couldn't be
repaired", `SrtTrail.txt`) or on a blue screen at start-up. Two ways in:
- **Windows' own recovery screen:** Troubleshoot → Advanced options → Command
  Prompt, then type the pen drive's letter followed by `\db\fix`, e.g.
  `D:\db\fix`.
- **Starting from the pen drive:** the install screen offers **R = repair a
  Windows that won't start**, next to 1/2/N. It opens the same menu, and coming
  back from it returns to the install screen.

The menu:
1. **Collect info only.** Changes nothing.
2. **INACCESSIBLE_BOOT_DEVICE after switching the BIOS from RAID On to AHCI.**
   Turns on Windows' own AHCI/NVMe drivers at start-up (`storahci`/`stornvme`
   Start = 0, StartOverride removed) in every ControlSet. This is the fix when
   Windows was installed in RAID (Intel RST) mode and the RST driver stops
   loading. Asks for Y first.
3. **Undo 2.** Puts the registry backup back; then set the BIOS back to RAID On.

**It never erases anything.** Before option 2 changes anything it copies the
registry file to `Windows\System32\config\SYSTEM.dbbak` (made once, never
overwritten). It finds the Windows drive by itself, since recovery often gives
it a different letter. Everything it sees and does goes into `db\fix-log.txt`
on the pen drive: the laptop model, the storage driver settings before and
after, the disks, the boot setup, the Intel driver files, any stuck update and
the full `SrtTrail.txt`. Bring the stick back to read it. New fixes are added as
more menu numbers. Recovery's Command Prompt has `find` but not `findstr`, and
has no PowerShell, so the menu is plain batch.

The first case was a Dell Latitude 5400 on Windows 11 24H2: Startup Repair found
"0 root causes", chkdsk and sfc were clean, and the stop code was
`INACCESSIBLE_BOOT_DEVICE` with the BIOS on RAID On.

## After Windows installs: one choice, and nothing left behind (2026-12-21)

At the first sign-in a small **DB setup** window opens. **Google Chrome goes on
first, then Microsoft 365** (the edition chosen when the pen drive was made;
not activated), on every laptop. It asks only what comes after:
- **Auto Check** (QC and stock entry). This is the default, and it starts by
  itself after 60 seconds.
- **Only Chrome + Microsoft 365**, for a repair, a laptop already tested, a
  customer or a company order.

Two ticks below the buttons:
- **Also drivers** (ticked): Windows Update, plus HP/Lenovo/Dell drivers and
  the pen drive's driver library.
- **Also Windows updates** (unticked; adds 30-60 minutes). With Auto Check,
  they install first, so its "Windows up to date" check passes.

With **Only Chrome + Microsoft 365**, the window waits for Microsoft 365 to
finish and says whether it installed. If it didn't, it tries once more straight
from Microsoft. With **Auto Check**, Auto Check watches the install and starts
it again by itself if it is missing (see **auto-check**).

**Nothing of ours stays on the laptop** (company contracts, data security):
- the pen drive's key is deleted at once;
- the setup folder (this script, the installers and the Wi-Fi file), the driver
  copies and the Office setup folder are all deleted;
- Windows' saved copy of the setup answers (`C:\Windows\Panther\unattend.xml`,
  which holds our setup commands and the DB password) is deleted;
- automatic sign-in and the password Windows stored for it are removed;
- for an Auto Check laptop, the rejoin task and the desktop shortcut are removed
  when the run is saved.

What stays by design: the **DB account (password 1234)**, the **shop Wi-Fi**, and
the Chrome-default setting, which removes itself after the next sign-in.

**Option 5, "Set up this laptop without Auto Check"** (2026-12-13, replaced
"Install Microsoft 365"), on the usual line's pen-drive menu, readies a laptop
that already has Windows (a repair, or one already tested) without starting Auto
Check or putting anything into the ERP. It asks which of these to do (type the
numbers, e.g. `1 2 3`; just Enter = all four):
1. **Microsoft 365**, not activated, from the pen drive's own Office settings;
   it installs in the background while the rest runs;
2. **Google Chrome** (skipped if already there; the pen drive's copy or Google's
   download, installed only if signed by Google);
3. **Windows updates** (30-60 minutes);
4. **Drivers** (Windows Update + HP/Lenovo/Dell, never BIOS/firmware).

Updates and drivers come from `/q/drivers?updates=1&drivers=0|1`, the same
public, fixed script the checklist uses. Installers are deleted afterwards. One
round of Windows updates can leave more for after a restart; run it again if
Windows Update still shows some.

**Option 6, "Type what you want"** (2026-12-15): type it in your own words
("camera not working", "install chrome and excel only", "do autocheck"). It
lists the matching sentences: type their numbers (e.g. `1,3`). Picking costs
nothing:
- installs run here, exactly as option 5 (Office with only the apps named);
- a problem then starts a troubleshoot run (as option 3, safe fixes by itself);
- "Do Auto Check" / "Just check" start options 1 / 2.

`0` = none of these: the words go to the ERP with a troubleshoot run. Once the
scans finish, the solution bank (then Claude) answers. The answer prints in the
laptop's window and shows on the run in the ERP. Claude's safe whitelisted fixes
run by themselves; a PowerShell fix never does: it waits for approval in the
ERP. See **troubleshoot**.

## Pen drives update themselves (2026-12-15)

The menu (`db\go.ps1`) and the first-sign-in script (`firstlogon.ps1`) on a
stick are copies from the day it was made. Both now first ask the ERP for their
newest version (the first sign-in joins the shop Wi-Fi to do so) and run that.
With no internet they carry on with the stick's copy. So a change to them
reaches every stick without re-making it.

**The stick's own files are kept current too (2026-12-24).** Running the newest
script in memory doesn't help the Windows installer (`db\deploy.cmd`), which
runs before Windows exists, with no internet, from the stick's copy. So every
time **DB Auto Check.cmd** runs online, the menu also compares the stick's small
files with the ERP's and replaces any that differ (or adds one that is missing). The files are `deploy.cmd`,
`go.ps1`, `firstlogon.ps1`, `unattend.xml`, `chrome-assoc.xml`, the repair menu `fix.cmd` and the
instructions file (`STICK_FILES` in `lib/qc-agent/launcher.ts`). It prints "Pen
drive brought up to date (n file(s))" when something changed.

The result also goes into the ERP with the run (`options.stick_refresh`, file
names only). The top of the run page, on Auto Check or Troubleshoot, shows one
of:
- **"Pen drive updated"**, with the files that changed;
- **"Pen drive checked: already up to date"**;
- **"Pen drive not checked"** (the ERP couldn't be reached);
- plus any file that couldn't be written, e.g. on a write-protected stick.

Runs started by the first sign-in after a Windows install show nothing, because
the stick was already pulled out.

- A file is replaced only when the ERP's copy has that file's marker, never with
  an error page, and it goes through a `.new` file and a rename.
- It stops at the first failed download, so offline costs nothing.
- It never touches the key, the Wi-Fi, `office.xml` (the edition picked when the
  stick was made), the Windows files, or **DB Auto Check.cmd** itself: cmd.exe
  is running that file and reads it as it goes.
- It doesn't happen during a Windows install, because the stick is pulled out
  before Windows starts. Using the stick once for a check or troubleshoot is
  enough.

**Sticks made before 15 Dec 2026 need one last Update a pen drive** to get this.
After that, updating is needed only for the big Windows files, the key, or a
change to `office.xml`.

## Starting from the pen drive without typing (2026-12-05)

Windows ignores autorun on USB drives (it stopped USB viruses), so nothing can
start by itself. Instead, the pen drive carries **DB Auto Check.cmd** at its top
level: **right-click it → Run as administrator**, and the usual menu opens (1 QC
entry, 2 check only, 3 troubleshoot, 4 restart from the pen drive, 5 set up
without Auto Check, 6 type what you want).

It doesn't elevate itself and doesn't run downloaded code itself. It only starts
`db\go.ps1`, the same script as the typed line. That's unlike the launcher
Defender blocked in November. If Defender still objects, the typed line
(`irm https://erp.digitalbluez.com/q/go | iex` in Terminal (Admin)) works the
same. **Update a pen drive** adds it to existing drives.

Next to it, **DB Auto Check – copy this line.txt** has the same steps and the line to copy and paste into Terminal (Admin), in case the starter is blocked.

**Testing pen drives from the dev server:** a Mac line made on `localhost` fetches the pen-drive files from that dev server, so unpushed changes can be tried on a pen drive. The files themselves still point laptops at the live ERP, because laptops can't reach a dev machine. Laptop-side changes only work once pushed.

The Notepad file also lists **useful commands** to copy, or send a customer: serial number, model, CPU, RAM, disks, activation, BitLocker status and turn-off, devices with problems, restart into the BIOS or the "Use a device" menu, and Mac serial/model/battery. They're read-only unless marked. The same list is under **Useful commands** on the Auto Check and Make Pen Drive pages (`lib/qc-agent/commands.ts`).

