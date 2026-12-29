# Paper Review

Overleaf 프로젝트를 컴파일해 PDF 위에서 피드백을 작성하고, TEX 파일별로 정리된 `feedback.md`로 내보내는 웹 앱입니다.

## 실행 (Windows)

1. [Docker Desktop](https://www.docker.com/products/docker-desktop/)을 설치하고 켜 둡니다. 업로드한 LaTeX을 격리해서 컴파일하는 데 필요합니다.
2. `PaperReview.exe`를 더블클릭하면 브라우저에 앱이 열립니다. 함께 뜨는 검은 창을 닫으면 종료됩니다.

처음 Compile을 누를 때 LaTeX 환경(TeX Live, 내려받기 약 3GB, 디스크 약 10GB)을 한 번 내려받습니다.
서명하지 않은 파일이라 Windows가 처음에 경고를 띄울 수 있습니다. 이때는 **추가 정보 → 실행**을 누릅니다.

작업은 `%LOCALAPPDATA%\Paper Review`에 저장되므로 exe를 옮기거나 새로 받아도 유지됩니다.

## 사용

1. Overleaf에서 받은 ZIP(Menu → Download → Source)을 놓고, 색상별 피드백 유형을 정한 뒤 **Compile**을 누릅니다.
2. PDF에서 문장을 드래그하고 색상이나 취소선을 고른 다음 **확정**합니다. 해당 TEX 파일의 피드백 창이 열리고 바로 작성할 수 있습니다.
3. PDF의 글을 누르면 그 글이 있는 TEX 파일의 피드백 창으로, 하이라이트를 누르면 그 피드백으로 이동합니다.
   왼쪽의 피드백을 누르면 PDF가 하이라이트로 이동하고 테두리가 표시됩니다.
4. 화면 맨 아래에서 색상별 의미를 볼 수 있습니다. 누르면 이름과 색상을 바꿀 수 있습니다.
5. **Export Feedback**을 누르면 `feedback.md`가 저장됩니다. 문장마다 PDF 여백에 인쇄된 행 번호가 함께 적히고,
   행 번호가 없는 논문은 PDF 쪽수와 TEX 행 번호가 적힙니다.

**하이라이트 삭제**는 문장과 메모를 남기고, **피드백 삭제**는 모두 지웁니다. 프로젝트는 **프로젝트 목록**에서 지웁니다.

모든 작업은 자동 저장되고, 다시 접속하면 마지막 프로젝트가 열립니다.

## 컴파일 격리

LaTeX은 프로그램을 실행하고 파일을 읽을 수 있으므로, 업로드한 프로젝트는 매번 새 Docker 컨테이너에서만 컴파일합니다.
네트워크와 권한이 없고, 원본은 읽기 전용이며, 메모리·프로세스 수·시간(240초)이 제한됩니다. Docker가 없으면 컴파일하지 않습니다.

서버는 이 컴퓨터에서만 접속할 수 있습니다(`127.0.0.1`). 로그인 기능이 없으므로 `HOST`를 바꿔 외부에 공개하지 마세요.

## 알아둘 점

- Overleaf ZIP에는 Main document와 Compiler 설정이 들어 있지 않아 자동으로 정합니다. 문서는 최상위 폴더의 `main.tex`를 우선하고,
  컴파일러는 `% !TEX program = xelatex` 주석, `latexmkrc`, 사용한 패키지 순으로 판단합니다. 잘못 고르면 이 주석을 추가하세요.
- 참고문헌 목록처럼 TEX 파일에 직접 쓰지 않은 글은 그것을 만든 명령(`\bibliography`)이 있는 파일로 연결됩니다.
- `pdflscape`로 회전한 페이지의 Section 제목은 클릭할 수 없습니다. SyncTeX가 회전을 기록하지 않기 때문입니다.

## 소스로 실행하고 개발하기

macOS와 Linux에서도 이 방법으로 쓸 수 있습니다. Node.js 22.13 이상과 실행 중인 Docker가 필요합니다.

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

| 환경 변수 | 기본값 | |
| --- | --- | --- |
| `PORT` | `3000` | 서버 포트 |
| `HOST` | `127.0.0.1` | 접속을 받을 주소 |
| `DATA_DIR` | `data` | 프로젝트 저장 위치 |
| `TEX_IMAGE` | `texlive/texlive:latest` | 컴파일에 쓸 TeX Live 이미지 |
