; 카카오 채널 고객응대 현황 - Windows 설치 파일
; 만들기: installer/build.sh (STAGE, OUT, VERSION 을 넘겨 makensis 를 부른다)
;
; - 관리자 권한 없이 사용자 계정 폴더에 설치한다.
; - 수집 자료와 로그인 상태는 %APPDATA%\KakaoChannelBoard 에 따로 있어서, 다시 설치해도 남는다.
; - 제거할 때는 이 설치 파일이 넣은 파일만 지운다.

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
RequestExecutionLevel user

!include "MUI2.nsh"

!define APP_NAME "카카오 채널 고객응대 현황"
!define APP_ID "KakaoChannelBoard"
!define APP_EXE "KakaoChannelBoard.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"

Name "${APP_NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${APP_ID}"
BrandingText "${APP_NAME} ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1042 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=1042 "FileDescription" "${APP_NAME} 설치"
VIAddVersionKey /LANG=1042 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1042 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1042 "LegalCopyright" ""

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "카카오톡 채널 관리자센터의 1:1 채팅 현황을 이 PC에서 확인하는 프로그램을 설치합니다.$\r$\n$\r$\n관리자 권한이 필요 없고, 설치에는 1분쯤 걸립니다.$\r$\n$\r$\n수집한 자료는 이 PC에만 저장됩니다."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "지금 실행하기"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"

Section "Install"
  ; 프로그램이 켜져 있으면 파일을 바꿀 수 없다.
  IfFileExists "$INSTDIR\${APP_EXE}" 0 fresh
    ClearErrors
    FileOpen $0 "$INSTDIR\${APP_EXE}" a
    IfErrors 0 closed
      MessageBox MB_OK|MB_ICONEXCLAMATION "프로그램이 실행 중입니다. 프로그램을 닫은 뒤 설치 파일을 다시 실행해 주세요."
      Abort
    closed:
    FileClose $0
    ; 이전 버전의 프로그램 파일을 지운다. 수집 자료는 다른 폴더에 있어 그대로 남는다.
    RMDir /r "$INSTDIR\resources\app"
  fresh:

  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  File "icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\icon.ico"
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\제거.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  ; 설치할 때 넣은 파일만 지운다(목록은 build.sh 가 만든다). 폴더를 통째로 지우지 않는다.
  !include "${FILELIST}"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\제거.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  DeleteRegKey HKCU "${UNINST_KEY}"

  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "이 PC에 저장된 수집 자료와 카카오 로그인 상태도 지울까요?$\r$\n$\r$\n'아니요'를 누르면 남겨 두고, 다시 설치하면 이어서 쓸 수 있습니다." IDNO keep
    RMDir /r "$APPDATA\${APP_ID}"
  keep:
SectionEnd
