"use client";

/** 이 경로의 오류 화면. 오류의 글은 그리지도 남기지도 않는다. 글을 내주는 것까지 깨졌을 수 있어 두 말을 함께 적는다 */
export default function RemoteError() {
  return (
    <div className="omk-remote">
      <main className="big">
        <h1>화면을 그리지 못했습니다 · This page couldn&apos;t be drawn</h1>
        <button type="button" className="btn pri" onClick={() => location.reload()}>다시 열기 · Open again</button>
      </main>
    </div>
  );
}
