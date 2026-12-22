# SurV 프레임과 렌더링 정책

기준 트리는 GitHub main 404c320이다. 같은 WebGL2 컨텍스트와 선형 HDR 캡처를 계속 사용한다. 은하 체적의 시점 캐시, 광학 LUT, 소천체 표본과 노출 적응은 필요한 입력과 갱신 주기가 달라 각 모듈이 소유한다.

## 실행 순서와 경계

| 단계 | 입력과 실행 조건 | 결과와 소유자 |
| --- | --- | --- |
| 제출 허용 | 목적지, 가시 탭, 시작 준비, GPU fence 여유 | space-renderer가 대기 중인 최신 조작만 처리한다. 첫 화면은 GPU 완료 후 공개한다. |
| 시뮬레이션 | viewport-controls가 시계를 한 번 읽는다. | 같은 hours의 궤도 위치, 지도와 관측 사이의 카메라, 안내선 불투명도를 설정한다. 별의 궤도, 자전, 구름과 일식도 이 시각을 쓴다. |
| 관측 상태 | RenderFrame.resolve가 CSS 크기, 은하 시점, 항성계 원점, 로컬 카메라와 진행률을 받는다. | 은하 전경, 비행 시점과 마커, 물리 장면 활성 여부, 측광 중심을 정한다. 광학 자료를 기다릴 때 하늘만 필요한 구간은 진행할 수 있다. |
| 품질과 캐시 | 버퍼 한도와 DPR을 적용한 후 configure에 품질, 장면 버전, 실제 MSAA 가능 여부를 전달한다. | 같은 프레임의 노출, 은하 표본 예산, 매질 세부 수준, 프록시 사용 가능 여부를 정한다. 캡처가 유효하면 물리 패스를 건너뛴다. |
| 투영과 준비 | system-layer의 카메라가 투영과 역투영 행렬을 소유한다. FrameProjection은 자세나 CSS 크기가 바뀌면 회전과 절두체를 다시 계산한다. | 실제 버퍼 크기로 초점 거리를 갱신한다. 가시 구, 행성 메시와 텍스처 후보, 가스층 배치, 소천체와 그림자 자원을 확정한다. |
| 물리 장면 | 은하 전경, 이동 중 하늘, 항성계 또는 블랙홀 | 은하 전경은 색을 모두 덮는다. 로컬 장면은 깊이를 초기화하고 은하 또는 블랙홀 배경, 항성, 불투명 표면 및 광학 매질을 같은 캡처에 그린다. |
| 표시 | hdr-pipeline이 노출을 측정하고 필요하면 블룸 추출과 수평·수직 필터를 실행한다. | 톤 매핑으로 기본 프레임 버퍼에 출력한 뒤 지도 궤도와 소천체 안내선을 그린다. DOM 마커와 HUD는 별도로 합성한다. |

RenderFrame은 렌더러별로 하나다. 동기 패스 동안만 읽고 비동기 작업에는 보관하지 않는다. timeMs는 rAF 시각이며 노출과 안내선 페이드에 쓰인다. hours는 물리 시각이다. 정지 중에도 조작, 리소스 완료, 안내선 페이드와 측광은 다음 프레임을 요청할 수 있다. 시계가 지원하는 재생 속도는 양수다. 역방향 검증은 더 이른 물리 시각을 전달하는 방식이다.

## 좌표, 깊이, 표현 전환

- 은하는 광년, 로컬 공간은 지구 반지름, 대기 높이는 천체 반지름의 비율이다. 은하 관측자는 기존 상·하위 정밀도 분할을 유지한다. 비행 중 로컬 변위만 광년으로 변환하고 마커는 같은 하늘 기저에서 로컬 단위로 투영한다. 정착 후에는 항성계 중심의 각도별 하늘 캐시를 쓴다.
- 진행률 0은 은하 전경이다. 이동 중 회전이 끝나고 거리가 목적지 far의 75배 이내이면 로컬 장면을 그린다. 기존 항성 원반의 투영 반경과 도착 진행률로 마커를 페이드한다. 진행률 1에서는 정착한 로컬 캡처를 재사용할 수 있다. 지도와 근접 관측의 경로 및 충돌 회피는 camera-flight에 남는다.
- 로컬 관측은 카메라와 천체의 차를 JS 배정밀도로 구한 뒤 시점 방향으로 회전한다. 광학 중심과 LOD에 이 값을 공유한다. 일반 메시의 modelViewMatrix도 CPU에서 합성된다. 직교 하늘에는 비대칭 경계로부터 계산한 광축을 적용한다.
- 기존 비행 near는 도착 near에 이동량 전체를 더해 목표 앞의 천체를 잘랐다. 새 near는 도착 near, 이동량에서 도착 far를 뺀 값, 이동량의 0.1% 중 최댓값이다. far는 도착 far에 이동량을 더한다. 목적지 근처의 작은 near와 먼 거리의 정밀도를 함께 고려한다. 모든 거리에서 깊이 충돌이 사라진다는 보장은 없다.
- 표준 WebGL 깊이와 분석적 깊이 0.5 + 0.5 × z/w를 유지했다. reversed-Z나 로그 깊이는 프록시의 직접 깊이 기록과 일반 메시, 투명 매질의 검사 기준을 함께 바꿔야 한다. 확인한 잘림 문제는 클립 범위에서 해결할 수 있어 깊이 인코딩 변경과 추가 프래그먼트 연산을 피했다.
- 외곽 구는 고리와 대기 중 큰 반경으로 검사한다. 메시 단계 경계는 4, 24, 64, 128 버퍼 픽셀이다. MSAA가 실제로 없고 24픽셀 미만이며 양쪽 클립 면과 Float32 반올림 여유가 있을 때만 분석적 프록시를 쓴다. 고해상도 지형은 48픽셀보다 큰 최대 가시 표면을 우선한다. 기존 별도 전체 순회를 없앴다. 소천체는 같은 초점과 절두체에서 지름과 고리 면적을 구하고 기존 결정론적 표본과 페이드를 유지한다.
- HDR RGB는 선형 복사휘도, 알파는 보이는 항성 피복률이다. 배경 별은 알파를 유지하고 불투명 비발광 표면은 0을 쓴다. 광학 매질은 기존 순서로 소광과 산란을 합성한다. 안내선은 물리 깊이에 기록하지 않으며 블룸과 자동 노출에도 들어가지 않는다. 사용되지 않던 항성 방출량의 면적 가중 합은 제거했다.

## 캐시와 수명

같은 자세에 물리 시각만 바뀌면 카메라 스냅샷과 파생 행렬을 유지한다. 물리 캡처는 다시 그린다. 로컬 캡처 키는 장면 버전, 버퍼 크기, 적용 밀도와 사전 노출이다. CSS 크기, 카메라, 시각, 위치와 비동기 자료 완료가 버전을 바꾼다. 제출 전 버전을 기록하므로 그리는 동안 준비된 자료는 다음 프레임에 반영된다. 은하 캡처는 시점과 하늘·점광원 이득도 검사한다.

노출 모드나 은하 품질 변경은 양쪽 캡처를, 대기·구름·MSAA는 로컬 캡처를 무효화한다. 블룸과 계측 변경은 원본을 유지한다. 블룸을 끄면 중간 타깃 두 개를 반환한다. CSS 크기가 같아도 DPR 변경 이벤트로 버퍼를 재검사한다.

장면 교체 시 사용하지 않는 본체와 표면을 해제하고 이전 장면의 광학 준비 작업은 버전으로 중단한다. 취소한 텍스처 작업자의 지연된 메시지와 오류는 작업자 인스턴스로 걸러낸다. 화면을 벗어나면 HDR 타깃을 반환한다. 컨텍스트 손실 시 GPU 객체와 질의, fence를 비우고 복구 시 공통 자원을 다시 준비한다. 폐기 후에는 새 rAF를 예약하지 않는다.

## 검증 결과

Node 24.21.0과 Chromium Headless Shell 153.0.8010.12를 사용했다. 기준 빌드의 단위 테스트 106개와 수치 회귀 12개가 통과했다. 변경 후 빌드, 테마와 타입 검사, 단위 111개, 수치 회귀 12개가 통과했다. 측정 대상에 render-frame.ts를 추가한 커버리지는 줄 99.51%, 함수 98.36%, 분기 95.57%다.

- 프로덕션 E2E는 Mesa Lavapipe에서 두 리비전 모두 통과했다. 은하 왕복, 네 행성, 궤도 지도, 소행성, 혜성, 쌍성, 블랙홀과 새로고침을 포함한다. 16개 비교 지점의 최대 RGB 평균 절대 오차는 255 기준 0.00112였고 어느 채널이든 8을 초과해 변한 픽셀은 없었다. 은하 첫 화면 준비는 각각 12.13초와 12.29초였다. 단일 실행이므로 시작 속도 차이를 일반화할 수 없다.
- 최종 쌍성 지도에서 후처리와 안내선 드로 수가 6에서 9로 늘었다는 진단이 있었다. 기준은 장면 0회인 재사용 프레임, 변경본은 장면 18회인 새 캡처였다. 두 경우의 차이는 블룸 3패스에 해당한다. 직전 변경본 실행에서는 같은 지점이 0/6이었다. 시점이 다른 캡처의 비용을 성능 근거로 사용하지 않았다.
- SwiftShader의 전체 앱 검사는 두 리비전 모두 오리온 진입 중 비행 마커 검사에서 실패했다. GPU 프로세스 종료와 컨텍스트 손실이 관찰됐고 이 가상 머신의 메모리와 스왑이 소진됐다. 실행 시간을 늘리거나 판정 기준을 변경하지 않았다. 별도 WebGL 미지원 경로 3개는 통과했다.
- 기존 은하 지도 스모크는 main에서도 26px 버튼의 가장자리 판정에 실패했다. 전체 클릭 영역이 들어오는지 검사하고 비행 시점이 준비되기 전의 낡은 지도 좌표를 표시하지 않도록 고쳤다. 원래 검사를 유지하고 첫 비행 표본에서 목적지가 나타나는지 추가로 검증했다. 지도 스모크는 78개 애니메이션 프레임을 통과했다. WebGL, 프록시, 설정, 소행성 밀도, 혜성 꼬리, 소천체 그림자 스모크도 통과했다.
- 별도 WebGL 검사에서 수동 노출의 중심 RGB 최대값은 항성 표시 232, 엄폐 0, 화면 밖 0이었다. 정지 상태에서 400ms 동안 새 제출이 없었다. 블룸만 끄면 물리 장면 드로 0회, 블룸 버퍼 0바이트였다. 모바일 에뮬레이션에서 CSS 320×180을 유지한 채 DPR 2로 바꾸면 버퍼가 480×270이 됐다. 컨텍스트 강제 손실 후 첫 프레임은 이전 캡처를 쓰지 않고 재생성됐다.

## 측정 방법

[재현 절차](../tests/README.md#frame-integration-and-local-profiling)에 따라 Vite 개발 서버와 SwiftShader에서 같은 경로를 실행했다. 합성 장면은 오리온 위치에 있는 반지름 1의 위성 표면 구 24개, 광원 1개다. 중심 x는 100000이며 시각 0시간, HDR 모드, 중간 품질, CSS 320×180, DPR 1, 적용 75%, 실제 240×135다. x 방향 사인 경로를 64번 이동하고 마지막 자세로 16번 더 요청했다. CPU 값은 기존 계측의 장면과 후처리 제출 시간으로 조작 및 시뮬레이션 갱신은 제외된다. GPU 값은 소프트웨어 드라이버의 타이머 질의 결과다.

첫 1회 측정의 이동 프레임 간격 P95는 양쪽 33.4ms, GPU P95는 25.14 → 31.79ms였다. 변경본을 먼저 실행한 3회 반복에서도 GPU P95는 26.23 → 31.59ms였다. 드라이버 표본 수가 각각 21개와 63개로 작아 기준을 먼저 실행하는 10회 반복을 추가했다. 아래 시간은 P50 / P95 / P99 순이며 단위는 ms다.

| 10회 반복 | main | 변경본 |
| --- | --- | --- |
| 이동 CPU 제출 | 1.00 / 3.60 / 5.80 | 0.90 / 3.80 / 5.50 |
| 이동 GPU 질의 | 20.80 / 25.19 / 30.56 | 21.04 / 29.66 / 33.24 |
| 이동 프레임 간격 | 16.70 / 33.40 / 33.40 | 16.70 / 33.40 / 33.50 |
| 동일 자세 CPU 제출 | 0.20 / 0.40 / 0.50 | 0.20 / 0.40 / 0.50 |
| 동일 자세 GPU 질의 | 3.78 / 5.48 / 6.55 | 3.73 / 5.74 / 6.43 |
| 동일 자세 프레임 간격 | 16.70 / 16.70 / 16.80 | 16.70 / 16.80 / 33.30 |

각각 이동 640회 중 GPU 질의는 210개씩, 동일 자세 160회 중 133개와 138개였다. 이동 시 두 버전 모두 물리 26회와 후처리 4회 드로, 삼각형 53개, 텍스처 30개, 지오메트리 8개, 블룸 타깃 410880바이트를 기록했다. 동일 자세는 양쪽 모두 160회 전부 캡처를 재사용해 합성 1회만 그렸다. 이 구간은 강제 요청 비용을 측정했다. 평상시 유휴 루프 여부는 별도 검사했다.

이동 평균 프레임 간격은 22.26 → 22.79ms였다. GPU P95가 4.47ms 증가했고, 질의별 장면 P95는 19.47 → 21.85ms, 후처리는 8.07 → 8.23ms였다. 각 백분위수는 독립적으로 집계했다. 드로 수와 프레임 간격 P95가 같아도 긴 GPU 처리 시간은 추가 조사가 필요하다. 이 측정만으로 성능 향상이나 성능 저하가 없음을 결론 내릴 수 없다.

## 한계와 후속 검증

- SwiftShader의 첫 항성계 준비 중 GPU 메모리 급증을 분리해 조사한다. 광학 LUT 생성과 셰이더 컴파일, 하늘 캡처를 따로 추적할 필요가 있다. 준비 완료 전의 불완전한 광학 자료를 보여주지 않는다.
- 물리 GPU와 모바일 실기에서 동일한 경로의 긴 프레임, 장면 전환 지연, 전체 VRAM, 업로드 바이트, 오버드로, 전력과 발열을 측정한다. 모바일 에뮬레이션으로는 이 비용을 알 수 없다. 별도 타깃이나 전면 깊이 패스는 추가하지 않았다.
- 기기별 LOD 히스테리시스, 극근접 지형, 대기 경계와 항성 원반의 표현 품질은 후속 과제다. 이번 변경은 카탈로그, 생성 시드, 물리 모델과 개별 셰이더의 광학 방정식을 유지했다.

## 표면 텍스처 LOD와 메모리 예산

메시/프록시 LOD와 지형 텍스처 LOD는 독립적이다. 같은 절두체와 실제 버퍼를 이용해 가시 고체 표면마다 투영 반경을 구하고, 동일 지형 키를 쓰는 위성은 가장 큰 요구량을 공유한다. 생성 너비 64/128/256/512/1024/2048을 사용한다. 큐브면은 생성 너비의 5/16이며, 10/20/40/80/160 버퍼 픽셀에서 상위 단계가 필요해진다. 하향 경계는 상향의 75%다. 목표 관측 천체에 제한된 우선순위 가중치를 주되, 큰 행성의 존재 또는 해당 행성이 이미 고해상도라는 이유로 다른 가시 위성을 제외하지 않는다. 완전 엄폐 판정은 하지 않으므로 보수적인 절두체 후보가 일부 불필요한 요청을 포함할 수 있다.

공통 예산은 기본 지형 맵을 제외한 표면 GPU 텍셀 추정치로 데스크톱 32MiB, coarse pointer 8MiB, 복구 제한 모드 4MiB다. 큐브면과 액체 채널, 실제 밉 체인 크기를 포함하고 기기의 텍스처/큐브맵 한도를 적용한다. 실제 드라이버 메모리, CPU 버퍼, 다른 렌더 타깃이나 광학 LUT는 이 예산에 포함되지 않는다. 가시 표면 전체에 한 단계씩 배분하고 부족한 표면부터 단일 작업자로 생성한다. 큰 요청은 512를 중간 단계로 사용한다. 남는 기존 디테일은 유지하되 새로운 할당이 필요할 때 목표보다 높은 기존 맵을 기본 맵으로 복귀시킨다. IndexedDB detail 저장소는 48개와 48MiB 비압축 텍셀 크기로 제한한다. 지형 생성기, 시드, 색과 광학 방정식은 변경하지 않는다.

장면 교체, 컨텍스트 손실, 숨김 시 작업을 취소하고 폐기된 작업자의 응답을 무시한다. 결과의 키, 너비와 데이터 형태를 확인하고 최신 목표/예산에 맞을 때만 설치한다. 생성 실패는 해당 표면의 상위 단계를 제한한다. 각 완료는 장면 버전을 갱신해 정지 프레임의 HDR 캡처를 다시 생성하도록 한다. GPU 예산은 실측 결과가 아닌 보수적인 정책값이며, 단계 사이의 텍스처 교체는 아직 교차 페이드하지 않는다. 물리 GPU와 모바일에서 시각 전환 및 생성 지연을 확인해야 한다.

비대칭·화면 가장자리에서 투영 반경을 과소평가하지 않도록 원근 구체의 접선 투영 구간을 x/y 축별로 계산한다. 예산 경합 시 이미 유지 중인 단계에 15% 가중치를 주고, 제한 모드나 포인터 종류가 바뀌면 새 요청이 없어도 초과 텍셀을 반환한다. 긴 1024/2048 작업 중 미해결 가시 천체가 나타나면 작은 작업을 먼저 처리한다.


## 관측 전환 작업 구조 (120Hz 목표)

- 장면 무효화와 작업 진행 요청을 분리한다. 미완성 지평선/항성 큐브맵은 HDR 캡처를 무효화하지 않는다. 최종 리소스가 설치될 때만 장면 버전을 갱신한다.
- 가시 장면 이후 리소스 큐는 한 번에 하나의 작업을 제출하며 추가 fence를 비차단으로 확인한다. 필수 광학 초기 준비는 별도의 직렬화된 fence 경로를 사용한다. 목적지가 변경되면 이전 큐 작업을 제거하지만 이미 제출한 GPU 명령은 취소할 수 없다.
- 은하 확산광은 실제 Float32 셰이더 좌표와 투영, 방향, 래스터 크기, 샘플링 정책이 동일할 때 재사용한다. 별의 고정밀 위치와 소광 키는 변경하지 않는다. 구면 캐시는 완성된 경우에만 사용한다.
- 대기 transport atlas는 출력 및 노출을 제외한 광학 입력의 스냅샷(텍스처 버전 포함)이 동일한 경우에만 재사용한다. 4차원 산란 LUT의 기존 표현과 보간은 그대로 유지한다.
- 기상 출력의 512/1024 폭 전환은 같은 물리 carrier에서 복원하며, 시뮬레이션을 초기화하지 않는다. 해상도별 복원 맵은 필요한 시점에 생성한다.
- 기본 지도, 광학 LUT 및 필수 HDR 타깃을 제외한 선택적 행성 GPU 리소스의 합산 목표는 데스크톱 64MiB / coarse pointer 24MiB / 복구 제한 12MiB이다. 기존 지형 디테일 한도도 유지한다. 화면에 보이는 리소스는 보호하므로 이는 엄격한 총 VRAM 상한이 아니다.
- 참조가 해제된 대기 컬럼 요청은 대기 큐에서 취소하고 늦은 응답을 폐기한다. 이미 시작된 계산의 강제 종료는 하지 않는다.
- 비행의 시간 진행은 제출된 프레임 수에 의존하지 않는다. 초기 리소스 준비와 탭 숨김은 명시적인 정지 조건이다. 기존 충돌 회피 경로와 정지 카메라의 물리 재생 주기는 유지한다.

새 정책은 단위 테스트와 기존 수치/브라우저 회귀 기준으로 검증한다. 120 FPS는 목표이며 실제 장치에서 달성했다는 측정 결과가 아니다.


## 범용 Render Graph 이전: 첫 단계

- 엔진 좌표계 모듈은 부모 단위·원점·회전을 명시하고 최근접 공통 조상에서 좌표를 변환한다. 은하/항성계의 기존 좌표 변환은 아직 그대로 사용한다.
- 카메라 추출은 실제 space-renderer 입력 경계에서 불변 스냅샷을 소유한다. 전체 월드 추출 및 자유 비행은 후속 작업이다.
- 그래프는 논리 리소스 단일 생산자, 읽기 의존성, 순환 검사, 도달 불가능 패스 제거, 명시적 side effect, 논리 수명과 내용 버전을 관리한다. 논리 버전과 물리 텍스처의 소유권은 아직 별도이며 자동 물리 aliasing은 하지 않는다.
- HDR의 실제 exposure meter / bloom extract / horizontal / vertical / composite 패스가 정적으로 컴파일된 세 가지 그래프(비활성, 재사용, 재계산)를 통해 실행된다. 기존 광학 방정식, 버퍼 포맷, Bloom 재사용 조건 및 노출 적응은 변경하지 않는다. 실패 또는 타깃 해제 후 이전 glare를 재사용하지 않는다.
- 은하, 항성계, 대기 Transport, 블랙홀, 초기 리소스 생성과 GPU 제출의 전체 그래프 이전은 아직 수행하지 않았다.


## Render Graph 이전: 은하와 항성계

- HDR·은하·행성 대기 transport의 주요 물리 렌더 타깃은 renderer별 공통 TargetRegistry에서 콘텐츠 버전, 명시적 쓰기, 해제 이벤트 및 추정 바이트를 추적한다. 비동기 GPU 완료 여부나 실제 VRAM 측정과는 구분한다. 물리 타깃의 자동 aliasing, 전체 리소스 소유권 및 전역 예산 통합은 후속 작업이다.
- 은하 관측과 블랙홀 구면 배경 생성은 기준 컬럼, 관측 위치, 시점 준비, 확산광 적분, 합성의 정적 그래프를 공유한다. 기존 소광/재투영 캐시와 품질 조건은 유지한다.
- 항성계는 가시성·시점 준비, 대기 transport, 배경, geometry, 리소스 demand의 정적 그래프를 사용한다. 개별 행성의 Atlas GPU 작업은 가시성 및 uniform 준비와 분리한다. 기존 깊이 버퍼와 Three.js의 투명 패스 정렬은 유지한다.
- 현재 geometry pass 내부는 기존 Three.js scene render이며, opaque/transparent/일반 객체의 범용 패스 분리, 블랙홀 내부 패스, LUT 생성 작업, 전체 GPU executor 통합은 후속 단계다.


## Frame graph 및 장면 입력 경계

- GpuExecutor는 프레임 admission, top-level capture/postprocess/annotation/resource-service 그래프와 선택적 GPU 작업 큐를 소유한다. 각 도메인 그래프는 기존 실행기를 통해 중첩 실행한다. 시작 시 필수 LUT 준비와 셰이더 사전 컴파일은 기존 직렬화 경로를 유지한다.
- SceneInput은 천체 장면의 정적 데이터와 카탈로그 위치를 소유하며 동적 위치 입력을 별도로 유지한다. 비동기 장면 준비 완료 또는 WebGL 복구 시 최신 위치를 적용한다. 해석적 궤도 함수의 closure는 공유하며 정해진 시간에 순수하게 동작해야 한다. TypedArray는 복사하여 소유하되 JS 특성상 freeze하지 않는다.
- 은하 카메라 입력 역시 소유된 스냅샷을 사용한다. 범용 메시/재질 컴포넌트, 모든 광원과 소천체의 per-frame 추출, GPU 백엔드 전환 및 깊이 분할은 아직 후속 과제이다.

- 기존 scale-flight의 은하↔항성계 위치 변환도 계층형 ReferenceFrame 모듈을 사용한다. 기존 광년/지구 적도 반경 단위 및 카메라 궤적은 보존하며 부모-자식 변환은 탐색 없이 처리한다. 은하 절대 좌표로 변환하면 기존 Float64 정밀도 한계가 남으므로 우주선 지역 정밀도는 공통 로컬 프레임에서 유지해야 한다. 다중 깊이 버퍼는 아직 구현하지 않았다.


## 지역 메시 렌더링의 첫 구현

- SpaceScene.meshes의 불투명 box/sphere/indexed triangle 인스턴스를 기존 System Graph geometry scene에 포함한다. setMeshPose는 정적 자산과 분리되며 비동기 준비 중의 최신 자세도 보존한다. 현재 관측 UI는 메시를 제공하지 않으므로 기존 장면에 임의 객체를 추가하지 않는다.
- 위치는 항성계 단위 anchor와 미터 offset, 회전은 정규화 quaternion이다. 카메라 위치를 CPU double에서 먼저 빼고 offset을 변환하여 더한다. 같은 투영 행렬·깊이 버퍼·HDR capture를 사용하며 별도 근거리 깊이 분할은 아직 하지 않는다.
- 표면은 linear RGB base color/metallic/roughness/emission과 GGX 직접광을 사용한다. 기존 두 항성의 역제곱 irradiance와 HDR radianceScale을 공유한다. 유한 항성 원반, 천체/메시 그림자, 간접광, 대기권 내 객체까지의 구간 산란, 투명체는 아직 지원하지 않는다. 강한 중력렌즈 내부의 일반 객체도 지원 범위가 아니다. 따라서 현재 검증 범위는 진공의 불투명 지역 객체 및 기존 천체와의 기본 깊이 가림이다.
- 뷰 Z ↔ WebGL window depth 변환 계약 및 CPU view-space 가시성 테스트를 추가했다. 실제 WebGL 셰이더와 픽셀 검증은 별도로 필요하다.

- `local-mesh-smoke.html`은 실제 WebGL의 일반 메시와 분석적 행성 프록시 사이 중심 픽셀 가림을 원근/직교, 큰 좌표 이동, 앞뒤 위치, 렌더 순서 조합으로 확인한다. 전용 CI job은 main push에서도 실행한다. 성능 측정용 테스트가 아니다.

- 지역 메시 깊이 분할은 모든 가시 메시의 axial depth 범위가 천체 및 대기 전체보다 앞에 있고 충분한 정밀도 개선이 있을 때만 활성화한다. 원래 천체 장면의 projection과 HDR 색상을 보존하고 깊이만 초기화해 좁은 near/far 범위로 지역 메시를 그린다. 소천체/블랙홀 장면 또는 범위 중첩은 기존 공통 깊이를 사용한다. 최종 depth는 가까운 분할의 값이므로 후속 광학 패스에서 통합 depth로 사용하면 안 된다. 현재 HDR 및 annotation은 depth를 읽지 않는다.

- 지역 메시의 직접광에 유한 항성 원반의 천체 차폐를 추가한다. 기존 행성의 projected-disk 모델과 같은 기준 구형 차폐체 및 중심점 근사를 사용한다(메시 면별 그림자, 링/구름 차폐, 대기 굴절은 미지원). 공통 RGB optical segment의 순서 있는 합성/투과 연산도 정의하지만 기존 대기 셰이더의 카메라-객체 깊이별 적분에는 아직 연결하지 않았다.


## 유한 광학 구간의 첫 실제 연결

- localAtmosphereSegmentShader는 기존 view column, Bruneton 누적 source LUT 및 dynamicShell을 사용한다. 카메라와 객체의 실제 endpoint로 각 shell을 자르고 두 endpoint의 column/누적 산란 차이를 계산한다. RGB 투과율로 객체 radiance를 감쇠하고 구간 방출·산란광을 더한다. 기존 원반/limb atlas와 천체 표면·배경 셰이더는 변경하지 않는다.
- 단일 가시 고체 행성 대기, 링/소천체/블랙홀 없는 장면, 모든 가시 지역 메시가 world stellar billboard보다 확실히 앞에 있는 경우에만 지역 객체의 유한 구간 재질을 사용한다. 기존 opaque 깊이를 보존하고 천체 장면 이후 해당 메시를 그린다. 분리된 전경 깊이 범위는 기존 partition 경로가 우선한다.
- 다중 매질, 투명 지역 객체, 대기 내부 배경/지형 전체의 광학 재구성, 대기 중 태양광의 객체 표면 입사 감쇠 및 행성 반사광은 아직 구현하지 않았다. 고체 내부 카메라도 지원하지 않는다. 이 경로는 기존 관측 UI(지역 메시 없음)에 추가 draw를 발생시키지 않는다.

- WebGL local mesh smoke는 실제 지수형 광학 column LUT 및 독립적인 일정 누적 산란 테스트 필드로 외부 진입 전/후, 대기 내부 inward/outward 구간의 RGB 투과와 endpoint 차분을 검증한다. 전체 실제 Bruneton 장면의 수치 동등성 검사는 별도 과제다.


## 지역 객체 공간 상주 관리

- SceneMesh.streaming의 enterMeters/exitMeters를 지정하면 해당 객체는 관측자와 보수적 bounding sphere의 거리로 GPU 메시 상주를 결정한다. 두 경계 사이 hysteresis로 반복 생성/해제를 방지하고 nearest-first 순서로 한 capture에서 최대 네 개의 객체를 활성화한다. 기본 객체는 기존처럼 항상 상주한다.
- 비상주 상태에서도 SceneInput과 지역 레이어에 최신 pose를 유지한다. 퇴거 시 geometry/material 및 광학 variant를 해제하고 재진입 시 복원한다. 기존 천체, 광학 LUT 및 관측 UI는 변경하지 않는다.
- 현재는 메모리에 있는 descriptor 기반의 지역 리소스 상주 정책이다. 공간 인덱스, 외부 asset I/O, 행성 terrain tile streaming, 실제 GPU byte 예산 및 업로드 fence 통합은 후속 과제이다. 큰 단일 메시의 생성/업로드 비용은 개수 제한만으로 제어할 수 없다.

- 선택적 prefetchMeters 범위에서는 활성화 이전에 geometry/material을 기존 선택적 리소스 작업 큐의 낮은 우선순위로 준비한다. 사전 준비와 활성 상주는 구분되므로 enter 경계 전에는 그리지 않는다. 이탈·자세 갱신·장면 교체로 무효화된 대기 작업은 실행하지 않는다. 현재 사전 준비는 CPU geometry/material 생성이며 GPU 업로드 및 외부 데이터 I/O는 포함하지 않는다.

- 사전 준비 큐는 HDR capture가 재사용되는 resource-only frame에서도 진행된다. 한 번에 최대 8개 비활성 staged 객체를 유지하며 활성 객체 수나 GPU 총 바이트 상한을 의미하지 않는다. 장면 추출/pose 변경 세대가 바뀌면 이전 큐 작업을 폐기한다.

- 지역 스트리밍 검색은 정적 BVH와 소규모 이동 객체 overlay를 사용한다. anchor 주변의 offset/반경/준비 거리 및 부동소수점 오차를 보수적으로 포함하며, 최종 활성화 여부는 기존 정확한 거리 검사로 결정한다. 상주 및 staged 객체는 검색 영역 밖에서도 해제 여부를 확인한다. 외부 에셋이나 행성 지형 인덱스는 아직 별개다.

- 선택적 staged geometry는 개수 8개와 추정 vertex/index payload 8 MiB를 함께 제한한다. 예산을 초과하는 후보는 건너뛰고 준비 가능한 다음 후보를 선택한다. 활성 상주 전환은 staging charge를 해제하며 필수/활성 객체에는 이 상한을 적용하지 않는다. 이 값은 실제 VRAM, shader, texture, 드라이버 오버헤드 측정치가 아니다.


## 외부 지역 메시 에셋

- SceneMesh.geometry의 선택적 kind='asset'은 URL, vertexCount, indexCount, radiusMeters 및 streaming 정책을 요구한다. v1 파일은 little-endian Float32 XYZ 뒤에 Uint32 triangle indices가 이어지는 단순한 포맷이다. 기존 inline geometry 및 재질은 변경하지 않는다. GLTF/텍스처/애니메이션은 아직 지원하지 않는다.
- HTTP(S) fetch는 선언된 payload 길이 및 8 MiB 상한을 검사하며 디코딩 시 정점 좌표, bounding radius, 인덱스 범위를 확인한다. 필수 근거리 객체를 speculative prefetch보다 우선한다. 최대 두 개의 활성 요청 또는 소비 전 데이터가 허용되고 취소된 물리 요청은 종료까지 슬롯을 유지한다.
- 준비 결과는 기존 가시 객체 활성화 또는 staged geometry 작업 큐에 연결한다. 요청 취소/장면 교체 이후 늦게 도착한 결과는 게시하지 않는다. 로딩 중에는 capture를 반복 강제하지 않고 완료 이벤트로 깨운다. 실패는 해당 수요가 사라졌다 재진입하기 전까지 재시도하지 않는다. 현재 디코딩은 main thread이며 Geometry GPU 업로드는 Three.js 최초 draw에서 발생한다.

- 외부 메시 기본 로더는 lazy module Worker에서 fetch/검증/Three.js의 동일 vertex normal 계산을 수행하고 typed array를 transferable로 전달한다. 취소는 Worker 응답까지 요청 슬롯을 유지하며, 장면 교체/컨텍스트 복구는 Worker를 종료하고 이전 응답을 무효화한다. Worker 생성/실행 오류 시 이후 요청은 기존 fetch 경로를 사용한다. 인라인 메시와 기존 천체 경로는 변경하지 않는다.

- 선택적 지역 메시 staging은 GPU resource task에서 1×1 offscreen 무색상/무깊이 draw를 사용해 Three.js geometry buffer를 준비한다. 이전 렌더 타깃/face/mip 및 autoClear를 복원한다. 실제 광학 재질 variant의 컴파일은 별도이며 사전 준비 없이 필요한 객체는 기존 foreground 경로를 사용한다. context loss/dispose에서 upload target/material도 해제한다.

- 지역 Geometry는 정확한 primitive 치수, immutable triangle descriptor identity, 외부 URL 및 선언된 geometry metadata로 공유한다. 외부 URL은 버전이 고정된 자산을 가리켜야 한다. 실제 GPU staging upload는 공유 리소스당 한 번이며 마지막 참조 해제 시 dispose한다. 인스턴스별 transform/light uniform 및 optical material variant는 공유하지 않는다. staging 예산은 보수적으로 객체별 중복 charge를 유지한다. 동시 HTTP 요청의 URL deduplication과 전역 geometry cache는 아직 별도 과제다.

## 행성 지형 타일 기반

- 기존 solid cubemap의 paintTerrain에 선택적 face subregion을 추가한다. createTerrainTile은 동일 지질 history, 재질, 노이즈 및 반정밀도 relief/liquid 포맷을 사용하며 같은 가상 face 해상도의 텍셀 중심을 그대로 평가한다. 기존 전체 globe 생성 경로는 변경하지 않는다.
- face/level/x/y 주소와 네 자식의 준비가 완료되기 전 부모를 유지하는 선택기를 제공한다. 별도 terrain-tile-worker 진입점은 생성 결과의 typed array를 transfer한다. 아직 실제 렌더러의 타일 요청/업로드/샘플링 및 경계 필터링, GPU budget, 높이 변위 기하와 착륙 충돌은 연결하지 않았다. Gas deck은 기존 경로를 유지한다.

- 고해상도(512 이상) solid terrain detail worker의 실제 cache-miss 경로는 카메라 방향으로 타일을 정렬하고 최대 80 texel subregion을 기존 물리 sampler에서 생성해 완전한 큐브로 조립한다. 동일 cache key와 GPU texture upload/budget을 유지한다. 완전한 cube만 원자적으로 게시해 mip/filter/horizon 계약을 보존한다. 초기 base, gas deck 및 기존 cache hit 경로는 그대로 유지한다. 생성 순서는 우선순위 기반이지만 현 단계에서 타일 단독 표시나 GPU 타일 residency, 총 생성 texel 수 감소는 제공하지 않는다.

- 유한 지역 광학 shader는 solid medium 전용임을 compile-time define으로 표현하고, 전체 원반 적분 함수 대신 공통 shell 함수만 포함한다. 두 endpoint LUT 조회는 동일한 동적 loop call site에서 수행하되 동일한 A−T·B 연산과 채널/샘플을 유지한다. 기존 천체용 shader는 같은 공통 코드와 원래 trace를 사용한다. SwiftShader 첫 draw timeout 개선 여부는 실제 CI로 확인해야 한다.


## 선택적 GPU 지형 페이지 캐시

- SpaceScene.terrainStreaming=true인 장면에서 가까운 고체 행성 한 개의 고해상도 표면색을 최대 8개의 80×80 RGBA16F array layer로 준비한다. face/level/x/y 페이지 주소와 카메라 인접 우선순위, LRU 비수요 페이지 교체, 이전 Worker 응답 무효화, 선택적 GPU 작업 큐를 사용한다. 기존 큐브맵은 항상 유지한다.
- 페이지 테이블은 16×96 RGBA8이다. 캐시 추정 payload는 415744 bytes로 선택적 전역 예산 계산에 포함한다. 타일 미상주, 경계 및 축소 footprint에서 기존 cube color로 연속적으로 대체한다. 기존 relief, liquid, horizon, atmosphere와 전체 cube LOD는 그대로 유지한다.
- 현재 관측 UI는 terrainStreaming을 설정하지 않는다. 기본 셰이더는 변경된 분기를 컴파일하지 않는다. 단일 고해상도 level overlay이며 완전한 mip/상위 타일 fallback, 높이와 액체의 virtual texture, 인접 cube face 준비, 전체 cube 작업 제거는 아직 미구현이다. 이 경로의 GPU 픽셀 검증이 추가로 필요하다.

- GPU 페이지 계층은 level 2/3/4 (face 가상 해상도 320/640/1280)로 확장한다. 16×168 페이지 테이블과 8개 기존 physical slot을 사용한다(추정 payload 420352 bytes). CPU는 중심 ray footprint로 목표 LOD를 고르고 각 요청의 조상 경로를 먼저 준비하며 cube seam 방향을 재투영해 인접 후보를 탐색한다. 셰이더는 coarse-to-fine 혼합으로 미상주/경계/축소 시 부모 또는 기존 cube를 유지하고, 기존 cube보다 낮은 해상도의 페이지를 사용하지 않는다. 현재 색상 전용이며 실제 mip chain, 높이/액체 페이지는 별도 과제다.

- 동일 face의 sparse page는 1 texel gutter를 기존 전체 face 좌표에서 직접 생성한다(80×80 core, 82×82 storage). 같은 LOD 이웃이 resident이면 bilinear filter는 경계를 넘어 연속적인 texel grid를 샘플링한다. 미상주 이웃, cube seam 및 모서리는 부모/cube 혼합을 유지한다. 추정 page payload는 441088 bytes이며 기존 8 slot 제한을 유지한다. gutter를 추가하지 않는 전체 cube 조립은 종전과 동일하다.

- 선택적 지형 페이지는 surface RGBA16F의 기존 relief alpha와 ocean의 RGBA8 premultiplied liquid material을 동일한 주소/LOD/경계 weight로 샘플링한다. 두 payload 검증 및 GPU 업로드가 모두 완료된 뒤 주소를 게시한다. 액체 array는 ocean에만 할당하고 추정 bytes는 기존 캐시 예산 산정에 포함한다. 전체 payload는 dry 441088 bytes, ocean 656256 bytes(드라이버 오버헤드 제외)이다.
- 페이지 상주 중 표면 법선과 기존 12-step 지형 직접 그림자 추적이 동일한 sparse height sampler를 사용한다. 기존 cube 기반 horizon LUT는 이 opt-in 상황에서는 사용하지 않는다(추가 GPU 비용 가능). 페이지가 없으면 기존 horizon 경로를 유지한다. 실제 구면 geometry/depth 및 대기 boundary는 아직 reference sphere이므로 이 단계는 relief shading과 liquid material 가상화이지 지형 변위나 착륙 구현이 아니다. WebGL test는 기존 색상/LOD에 높이 및 네 액체 채널, 부모 fallback, dry fallback 검사를 추가한다.

## Metric 지형 패치 생성 기반

- terrain-mesh.ts는 기존 RGBA16F alpha relief를 GPU와 동일한 gutter/bilinear 좌표에서 읽고 body-fixed metric anchor + Float32 지역 위치 + outward Uint32 triangle indices로 변환한다. 지형 Worker는 선택적 mesh 요청을 통해 texture와 geometry 배열을 함께 transferable로 반환할 수 있다. 기본 page 요청에는 mesh 생성 비용이 없다.
- 동일 면·동일 LOD의 실제 지질 타일 경계 높이 및 metric mesh 위치 일치, 여섯 면의 winding/반경, 비정상 payload를 검사한다. 다른 LOD 및 cube seam의 crack stitching, world pose 연결, 실제 displacement draw, 대기 ground boundary와 통합 depth, collision/landing은 아직 미구현이다. 기존 행성 reference sphere draw를 교체하지 않는다.

## 선택적 변위 지형 draw

- terrainStreaming 및 terrainDisplacement를 모두 켠 장면에서 선택된 대기/링/해양 없는 고체 천체의 가까운 level 4 페이지를 64×64 segment metric patch로 생성한다. 동일 page upload 작업에서 geometry를 준비하고 수명/byte 예산을 page slot과 공유한다. 페이지 수요 밖의 패치는 그리지 않는다. 실제 surface shader와 standard clip depth를 사용하며 patch anchor는 body-fixed metres에서 현재 viewToBody의 역회전 및 Float64 camera-relative 변환 후 GPU에 전달한다.
- 기준 구면은 미준비 영역의 fallback으로 남는다. culling 및 지역 깊이 분할에는 최대 relief 반경을 보수적으로 반영한다. 이 첫 opt-in overlay는 아직 전 지표 coverage, LOD stitching, collision, relief-aware atmosphere 또는 displaced shadow caster를 구현하지 않는다. 인접 고해상도 타일 사이에는 기존 동일 LOD edge sampling을 사용하지만 coarse/fine 및 구면 fallback 경계에 단차가 생길 수 있다. 관측 UI와 대기 있는 행성의 기본 draw는 바뀌지 않는다.

## 지표 접촉 질의

- queryTerrainContact(bodyId,position,offsetMeters) 는 현재 활성 변위 패치의 실제 Float32 정점과 index triangle에 대한 body-fixed radial intersection을 반환한다. 현재 body 위치와 회전을 반영하며 결과는 body-fixed point/normal, signed radial altitude, system anchor + rotated metric offset 및 world normal을 포함한다. cube face grid를 이용해 인접 cell만 검사한다. 결과가 undefined인 경우 미준비/비활성 지형이며, 충돌 가능 여부를 추정하지 않는다. 아직 rigid-body sweep, 마찰, 착륙 제어 또는 물리 시간 동기화는 제공하지 않는다. 질의는 마지막 활성화된 render patch 집합을 사용하며 기준 구면을 충돌 메시로 취급하지 않는다.

- 실험적 변위 패치의 가장자리는 원래 surface triangles 뒤에 reference sphere 안쪽까지 이어지는 visual skirt를 추가한다. 동일 정점/높이 및 삼각형을 유지하고, skirt의 vertex/index payload를 GPU 예산에 포함한다. 접촉 질의는 최초 core triangles만 검사한다. 이 방식은 준비된 level 4 패치와 기준 구면 사이 노출된 단면을 가리는 1차 대응이며 실제 coarse/fine 지형 연속성, cube seam stitching 및 지질학적으로 정확한 경계 벽을 보장하지 않는다.

## 독립 물리 tick

- engine/physics/fixed-step.ts는 기본 120 Hz 고정 tick, 호출당 최대 8 step, 남은 elapsed backlog와 interpolation alpha를 제공한다. tick callback이 false이면 시간과 tick을 소비하지 않는다. 관측용 analytic simulation clock과 별개이며 아직 제품의 game loop에 연결하지 않는다. point-motion.ts는 metre/second 단위 semi-implicit Euler 및 주입된 point sweep 결과로 정지/미준비 상태를 처리한다. rigid-body, friction, thrust, time warp 및 rotating-frame force는 별도 과제다.

- sweepTerrainBodyFixed(bodyId,from,to) 는 마지막 active terrain patch 집합에서 body-fixed metres의 선분을 검사한다. 각 tile의 convex angular cone으로 segment coverage를 계산하고, 투영된 cell 범위의 실제 core triangle에 대해 inward ray/triangle intersection을 찾는다. skirt는 제외한다. 초기 관통은 fraction 0 contact로 처리한다. 첫 미상주 구간 이전의 hit만 확정하며, 전체 경로가 상주 타일로 덮여 있고 충돌이 없을 때만 clear를 반환한다. 나머지는 unavailable이다. 이 API는 정지된 body-fixed snapshot의 point CCD이며 구형/회전 강체, 행성 시간 변화, 마찰/접촉 manifold 및 landing controller는 아직 미구현이다.

## 관측 경로 정리

- 항성계 선택적 작업의 suspend는 실제 draw 이후 한 번만 실행하고, 중단 상태에서는 resource service가 이전 장면 수요를 재생성하지 않는다. 기본 관측에서는 비활성 terrain page/patch 정리와 displacement 전용 altitude 계산을 수행하지 않는다. 활성 장면의 task 우선순위, 제출 fence, 품질 제한은 유지한다.
- 지형 LOD planner는 각 tier에서 승급 가능한 후보만 정렬하며, service당 동일 resident snapshot을 재사용한다. trim이 필요하지 않을 때 victim 정렬을 생략한다. 기존 할당 알고리즘과 정확히 동일한 순서/target/byte 결과를 비교하는 회귀 테스트를 추가한다. 성능 측정이나 품질 변경은 없다.

- 대기 transport cache key는 bake shader에 등장하지 않는 solid surface map/액체/thermal/horizon 입력을 제외한다. gas deck terrain, weather, optical LUT, geometry는 종전대로 비교한다. 지형 업그레이드와 horizon 완성만으로 transport를 다시 bake하지 않으며, GLSL에 해당 이름이 새로 등장하면 테스트가 실패해 cache 의존성을 재검토하도록 한다.

- 대기 transport bake에서는 최종 합성용 eclipse/ring/cloudColumn 함수를 컴파일하지 않으며 projection/viewport/occlusion uniform을 bake key에서 제외한다. orthographic atlas는 자체 parallel ray를 생성하므로 centerInView/bodyRadius에 독립적이다. 고체·layer 0·diffuse aurora 없음으로 정확히 분류된 bake만 body rotation/weather 입력을 제외한다. gas/동적 media, 광원 방향/광량, LUT 내용 revision, atlas grid 및 frame은 계속 비교한다. 샘플/적분 방식은 그대로다.
