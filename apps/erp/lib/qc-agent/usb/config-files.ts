// Small config files the install pen drive carries (served by
// app/q/usb-files/[name]/route.ts, fetched by the pen-drive writer script).
// No secrets in any of them: the shop account's password "1234" is the owner's
// chosen default for every laptop (2026-12-03) and is not a secret.

const PS = '31bf3856ad364e35'
const comp = (name: string, body: string) =>
  `    <component name="${name}" processorArchitecture="amd64" publicKeyToken="${PS}" language="neutral" versionScope="nonSxS">\n${body}\n    </component>`

const INTL = comp('Microsoft-Windows-International-Core', [
  '      <InputLocale>0409:00000409</InputLocale>',
  '      <SystemLocale>en-IN</SystemLocale>',
  '      <UILanguage>en-US</UILanguage>',
  '      <UserLocale>en-IN</UserLocale>',
].join('\n'))

/**
 * Windows setup answers for a laptop installed from the pen drive (copied to
 * W:\Windows\Panther\unattend.xml by deploy.ps1 after the image is applied).
 * Skips every setup question, creates the local admin DB / 1234, logs in by
 * itself a few times (for update restarts) and starts firstlogon.ps1.
 */
export const UNATTEND_XML = `<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">
  <settings pass="specialize">
${comp('Microsoft-Windows-Shell-Setup', [
  '      <ComputerName>*</ComputerName>',
  '      <TimeZone>India Standard Time</TimeZone>',
].join('\n'))}
${comp('Microsoft-Windows-Deployment', [
  '      <RunSynchronous>',
  '        <RunSynchronousCommand wcm:action="add">',
  '          <Order>1</Order>',
  '          <Path>reg add HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\OOBE /v BypassNRO /t REG_DWORD /d 1 /f</Path>',
  '        </RunSynchronousCommand>',
  // Windows 11 switches on drive encryption by itself on a clean install, and
  // with a local account the recovery key is saved nowhere -- a customer could
  // be locked out. Stop it before it starts.
  '        <RunSynchronousCommand wcm:action="add">',
  '          <Order>2</Order>',
  '          <Path>reg add HKLM\\SYSTEM\\CurrentControlSet\\Control\\BitLocker /v PreventDeviceEncryption /t REG_DWORD /d 1 /f</Path>',
  '        </RunSynchronousCommand>',
  '      </RunSynchronous>',
].join('\n'))}
${INTL}
  </settings>
  <settings pass="oobeSystem">
${INTL}
${comp('Microsoft-Windows-Shell-Setup', [
  '      <OOBE>',
  '        <HideEULAPage>true</HideEULAPage>',
  '        <HideOEMRegistrationScreen>true</HideOEMRegistrationScreen>',
  '        <HideOnlineAccountScreens>true</HideOnlineAccountScreens>',
  '        <HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE>',
  '        <HideLocalAccountScreen>true</HideLocalAccountScreen>',
  '        <ProtectYourPC>3</ProtectYourPC>',
  '      </OOBE>',
  '      <UserAccounts>',
  '        <LocalAccounts>',
  '          <LocalAccount wcm:action="add">',
  '            <Name>DB</Name>',
  '            <DisplayName>DB</DisplayName>',
  '            <Group>Administrators</Group>',
  '            <Password><Value>1234</Value><PlainText>true</PlainText></Password>',
  '          </LocalAccount>',
  '        </LocalAccounts>',
  '      </UserAccounts>',
  '      <AutoLogon>',
  '        <Enabled>true</Enabled>',
  '        <Username>DB</Username>',
  '        <Password><Value>1234</Value><PlainText>true</PlainText></Password>',
  '        <LogonCount>5</LogonCount>',
  '      </AutoLogon>',
  '      <FirstLogonCommands>',
  '        <SynchronousCommand wcm:action="add">',
  '          <Order>1</Order>',
  '          <Description>DB pen drive: Office, Chrome, Auto Check</Description>',
  '          <CommandLine>cmd /c start "DB setup" powershell -NoProfile -ExecutionPolicy Bypass -File C:\\DBSetup\\firstlogon.ps1</CommandLine>',
  '        </SynchronousCommand>',
  '      </FirstLogonCommands>',
].join('\n'))}
  </settings>
</unattend>
`

export const OFFICE_PRODUCTS = {
  home: { id: 'O365HomePremRetail', label: 'Microsoft 365 for home (Personal / Family)' },
  business: { id: 'O365BusinessRetail', label: 'Microsoft 365 Apps for business' },
} as const
export type OfficeKind = keyof typeof OFFICE_PRODUCTS

/**
 * Office Deployment Tool config, used twice from the same folder as setup.exe:
 * "/download" on the shop PC (fills the pen drive) and "/configure" on each
 * laptop (installs offline from those files). Not activated: the customer
 * signs in with their own Microsoft 365 account.
 */
// Every app the Office Deployment Tool can leave out. `apps` (2026-12-15, the
// typed request "excel only") keeps just those; the rest are excluded.
const ODT_APPS = ['Access', 'Excel', 'OneNote', 'Outlook', 'PowerPoint', 'Publisher', 'Teams', 'Word', 'OneDrive'] as const

export function officeXml(kind: OfficeKind, apps?: readonly string[] | null): string {
  const keep = new Set((apps || []).map((a) => a.toLowerCase()))
  const drop = keep.size ? ODT_APPS.filter((a) => !keep.has(a.toLowerCase())) : []
  return `<Configuration>
  <Add OfficeClientEdition="64" Channel="Current">
    <Product ID="${OFFICE_PRODUCTS[kind].id}">
      <Language ID="en-us" />
      <ExcludeApp ID="Groove" />
      <ExcludeApp ID="Lync" />
      <ExcludeApp ID="Bing" />
${drop.map((a) => `      <ExcludeApp ID="${a}" />\n`).join('')}    </Product>
  </Add>
  <Property Name="AUTOACTIVATE" Value="0" />
  <Property Name="FORCEAPPSHUTDOWN" Value="TRUE" />
  <Updates Enabled="TRUE" />
  <Display Level="None" AcceptEULA="TRUE" />
</Configuration>
`
}

/** Windows "default associations" file: Chrome opens web links and pages. */
export const CHROME_ASSOC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<DefaultAssociations>
  <Association Identifier=".htm" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
  <Association Identifier=".html" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
  <Association Identifier=".shtml" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
  <Association Identifier=".xht" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
  <Association Identifier=".xhtml" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
  <Association Identifier="http" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
  <Association Identifier="https" ProgId="ChromeHTML" ApplicationName="Google Chrome" />
</DefaultAssociations>
`
