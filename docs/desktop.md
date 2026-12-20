# SurV 데스크톱 지원 (Phase 1)

기존 웹/PWA와 Three.js WebGL2/HDR 렌더러를 유지하고 Windows용 Tauri 2 셸을 추가한다. 웹 배포 경로인 dist/와 데스크톱 경로인 dist-desktop/을 분리한다. 데스크톱 패키지는 로컬 리소스를 사용하고 서비스 워커를 등록하지 않는다. 전체 화면은 플랫폼 어댑터를 통해 처리한다. 네이티브 IPC 권한은 해당 창의 전체 화면 조회/설정으로 제한한다. 앱 로컬 origin만 WebView 내 탐색을 허용하고 두 VizieR 관측 자료 링크만 시스템 브라우저로 전달한다.

## Windows 개발

Node.js 22.12+, Rust 1.100.1 (MSVC; Windows CI 기준), Visual Studio C++ Build Tools, WebView2 필요. 저장소 루트에서:

    npm ci
    npm run desktop:dev
    npm run desktop:build
    npm run desktop:portable

기존 npm run dev, npm run build, npm test 명령은 유지된다. CLI 2.12.1은 npm exec로 고정하여 웹 npm lockfile을 변경하지 않는다. 기존 브랜드 PNG에서 네이티브 아이콘을 생성한다. 설치 파일은 src-tauri/target/release/bundle/nsis/에 생성되며 WebView2 오프라인 설치 옵션을 사용한다. Rust Cargo.lock은 CI에서 생성·검증한 파일을 저장소에 포함하며, 빌드와 Rust 테스트는 --locked로 실행한다. 의존성을 의도적으로 변경할 때만 Cargo.lock을 갱신한다. 오프라인 WebView2 런타임 때문에 설치 파일은 수백 MiB가 될 수 있다.

## 포터블 실행 파일 (권장 배포 방식)

Windows x64에서 npm run desktop:portable을 실행하면 설치 마법사를 만들지 않고 Tauri 실행 파일에 프론트엔드와 LUT를 포함한다. dist-portable/SurV_1.0.0_x64-portable.exe와 SHA-256 검증 파일을 생성한다. GitHub Actions의 SurV-windows-x64-portable 아티팩트에서 같은 파일을 받을 수 있다.

- EXE만 복사해 실행한다. 관리자 권한이나 SurV 설치 과정은 필요하지 않다.
- WebView2 Evergreen 런타임은 시스템에 설치되어 있어야 한다. WebView2가 없는 PC에서는 기존 오프라인 NSIS 설치 파일을 사용한다.
- 설정과 WebView2 캐시는 Tauri 기본 사용자 데이터 디렉터리(%LOCALAPPDATA%)를 사용한다. EXE를 USB로 이동해도 설정까지 함께 이동하는 완전 무흔적 포터블은 아니다.
- 실제 파일 크기는 CI 결과를 기준으로 보고하며, 코드 서명 전에는 Windows SmartScreen 경고가 나타날 수 있다.
- 포터블 CI는 설치형과 독립적으로 빌드하고 SHA-256을 확인한 뒤 EXE 하나만 있는 새 디렉터리에서 직접 실행한다.

## 검증 체크리스트

- Windows 설치/실행 및 네트워크 차단 상태에서 첫 실행, LUT와 Worker 로딩.
- WebView2 WebGL2와 필요한 HDR 텍스처, 셰이더, GPU query, context loss/restore 검증.
- 은하, 행성, 블랙홀, 궤도 지도, 전체 화면, DPI 변경, IndexedDB 및 설정 유지.
- 동일 GPU·해상도·품질·장면에서 Chrome과 WebView2의 CPU/GPU frame time, p95, 메모리 비교. 실제 GPU 측정은 별도 진행.
- Windows CI는 설치 파일 생성, NSIS 설치, WebView2의 로컬 LUT·첫 은하 프레임·전체 화면·저장소 재로딩을 검증한다. CDP는 테스트 프로세스에서만 활성화한다. 실제 네트워크 차단·GPU 드라이버별 성능·서명 및 SmartScreen 검증은 실기기에서 별도로 수행한다.
- 기존 웹 및 수치 회귀 기준은 변경하지 않는다.

## WebGPU 및 Rust wgpu 검토

Tauri 셸과 렌더링 API 전환은 별도 작업이다. 현재 GLSL, WebGL2 직접 호출, HDR 합성 및 렌더링 회귀 계약을 유지한다. Three.js WebGPURenderer는 기존 ShaderMaterial을 직접 실행하지 않으므로 TSL/WGSL 재구현과 검증이 필요하다. Rust wgpu는 WebView 밖에서 네이티브 GPU를 제어하는 별도 아키텍처이며, Tauri WebView와 네이티브 렌더 표면의 합성/입력/수명 관리도 설계해야 한다. 우선 은하 체적 적분 또는 대기 LUT 등 단일 고비용 커널을 실험 대상으로 삼아 물리 수치 오차, 시각 출력, 실제 GPU 시간과 데이터 전달 비용을 비교한다. 검증 전에는 기존 렌더러를 교체하지 않는다.
