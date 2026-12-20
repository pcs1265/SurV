# SurV 데스크톱 지원 (Phase 1)

기존 웹/PWA와 Three.js WebGL2/HDR 렌더러를 유지하고 Windows용 Tauri 2 셸을 추가한다. 웹 배포 경로인 dist/와 데스크톱 경로인 dist-desktop/을 분리한다. 데스크톱 패키지는 로컬 리소스를 사용하고 서비스 워커를 등록하지 않는다. 전체 화면은 플랫폼 어댑터를 통해 처리한다. 네이티브 권한은 해당 창의 전체 화면 조회/설정으로 제한한다.

## Windows 개발

Node.js 22.12+, Rust stable (MSVC), Visual Studio C++ Build Tools, WebView2 필요. 저장소 루트에서:

    npm ci
    npm run desktop:dev
    npm run desktop:build

기존 npm run dev, npm run build, npm test 명령은 유지된다. CLI 2.12.1은 npm exec로 고정하여 웹 npm lockfile을 변경하지 않는다. 기존 브랜드 PNG에서 네이티브 아이콘을 생성한다. 설치 파일은 src-tauri/target/release/bundle/nsis/에 생성되며 WebView2 오프라인 설치 옵션을 사용한다. Rust Cargo.lock은 최초 Windows CI에서 생성된 파일을 검토해 커밋하고, 후속 CI에서 잠금 빌드를 적용해야 한다.

## 검증 체크리스트

- Windows 설치/실행 및 네트워크 차단 상태에서 첫 실행, LUT와 Worker 로딩.
- WebView2 WebGL2와 필요한 HDR 텍스처, 셰이더, GPU query, context loss/restore 검증.
- 은하, 행성, 블랙홀, 궤도 지도, 전체 화면, DPI 변경, IndexedDB 및 설정 유지.
- 동일 GPU·해상도·품질·장면에서 Chrome과 WebView2의 CPU/GPU frame time, p95, 메모리 비교. 실제 GPU 측정은 별도 진행.
- CI 빌드는 설치 파일 생성 여부를 검증하며 실제 GPU 호환성이나 성능을 보장하지 않는다.

## WebGPU 및 Rust wgpu 검토

Tauri 셸과 렌더링 API 전환은 별도 작업이다. 현재 GLSL, WebGL2 직접 호출, HDR 합성 및 렌더링 회귀 계약을 유지한다. Three.js WebGPURenderer는 기존 ShaderMaterial을 직접 실행하지 않으므로 TSL/WGSL 재구현과 검증이 필요하다. Rust wgpu는 WebView 밖에서 네이티브 GPU를 제어하는 별도 아키텍처이며, Tauri WebView와 네이티브 렌더 표면의 합성/입력/수명 관리도 설계해야 한다. 우선 은하 체적 적분 또는 대기 LUT 등 단일 고비용 커널을 실험 대상으로 삼아 물리 수치 오차, 시각 출력, 실제 GPU 시간과 데이터 전달 비용을 비교한다. 검증 전에는 기존 렌더러를 교체하지 않는다.
