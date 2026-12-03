---
slug: pen-drive
title: Auto Check pen drive (no code to type)
kind: process
audience: [owner, manager, employee]
module: stock
routes: [/q/go, /q/usb/start, '/qc-test/[code]', /dashboard/entry/auto-check, /dashboard/troubleshoot, /dashboard/settings]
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
