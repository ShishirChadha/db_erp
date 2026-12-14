---
slug: troubleshoot
title: Troubleshoot (diagnose and fix a customer's computer)
kind: process
audience: [owner, manager, employee]
module: repairs-replacements-rma
routes: [/dashboard/troubleshoot, '/qc-test/[code]', '/q/[code]', /q/go, /mac]
keywords: [troubleshoot, repair, customer laptop, camera not working, no sound, wifi not working, driver, fix, hardware fault, diagnose, repair job]
sources:
  - apps/erp/app/dashboard/troubleshoot/page.tsx
  - apps/erp/lib/qc-agent/troubleshoot.ts
  - apps/erp/lib/qc-agent/troubleshoot-features.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/fix/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/attach/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/save-to-job/route.ts
  - apps/erp/app/api/qc-agent/[code]/fix/route.ts
  - apps/erp/components/qc-agent/UpdatePanels.tsx
updated: 2026-12-14
---

## What this is

The Auto Check script, run on a **customer's** laptop or desktop (a repair
job or a walk-in). Pick the complaint, and the ERP checks that feature end to
end, fixes what software can fix, or says plainly that it's hardware and which
part to suspect. Nothing is stocked in, QC'd or merged.

## How to use it

1. **Repair Jobs → open the job → Troubleshoot** (complaints are pre-picked
   from the job's problem text), or **Service → Troubleshoot** for a walk-in.
2. Pick the complaints (none = check everything). The RAM / heat / disk tests
   are off by default: they're slow and write to the customer's disk. Tick
   them for crash, freeze or overheating complaints.
3. **Start**, then on the customer's computer run the usual line (Windows:
   Admin PowerShell, `irm https://erp.digitalbluez.com/q/go | iex`; Mac:
   Terminal, `curl -L erp.digitalbluez.com/mac | bash`) and type the code.
   The script says it only reads the computer.
4. Each complaint gets a card:
   - **Working**;
   - **Software problem**, with Fix buttons;
   - **Hardware suspected**, naming the part;
   - **Needs a test**: do that step on the test page that opened on the
     computer (camera preview, speakers and mic, keyboard, touchpad, USB,
     charger...);
   - **Could not check**.
5. **Fix** (per fix, or **Fix all software problems**). It confirms first,
   because it changes the customer's computer. Then **Check again**.
6. **Save result to the job** appends a dated summary to the job's solution
   notes (never replacing what staff wrote) and fills the complaint and serial
   only if blank. **Save and finish** also ends the run. A walk-in run can be
   attached to a job first.

## What it can fix (the whitelist)

The script runs only these, and only ones the diagnosis proposed:
- switch a disabled device on;
- reinstall a device (remove + rescan);
- allow camera / microphone in Windows privacy settings;
- restart Windows Audio, Audio Endpoint Builder, Bluetooth, Wi-Fi or Camera
  Frame Server;
- switch the Wi-Fi adapter on;
- network reset (needs a restart);
- install drivers from Windows Update or the maker's catalog (Lenovo, HP,
  Dell; never BIOS);
- install Windows updates (opt-in; can take 20–60 minutes).

Mac: restart the camera, sound or Bluetooth service; switch Wi-Fi on; install
macOS updates. Each needs the Mac's password, which the script asks for even on a
reconnect; it stays on the Mac. No stress tests run on a customer Mac unless ticked. BIOS/firmware stays in the maker updates box, ticked by hand.

## How it decides hardware vs software

- **Software:**
  - no driver, or a driver error (Device Manager codes 1/10/18/28/31/39…);
  - device switched off (code 22);
  - privacy set to Deny;
  - a service stopped;
  - Wi-Fi radio off;
  - no graphics driver or no brightness control;
  - the maker's hotkey utility missing.
- **Hardware suspected:**
  - the device is missing from the computer entirely (or switched off in the
    BIOS: the card says so);
  - code 43 that stays after a reinstall;
  - the hands-on test fails while device and driver are healthy;
  - disk reporting unhealthy or logging errors;
  - battery under 60%;
  - not charging on a known-good charger.
- It's evidence, not certainty: a loose cable and a dead module look the same
  to software.

## From a shop pen drive (fixes by itself)

A troubleshoot run can also start from the laptop itself, with a shop pen drive
(option 3 on the `/q/go` line). Choosing the problem there is the go-ahead, so
the safe fixes run by themselves, and the result shows on the laptop's screen.
Network reset and Windows updates still need the Fix button here. See
**pen-drive**.

The same diagnosis and fixes are also available **inside Auto Check** (Try to fix on the laptop's test page and on the review screen). See **auto-check**.


**Discard** (2026-12-05): each run in the unfinished list has a Discard button. It stops that run at once so the computer can start fresh. Fixes already applied are not undone.
