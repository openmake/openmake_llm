import { z } from "zod";

// 웹 스키마는 이 모듈에서 z를 가져온다. 의존 모듈인 이 파일의 설정이 먼저 실행되어
// 모듈 최상위에서 생성하는 객체 스키마도 Zod의 eval 지원 탐지와 JIT를 건너뛴다.
if (typeof window !== "undefined") z.config({ jitless: true });

export { z };
