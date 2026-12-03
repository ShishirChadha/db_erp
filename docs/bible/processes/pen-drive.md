---
slug: pen-drive
title: Auto Check pen drive (no code to type)
kind: process
audience: [owner, manager, employee]
module: stock
routes: [/q/go, /q/usb/start, /q/usb-maker, '/q/usb-files/[name]', '/qc-test/[code]', /dashboard/entry/auto-check, /dashboard/troubleshoot, /dashboard/settings]
keywords: [pen drive, usb, key, auto check, check only, troubleshoot, brightness, fix by itself, no code]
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
  - apps/erp/lib/qc-agent/usb/maker.ts
  - apps/erp/lib/qc-agent/usb/deploy.ts
  - apps/erp/lib/qc-agent/usb/firstlogon.ts
  - apps/erp/lib/qc-agent/usb/config-files.ts
  - apps/erp/app/q/usb-files/[name]/route.ts
  - apps/erp/app/q/usb-maker/route.ts
updated: 2026-12-03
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
- The same laptop (same serial) and the same option get the same open run back,
  so re-running after a restart doesn't make duplicates.
- Pen-drive runs stay open for 12 hours instead of 2, so the review can happen
  later that day.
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

## Full install pen drive: Windows + Microsoft 365 + Chrome, then Auto Check

The same pen drive can also **install Windows** on a blank or wiped laptop.

**Making it** (once per pen drive, on a shop Windows PC):
1. Download the Windows 11 ISO, and the Windows 10 ISO for older laptops, from
   microsoft.com/software-download.
2. Make a key in Settings. Plug in a 32 GB or bigger USB 3 pen drive.
3. In **Terminal (Admin)** type `irm https://erp.digitalbluez.com/q/usb-maker | iex`.

The maker then:
- installs Microsoft's Windows ADK and WinPE add-on if they're missing (one
  time);
- builds the boot system;
- takes only the **Pro** edition from each ISO;
- downloads Microsoft 365 (for home or business, you choose) and Chrome's
  offline installer;
- adds the shop Wi-Fi;
- lists **USB disks only** and asks you to type the pen drive's size before
  erasing it.

Downloads stay cached in `C:\DBPenDrive`, so the next pen drive is quick. The key
is written straight onto the pen drive, never kept on the PC.

**On each laptop:**
1. Boot from the pen drive (boot-menu key: Lenovo/Dell F12, HP F9).
2. One screen shows the laptop, serial, CPU, disk and the suggested Windows.
   Windows 11 is suggested when the laptop has UEFI, TPM 2.0 and a supported CPU
   (Intel 8th gen+ / Core Ultra, Ryzen 2000+). Press **1** for Windows 11 Pro,
   **2** for Windows 10 Pro, or **N** to cancel. **Nothing is erased without that
   keypress.**
3. It erases the internal disk and copies everything to it (3–4 minutes), then
   beeps **"Remove the pen drive now"**. The stick can go to the next laptop.
4. The laptop installs Windows from its own disk and restarts. It signs in as
   **DB / 1234** by itself and then:
   - installs Chrome and Microsoft 365 (not activated; the customer signs in);
   - makes Chrome the default browser (a Windows policy applied at the next
     sign-in, then removed so the customer can change it);
   - joins the shop Wi-Fi;
   - starts an **Auto Check (from pen drive)** run;
   - deletes the key and every setup file from the laptop;
   - puts a **DB Auto Check** shortcut on the desktop to reconnect after a
     restart.
5. Do the hands-on checks on the laptop, then review and **Save** in the ERP. A
   partial save is fine.

If a BIOS key for Windows Pro is present, Windows activates by itself. If not,
it stays unactivated.

**When it can't finish by itself:**
- **No internal disk found:** set storage to AHCI in the BIOS, or put the Intel
  RST/VMD driver files in `db\drivers` on the pen drive.
- **No internet at first sign-in:** the Wi-Fi chip may need a driver Windows
  doesn't have. Plug in LAN or turn on USB tethering from a phone; Auto Check
  then installs the Wi-Fi driver.
- **A BIOS password that blocks USB boot** has to be removed first.
- **Shop Wi-Fi left on the laptop:** the shop Wi-Fi profile stays saved on the
  laptop. Forget it before handing the laptop over if that matters.
- **Lost pen drive:** revoke its key. It also carries the shop Wi-Fi password in
  plain text.

