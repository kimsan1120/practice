# Paper Review

논문 폴더의 TEX를 컴파일해 PDF 위에서 피드백을 작성하고, TEX 파일별로 정리된 `feedback.md`를 그 폴더에 저장하는 웹 앱입니다.
AI나 사람이 원본을 고치면 다시 컴파일해 이어서 검토합니다.

## 실행

논문 폴더를 여는 기능은 **Chrome이나 Edge**에서만 됩니다. Safari와 Firefox에서는 ZIP으로만 시작할 수 있습니다.

### macOS

Docker가 필요 없습니다. `PaperReview-mac.zip`의 압축을 풀고, 처음 한 번만 터미널에 `bash`와 띄어쓰기 한 칸을 입력한 뒤
`PaperReview.command`를 터미널 창으로 끌어다 놓고 Enter를 누릅니다. 다음부터는 이 파일을 더블클릭합니다.

처음에는 LaTeX 환경(TeX Live, 내려받기 약 1.9GB, 설치 후 약 5.3GB)과 Node.js를 `~/Library/PaperReview`에 받습니다. 설치하는 동안에는
빈 공간이 약 8GB 필요합니다. 중간에 끊기면 다시 실행했을 때 이어서 받습니다. 전체 MacTeX이 설치되어 있으면 그것을 씁니다. 그 뒤로는 인터넷 없이 동작합니다.

함께 뜨는 터미널 창을 닫으면 종료됩니다. 지우려면 앱 폴더와 `~/Library/PaperReview`를 삭제합니다.

EPS 그림을 pdfLaTeX으로 컴파일하려면 Ghostscript가 따로 필요합니다(`brew install ghostscript`). PDF, PNG, JPG 그림에는 필요 없습니다.

### Windows

[Docker Desktop](https://www.docker.com/products/docker-desktop/)을 설치하고 켠 다음 `PaperReview.exe`를 더블클릭합니다. 함께 뜨는
검은 창을 닫으면 종료됩니다. 서명하지 않은 파일이라 Windows가 경고하면 **추가 정보 → 실행**을 누릅니다.

처음 Compile을 누를 때 LaTeX 환경(내려받기 약 3GB, 디스크 약 10GB)을 한 번 내려받습니다.

### Docker로 실행하기 (macOS, Windows, Linux)

Docker Desktop을 켜고 이 폴더에서 한 번 실행합니다. 이후에는 Docker Desktop이 켜져 있으면 언제든 http://localhost:47318 로 접속합니다.
새 버전으로 바꿀 때만 같은 명령을 다시 실행합니다.

```bash
docker compose up -d --build
```

macOS에서 `additional privileges requested`라는 오류가 나면 경로에 한글이 있는 것입니다. 앱 폴더를 경로에 한글이 없는 곳으로 옮기고
다시 실행합니다. 논문 폴더의 경로에는 한글이 있어도 됩니다.

세 가지 모두 같은 주소를 쓰므로 한 번에 하나만 켭니다.

## 논문 폴더로 검토하기

1. Overleaf에서 받은 ZIP(Menu → Download → Source)의 압축을 **한 번만** 풀어, 계속 쓸 폴더에 둡니다. Google Drive for desktop이
   동기화하는 폴더도 됩니다.
2. 그 폴더를 앱에 놓거나 선택하고, 색상별 피드백 유형을 정한 뒤 **Compile**을 누릅니다. 브라우저가 물으면 허용합니다.
3. PDF에서 문장을 드래그하고 색상이나 취소선을 고른 다음 **확정**합니다. 해당 TEX 파일의 피드백 창이 열리고 바로 작성할 수 있습니다.
4. 피드백은 쓰는 즉시 논문 폴더에 저장됩니다. AI에게는 이 폴더와 `review/feedback.md`를 알려 주면 됩니다.
5. 원본이 바뀌면 몇 초 안에 어떤 파일이 바뀌었는지 알려 줍니다. **다시 컴파일**을 누르면 새 PDF로 바뀝니다.
   컴파일에 실패하면 이전 PDF가 그대로 남고 오류가 표시됩니다.

앱이 논문 폴더에 만드는 것은 `review` 폴더뿐이고, TEX와 Figure는 읽기만 합니다.

```text
MyPaper/
├── main.tex
├── sections/
├── figures/
└── review/
    ├── feedback.md         AI에게 줄 피드백
    └── paper-review.json   앱이 쓰는 하이라이트와 메모
```

### 원본이 바뀐 뒤의 피드백

하이라이트는 좌표가 아니라 문장과 앞뒤 문맥으로 새 PDF에서 다시 찾습니다.

- 문장이 그대로면 하이라이트가 새 위치로 따라가고 `feedback.md`에도 남습니다.
- 문장이 바뀌었거나 삭제되었거나 찾을 수 없으면 **이전 버전 피드백**으로 옮기고 `feedback.md`에서 뺍니다. 이전 문장과 지금 문장을
  비교해, 잘 고쳐졌으면 삭제하고 더 고칠 곳이 있으면 **범위 다시 지정**을 누릅니다.
- 문장부호, 기호, 수식만 바뀐 문장은 그대로인 것으로 봅니다.

### 다른 컴퓨터에서 이어서 하기

폴더가 동기화된 컴퓨터에서 같은 폴더를 열면 됩니다. 양쪽에서 쓴 피드백은 합쳐집니다. 같은 메모를 양쪽에서 고쳤다면 나중에
저장한 쪽만 남으므로, 동기화가 끝난 뒤 한 번에 한 곳에서 쓰는 편이 안전합니다.

## ZIP으로 검토하기

첫 화면의 **폴더 대신 ZIP 파일로 시작**을 누르고 ZIP을 놓습니다. 검토 방법은 같지만 원본 변경을 따라가지 않으며,
**Export Feedback**을 눌러 `feedback.md`를 내려받습니다. ZIP 프로젝트의 피드백은 논문 폴더로 옮겨지지 않습니다.

ZIP 프로젝트는 홈 폴더의 `Paper Review`에, exe에서는 `%LOCALAPPDATA%\Paper Review`에 저장됩니다. macOS의 Safari는 내려받은 ZIP을
자동으로 풀어 버리므로, 이때는 풀린 폴더를 우클릭해 **압축**한 ZIP을 올립니다.

## 화면 사용법

- PDF의 글을 누르면 그 글이 있는 TEX 파일의 피드백 창으로, 하이라이트를 누르면 그 피드백으로 이동합니다.
  왼쪽의 피드백을 누르면 PDF가 하이라이트로 이동하고 테두리가 표시됩니다.
- 화면 맨 아래에서 색상별 의미를 볼 수 있습니다. 누르면 이름과 색상을 바꿀 수 있습니다. 그 오른쪽의 막대로 논문 크기를 조절합니다.
- **하이라이트 삭제**는 문장과 메모를 남기고, **피드백 삭제**는 모두 지웁니다.
- `feedback.md`에는 문장마다 유형, TEX 파일과 행, PDF 여백에 인쇄된 행 번호, 문장, 메모가 적힙니다. 여백에 행 번호가 없는 논문은
  PDF 쪽수만 적힙니다.
- 모든 작업은 자동 저장되고, 다시 접속하면 마지막 논문이 열립니다.

## 컴파일 격리

LaTeX은 프로그램을 실행하고 파일을 읽을 수 있으므로, 논문은 항상 격리된 곳에서 사본으로 컴파일합니다.

- **Docker**: 매번 새 컨테이너를 씁니다. 네트워크와 권한이 없고, 이 컴퓨터의 파일을 볼 수 없으며, 메모리(3GB)·프로세스 수·시간(240초)이
  제한됩니다. 컨테이너를 만드는 것은 앱뿐이고, 컴파일 컨테이너는 Docker에 접근할 수 없습니다.
- **macOS 앱**: macOS의 샌드박스(`sandbox-exec`)를 씁니다. 네트워크와 다른 앱에 접근할 수 없고, LaTeX와 논문 사본 말고는 이 Mac의 파일을
  읽거나 쓸 수 없으며, 시간(240초)이 제한됩니다. 메모리는 제한하지 않습니다.

둘 다 쓸 수 없으면 컴파일하지 않습니다.

서버는 이 컴퓨터에서만 접속할 수 있습니다(`127.0.0.1`). 로그인 기능이 없으므로 `HOST`를 바꿔 외부에 공개하지 마세요.

## 알아둘 점

- Overleaf ZIP에는 Main document와 Compiler 설정이 들어 있지 않아 자동으로 정합니다. 문서는 최상위 폴더의 `main.tex`를 우선하고,
  컴파일러는 `% !TEX program = xelatex` 주석, `latexmkrc`, 사용한 패키지 순으로 판단합니다. 잘못 고르면 이 주석을 추가하세요.
- 참고문헌 목록처럼 TEX 파일에 직접 쓰지 않은 글은 그것을 만든 명령(`\bibliography`)이 있는 파일로 연결됩니다.
- `pdflscape`로 회전한 페이지의 Section 제목은 클릭할 수 없습니다. SyncTeX가 회전을 기록하지 않기 때문입니다.

## 소스로 실행하고 개발하기

Node.js 22.13 이상과 실행 중인 Docker가 필요합니다.

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```

실행 후 http://localhost:3000 을 엽니다. 작업은 `data/`에 저장됩니다.

| 명령 | |
| --- | --- |
| `npm run dev` | 개발 서버 |
| `npm test` | 테스트 |
| `npm run exe` | `release/PaperReview.exe` 만들기 |
| `npm run mac` | `release/PaperReview-mac.zip` 만들기 |

| 환경 변수 | 기본값 | |
| --- | --- | --- |
| `PORT` | `3000` | 서버 포트 |
| `HOST` | `127.0.0.1` | 접속을 받을 주소 |
| `DATA_DIR` | `data` | 프로젝트 저장 위치 |
| `TEX_IMAGE` | `texlive/texlive:latest` | 컴파일에 쓸 TeX Live 이미지 |
| `TEX_BIN` | | macOS에서 Docker 대신 쓸 TeX Live의 프로그램 폴더 |
