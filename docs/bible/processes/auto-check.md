---
slug: auto-check
title: Auto Check (stock in + QC from the machine itself)
kind: process
audience: [owner, manager, employee]
module: live-stock-qc
routes: [/dashboard/entry/auto-check, '/qc-test/[code]', '/q/[code]', /q/go, /mac]
keywords: [auto check, mac, macbook, activation lock, find my, filevault, automatic qc, powershell, script, stock in, new entry, qc, quality check, battery report, dead pixel, keyboard test, bios password, computrace, company lock, naya maal]
sources:
  - apps/erp/app/dashboard/entry/auto-check/page.tsx
  - apps/erp/app/q/go/route.ts
  - apps/erp/app/mac/route.ts
  - apps/erp/app/qc-test/[code]/page.tsx
  - apps/erp/app/q/[code]/route.ts
  - apps/erp/app/api/qc-agent/**
  - apps/erp/lib/qc-agent/**
  - apps/erp/components/qc-agent/**
updated: 2026-12-29
---

## What this is

Stocking in a laptop or desktop and QC'ing it without typing the specs or
running PowerShell commands by hand. The physical check, cleaning, charger and
Windows install stay manual. After that:

1. On your **own** phone or PC: **New Entry → Auto Check** (or the **Auto Check**
   button on Live Stock / Stock). Leave "heat test" on unless you're in a hurry,
   and press **Start**. You get a 6-letter code.
2. On the laptop being checked: **Win + X → Windows PowerShell (Admin)** (or
   Terminal (Admin)), click **Yes**, and type the fixed line
   `irm https://erp.digitalbluez.com/q/go | iex` (the same for every laptop, so
   it can go on a sticker), then the 6-letter code (a typo just asks again).
   The screen also shows that laptop's own line with the code built in
   (`irm https://erp.digitalbluez.com/q/ABC123 | iex`) as a fallback.
   No install, no ERP login on the laptop. The commands always point at
   erp.digitalbluez.com, even when the ERP was opened on `localhost` or an
   office IP (`lib/qc-agent/origin.ts`): the laptop can't reach those.
3. The script reads the hardware (~40 s), uploads it, and opens a **test page**
   in the laptop's browser. It then runs the RAM test (4 min), the heat test
   (3 min) and the disk test (1–2 min) in the background.
4. Go through the test page while those run, one screen per area: locks, physical
   check, cosmetic grade, screen colours (tap any dot), light bleed, brightness,
   touch, keyboard (every key + stuck-key check), trackpad, speakers, microphone,
   camera, audio jack, USB ports, display output, LAN, charger, fan.
5. Back on your screen the stock-in form and QC list have filled themselves in.
   Type the last 6 characters of the **serial on the bottom sticker**, settle
   anything marked **Check this / Couldn't check / Not answered**, pick
   Purchased By, then **Stock in + Save QC**.

The whole run is roughly 10–12 minutes per laptop, mostly unattended.

## What is checked, and who decides

- **By the script:**
  - **Locks:** BIOS password (Lenovo/HP/newer Dell report it; other brands are asked by hand), company lock (Azure AD/domain/MDM/Autopilot), Computrace/Absolute, BitLocker, Windows activation.
  - **Disks:** health and wear, a 2 GB write-and-read-back test, disk errors in the system log.
  - **RAM:** a pattern test over about 70% of free memory.
  - **Heat:** whether the CPU holds its base speed after 3 minutes at full load.
  - **System:** crashes and WHEA hardware errors, devices without drivers, Wi-Fi and Bluetooth.
  - **Battery:** health (full-charge ÷ design capacity) and cycle count.
  - **Repair signs:** a "possible repair" scan covering a blank BIOS serial, a screen panel made years after the model, a generic battery maker, an unknown SSD brand, and mismatched RAM sticks.
- **By a person** (the test page, or the review screen): everything a script
  can't see, including screen dots and lines. The page shows full-screen colours
  and the engineer taps where any dot is. Also hinges, cracks, signs of the case
  being opened, liquid damage, and the cosmetic grade.
- **Nothing starts as pass.** A check that couldn't run, a warning, or an
  unanswered question blocks the save until it is answered **or skipped**. A
  failed check marks the unit **faulty** (the existing QC rule). Turning a hard
  fail into a pass needs a written reason, which is saved in that item's note as
  `OVERRIDE by engineer: …`.
- **Skip and finish later (2026-12-03).** Every row has a **Skip** button, and
  the save bar offers "Skip the N unanswered / running checks and save now", so
  a unit can be stocked in before its QC, Windows updates or tests are done.
  - A skipped check is left off the report. It is never saved as passed, and the
    QC notes list it as "skipped (check later)".
  - The save is a **partial QC**: `qc_status = 'in_progress'` (shown as
    "Incomplete" on the unit page). It never promotes a unit. A new one stays
    **QC pending**, which is not sellable and appears in Pending Tasks. Any other
    unit keeps its status. A failed check still makes it faulty.
  - **Exception:** when the only skipped check is **Windows up to date**, the
    save counts as a full pass and the unit can go on sale. Do the updates before
    handing it over.
  - A partial save only replaces the checks it answered. Earlier answers for the
    skipped checks stay on the report, so a partial re-test of a unit that
    already passed keeps it passed.
  - Finish it with **QC & Spec → Auto Test** on the unit, or the hand checklist,
    which brings the skipped items back.
- Thresholds (battery 70/60 %, SSD wear 80 %, heat 90/75 % of base clock, …) live
  in one place: `THRESHOLDS` in `lib/qc-agent/rules.ts`.

## SKU: matched or created

The review screen looks for an existing SKU with the same brand + model and the
same price-relevant fields (CPU, generation, RAM, SSD, GPU, screen) and
pre-selects it. When there isn't one, a new SKU is created from the detected
specs through the normal `resolveOrCreateSku`. Matching is done this way, not
by sending the detected specs, because `resolveOrCreateSku` only reuses a SKU
when *every* spec is identical. Auto Check fills more fields (resolution,
webcam, OS) than most existing SKUs have, so every unit would otherwise mint a
duplicate SKU. Detected values that aren't in the dropdown lists yet (a new model
name, say) are added to them on save.

The review screen always shows the full configuration read from the machine
(Brand, Model, Processor, Generation, RAM, SSD, Screen size, Graphics and the
rest of the category's stock-entry fields, required ones starred) — editable
when a new SKU will be created, read-only when an existing SKU or unit is used.

**Resembling SKUs (2026-11-25).** Before making a new SKU the review screen
also looks for an existing one whose name only *resembles* Auto Check's (one
name contains the other, the same name without spaces, or the same Apple
A-number). CPU, RAM and SSD must be recorded on both and be equal, and no other
variant field may disagree. It then offers, as the default, **Use Auto Check's
name**: a new SKU with the fuller detail, with the old one merged into it.
Units, stock, website photos, listing and URL, price and history move, and the
old SKU is archived. The other choices are *Use the existing SKU as it is* and
*Not the same*. When the name already matches and the SKU only lacks detail
(resolution, webcam, …), the default fills those fields in place. See
**merge-duplicate-skus**.

A serial already in the ERP is recognised, and the save then **only replaces
that unit's QC report** — no second stock-in. This works for any unit that is
with us (received, in stock, QC pending/passed, ready for sale, faulty, back
from RMA). Sold, on rent, reserved for a web order or scrapped is refused. A
ready-for-sale unit that passes stays on sale; a failed check makes it faulty.

**Same BIOS serial on several machines** (2026-12-05: a batch of ThinkCentre
M910q desktops all reading PC0NCL63). The script also reads each network
card's burned-in address (MAC), the BIOS UUID and the disk serials. When a
serial is already on another unit, the review screen shows **It's a different
machine with the same serial**. If the network cards differ from that unit's
last Auto Check, it switches to this mode by itself. If they only partly match, it
asks **Is this the same machine?** and the save waits for an answer. A batch
flashed from one BIOS image also shares the onboard Ethernet ID: this batch's
desktops all have Ethernet MAC 6C4B901A9F88. So one matching ID is never proof;
only the same set of cards is. The Wi-Fi card's ID is preferred for the
suggested serial. The unit is then stocked in
under its own serial: **BIOS serial + "-" + the last 6 characters of a MAC**
(e.g. PC0NCL63-AABBCC), or the full serial from its sticker if typed instead.
The BIOS serial and MACs go in the condition notes. A later Auto Check on that
machine finds it again by BIOS serial + MAC, so re-QC still works.

## Auto Test from a unit's page

**QC & Spec → Auto Test** on a laptop/desktop's detail page starts a run bound
to that unit (`qc_agent_sessions.options.asset_id`). It needs Live Stock or
Stock access (the QC route's grant), not New Entry. The run can't be closed
against a different unit.

**The machine's serial wins over a typed one (2026-12-06).**
- **The unit has no serial** (entered in a hurry, QC later): Save fills in the
  serial Auto Check read, without asking.
- **The recorded serial differs:** the review screen shows both. Save stays blocked
  until someone ticks **Correct this unit's serial to …**, because a different
  serial can also mean the wrong laptop.
- **The machine's serial already belongs to another unit:** a hard block as
  **wrong laptop**, with no tick offered.
  - Exception: a batch with one repeated BIOS serial, where the cards prove a
    different machine or the serial is already saved as `<BIOS>-<MAC tail>`.
    There the tick offers that `<BIOS>-<MAC tail>` serial instead.
- The serial is written through the normal stock edit (`PUT /api/stock`). That
  edit blocks duplicates and logs the old value to field corrections. It needs a
  Live Stock or Stock **edit** grant; without one, Save stops before QC and says
  to ask the owner.
- If the unit's SKU specs differ from the machine (RAM, SSD, CPU, model), the
  screen lists them but never changes the SKU. Fix that with Change SKU on the unit.

**Started from New Entry by mistake?** When no unit has the machine's serial, the
review screen lists units of the same type that are still with us and have **no
serial** (same model first). Choosing **It's this one** binds the run to that unit,
exactly like Auto Test from its page (`options.asset_id` + `picked_unit`, via the
review route, which needs the same Live Stock / Stock grant). The machine is then
not stocked in twice. **Not this unit — undo** removes the pick. A run started
from the unit's own page can't be unbound.

## Several laptops at once

Start one check per laptop; each gets its own code and runs independently
(RAM, heat and disk tests run on each laptop by itself). While one is open,
**+ Check another laptop** opens a new tab for the next code. Every open run
is listed under **Unfinished checks** on the Auto Check start screen (yours;
managers and the owner see everyone's), so the engineer can hop between
laptops and save each when its tests finish. Codes last 3 days (a Troubleshoot
line typed on a customer's computer: 2 hours); saving ends the run at once.

## What gets saved where

- `POST /api/stock-intake`: the unit (`asset_ledger`, `source = employee_intake`,
  `qc_pending`), its `stock_movements` receipt, SKU match/create, audit entry.
  Unchanged route.
- `PUT /api/asset-ledger/[id]/qc`: one `asset_qc_checks` row per check (the
  labels are customer-readable because they feed the website Test Report; notes
  stay internal), grade, battery %, backup hours, conditions. Unchanged route.
- `qc_agent_sessions`: the raw hardware report, background results and test-page
  answers, kept after the save with `asset_id` set, as the unit's "hardware as
  received" record.

## On a Mac (MacBook, iMac, Mac mini)

Same flow, same code, same review and save. On the Mac: **Command + Space →
Terminal**, type `curl -L erp.digitalbluez.com/mac | bash` (the same line for
every Mac), then the 6-letter code, then the Mac's login password. The password
is used on the Mac only (sudo) and is never sent; pressing Enter skips it, and
the checks that need it show "Couldn't check".

The step-by-step test page needs **Safari 15.4 or newer** (macOS Catalina
10.15.7 or later). The script checks the Safari version: an older Safari is
skipped for Chrome, Firefox or Edge if one is installed; otherwise it says
Safari is too old (update macOS, or install Chrome). It always prints the test
page address in Terminal so it can be opened by hand. The background tests run
either way. This is why the ERP's `browserslist` (`apps/erp/package.json`)
targets Safari 14+: Next.js's default target (Safari 16.4) put syntax in the
page that Catalina's Safari 15.6 can't parse, so the page never started there.

- **Mac locks:** Activation Lock / Find My (the lock that makes a used Mac
  unsellable — hard fail), company DEP/MDM enrollment and a Remote Management
  setup waiting for the Mac (password), firmware password (Intel, password; N/A
  on Apple Silicon), FileVault.
- **Shared tests, Mac sources:** S.M.A.R.T. status (Verified/Failing — a Mac
  can't report SSD wear %, so SSD health % stays blank), a 2 GB write/verify
  (the cache is flushed only with the password, otherwise it warns), a Perl RAM
  pattern test, heat (Intel: macOS's CPU speed limit; Apple Silicon: thermal
  pressure, password), kernel panics in 90 days, battery = Apple's own maximum
  capacity % + condition ("Service Recommended" fails), Wi-Fi, Bluetooth, USB
  ports by location, external display.
- **Mac guided steps:** a Mac keyboard layout (fn can't be seen by a browser,
  so it's the Fn-keys question), Touch Bar and Touch ID (skipped on models
  without them), the screen-coating ("staingate") check, force click.
- **Model:** macOS reports `MacBookAir10,1`, not the A-number. A table
  (`lib/qc-agent/mac-models.ts`) turns it into **MacBook Air A2337** + model
  year + screen size + Touch ID/Touch Bar. A Mac missing from the table shows
  the family name: type the A-number once (and add the row). Apple SKUs match
  **by A-number**, so "Macbook A2337" and "MacBook Air A2337" are the same.
  Apple SSD sizes round to 128/256/512 GB, 1/2 TB.
- Windows-only checks (BIOS password, Computrace, BitLocker, activation,
  disk-error log, Device Manager, original-parts scan) don't exist on a Mac; on
  the unit's manual QC form an Apple unit only sees the Mac items and vice versa.

## The fixed line (`/q/go`) — and why there's no pen-drive file

`/q/go` is the same small script for every laptop: it asks for the code,
checks it with `/q/<code>?check=1` (re-asking on a typo, expired code or no
internet) and runs that code's normal script. The line keeps `https://`
because Windows PowerShell 5.1 doesn't follow the http→https redirect.

A double-click `DB Auto Check.cmd` launcher on a pen drive was tried and
removed (2026-11-30): Windows Defender blocks a file that asks for admin and
runs downloaded PowerShell, which is exactly what it was. Code-signing doesn't
reliably fix that for a `.cmd`, so the typed line is the supported way.

## BIOS locks, two batteries, drivers (Windows)

- **BIOS lock:** Lenovo reports which passwords are set (power-on, supervisor,
  hard disk, system management); HP and Dell name theirs. Any of them is a hard
  fail naming the lock. Brands that don't report it get the guided question.
- **Battery capacity sources:** the script tries the `powercfg` battery report
  first, then the battery driver directly (`IOCTL_BATTERY_QUERY_INFORMATION`,
  the way Windows' battery icon and BatteryInfoView read it), then the
  firmware counters through WMI (`root\wmi`
  BatteryStaticData / BatteryFullChargedCapacity / BatteryCycleCount, what
  BatteryInfoView reads), then Win32_Battery. The report keeps `source` and,
  when a source failed, `problems`, shown in the check's note. Added after
  `powercfg` came back empty on four Lenovo T450s (Windows 10 22H2).
- **Two batteries** (ThinkPads with internal + external): each battery's own
  health % and cycles are shown. Since 2026-12-19 (owner) the check, the grade
  and the saved battery health use the **main** one, Battery 1 (the first
  Windows lists). It **passes at 60% or more** and the grade isn't lowered; the
  second only adds backup on top. Main under 60% fails. A second battery under
  60% is a warning: replace it, or sell the laptop without it.
- **Drivers:** the first scan lists Device Manager errors and spots the
  Microsoft Basic Display Adapter (no graphics driver, so brightness won't
  work). With **"Install missing drivers from Windows Update"** on (start
  screen, default on), after the disk test the script asks Windows Update for
  missing drivers, installs them through the built-in Windows Update Agent
  (admin needed), and checks Device Manager again. Some
  maker-only extras (e.g. Lenovo hotkey utilities) aren't on Windows Update.
- **"All devices working" is about Device Manager** (2026-12-19): it passes when
  every device has a working driver, there's a real display driver and
  brightness control. A restart still waiting after an install only adds
  "Restart once before packing". Maker drivers that are on offer but didn't
  install (their installers often refuse a model the catalog lists) are only
  noted. Before, each Check again re-installed, asked for a restart again, and
  the check never passed. It still warns for a device not working, a missing
  display driver, no brightness control, or devices waiting for a restart
  (Device Manager code 14).

## Date & time correct (2026-12-29)

The script sends the machine's clock with its report (Windows and Mac), and the
ERP compares it with its own on arrival (`stampClock`, `lib/qc-agent/parse.ts`).
The check (`clock` in `lib/qc-agent/rules.ts`):
- **Hard fail:** Windows' install date is in the future. Windows went on while
  the BIOS clock was wrong, so its own files carry future dates, and licensed
  software (ANSYS, Autodesk, anything on FlexNet) refuses to start with "System
  clock has been set back". Only a reinstall with the right BIOS date clears it.
  Windows stores that date as 32-bit seconds, so a 2097 install reads as 1961.
  Any install year before 2000 is read as the wrapped-around date
  (`windowsInstallTime`). Found on a customer's Precision Tower 5810
  "installed on 9/10/2097".
- **Warn:** Windows' log has entries dated in the future (the clock was wrong for
  a while after the install).
- **Fail:** the clock is more than a day out. Set the BIOS date and time, then
  Check again. If it goes wrong after a power-off, replace the CMOS battery.
- **Warn:** the clock is more than 10 minutes out (time zone or time sync off),
  or the time zone isn't India.
- **Unknown:** no clock in the report (a run from before this check). Press
  Check again.

The pen drive's install screen also warns about a wrong BIOS year before
Windows goes on (see [Pen drive](pen-drive.md)).

## Windows up to date

After the disk test the script searches Windows Update once (admin needed):
- **drivers** are installed when "Install missing drivers" is on;
- **BIOS / firmware** updates are **never** installed automatically, only
  listed. A BIOS flash happens on the next restart, and a power cut during it
  kills the board, so it's a person's decision (charger plugged in). Added
  after the first T450s run queued a Lenovo BIOS 1.34 flash on its own;
- **Windows updates** (security, cumulative, Defender...) are only listed.

The **Windows up to date** check (2026-12-19) warns only for updates that
matter: security, cumulative and other important updates. It no longer counts
Defender's virus definitions (new several times a day), the malicious software
removal tool, optional previews, or feature updates (a new Windows version).
The exception is Windows 10 older than 22H2 (build under 19045), which gets no
security updates: that warns to install 22H2 by hand, about 1 hour. A restart
still waiting only adds "Restart once before packing". Updates that a Check
again installed OK no longer count as pending (before, they still did, so it
never passed).

**Check again** on it searches Windows Update and then **installs** the
important updates in the background, on our own stock only, never a feature
update or preview. The row shows "Installing…" while that runs: the laptop says
so every few seconds, and a laptop that stopped reporting for 2 minutes no
longer counts as installing. On "All devices working" Check again installs the
drivers offered (never firmware). The review
screen's **Windows Update** box lists drivers installed, drivers still
available, pending Windows updates, firmware and whether a restart is needed, taking 1–2 minutes with
no installs.

## Maker updates: Lenovo, HP, Dell (hotkeys, camera, audio, BIOS)

After Windows Update the script reads the **maker's own update catalog**. It
installs nothing of the maker's tools to do so.

| Maker | Catalog (the one its own tool uses) | Fit and "already installed" |
|---|---|---|
| **Lenovo** | `download.lenovo.com/catalog/<MT>_Win10.xml` (System Update) | package descriptors |
| **HP** | `hpia.hpcloud.hp.com/ref/<board>/<board>_64_<os>.<release>.cab` (HP Image Assistant) | each softpaq's `.cva`: `[Devices]` IDs, `[DetailFileInformation]` file version, BIOS family/version |
| **Dell** | `downloads.dell.com/catalog/CatalogIndexPC.cab`, then the model's catalog by system SKU (Dell Command Update) | PCI vendor/device pair, driver version |

- CABs are opened with Windows' own `expand.exe`.
- Every download is verified against the catalog's SHA-1 / SHA-256. This was
  checked on real HP and Dell files.
- When several packages cover the same chip, only the newest is offered.
- **Drivers** install automatically when "Install missing drivers" is on.
- **BIOS / firmware** are listed in the maker's updates box and installed only
  when ticked. The laptop first checks:
  - the charger is in;
  - the battery is at least 30%;
  - BitLocker is paused for one restart.
- **Other brands** (ASUS, Acer, MSI…) have no public catalog. They get Windows
  Update, plus a link to the maker's support downloads
  (`lib/qc-agent/vendors.ts`).

## Browser on Windows

Chrome is used if installed. Otherwise an Edge older than 111 (fresh Windows
installs ship one) is updated first with Edge's own updater, then opened with
`--no-first-run` so its welcome screen doesn't replace the link. The address is
always printed. On the test page, Back/Next stay pinned to the bottom, and the
keyboard test stops capturing keys once it's finished, so arrows / Tab / Space
work again (handy when the touchpad can't scroll before its driver is in).

## Chrome first, and the USB port count

- **Chrome first (Windows, 2026-12-10).** On our own stock (not Troubleshoot, not
  a pen drive's "just check"), the script checks for Google Chrome before
  anything else and installs it when missing. It uses Google's own enterprise
  installer, checks it's signed by Google, and deletes it afterwards. Chrome
  itself stays, the same as on a pen-drive install. Without administrator, or
  without internet, it says so and the test page opens in Edge. A pen-drive
  install normally already put Chrome on from the stick, so nothing is downloaded.
- **USB ports are counted by port, not by device.** A pen drive keeps the same
  device ID in every port, so the script reads which port a device is in each time
  it is plugged in. One pen drive moved through 3 ports counts as 3, and a pen
  drive that was already plugged in at the start counts once it's moved to
  another port.
- **Unexpected shutdowns are counted once each.** Windows logs one sudden power-off
  twice (Kernel-Power 41 and EventLog 6008, seconds apart), so events within
  2 minutes count as one. The note gives the date and time, and says when it was
  on the day Windows was installed (usually forced off during setup, or a weak
  battery running flat). It stays a warning for a person to answer.

## "Not connected" and reconnecting

The script keeps reporting (USB ports, charger, screens) until the check is
saved or the code expires (3 days). It used to quit 2 minutes after the tests
and the test page were finished, so going back to the USB step found nobody
listening. On Windows it also switches off console QuickEdit for its window:
a click inside a classic PowerShell window otherwise pauses the script.

Both the test page and the ERP screen show **Check again** while the laptop
isn't reporting, with the line to run. Running the line again after the
background tests finished **reconnects** (`/q/<code>` sees `stage = done`): it
skips the hardware report (that would wipe the results), the tests and opening
another page, and only restarts the live link.

## "Check again" on a failed check

Any automatic check decided from the hardware facts (Windows activated,
battery, BIOS lock, BitLocker/FileVault, drivers, company lock, Wi-Fi,
Bluetooth, disk health...) that shows Fail / Check this / Couldn't check has a
**Check again** button on the review screen. Fix the thing (activate Windows,
swap the battery, remove the password), press it, and within a few seconds the
script on the laptop re-reads its facts (`interactive_results.command =
recheck` → `/api/qc-agent/<code>/recheck`). Only `hardware_report` is
replaced: the RAM / heat / disk results, live link and test-page answers stay.
The laptop can only answer a re-check that was actually asked for, and only
for the same serial. The RAM, heat and disk read/write tests are timed runs,
not facts, so they have no Check again. The laptop must be connected
(reconnect first if not).

## "Test again": only some checks, e.g. after replacing a part (2026-12-19)

Replaced the fan, the battery, the keyboard? **Test again** on the review screen
(next to the QC heading, Windows) picks the checks to test again. Every other
result of the run stays:
- **hands-on checks** (fan, speakers, keyboard, camera...): their answers are
  cleared and the laptop's test page opens again showing **only those**;
- **RAM / heat / disk test**: that test alone runs again in the background.
  The **fan** gets the heat test again so it spins up under load; its old heat
  result stays unless the heat test itself is picked;
- **drivers / Windows updates / Microsoft 365 / activation**: the same as their
  Check again (search and install);
- everything else is re-read from the laptop.

If the laptop was switched off for the repair, start it and **run the same
line again** (or the pen drive's shortcut). A run whose tests finished, or that
had a Test again, only **reconnects**: nothing is repeated, and the picked
checks are tested. A laptop that stopped in the middle of a Test again can be
asked again once it hasn't reported for a minute.

**Already saved?** The saved screen has **Test some checks again**. It makes a
**new code for the same unit**, with the saved run's results copied in
(`options.retest_of`), and the picked ones cleared. On the laptop run the line
and type that code; Save is then an ordinary re-QC of the unit. Units that were
closed without a unit (check only), and Macs, start a normal new Auto Check.

How: `POST /api/qc-agent/sessions/[id]/retest` (`lib/qc-agent/retest.ts`
builds the laptop command: `recheck` plus `stages` and `open_page`). The
test page reads `interactive_results.retest`. The live heartbeat lays new
background results over the old ones, so a test run alone doesn't wipe the
others. A full run still starts clean, because `/report` clears them.

## RAM, SSD and graphics

- **SSD health %** = 100 − the drive's own "life used" counter (worst internal
  drive). Pre-filled on the review screen, editable, stored on the unit as
  `asset_ledger.storage_health_percent` and shown in its QC summary next to
  battery health; also typeable on the manual QC form. Needs Admin PowerShell.
- **RAM health** is the RAM test's result (errors, GB tested, passes), shown
  on the review screen and in the unit's QC summary and notes.
- **Graphics memory** comes from the display driver's registry
  (`HardwareInformation.qwMemorySize`); Windows' usual `AdapterRAM` is 32-bit
  and wrong from 4 GB up. The GPU is saved the way the dropdown spells it,
  e.g. `4GB NVIDIA T500`. SKU matching treats `NVIDIA T500` and `4GB NVIDIA
  T500` as the same card, and only compares memory when both state it.

## The code is the only credential on the laptop

The laptop never signs in. `/q/go` (no secrets, useless without a code),
`/q/[code]`, `/qc-test/[code]` and `/api/qc-agent/[code]/*` accept the 6-letter code (32^6 combinations, expires
after 3 days -- 2 hours for a customer's Troubleshoot line -- dead the moment the run is saved). They can only write into
their own `qc_agent_sessions` row, never stock or QC. Everything real is written
by the engineer's own logged-in save. The table is service-role only (RLS on, no
policies, anon/authenticated revoked).

## Limits, plainly

- The in-Windows RAM test catches most bad RAM, but a boot-time MemTest86 run is
  deeper. Use it on units that fail or show crash history.
- Temperature in °C is only available on machines that report it, so the heat
  verdict is based on speed held, not °C.
- Without an Admin PowerShell, disk wear, BitLocker and TPM can't be read. Those
  checks show "Couldn't check" and must be decided by hand.
- The script expects English Windows for the Wi-Fi network count.
- Mac: tested end to end on an Apple Silicon MacBook Pro. An Intel MacBook Pro
  (2020, Catalina) ran the collector and background tests at the shop; its
  test page then failed to start on Safari 15.6, fixed 2026-11-25 (see above).
- Macs on Mojave or older (Safari 14 or below) get an unstyled test page in
  Safari: update macOS or use Chrome.
- Desktops have no Generation field in their SKU template, so a desktop's CPU
  generation is detected but not saved. Add the field in Settings → SKU
  Categories and Auto Check fills it automatically.

## Related

**qc-a-unit**, **receive-stock**, **live-stock-qc**, **create-and-edit-a-sku**.

## Pen drive: no code to type (2026-12-03)

With a shop pen drive plugged in, the `/q/go` line skips the code. It offers QC
for stock entry, **check only** (no entry, nothing installed) or troubleshoot.
Check-only runs show **Close check (no entry)** and **Switch to stock entry** on
the review screen. See **pen-drive**.
With an install pen drive, option **4** restarts the laptop from the pen drive
once, without the BIOS, to install Windows fresh.
Making a pen drive takes the Windows files from the fastest source first (the computer's copy, another DB pen drive, local ISOs, then the server), and **Update a pen drive** refreshes one in seconds. See **pen-drive**.

## Drivers for the main features, and the driver library (2026-12-04)

- **Main features have drivers** is its own QC check (Windows). It runs the
  Troubleshoot diagnosis for display/brightness, speakers, microphone, Wi-Fi,
  Bluetooth, camera, touchpad and Fn keys (desktops: display, sound, plus Wi-Fi
  and Bluetooth only if fitted). It waits until Windows Update and the maker's
  catalog have installed drivers, then shows each feature as OK or names the
  problem. **Check again** also re-searches and installs Windows Update drivers.
- **Driver library.** Every maker driver (Lenovo, HP, Dell) that a laptop
  installs OK is recorded per model in `driver_library`. Only the makers' own
  HTTPS hosts are accepted, with a plain file name and a SHA-1/SHA-256.
  - The office server fetches that exact file from the maker every 10 minutes
    (`scripts/pendrive/driverlib-sync.sh`), checks the checksum, and writes a
    file list per model.
  - Pen drives carry the library. While installing Windows, a pen drive copies
    only that laptop model's drivers to `C:\DBDrivers`.
  - Auto Check's maker step installs from there, or from a DB pen drive that is
    plugged in, before downloading. Every file must match the maker catalog's
    checksum on the laptop itself.
- **After a restart** a pen-drive-installed laptop rejoins its own Auto Check
  run by itself at sign-in (a scheduled task). The desktop shortcut and the
  pen drive's option 1 also rejoin the same run.
- **Cleanup on Save.** When the run is saved in the ERP, the laptop removes the
  hidden Auto Check items:
  - the rejoin task and the desktop shortcut;
  - `C:\DBSetup`, `C:\DBDrivers` and the temp and download folders;
  - the Office setup folder, once Microsoft 365 has finished installing;
  - the PowerShell history lines with our address.

  The DB account, its automatic sign-in and the shop Wi-Fi stay (owner's
  decision); the customer changes them. If the laptop is off at Save, it cleans
  up at the next sign-in.

**Check again on the driver rows (2026-12-04, later):** besides re-reading the
laptop and Windows Update drivers, it re-runs the maker's own catalog
(Lenovo/HP/Dell) and installs its drivers, which takes 5–15 minutes. Its results
replace an earlier failed maker step on the review screen. Before asking the
maker, the step waits up to 3 minutes for the internet, because Windows Update
often swaps the Wi-Fi driver just before. If it still can't reach the maker, it
says "no internet" instead of "no update list". **Check again on Windows
activated** runs activation with the key built into the BIOS.

**Drive encryption:** clean Windows 11 installs switch on device encryption by
themselves, and with the local DB account the recovery key is saved nowhere. The
pen drive's install blocks it (`PreventDeviceEncryption`), and the first sign-in
turns it off if it started anyway. First sign-in also activates Windows with the
BIOS key once online.

**Microsoft 365 installed** (2026-12-04) is a QC row on Windows laptops:
- **Installed**: shows the version.
- **Installing**: still installing in the background. The laptop checks every few seconds, so the row turns green by itself when the install ends (2026-12-19), with no Check again needed. Any Office app counts as installed, so an "Excel only" install passes too.
- **Not installed**: shows the Office installer's own last error lines.

**Auto Check installs it by itself** (2026-12-21), right after Chrome, on our
own stock when it is missing and not already installing. It never does this on
a Troubleshoot or check-only run, or once the row is marked N/A. This covers a
laptop that already had Windows, and a pen-drive install that a restart cut off.
It takes 10–20 minutes in the background, in the run's edition (the pen drive's
home or business; home for the typed line), while the tests carry on.

**Boot data in every report** (2026-12-22): `hardware_report.boot` records the
boot mode (UEFI/Legacy), the BIOS's own boot entries (admin only), and for a
plugged-in DB pen drive its partition, format, cluster size and the size and
SHA-256 of its boot files. It is only read and stored, for diagnosing a laptop
that won't start from the stick; see "A laptop that won't start from the pen
drive" in the pen drive chapter.

Storage drivers placed in the pen drive's `db\drivers` (Intel RST/VMD, RAID)
are also added to the Windows it installs (2026-12-24). Without them, a machine
whose disk needed one would crash at its first start. A Dell Precision whose
NVMe sits behind Intel VMD needs VMD turned off in the BIOS instead (see the
pen drive chapter).
Whenever the pen drive's menu runs online, it also refreshes the stick's own
small files from the ERP, the installer included, so an old stick installs with
the current steps (2026-12-24, "Pen drives update themselves").
The run page then shows a note at the top: pen drive updated (with which files),
already up to date, or not checked.
**Check again** tries again if it didn't finish. Mark it **N/A** when a laptop
is sold without Microsoft 365.
On Save, the cleanup also removes Windows' saved setup answers and automatic
sign-in. No script, key or command of ours stays on the laptop.
Microsoft 365 installs **in the background** after Check again; the laptop keeps reporting, and the row updates when the install ends. If any requested step fails, the laptop reports why and carries on. Auto Check never stops because of it.

## Try to fix, inside Auto Check (2026-12-04)

When a hands-on test fails during Auto Check, fix it there and then, with no
second run:
- **On the laptop's test page.** A step marked **Problem** (microphone,
  speakers, camera, keyboard/Fn, touchpad, display/brightness, USB, LAN) shows a
  **"Problems found — try to fix them here"** box. **Try to fix** runs the safe
  fixes Troubleshoot's own diagnosis proposes for that feature: driver, device
  re-enable or reinstall, audio/Bluetooth/camera service restart, privacy
  permission, Wi-Fi on. It never runs network reset, Windows updates or BIOS.
  **Test it again** jumps back to that step. If the diagnosis says hardware, it
  names the part.
- **On the ERP review screen.** A **"Problems found — fix them here"** box
  lists failed tests and driver/setting problems, with one button per proposed
  fix and **Fix all safe ones**.

It uses the same diagnosis (`qcFixCards()` in `lib/qc-agent/troubleshoot.ts`)
and the same fix whitelist and laptop fix job as Troubleshoot. After the fix
the laptop re-reads itself. The feature stays listed until its step is tested
again and passes.

**Drive encryption on stock is turned off by Auto Check itself** (2026-12-04). On a QC-for-stock-entry run the laptop switches BitLocker/device encryption off, which needs no key while Windows is running, and blocks Windows from switching it back on. The row shows it as **being turned off** until done. **Check again** on that row does the same. It never happens on a **Troubleshoot** (customer's) or **Check only** (vendor's) laptop.

**Discard** (2026-12-05) next to each run in *Unfinished checks* (Auto Check and Troubleshoot) throws that run away so a laptop can start fresh. Nothing is stock or QC until Save, so nothing in stock changes. The code stops working at once, the laptop's script stops, and the pen drive starts a new run next time. A saved check can't be discarded.

**Dropped connection** (2026-12-05): uploads are retried for about 2.5 minutes. Whenever an upload fails, a QC run checks the Wi-Fi network it started on and reconnects to it, switching the adapter back on or re-adding the network if a new Wi-Fi driver lost it. The Wi-Fi settings are held in memory only. Troubleshoot runs don't do this, because they change nothing on a customer's computer until Fix. Desktops are best on a LAN cable.

**A restart in the middle of an install is never repeated** (2026-12-05). A chosen maker/BIOS install or fix is handed to one script session only. If the computer restarts before it reports back (a BIOS update restarts it by itself), the rejoined script doesn't get it again, so the BIOS is never flashed twice. The install shows as interrupted; press **Check again** to see what is installed now. Before such an install, the script also creates the rejoin-after-restart task if the laptop has none. Sign in as DB after the restart, and Auto Check comes back 30 seconds later.

**Rejoin after restart follows the current run** (2026-12-05). The pen drive's rejoin task and **DB Auto Check** desktop shortcut are made for the first run. When the laptop moves to a new run (the old one discarded), the script repoints both at the new code, so a BIOS-update restart doesn't land on a dead code. They're only updated when they already exist, and Save still removes them.

**Your answers on the review screen are saved as you go** (2026-12-04): every Pass / Fail / N/A / Skip click, note and the typed sticker serial are kept on the run, so a reload, another device or the laptop reconnecting never loses them. QC is still recorded only when you press Save.

On a shop pen drive, **DB Auto Check.cmd** (right-click → Run as administrator) opens the same menu as the typed line. Pen-drive runs stay open for 3 days. See **pen-drive**. Its option 5 readies a laptop **without** Auto Check (a repair, or one already tested): pick Microsoft 365, Chrome, Windows updates and/or drivers; nothing goes into the ERP.
The pen drive also carries **DB Auto Check – copy this line.txt** with the line to paste.

## Desktops: tower / mini PC, with or without a monitor, and all-in-ones (2026-12-05)

**What the BIOS says decides laptop or desktop** (system type and chassis
type). A "battery" only counts when the BIOS says nothing, and only a real one
with capacity: desktops report a UPS or a wireless keyboard/mouse battery too.
A ThinkCentre M720q had been taken for a laptop and got hinge, keyboard,
trackpad and brightness steps.

| Desktop | Checks it gets |
|---|---|
| **Tower / mini PC** | No screen, keyboard, trackpad, speaker, mic, hinge or battery steps. Camera is N/A by itself when none is found. Fan and PSU, USB, display output, audio jack and LAN stay. Its monitor is never treated as a built-in screen (so no screen size in the specs). |
| **Sold with a monitor** | The test page asks once, *"Is a monitor sold with this desktop?"*. Yes adds the monitor's screen tests (dead dots, light bleed), but no brightness keys. |
| **All-in-one** (chassis type 13, or an iMac) | Tested like a laptop's screen and audio: screen tests, brightness, speakers, microphone, camera, plus touch if it has a touch screen. No keyboard, trackpad or hinges. |
**Useful commands** (Auto Check start and waiting screens, Make Pen Drive page): copy-ready serial number, model, activation, BitLocker, restart-into-BIOS and Mac commands. They're the same list as on the pen drive.

