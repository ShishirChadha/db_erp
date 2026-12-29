---
slug: troubleshoot
title: Troubleshoot (diagnose and fix a customer's computer)
kind: process
audience: [owner, manager, employee]
module: repairs-replacements-rma
routes: [/dashboard/troubleshoot, '/qc-test/[code]', '/q/[code]', /q/go, /mac]
keywords: [troubleshoot, repair, customer laptop, camera not working, no sound, wifi not working, driver, fix, hardware fault, diagnose, repair job, type what you want, claude, ai, solution bank, powershell script, install chrome, excel only]
sources:
  - apps/erp/app/dashboard/troubleshoot/page.tsx
  - apps/erp/lib/qc-agent/troubleshoot.ts
  - apps/erp/lib/qc-agent/troubleshoot-features.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/fix/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/restart/route.ts
  - apps/erp/app/api/qc-agent/[code]/live/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/attach/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/save-to-job/route.ts
  - apps/erp/app/api/qc-agent/[code]/fix/route.ts
  - apps/erp/components/qc-agent/UpdatePanels.tsx
  - apps/erp/lib/qc-agent/intents.ts
  - apps/erp/lib/qc-agent/assistant.ts
  - apps/erp/components/qc-agent/AskBox.tsx
  - apps/erp/app/api/qc-agent/sessions/[id]/ask/route.ts
  - apps/erp/app/api/qc-agent/sessions/[id]/ask/[askId]/route.ts
  - apps/erp/app/api/qc-agent/[code]/ask-result/route.ts
  - apps/erp/app/api/qc-agent/[code]/recheck/route.ts
  - supabase/migrations/20261215_troubleshoot_assistant.sql
  - supabase/migrations/20261215b_troubleshoot_follow_up.sql
updated: 2026-12-29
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

## Type what you want: suggestions, solution bank, Claude (2026-12-15)

At the top of Troubleshoot (before Start, and on a running run) there's a box:
**type what you want**, e.g. "camera not working", "install chrome and excel
only", "laptop very slow after update".

1. **Suggestions while you type.** Matching sentences appear under the box.
   Picking one costs nothing; it's the same as pressing the buttons:
   - installs (Chrome; Microsoft 365, or only the apps you named, e.g. "Excel
     only"; Windows updates; drivers; activate Windows) go to the computer as
     one request and install in the background;
   - complaints ("Camera not working"…) are added to the diagnosis cards;
   - "Do Auto Check" points to New Entry → Auto Check (it's its own run).
   Words the rules recognise when you just press **Send** are handled the same
   way, also free.
2. **Your own words** (nothing matched) go to the **solution bank** first: fixes
   that worked before on a computer, matched on the words and the maker/model.
   A saved solution shows how often it worked, with a button to run it. Free.
3. **Claude** only when the bank has nothing, or when you press **Ask Claude**.
   It reads the scan (serials, MAC addresses, Wi-Fi names and user names are
   removed first) and answers with what's wrong, the part if it's hardware,
   steps for you, and fixes it may only pick from the run's own whitelist.
   About ₹1–4 per answer (Claude Sonnet 5.5); the cost shows on each answer.
   Limits: 60 answers a day for the whole shop, 8 per run.
4. **PowerShell fix by Claude (only if ticked).** Tick "it may also write a
   PowerShell fix" and Claude can write a script: a fix, or, when the scan isn't
   enough, a **read-only check** that only prints what it needs. **Nothing runs
   until the owner or someone who can edit Repair Jobs reads it, ticks "I have
   read this script" and presses Approve and run.** Before that, the ERP refuses
   scripts that touch disks/partitions, boot or BitLocker, backups, downloads,
   hidden code, user accounts, passwords, antivirus/firewall, the customer's
   files or system folders, add something to startup or scheduled tasks, or
   restart the computer. On the computer it runs once, from memory (never saved
   to disk), after a restore point when System Protection is on, and is stopped
   after 10 minutes. What it printed shows under it. **Ask Claude what to do
   next** sends that output back to Claude for the actual fix.
5. **"Did it fix the problem?" Yes / No.** Yes saves what was done (the fixes
   that ran, the approved script, or the steps) into the solution bank, so the
   next computer with the same problem gets it free. No counts against a saved
   solution; one that fails more than it works stops being offered. The owner
   can remove a wrong solution (Remove on it).

From a pen drive: option 6 on the menu does the same (see **pen-drive**).

## Restart from the ERP (2026-12-29)

Drivers and some fixes only take effect after a restart. On a Windows run,
**Restart** (next to Check again) restarts the computer and brings it back to
the same run, with no need to type the line again:
1. The script registers a **one-time** sign-in task, `DB-Troubleshoot-Rejoin`,
   that deletes itself and then runs this run's line again. The computer
   restarts after 15 seconds.
2. After someone **signs in** on the computer (a password can't be typed from
   the ERP), the line runs again by itself and reconnects.
3. The live link sees the new script session and sends one **Check again**
   (`[code]/live`), so the page shows the state after the restart. The restart
   itself is never handed out twice, so a restart can't loop.

It happens only when a person presses Restart, never on its own (Claude-written
scripts still may not restart the computer). It's refused while fixes or an
approved script are running. Running the line by hand also removes a leftover
task, so nothing of ours stays on the customer's computer. Windows only.

## What it can fix (the whitelist)

The script runs only these (plus a PowerShell fix a person approved, above), and only ones the diagnosis proposed:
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

A run started this way shows, at the top of its page, whether the menu brought
the pen drive's own files up to date first (2026-12-24, see "Pen drives update
themselves" in **pen-drive**).

The same diagnosis and fixes are also available **inside Auto Check** (Try to fix on the laptop's test page and on the review screen). See **auto-check**.


**Discard** (2026-12-05): each run in the unfinished list has a Discard button. It stops that run at once so the computer can start fresh. Fixes already applied are not undone.
