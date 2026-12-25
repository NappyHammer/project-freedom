; Inno Setup installer for the Project Freedom desktop host.
; Built by .github/workflows/desktop-windows-installer.yml.
#define ProductName "Project Freedom"
#define ProductVersion "0.1.0"
#define ProductPublisher "Project Freedom"

[Setup]
AppId={{D2F52C5B-34E4-4A43-A8C4-5D3F0C6D1A10}
AppName={#ProductName}
AppVersion={#ProductVersion}
AppPublisher={#ProductPublisher}
DefaultDirName={localappdata}\Programs\Project Freedom
DefaultGroupName=Project Freedom
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\..\dist\installer
OutputBaseFilename=ProjectFreedom-Setup-Windows-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\ProjectFreedom.ico
ArchitecturesInstallIn64BitMode=x64
ArchitecturesAllowed=x64
SetupLogging=yes
CloseApplications=yes

[Files]
Source: "..\..\dist\ProjectFreedom\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Project Freedom"; Filename: "{app}\node.exe"; Parameters: """{app}\desktop\start.js"""; WorkingDir: "{app}"; IconFilename: "{app}\ProjectFreedom.ico"
Name: "{autodesktop}\Project Freedom"; Filename: "{app}\node.exe"; Parameters: """{app}\desktop\start.js"""; WorkingDir: "{app}"; IconFilename: "{app}\ProjectFreedom.ico"

[Run]
Filename: "{app}\node.exe"; Parameters: """{app}\desktop\start.js"""; WorkingDir: "{app}"; Description: "Launch Project Freedom desktop host"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\logs"
