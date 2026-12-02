export function MapGestureHelp({ approachPlanets = false }: { approachPlanets?: boolean }) {
  return (
    <>
      <span className="map-mouse-help">드래그로 회전 · Shift 드래그로 위치 조절 · 스크롤로 확대</span>
      <span className="map-touch-help">손가락 하나로 회전 · 두 손가락으로 위치 조절·확대</span>
      {approachPlanets && <>
        <span className="map-mouse-help"> · 행성 위에서 확대하면 접근 · Shift+스크롤로 미세 조절</span>
        <span className="map-touch-help"> · 행성을 두 손가락 사이에 두고 확대하면 접근</span>
      </>}
    </>
  );
}
