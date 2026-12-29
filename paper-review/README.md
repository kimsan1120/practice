# Paper Review

Overleaf 프로젝트를 컴파일해 PDF 위에서 피드백을 작성하고, TEX 파일별로 정리된 `feedback.md`로 내보내는 웹 앱입니다.

## 실행

Node.js 22.13 이상과 실행 중인 Docker가 필요합니다.

```bash
npm install
```

```bash
npm run setup
```

```bash
npm run build
```

```bash
npm start
```

`npm run setup`은 컴파일에 쓰는 TeX Live 이미지(내려받기 약 3GB, 디스크 약 10GB)를 받습니다. 처음 한 번만 실행하면 됩니다.
실행 후 http://localhost:3000 을 엽니다.

## 사용

1. Overleaf에서 받은 ZIP(Menu → Download → Source)을 놓고, 색상별 피드백 유형을 정한 뒤 **Compile**을 누릅니다.
2. PDF에서 문장을 드래그하고 색상이나 취소선을 고른 다음 **확정**합니다. 해당 TEX 파일의 피드백 창이 열리고 바로 작성할 수 있습니다.
3. PDF의 Section 제목을 누르면 그 TEX 파일의 피드백 창으로, 왼쪽의 피드백을 누르면 PDF의 하이라이트로 이동합니다.
4. **Export Feedback**을 누르면 `feedback.md`가 저장됩니다.

모든 작업은 `data/`에 자동 저장되고, 다시 접속하면 마지막 프로젝트가 열립니다.

## 컴파일 격리

LaTeX은 프로그램을 실행하고 파일을 읽을 수 있으므로, 업로드한 프로젝트는 매번 새 Docker 컨테이너에서만 컴파일합니다.
네트워크와 권한이 없고, 원본은 읽기 전용이며, 메모리·프로세스 수·시간(240초)이 제한됩니다. Docker가 없으면 컴파일하지 않습니다.

서버는 이 컴퓨터에서만 접속할 수 있습니다(`127.0.0.1`). 로그인 기능이 없으므로 `HOST`를 바꿔 외부에 공개하지 마세요.

## 알아둘 점

- Overleaf ZIP에는 Main document와 Compiler 설정이 들어 있지 않아 자동으로 정합니다. 문서는 최상위 폴더의 `main.tex`를 우선하고,
  컴파일러는 `% !TEX program = xelatex` 주석, `latexmkrc`, 사용한 패키지 순으로 판단합니다. 잘못 고르면 이 주석을 추가하세요.
- 참고문헌 목록처럼 TEX 파일에 직접 쓰지 않은 글은 그것을 만든 명령(`\bibliography`)이 있는 파일로 연결됩니다.
- `pdflscape`로 회전한 페이지의 Section 제목은 클릭할 수 없습니다. SyncTeX가 회전을 기록하지 않기 때문입니다.

## 개발

```bash
npm run dev
```

```bash
npm test
```

| 환경 변수 | 기본값 | |
| --- | --- | --- |
| `PORT` | `3000` | 서버 포트 |
| `HOST` | `127.0.0.1` | 접속을 받을 주소 |
| `DATA_DIR` | `data` | 프로젝트 저장 위치 |
| `TEX_IMAGE` | `texlive/texlive:latest` | 컴파일에 쓸 TeX Live 이미지 |
