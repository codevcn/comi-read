#ifndef AppVersion
  #define AppVersion "0.4.1"
#endif
#ifndef StageDir
  #define StageDir "..\..\dist\comi-read-client"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist\installer"
#endif
#ifndef IconFile
  #define IconFile "..\..\brand-kit\installer\app-icon.ico"
#endif

#define AppName "Comi Read Client"
#define AppPublisher "Comi Read"
#define GuiExeName "comiread-gui.exe"
#define CliExeName "comiread-cli.exe"

[Setup]
AppId={{4348CEAA-9D3B-4F87-9E77-94762FBDCABA}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
VersionInfoVersion={#AppVersion}.0
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} (CLI + GUI) Setup
VersionInfoCopyright=Copyright (C) Comi Read Contributors (GPL-3.0)
DefaultDirName={autopf}\Comi Read
DefaultGroupName=Comi Read
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
UsePreviousTasks=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline dialog
ChangesEnvironment=yes
CloseApplications=yes
CloseApplicationsFilter={#GuiExeName},{#CliExeName}
RestartApplications=no
SetupMutex=ComiReadClientSetupMutex
OutputDir={#OutputDir}
OutputBaseFilename=ComiRead-Setup-{#AppVersion}
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\app-icon.ico
UninstallDisplayName={#AppName}
LicenseFile={#StageDir}\LICENSE-comi-read.txt
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "addtopath"; Description: "Add install folder to PATH (lets terminals & AI agents run comiread-cli directly)"; GroupDescription: "CLI & Environment:"
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Comi Read\{#AppName}"; Filename: "{app}\{#GuiExeName}"; IconFilename: "{app}\app-icon.ico"
Name: "{autoprograms}\Comi Read\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#GuiExeName}"; IconFilename: "{app}\app-icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#GuiExeName}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent; Check: not ShouldRelaunchGui
Filename: "{app}\{#GuiExeName}"; Flags: nowait; Check: ShouldRelaunchGui

[Code]
const
  COMI_WM_SETTINGCHANGE = $001A;
  COMI_SMTO_ABORTIFHUNG = $0002;
  ENV_SUBKEY_USER = 'Environment';
  ENV_SUBKEY_MACHINE = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';
  PATH_MAX_SAFE_LEN = 32760;

function SendMessageTimeoutW(
  hWnd: HWND;
  Msg: UINT;
  wParam: LongInt;
  lParam: string;
  fuFlags, uTimeout: UINT;
  var lpdwResult: DWORD
): LongInt;
  external 'SendMessageTimeoutW@user32.dll stdcall';

function GetEnvRootKey: Integer;
begin
  if IsAdminInstallMode then
    Result := HKLM
  else
    Result := HKCU;
end;

function GetEnvSubKey: string;
begin
  if IsAdminInstallMode then
    Result := ENV_SUBKEY_MACHINE
  else
    Result := ENV_SUBKEY_USER;
end;

function NormalizePathSegment(const S: string): string;
var
  T: string;
begin
  T := Trim(S);
  if (Length(T) >= 2) and (T[1] = '"') and (T[Length(T)] = '"') then
    T := Trim(Copy(T, 2, Length(T) - 2));
  Result := RemoveBackslashUnlessRoot(T);
end;

procedure BroadcastEnvironmentChange;
var
  MsgResult: DWORD;
begin
  SendMessageTimeoutW(
    HWND_BROADCAST, COMI_WM_SETTINGCHANGE, 0, 'Environment',
    COMI_SMTO_ABORTIFHUNG, 5000, MsgResult
  );
end;

procedure AddAppDirToPath(const DirToAdd: string);
var
  RootKey: Integer;
  SubKey, RawPath, NormTarget, Rest, Seg, NewPath: string;
  SepPos: Integer;
begin
  RootKey := GetEnvRootKey;
  SubKey := GetEnvSubKey;
  NormTarget := NormalizePathSegment(DirToAdd);
  if NormTarget = '' then Exit;

  if not RegQueryStringValue(RootKey, SubKey, 'Path', RawPath) then
    RawPath := '';

  Rest := RawPath;
  while Rest <> '' do
  begin
    SepPos := Pos(';', Rest);
    if SepPos = 0 then
    begin
      Seg := Rest;
      Rest := '';
    end
    else
    begin
      Seg := Copy(Rest, 1, SepPos - 1);
      Delete(Rest, 1, SepPos);
    end;

    if (Seg <> '') and (CompareText(NormalizePathSegment(Seg), NormTarget) = 0) then
    begin
      Log('PATH already contains: ' + NormTarget);
      Exit;
    end;
  end;

  if Trim(RawPath) = '' then
    NewPath := NormTarget
  else if RawPath[Length(RawPath)] = ';' then
    NewPath := RawPath + NormTarget
  else
    NewPath := RawPath + ';' + NormTarget;

  if Length(NewPath) > PATH_MAX_SAFE_LEN then
  begin
    Log('WARNING: PATH exceeds Windows length limit; skipping update.');
    Exit;
  end;

  if Length(NewPath) > 2048 then
    Log('WARNING: PATH exceeds 2048 chars (legacy cmd.exe compatibility note).');

  if RegWriteExpandStringValue(RootKey, SubKey, 'Path', NewPath) then
  begin
    Log('Added to PATH: ' + NormTarget);
    BroadcastEnvironmentChange;
  end
  else
    Log('ERROR: Failed to write PATH registry value.');
end;

procedure RemoveAppDirFromPath(const DirToRemove: string);
var
  RootKey: Integer;
  SubKey, RawPath, NormTarget, Rest, Seg, NewPath: string;
  SepPos: Integer;
  Changed: Boolean;
begin
  RootKey := GetEnvRootKey;
  SubKey := GetEnvSubKey;
  NormTarget := NormalizePathSegment(DirToRemove);
  if NormTarget = '' then Exit;

  if not RegQueryStringValue(RootKey, SubKey, 'Path', RawPath) then Exit;

  Rest := RawPath;
  NewPath := '';
  Changed := False;

  while Rest <> '' do
  begin
    SepPos := Pos(';', Rest);
    if SepPos = 0 then
    begin
      Seg := Rest;
      Rest := '';
    end
    else
    begin
      Seg := Copy(Rest, 1, SepPos - 1);
      Delete(Rest, 1, SepPos);
    end;

    if (Seg <> '') and (CompareText(NormalizePathSegment(Seg), NormTarget) = 0) then
    begin
      Changed := True;
    end
    else if Seg <> '' then
    begin
      if NewPath = '' then
        NewPath := Seg
      else
        NewPath := NewPath + ';' + Seg;
    end;
  end;

  if not Changed then Exit;

  if (NewPath = '') and (RootKey = HKCU) then
  begin
    if RegDeleteValue(RootKey, SubKey, 'Path') then
    begin
      Log('Removed empty HKCU PATH value after removing: ' + NormTarget);
      BroadcastEnvironmentChange;
    end;
  end
  else if RegWriteExpandStringValue(RootKey, SubKey, 'Path', NewPath) then
  begin
    Log('Removed from PATH: ' + NormTarget);
    BroadcastEnvironmentChange;
  end
  else
    Log('ERROR: Failed to update PATH during uninstall.');
end;

function ShouldRelaunchGui: Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCHGUI|0}') = '1';
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and WizardIsTaskSelected('addtopath') then
    AddAppDirToPath(ExpandConstant('{app}'));
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    RemoveAppDirFromPath(ExpandConstant('{app}'));
end;
