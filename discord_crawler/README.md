# 디스코드 이미지 / GIF 크롤러 (Selenium)

봇 토큰 없이 **실제 크롬 브라우저로 디스코드 웹을 열어** 채널을 맨 처음 메시지까지 자동으로
스크롤하면서, 올라온 **이미지와 GIF를 원본 화질로 전부 내려받습니다.**

- 처음 한 번만 열린 크롬 창에서 직접 로그인하면 (QR 코드 / 이메일), 로그인 상태가
  `chrome_profile/` 폴더에 저장되어 다음부터는 완전히 자동으로 돌아갑니다.
- 채널 하나, 여러 채널, **서버 전체**, DM, 스레드 URL 모두 지원합니다.
- 중간에 끊겨도 다시 실행하면 이미 받은 파일은 건너뜁니다 (`manifest.jsonl`).

> ⚠️ **주의**
> - 디스코드 약관은 사용자 계정 자동화(셀프봇)를 금지합니다. 이 도구는 일반 사용자처럼
>   화면을 스크롤하는 방식이지만, **계정이 제재될 위험이 있습니다.** 본인 서버나 허락받은 채널의
>   개인 백업 용도로만 쓰세요. 다른 사람이 올린 이미지의 저작권·개인정보도 주의하세요.
> - `chrome_profile/` 폴더에는 **디스코드 로그인 세션**이 들어 있습니다. 절대 다른 사람에게
>   주거나 깃에 올리지 마세요 (`.gitignore`에 등록되어 있음).

## 설치

1. [Google Chrome](https://www.google.com/chrome/) 설치
2. 파이썬 3.9 이상에서:

```bash
pip install -r requirements.txt
```

chromedriver는 Selenium이 크롬 버전에 맞춰 자동으로 내려받으므로 따로 설치할 필요가 없습니다.

## 사용법

채널 URL은 디스코드에서 채널 **우클릭 → 링크 복사**, 또는 웹 디스코드 주소창에서 얻을 수 있습니다.

```bash
# 채널 하나
python discord_media_crawler.py https://discord.com/channels/서버ID/채널ID
```

```bash
# 서버 전체 (왼쪽 사이드바에 보이는 모든 채널)
python discord_media_crawler.py https://discord.com/channels/서버ID
```

```bash
# 여러 개를 파일로 (한 줄에 URL 하나, # 으로 시작하면 주석)
python discord_media_crawler.py -f urls.txt
```

```bash
# 한 번 로그인한 뒤에는 창 없이 실행 가능
python discord_media_crawler.py --headless https://discord.com/channels/서버ID/채널ID
```

DM은 `https://discord.com/channels/@me/DM채널ID`, 스레드는 스레드를 열었을 때의 URL을 그대로 쓰면 됩니다.

**첫 실행:** 크롬 창이 열리고 디스코드 로그인 화면이 나오면 직접 로그인하세요. 로그인이 확인되면
자동으로 크롤링을 시작합니다. (`--headless`로는 첫 로그인을 할 수 없습니다.)

## 저장 구조

```
discord_downloads/
├── manifest.jsonl              # 받은 파일 기록 (메시지 ID, 시간, 원본 URL) - 재실행 시 중복 방지
├── failed.jsonl                # 실패한 항목 (있을 때만)
└── <서버ID 또는 DM>/<채널ID>/
    ├── images/   첨부 이미지 (png, jpg, webp ...)  파일명: <첨부ID>_<원래파일명>
    ├── gifs/     GIF 첨부 + Tenor/Giphy GIF
    ├── embeds/   링크 미리보기 등 외부 이미지 (--no-embeds 로 제외)
    └── videos/   일반 동영상 첨부 (--include-videos 일 때만)
```

## 옵션

| 옵션 | 기본값 | 설명 |
|---|---|---|
| `-o, --out` | `discord_downloads` | 저장 폴더 |
| `--profile` | `chrome_profile` | 로그인 상태를 저장할 크롬 프로필 폴더 |
| `--headless` | 꺼짐 | 창 없이 실행 (최초 로그인 이후에만) |
| `--workers` | 6 | 동시 다운로드 수 |
| `--step-delay` | 0.6 | 스크롤 한 번마다 기다리는 시간(초). 인터넷이 느리면 늘리세요 |
| `--stall-timeout` | 12 | 맨 위에서 이 시간(초) 동안 새 메시지가 안 나오면 채널 끝으로 판단 |
| `--max-steps` | 0 | 채널당 최대 스크롤 횟수 (0 = 끝까지). 테스트할 때 유용 |
| `--no-embeds` | 꺼짐 | 링크 미리보기 썸네일 같은 외부 임베드 이미지는 받지 않음 |
| `--include-videos` | 꺼짐 | 일반 동영상 첨부파일도 받기 |
| `--dry-run` | 꺼짐 | 다운로드 없이 찾은 URL만 `dry_run_urls.jsonl`에 기록 |
| `--chrome-binary`, `--driver` | 자동 | 크롬/chromedriver 경로를 직접 지정할 때 |

## 동작 방식

1. 채널을 열고 먼저 맨 아래(최신)까지 내려간 뒤, 화면 높이만큼씩 **위로 스크롤**합니다.
2. 스크롤할 때마다 화면에 그려진 메시지(`li[id^="chat-messages-"]`)에서 이미지·GIF 주소를 모읍니다.
   디스코드는 멀리 지나간 메시지를 화면에서 지우기 때문에 매 단계마다 수집합니다.
3. 맨 위에 닿으면 디스코드가 이전 메시지를 불러올 때까지 기다리고, 채널 시작 화면이 나오거나
   `--stall-timeout` 동안 변화가 없으면 다음 채널로 넘어갑니다.
4. 찾은 주소는 바로 백그라운드에서 다운로드합니다.
   - `media.discordapp.net`의 축소본 대신 `cdn.discordapp.com` **원본 주소**로 받습니다.
   - 디스코드에서 GIF는 보통 mp4 동영상으로 재생되는데, Tenor/Giphy는 **실제 .gif 원본을 먼저 시도**하고
     없으면 mp4로 저장합니다.
   - 아바타, 이모지, 스티커, 서버 아이콘, 작은 아이콘은 제외합니다.

## 한계 / 문제 해결

- **서버 전체 모드**는 사이드바에 보이는 채널만 찾습니다. 접혀 있는 카테고리는 미리 펼쳐 두세요.
  포럼 채널은 목록이 메시지가 아니라 건너뛰므로, 포럼 안의 게시글(스레드) URL을 직접 넣어 주세요.
- 메시지가 아주 많은 채널은 오래 걸립니다 (디스코드가 한 번에 50개씩만 불러옴). 중간에 `Ctrl+C`로
  멈춰도 다음 실행 때 이어서 받습니다(이미 받은 파일 건너뜀). 단, 스크롤은 다시 처음부터 합니다.
- 실행 중에 디스코드 창을 직접 조작하지 마세요. 창을 최소화하는 것은 괜찮습니다.
- 디스코드가 웹 화면 구조를 바꾸면 파일 위쪽 `JS_COLLECT` / `JS_FIND_SCROLLER` 의 선택자를
  고쳐야 할 수 있습니다.
- 다운로드 실패 목록은 `failed.jsonl` 에 남습니다. 첨부파일 링크는 일정 시간이 지나면 만료되므로,
  실패한 것은 크롤러를 다시 실행해서 새 링크로 받으세요.

## 테스트

```bash
python test_classify.py
```
