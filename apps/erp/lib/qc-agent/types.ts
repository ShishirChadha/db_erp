// Shapes the Auto Check PowerShell script (lib/qc-agent/script.ts) and the
// /qc-test page send up. Every field is optional on purpose: a laptop that
// doesn't expose a WMI class, or a script run without admin rights, just leaves
// it out -- the rules turn a missing fact into "couldn't check", never a pass.

export interface HwDisk {
  name?: string
  media_type?: string        // 'SSD' | 'HDD' | 'Unspecified'
  bus_type?: string          // 'NVMe' | 'SATA' | 'USB' | ...
  health?: string            // 'Healthy' | 'Warning' | 'Unhealthy'
  operational?: string
  size_bytes?: number
  // Get-StorageReliabilityCounter (admin only)
  wear?: number | null       // percent of rated life used
  temperature?: number | null
  temperature_max?: number | null
  read_errors_uncorrected?: number | null
  write_errors_uncorrected?: number | null
  read_errors_total?: number | null
  power_on_hours?: number | null
  serial?: string
}

export interface HwMonitor {
  maker_code?: string        // EDID 3-letter PNP id (AUO, BOE, LGD, ...)
  product_code?: string
  serial?: string
  name?: string
  year?: number | null
  week?: number | null
  width_cm?: number | null
  height_cm?: number | null
  internal?: boolean
}

export interface HwEvent {
  id: number
  provider?: string
  time?: string
}

/** Mac-only facts (lib/qc-agent/mac-script.ts). Absent on Windows reports. */
export interface MacFacts {
  model_identifier?: string      // "MacBookAir10,1"
  model_number?: string          // order number, e.g. "MPHF3HN/A"
  chip?: string                  // "Apple M1 Pro"; empty on Intel
  intel?: boolean
  activation_lock?: 'enabled' | 'disabled' | null   // T2 / Apple Silicon only
  find_my_token?: boolean | null // NVRAM fmm-mobileme-token-FMM present (older Intel)
  dep?: boolean | null           // "Enrolled via DEP"
  mdm?: boolean | null           // "MDM enrollment"
  dep_assigned?: boolean | null  // a Remote Management config is waiting for this Mac (admin only)
  firmware_password?: boolean | null  // Intel only, admin only
  filevault?: boolean | null
  smart_status?: string | null   // "Verified" | "Failing" | ...
  battery_condition?: string | null  // "Normal" | "Good" | "Service Recommended" | ...
  max_capacity_pct?: number | null   // Apple's own battery health figure
  panics_90d?: number | null
}

export interface HardwareReport {
  v?: number
  /** Absent = Windows (the original script). */
  platform?: 'windows' | 'mac'
  mac?: MacFacts
  is_admin?: boolean
  /** Restart waiting to finish installing updates (registry flags). */
  windows_update?: { reboot_pending?: boolean | null }
  /** A Windows Update search done on "Check again" (no installs). */
  windows_update_scan?: WindowsUpdateScan
  /** Set by /recheck: these facts were re-read after a \"Check again\". */
  rechecked_at?: string
  recheck_for?: string
  system?: {
    manufacturer?: string
    model?: string
    version?: string          // Win32_ComputerSystemProduct.Version (Lenovo's real model name)
    family?: string
    pc_system_type?: number   // 2 = mobile
    chassis_types?: number[]
    /** SMBIOS UUID (Win32_ComputerSystemProduct.UUID). */
    uuid?: string
  }
  bios?: { serial?: string; version?: string; release_date?: string; vendor?: string }
  board?: { manufacturer?: string; product?: string; serial?: string }
  enclosure_serial?: string
  cpu?: { name?: string; cores?: number; threads?: number; max_mhz?: number }[]
  memory?: { slot?: string; gb?: number; speed?: number; configured_speed?: number; manufacturer?: string; part_number?: string }[]
  memory_slots?: number | null
  disks?: HwDisk[]
  /** Boot mode, the BIOS's boot entries and any DB pen drive plugged in (2026-12-22), for "won't start from the stick". */
  boot?: { firmware?: string; entries?: string[]; pendrives?: Record<string, unknown>[] } | null
  gpus?: { name?: string; driver_version?: string; status?: string; h_res?: number; v_res?: number; vram_bytes?: number | null; adapter_ram?: number | null }[]
  monitors?: HwMonitor[]
  touch?: boolean
  cameras?: string[]
  biometric?: string[]
  bluetooth?: { name?: string; status?: string }[]
  /** mac = the card's burned-in (permanent) address -- tells apart machines whose BIOS serials are the same. */
  net?: { name?: string; description?: string; status?: string; media?: 'wifi' | 'ethernet' | 'other'; mac?: string }[]
  wifi_networks?: number | null
  wifi_connected?: boolean
  wifi_ssid?: string
  wifi_connected_signal?: number
  wifi_location_blocked?: boolean
  wifi_best_signal?: number | null
  battery?: {
    present?: boolean
    name?: string
    manufacturer?: string
    serial?: string
    chemistry?: string
    design_mwh?: number | null
    full_mwh?: number | null
    cycles?: number | null
    /** One entry per battery: ThinkPads can have an internal and an external one. */
    units?: { index?: number; id?: string; manufacturer?: string; serial?: string; chemistry?: string; design_mwh?: number | null; full_mwh?: number | null; cycles?: number | null }[]
    /** Which source gave the numbers: powercfg, firmware (WMI) or Win32_Battery. */
    source?: string
    /** Why earlier sources failed, kept so a blank reading can be diagnosed. */
    problems?: string
  } | null
  /** Display driver state: the Microsoft Basic Display Adapter means no real driver (brightness won't work). */
  display?: { basic_adapter?: boolean | null; brightness_control?: boolean | null }
  /** Microsoft 365 (Click-to-Run). */
  office?: { installed?: boolean; installing?: boolean; version?: string | null; products?: string | null; error?: string | null }
  /** The machine's own clock when the report was sent (utc, from the script)
   *  and how far it was from the ERP's clock on arrival (offset_s = ERP - machine,
   *  stamped by the server, stampClock in parse.ts). */
  clock?: { utc?: string | null; tz?: string | null; offset_s?: number | null; server_at?: string | null }
  os?: { caption?: string; version?: string; build?: string; display_version?: string; edition?: string; arch?: string; install_date?: string }
  activation?: { licensed?: boolean | null; oem_key_in_bios?: boolean | null }
  join?: {
    azure_ad?: boolean | null
    domain?: boolean | null
    enterprise?: boolean | null
    workplace?: boolean | null
    mdm_enrollments?: number | null
    autopilot_tenant?: string | null
  }
  bitlocker?: { protection_on?: boolean | null; volume_status?: string | null; percent?: number | null; off_error?: string | null } | null
  tpm?: { present?: boolean | null; ready?: boolean | null; version?: string | null } | null
  secure_boot?: boolean | null
  bios_password?: { source?: 'lenovo' | 'hp' | 'dell' | null; set?: boolean | null; detail?: string | null }
  computrace?: { windows_agent?: boolean | null; wpbt_binary?: boolean | null; bios_state?: string | null }
  problem_devices?: { name?: string; class?: string; code?: number }[]
  /** Devices per feature class with Device Manager state + driver (Troubleshoot). */
  devices?: { name?: string; class?: string; code?: number; id?: string; driver?: string | null; provider?: string | null }[]
  /** Camera / microphone access switches (Allow | Deny), per user and machine-wide. */
  privacy?: { camera?: { user?: string | null; machine?: string | null }; microphone?: { user?: string | null; machine?: string | null } }
  services?: Record<string, { status?: string; start?: string }>
  wifi_radio?: 'on' | 'software_off' | 'hardware_off' | null
  events?: HwEvent[]
  power?: { on_ac?: boolean | null; percent?: number | null }
}

export interface WindowsUpdateScan {
  searched?: boolean
  error?: string | null
  /** Drivers Windows Update offers (installed when the option is on). */
  found?: { title: string; mb?: number; severity?: string; categories?: string }[]
  /** Windows / Office / security updates -- only listed, never installed. */
  software?: { title: string; mb?: number; severity?: string; categories?: string }[]
  /** BIOS / firmware -- only listed, never installed automatically. */
  firmware?: { title: string; mb?: number; severity?: string; categories?: string }[]
  installed?: { title: string; ok: boolean }[]
  reboot_required?: boolean
}

export interface LenovoPackage {
  id: string; title: string; version: string; category?: string
  kind: 'driver' | 'bios' | 'firmware'
  status: 'available' | 'up_to_date' | 'unknown' | 'not_applicable'
  installed?: string | null; reason?: string | null
}
export interface LenovoScan {
  vendor?: 'lenovo' | 'hp' | 'dell' | 'other' | null
  mt?: string | null; catalog?: string | null; error?: string | null; bios?: string | null
  packages?: LenovoPackage[]
  /** What this scan installed itself (mode 'drivers' in the background stage). */
  results?: { id: string; title: string; result: string }[]
  reboot_required?: boolean
}
export interface LenovoInstall {
  at: string; state: 'running' | 'done' | 'bios'
  progress?: string | null; results: { id: string; title: string; result: string }[]
  reboot_required?: boolean; error?: string | null; finished_at?: string
}

export interface FixRun {
  at: string; state: 'running' | 'done'
  progress?: string | null; results: { id: string; result: string }[]
  reboot_required?: boolean; finished_at?: string
}

export interface BackgroundResults {
  stage?: 'ram' | 'heat' | 'disk' | 'drivers' | 'done'
  stage_progress?: number    // 0-100 within the current stage
  ram?: { tested_mb?: number; passes?: number; errors?: number; seconds?: number; error?: string | null }
  heat?: {
    skipped?: boolean
    seconds?: number
    on_ac?: boolean | null
    // % of base clock (Win32 "% Processor Performance") and % busy, every 5 s
    samples?: { t: number; perf: number | null; util: number | null; temp_c?: number | null; pressure?: string | null }[]
    error?: string | null
  }
  disk?: { mb?: number; write_mbps?: number; read_mbps?: number; mismatches?: number; io_errors?: number; skipped_reason?: string | null; error?: string | null
    /** Mac: false when the read-back may have come from memory (no admin password to flush the cache). */
    cache_flushed?: boolean | null }
  backup?: { minutes?: number; percent_drop?: number; hours?: number } | null
  lenovo?: LenovoScan
  lenovo_install?: LenovoInstall
  fix_run?: FixRun
  /** Windows Update driver install, after the disk test. */
  drivers?: WindowsUpdateScan & {
    skipped_reason?: string | null
    install_skipped?: string | null
    remaining?: { name?: string; class?: string; code?: number }[]
    basic_display_after?: boolean
    brightness_control_after?: boolean
  }
}

export interface LiveSnapshot {
  // Sent by the script every few seconds: what is plugged in right now.
  // `usb` holds only devices that were NOT there when the script started.
  usb?: { id: string; name?: string; path?: string }[]
  monitors_active?: number | null
  ethernet_up?: boolean | null
  on_ac?: boolean | null
  battery_percent?: number | null
  /** Microsoft 365 right now (Windows script, 2026-12-19): the report's office
   *  block is a snapshot from the start, so the review screen follows this one. */
  office?: { installed: boolean; installing: boolean } | null
  /** Windows updates installing in the background right now (Check again on "Windows up to date"). */
  updates_installing?: boolean
  // Kept by the server across snapshots (never sent by the script), so a port
  // that was tested and then unplugged still counts.
  usb_seen?: { path: string; name?: string }[]
  ethernet_seen_up?: boolean
  monitors_max?: number
}

// One answer from the /qc-test page or the review screen.
export interface GuidedAnswer {
  result: 'pass' | 'fail' | 'na'
  note?: string
}

export interface InteractiveResults {
  answers?: Record<string, GuidedAnswer>
  cosmetic?: Record<string, CosmeticLevel>
  usb_ports_declared?: number | null
  // A request for the script on the laptop (e.g. step the brightness). The
  // script remembers the last `at` it ran, so this is never cleared.
  command?: { name: 'brightness_sweep' | 'recheck' | 'lenovo_install' | 'fix' | 'ai_script' | 'restart'; at: string; scan_updates?: boolean; install_drivers?: boolean; maker?: boolean; activate?: boolean; decrypt?: boolean; install_office?: 'home' | 'business'; ids?: string[]
    /** Typed requests (2026-12-15): Chrome, Office with only these apps, Windows' own updates. */
    install_chrome?: boolean; office_apps?: string[]; install_updates?: boolean
    /** ai_script: the troubleshoot_asks row and the PowerShell a person approved. */
    ask_id?: string; script?: string
    /** "Test again" (2026-12-19): run only these background tests again, and/or open the test page. */
    stages?: ('ram' | 'heat' | 'disk')[]; open_page?: boolean
    /** The script session that took this install / fix (live route): another session -- the
     *  laptop restarted mid-install -- never gets it again. */
    taken_by?: string } | null
  finished?: boolean
  /** "Test again" (2026-12-19): the checks picked in the ERP. The test page on the
   *  laptop shows only these; every other result of the run is kept. */
  retest?: { keys: string[]; at: string } | null
}

export type CosmeticLevel = 'like_new' | 'light' | 'visible' | 'damaged'

export interface SessionOptions {
  heat_test?: boolean
  /** A run made by "Test again" on a saved run: that run's id (its results were copied in). */
  retest_of?: string
  /** Windows: install missing drivers from Windows Update after the disk test. */
  install_drivers?: boolean
  /** 'troubleshoot' = a customer's computer (repair job), never stocked in or QC'd. */
  mode?: 'qc' | 'troubleshoot'
  repair_job_id?: string
  /** Troubleshoot: a restart a person asked for from the ERP (sessions/[id]/restart),
   *  and when the computer came back on this run after it. */
  restart?: { at: string; by?: string | null; back_at?: string | null }
  complaints?: string[]
  /** Troubleshoot: also run the RAM / heat / disk stress tests. */
  stress?: boolean
  /** Started by a shop pen drive (lib/qc-agent/usb-keys.ts). */
  source?: 'usb'
  usb_key_id?: string
  usb_serial?: string
  /** The machine's network-card addresses (sorted, comma-joined): with usb_serial, which machine a pen-drive run belongs to. */
  usb_mac?: string
  usb_purpose?: 'entry' | 'check' | 'troubleshoot'
  /** Microsoft 365 edition for Check again on "Microsoft 365 installed" (from the pen drive). */
  office_kind?: 'home' | 'business' | null
  /** Pen drive "just check": looked at only, never stocked in (unless switched). */
  check_only?: boolean
  /** Pen-drive Troubleshoot: apply the safe fixes by itself (isAutoSafeFix). */
  auto_fix?: boolean
  auto_fix_at?: string
  auto_fix_ids?: string[]
  auto_fix_rounds?: number
  /** Discarded from "Unfinished checks" (DELETE sessions/[id]): expired at once. */
  discarded_at?: string
  discarded_by?: string
  /** Earlier rounds' fix results, kept when the line is run again. */
  fix_history?: { at: string; results: { id: string; result: string }[] }[]
  /** Set when the run was started from a unit's own QC tab ("Auto Test"):
   *  the result is saved against this unit only, never stocked in. */
  asset_id?: string
  /** asset_id came from the review screen's "Already entered without a serial? It's
   *  this one" pick, not from the unit's page -- so it can be undone. */
  picked_unit?: boolean
  /** A typed request is waiting for the laptop's scans before the bank / Claude look at it (live route). */
  ask_waiting?: boolean
  /** The last typed-request answer, printed once in the laptop's window (pen-drive runs). */
  notice?: { at: string; text: string } | null
}
