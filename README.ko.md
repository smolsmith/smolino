<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.png">
    <img alt="Smolino - a tiny desk buddy for Claude Code" src="assets/brand/logo-light.png" width="640">
  </picture>
</p>

**Smolino**는 Claude Code가 지금 무엇을 하는지 보여 주는 480×480 AMOLED 책상 기기예요.
작은 캐릭터(새싹)가 세션에 맞춰 자고, 일하고, 생각하고, 기뻐해요. 사용량 화면에서는
Claude 한도를 얼마나 썼는지 보여 줘요.

이 저장소는 **Smolino - free**의 소스예요: 보드 펌웨어, 메뉴 막대 앱, 둘을 잇는 브리지가
들어 있어요. [English](README.md)

> Smolino는 독립 프로젝트예요. Anthropic이 만들거나 보증하거나 지원하지 않아요.
> "Claude", "Claude Code"는 Anthropic의 이름이고, Smolino가 무엇과 함께 쓰이는지 말하려고만 써요.

> **내려받기**: 앱(`Smolino-free-<버전>-arm64.dmg`)과 보드 펌웨어는 이 저장소의
> [Releases](https://github.com/smolsmith/smolino/releases) 페이지에 있어요.

## 하는 일

- **상태를 한눈에**: 보드의 캐릭터가 Claude Code 상태(쉼, 작업 중, 생각 중, 내 답을 기다림,
  끝남, 오류)를 따라 움직이고, 짧은 소리를 내요.
- **사용량 화면**: 5시간·7일 한도를 Claude Code 상태 표시줄(`rate_limits`)에서 읽어 보여
  줘요. 책상에 놓은 방향에 맞춰 화면을 돌려요(자동 회전).
- **표시 전용**: 보드는 아무것도 승인하거나 거절하지 않아요. 앱이나 보드가 없어도
  Claude Code는 그대로 동작해요(훅은 조용히 끝나요).
- **앱**은 한국어, 영어, 일본어, 중국어(간체)를 지원해요. 공장에서 나온 그대로의 보드에
  Smolino를 써요(처음 설치). 보드 전체를 백업해 두고 되돌릴 수 있어요.

유료 앱 **Smolino**에는 블루투스와 보드 배터리 표시, 나만의 캐릭터(펫 팩), 나만의 소리와
볼륨, 펌웨어 업데이트가 더 있어요: [smolino.app](https://smolino.app).
유료 앱의 코드는 이 저장소에 없어요.

## 필요한 것

- **Waveshare ESP32-S3-Touch-AMOLED-2.16** 보드(ESP32-S3, 플래시 16 MB, PSRAM 8 MB)
- Apple silicon Mac, macOS 13 이상
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)

## 시작하기

1. `.dmg`를 열고 **Smolino - free**를 **Applications**(응용 프로그램)로 끌어다 놓아요. 응용
   프로그램 폴더에서 열어요. 메뉴 막대에 있어요(창은 뜨지 않아요).
2. 보드를 USB-C로 연결해요.
3. **펌웨어 → 처음 설치…**가 보드에 Smolino를 써요. 기본으로 보드 전체를 먼저 백업하고,
   나중에 **되돌리기…**로 되돌릴 수 있어요.
4. **Claude Code → 설치…**가 Claude Code 설정에 Smolino의 훅과 상태 표시줄을 넣어요. 쓰기
   전에 바뀌는 내용을 보여 주고, 설정 파일 백업을 남기고, 다른 도구의 훅은 건드리지 않아요.
   **제거…**로 다시 뺄 수 있어요.
5. Claude Code 세션을 시작하고 보드를 보세요.

### 처음 열 때

앱은 Apple Developer ID로 서명하거나 공증하지 않았어요. 그래서 처음에는 macOS가 열지 않아요.
그래도 열려면:

1. **Smolino - free**를 한 번 열어요. macOS가 앱을 확인할 수 없다고 하면 **완료**를 눌러요
   (**휴지통으로 이동**이 아니에요).
2. **시스템 설정 → 개인정보 보호 및 보안**을 열고 아래 **보안**에서 "Smolino - free"이(가)
   차단되었다는 줄 옆의 **그래도 열기**를 눌러요. 암호로 확인해요.
3. 앱을 다시 열고 **그래도 열기**를 눌러요. 그다음부터는 그냥 열려요.

릴리스 페이지의 `SHA256SUMS.txt`로 내려받은 파일이 올린 파일과 같은지 확인할 수 있어요:
`shasum -a 256 Smolino-free-*.dmg`.

업데이트는 새 `.dmg`를 받아 앱을 응용 프로그램 폴더에 다시 끌어다 놓아요(바꾸기). 앱이 스스로
업데이트하지는 않아요.

## 동작 방식

```
Claude Code ── 훅, 상태 표시줄 ──▶ Smolino 앱(메뉴 막대) ── USB ──▶ 보드
```

- 훅과 상태 표시줄은 로컬 소켓으로 Claude Code 이벤트를 앱에 넘겨요. 인터넷으로는 아무것도
  나가지 않아요.
- Smolino는 Claude 로그인이나 토큰을 읽거나 저장하지 않아요. 사용량은 Claude Code가 상태
  표시줄에 주는 `rate_limits`에서만 읽어요.
- 무료 펌웨어에는 Wi-Fi와 블루투스가 없어요. 보드는 네트워크에 연결되지 않아요.

## 소스에서 빌드하기

[PlatformIO Core](https://platformio.org/install/cli)(ESP-IDF 5.5.5와 툴체인을 받아 와요.
버전은 `firmware/platformio.ini`에 고정돼 있어요)와 Node.js 26 이상이 필요해요.

```sh
# 보드 펌웨어와 호스트 시험
cd firmware
pio run -e amoled216-m3
pio test -e native-test

# 브리지(TypeScript)와 시험
cd ../daemon
npm ci
npm test

# 앱(macOS, Apple silicon): 시험, 그다음 방금 빌드한 펌웨어를 담은 패키지
cd ../app
npm ci
npm test
npm run fw-manifest
npm run dist:mac
```

패키지는 `app/release/`에 생겨요. 이 앱의 **처음 설치…**는 위에서 빌드한 펌웨어를 써요.

## 저장소 구성

| 폴더 | 내용 |
|---|---|
| `app/` | 메뉴 막대 앱(Electron) |
| `daemon/` | Claude Code와 보드를 잇는 브리지(TypeScript), 앱에 함께 묶여요 |
| `firmware/` | 보드 펌웨어(PlatformIO로 ESP-IDF 5.5.5), [claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy) 포팅 |
| `assets/brand/` | README 로고 |

### 이 저장소에 없는 것

- **유료판 코드.** 이름에 `pro`가 들어간 npm 스크립트와 PlatformIO 환경은 유료 앱을
  빌드하는 것이라 여기서는 실패해요.
- 앱 번역 파일에는 유료 앱의 문구도 들어 있어요.
- 주석의 `docs/…`는 공개하지 않은 설계 기록을 가리켜요.
- 릴리스 펌웨어의 기본 소리([NOTICE.md](NOTICE.md) 참고).

## 라이선스

- 코드: MIT, [LICENSE](LICENSE).
- 펌웨어는 Anthropic의 [claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy)를
  바탕으로 해요(MIT, [firmware/LICENSE](firmware/LICENSE)). 다만 `firmware/characters/bufo/`의
  "bufo" GIF는 제3자 그림이라 MIT가 아니에요(같은 파일 참고).
- **새싹 캐릭터와 그것으로 만든 그림은 MIT 라이선스가 아니에요.**
- 제3자 코드와 그 밖의 고지: [NOTICE.md](NOTICE.md). 릴리스한 앱과 펌웨어의 고지(그 안에 든
  모든 소프트웨어)는 [app/resources/THIRD_PARTY_NOTICES.txt](app/resources/THIRD_PARTY_NOTICES.txt)에
  있고, 앱 안(`Smolino - free.app/Contents/Resources/`), `.dmg`의 앱 옆, 펌웨어 zip에도 있어요.
