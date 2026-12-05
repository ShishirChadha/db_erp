// Handy Windows / Mac commands for the shop (and to send a customer), shown in
// Auto Check ("Useful commands") and written into the pen drive's
// "DB Auto Check - copy this line.txt". One list, so both always match.
// All read-only unless the note says otherwise. ASCII only (it goes into a
// Notepad file).

export interface UsefulCommand { label: string; cmd: string; note?: string }
export interface CommandGroup { title: string; where: string; items: UsefulCommand[] }

export const USEFUL_COMMANDS: CommandGroup[] = [
  {
    title: 'Identify the computer',
    where: 'Windows: Start > type PowerShell > open Windows PowerShell',
    items: [
      { label: 'Serial number', cmd: '(Get-CimInstance Win32_BIOS).SerialNumber' },
      { label: 'Maker and model', cmd: 'Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer, Model' },
      { label: 'Processor', cmd: '(Get-CimInstance Win32_Processor).Name' },
      { label: 'RAM sticks', cmd: 'Get-CimInstance Win32_PhysicalMemory | Select-Object Manufacturer, @{n="GB";e={$_.Capacity/1GB}}, Speed' },
      { label: 'Disks and their health', cmd: 'Get-PhysicalDisk | Select-Object FriendlyName, MediaType, HealthStatus, @{n="GB";e={[int]($_.Size/1GB)}}' },
      { label: 'Windows version', cmd: 'winver', note: 'Opens a small window.' },
      { label: 'Serial number (older Windows 10, Command Prompt)', cmd: 'wmic bios get serialnumber' },
    ],
  },
  {
    title: 'Windows licence and status',
    where: 'Windows PowerShell or Command Prompt',
    items: [
      { label: 'Is Windows activated?', cmd: 'slmgr /xpr', note: 'Opens a small window with the answer.' },
      { label: 'Activate with the key built into the BIOS', cmd: 'slmgr /ato', note: 'Needs Terminal (Admin) and internet. Changes the activation.' },
      { label: 'Drive encryption (BitLocker) status', cmd: 'manage-bde -status C:', note: 'Needs Terminal (Admin).' },
      { label: 'Turn drive encryption off', cmd: 'manage-bde -off C:', note: 'Needs Terminal (Admin). Changes the computer: decrypts the drive in the background.' },
      { label: 'Devices with a problem (missing drivers)', cmd: 'Get-PnpDevice -PresentOnly | Where-Object Status -ne "OK" | Select-Object Class, FriendlyName, Status' },
      { label: 'Open Windows Update', cmd: 'start ms-settings:windowsupdate' },
    ],
  },
  {
    title: 'Restart into...',
    where: 'Terminal (Admin): Win + X > Terminal (Admin)',
    items: [
      { label: 'The BIOS / UEFI setup', cmd: 'shutdown /r /fw /t 0', note: 'Restarts at once - save your work first.' },
      { label: 'The "Use a device" menu (start from a pen drive)', cmd: 'shutdown /r /o /t 0', note: 'Restarts at once - save your work first.' },
    ],
  },
  {
    title: 'Mac',
    where: 'Terminal: Command + Space > type Terminal',
    items: [
      { label: 'Serial number', cmd: 'system_profiler SPHardwareDataType | grep Serial' },
      { label: 'Model, chip, memory', cmd: 'system_profiler SPHardwareDataType | grep -E "Model Name|Model Identifier|Chip|Processor Name|Memory"' },
      { label: 'Battery health and cycle count', cmd: 'system_profiler SPPowerDataType | grep -E "Cycle Count|Condition|Maximum Capacity"' },
    ],
  },
]

/** The same list as plain text, for the pen drive's Notepad file. */
export function usefulCommandsText(): string {
  const out: string[] = ['', 'OTHER USEFUL COMMANDS (copy and paste; read-only unless a note says otherwise)', '-----------------------------------------------------------------------------']
  for (const g of USEFUL_COMMANDS) {
    out.push('', g.title.toUpperCase() + '  (' + g.where + ')')
    for (const c of g.items) {
      out.push('  ' + c.label + (c.note ? '  -- ' + c.note : ''))
      out.push('      ' + c.cmd)
    }
  }
  out.push('')
  return out.join('\r\n')
}
