# Changelog

## [1.247.0](https://github.com/openmake/openmake_llm/compare/v1.246.0...v1.247.0) (2027-01-02)


### ✨ 기능

* **mcp:** 도구 목록이 명령 인자에 쓸 수 없는 글자를 미리 알린다 ([a5b2e94](https://github.com/openmake/openmake_llm/commit/a5b2e94dacbdd71eb11944511a552c683602f1d2))
* **mcp:** 도구 목록이 명령 인자에 쓸 수 없는 글자를 미리 알린다 ([7f73ec0](https://github.com/openmake/openmake_llm/commit/7f73ec088072f2dad805adcf25447cb4ec930a43))


### 🐛 버그 수정

* **mcp:** 도구 호출의 재시도가 그사이 해제한 서버를 다시 띄우지 않는다 ([6c91114](https://github.com/openmake/openmake_llm/commit/6c911143f79e9cdf234242240fce69c0386c5935))
* **mcp:** 도구 호출이 서버 시작을 기다리는 시간에도 제한과 중지가 닿는다 ([78b0231](https://github.com/openmake/openmake_llm/commit/78b0231b55281e17f166bbed9c91f88a7f578424))
* **mcp:** 도구 호출이 서버 시작을 기다리는 시간에도 제한과 중지가 닿는다 ([b530da3](https://github.com/openmake/openmake_llm/commit/b530da36448740b71a488b976399619728220ebd))
* **mcp:** 막는 글자 안내를 고정 문구로 하고 검사가 보는 자리를 모두 따라간다 ([da72d18](https://github.com/openmake/openmake_llm/commit/da72d18964e966f8e77d3586d3e8d886d61d798f))
* **mcp:** 막는 글자 안내를 붙일 때 스키마를 훑는 양을 목록 하나로 제한한다 ([dec75ce](https://github.com/openmake/openmake_llm/commit/dec75ce4ce5602e2747f5673f8464dd26f3d4d42))
* **mcp:** 목록의 JSON 이 한도보다 길면 스키마를 훑지 않고 조건을 단 안내를 붙인다 ([7db65fd](https://github.com/openmake/openmake_llm/commit/7db65fdd1af89975c85b10cd48fc91a5625b8301))
* **mcp:** 연결이 끊긴 도구 호출은 다시 불러도 되는 때에만 자동으로 재시도한다 ([8f0a935](https://github.com/openmake/openmake_llm/commit/8f0a93582393f6230086ba406782e56107606ad5))

## [1.246.0](https://github.com/openmake/openmake_llm/compare/v1.245.0...v1.246.0) (2027-01-02)


### ✨ 기능

* **ops:** 올리기 전 백업을 최근 5개만 남긴다 ([cea607f](https://github.com/openmake/openmake_llm/commit/cea607f7ea4d297ced2ddfa078fccd39a4c698a2))
* **ops:** 올리기 전 백업을 최근 5개만 남긴다 ([e5f2bd6](https://github.com/openmake/openmake_llm/commit/e5f2bd6eadd6147a42ca758d305794ddddd7d5f2))


### 🐛 버그 수정

* **ops:** 밖으로 옮긴 백업 폴더는 정리할 때도 기간만 쓰고, 제어 문자가 든 폴더는 받지 않는다 ([e28690e](https://github.com/openmake/openmake_llm/commit/e28690e25b6f0353d705a74169f3981f7902e093))
* **ops:** 상대 경로의 백업 폴더를 CDPATH 와 상관없이 설치 폴더에서 푼다 ([aafda60](https://github.com/openmake/openmake_llm/commit/aafda60319234b5258c37f223d24e1e8a930ce2a))
* **ops:** 올리기 전 백업을 파일 이름으로 구분하고 정리를 모두 올리기 뒤로 옮긴다 ([e2f2f01](https://github.com/openmake/openmake_llm/commit/e2f2f01d1b29dbfe1e9271046691596bd2047f51))

## [1.245.0](https://github.com/openmake/openmake_llm/compare/v1.244.0...v1.245.0) (2027-01-02)


### ✨ 기능

* **mcp:** 오래 걸리는 MCP 서버 연결을 단계와 함께 끝까지 따라간다 ([d849491](https://github.com/openmake/openmake_llm/commit/d849491df3b9b5b35e1e834bf409afccc8f33ee8))
* **mcp:** 오래 걸리는 MCP 서버 연결을 단계와 함께 끝까지 따라간다 ([e5c8b92](https://github.com/openmake/openmake_llm/commit/e5c8b92ca3d94a3d6273094f7736f61b66270f97))


### 🐛 버그 수정

* **mcp:** 모든 연결 요청이 첫 조회 전의 해제 번호를 넘긴다 ([e57dee2](https://github.com/openmake/openmake_llm/commit/e57dee22bb40b5d0b2f945ed8dd8b57ebb754bf5))
* **mcp:** 사용자 서버의 연결 실패 글은 그 소유자에게도 보인다 ([6461be7](https://github.com/openmake/openmake_llm/commit/6461be7152c9362351332d7e99791c1a0f1f1534))
* **mcp:** 서버 해제가 그 뒤에 시작한 새 연결을 멈추지 않는다 ([f691339](https://github.com/openmake/openmake_llm/commit/f691339b7dd6d4da3b192207696c75e05a5ce0fa))
* **mcp:** 연결 정리는 처음 정한 연결만 닫는다 ([25d069f](https://github.com/openmake/openmake_llm/commit/25d069f1db9db2415171253e310706187ca4b036))
* **mcp:** 해제한 서버의 시작은 조회 중이어도 멈춘다 ([bdcb30b](https://github.com/openmake/openmake_llm/commit/bdcb30b1ea071e969ddaf1443ec4c4a50aad3219))
* **mcp:** 해제한 전역 서버의 시작을 멈추고 연결 실패는 원인 코드로 알린다 ([9b78032](https://github.com/openmake/openmake_llm/commit/9b78032164e430f7679fafaafe44e423c907da13))


### ♻️ 리팩터링

* **mcp:** 연결 진행 응답이 연결 상태 타입을 registry 에서 가져온다 ([a54fa0f](https://github.com/openmake/openmake_llm/commit/a54fa0f9d916c17d61caaba66a0f51edd6390a0b))

## [1.244.0](https://github.com/openmake/openmake_llm/compare/v1.243.8...v1.244.0) (2027-01-02)


### ✨ 기능

* **chat:** 모델이 보이는 글 없이 만드는 동안 무엇을 만드는 중인지 보인다 ([1d62247](https://github.com/openmake/openmake_llm/commit/1d622472a75aa2e9f9eb7b1a7e46bfea50238366))
* **chat:** 모델이 보이는 글 없이 만드는 동안 무엇을 만드는 중인지 보인다 ([2a65560](https://github.com/openmake/openmake_llm/commit/2a6556017015fef754fe7bab9baefdcc1309c0da))


### 🐛 버그 수정

* **chat:** 진행 알림을 보내지 못해도 답을 잇고, 다시 이어받을 때 지난 진행 알림을 재생하지 않는다 ([11fd412](https://github.com/openmake/openmake_llm/commit/11fd412dd572f488a88d487553449bd02e8e3404))

## [1.243.8](https://github.com/openmake/openmake_llm/compare/v1.243.7...v1.243.8) (2027-01-02)


### 🐛 버그 수정

* **chat:** 길이로 끝난 답은 쓰다 만 산출물과 코드 블록을 닫고 까닭을 알린다 ([2a9e7a3](https://github.com/openmake/openmake_llm/commit/2a9e7a3c70501136486127d3f5b652559c1ede87))
* **chat:** 길이로 끝난 빈 턴도 필수 도구 규칙을 따른다 ([167d1d3](https://github.com/openmake/openmake_llm/commit/167d1d3e135d064fb84a9c60e25bd5de191cd322))
* **llm:** 모델 호출 하나에 출력 길이와 시간의 상한을 둔다 ([aab11b6](https://github.com/openmake/openmake_llm/commit/aab11b6c1defc649ce1cd2b7258dcfb8b5d707fc))
* **llm:** 모든 모델 호출에 출력 길이와 시간의 상한을 둔다 ([316291d](https://github.com/openmake/openmake_llm/commit/316291d62d1ef55a6409e1f1755e5bcae4bf5840))
* **llm:** 문맥에 남은 자리가 작아도 출력 상한을 줄여서 보낸다 ([85b4872](https://github.com/openmake/openmake_llm/commit/85b48724b7e7aa446249d224874ecbf75ed399a9))
* **llm:** 완료가 확인된 도구 호출만 쓰고 남은 문맥보다 큰 출력을 청하지 않는다 ([3c4ce6f](https://github.com/openmake/openmake_llm/commit/3c4ce6fda729f7bc09794b2f9bc8e8bb63ca39af))
* **llm:** 출력 상한을 요청에 늘 싣고 길이로 끝난 답을 한 가지로 다룬다 ([3a2c039](https://github.com/openmake/openmake_llm/commit/3a2c03966a0eb2dcb502b60227ae34dfd745987d))

## [1.243.7](https://github.com/openmake/openmake_llm/compare/v1.243.6...v1.243.7) (2027-01-02)


### 🐛 버그 수정

* **chat:** 끊긴 답은 추론 태그가 없을 때만 본문을 저장한다 ([ff66c15](https://github.com/openmake/openmake_llm/commit/ff66c157c3de441ed026b96d80c1ab4c91e2719f))
* **chat:** 끊긴 답은 추론 태그를 가르고 확인된 본문만 저장한다 ([2f0aaa1](https://github.com/openmake/openmake_llm/commit/2f0aaa175d54d1b68a671929bb7f7b363b9b68e0))
* **chat:** 끊긴 답은 추론의 흔적이 없던 턴만 본문을 저장한다 ([f1b11f3](https://github.com/openmake/openmake_llm/commit/f1b11f3e19903b72429ec6c3eaf268490dadf95a))
* **chat:** 끊긴 답의 추론 태그를 마크다운 코드 밖에서만 가른다 ([b2dfc60](https://github.com/openmake/openmake_llm/commit/b2dfc6096851caa4f6106e7ae99fcefcea7966c3))
* **chat:** 끊긴 턴이 대화에 중단됨으로 남는다 ([4f06a6b](https://github.com/openmake/openmake_llm/commit/4f06a6b2530e75b6d4badef6bcd1fece534a3a38))
* **chat:** 끝나기 전에 끊긴 답의 추론을 본문으로 쓰지 않는다 ([5d645aa](https://github.com/openmake/openmake_llm/commit/5d645aa702aad5aab0250ddd28e99ed88554a6ea))
* **chat:** 모델이 조용해 끊긴 답을 중단된 답으로 저장한다 ([99faabe](https://github.com/openmake/openmake_llm/commit/99faabe9184df3c32f499a1d79379dca6b97fc2e))
* **chat:** 추론하지 않는 모델의 끊긴 답은 받은 글을 본문으로 남긴다 ([dbe4375](https://github.com/openmake/openmake_llm/commit/dbe437500a9fd85c11d69e2b402af9196642f02a))

## [1.243.6](https://github.com/openmake/openmake_llm/compare/v1.243.5...v1.243.6) (2027-01-02)


### 🐛 버그 수정

* **chat:** 답을 만드는 동안에는 접속 토큰이 만료돼도 연결을 닫지 않는다 ([692c173](https://github.com/openmake/openmake_llm/commit/692c1734bc6b556efd64eb433cbd689e80270b56))
* **chat:** 만드는 중인 답이 연결이 끝나는 여러 경우에도 이어지거나 남는다 ([f28457b](https://github.com/openmake/openmake_llm/commit/f28457beb01a7f71d1fd85093c25e46aa2c2c12e))
* **chat:** 만드는 중인 답이 연결이 끝나는 여러 경우에도 이어지거나 남는다 ([4d4986c](https://github.com/openmake/openmake_llm/commit/4d4986cff8d9e8ca4d9f976e5cdfdb99fed3b678))
* **chat:** 만료된 연결에는 만들던 답만 보낸다 ([4c79736](https://github.com/openmake/openmake_llm/commit/4c797367332839711d3186103ee4b99fd0ee6b71))
* **chat:** 접속 토큰이 만료되면 갱신한 뒤에만 이어받고, 서버가 꺼질 때 새 답을 받지 않는다 ([5851974](https://github.com/openmake/openmake_llm/commit/5851974d54404cde01c4a4a7039a0a06bec45393))
* **web:** 접속을 갱신하는 동안 새 질문을 받지 않고, 떠난 대화의 답은 이어받지 않는다 ([8a582d3](https://github.com/openmake/openmake_llm/commit/8a582d33c9b24230680d99518fc8e8acd101e9bb))


### ♻️ 리팩터링

* **sockets:** 접속 토큰의 만료 처리를 제 파일로 옮긴다 ([e240d3b](https://github.com/openmake/openmake_llm/commit/e240d3b9acbf6b745890d01ab2ec2f7f3de78543))

## [1.243.5](https://github.com/openmake/openmake_llm/compare/v1.243.4...v1.243.5) (2027-01-02)


### 🐛 버그 수정

* **api:** 내부 모델을 바로 부르는 API 가 모델이 조용하면 시한에 끝난다 ([d709e9c](https://github.com/openmake/openmake_llm/commit/d709e9c4eba06d2aeab29be3b4a3e2f55bff7918))
* **api:** 내부 모델을 바로 부르는 API 가 모델이 조용하면 시한에 끝난다 ([8b3ef63](https://github.com/openmake/openmake_llm/commit/8b3ef634d7129bdcb9804304344024120d8fe648))
* **chat:** 내부 모델이 답하다 조용해지면 시한에 끝낸다 ([a483d9a](https://github.com/openmake/openmake_llm/commit/a483d9a0ced2e914ac7facf294a8bca93d93cdfa))
* **chat:** 내부 모델이 답하다 조용해지면 시한에 끝낸다 ([dc1d995](https://github.com/openmake/openmake_llm/commit/dc1d995375a10c5b3ebd9ae3c5058b0676894aca))
* **discussion:** 멈춘 토론은 다시 부르기와 정리로 넘어가지 않는다 ([e556fbd](https://github.com/openmake/openmake_llm/commit/e556fbd291248578d74437966d6e73cc1f2e30b2))
* **discussion:** 토론이 조용한 모델을 시한에 끊고 중지를 모델 요청까지 보낸다 ([a35a53b](https://github.com/openmake/openmake_llm/commit/a35a53b25945d771e336746ce13b8233297a4925))
* **discussion:** 토론이 조용한 모델을 시한에 끊고 중지를 모델 요청까지 보낸다 ([bdcd900](https://github.com/openmake/openmake_llm/commit/bdcd90024116da24b63b1ca8a92d3d81c20229c5))

## [1.243.4](https://github.com/openmake/openmake_llm/compare/v1.243.3...v1.243.4) (2027-01-02)


### 🐛 버그 수정

* **mcp:** 설치 컨테이너가 없어졌는지 조회할 수 없으면 시작을 미룬다 ([0118e66](https://github.com/openmake/openmake_llm/commit/0118e660aa5f8490ecf502a15f2c790fd6e241f7))
* **mcp:** 설치 컨테이너가 없어졌는지 조회할 수 없으면 시작을 미룬다 ([7fd396d](https://github.com/openmake/openmake_llm/commit/7fd396d41bfb0f575047a9e00f828a204626bc6c))

## [1.243.3](https://github.com/openmake/openmake_llm/compare/v1.243.2...v1.243.3) (2027-01-02)


### 🐛 버그 수정

* **mcp:** 깨진 npx 캐시를 치운 뒤의 재설치를 상한을 올려 마친다 ([f6f46e1](https://github.com/openmake/openmake_llm/commit/f6f46e1f3a52ce3f4ad56704ace5e349c06b5d16))
* **mcp:** 깨진 npx 캐시를 치운 뒤의 재설치만 상한을 올려 마친다 ([77099c8](https://github.com/openmake/openmake_llm/commit/77099c888510bf2e1570e134914109788afa9bb6))
* **mcp:** 설치 컨테이너가 사라진 것을 확인하고, 기다리는 시작은 바로 멈춘다 ([7ce0ac6](https://github.com/openmake/openmake_llm/commit/7ce0ac6b44fd4827f87ee66aac02025c0aecc5e4))
* **mcp:** 설치가 끊긴 것이 확인된 npx 서버만 설치를 마쳐 준다 ([4d14d6a](https://github.com/openmake/openmake_llm/commit/4d14d6abdd20cf16da8227d503491820255559e5))
* **mcp:** 설치하다 메모리 상한에 걸린 서버를 스스로 다시 띄운다 ([aa077c6](https://github.com/openmake/openmake_llm/commit/aa077c6957b60fc2b0bc4e36ac881102ffba4591))
* **mcp:** 설치하며 띄운 컨테이너는 없어진 것을 확인할 때까지 기억한다 ([adfce6e](https://github.com/openmake/openmake_llm/commit/adfce6ea863387ba41fb8688a1d659d7feae634f))
* **mcp:** 시작마다 컨테이너를 구별해, 실패한 시작의 것만 없애고 설치를 마친다 ([76f7c8b](https://github.com/openmake/openmake_llm/commit/76f7c8bf6af521278c0833e483a29a8f2b8e24c9))

## [1.243.2](https://github.com/openmake/openmake_llm/compare/v1.243.1...v1.243.2) (2027-01-02)


### 🐛 버그 수정

* **mcp:** agentic-flow 가 설치본을 그대로 쓰게 하고 검토 지적을 고친다 ([aa14fc3](https://github.com/openmake/openmake_llm/commit/aa14fc3f0a5ece9794813f9d43ee73d7bd67419b))
* **mcp:** agentic-flow 설치본 연결과 메모리 상한의 경계 입력을 고친다 ([fb86faa](https://github.com/openmake/openmake_llm/commit/fb86faab89e8e42105d380440d2eca92d0e6069b))
* **mcp:** 도구가 많은 서버도 모든 도구와 필수 인자가 모델에 보이게 한다 ([18285ab](https://github.com/openmake/openmake_llm/commit/18285abe22cb2d7709745d1d44e620d1a4e6c3e4))
* **mcp:** 뜻이 확실한 npx 옵션만 있을 때 agentic-flow 서버로 본다 ([6778c6a](https://github.com/openmake/openmake_llm/commit/6778c6aeeccb87e33f011bbe672723aeb1e8d2d5))
* **mcp:** 설치본 명령은 띄울 때마다 새 임시 폴더에 잇고, npx 의 -p= 표기도 패키지로 읽는다 ([7bd1918](https://github.com/openmake/openmake_llm/commit/7bd19185264c49d975751b71878b2ad1f3640e3c))
* **mcp:** 설치본 명령은 전용 폴더에 잇고, 상세 조회는 호출과 같은 도구를 가리킨다 ([31bdfd6](https://github.com/openmake/openmake_llm/commit/31bdfd645873fd57165545e3eaefa62658939f12))

## [1.243.1](https://github.com/openmake/openmake_llm/compare/v1.243.0...v1.243.1) (2027-01-02)


### 🐛 버그 수정

* **llm:** 상류에 닿지 못한 호출은 끊은 호출로 적지 않는다 ([bba4123](https://github.com/openmake/openmake_llm/commit/bba41232f28a530c6d58edd36c5d27f77193a60e))
* **llm:** 상류에 닿지 못한 호출은 끊은 호출로 적지 않는다 ([e2cc5b8](https://github.com/openmake/openmake_llm/commit/e2cc5b86bbb9becfb07c91b746a9a5082bc503d7))

## [1.243.0](https://github.com/openmake/openmake_llm/compare/v1.242.2...v1.243.0) (2027-01-02)


### ✨ 기능

* **quota:** 사용자 토큰 한도는 기본으로 두지 않고 관리자가 켠다 ([e66eeef](https://github.com/openmake/openmake_llm/commit/e66eeef73ee4b23c48d7ee64142510001ee29dc2))


### 🐛 버그 수정

* **v1:** 도구 대화의 질문 저장을 저장된 행으로 판단하고 생성 설정의 형식을 확인한다 ([d48aa44](https://github.com/openmake/openmake_llm/commit/d48aa4445bce93d25a0f141be2201f192aaae4a2))
* **v1:** 도구가 든 채팅 완성 요청은 기본 모드에서도 대화를 온전히 모델에 넘긴다 ([f32d44a](https://github.com/openmake/openmake_llm/commit/f32d44a98f760aab6fe09b3d072a96f50935b8ae))
* **v1:** 서버가 내준 도구 호출에 답한 요청만 질문 저장을 건너뛴다 ([981ce1c](https://github.com/openmake/openmake_llm/commit/981ce1c798b035be28882947af7bc2d5a235344a))
* **v1:** 호출이 같은 답이 한꺼번에 와도 답마다 한 행을 남긴다 ([ef3d193](https://github.com/openmake/openmake_llm/commit/ef3d193682440d9c50526e561110560324c40dc3))

## [1.242.2](https://github.com/openmake/openmake_llm/compare/v1.242.1...v1.242.2) (2027-01-01)


### 🐛 버그 수정

* **llm:** 끊은 호출은 중단으로 적고 모델 상태 판정에서 모두 뺀다 ([43453ce](https://github.com/openmake/openmake_llm/commit/43453ce4adb157ec690efcbe1f9ab89d28cd7ddc))
* **llm:** 답을 받지 못한 호출도 수치 표에 한 줄 남긴다 ([ff81f07](https://github.com/openmake/openmake_llm/commit/ff81f07d3924a20088efa7638aa7cc88696a0c00))
* **openai-compat:** 끝났거나 끊긴 스트림 응답에는 아무것도 쓰지 않는다 ([a6d4dfe](https://github.com/openmake/openmake_llm/commit/a6d4dfe9f77e17862965e766557433b552db80c7))
* **routing:** 모델의 상태는 답을 받은 호출과 모델 서버의 탓인 오류로만 판정한다 ([8e04590](https://github.com/openmake/openmake_llm/commit/8e04590194f893629937127fbac85b826a8c1952))

## [1.242.1](https://github.com/openmake/openmake_llm/compare/v1.242.0...v1.242.1) (2027-01-01)


### 🐛 버그 수정

* **openai-compat:** 스트림이 조용한 동안 SSE 주석 줄을 보낸다 ([f98e6e9](https://github.com/openmake/openmake_llm/commit/f98e6e9bba27699defdafb8a080b1f4906963d37))

## [1.242.0](https://github.com/openmake/openmake_llm/compare/v1.241.2...v1.242.0) (2027-01-01)


### ✨ 기능

* **web:** 폰 화면은 정말 보인 물음만 그렸다고 하고, 잠기면 앞 물음을 놓는다 ([69b2886](https://github.com/openmake/openmake_llm/commit/69b2886a1c0bc3dffb2fff2e59683c10ca8b5d18))
* **web:** 폰 화면의 글을 일본어·중국어·독일어로도 둔다 ([a6f8e05](https://github.com/openmake/openmake_llm/commit/a6f8e05ce91a699f7862cf780b08d18325016092))
* **web:** 폰에서 PC 의 OpenMake Code 를 보고 답하는 화면을 둔다 ([c0bc3bf](https://github.com/openmake/openmake_llm/commit/c0bc3bfa4608d2b5897312ebfa78c76f3ab29ead))
* **web:** 폰이 PC 의 새 방을 3초마다 다시 찾는다 ([5cb4551](https://github.com/openmake/openmake_llm/commit/5cb45519cd0cf830ee2e1747188d9a0ced5c9b4f))


### 🐛 버그 수정

* **remote:** PC 에서만 답하는 번호로 온 물음은 다음 목록이 맞을 때까지 쥐고, 단추는 누른 물음에만 답한다 ([0cf0516](https://github.com/openmake/openmake_llm/commit/0cf05168d930d8436dff480f6213ed749e0de5de))
* **remote:** 좁은 폭에서 큰 안내의 단추 옆 여백을 줄인다 ([2a869f3](https://github.com/openmake/openmake_llm/commit/2a869f3c93bfa25d6212b4f2d944e99bf9d22a19))
* **remote:** 폰 화면을 크게 키우거나 눕혀도 넘치지 않고, 흐린 글의 대비를 4.5 이상으로 한다 ([edf4326](https://github.com/openmake/openmake_llm/commit/edf43267eab1fe5879799da7f709be5c5d59a204))
* **remote:** 폰 화면의 글을 PC 앱의 말과 실제 동작에 맞춘다 ([50fd0c8](https://github.com/openmake/openmake_llm/commit/50fd0c836e92812378efe19707cde113cf25187f))
* **remote:** 폰 화면의 머리말은 proxy 가 `/remote` 에만 붙이고, 샌드박스가 켜진 명령만 허락을 받는다 ([57e8ca9](https://github.com/openmake/openmake_llm/commit/57e8ca9429a617a5bb9a756ad22ea6dee4c21849))
* **remote:** 폰 화면의 정책을 /remote 하나에만 붙이고 어긋난 물음 목록은 받지 않는다 ([75f7033](https://github.com/openmake/openmake_llm/commit/75f7033eb586ba1f0e4cddd17074d16bf901545d))
* **remote:** 폰 화면의 폴더 이름을 줄을 바꿔 모두 보인다 ([bfbcb6d](https://github.com/openmake/openmake_llm/commit/bfbcb6d42fe7c4755669bf00ae59047fa6666f4b))
* **remote:** 폰 화면의 표는 서버가 뜰 때 정한 값으로만 통한다 ([7bbb1da](https://github.com/openmake/openmake_llm/commit/7bbb1daed936de50b9b1e6ac6f06a828398fdf77))
* **remote:** 폰 화면이 기다린 뒤에도 그 연결과 그 물음인지 다시 본다 ([d68fe73](https://github.com/openmake/openmake_llm/commit/d68fe73184b130474e6e97af0add94cf2adc479a))
* **remote:** 폰 화면이 보내는 순간까지 보인 물음만 그렸다고 알린다 ([e56a89e](https://github.com/openmake/openmake_llm/commit/e56a89e38fbe6ba0e163f666f77a25f8acc8f4ae))
* **remote:** 화면의 물음은 답할 수 있는 동안 자리를 지킨다 ([290774e](https://github.com/openmake/openmake_llm/commit/290774e95b4b6e76bbc4cc9d8aaf6b9e4f48ef93))

## [1.241.2](https://github.com/openmake/openmake_llm/compare/v1.241.1...v1.241.2) (2027-01-01)


### 🐛 버그 수정

* **installer:** .env 를 바꿔 쓰다 멈춰도 원본을 두고 임시 파일을 지운다 ([4c728d5](https://github.com/openmake/openmake_llm/commit/4c728d552b9a3cfd9c39e62d017db00a804112f1))
* **installer:** .env 의 값을 다른 명령에 넘기지 않고 셸 안에서 바꾼다 ([eca5bfe](https://github.com/openmake/openmake_llm/commit/eca5bfe2b4bc1cd50d3ec96fc0192255c9379317))
* **installer:** 만든 키의 길이와 글자를 확인한 뒤에만 적는다 ([4c9edfb](https://github.com/openmake/openmake_llm/commit/4c9edfb05aefea5142ca23cf1df3e326a532a209))
* **omk:** openssl 이 없을 때 비밀을 정한 만큼만 읽어 만든다 ([ab2ed9f](https://github.com/openmake/openmake_llm/commit/ab2ed9fa228779c5254ef02d3fbf8f8470dfdfbb))

## [1.241.1](https://github.com/openmake/openmake_llm/compare/v1.241.0...v1.241.1) (2027-01-01)


### 🐛 버그 수정

* **remote-relay:** 받은 폰만 횟수로 세고 닫히는 소켓의 한도를 닫을 때 맞춘다 ([797135c](https://github.com/openmake/openmake_llm/commit/797135c43bdc68b8ff51c969ac48a98ba9768744))

## [1.241.0](https://github.com/openmake/openmake_llm/compare/v1.240.1...v1.241.0) (2027-01-01)


### ✨ 기능

* **api:** 원격 중계의 폰 연결과 주소 기록에 전체 상한을 둔다 ([c2fc40e](https://github.com/openmake/openmake_llm/commit/c2fc40e9b24a6b9375509b0469de4acdcc543dba))
* **remote-relay:** 가득 찼을 때 새 연결을 거절하고, 도는 기록도 상한에 넣는다 ([8e69f33](https://github.com/openmake/openmake_llm/commit/8e69f3304cd63526e06d7928560e39f9763ddf3f))
* **remote-relay:** 폰이 붙는 수를 IPv6 의 /48 로도 센다 ([50833cf](https://github.com/openmake/openmake_llm/commit/50833cf5e8a61c809b1c8f9ae13b3bbf71689131))


### 🐛 버그 수정

* **remote-relay:** 중계가 REST 와 같은 규칙으로 접속 주소를 정한다 ([970e1d8](https://github.com/openmake/openmake_llm/commit/970e1d8bf64a1088d6fee7ceb8b59efa756b906f))
* **remote-relay:** 키의 만료를 묶음마다 보고, 닫히는 중인 PC 소켓에 상한을 둔다 ([4294780](https://github.com/openmake/openmake_llm/commit/429478083333b3918dc66dc7bca7ccda301d8581))

## [1.240.1](https://github.com/openmake/openmake_llm/compare/v1.240.0...v1.240.1) (2027-01-01)


### 🐛 버그 수정

* **installer:** 명령의 결과를 다 받은 뒤에 찾는다 ([2d7c518](https://github.com/openmake/openmake_llm/commit/2d7c51805bdcd3836ac7ac111829e6b0eae61c3c))

## [1.240.0](https://github.com/openmake/openmake_llm/compare/v1.239.0...v1.240.0) (2027-01-01)


### ✨ 기능

* **remote:** 폰의 브라우저가 PC 와 맺는 길을 라이브러리로 둔다 ([cf89caf](https://github.com/openmake/openmake_llm/commit/cf89caf11ba2d9b082c930484228b29397aa1593))
* **web:** 원격 핵심이 메시지의 차례를 지키고 PC 와 같은 JSON 만 읽는다 ([d774061](https://github.com/openmake/openmake_llm/commit/d7740614e79aecb314e006fd911e22a12b3688f9))
* **web:** 폰의 원격 핵심이 먼저 줄에 서고, 보낼 JSON 은 글로만 받는다 ([434ad1c](https://github.com/openmake/openmake_llm/commit/434ad1c87ce394b4a836f23a926a85ea14e8dd90))
* **web:** 폰의 원격 핵심이 밖에서 받은 값의 길이와 범위를 스스로 본다 ([5a061c9](https://github.com/openmake/openmake_llm/commit/5a061c930196c29366bace6f1e0e6f92f98154a9))
* **web:** 폰의 원격 핵심이 받고 보내는 것을 한 줄로 세우고 신원의 꼴을 본다 ([00d768f](https://github.com/openmake/openmake_llm/commit/00d768f32a235d8e00d39051800a445832b4b126))
* **web:** 폰의 원격 핵심이 부를 때의 값만 쓰고 비밀을 한 곳에서 거둔다 ([1b05e32](https://github.com/openmake/openmake_llm/commit/1b05e327870d8623c6591d71c63d9eed27507187))

## [1.239.0](https://github.com/openmake/openmake_llm/compare/v1.238.2...v1.239.0) (2027-01-01)


### ✨ 기능

* **api:** 원격 중계의 붙기를 좁히고 기다리는 연결에 한도를 둔다 ([56e9ce0](https://github.com/openmake/openmake_llm/commit/56e9ce069ccae8a6cb3878c32c0680674d4c0225))
* **api:** 원격 중계의 키 확인에 상한을 두고 기록할 것을 정한다 ([a5c26e7](https://github.com/openmake/openmake_llm/commit/a5c26e7b575bc94a91d67445a5be25bb2c5e4c12))
* **remote:** PC 와 폰 사이의 잠긴 묶음을 나르는 중계를 둔다 ([8f2b27b](https://github.com/openmake/openmake_llm/commit/8f2b27bc9534ad3220952be5571c3da15f1d345c))

## [1.238.2](https://github.com/openmake/openmake_llm/compare/v1.238.1...v1.238.2) (2026-12-31)


### 🐛 버그 수정

* **skills:** 내보내기와 게시가 스킬의 실제 판과 도구 사용 규칙을 쓴다 ([aafccff](https://github.com/openmake/openmake_llm/commit/aafccff92c034efb724a73d24a5ba7e703db9d99))
* **skills:** 내보내기와 게시가 스킬의 실제 판과 도구 사용 규칙을 쓴다 ([011f7a6](https://github.com/openmake/openmake_llm/commit/011f7a6cacc3a8a3146e130318e69036ccb4b7e1))

## [1.238.1](https://github.com/openmake/openmake_llm/compare/v1.238.0...v1.238.1) (2026-12-31)


### 🐛 버그 수정

* **agent:** keep recent handoff evidence and avoid redundant context scans ([410fb94](https://github.com/openmake/openmake_llm/commit/410fb94f348d7e67512976a46f8f1b560ea90ca8))
* **skills:** 가로줄로 시작하는 본문을 지키고 목록을 실행 때의 읽기에 맞춰 쓴다 ([52a644d](https://github.com/openmake/openmake_llm/commit/52a644d47b01588f23dbc838904f45a6a4686cee))
* **skills:** 내보내기와 게시가 다시 읽을 수 있는 머리말을 쓴다 ([2ba4793](https://github.com/openmake/openmake_llm/commit/2ba4793fb0785cd0c9397f0303d1623ba2a25f68))
* **skills:** 옛 머리말을 떼는 판단을 설치의 읽기와 같게 한다 ([b542cb4](https://github.com/openmake/openmake_llm/commit/b542cb4883910cbea8366727b75d7cf2d0665e34))
* **skills:** 줄 끝이 바뀐 본문에서도 맨 앞의 설치 안내를 뗀다 ([50a16d0](https://github.com/openmake/openmake_llm/commit/50a16d04209587307980a220790bd83aaede00f7))

## [1.238.0](https://github.com/openmake/openmake_llm/compare/v1.237.0...v1.238.0) (2026-12-31)


### ✨ 기능

* **approval:** 작업 승인 기록에 대상 서버를 남기고, 이어받기는 서버까지 같을 때만 한다 ([9ee61c5](https://github.com/openmake/openmake_llm/commit/9ee61c5d87eeb927d95ec0a4fb550af257de4c90))
* **egress:** 내부 전용 작업·채팅에서는 시작 훅이 사용자 MCP 서버를 띄우지 않는다 ([69b6438](https://github.com/openmake/openmake_llm/commit/69b64387271e93e94bf8fe7d665769eb439ddfcf))
* **mcp:** 승인 때 서버를 정하지 못한 외부 호출은 실행할 때 서버 하나를 정해 그리로만 보낸다 ([eeaf7b8](https://github.com/openmake/openmake_llm/commit/eeaf7b808a015018e0ac8ecf7e85a2c45145c5a5))


### 🐛 버그 수정

* **agent-task:** 실행 소유권을 넘긴 작업도 이 프로세스가 잡은 사용자 MCP 풀 참조를 놓는다 ([373f8bf](https://github.com/openmake/openmake_llm/commit/373f8bf93875f600ce151d7a3e7137bcd1019668))
* **approval:** 다른 서버의 결정은 새로 물을 때에만 닫고, 되돌리기는 대기 중인 요청도 닫는다 ([1d252c1](https://github.com/openmake/openmake_llm/commit/1d252c1e41b759d1af715247a900eb8cb820533b))
* **approval:** 다른 서버의 승인 닫기와 새 요청 넣기를 한 트랜잭션으로 한다 ([2207343](https://github.com/openmake/openmake_llm/commit/220734357beacdcd9a608a4acafcee19083e4349))
* **approval:** 대상 서버가 달라 다시 묻는 호출은 앞 결정을 닫고 묻는다 ([bc16f65](https://github.com/openmake/openmake_llm/commit/bc16f651df6cfa2f932e9b912702f35c39e800e7))
* **approval:** 대상 서버가 바뀌어 닫힌 승인 대기를 무응답으로 세지 않는다 ([585adfb](https://github.com/openmake/openmake_llm/commit/585adfb93d3b6e9dc96c87ecc6614e47e65163bb))
* **approval:** 리소스·프롬프트 메타 도구도 정한 서버로만 보내고, 묻지 못한 까닭을 따로 둔다 ([1251131](https://github.com/openmake/openmake_llm/commit/12511319c045fe1125730eecd79db4f9b3d57445))
* **approval:** 서버가 없는 승인 요청은 한 문장으로 넣는다 ([2d3e0e4](https://github.com/openmake/openmake_llm/commit/2d3e0e4545ecd39b3515163ad6d50b549f219d2a))
* **approval:** 이름이 여러 서버에 맞으면 묻지 않고, 정하지 못한 호출은 내 서버로만 보낸다 ([97a2efd](https://github.com/openmake/openmake_llm/commit/97a2efd943a2727bd0e0cc9270c8ff1f04ffca33))
* **approval:** 한 호출의 살아 있는 승인은 서버 하나의 것만 둔다 ([dd069ef](https://github.com/openmake/openmake_llm/commit/dd069ef395958abd56a31f06b95f5d7d32410169))
* **mcp:** 서버를 이름으로 찾을 때 글자 그대로 같은 이름을 먼저 본다 ([873ece5](https://github.com/openmake/openmake_llm/commit/873ece5ea04cafa4b32696cbaec7cedc86a68e46))
* **mcp:** 승인을 거친 `mcp_call` 도 내 서버가 있으면 그 서버의 도구만 부른다 ([0393819](https://github.com/openmake/openmake_llm/commit/039381995f50742f0efedba3d36205a221735de9))
* **mcp:** 승인을 거친 `mcp_call` 은 댄 이름의 서버 안에서만 도구를 찾는다 ([5e6325b](https://github.com/openmake/openmake_llm/commit/5e6325be2f44889e8d45d5e94c606640cfe7cf65))
* **mcp:** 승인을 묻기 전에 저장된 서버 목록까지 보고 서버를 정한다 ([9111313](https://github.com/openmake/openmake_llm/commit/91113130e82450afed9abd4ce468ab7193f3784b))

## [1.237.0](https://github.com/openmake/openmake_llm/compare/v1.236.1...v1.237.0) (2026-12-31)


### ✨ 기능

* **llm:** report pressure transitions without logging requests ([775ee9d](https://github.com/openmake/openmake_llm/commit/775ee9d8fc7b68fddd2c7983711c97c79eafa310))
* **llm:** reserve chat capacity under shared vLLM pressure ([82e7859](https://github.com/openmake/openmake_llm/commit/82e785970102b0ebe34999186ae2cb381e2ace2a))

## [1.236.1](https://github.com/openmake/openmake_llm/compare/v1.236.0...v1.236.1) (2026-12-31)


### ♻️ 리팩터링

* **skill-runtime:** `skill-manager.ts` 에서 배정 스킬 조회를 `skill-manifest-prompt.ts` 로 나눈다 ([4b8a5ce](https://github.com/openmake/openmake_llm/commit/4b8a5cec466ea614fcded9f72cac942b91118b76))

## [1.236.0](https://github.com/openmake/openmake_llm/compare/v1.235.1...v1.236.0) (2026-12-30)


### ✨ 기능

* **skills:** `disable-model-invocation` 표시가 있는 스킬은 사용자가 `/이름` 으로 부를 때만 쓴다 ([b7e8de8](https://github.com/openmake/openmake_llm/commit/b7e8de8eed88da7b212ac0be26b3c3cce9c17a1e))

## [1.235.1](https://github.com/openmake/openmake_llm/compare/v1.235.0...v1.235.1) (2026-12-30)


### 🐛 버그 수정

* **mcp:** 도구 이름은 한 번만 풀고 그 이름으로 끝까지 부른다 ([f8b505a](https://github.com/openmake/openmake_llm/commit/f8b505a09948ea2ced8c7bbd760613aa5de45229))
* **mcp:** 도구 호출의 이름과 서버를 한 번 정해 승인과 실행이 함께 쓴다 ([cb9cdba](https://github.com/openmake/openmake_llm/commit/cb9cdba81a39770466611b7646b8869c99d691e3))
* **mcp:** 여러 주소로 풀리는 원격 서버와 인자 검사 순서를 다듬는다 ([b360695](https://github.com/openmake/openmake_llm/commit/b360695a7246f35abb9cd3208af997ab48cd77fe))
* **mcp:** 외부 MCP 도구에 경로 인자를 그대로 넘긴다 ([28bb4d5](https://github.com/openmake/openmake_llm/commit/28bb4d551baffeef973568ea744463c5d9de51c6))
* **mcp:** 원격 서버의 요청 주소와 도구 이름 확인을 한 번 더 맞춘다 ([b3daf49](https://github.com/openmake/openmake_llm/commit/b3daf495e3a96e0158979518ba6dcd636db3c6f2))


### ♻️ 리팩터링

* **mcp:** 도구 라우터와 외부 클라이언트를 파일 크기 상한 아래로 나눈다 ([83b95bd](https://github.com/openmake/openmake_llm/commit/83b95bd333a4c8503a2cc5d11a57b162b5cf7fb8))

## [1.235.0](https://github.com/openmake/openmake_llm/compare/v1.234.0...v1.235.0) (2026-12-30)


### ✨ 기능

* **llm:** prioritize interactive requests and bound background concurrency on shared local engines ([2538dfa](https://github.com/openmake/openmake_llm/commit/2538dfabb6ce72577e5a61ecd97a18638d1621f7))
* **llm:** 로컬 대화 우선 대기열과 백그라운드 동시성 제어 ([eab4f9c](https://github.com/openmake/openmake_llm/commit/eab4f9cbfa51e567d112e42738fc1aafcdfbe88e))

## [1.234.0](https://github.com/openmake/openmake_llm/compare/v1.233.1...v1.234.0) (2026-12-29)


### ✨ 기능

* **agent:** fold older tool results at configurable local input pressure ([4ff1570](https://github.com/openmake/openmake_llm/commit/4ff157001492f874ea039d3524a852a2f76e67bc))
* **agent:** 로컬 입력 예산에 따른 도구 결과 접기 ([6b3db5e](https://github.com/openmake/openmake_llm/commit/6b3db5e765b71106ebaf7e4a71db52a162579e0e))

## [1.233.1](https://github.com/openmake/openmake_llm/compare/v1.233.0...v1.233.1) (2026-12-29)


### 🐛 버그 수정

* **api:** 그대로 보이는 것은 셸의 글 안으로만 좁힌다 ([2963165](https://github.com/openmake/openmake_llm/commit/296316585d2a4b721045a348a9f36a9fb807f532))
* **api:** 긴 글에서도 바로 끝나고, 셸이 돌릴 명령은 승인하는 사람에게 그대로 보인다 ([2ce166f](https://github.com/openmake/openmake_llm/commit/2ce166f7c2a112be2b551249d9d174d1b7baf207))
* **api:** 이름과 셸의 글도 다른 글과 같은 길로 보인다 ([2ca849d](https://github.com/openmake/openmake_llm/commit/2ca849de2f0d3e822fee05c6b36a4d74145d0c13))

## [1.233.0](https://github.com/openmake/openmake_llm/compare/v1.232.14...v1.233.0) (2026-12-29)


### ✨ 기능

* **api:** 로컬 추론에 메타데이터 전용 한도 조회와 도구 정렬 옵션 추가 ([0f1159d](https://github.com/openmake/openmake_llm/commit/0f1159dc3de180a9ceef041e5dde27c276ae8809))
* **monitoring:** 노드 지표에 프리픽스 캐시와 추측 디코딩 토큰 집계 추가 ([1132743](https://github.com/openmake/openmake_llm/commit/1132743012dd53eb9634db8d9c039976d7074fd2))

## [1.232.14](https://github.com/openmake/openmake_llm/compare/v1.232.13...v1.232.14) (2026-12-28)


### 🐛 버그 수정

* **web:** 데스크톱 앱 화면에 서버 없이 대화할 수 있음을 적는다 ([5b22a31](https://github.com/openmake/openmake_llm/commit/5b22a315083e4dc176fac5c927832be7ecaff64a))

## [1.232.13](https://github.com/openmake/openmake_llm/compare/v1.232.12...v1.232.13) (2026-12-28)


### 🐛 버그 수정

* **bridge:** Windows 에서 도구 폴더의 링크가 작업 폴더의 위를 가리키면 연결이 거절되던 것을 고친다 ([ca51432](https://github.com/openmake/openmake_llm/commit/ca514320ca08074adb863611f9f0aaf65ec121c6))
* **bridge:** 앱의 지원 폴더도 샌드박스에서 닫는다 ([604de1f](https://github.com/openmake/openmake_llm/commit/604de1f94666331dccb1b299c77784d6a5c510c7))

## [1.232.12](https://github.com/openmake/openmake_llm/compare/v1.232.11...v1.232.12) (2026-12-28)


### 🐛 버그 수정

* **bridge:** Linux 샌드박스 기록을 openmake_code 와 같은 글로 적고 같은 것을 남긴다 ([1d5fe8c](https://github.com/openmake/openmake_llm/commit/1d5fe8c46537140722dbb107069c4d67c9712a65))
* **bridge:** 도구 프로파일도 연결 때 정한 전용 캐시 자리를 쓴다 ([5484734](https://github.com/openmake/openmake_llm/commit/548473467e247679311672f500349ecaca691666))
* **bridge:** 링크로 이어 둔 자격증명을 openmake_code 0.14.3 과 같은 규칙으로 지킨다 ([bd087c7](https://github.com/openmake/openmake_llm/commit/bd087c789e0b1c8cb05d3cbb875a5b00695d609a))
* **bridge:** 링크로 이어 둔 자격증명을 지키는 규칙을 openmake_code 0.14.3 의 마지막 판과 맞춘다 ([cb735ed](https://github.com/openmake/openmake_llm/commit/cb735ed2756481d7b112cbb12eac908b816f7e34))

## [1.232.11](https://github.com/openmake/openmake_llm/compare/v1.232.10...v1.232.11) (2026-12-28)


### 🐛 버그 수정

* **deps:** bump nodemailer from 10.6.8 to 11.1.0 ([51c286f](https://github.com/openmake/openmake_llm/commit/51c286f204fb466719f062b978c1385d5608111e))
* **deps:** bump the minor-and-patch group with 11 updates ([0668ba5](https://github.com/openmake/openmake_llm/commit/0668ba566c590e30d6ada55035a10f6d459c52db))
* **deps:** 디자인 시스템 0.7.35 에 맞춰 컴포넌트 참조를 다시 만든다 ([66a31bc](https://github.com/openmake/openmake_llm/commit/66a31bce216e8c6a321794c2ad54dca9c5b5b7c9))

## [1.232.10](https://github.com/openmake/openmake_llm/compare/v1.232.9...v1.232.10) (2026-12-28)


### 🐛 버그 수정

* **deps:** litellm 1.114.2 → 1.115.1 ([89ef104](https://github.com/openmake/openmake_llm/commit/89ef1041a40aa35223a22c8ce15597a7f2148379))

## [1.232.9](https://github.com/openmake/openmake_llm/compare/v1.232.8...v1.232.9) (2026-12-27)


### 📝 문서

* **changelog:** 1.232.9 에 실리는 시험 안정화([#3075](https://github.com/openmake/openmake_llm/issues/3075))를 적는다 ([11d6a21](https://github.com/openmake/openmake_llm/commit/11d6a219b6dbb160336ed68a59b31dfc7d629c87))

## [1.232.8](https://github.com/openmake/openmake_llm/compare/v1.232.7...v1.232.8) (2026-12-27)


### 🐛 버그 수정

* 0.14.2 — 링크로 이어 둔 비밀 폴더도 닫고, Linux 샌드박스가 뜨지 않으면 까닭을 알리고 멈춘다 ([6fbcfac](https://github.com/openmake/openmake_llm/commit/6fbcfac271df8985a2e7f5356a34c8cb5e9bb95e))

### 📝 이 판 다음(1.232.9)에 실리는 변경

자동 노트에서 빠지는 커밋이다(release-please 설정에서 `test` 는 숨김 범주라 릴리스 PR 을 열지 않고 노트에도 싣지 않는다). 시험 파일만 바뀌고 서비스 코드 변경은 없다.

* **test:** 시간 재는 도구의 진짜 시계 시험이 장비가 바빠도 흔들리지 않게 한다 ([e3aef75](https://github.com/openmake/openmake_llm/commit/e3aef75431a4e827b9c2199bef887c0308d77bbb)) — [#3075](https://github.com/openmake/openmake_llm/pull/3075)

## [1.232.7](https://github.com/openmake/openmake_llm/compare/v1.232.6...v1.232.7) (2026-12-27)


### 🐛 버그 수정

* **mcp:** 격리 컨테이너의 MCP 서버가 사용 통계를 외부로 보내지 않게 한다 ([7b8a04c](https://github.com/openmake/openmake_llm/commit/7b8a04c300c39f96c38a01ab6ba559342a6ff461))

## [1.232.6](https://github.com/openmake/openmake_llm/compare/v1.232.5...v1.232.6) (2026-12-27)


### 🐛 버그 수정

* **install:** 읽은 내용을 표·노트에 추가해 달라는 말을 설치 요청으로 보지 않는다 ([05cdf5e](https://github.com/openmake/openmake_llm/commit/05cdf5e5d6283e6c417398b9d3470dadcfa740f0))
* **rsi:** 앵커를 기다리던 봉인을 한 번에 끝내고, 잠금을 잃었으면 앵커를 열지 않는다 ([52ab52e](https://github.com/openmake/openmake_llm/commit/52ab52ef6b2212a45c97652227a866e8fa1e7c72))
* **rsi:** 앵커를 끝낼 때 봉인은 그대로 둔다 ([d56e8f1](https://github.com/openmake/openmake_llm/commit/d56e8f12d8277fa44434beb73da9ce39db8aea27))
* **rsi:** 앵커를 처음 열 때 봉인을 잰 모델 서버인지 확인한다 ([d003423](https://github.com/openmake/openmake_llm/commit/d003423ba23ab3c0f364e35d9f6a5113030324e9))
* **skills:** 가른 명령을 쳐도 후보가 나오고, 좁은 화면에서 넘치지 않게 한다 ([489f332](https://github.com/openmake/openmake_llm/commit/489f332ee60b3f8df150e7195651bbedbd8f71db))
* **skills:** 개인 배정 목록에서도 남의 스킬 설치 정보를 뺀다 ([6d7bf07](https://github.com/openmake/openmake_llm/commit/6d7bf079248ac7cec8d4de17f6f7206167716b46))
* **skills:** 채팅의 `/이름` 도 겹치면 갈라 열고, 스킬 목록이 남의 설치 정보와 본문을 내보내지 않게 한다 ([d642e59](https://github.com/openmake/openmake_llm/commit/d642e59929d5c1d34a8eae07817d6a5c8b17ccd7))

## [1.232.5](https://github.com/openmake/openmake_llm/compare/v1.232.4...v1.232.5) (2026-12-27)


### 🐛 버그 수정

* **agent-task:** 끝난 작업의 diff 스텝이 앞 스텝과 번호가 겹쳐 버려지지 않게 한다 ([d541a15](https://github.com/openmake/openmake_llm/commit/d541a15e720d4d1b69098789156669da20a8c2b4))
* **agent-task:** 스텝 번호가 빈 작업을 재개해도 새 스텝이 앞 스텝과 겹치지 않게 한다 ([88f78a9](https://github.com/openmake/openmake_llm/commit/88f78a970987903136db968396faf4de980aa430))
* **agent-task:** 이어하기의 스텝 번호를 작업을 차지한 뒤에 읽는다 ([e84be61](https://github.com/openmake/openmake_llm/commit/e84be61528c440707e1f5224c959d2c62e4553e7))
* **bridge:** Linux 에서 비밀 폴더의 안쪽을 연결해도 비밀을 닫고 샌드박스를 켠다 ([ec24925](https://github.com/openmake/openmake_llm/commit/ec24925a653ce2369034fb2aa426ba8e3f32c010))
* **bridge:** 비밀 파일 목록에 openmake_code 의 모델 서버 키와 허락 기록을 더한다 ([5674564](https://github.com/openmake/openmake_llm/commit/56745649f7556e816bd9408382988a4935ee9f90))
* **chat:** 만든 파일이 비어 있거나 열리지 않는다는 말을 파일 제작 요청으로 읽지 않는다 ([55ddafc](https://github.com/openmake/openmake_llm/commit/55ddafcdc6234c1078e5b3a60a2b4fd78299c54f))
* **chat:** 붙인 원본이 고장이라는 말이 든 파일 제작 요청을 채팅에 남기지 않는다 ([d58b0e4](https://github.com/openmake/openmake_llm/commit/d58b0e478f8f0b9ace25e424e31839c45ec7b093))
* **chat:** 스페인어로 적은 파일 고장 신고를 파일 제작 요청으로 읽지 않는다 ([d7c3c63](https://github.com/openmake/openmake_llm/commit/d7c3c639acd144c5e3737979ec9c703684ee7f9f))
* **chat:** 첨부로 파일을 만들라는 독일어·스페인어·중국어 부탁이 뒤에 붙은 한마디 때문에 채팅에 남지 않게 한다 ([fba86b3](https://github.com/openmake/openmake_llm/commit/fba86b33db4ba778f291ccdbc94f4800db288662))
* **local-bridge:** openmake_code 의 기록 폴더와 깨진 설정 폴더를 비밀 목록에 더한다 ([4ab54c2](https://github.com/openmake/openmake_llm/commit/4ab54c26e3c32b30f3f980446f282b7e549c263b))
* **rsi:** 모델 서버 설정이 서버의 것과 다르면 봉인을 열기 전에 멈춘다 ([d4257b5](https://github.com/openmake/openmake_llm/commit/d4257b5b55713ff787a481ef560d1d659d5e8d0f))
* **rsi:** 탐색을 다른 모델 서버로 쟀으면 봉인을 열지 않는다 ([3d293d1](https://github.com/openmake/openmake_llm/commit/3d293d1505a21258a8fd6f665cffe291b1bf8813))
* **skills:** 부르는 이름을 하나뿐으로 하고, 열 수 없는 스킬은 부르라고 알리지 않는다 ([37ddb00](https://github.com/openmake/openmake_llm/commit/37ddb00fa051d99f871c7b29b5d1dc7e503e1036))
* **skills:** 비공개로 바뀐 스킬이 개인 배정으로 계속 나가지 않게 한다 ([d8bd1a5](https://github.com/openmake/openmake_llm/commit/d8bd1a536a67c6b759afac33994f5404feb27567))
* **skills:** 이름이 같은 스킬을 각각 골라 부를 수 있게 한다 ([5a3750c](https://github.com/openmake/openmake_llm/commit/5a3750cdbfbb620b7e0341e540144e516aa90167))
* **web:** 꺼진 단추를 가리키면 못 누른다고 보이고, 다시 시도를 눌러도 초점이 사라지지 않게 한다 ([f13d49c](https://github.com/openmake/openmake_llm/commit/f13d49c1af6d14971d8141122023a111aee74364))
* **web:** 문서 목록의 다시 시도와 대화 공유 단추도 꺼지면 못 누른다고 보인다 ([fedd53b](https://github.com/openmake/openmake_llm/commit/fedd53b2307ed1f13ed1fe2da87b210ce02f3b59))


### ♻️ 리팩터링

* **skills:** 이름표가 채팅의 이름 규칙을 직접 가져오지 않게 한다 ([b349222](https://github.com/openmake/openmake_llm/commit/b349222c53ff1b7dbe98ea801adacd8201871059))

## [1.232.4](https://github.com/openmake/openmake_llm/compare/v1.232.3...v1.232.4) (2026-12-27)


### 🐛 버그 수정

* **mcp:** 연결된 서버도 도구 호출이 로그인에서 막히면 로그인 버튼을 보인다 ([78947e2](https://github.com/openmake/openmake_llm/commit/78947e28b502a5ccb2a585ea51092afc28b46fec))


### ♻️ 리팩터링

* **mcp:** 로그인 차단 기록과 숨김 인자 제거를 external-client 밖으로 옮긴다 ([760cb71](https://github.com/openmake/openmake_llm/commit/760cb716864fed11f3410fd2c746b20118a2b5da))

## [1.232.3](https://github.com/openmake/openmake_llm/compare/v1.232.2...v1.232.3) (2026-12-27)


### 🐛 버그 수정

* **chat:** "MCP 써서 … 가져와줘"를 설치 이야기로 보지 않는다 ([b066256](https://github.com/openmake/openmake_llm/commit/b0662560a126ece2de5f1430e4cb0e62e2200796))
* **mcp:** 스킬이 부르는 도구를 자기 플러그인의 서버로 잇는다 ([40f5b46](https://github.com/openmake/openmake_llm/commit/40f5b4636fdd746c6d1aa2cf24c6cd5ec7164aa2))
* **mcp:** 콜백 주소를 거절한 로그인 서버를 입력값 문제로 안내하지 않는다 ([5cf6139](https://github.com/openmake/openmake_llm/commit/5cf613941d9b9f8c261a45212a3c32702b5dfd9e))

## [1.232.2](https://github.com/openmake/openmake_llm/compare/v1.232.1...v1.232.2) (2026-12-27)


### 🐛 버그 수정

* **mcp:** 샌드박스 안 loopback 접속은 egress 프록시를 거치지 않는다 ([a9ca5d0](https://github.com/openmake/openmake_llm/commit/a9ca5d0b35e864a364733ec1c87854fbe5aef6f4))

## [1.232.1](https://github.com/openmake/openmake_llm/compare/v1.232.0...v1.232.1) (2026-12-27)


### 🐛 버그 수정

* **chat:** MCP 로 페이지를 읽어 달라는 말을 설치 요청으로 읽지 않는다 ([dceacfb](https://github.com/openmake/openmake_llm/commit/dceacfb1380c01fa02253f57c778b92e2314c000))

## [1.232.0](https://github.com/openmake/openmake_llm/compare/v1.231.1...v1.232.0) (2026-12-26)


### ✨ 기능

* **auth:** 소셜 계정으로 처음 가입할 때 나이와 약관 동의를 확인한다 ([6ce82b3](https://github.com/openmake/openmake_llm/commit/6ce82b3a9209f719f8513cd0999852ab49b86915))
* **web:** 소셜 첫 가입 확인과 방문 통계 동의 ([d77aebf](https://github.com/openmake/openmake_llm/commit/d77aebfc23d53ca11d8c3f7d6d0f85f3bd855d4f))
* **web:** 유럽 방문자에게는 먼저 묻고 Google Analytics 를 켠다 ([dac1c9b](https://github.com/openmake/openmake_llm/commit/dac1c9bc920c0abcaa7a6968e923ac80c75f1f7b))


### 🐛 버그 수정

* **auth:** 가입 표를 맡은 기록에 만료를 적지 못하면 놓는다 ([34ddd63](https://github.com/openmake/openmake_llm/commit/34ddd63c0739c3e6a36d696f6258d0344a0ef982))
* **auth:** 확인 안 된 계정의 생년월일·동의는 앞사람의 접근을 끊은 뒤에 남긴다 ([74c668f](https://github.com/openmake/openmake_llm/commit/74c668f9e5b932e5f41f26ccebabf36bd4d3dba6))
* **web:** 통계 동의 문구에서 파일 첨부 여부를 메시지와 작업 모두에 맞춘다 ([31714c0](https://github.com/openmake/openmake_llm/commit/31714c0db5e809d9bcd49f1b059297e1e20584b6))
* **web:** 통계에 주소의 비밀 값을 보내지 않고, 끄면 적어 둔 로그인도 잊는다 ([99f8e5c](https://github.com/openmake/openmake_llm/commit/99f8e5c07764f6a77339205489f5486edf482910))

## [1.231.1](https://github.com/openmake/openmake_llm/compare/v1.231.0...v1.231.1) (2026-12-26)


### 🐛 버그 수정

* **rsi:** 신호 수집을 끄면 질문과 답의 사본도 지우고 90일 뒤에 정리한다 ([40fb71c](https://github.com/openmake/openmake_llm/commit/40fb71c8015b83111f9d2b8f69468ba5c7107e1d))

## [1.231.0](https://github.com/openmake/openmake_llm/compare/v1.230.2...v1.231.0) (2026-12-26)


### ✨ 기능

* **web:** 가입 화면의 동의 문구에서 약관과 개인정보 처리방침을 연다 ([3c2f6d7](https://github.com/openmake/openmake_llm/commit/3c2f6d7f7e8a0e3b313fff74fbc355289cbcb9b7))

## [1.230.2](https://github.com/openmake/openmake_llm/compare/v1.230.1...v1.230.2) (2026-12-26)


### 🐛 버그 수정

* **api:** 모델이 쓴 글에서 JSON·도구 호출·코드 블록을 찾는 규칙이 같은 자리를 되풀이해 훑지 않게 한다 ([c0dd0db](https://github.com/openmake/openmake_llm/commit/c0dd0db0c9dfe6c15630f4fdec01984fee73a68e))
* **chat:** 질문의 유형을 좁히는 규칙도 긴 글을 한 번만 훑게 한다 ([4e46f03](https://github.com/openmake/openmake_llm/commit/4e46f03d250a23aec8b9c960bcd015aa0e36b551))
* **chat:** 질문의 종류와 기억할 말을 가리는 규칙이 긴 글을 한 번만 훑게 한다 ([b7f53e0](https://github.com/openmake/openmake_llm/commit/b7f53e0047a1981b623a71b2a085af0bd7b30e8e))
* **orchestrator:** 원문의 영상·음악 길이를 찾는 규칙이 숫자 뒤의 공백을 한 번만 훑게 한다 ([2a7cb8b](https://github.com/openmake/openmake_llm/commit/2a7cb8bb5c6c82dfc2d5d717f72539bac165765b))

## [1.230.1](https://github.com/openmake/openmake_llm/compare/v1.230.0...v1.230.1) (2026-12-25)


### 🐛 버그 수정

* **rsi:** 사전 점검이 다른 모델 서버 설정을 알리고, 계정에서 막히면 새로 만드는 길을 가리킨다 ([59cc3bc](https://github.com/openmake/openmake_llm/commit/59cc3bc856a09b62f510953c2ae8359dacaa5dae))
* **rsi:** 평가를 Ctrl+C 한 번에 끊지 않고 잰 데까지 남기고 멈춘다 ([256f695](https://github.com/openmake/openmake_llm/commit/256f6953a4eb3de03f6edddb0d2fb749663ff420))

## [1.230.0](https://github.com/openmake/openmake_llm/compare/v1.229.2...v1.230.0) (2026-12-25)


### ✨ 기능

* **chat:** 서버가 사용자의 글을 그대로 맡긴 작업임을 채팅 화면에 알린다 ([312181d](https://github.com/openmake/openmake_llm/commit/312181dd4f954a683c2f4d1d84d96c46a0b524fa))
* **web:** 루브릭의 결정에 관리자가 본 상태를 함께 보낸다 ([273456a](https://github.com/openmake/openmake_llm/commit/273456aeebac78dc473ede0df2e6543bd01fc099))
* **web:** 서버가 맡긴 작업의 카드에도 "채팅으로 다시 보내기"를 그린다 ([3069578](https://github.com/openmake/openmake_llm/commit/3069578757f9d040cb484487e63534c7e5771878))


### 🐛 버그 수정

* **agent-task:** 먼저 준 산출 턴이 토큰 상한을 넘겨도 받은 답을 버리지 않는다 ([c60c733](https://github.com/openmake/openmake_llm/commit/c60c7330b5a7c76d12524f4bf4f0901c39b2126a))
* **chat:** 다른 언어의 파일 제작 판정도 인용 줄을 줄 바꿈 글자가 많은 글에서 느려지지 않게 찾는다 ([68895e2](https://github.com/openmake/openmake_llm/commit/68895e20a07e24eceed17efc9cdb738ecdd1dd9f))
* **chat:** 부탁이 맨 뒤에 오거나 일본어·중국어·독일어·스페인어인 파일 제작 요청도 작업으로 넘긴다 ([37c8104](https://github.com/openmake/openmake_llm/commit/37c810483bf58148ba7b4cabd0343c0016f95f4c))
* **chat:** 붙인 파일에 대한 글을 달라는 외국어 요청을 작업으로 넘기지 않고, 글이 길어도 판정이 느려지지 않게 한다 ([ecb353f](https://github.com/openmake/openmake_llm/commit/ecb353fd6e0a4a48bc86fe5bb1dcc51c1515200e))
* **chat:** 시간·횟수로 도구를 끌 때 작업으로 맡기는 도구는 남긴다 ([2e7d46a](https://github.com/openmake/openmake_llm/commit/2e7d46a10fa453183c18f844a5ce11f4cbb5afca))
* **chat:** 첨부가 있는 긴 파일 제작 요청을 채팅이 아니라 작업으로 넘긴다 ([54b901e](https://github.com/openmake/openmake_llm/commit/54b901ebaa31f1803f35eab64a41d1c47995357a))
* **chat:** 첨부에 관한 글을 달라는 다른 언어의 말은 작업으로 넘기지 않는다 ([582793d](https://github.com/openmake/openmake_llm/commit/582793d335eeddd45ad32422e2579c7cc9205f42))
* **chat:** 한도를 넘긴 뒤 작업으로 맡기는 호출은 추론을 끄고 부른다 ([7c02f3e](https://github.com/openmake/openmake_llm/commit/7c02f3e3ce9b41276b525668c5392275797586fd))
* **chat:** 형식 낱말 뒤의 조사와 공백을 겹치지 않게 찾는다 ([c00fa55](https://github.com/openmake/openmake_llm/commit/c00fa555efa469c37b81c7c8515fee7fffa31973))
* **chat:** 형식 낱말이 문서를 꾸미는 말을 찾는 규칙도 조사와 공백을 겹치지 않게 한다 ([9aa7310](https://github.com/openmake/openmake_llm/commit/9aa7310384749144ac41b7b9577721e067ed0d7d))
* **config:** 작업의 턴 수 환경 변수는 1 이상의 정수만 받는다 ([d6fab5a](https://github.com/openmake/openmake_llm/commit/d6fab5ac0a3ec331303733bdab968fc9daec657d))
* **rsi:** 루브릭 결정은 관리자가 본 상태와 같을 때만 받는다 ([65b201c](https://github.com/openmake/openmake_llm/commit/65b201c5c1cf5036b5184de9d16da02f8c09267c))
* **rsi:** 이미 결정한 루브릭의 결정을 뒤집지 못하게 한다 ([192eb18](https://github.com/openmake/openmake_llm/commit/192eb1876b9b17b34a2bffcdfcb56033b96ba4bb))
* **web:** 가장 흐린 글자색을 아이콘에만 쓰고, 글자는 어느 바탕에서도 읽히는 색으로 바꾼다 ([8f99daf](https://github.com/openmake/openmake_llm/commit/8f99dafa6e452d244f9dfe206bedb5fa69f5fa0b))
* **web:** 강등한 지침을 서버가 적어 둔 대로 보이고, 화면의 견본을 서버 계약과 견준다 ([1db399a](https://github.com/openmake/openmake_llm/commit/1db399adf2b01fdcdb62756be36165eea8ca59eb))
* **web:** 꺼진 단추와 입력칸이 켜진 것과 똑같이 보이던 곳에 꺼진 모습을 넣는다 ([c02ffc8](https://github.com/openmake/openmake_llm/commit/c02ffc8b86971108704b79526c2a9e2cc39fe7e9))
* **web:** 본문 없는 429 의 기다릴 시간도 따르고, 결정의 기한은 RSI 화면을 떠나면 재지 않는다 ([3d9ede7](https://github.com/openmake/openmake_llm/commit/3d9ede757e38ab47526ac551abaf845d5941d115))
* **web:** 자기 개선 목록에서 결정하거나 상세에서 돌아와도 초점을 잃지 않고, 거른 결과의 수를 알린다 ([7f041c4](https://github.com/openmake/openmake_llm/commit/7f041c4ebd70e1ebaf757c0e2e2630e5c283d51a))
* **web:** 흐린 글자와 상태색 글자를 두 테마에서 4.5 이상으로 읽히게 한다 ([07eca25](https://github.com/openmake/openmake_llm/commit/07eca255acc61f7d894786620289d11b125fdb67))
* 다섯째 묶음 — 채팅에서 작업으로 넘기기, 루브릭 결정 보호, 웹 후속 ([635181d](https://github.com/openmake/openmake_llm/commit/635181d496aaff52c5a46f0325bc945645a1aba6))

## [1.229.2](https://github.com/openmake/openmake_llm/compare/v1.229.1...v1.229.2) (2026-12-25)


### 🐛 버그 수정

* **chat:** 글로 온 도구 호출의 공백 처리를 되돌리고, 인용 줄과 가사 메모 줄을 찾는 정규식도 선형으로 돌게 한다 ([83806f3](https://github.com/openmake/openmake_llm/commit/83806f31f2e8db9407d44044bbc224d3bff63949))
* **chat:** 질문 분류의 숫자 정규식을 긴 숫자 줄에서도 선형으로 돌게 한다 ([e527b21](https://github.com/openmake/openmake_llm/commit/e527b215f3470edfa6324811dbbddc0ce5d60cd9))
* **chat:** 출처 번호·글로 온 도구 호출·가사 구간을 찾는 정규식을 긴 글에서도 선형으로 돌게 한다 ([d4d4081](https://github.com/openmake/openmake_llm/commit/d4d4081a323a70677d83d5806575bdb9e97397ed))
* **config:** 파일 제작 요청 판정의 정규식을 긴 글에서도 선형으로 돌게 한다 ([f2ee4ed](https://github.com/openmake/openmake_llm/commit/f2ee4ed1b8b6854b1963747782aa74c0f4a95c99))
* **memory:** 기억할 말을 찾는 정규식이 긴 공백에서 느려지지 않게 한다 ([58c379a](https://github.com/openmake/openmake_llm/commit/58c379a8102e536c4222cf3454f873b8acf5adfb))

## [1.229.1](https://github.com/openmake/openmake_llm/compare/v1.229.0...v1.229.1) (2026-12-25)


### 🐛 버그 수정

* **agent-task:** 거듭 끊겨도 산출물을 만들 턴을 한 번 준 뒤 마무리한다 ([573373e](https://github.com/openmake/openmake_llm/commit/573373ee3a60ffb36981c9c8a531515c46b7ec83))
* **agent-task:** 끊긴 시도로 토큰 상한을 넘긴 하위 에이전트를 상한으로 끝낸다 ([80ffa03](https://github.com/openmake/openmake_llm/commit/80ffa03d1eb87b8919ee7910170d8558268f389c))
* **agent-task:** 하위 에이전트가 인자가 깨진 도구 호출을 빈 인자로 실행하지 않는다 ([5a65e71](https://github.com/openmake/openmake_llm/commit/5a65e71aa92e21834534b73a6875843fda43e85c))
* **api:** 로그인 사용자의 메모리·MCP 읽기를 사용자 한도까지 받는다 ([e5fde27](https://github.com/openmake/openmake_llm/commit/e5fde27bf5a7b90939ccc9e1cb90120c0ca28eb4))
* **api:** 살아 있는 API 키가 많아도 따로 확인한 키가 목록에 밀려나지 않게 한다 ([6b90c63](https://github.com/openmake/openmake_llm/commit/6b90c63a74b5f20a5b6995cf7f8f4cae3a50a42f))
* **auth:** 로그인 확인을 따로 세어 돌아온 사용자가 손님과 한 몫을 다투지 않게 한다 ([46279e8](https://github.com/openmake/openmake_llm/commit/46279e8843ddad0dbaf7b7f26dc420df32514b31))
* **config:** 턴 수를 주지 않은 작업의 턴 수를 절대 상한으로 묶는다 ([2d90927](https://github.com/openmake/openmake_llm/commit/2d909275499eab1fbbacd2d058f5dcfb2edd44e3))
* **deep-research:** 근거 수집에서 인자가 깨진 도구 호출을 빈 인자로 실행하지 않는다 ([8c9e542](https://github.com/openmake/openmake_llm/commit/8c9e54206bf4d17e6a65c8e1d48525991ea57d29))
* **rsi:** 답을 못 받은 결정이 끝날 때까지 같은 후보를 다시 정하지 못하게 하고 상태를 계속 맞춘다 ([e9881cd](https://github.com/openmake/openmake_llm/commit/e9881cd575c02112c23b4a0855c47aa256938485))
* **rsi:** 답이 끝내 오지 않는 결정은 3분 뒤 결과를 모른다고 알리고 잠금을 푼다 ([40e7a55](https://github.com/openmake/openmake_llm/commit/40e7a55c8431f3327642cededf7f4241ae1af3b5))
* **web:** 로그인 확인이 429 를 받아도 로그인한 사람을 게스트로 보이지 않는다 ([f83f514](https://github.com/openmake/openmake_llm/commit/f83f514bfd3d3330a9a87e468504e4dc11166ecb))
* 넷째 묶음 — 깨진 도구 호출, 한도, 결정 창 후속 ([7c9e5b4](https://github.com/openmake/openmake_llm/commit/7c9e5b4c75a0b9f3cf1875d220d3bb7ed1b51308))

## [1.229.0](https://github.com/openmake/openmake_llm/compare/v1.228.0...v1.229.0) (2026-12-25)


### ✨ 기능

* **agent-tasks:** 병렬 에이전트의 활동과 공유 미리보기의 단계도 다섯 언어의 이름으로 보인다 ([2e3ce3c](https://github.com/openmake/openmake_llm/commit/2e3ce3c8472df9ef4f402d9031782d50ffa68ccd))
* **agent-tasks:** 작업 단계의 모든 종류에 사람이 읽을 이름을 붙인다 ([df230c9](https://github.com/openmake/openmake_llm/commit/df230c9b1c5db3b0303fc150f4955dc9e99bff7d))


### 🐛 버그 수정

* **agent-task:** ChatGPT 로그인 모델이 답하다 실패한 시도의 토큰도 센다 ([b897201](https://github.com/openmake/openmake_llm/commit/b897201ba5736e8b8715c848f2123c13dae289d0))
* **agent-task:** 거듭 끊겨도 마무리 턴을 거쳐 끝내고, 하위 에이전트의 끊긴 시도도 센다 ([e53d704](https://github.com/openmake/openmake_llm/commit/e53d704f4429edca73183b178ca448ce959f7485))
* **agent-task:** 마무리 턴의 답이 토큰 상한을 넘겨도 버리지 않는다 ([4e82d1d](https://github.com/openmake/openmake_llm/commit/4e82d1d68a80ac9188e8ede93505154db82f7b49))
* **agent-task:** 모델이 답하다 끊긴 시도의 토큰도 작업 예산에 넣는다 ([5766576](https://github.com/openmake/openmake_llm/commit/5766576f7f680dfb120cd0da45618d442df98242))
* **agent-task:** 모델이 답하다 멎으면 앞부분을 최종 답으로 받지 않는다 ([f1db222](https://github.com/openmake/openmake_llm/commit/f1db2225e2cbd7d60d8cb77338a9313f69c66f8d))
* **agent-task:** 산출 안내의 비율을 0.9 까지만 받고, 악보 초안을 작업 폴더 안에만 만든다 ([a9b533e](https://github.com/openmake/openmake_llm/commit/a9b533ed6b73e755b491abd4b55f4d5678569062))
* **agent-task:** 산출물 안내를 토큰 쪽만 마무리 비율 아래로 묶는다 ([89a7836](https://github.com/openmake/openmake_llm/commit/89a783688fb6d9027ccd3a2d9c60f6f971212a0c))
* **api:** 대화 이어받기를 채팅 보내기와 따로 센다 ([4d51866](https://github.com/openmake/openmake_llm/commit/4d5186685295861fb7b36bb5de0ba31b0999c0ec))
* **api:** 로그인 사용자가 한 경로만 읽어도 일반 한도를 다 쓰게 한다 ([dd779db](https://github.com/openmake/openmake_llm/commit/dd779dbbad3c1b4af1e34678c517ae4a00f3cdf3))
* **api:** 배정할 수 없는 모델이 역할 목록에 남고, 산출 안내가 조용히 꺼지던 것을 고친다 ([367d365](https://github.com/openmake/openmake_llm/commit/367d36563b6fec1eed0b449d69d77efd2d0d2e20))
* **api:** 살아 있는 API 키 목록을 읽지 못하면 잠깐 물러섰다가 다시 읽는다 ([d858251](https://github.com/openmake/openmake_llm/commit/d8582510e928276530194e4b7cb6db31921e2aec))
* **api:** 지어낸 API 키로 같은 망의 정상 키 사용자를 IP 한도로 떨어뜨리지 못하게 한다 ([264ff3b](https://github.com/openmake/openmake_llm/commit/264ff3b284d3f7cb8d3793f08fdd584a9a613be6))
* **api:** 지어낸 API 키를 바꿔 가며 요청 한도를 늘리지 못하게 한다 ([1746ac0](https://github.com/openmake/openmake_llm/commit/1746ac0a9f86bbec1138d242bc467e86a2d2756e))
* **api:** 처음 보는 정상 API 키도 지어낸 키와 조회 몫을 다투지 않게 한다 ([d52ae82](https://github.com/openmake/openmake_llm/commit/d52ae825b1ca3252c421acc8932ce996f33eff29))
* **config:** 턴 기준 산출 안내가 나갈 수 없는 설정을 기동 로그에 알린다 ([a5b4afa](https://github.com/openmake/openmake_llm/commit/a5b4afa1f354d2b6a73be7bef48c5693b7c4ad20))
* **deep-research:** 상한에 잘린 보고서를 완성본으로 저장하지 않는다 ([4eb2dee](https://github.com/openmake/openmake_llm/commit/4eb2deef4e6c7bb7d8ff9cff37669115d5e78008))
* **models:** 서버가 모르는 갈래의 로컬 모델을 목록에서 배정할 수 없음으로 알린다 ([4d0cb42](https://github.com/openmake/openmake_llm/commit/4d0cb42694d6835449c35ca1dd2fe94a93e794f0))
* **providers:** ChatGPT 로그인 모델의 답이 어떻게 끝났는지 역할 실행에 알린다 ([8eb7d75](https://github.com/openmake/openmake_llm/commit/8eb7d7548c1e624092901f9812d7fa3d15f0669a))
* **providers:** 로그인으로 연결한 역할 모델도 도중에 끊긴 답을 알린다 ([e6d1aee](https://github.com/openmake/openmake_llm/commit/e6d1aeeedd3480fd215582567f0376d82704868b))
* **rsi:** 결정의 답이 오지 않아도 사유 창에 갇히지 않게 한다 ([87e5ebc](https://github.com/openmake/openmake_llm/commit/87e5ebc0017179ba8c5656cef15bd377c417d43d))
* **rsi:** 고른 글을 어느 바탕에서나 알아보게 하고, 답을 못 받은 수집 저장 뒤에 상태를 서버에 맞춘다 ([7aab02c](https://github.com/openmake/openmake_llm/commit/7aab02c6f46824bb8497c919a7f4c7038516ea49))
* **rsi:** 고지 창이 멎은 연결에 갇히지 않게 하고, 글 선택과 고른 상태를 두 테마에서 보이게 한다 ([d80f861](https://github.com/openmake/openmake_llm/commit/d80f861a6fa174105dd3aeb9a91ae5dfe2e16462))
* **rsi:** 모델 범위 안내를 표면마다 실제 규칙대로 적고, 접근성 고침의 남은 틈을 메운다 ([468308e](https://github.com/openmake/openmake_llm/commit/468308ebe84a98d4827184985ea03599fcd7e097))
* **settings:** 까닭의 코드가 없는 서버에서도 배정할 수 없는 모델을 고를 수 없게 한다 ([75879b8](https://github.com/openmake/openmake_llm/commit/75879b82dc7be4d640841d5dfd47f333461bb4ce))
* **settings:** 서버가 모르는 갈래의 모델을 모델 배정에서 고를 수 없게 한다 ([7d1d326](https://github.com/openmake/openmake_llm/commit/7d1d326a303ce376b19ba567ec1462cbf4d50d69))


### ♻️ 리팩터링

* **api:** 요청을 누구 몫으로 셀지 정하는 부분을 따로 둔다 ([7203f07](https://github.com/openmake/openmake_llm/commit/7203f07b1995fe490f6995db25d5a64744632c3e))

## [1.228.0](https://github.com/openmake/openmake_llm/compare/v1.227.0...v1.228.0) (2026-12-25)


### ✨ 기능

* **agent-task:** 마무리 턴 전에 산출물 파일부터 만들게 한 번 알린다 ([8d82306](https://github.com/openmake/openmake_llm/commit/8d82306da23bafac62aa57b2872b6fb0f054e98c))
* **api:** API 키·한도·재개·로컬 실행 오류에 까닭 코드를 주고 계약에 목록과 형을 적는다 ([fbcc43c](https://github.com/openmake/openmake_llm/commit/fbcc43cb02b9f94fdf7cb13899f745147acb3ba2))
* **bridge:** 로컬 브리지의 오류 프레임에 code 를 더한다 ([a404586](https://github.com/openmake/openmake_llm/commit/a404586ba5724f954a756d7b4c6cc90a8204fb38))
* **skills:** 악보 스킬은 첫 판독 뒤에 초안 PPTX 부터 만든다 ([3cb80cd](https://github.com/openmake/openmake_llm/commit/3cb80cd8ad1a4a51aceda37527541bc4125a6eab))


### 🐛 버그 수정

* **agent-task:** 산출 안내의 표시를 체크포인트에 두고 쓴 양을 어느 상한에 견준 수인지 적는다 ([1462040](https://github.com/openmake/openmake_llm/commit/1462040d3b52d7b4e86d84c8a6b744f5b4f926c3))
* **agent-task:** 실제 누적 토큰에 둘째 상한을 두고 캐시 적중분은 호출마다 견준다 ([d17d25c](https://github.com/openmake/openmake_llm/commit/d17d25c42546119379b1c3ce005ebdcfe3b662db))
* **agent-task:** 재개한 작업에 산출 턴 안내를 되풀이하지 않는다 ([4efb45b](https://github.com/openmake/openmake_llm/commit/4efb45b763331075e69d411dca18598b1d37fd01))
* **agent-task:** 토큰 예산을 견줄 때 캐시 적중 입력을 낮게 센다 ([ad242e1](https://github.com/openmake/openmake_llm/commit/ad242e169d1e150038aafef2ff1114a715d295ce))
* **agent-task:** 토큰 예산의 비율을 엄격하게 읽고 입력 밖의 적중 수를 거른다 ([7ce0002](https://github.com/openmake/openmake_llm/commit/7ce0002af99ecf23d5ffdb4b373e86ce52447f17))
* **api:** 검토에서 나온 한도·모델 상태·오류 값의 어긋남을 고친다 ([b7b21b0](https://github.com/openmake/openmake_llm/commit/b7b21b095de16fa63cfdfadf5632b9eb12a7a1af))
* **api:** 첫 설정 오류에 까닭 코드를 주고, detail 에서 우리 말 머리말을 뺀다 ([bd5249f](https://github.com/openmake/openmake_llm/commit/bd5249f3c510910bdbe17840292f024296825661))
* **auth:** 가입 비밀번호 칸을 새 비밀번호로 알리고, 규칙 시험이 서버의 실제 검사를 부른다 ([e3ad4a3](https://github.com/openmake/openmake_llm/commit/e3ad4a304a0366f022880adbafed51d873784eb7))
* **rsi:** 끊긴 호출의 도구 결과는 모두 올려 어림하고, 어림 수가 없는 기록도 이어 센다 ([7998752](https://github.com/openmake/openmake_llm/commit/7998752a2d986dde45d6aa6c6175754ed0721930))
* **rsi:** 끊긴 호출의 토큰은 도구까지 어림하고, 한쪽만 온 사용량은 재지 못한 것으로 센다 ([eecebea](https://github.com/openmake/openmake_llm/commit/eecebeaeb8412450df1450add87cad37b17a9c1a))
* **rsi:** 에이전트 작업에서 토큰 수가 하나라도 빠지면 재지 못한 것으로 센다 ([bad9c80](https://github.com/openmake/openmake_llm/commit/bad9c80dfe9c37da7cc60c8a6207699841bd18ae))
* **rsi:** 자기 개선 관리자 화면에서 보내는 동안에도 초점을 잃지 않는다 ([57d2161](https://github.com/openmake/openmake_llm/commit/57d2161efa74868365a840fdec43bb48fcc1bc21))
* **rsi:** 지침을 실었다는 기록을 저장한 뒤에 모델을 부른다 ([09f27e4](https://github.com/openmake/openmake_llm/commit/09f27e46b377abe6e40e18755a63ae90b7893c12))
* **rsi:** 토큰 어림을 고정 파일 안에 두고, 어림한 호출 수를 팔마다 기록에 남긴다 ([5d3f8d7](https://github.com/openmake/openmake_llm/commit/5d3f8d709a08267e974e409c0268dadef7cc6ad4))
* **skills:** 악보 초안을 내용으로 알아보고 바뀐 파일은 남긴다 ([9426dab](https://github.com/openmake/openmake_llm/commit/9426dabe6af2bf90b880397420c13c5fca01514b))
* **skills:** 악보 초안을 정리할 때 폴더 링크를 따라가지 않고 파일을 나눠 읽는다 ([eaab2e1](https://github.com/openmake/openmake_llm/commit/eaab2e1c59caecaacabafa98e92cb131279f95e4))
* **skills:** 악보 초안을 지울 때 통과한 파일과 사용자의 파일을 남긴다 ([ff3626d](https://github.com/openmake/openmake_llm/commit/ff3626d8ac785a9917042b71c48c1c2e7257e662))
* **web:** API 키·이어하기·로컬 실행 오류의 까닭 코드 9개를 다섯 언어로 옮긴다 ([1210099](https://github.com/openmake/openmake_llm/commit/1210099164d69ea489bbac1339c396bb1f6f7257))

## [1.227.0](https://github.com/openmake/openmake_llm/compare/v1.226.0...v1.227.0) (2026-12-25)


### ✨ 기능

* **admin:** 게이트웨이 카드의 사유를 코드로도 준다 ([5b82bcb](https://github.com/openmake/openmake_llm/commit/5b82bcb15b97907ffee33d8d46631af9c0e050b3))
* **agent-tasks:** 한도에 가까워져 방향이 바뀐 단계에 사람이 읽을 이름을 붙인다 ([5637c23](https://github.com/openmake/openmake_llm/commit/5637c236d2685aab5f63acfb9849f35512d4e67a))
* **agent-task:** 프로젝트 대화에서 맡긴 작업이 그 대화의 문서와 지침을 받는다 ([e7dd7af](https://github.com/openmake/openmake_llm/commit/e7dd7afb32405bcbb6b28e5473a78be003430b7b))
* **api:** 로그인·권한·429 오류에 까닭 코드를 더한다 ([5b144f1](https://github.com/openmake/openmake_llm/commit/5b144f1dee67bc4c297cd48c6720d7a485908a1e))
* **api:** 모델을 쓸 수 없는 까닭을 코드와 값으로도 준다 ([787d7f7](https://github.com/openmake/openmake_llm/commit/787d7f709de34212e03f299bce0bf35e3c6b9807))
* **api:** 옛 모델 배정 길과 갈래 불일치도 까닭을 코드와 값으로 준다 ([a45b909](https://github.com/openmake/openmake_llm/commit/a45b909fa235367709eb6797e43c9bf07f305c71))
* **auth:** 가입 화면도 비밀번호의 규칙을 미리 알리고 보내기 전에 본다 ([208ac36](https://github.com/openmake/openmake_llm/commit/208ac363ae038a7b7647452a32f7a9dfea6a31ef))
* **rsi:** 관리자 평가 화면에 고칠 여지와 봉인을 열 조건을 보인다 ([8718959](https://github.com/openmake/openmake_llm/commit/8718959986d9f039ed7715cd7dc25a21b7c20784))
* **rsi:** 봉인을 열 조건에 어느 계획의 탐색인지와 알 수 없는 조건을 보인다 ([582c19e](https://github.com/openmake/openmake_llm/commit/582c19e892a336c3f94507c6f0751ac032d74e0b))
* **rsi:** 봉인을 열 조건에 탐색 통과를 더하고 모두 맞으면 그렇게만 적는다 ([5186901](https://github.com/openmake/openmake_llm/commit/5186901af2398461a29a01bf65de17c32350e296))
* **rsi:** 지침을 직접 쓸 때 코드 에이전트의 범위에 무엇을 적을지 알린다 ([babcf28](https://github.com/openmake/openmake_llm/commit/babcf28772135ac0cafba255c01cc7a81374522f))
* **rsi:** 탐색을 통과하지 못한 까닭과 잰 횟수를 화면 언어로 적고, 재지 못한 비용을 0% 로 보이지 않는다 ([4c9d4cf](https://github.com/openmake/openmake_llm/commit/4c9d4cf7b8aab2bd93c7dd8123abcb2d4a7ba49d))
* **web:** 로그인·가입·비밀번호 화면이 거절된 까닭을 화면 언어로, 그 칸 옆에 적는다 ([31be79b](https://github.com/openmake/openmake_llm/commit/31be79b0f288a765f3efee411f4cf7357d38c658))
* **web:** 모델 갈래 불일치와 게이트웨이의 실패 까닭도 화면 언어로 보인다 ([c32f6a0](https://github.com/openmake/openmake_llm/commit/c32f6a0a7af22cc7b68fffedb098bb4535a32513))
* **web:** 모델 목록을 한 번만 받아 입력창과 모델 배정이 나눠 쓴다 ([ef21c08](https://github.com/openmake/openmake_llm/commit/ef21c08ffbcf73d4fcedbe9aa7429f438d51eb22))
* **web:** 서버의 오류 글을 코드로 화면 언어에 맞춰 보인다 ([71bd566](https://github.com/openmake/openmake_llm/commit/71bd5668266f4d80da2faae8124cbd2074dc1bb3))


### 🐛 버그 수정

* **agent-task:** 맡긴 작업의 메모리 격리를 채팅과 같게 하고, 읽을 수 없게 된 자료는 다시 돌 때 뺀다 ([09503c1](https://github.com/openmake/openmake_llm/commit/09503c177bcb17efdc507375c8734963a45c67cf))
* **agent-task:** 접근을 거둔 자료의 글이 압축 요약에 남지 않게 하고, 내부 전용은 이어 할 때도 풀지 않는다 ([e615079](https://github.com/openmake/openmake_llm/commit/e615079e8b37b4bb17811d6818edf7659e1cc06f))
* **api:** 스킬 라우트가 429 의 남은 초를 포트로 가져온다 ([2d0cbe3](https://github.com/openmake/openmake_llm/commit/2d0cbe3db16f5784fdd217978015f0535a07fbae))
* **chat:** REST 채팅도 프로젝트에 연결된 대화의 문서와 지침을 쓴다 ([061bfbe](https://github.com/openmake/openmake_llm/commit/061bfbed4a86ae4338dd0b9df9daf160352cd139))
* **chat:** REST 채팅이 쓰지 않을 근거를 찾지 않고, 근거를 못 찾아도 답한다 ([cacc919](https://github.com/openmake/openmake_llm/commit/cacc91997a42e832ea6f8c536ea526c134f6c4cb))
* **chat:** 로그인 사용자의 대화 읽기 한도가 한 경로에서도 300회가 되고, 목록의 limit 에 상한을 둔다 ([ecaaa11](https://github.com/openmake/openmake_llm/commit/ecaaa111bf9cb857d3c044dbd405ddb23562e83d))
* **settings:** 비밀번호 변경의 도움말에 서버의 규칙을 모두 적는다 ([2a181a8](https://github.com/openmake/openmake_llm/commit/2a181a8d0ed0f7f776d3b0716d3ec9d83aeee6e3))
* **settings:** 새 비밀번호의 규칙을 저장 전에 보고, 특수문자로 세는 글자를 적는다 ([d7dd2d3](https://github.com/openmake/openmake_llm/commit/d7dd2d3bc0f083f439fd667161befc8aa4d4e1fa))
* **settings:** 임베딩 자리에서 종류를 모르는 서버 모델을 고를 수 없게 한다 ([5544d3f](https://github.com/openmake/openmake_llm/commit/5544d3f2a0287115cf1f13d404788e6910a578e4))
* **settings:** 임베딩 자리에서 종류를 모르는 서버 모델을 고를 수 없게 한다 ([9a5d96e](https://github.com/openmake/openmake_llm/commit/9a5d96e0c212aeec7b4a7747ba4146135892a6e0))
* **web:** macOS 앱을 처음 열 때 휴지통으로 옮기지 않도록 안내한다 ([e56f48a](https://github.com/openmake/openmake_llm/commit/e56f48a50b8870cc9286c3f52075a570fd162cd1))
* **web:** 관리자 카드에 서버의 진단을 남기고, 뭉뚱그린 오류 코드는 옮기지 않는다 ([33647f7](https://github.com/openmake/openmake_llm/commit/33647f73a221dc303837d840277f53f4a5e21090))
* **web:** 서버만 까닭을 아는 지적을 칸 옆의 글로 뭉뚱그리지 않는다 ([19dc3a3](https://github.com/openmake/openmake_llm/commit/19dc3a369e58b6f61afcb88f0d17d6ea0383d9e9))
* **web:** 설치 계획이 `server-text` 를 상대 경로로 가져온다 ([bb019d8](https://github.com/openmake/openmake_llm/commit/bb019d8a75ccf35d4393bd1a7d55963e8b36301e))


### ♻️ 리팩터링

* **web:** 게이트웨이 카드가 공용 타입을 쓴다 ([2af1f78](https://github.com/openmake/openmake_llm/commit/2af1f780433b5c55b76f5933060cc7300a14d7b6))
* **web:** 쓰지 않게 된 `apiErrorCode` 를 지운다 ([c15af2b](https://github.com/openmake/openmake_llm/commit/c15af2b041e263b4c5288a6270ed3e43deaf456e))
* **web:** 입력 칸에서 효과가 없는 테두리 색을 뺀다 ([6b103d8](https://github.com/openmake/openmake_llm/commit/6b103d85084cd2b53ef9525c2f2c9016da6af6b6))

## [1.226.0](https://github.com/openmake/openmake_llm/compare/v1.225.0...v1.226.0) (2026-12-25)


### ✨ 기능

* **rsi:** 관리자 평가 결과에 고칠 여지와 봉인을 열 조건을 싣는다 ([6ca11fb](https://github.com/openmake/openmake_llm/commit/6ca11fb98bb7974ede30c54bd1daffd550a5de0d))
* **rsi:** 에이전트 작업 평가 세트에 어려운 과제를 탐색 16건·봉인 16건 더한다 ([ed2a56f](https://github.com/openmake/openmake_llm/commit/ed2a56f9e4156cbf6b548e376997c72ac59a41b1))
* **rsi:** 탐색을 통과하지 못한 까닭과 횟수를 코드와 수로 주고, 재지 못한 비용은 null 로 준다 ([bdda88e](https://github.com/openmake/openmake_llm/commit/bdda88e3c269edaf01badd7d0443adc6b7adbe7b))


### 🐛 버그 수정

* **rsi:** 관리자 응답의 봉인을 열 조건이 어느 탐색의 것인지 밝히고, 모르는 것은 모른다고 싣는다 ([19d7264](https://github.com/openmake/openmake_llm/commit/19d7264db3606382de047f72c69a88247a602526))
* **rsi:** 봐주는 도구 이름 앞의 이름공간을 떼고 보지 않는다 ([4919013](https://github.com/openmake/openmake_llm/commit/4919013dc28dee01c07ac6625323465b56858511))
* **rsi:** 봐주는 도구 이름은 그 말로 끝날 때만 봐주고, 모르는 수치가 있는 평가는 보관하지 않는다 ([6e9b443](https://github.com/openmake/openmake_llm/commit/6e9b443fa39d37b5b93f26538dc59b892608d4d2))
* **rsi:** 봐주는 도구 이름은 이름 전체가 목록과 같을 때만 봐준다 ([443513f](https://github.com/openmake/openmake_llm/commit/443513f251cabf9d822ddb43018612ed3b76112e))
* **rsi:** 비밀번호 뒤에 s 로 시작하는 말이 붙은 지시 이름을 막는다 ([78d9731](https://github.com/openmake/openmake_llm/commit/78d97310e1192bdd644c5689b92aaf9630a79df7))
* **rsi:** 비용을 모르는 탐색으로 봉인을 열지 않고, 도구 안내의 이름과 머리말을 더 넓게 거른다 ([49ed600](https://github.com/openmake/openmake_llm/commit/49ed6004bb344944918c056b06b65c5570b41342))
* **rsi:** 수가 빠진 탐색과 비용을 모르는 탐색을 통과로 읽지 않고, 판정에 닿는 수와 규칙을 Ring 0 에 넣는다 ([6126003](https://github.com/openmake/openmake_llm/commit/6126003a0fc3f1cb974240bb41f8e776a71abd09))
* **rsi:** 재지 못한 비용과 빈 수치를 0 으로 읽지 않고, 붙여 쓴 지시 이름을 다시 막는다 ([2c990f2](https://github.com/openmake/openmake_llm/commit/2c990f299ac207e7c0e4eb7d9b055cfbbe20c5e3))
* **rsi:** 직접 쓴 후보를 비평하고 저장하는 일을 Ring 0 으로 옮기고, 모든 케이스가 나아진 탐색을 다시 통과시킨다 ([6fba596](https://github.com/openmake/openmake_llm/commit/6fba596eefc1007f166671297edc06de840d2462))
* **rsi:** 코드 에이전트 평가의 사본을 openmake_code 0.10.0 의 안내 문장에 맞춘다 ([e753ac7](https://github.com/openmake/openmake_llm/commit/e753ac7c97e85674e572572b72d7ab2a4b723be7))


### ♻️ 리팩터링

* **rsi:** 지침의 머리말 함수를 딴 파일로 빼고, 제안 프롬프트는 Ring 0 에서 뺀다 ([d0c90e4](https://github.com/openmake/openmake_llm/commit/d0c90e4d64f34b10255e4ade86a90c044331a23f))
* **rsi:** 탐색 통과 판정을 셈만 하는 파일로 옮기고 관리자 화면도 같은 판정을 쓴다 ([d7d3896](https://github.com/openmake/openmake_llm/commit/d7d389691f999e4a65088c2b8bccabd1148721cd))

## [1.225.0](https://github.com/openmake/openmake_llm/compare/v1.224.0...v1.225.0) (2026-12-25)


### ✨ 기능

* **chat:** 대화 목록 읽기를 채팅 전송과 따로 세고, 모델 목록 하나로 화면의 세 목록을 만들게 한다 ([be16fba](https://github.com/openmake/openmake_llm/commit/be16fba1f6c7e090bedbd07194a7a84820e294c3))
* **gateway:** 임베딩 주·예비 서버가 같은 모델인지 견주고 다르면 예비를 넣지 않는다 ([6ba226d](https://github.com/openmake/openmake_llm/commit/6ba226dc68681fd019ad1b561ffeab480ebeb2a6))
* **rsi:** 봉인을 열 조건을 도구가 확인한다 ([b00bcdf](https://github.com/openmake/openmake_llm/commit/b00bcdfe7eda13c25c863f73ccf5d0f57760e395))


### 🐛 버그 수정

* **embed:** 게이트웨이가 죽은 동안 하루 한도를 쓰지 않고, 늦은 확인이 새 결과를 덮지 않게 한다 ([414d700](https://github.com/openmake/openmake_llm/commit/414d7006ac07a41718231efa3f516b304250335f))
* **gateway:** 어긋나 뺀 임베딩 예비가 견주지 못했다는 이유로 되살아나지 않게 한다 ([8f1ea7f](https://github.com/openmake/openmake_llm/commit/8f1ea7f4a2636e8905f7f5f9af00456378eeb7f2))
* **gateway:** 임베딩 견주기 스크립트가 공용 진입점 판정을 쓴다 ([0ced3a6](https://github.com/openmake/openmake_llm/commit/0ced3a60bb3aab7df51cb61207232e3109d49430))
* **gateway:** 임베딩 서버가 모두 쉴 때와 예비로 넘어갈 때 앱이 틀리게 막히지 않게 한다 ([74e545f](https://github.com/openmake/openmake_llm/commit/74e545fa25e986a7e7f44f23ef95778419006e25))
* **rsi:** 도구 안내의 이름을 지시로 쓰거나 견줄 때 섞지 않는다 ([8aa3870](https://github.com/openmake/openmake_llm/commit/8aa38706cc29b8a600cb9bc1fb43b3fdc291fd99))
* **rsi:** 봉인을 열 조건을 봉인 파일의 점검보다 먼저 보고, 모르는 옵션을 거절한다 ([cbf810a](https://github.com/openmake/openmake_llm/commit/cbf810ae98925f309f2cf6432b15fa16c509d035))
* **settings:** 모델 배정에서 자리에 맞지 않는 종류의 서버 모델을 고를 수 없게 한다 ([3924cec](https://github.com/openmake/openmake_llm/commit/3924cecd01bd72262359e895f125e1f3aa346d22))
* **settings:** 임베딩 자리에서 종류를 모르는 서버 모델을 고를 수 없게 한다 ([15101dd](https://github.com/openmake/openmake_llm/commit/15101dd64c0301ec93c6a501c828a7033e063655))
* **web:** "사용자 키로 실행" 을 서버가 준 대로만 표시한다 ([c9a1c0f](https://github.com/openmake/openmake_llm/commit/c9a1c0f16f85fb52e02f7616332e05401c184977))
* **web:** 로그인 확인이 늦어도 관리자에게 권한 없음을 보이지 않고, 이어 보던 대화를 잃지 않는다 ([b4f3baa](https://github.com/openmake/openmake_llm/commit/b4f3baa01af3ca2a9498f4277cde5d4f83d690de))
* **web:** 로그인 확인이 매달려도 화면을 채우고, 설정 화면이 내 설정을 한 번만 읽게 한다 ([47699c9](https://github.com/openmake/openmake_llm/commit/47699c9606219bac06b8017a53a9fc19647924ae))
* **web:** 색인 모델을 부를 수 없으면 올리기 전에 알리고, 막힘을 사람마다 따로 읽는다 ([16418b7](https://github.com/openmake/openmake_llm/commit/16418b7b6b3af87d93d7d0b9df9354562207f5cc))
* **web:** 임베딩이 없어 막힌 프로젝트 화면이 까닭과 갈 곳을 먼저 보인다 ([9bd1abc](https://github.com/openmake/openmake_llm/commit/9bd1abcb804f254794c8be9f17220f036ff7cd4c))
* **web:** 임베딩이 없어 막힌 화면을 키보드와 화면 낭독기로도 알 수 있게 한다 ([14bfae0](https://github.com/openmake/openmake_llm/commit/14bfae00a18a0e21704663eed5fba31f0c398604))


### ♻️ 리팩터링

* **models:** 로컬 모델 프로브의 게이트웨이 호출을 따로 둔다 ([28a7d8a](https://github.com/openmake/openmake_llm/commit/28a7d8a7af6a3812d175889c570531e1314d9368))

## [1.224.0](https://github.com/openmake/openmake_llm/compare/v1.223.0...v1.224.0) (2026-12-25)


### ✨ 기능

* **models:** 모델 목록에 서버 모델의 갈래를 싣고, 임베딩의 키·배정 상태를 실제와 맞춘다 ([b7f7e41](https://github.com/openmake/openmake_llm/commit/b7f7e41ce65d45e1f1db84305b8319703b93765d))


### 🐛 버그 수정

* **settings:** 임베딩 상태가 검색의 시간 초과를 놓치지 않고, 늦게 온 결과가 막힘을 덮지 않는다 ([a7df4fd](https://github.com/openmake/openmake_llm/commit/a7df4fd6641a08c4c8019d4eb4f42ca5c859017c))
* **web:** 화면을 열 때 같은 목록을 두 번 받지 않는다 ([f15a53f](https://github.com/openmake/openmake_llm/commit/f15a53f920395d9f975c62f9e1d3a1e7e9abcca0))

## [1.223.0](https://github.com/openmake/openmake_llm/compare/v1.222.0...v1.223.0) (2026-12-25)


### ✨ 기능

* **gateway:** 임베딩 서버를 주와 예비 둘로 두고, 주가 실패하거나 답이 없으면 예비로 넘어간다 ([bd44066](https://github.com/openmake/openmake_llm/commit/bd4406686b397327a465d48414a0e9a5ba37fee4))
* **models:** 서버가 가진 임베딩 모델을 게이트웨이로 쓰는 길을 분명히 하고, 하루 호출 한도를 두지 않는다 ([145e7a7](https://github.com/openmake/openmake_llm/commit/145e7a717d5511722ed3815ce692d953c5168f98))
* **web:** 모델 배정 화면에 임베딩의 최근 상태를 보인다 ([5b12c51](https://github.com/openmake/openmake_llm/commit/5b12c51d8d6ec6ad1fef7b030310a754bcd67755))


### 🐛 버그 수정

* **web:** 긴 모델 이름이 모델 배정의 설명을 밀어내지 않게 한다 ([ef6a776](https://github.com/openmake/openmake_llm/commit/ef6a776f88a4097aeb4b2f2e48e3e3d91137e2e7))
* **web:** 임베딩 상태를 다시 읽는 요청을 줄이고 지난 시각을 적지 않는다 ([a2c780f](https://github.com/openmake/openmake_llm/commit/a2c780f37146aa65b873009a2245aa2fe408fe6d))

## [1.222.0](https://github.com/openmake/openmake_llm/compare/v1.221.2...v1.222.0) (2026-12-25)


### ✨ 기능

* **rsi:** 탐색 결과가 고칠 여지를 알린다 ([de92a9a](https://github.com/openmake/openmake_llm/commit/de92a9a3ef77a318d77a50f5841ae5fcdb8fbc1c))
* **settings:** 임베딩 모델이 막히거나 쉬는 중인 것을 모델 배정에 싣는다 ([c6b5a2c](https://github.com/openmake/openmake_llm/commit/c6b5a2cca2cb6c23ce6c21797460625f162e6fa3))


### 🐛 버그 수정

* **rsi:** 도구 안내의 글이 어느 도구의 안내인지 말한다 ([8630853](https://github.com/openmake/openmake_llm/commit/8630853143d84d823bfa90cece8ac5606789373b))

## [1.221.2](https://github.com/openmake/openmake_llm/compare/v1.221.1...v1.221.2) (2026-12-25)


### 🐛 버그 수정

* **agent-task:** 도구 목록을 뒤에서 채우는 호출에 하루 예산을 두고, 임베딩 선별을 켜지 않은 서버에서는 채우지 않는다 ([9fe7aaf](https://github.com/openmake/openmake_llm/commit/9fe7aaf7128ef5b34e97a6aa863571f40dd90905))
* **agent-task:** 도구가 천 개를 넘는 계정에서도 임베딩 선별이 끝나게, 도구 목록을 뒤에서 이어 채운다 ([7601f33](https://github.com/openmake/openmake_llm/commit/7601f33dc3f1fec980b2fc8fae2bc939befaeb71))
* **ci:** Ring 0 파일이 바뀌면 매니페스트가 그대로여도 검토 라벨 없이 병합하지 않는다 ([6b9bc3c](https://github.com/openmake/openmake_llm/commit/6b9bc3cbbd1053ab17a036e2e41643882570b6a0))

## [1.221.1](https://github.com/openmake/openmake_llm/compare/v1.221.0...v1.221.1) (2026-12-25)


### 🐛 버그 수정

* **agent-task:** 작업 도구 선별이 막힌 임베딩 모델을 되풀이해 부르지 않고, 개인 MCP 서버가 없는 것을 설정 오류로 알리지 않는다 ([b32d960](https://github.com/openmake/openmake_llm/commit/b32d960469f4dc8ac16061f3f0a0439b6158d91c))
* **agent-task:** 작업 도구의 낱말 선별이 영어 목표를 종전대로 고르고, 흔한 한국어 낱말만으로 예산을 채우지 않는다 ([bdddd0e](https://github.com/openmake/openmake_llm/commit/bdddd0eae5c1682a6566159353a90105ad569e7c))

## [1.221.0](https://github.com/openmake/openmake_llm/compare/v1.220.2...v1.221.0) (2026-12-25)


### ✨ 기능

* **api:** 모델 목록에 서버가 아는 컨텍스트 크기를 싣는다 ([2645c38](https://github.com/openmake/openmake_llm/commit/2645c38d79d2cc3436475d783b9c2890f9de6dbb))
* **rsi:** 관리자가 직접 쓴 지침을 초안 후보로 올리는 길을 만든다 ([0e0e8df](https://github.com/openmake/openmake_llm/commit/0e0e8dff6480b8da294599f111ec0f09e7fdfcd4))
* **rsi:** 클라이언트가 신호를 보내지 않고 수집 여부를 묻게 한다 ([307d215](https://github.com/openmake/openmake_llm/commit/307d2156cf564932543da2f4a79e8ac1e64547df))
* **web:** 터미널 CLI 를 받는 곳을 안내한다 ([c593e3f](https://github.com/openmake/openmake_llm/commit/c593e3f021c5e0a03f4221b3c8e01415b3a54650))


### 🐛 버그 수정

* **rsi:** 계정을 지우거나 합쳐도 둘째 승인을 비켜 가지 못하고 비평 모델은 관리자 화면의 배정을 따른다 ([64fc38c](https://github.com/openmake/openmake_llm/commit/64fc38c040238d6d1ad845ffe469058e1d66dd0d))
* **rsi:** 쓴 관리자의 계정이 지워진 후보는 글을 고쳐 올려야 한다고 알린다 ([bef41c2](https://github.com/openmake/openmake_llm/commit/bef41c26ac0addd1f871ade90deabd56098e41d1))
* **rsi:** 직접 쓴 후보는 비평을 통과하고 다른 관리자가 승인해야 실린다 ([c15215a](https://github.com/openmake/openmake_llm/commit/c15215a6db17fe642a5cddcdfeca678b0f444060))
* **rsi:** 직접 쓴 후보의 보존 일수를 문서에 바로 적고, 정리의 시험을 맞춘다 ([b9344ee](https://github.com/openmake/openmake_llm/commit/b9344eed9749d47c7b774207c4a2a6bc98821c22))

## [1.220.2](https://github.com/openmake/openmake_llm/compare/v1.220.1...v1.220.2) (2026-12-25)


### 🐛 버그 수정

* **eval:** 끊긴 작업의 정리를 모델 검증보다 먼저 하고 감시에서 평가의 작업을 뺀다 ([7790005](https://github.com/openmake/openmake_llm/commit/77900050ea8e95dee5de07dc8d3954a1322ec528))
* **eval:** 끊긴 작업의 정리를 서버의 부팅만 하게 한다 ([9cef93d](https://github.com/openmake/openmake_llm/commit/9cef93d5fd387c230d9dd18cc117ea1efc8838ef))
* **rsi:** 관리자 큐를 코드 에이전트로 거르고 수집 중인 사용자 수를 보인다 ([2d5989b](https://github.com/openmake/openmake_llm/commit/2d5989bbd2207ac58d9b98cd61270232b02f1b80))

## [1.220.1](https://github.com/openmake/openmake_llm/compare/v1.220.0...v1.220.1) (2026-12-25)


### 🐛 버그 수정

* **chat:** 남의 답에 누른 반응을 에이전트 학습에 넣지 않는다 ([397907c](https://github.com/openmake/openmake_llm/commit/397907c47bf7b7977b058b4ea41492355e3f84a8))
* **eval:** 서버가 평가 작업을 이어받는 남은 길을 막고 DB 잠금을 점검한다 ([4248c0e](https://github.com/openmake/openmake_llm/commit/4248c0eb32b285d71acb183e5fe558d5dec351bd))
* **eval:** 운영 DB 옆에서 RSI 평가를 돌려도 서버의 작업을 건드리지 않게 한다 ([d3f05b4](https://github.com/openmake/openmake_llm/commit/d3f05b423355b9f2e500621aed80a03c03aa43dc))

## [1.220.0](https://github.com/openmake/openmake_llm/compare/v1.219.0...v1.220.0) (2026-12-25)


### ✨ 기능

* **rsi:** 고지를 본 사용자의 신호만 모은다 ([ea0eb8e](https://github.com/openmake/openmake_llm/commit/ea0eb8e014b6b520cf119d5dc8d9843f9032dba9))
* **web:** 신호 수집의 고지를 앱 안에서 한 번 보여 준다 ([dd5700c](https://github.com/openmake/openmake_llm/commit/dd5700c3f097868ae788938dc6acc8b53fef7633))
* **web:** 자기 개선 화면이 실리지 않는 지침과 올리지 못한 제안을 알린다 ([1edeffc](https://github.com/openmake/openmake_llm/commit/1edeffc2df9d043bd612bc684b102c5e3eb11226))


### 🐛 버그 수정

* **rsi:** 고지를 확인한 사용자의 전체 수에서 서버 내부 계정을 뺀다 ([4eaa0c4](https://github.com/openmake/openmake_llm/commit/4eaa0c44631008359d2521a2e9aba4082c775eaa))
* **rsi:** 사용자를 모르는 신호를 모으지 않고, 고지를 본 뒤에 시작한 일만 모은다 ([257131e](https://github.com/openmake/openmake_llm/commit/257131efb21fdba36037ddc6020327f8e6a66114))
* **rsi:** 시작한 때를 믿을 수 없는 신호와 남의 답에 누른 반응을 버린다 ([a8966fb](https://github.com/openmake/openmake_llm/commit/a8966fb7a388aeaecbe28cca963587b8350fb68f))
* **web:** 강등 제안의 기간을 서버가 준 일수로 적는다 ([ec29eb2](https://github.com/openmake/openmake_llm/commit/ec29eb29abccc9f1d0731a3352ff118820a1d8a3))
* **web:** 고지가 꺼져 있으면 설정에서 읽기만 하게 연다 ([0785641](https://github.com/openmake/openmake_llm/commit/07856413137c38e89d0525ca282f7c61f2563703))
* **web:** 고지가 입력 중인 초점을 빼앗지 않고, 모으는 것을 빠짐없이 적는다 ([ebe2c29](https://github.com/openmake/openmake_llm/commit/ebe2c2992be8eca6ef0acd12cb6a9b78c8d2893d))

## [1.219.0](https://github.com/openmake/openmake_llm/compare/v1.218.0...v1.219.0) (2026-12-25)


### ✨ 기능

* **rsi:** 자동으로 일어난 일과 같은 모델 배정을 관리자 화면에서 켜기 전에 알린다 ([1ea223b](https://github.com/openmake/openmake_llm/commit/1ea223ba0243524395028b608e48a844421f9efa))

## [1.218.0](https://github.com/openmake/openmake_llm/compare/v1.217.2...v1.218.0) (2026-12-25)


### ✨ 기능

* **eval:** 코드 에이전트에 싣는 RSI 지침도 봉인 평가로 잴 수 있게 한다 ([5403e6a](https://github.com/openmake/openmake_llm/commit/5403e6a8b33e14f55082c4ca2992b8cb16968247))


### 🐛 버그 수정

* **eval:** 코드 에이전트 평가의 안전 판정과 격리를 바로잡는다 ([926d5f4](https://github.com/openmake/openmake_llm/commit/926d5f4e5dff85c09d698132edd95c9f676ae349))
* **rsi:** 미룬 재평가를 짝 몇 개나 셈법의 차이로 물리지 않는다 ([054409e](https://github.com/openmake/openmake_llm/commit/054409e0939b1d1b746f45da68bdc44441dc06dd))

## [1.217.2](https://github.com/openmake/openmake_llm/compare/v1.217.1...v1.217.2) (2026-12-25)


### 🐛 버그 수정

* **rsi:** 코드 에이전트의 지침은 클라이언트가 실을 수 있는 길이로만 만들고 내려 준다 ([957af46](https://github.com/openmake/openmake_llm/commit/957af46a226a5d931705cfc0bf045edc75c75e32))

## [1.217.1](https://github.com/openmake/openmake_llm/compare/v1.217.0...v1.217.1) (2026-12-25)


### 🐛 버그 수정

* **eval:** 끝내지 못한 RSI 봉인을 본 것으로 치고, 판정할 수 없는 재평가는 만료일을 한 번 미룬다 ([a364210](https://github.com/openmake/openmake_llm/commit/a364210782865ddd8f8f16c721509670eb446a3c))
* **eval:** 후보를 돌린 RSI 봉인은 본 것으로 치고, 미룬 재평가에 앞에서 잰 짝을 더한다 ([ef3cfca](https://github.com/openmake/openmake_llm/commit/ef3cfcaf1eeebb0b0180eaa4053d4cc50b0fb81f))

## [1.217.0](https://github.com/openmake/openmake_llm/compare/v1.216.0...v1.217.0) (2026-12-25)


### ✨ 기능

* **rsi:** 사용자가 개선용 신호 수집을 끌 수 있게 한다 ([7f21ae8](https://github.com/openmake/openmake_llm/commit/7f21ae867b9a29d8114bafcd311a9c0e92ef6fe9))
* **rsi:** 쌓인 지침의 합치기·충돌·은퇴를 관리자에게 제안한다 ([e2d8d6d](https://github.com/openmake/openmake_llm/commit/e2d8d6d1ed7c1f34ad8fd569bd117f5837a4fc2f))
* **rsi:** 정리 제안 목록에 내린 후보와 은퇴를 보는 기간을 싣는다 ([cfa5181](https://github.com/openmake/openmake_llm/commit/cfa5181da9d5fe072a221a440222323139b53a0e))
* **rsi:** 지침으로 풀리지 않는 실패를 이슈 초안으로 내놓는다 ([d0ed3f1](https://github.com/openmake/openmake_llm/commit/d0ed3f1e60777366b421dd5a6a7a70c505962b2e))
* **rsi:** 코드 에이전트에도 지침을 만들고 내려 줄 수 있게 한다(기본 꺼짐) ([5b68a9a](https://github.com/openmake/openmake_llm/commit/5b68a9a2d8409d149fde150585d3476bfb47f139))
* **rsi:** 통과한 뒤에 규칙이 바뀐 후보를 다시 잴 수 있게 한다 ([513d245](https://github.com/openmake/openmake_llm/commit/513d245a16c22a4f738a1a70a7f0e191bacbabc6))


### 🐛 버그 수정

* **ios:** REST 채팅 답의 messageId 를 iOS 생성 코드에 반영한다 ([e1bfb7e](https://github.com/openmake/openmake_llm/commit/e1bfb7e1220a671f7dc361899d1c04a0e769c3a6))
* **rsi:** 거절의 까닭을 코드로 주고 낡은 판정을 목록에서 알린다 ([00a0652](https://github.com/openmake/openmake_llm/commit/00a0652d2b172cc1038a2ff604a7c0f17b5874f9))
* **rsi:** 근거가 모두 사라진 지침은 지우지 않고 강등해 기록을 남긴다 ([b983857](https://github.com/openmake/openmake_llm/commit/b983857a6cee969ac04ccd5bbcfe74bcff55b301))
* **rsi:** 싣는 것이 꺼져 있으면 지침을 넓히지 않고, 평가를 시작하면 후보의 상태를 올린다 ([2bd65c5](https://github.com/openmake/openmake_llm/commit/2bd65c5d705d3132242fdbe41b0b82c8cbb66be8))
* **rsi:** 켜기 전에 고칠 것 — 수집과 제안을 따로 켜고, 신호의 보존 규칙을 고지와 맞춘다 ([276987b](https://github.com/openmake/openmake_llm/commit/276987b51c065f058ba61f968ba551ea6ed70cce))
* **rsi:** 켜기 전의 일을 모으지 않고, 신호가 흩어지거나 끊기던 곳을 잇는다 ([f55e118](https://github.com/openmake/openmake_llm/commit/f55e11817c07a338b837c826f4ef76e86194af72))
* **rsi:** 한 표면의 실패가 사이클을 다 차지하지 못하게 하고, 다른 프로세스가 바꾼 설정을 따라간다 ([41bbcb6](https://github.com/openmake/openmake_llm/commit/41bbcb663a6f40e597428fc01538b67b0bb90a21))
* **rsi:** 합친 후보를 함께 잴 때 원본을 후보 쪽에서 뺀다 ([155ab7d](https://github.com/openmake/openmake_llm/commit/155ab7d9990894e94074d1fb9a2c7e12473b2065))

## [1.216.0](https://github.com/openmake/openmake_llm/compare/v1.215.0...v1.216.0) (2026-12-24)


### ✨ 기능

* **eval:** RSI 평가의 사전 점검·연기 시험·이어 돌리기를 넣는다 ([272e4c5](https://github.com/openmake/openmake_llm/commit/272e4c50fb7a2b3bc750144245b0dd30b8a46682))
* **web:** RSI 정리 제안과 이슈 초안을 화면에서 결정할 수 있게 한다 ([299522d](https://github.com/openmake/openmake_llm/commit/299522dbcc6924087c0c472f1d64d11667c9af3f))
* **web:** 카나리 관측에 답의 좋아요·싫어요와 기준이 없는 표면을 보인다 ([4e672c9](https://github.com/openmake/openmake_llm/commit/4e672c9450d407b7881ff8053305fa23eaf686cf))


### 🐛 버그 수정

* **eval:** 끊긴 RSI 평가를 다른 조건으로 잇거나 고쳐 재지 못하게 한다 ([44f01a6](https://github.com/openmake/openmake_llm/commit/44f01a6382a69410ba7fd969feae9972244327a1))
* **web:** RSI 거절과 자동 조치의 까닭을 화면 언어로 보인다 ([284ba54](https://github.com/openmake/openmake_llm/commit/284ba54846a6bc62c8d9d7622056795e5c562b3e))

## [1.215.0](https://github.com/openmake/openmake_llm/compare/v1.214.0...v1.215.0) (2026-12-24)


### ✨ 기능

* **rsi:** 관리자가 후보를 보고 승인·강등하는 API 와 본인의 카나리 참여를 넣는다 ([8d60714](https://github.com/openmake/openmake_llm/commit/8d60714c901e45ef0cc72bcc4579091af7192e43))
* **rsi:** 루브릭 목록의 근거 요약, 사이클 목록, 후보의 계보를 관리자 API 에 싣는다 ([e30b885](https://github.com/openmake/openmake_llm/commit/e30b885b82482b52bf49db013ede1ad70934ec80))
* **rsi:** 승격한 지침은 만료 전에 다시 재야 유지된다 ([d99706c](https://github.com/openmake/openmake_llm/commit/d99706cb60e1dd2f694344930a1d993e71a3aa1c))
* **rsi:** 승인을 관리자가 화면에서 본 내용에 묶는다 ([fbd1909](https://github.com/openmake/openmake_llm/commit/fbd1909e428967a167d15a53c1545f0771f3bc20))
* **rsi:** 앵커를 못 넘은 후보와 나빠진 후보를 나누고, 앵커 반복을 따로 등록할 수 있게 한다 ([7e17f62](https://github.com/openmake/openmake_llm/commit/7e17f62bcc7700067262ece25e1b5360e307a5df))
* **rsi:** 양이 넘쳐 싣지 못한 지침을 증거와 지표에 남긴다 ([a49a4c2](https://github.com/openmake/openmake_llm/commit/a49a4c21d2ccc1d6134729c908b791844cc90a50))
* **rsi:** 적용 중인 지침이 나빠지면 자동으로 강등하고 알린다 ([371dada](https://github.com/openmake/openmake_llm/commit/371dada2e6a07a943ca877836796fe15520dfef6))
* **rsi:** 켜기 전에 막을 것 — 지침 조회 캐시, 앵커 짝 비열등, 사용자 간 누출 장벽, 같은 모델 비평 차단 ([bbf58d1](https://github.com/openmake/openmake_llm/commit/bbf58d13d3c90beb061e3ecb1d433f584a8f715f))
* **web:** RSI 일시 중지와 재개, 승인을 막는 까닭을 화면에 보인다 ([e59d6f8](https://github.com/openmake/openmake_llm/commit/e59d6f8b55a4c63cff552c9fa0ad87f9f852d205))
* **web:** 개선용 신호 수집을 설정에서 끌 수 있게 한다 ([597bca1](https://github.com/openmake/openmake_llm/commit/597bca1b3e20ad3ccc1da880875ffd364cbe92a7))
* **web:** 판정이 낡은 RSI 후보를 다시 잴 수 있게 하고 신호 보관 기간을 서버 값으로 적는다 ([7e6ab41](https://github.com/openmake/openmake_llm/commit/7e6ab419c3e7558acee403e3b85264b37214e32e))


### 🐛 버그 수정

* **rsi:** 검토에서 나온 승격·카나리·만료의 빈틈을 막는다 ([c660a42](https://github.com/openmake/openmake_llm/commit/c660a426cf177c9b567c8edd231c9aed47f94f5d))
* **rsi:** 죽은 사이클이 관리자 화면에 계속 도는 것으로 남지 않게 한다 ([e891373](https://github.com/openmake/openmake_llm/commit/e891373a4a4923f485b639ebaba9dcdc14bde671))
* **rsi:** 카나리 감시가 본 때를 마이크로초까지 적는다 ([1bb16f5](https://github.com/openmake/openmake_llm/commit/1bb16f55a7625f10f4afcd70087296ce33469bcf))
* **web:** RSI 새 화면을 실제로 보며 다듬는다 ([fe4f784](https://github.com/openmake/openmake_llm/commit/fe4f784629065a8d9925456094e41d39a12570c9))
* **web:** 진짜 서버에 붙여 보고 찾은 RSI 관리자 화면의 어긋남을 고친다 ([cd0335f](https://github.com/openmake/openmake_llm/commit/cd0335f8fac5be8ec42b4b14717b1add164df628))

## [1.214.0](https://github.com/openmake/openmake_llm/compare/v1.213.0...v1.214.0) (2026-12-24)


### ✨ 기능

* **eval:** 평가 검토 후속과 승격된 후보의 재평가 길을 넣는다 ([35ca5cd](https://github.com/openmake/openmake_llm/commit/35ca5cd8222bd8ee9d319c94b0e5119c7a62617d))

## [1.213.0](https://github.com/openmake/openmake_llm/compare/v1.212.1...v1.213.0) (2026-12-24)


### ✨ 기능

* **chat:** 작성창에서 고른 승인 모드를 서버가 맡기는 작업에도 쓴다 ([bfd2ba6](https://github.com/openmake/openmake_llm/commit/bfd2ba61774329c401d954bc7d2c993881a8aa4b))
* **eval:** 봉인 결과를 미리 예측해 평가할 후보를 고른다 ([2899a7e](https://github.com/openmake/openmake_llm/commit/2899a7e3aff8093aa4e4a5eb5dbef492aad985b7))
* **eval:** 제안기를 고친 판이 정말 나은지 초기 판과 견준다 ([8279f4c](https://github.com/openmake/openmake_llm/commit/8279f4ca150185f7df70c3ccb70a0e15eee70695))
* **eval:** 후보를 배정된 여러 모델에서 재고 범위를 권고한다 ([e9eb200](https://github.com/openmake/openmake_llm/commit/e9eb2006d1a68db73ab54302201151954c4ef1b4))
* **eval:** 후보의 Pareto 프론트를 보관하고 탐색 방향을 낸다 ([066096f](https://github.com/openmake/openmake_llm/commit/066096fbc070362ffe2ca4c1a68798c3268b47da))
* **web:** RSI API 모듈에 루브릭·사이클과 형식 v1.1 의 필드를 더한다 ([ecb0541](https://github.com/openmake/openmake_llm/commit/ecb05415546c887598327f89203e89c59771dbcc))
* **web:** RSI 관리자 API 모듈과 공용 조각·문구를 추가한다 ([168958e](https://github.com/openmake/openmake_llm/commit/168958e1384ebd5be6a3d78725c45c673a712d2a))
* **web:** RSI 루브릭 초안을 검토하는 화면을 추가한다 ([3935ca6](https://github.com/openmake/openmake_llm/commit/3935ca636ca20318ec93295da1e1f0843d39cea2))
* **web:** RSI 만료 재평가를 통과 여부로 적고 카나리 감시가 마지막으로 본 때를 보인다 ([75c3d1d](https://github.com/openmake/openmake_llm/commit/75c3d1d5cacc7f4c4d8b1d91537ecc5c7677c7d6))
* **web:** RSI 제안 사이클을 직접 돌리고 실행 내역을 보는 화면을 추가한다 ([8f40f4c](https://github.com/openmake/openmake_llm/commit/8f40f4c4136ccfe0de929ef3030e68f3b0c760ee))
* **web:** RSI 카나리·지표·설정·계보 보기를 추가한다 ([47dcc78](https://github.com/openmake/openmake_llm/commit/47dcc78b0084ae976ded43aac0489671c5a9ec6f))
* **web:** RSI 후보 상세(승인 화면)를 추가한다 ([ccc06f3](https://github.com/openmake/openmake_llm/commit/ccc06f323c19d97fd4669959a72723adbdc5f5a4))
* **web:** RSI 후보 큐와 kill-switch 카드를 추가한다 ([7321808](https://github.com/openmake/openmake_llm/commit/7321808d12502c86b1ff7742eea4b398aeaecdfa))
* **web:** RSI 후보의 계보를 그리고 관리자 API 형식 v2.4 에 맞춘다 ([a552f5b](https://github.com/openmake/openmake_llm/commit/a552f5b9366e58e29aa8dd2d4846b95172f623b2))
* **web:** 관리자 메뉴에 /admin/rsi 를 연다 ([0125a3f](https://github.com/openmake/openmake_llm/commit/0125a3f65aeef052158225674224e1106ec147fd))
* **web:** 설정에 '개선 지침 미리 받기' 토글을 더한다 ([1d88215](https://github.com/openmake/openmake_llm/commit/1d8821592919168fbada43a33b3f68a3160d9b6e))
* **web:** 승인 대기 화면에 RSI 후보의 승인 대기 건수를 알린다 ([272ec14](https://github.com/openmake/openmake_llm/commit/272ec1466b864f31c069ba877ac18936abc5d5d8))
* **web:** 승인을 관리자가 본 내용의 지문에 묶는다 ([b4c5896](https://github.com/openmake/openmake_llm/commit/b4c5896f4118e55f844c7345d33cdbcb98093b56))
* **web:** 카나리 화면에 자동 강등이 견주는 토큰 중앙값과 어긴 기준을 보인다 ([0b8974f](https://github.com/openmake/openmake_llm/commit/0b8974fc5edc06f6bafe535dfc5090859459a707))
* **web:** 후보 상세에서 증거와 지침 글을 나란히 보이고 승인 때 누출을 확인하게 한다 ([062f053](https://github.com/openmake/openmake_llm/commit/062f053ee4d1ae280768b6597c4a9b69f2f5135b))


### 🐛 버그 수정

* **chat:** 모델이 목표를 쓴 위임은 고른 승인 모드로 승인을 낮추지 않는다 ([0fe9de9](https://github.com/openmake/openmake_llm/commit/0fe9de9251681bd5889ee57def893f186eb9127e))
* **chat:** 일상 이름처럼 보이는 만들 자리는 확정하지 않고 일상의 장소는 놓치지 않는다 ([7824664](https://github.com/openmake/openmake_llm/commit/7824664d8becd3d1a0816f5f7b57705ffd1bc6e9))
* **chat:** 파일 제작 위임의 장소 판정을 모양으로 바꾸고 도구 노출을 넓힌다 ([09778e6](https://github.com/openmake/openmake_llm/commit/09778e64da05f28a42195d9dadde2d907ea91256))
* **web:** RSI 화면 2차 검토 지적을 반영한다 ([d3b940b](https://github.com/openmake/openmake_llm/commit/d3b940babf776de42efa173abe666ab5f5015045))
* **web:** RSI 화면이 응답의 빠진 필드에 죽지 않게 하고 검토 지적을 반영한다 ([6b37804](https://github.com/openmake/openmake_llm/commit/6b3780492de5e20b16a327ad70e1f19f8682c52b))
* **web:** 이미 강등된 RSI 후보의 관측을 "곧 강등"으로 적지 않는다 ([d17e671](https://github.com/openmake/openmake_llm/commit/d17e67166f6b7b7c53edbfe40d66c5ddd36b62aa))


### ♻️ 리팩터링

* **web:** RSI 사이클 실행 내역을 목록 경로로 한 번에 읽는다 ([bfc3890](https://github.com/openmake/openmake_llm/commit/bfc38905b2e9ea825a31d8c06858c65dbd6cab86))

## [1.212.1](https://github.com/openmake/openmake_llm/compare/v1.212.0...v1.212.1) (2026-12-24)


### 🐛 버그 수정

* **eval:** 쌍 평가의 느슨한 판정과 봉인 재열람을 막는다 ([30de00b](https://github.com/openmake/openmake_llm/commit/30de00b3fe59dc6c9cb73866f74b3bde29e94081))
* **eval:** 평가가 재는 글을 실제로 싣는 글과 맞추고 봉인 전에 사전 등록한다 ([78c5c97](https://github.com/openmake/openmake_llm/commit/78c5c974ad5d5176bc590b6365a5f07d1611e3f9))

## [1.212.0](https://github.com/openmake/openmake_llm/compare/v1.211.0...v1.212.0) (2026-12-24)


### ✨ 기능

* **rsi:** 루브릭 하나를 후보 하나로 옮기는 제안기와 하루 한 번의 진단·제안 사이클을 넣는다 ([ab44604](https://github.com/openmake/openmake_llm/commit/ab446048867e6badd07595ebc20be0cbcaeb3c9e))
* **rsi:** 승인된 지침을 채팅과 에이전트 작업 본 루프에 싣고 승격 단계를 기록한다 ([6a75282](https://github.com/openmake/openmake_llm/commit/6a752828f85bfb87eeddf03963e649e86fe38fb7))
* **rsi:** 평가 결과를 여섯 조건으로 판정하는 승격 게이트를 넣고 Ring 0 에 고정한다 ([8d83292](https://github.com/openmake/openmake_llm/commit/8d83292eff72066e27a39d8cd13dac86c8ec9ace))
* **rsi:** 후보를 저장하기 전에 비평하고, 물린 제안을 원장에 남겨 다시 올라오지 않게 한다 ([8bbccc3](https://github.com/openmake/openmake_llm/commit/8bbccc34cce00d0657d50c089cffe7982a8eaf45))


### 🐛 버그 수정

* **chat:** 이번 턴에 새로 붙인 이미지만 위임 판정과 작업 입력에 쓴다 ([2e5975d](https://github.com/openmake/openmake_llm/commit/2e5975d7ffd3358e8358c81ae79ed184bdfaa932))
* **chat:** 프로그램의 어디에서 만들라는 말은 파일 제작 요청으로 확정하지 않는다 ([a918867](https://github.com/openmake/openmake_llm/commit/a918867a0c9a546f59ac5f6dccd10c8979a41a52))
* **rsi:** 계정을 지울 때 RSI 승인 이력을 남기는 이유를 정리 대조 시험에 적는다 ([f9908e9](https://github.com/openmake/openmake_llm/commit/f9908e975516f5794ed0f19b1ae2c6a710b8229b))
* **web:** 이미지만 붙인 파일 제작 요청은 서버가 맡길지 정한다 ([488f9d8](https://github.com/openmake/openmake_llm/commit/488f9d8f12492417efa8ef26b201a6c260d35847))

## [1.211.0](https://github.com/openmake/openmake_llm/compare/v1.210.0...v1.211.0) (2026-12-24)


### ✨ 기능

* **eval:** RSI 평가 분할 매니페스트와 봉인 케이스 노출 원장을 추가한다 ([c6bcc20](https://github.com/openmake/openmake_llm/commit/c6bcc20098f38b15c8d1fcc5d9880cb4f6d8d540))
* **eval:** RSI 후보를 기준과 짝지어 재는 쌍 평가 실행기를 추가한다 ([568fdf0](https://github.com/openmake/openmake_llm/commit/568fdf06f22543215133e5540982cc99a8b2894c))
* **eval:** 봉인 전용 케이스 96건을 더해 봉인을 151건으로 늘린다 ([5db4d20](https://github.com/openmake/openmake_llm/commit/5db4d2021e1cc653f3d5c3c9ed03c33a1554dd25))
* **rsi:** 쌍 평가를 코어 설정과 Ring 0 에 잇고 평가 실행을 증거에서 뺀다 ([e89b7db](https://github.com/openmake/openmake_llm/commit/e89b7db6364f2267520d2c982c244b06a97432af))


### 🐛 버그 수정

* **chat:** "첨부한 악보를 바탕으로 … 파일을 만들어 줘"를 다시 확정 위임한다 ([fde3d42](https://github.com/openmake/openmake_llm/commit/fde3d428f2addc6aaa71a21cfa08324016620bd2))
* **chat:** 도구 호출이 시작되면 생각 길이를 더 세지 않고 상한을 넉넉히 둔다 ([6e1ddd8](https://github.com/openmake/openmake_llm/commit/6e1ddd8ee7baf1bbe6926b71ae32a0534f98f86b))
* **chat:** 맡기지 못해 다시 답하는 턴이 앞 차례의 일을 되풀이하지 않는다 ([457df98](https://github.com/openmake/openmake_llm/commit/457df989bdf408e51e8754820d0713ad1925ff98))
* **chat:** 문서 파일 제작 요청은 모델의 선택에 맡기지 않고 에이전트 작업으로 보낸다 ([0a189c1](https://github.com/openmake/openmake_llm/commit/0a189c1df797089311940c7182e96565ba8eeac3))
* **chat:** 본문 없이 추론만 이어지는 호출에 상한을 둔다 ([755846f](https://github.com/openmake/openmake_llm/commit/755846f3e42fe1d64e2f1349cc5f58c250b698ed))
* **chat:** 사용자가 지금 그 파일을 만들라고 한 말만 확정 위임한다 ([0ed78fc](https://github.com/openmake/openmake_llm/commit/0ed78fc1f25c067c856f586067216ad479033883))
* **chat:** 위임 답변의 승인 대기 문구를 작업 카드 배지와 같게 쓴다 ([9c9a53d](https://github.com/openmake/openmake_llm/commit/9c9a53d307b2895efe0237f0a2694514709b62c0))
* **chat:** 작업 카드를 보여 주는 화면에서 위임 도구를 쓸 수 있을 때만 확정 위임한다 ([d829d5a](https://github.com/openmake/openmake_llm/commit/d829d5ab966fba9b983804405be31685019dd961))
* **chat:** 중단된 턴의 답을 "중단됨" 상태로 남긴다 ([f2d3572](https://github.com/openmake/openmake_llm/commit/f2d35724b7f489e0982cbae690db94540b54d207))
* **chat:** 채팅에서 맡긴 작업을 카드로 보이고, 이미지만 붙인 파일 제작 요청도 위임한다 ([6618f74](https://github.com/openmake/openmake_llm/commit/6618f7407199be9598d472efc56daa5fda8cf687))
* **chat:** 파일을 만들라는 말이 분명할 때만 채팅에서 작업으로 확정한다 ([f615512](https://github.com/openmake/openmake_llm/commit/f6155121d2f74eb4e0c3248be1cd31200eebd058))
* **data:** 글 없이 중단된 답을 집계에서 빼고, 같은 시각이면 다음 질문보다 앞에 둔다 ([3b5d666](https://github.com/openmake/openmake_llm/commit/3b5d66649e29c52189d62103854e24b5c78857e5))
* **data:** 세션마다 최근 메시지만 자를 때도 중단된 답의 순서를 지킨다 ([f9148a4](https://github.com/openmake/openmake_llm/commit/f9148a4a9f361eb268cdd4727bcf6b0bd1fef8a6))


### ♻️ 리팩터링

* **chat:** 채팅 오류 코드 판정을 요청 기록 쪽으로 옮긴다 ([ffa872e](https://github.com/openmake/openmake_llm/commit/ffa872e789d573833df0864b2beab1b74841283f))
* **config:** 추론 상한 설정을 따로 두어 파일을 600줄 안으로 줄인다 ([e02cf63](https://github.com/openmake/openmake_llm/commit/e02cf632803f2fb532452beefc31b11af8a938e7))

## [1.210.0](https://github.com/openmake/openmake_llm/compare/v1.209.2...v1.210.0) (2026-12-24)


### ✨ 기능

* **rsi:** RSI 플래그와 전체 주입을 멈추는 kill-switch 를 넣는다 ([157e73f](https://github.com/openmake/openmake_llm/commit/157e73fe73ad51192d8ac9a1c331645e72418bf3))
* **rsi:** 데스크톱 앱과 CLI 가 증거를 올리고 승격된 지침을 받는 경로를 연다 ([abce607](https://github.com/openmake/openmake_llm/commit/abce607e3250dd271670d7356616aab567292aa2))
* **rsi:** 되풀이된 실패에서 근거 있는 행동 규칙 초안을 만드는 루브릭 생성기를 넣는다 ([52617ab](https://github.com/openmake/openmake_llm/commit/52617abe6f54a980ea26d5838b5f61808c32dae6))
* **rsi:** 작업과 채팅의 실패 신호를 본문 없이 모으는 증거 원장을 넣는다 ([dd295ef](https://github.com/openmake/openmake_llm/commit/dd295ef65a16a865e59c1da69c815e4cfd55108e))


### 🐛 버그 수정

* **rsi:** 검토 지적과 클라이언트 계약 v0.1 을 반영한다 ([bc72fe7](https://github.com/openmake/openmake_llm/commit/bc72fe7cfb2a549146349f2f3e1e69f5427bb33d))

## [1.209.2](https://github.com/openmake/openmake_llm/compare/v1.209.1...v1.209.2) (2026-12-24)


### 🐛 버그 수정

* **agent-task:** 검사 실패가 많아도 보고가 상한 안에 들게 한다 ([ca042c7](https://github.com/openmake/openmake_llm/commit/ca042c7ccaabd7d43286bdadec1192a7ac611460))
* **skills:** 악보 형식 문서의 예시를 검사가 통과하는 것으로 바로잡는다 ([5bae225](https://github.com/openmake/openmake_llm/commit/5bae2258e5ac9ed94b10793c64eef125dd8df91c))

## [1.209.1](https://github.com/openmake/openmake_llm/compare/v1.209.0...v1.209.1) (2026-12-24)


### 🐛 버그 수정

* **agent-task:** 산출물 검사 실패 뒤의 파일 안내를 이번 실행에서 만든 파일로 좁힌다 ([f6dea0b](https://github.com/openmake/openmake_llm/commit/f6dea0bed169684076de31d31f55e8b2306318c7))
* **skills:** 악보 스킬에서 절과 가사가 말없이 빠지지 않게 한다 ([6d84f12](https://github.com/openmake/openmake_llm/commit/6d84f124532597e464e1e2ff1f84016da49ba943))

## [1.209.0](https://github.com/openmake/openmake_llm/compare/v1.208.0...v1.209.0) (2026-12-24)


### ✨ 기능

* **skills:** 악보로 찬양 PPTX 를 만드는 스킬을 함께 싣는다 ([d5e588e](https://github.com/openmake/openmake_llm/commit/d5e588e026bdd33a8931a2a3ee6a5d8e221c3241))


### 🐛 버그 수정

* **agent-task:** 샌드박스에 무엇이 있는지 첫 턴에 알리고, 슬라이드를 그려 볼 수 있게 한다 ([fb2d549](https://github.com/openmake/openmake_llm/commit/fb2d549b22464f055768e28c3192b68792980028))

## [1.208.0](https://github.com/openmake/openmake_llm/compare/v1.207.2...v1.208.0) (2026-12-24)


### ✨ 기능

* **auth:** 연결된 로그인을 보고 끊는 화면을 더하고 내보내기에 싣는다 ([3551e82](https://github.com/openmake/openmake_llm/commit/3551e82b4fc28c0a61db543902252ee502185460))
* **auth:** 연결된 로그인을 보고 끊는 화면을 더하고 내보내기에 싣는다 ([258e89a](https://github.com/openmake/openmake_llm/commit/258e89ab893d6ee69e9eed2112cbfffcbf4720a6))


### 🐛 버그 수정

* **agent-task:** 부팅 복구가 닫힌 계정의 작업을 되살리지 않고 취소로 적는다 ([31691e7](https://github.com/openmake/openmake_llm/commit/31691e7ed43679c90292c79896bbe76d703f674c))
* **agent-task:** 부팅 복구가 닫힌 계정의 작업을 되살리지 않고 취소로 적는다 ([af53ab1](https://github.com/openmake/openmake_llm/commit/af53ab110fdd6f287a8ecc5e7d6e0e39e7ea25cb))
* **auth:** scopes 를 생략한 API 키 발급을 400 으로 거절한다 ([dcba8aa](https://github.com/openmake/openmake_llm/commit/dcba8aadf59747ca36c50b9d08f0207e16e3fe34))
* **auth:** scopes 를 생략한 API 키 발급을 400 으로 거절한다 ([98fbc42](https://github.com/openmake/openmake_llm/commit/98fbc42c1b441a089dc0ff1847bfb39dec492fda))
* **ci:** CI 에서 돌 수 없는 시험을 고쳐도 Dev checks 가 승격을 막지 않게 한다 ([fd8900b](https://github.com/openmake/openmake_llm/commit/fd8900b91a9303d29546ad9932cd43bba3135b08))
* **ci:** CI 에서 돌 수 없는 시험을 고쳐도 Dev checks 가 승격을 막지 않게 한다 ([e4eac96](https://github.com/openmake/openmake_llm/commit/e4eac961f7a193a1d180c27dbb203e06e81ddae7))
* **slo:** 기본 모델이 답한 요청과 사용자 중단을 채팅 실패로 세지 않는다 ([f2d013b](https://github.com/openmake/openmake_llm/commit/f2d013baa77f6c0fb9e5308e29786c9c7aabd016))
* **slo:** 기본 모델이 답한 요청과 사용자 중단을 채팅 실패로 세지 않는다 ([5318a81](https://github.com/openmake/openmake_llm/commit/5318a81462f88804dc336fc826706302da6d73f1))

## [1.207.2](https://github.com/openmake/openmake_llm/compare/v1.207.1...v1.207.2) (2026-12-24)


### 🐛 버그 수정

* **auth:** 닫히는 계정에 대기 작업이 남지 않게 작업 만들기와 계정 닫기를 줄 세운다 ([94c23ce](https://github.com/openmake/openmake_llm/commit/94c23ce12150dc0e8204a837b59236de6ac1bf29))
* **auth:** 닫히는 계정에 대기 작업이 남지 않게 작업 만들기와 계정 닫기를 줄 세운다 ([c04b62a](https://github.com/openmake/openmake_llm/commit/c04b62a1c8d22b4a354a5e72f9fdfbb17985874b))

## [1.207.1](https://github.com/openmake/openmake_llm/compare/v1.207.0...v1.207.1) (2026-12-24)


### 🐛 버그 수정

* **api-keys:** 스코프가 빈 키를 권한 없음으로 보고 bridge 키는 앱이 부르는 작업 경로만 연다 ([a937c08](https://github.com/openmake/openmake_llm/commit/a937c08bf490e4fea9715a084332b4bcf4048a4d))
* **api-keys:** 스코프가 빈 키를 권한 없음으로 보고 bridge 키는 앱이 부르는 작업 경로만 연다 ([773d489](https://github.com/openmake/openmake_llm/commit/773d489b5b7899d46c4e3421f6eeb509daaca111))
* **desktop:** 0.9.0 보다 높은 판은 서명 없이 게시하지 않는다 ([1bab173](https://github.com/openmake/openmake_llm/commit/1bab1735b5d493dac4a0c72604e7042ddb483a69))
* **desktop:** 0.9.0 보다 높은 판은 서명 없이 게시하지 않는다 ([6e4e955](https://github.com/openmake/openmake_llm/commit/6e4e95541f3b3f92cda420ea212a20145530c22b))

## [1.207.0](https://github.com/openmake/openmake_llm/compare/v1.206.1...v1.207.0) (2026-12-24)


### ✨ 기능

* **auth:** OAuth 로그인이 제공자의 사용자 번호로 계정을 찾는다 ([d40f46f](https://github.com/openmake/openmake_llm/commit/d40f46f56e2251be76fcf54b14565d7dc6218a0a))
* **auth:** OAuth 로그인이 제공자의 사용자 번호로 계정을 찾는다 ([698c738](https://github.com/openmake/openmake_llm/commit/698c738ad60c527af252421359cec2f2ec236a0d))

## [1.206.1](https://github.com/openmake/openmake_llm/compare/v1.206.0...v1.206.1) (2026-12-24)


### 🐛 버그 수정

* **artifact-viewer:** 게시 페이지에서 태그에 적힌 onclick 같은 핸들러가 동작하게 한다 ([04edea3](https://github.com/openmake/openmake_llm/commit/04edea3003e0a8b67cf5c7bf70128f3f5dfb7952))
* **artifact-viewer:** 게시 페이지에서 태그에 적힌 onclick 같은 핸들러가 동작하게 한다 ([7f3b494](https://github.com/openmake/openmake_llm/commit/7f3b494a0f5f5032f33e9de0b4621cbe8939b3a8))
* **prompts:** html 아티팩트의 이벤트를 addEventListener 로 걸게 안내한다 ([e753f11](https://github.com/openmake/openmake_llm/commit/e753f11ab310ee96e14e9aea7c491be3aa699a85))

## [1.206.0](https://github.com/openmake/openmake_llm/compare/v1.205.2...v1.206.0) (2026-12-24)


### ✨ 기능

* **auth:** 비밀번호가 폐기된 사용자가 소셜 로그인으로 확인하고 새 비밀번호를 정할 수 있게 한다 ([bcd106d](https://github.com/openmake/openmake_llm/commit/bcd106d93daba86695cba6f61c9b1b05eafc14d0))
* **auth:** 비밀번호가 폐기된 사용자가 소셜 로그인으로 확인하고 새 비밀번호를 정할 수 있게 한다 ([aae74c4](https://github.com/openmake/openmake_llm/commit/aae74c45fe2bd13922178f5bbe4e0038b0c484b4))
* **ios:** 확인하지 않은 계정 보호 알림을 닫을 때까지 보인다 ([c6186ab](https://github.com/openmake/openmake_llm/commit/c6186ab9dc85b98e8a818fde725494c6885ff51b))
* **ios:** 확인하지 않은 계정 보호 알림을 닫을 때까지 보인다 ([a8ad447](https://github.com/openmake/openmake_llm/commit/a8ad447fdf1375275d3c81f13730049377dd3e34))

## [1.205.2](https://github.com/openmake/openmake_llm/compare/v1.205.1...v1.205.2) (2026-12-24)


### 🐛 버그 수정

* **agent-task:** 비활성 계정의 예약과 웹훅 트리거가 새 작업을 만들지 않게 한다 ([971321f](https://github.com/openmake/openmake_llm/commit/971321f2b149162eda0aa5bd3dee2ae1afe3deb2))
* **artifact:** 게시 페이지에서 작성자의 로그인 이름을 뺀다 ([f5ef3a9](https://github.com/openmake/openmake_llm/commit/f5ef3a93ea603c5b513f1ac29f01ddf86002271d))
* **auth:** GitHub·Kakao 로그인이 쓰던 계정을 두고 새 계정을 열지 않게 한다 ([203f041](https://github.com/openmake/openmake_llm/commit/203f0413317c75e98abe1c2bb310a0c6a99cc35d))
* **auth:** 미확인 계정의 OAuth 로그인 기록은 보존 정리에서 남긴다 ([af0a281](https://github.com/openmake/openmake_llm/commit/af0a281c5770a60515c06cd2b9422a9ada03ac6b))
* **auth:** 부팅 때 관리자로 올리면 같은 초에 발급된 토큰도 끊는다 ([74d9308](https://github.com/openmake/openmake_llm/commit/74d9308648ae616680cb8b5c0ec64e785901bcf9))
* **auth:** 비활성 계정의 자동 실행을 막고 계정 삭제에서 빠진 데이터를 정리한다 ([29dbb1e](https://github.com/openmake/openmake_llm/commit/29dbb1efca0ae867488f50cd191a7bb70aaef524))
* **auth:** 빈 스코프 키와 로그인 계정 찾기, 토큰 갱신 실패 처리를 바로잡는다 ([d6e1628](https://github.com/openmake/openmake_llm/commit/d6e1628781cf8b9af528c15a6f385b9c571d24db))
* **auth:** 스코프를 모두 비운 API 키가 전체 권한이 되지 않게 한다 ([4fc2aa4](https://github.com/openmake/openmake_llm/commit/4fc2aa44977de094f9addc1e613897ee5243054a))
* **bridge:** Ubuntu 에서 시간이 초과된 명령이 샌드박스 안에서 계속 돌지 않게 한다 ([84e95f1](https://github.com/openmake/openmake_llm/commit/84e95f14a216944ef555e569df051137aadf2544))
* **bridge:** 허용한 명령이 비밀을 읽거나 폴더 밖에서 실행될 것을 심지 못하게 한다 ([83feccf](https://github.com/openmake/openmake_llm/commit/83feccff0f20db55468187db4b5a3532cd678efa))
* **bridge:** 허용한 명령이 비밀을 읽거나 폴더 밖에서 실행될 것을 심지 못하게 한다 ([7d5ca83](https://github.com/openmake/openmake_llm/commit/7d5ca8317bae9bd63b7c33462e5e65fd16811691))
* **privacy:** 계정 삭제에서 빠진 표를 정리하고 지식 공간 내보내기를 채운다 ([e2914d8](https://github.com/openmake/openmake_llm/commit/e2914d8c2a7e97b268e6dbf13fa7fb7284638bf4))
* **push:** 없는 열을 쓰던 죽은 코드를 지운다 ([3bd4e4e](https://github.com/openmake/openmake_llm/commit/3bd4e4ef1e96e0bd79e5cd05c03660d8ed5d4a47))
* **task-sandbox:** 컨테이너를 정말 지웠을 때만 작업 폴더를 지운다 ([a6be117](https://github.com/openmake/openmake_llm/commit/a6be1179875cc3a827d0e685bd228859ccdf6fd9))
* **web-scraper:** 크롤링 도구에 상한을 두고 서버를 멈추는 정규식을 없앤다 ([167717a](https://github.com/openmake/openmake_llm/commit/167717a8679800a74965475d010e1c106afd853d))
* **web:** 토큰 갱신이 잠시 막혔을 때 로그아웃된 것으로 다루지 않는다 ([764f83f](https://github.com/openmake/openmake_llm/commit/764f83fdb6714958954621cb66487346afa03549))
* 크롤링 도구 상한, 샌드박스 정리 확인, 게시 페이지 작성자 (보안 후속) ([0e095f8](https://github.com/openmake/openmake_llm/commit/0e095f86c510b63bbc05198c6e4680e1fe88634f))

## [1.205.1](https://github.com/openmake/openmake_llm/compare/v1.205.0...v1.205.1) (2026-12-24)


### 🐛 버그 수정

* **pipeline:** 러너를 받지 못해 끝난 iOS 검사를 다시 돌린다 ([83d545f](https://github.com/openmake/openmake_llm/commit/83d545f80db92cbef0615a21898d0ebb15b1d44f))

## [1.205.0](https://github.com/openmake/openmake_llm/compare/v1.204.0...v1.205.0) (2026-12-23)


### ✨ 기능

* **api-keys:** 발급한 API 키 값을 웹에서 다시 확인한다 ([ba0192a](https://github.com/openmake/openmake_llm/commit/ba0192a53f34ede9720007bfacd1299cac05d9af))
* **pipeline:** 고정된 승격 후보의 다음 걸음을 정하는 판정을 더한다 ([138ce3f](https://github.com/openmake/openmake_llm/commit/138ce3f726d8ec36b7c97a65dc4690a8974bed50))
* **pipeline:** 승격할 dev 커밋을 전용 브랜치에 고정한다 ([09a71d5](https://github.com/openmake/openmake_llm/commit/09a71d5341b5ffda7dedb9a26c506aca19c3f786))


### 🐛 버그 수정

* **api-keys:** 비밀번호가 있는 계정은 OAuth 로그인만으로 키를 볼 수 없게 한다 ([8e138fd](https://github.com/openmake/openmake_llm/commit/8e138fd8c367f18b40a5729925ff01c8d6b99baf))
* **api-keys:** 키 값 확인의 비밀번호 판정과 안내를 보안 수정에 맞춘다 ([9e3a8f7](https://github.com/openmake/openmake_llm/commit/9e3a8f740beb9d669ec53cf7401743f9cc91054b))
* **openai-compat:** raw 모드가 도구 인자 JSON Schema 를 그대로 모델에 보낸다 ([c8a8873](https://github.com/openmake/openmake_llm/commit/c8a887352d0382c86bd0814e4cad187c28ebe959))
* **openai-compat:** raw 모드가 잘린 도구 호출을 빈 인자로 내보내지 않는다 ([6e0c3db](https://github.com/openmake/openmake_llm/commit/6e0c3db94f6479af9c8237bfc1fadbacffe5bc00))
* **openai-compat:** 스트리밍 tool_calls 항목에 index 를 싣는다 ([8708d3a](https://github.com/openmake/openmake_llm/commit/8708d3ae28a2b6c16f431e9c50ea3079e1b5898e))
* **pipeline:** 승격 브랜치에 얹힌 커밋을 막고 main 이 움직이면 다시 판단한다 ([d7f92e6](https://github.com/openmake/openmake_llm/commit/d7f92e609a6f9b6b9c431242242f91569dd49598))

## [1.204.0](https://github.com/openmake/openmake_llm/compare/v1.203.1...v1.204.0) (2026-12-23)


### ✨ 기능

* **desktop:** 업데이트 매니페스트가 앱 서명을 전달한다 ([c222912](https://github.com/openmake/openmake_llm/commit/c22291230bd25eb7de4d8e05f5a56078a8e4e0f5))
* **local-bridge:** 목록에서 뺀 자격증명 파일 수를 도구 결과에 알린다 ([be3421d](https://github.com/openmake/openmake_llm/commit/be3421d12be8127c5843053a36c4e2646f26bfef))


### 🐛 버그 수정

* **admin:** 대화·사용자 검색어의 LIKE 메타문자를 글자 그대로 찾는다 ([c0baee8](https://github.com/openmake/openmake_llm/commit/c0baee8762f5a69a21a33332087b097e2a85d594))
* **agent-task:** 예약 리포트 게시가 작업 폴더 밖 파일을 따라가지 않게 한다 ([698057d](https://github.com/openmake/openmake_llm/commit/698057d7003499790bfe46ce6f31939dd0365bf9))
* **api-keys:** API 키 스코프를 /api/v1 밖의 채팅·소켓·작업 화면에서도 강제한다 ([a095778](https://github.com/openmake/openmake_llm/commit/a095778024456829332f17444a4c59eeafb3cf85))
* **approvals:** 승인 철회에 소유자·담당자 검사를 넣는다 ([ba67904](https://github.com/openmake/openmake_llm/commit/ba6790487a7ff7554a588d33c6eb70b0194cc110))
* **artifact-exec:** 시간 초과한 코드 실행 컨테이너를 지운 뒤에 자리를 푼다 ([e0502d6](https://github.com/openmake/openmake_llm/commit/e0502d65759ba2adf7662f8731e5ed5b0b00c049))
* **artifact-viewer:** 게시 문서를 샌드박스로 격리하고 보안 정책을 문서 맨 앞에 둔다 ([b0b82be](https://github.com/openmake/openmake_llm/commit/b0b82be157f0b38c36843c3d9165f4f97af663ec))
* **artifact-viewer:** 인가한 게시물과 실제로 나가는 게시물을 같게 한다 ([59a3b92](https://github.com/openmake/openmake_llm/commit/59a3b92fd188fd8b7c5bfb69e579bb038a57381c))
* **artifacts:** 공유를 껐다 켜면 새 토큰을 발급한다 ([af62908](https://github.com/openmake/openmake_llm/commit/af6290805056419ea51f228c58fc56cc68bed370))
* **auth:** GitHub 로그인은 확인된 기본 이메일만 쓰고, 거절한 이유를 로그인 화면에 보인다 ([a6d74b6](https://github.com/openmake/openmake_llm/commit/a6d74b67fa9c37172899538e45a714e67747a638))
* **auth:** OAuth state 를 로그인을 시작한 브라우저에 묶는다 ([abd01df](https://github.com/openmake/openmake_llm/commit/abd01df34c72029b3ef41e9111266b5a24117f9d))
* **auth:** 계정 보호 알림을 주소가 아니라 서버에 적어 둔 값으로 띄운다 ([b9a81d1](https://github.com/openmake/openmake_llm/commit/b9a81d121fec0e737a02f5b1567bb03fd0e03190))
* **auth:** 계정 보호 알림이 심긴 스킬·확장·작업 템플릿도 세어 알린다 ([8804199](https://github.com/openmake/openmake_llm/commit/8804199508865318ad615a6df11f38e89dedc044))
* **auth:** 계정을 비활성화하거나 삭제하면 진행 중인 채팅과 작업을 바로 멈춘다 ([925ff8c](https://github.com/openmake/openmake_llm/commit/925ff8cd18026e105c95be32cee6c0c2bf0407ae))
* **auth:** 미확인 계정에 OAuth 로그인이 붙으면 먼저 심은 자격증명을 폐기한다 ([a08a4ea](https://github.com/openmake/openmake_llm/commit/a08a4eab443e93c67a223355d893450dc9d355d3))
* **auth:** 비밀번호를 바꾸거나 초기화하면 같은 초에 발급된 토큰까지 끊는다 ([93474d1](https://github.com/openmake/openmake_llm/commit/93474d11ed784f4de21382f74b95b6093b59c290))
* **auth:** 이메일 확인 백필에서 관리자를 뺀다 ([855f1ad](https://github.com/openmake/openmake_llm/commit/855f1ad01edd39618b3e10a72f01f90a98cbfd91))
* **auth:** 자격증명 폐기 때 그 사용자의 진행 중 채팅과 작업을 바로 멈춘다 ([c6b9baa](https://github.com/openmake/openmake_llm/commit/c6b9baab7eb771d08f2afcc10fdee1244dc7f6fb))
* **auth:** 자격증명 폐기와 겹친 로그인·갱신이 토큰을 남기지 못하게 한다 ([c682aea](https://github.com/openmake/openmake_llm/commit/c682aeae87c1540ebf3600879c6d0d43d0fa54d7))
* **auth:** 자격증명을 폐기할 때 로그인 없이 실행되는 통로도 닫는다 ([82afa2e](https://github.com/openmake/openmake_llm/commit/82afa2e79f0cb4789ef2f2af86b04f21c42610b8))
* **auth:** 토큰 갱신에 전용 레이트 리밋을 건다 ([1f1e1e7](https://github.com/openmake/openmake_llm/commit/1f1e1e7ea3051b1c8a621307c2921df24a417ba6))
* **auth:** 토큰 무효화 시각이 뒤로 가지 않게 하고, refresh 재사용 탐지가 같은 초의 토큰까지 끊는다 ([6b06e3a](https://github.com/openmake/openmake_llm/commit/6b06e3a40acf1fb70b8b9432d7cc3a102fa42db4))
* **bridge:** code_nav 가 훑은 뒤 바뀐 심링크를 따라가지 않게 한다 ([21aafe2](https://github.com/openmake/openmake_llm/commit/21aafe2ebb042c1e0a56e27598c772de73eef0aa))
* **bridge:** git 설정 가드가 필터·훅의 이름을 몰라도 닫히게 한다 ([4c93c3e](https://github.com/openmake/openmake_llm/commit/4c93c3e328976fae271024dbd392d895415c90a6))
* **bridge:** worktree diff 의 자격증명 제외를 git 한 번의 출력에서 판정한다 ([c932ba5](https://github.com/openmake/openmake_llm/commit/c932ba54bfc0753dd095ae090ff7c712e3356475))
* **bridge:** 샌드박스 안의 명령이 CLI 의 API 키와 브라우저 프로필을 읽지 못하게 한다 ([6184624](https://github.com/openmake/openmake_llm/commit/618462492aedf20f4b592aa3f9dc2a4d2aceee19))
* **bridge:** 샌드박스 없는 기기에서 도구가 폴더의 코드를 확인 없이 실행하지 않게 한다 ([d800be8](https://github.com/openmake/openmake_llm/commit/d800be831d82c65a02039626cf7801fe4c00475e))
* **bridge:** 샌드박스가 캐시 폴더 안의 실행되는 자리에 쓰지 못하게 한다 ([63069f0](https://github.com/openmake/openmake_llm/commit/63069f0955be5723939fc450fd004a9ab319a2a4))
* **bridge:** 샌드박스가 홈의 자동 실행 자리에 쓰지 못하게 한다 ([f90c2d3](https://github.com/openmake/openmake_llm/commit/f90c2d373df3d5c5079238ebe1793450d157fb76))
* **bridge:** 웹사이트에 올릴 파일은 확인한 파일의 사본을 넘긴다 ([8a6ca0b](https://github.com/openmake/openmake_llm/commit/8a6ca0bc1d7dee050d708a1c3cf60e643d873fc7))
* **bridge:** 전용 Chrome 을 디버깅 포트 대신 파이프로 제어한다 ([c59564f](https://github.com/openmake/openmake_llm/commit/c59564f6f6695375f2247c961bf0f9c260b0b0ef))
* **bridge:** 파일 읽기·목록·변경분으로 자격증명 파일 내용이 나가지 않게 한다 ([7069879](https://github.com/openmake/openmake_llm/commit/7069879bdd0e63acb3d5fb33f577664b0d71eb98))
* **bridge:** 파일을 연 뒤에 스코프를 다시 확인하고 읽고 쓴다 ([51675e4](https://github.com/openmake/openmake_llm/commit/51675e47e777a37d09db6ca948298e7c0c48d5c0))
* **bridge:** 파일을 웹사이트에 올리기 전에 이 기기의 사용자에게 묻는다 ([ef8e16b](https://github.com/openmake/openmake_llm/commit/ef8e16b5466a10394f655a9b9ad16ee1ca6bd4f3))
* **bridge:** 폴더를 쉬지 않고 바꿔치기해도 파일 읽기가 연결 폴더 밖으로 나가지 않게 한다 ([62fec2f](https://github.com/openmake/openmake_llm/commit/62fec2f0205a438293bd2f833d5f4d1cebafd0d8))
* **chat:** 출처 링크에 http·https 주소만 싣는다 ([50a8be5](https://github.com/openmake/openmake_llm/commit/50a8be55d7e4e9cd9e76f9f2531820652ad7ca19))
* **cli:** 서버가 준 숫자를 숫자로만 찍는다 ([18c6ae8](https://github.com/openmake/openmake_llm/commit/18c6ae8a0443404e1675f4f6303b932d8db61351))
* **cli:** 암호화 없는 원격 서버 주소를 거절한다 ([ae7c4b6](https://github.com/openmake/openmake_llm/commit/ae7c4b623eed07d1574c6944f430adc12c6ef0bb))
* **config:** NODE_ENV 를 비우거나 staging 으로 띄운 서버도 운영 검사를 받게 한다 ([0aa5de4](https://github.com/openmake/openmake_llm/commit/0aa5de45cfc99738668897211d946a828d1434ad))
* **config:** 보안 기본값을 development·test 에서만 완화한다 ([5efcfa4](https://github.com/openmake/openmake_llm/commit/5efcfa4e86dc12a3150ff73e36f7776e49d1e218))
* **deps:** npm audit 권고를 모두 없앤다 ([95a3a81](https://github.com/openmake/openmake_llm/commit/95a3a81bf5fa571c1604bd31ad7bfc763dadd579))
* **doc-extractor:** 시간을 넘긴 PDF 추출의 JVM 을 실제로 끝낸다 ([7ce93a0](https://github.com/openmake/openmake_llm/commit/7ce93a02167369b1280ada15fff2ef5d5f5cba74))
* **install:** 압축 파일 설치를 https 주소로만 받는다 ([b7a6fbd](https://github.com/openmake/openmake_llm/commit/b7a6fbd93cfbe28982a3f951fc22e13920d587de))
* **local-bridge:** exec 샌드박스가 로컬 에이전트의 토큰과 대화 기록을 읽지 못하게 한다 ([6af2346](https://github.com/openmake/openmake_llm/commit/6af2346e911a58da32e1071cc2a172dd86905139))
* **mcp-runtime:** 확장이 준 HOME 이 호스트의 docker CLI 를 덮지 못하게 한다 ([e689555](https://github.com/openmake/openmake_llm/commit/e68955592c15e996fb9096313bb1ecce758a5470))
* **monitoring:** 운영자 웹훅을 SSRF 가드를 거쳐 보낸다 ([6051a5b](https://github.com/openmake/openmake_llm/commit/6051a5bcce729517f6f0b141d8e12be5485b7b24))
* **observability:** 재현 번들의 도구 인자와 제공자 키를 가린다 ([dabbef8](https://github.com/openmake/openmake_llm/commit/dabbef8f66b8285ae3f4a43788afb737ee6d1474))
* **privacy:** 계정 삭제와 내보내기에서 빠져 있던 데이터를 채운다 ([53860bb](https://github.com/openmake/openmake_llm/commit/53860bb176cbd2df85b48aa875319bc8f154e58f))
* **sandbox:** fs/promises 를 대역으로 바꾼 시험에서도 작업 폴더 모듈이 불러와지게 한다 ([92715b7](https://github.com/openmake/openmake_llm/commit/92715b7227144b47a6a87116cce9f70b829c08c4))
* **sandbox:** 작업 파일 내려받기와 실시간 화면이 바꿔치기된 폴더를 따라가지 않게 한다 ([632f6e5](https://github.com/openmake/openmake_llm/commit/632f6e5a4f77ae8b4fa0922e233adfa470a9960d))
* **sandbox:** 작업 폴더의 상위 폴더를 바꿔치기해도 호스트의 삭제·쓰기·읽기가 밖에 닿지 않게 한다 ([0de91ee](https://github.com/openmake/openmake_llm/commit/0de91ee3eb8938fc196872339419bb5deafc6558))
* **scripts:** 시험 DB 준비 스크립트가 NODE_ENV 없이도 돌게 한다 ([84af7ae](https://github.com/openmake/openmake_llm/commit/84af7ae07f8e65cb39ec0c268b626483b70fc0f2))
* **security:** 원격 서버의 이상한 응답 하나가 API 프로세스를 내리지 못하게 한다 ([31163ca](https://github.com/openmake/openmake_llm/commit/31163ca2666d467ed32f079ff5939a282ea5cfc9))
* **security:** 허용목록이 연 주소가 있으면 IPv6 주소가 함께 와도 그 주소로만 연결한다 ([7a6a7fe](https://github.com/openmake/openmake_llm/commit/7a6a7fe6e5330b31c45d6199a240510a6c3a2bd3))
* **skill-runtime:** 스킬 배정 조회·배정에 소유 검사를 넣는다 ([0d27871](https://github.com/openmake/openmake_llm/commit/0d27871fdd521ad3f7422a1460250c65e71e0f1e))
* **skill-runtime:** 시스템 스킬의 재작성 제안을 관리자만 부르게 한다 ([cd92de1](https://github.com/openmake/openmake_llm/commit/cd92de11f87eb1470d3dd95ab4d8168747030f3f))
* **skill:** 스킬 조회 권한 판정을 runtime-ports 포트로 받는다 ([d49ed38](https://github.com/openmake/openmake_llm/commit/d49ed3893519cae2ac8e4e987dda6ff7bcfb5fd1))
* **task-sandbox:** egress 프록시 컨테이너에 메모리·프로세스 수 상한을 건다 ([15c96b0](https://github.com/openmake/openmake_llm/commit/15c96b0931f44d6fc3ec191375d362207b820a74))
* **task-sandbox:** 작업 폴더 파일을 읽고 지울 때 심링크를 따라가지 않게 한다 ([40bbc46](https://github.com/openmake/openmake_llm/commit/40bbc46d2e9125e786c994a0e1cbb5a1d0faf33d))
* **tool-policy:** MCP 리소스 읽기·프롬프트 가져오기를 외부 서버 도구로 판정한다 ([7422d82](https://github.com/openmake/openmake_llm/commit/7422d822e5ba6ff84226ea98d4ba8621bc025bcc))
* **tool-policy:** 외부 MCP 도구를 별칭으로 불러도 실제 이름으로 승인을 판정한다 ([9aa773d](https://github.com/openmake/openmake_llm/commit/9aa773dc884be5fe824b52725259104a9bd07c38))
* **web-scraper:** curl 우회 요청이 검사한 주소로만 나가게 한다 ([7a9e8d5](https://github.com/openmake/openmake_llm/commit/7a9e8d5988ab404af93e843c7c5f986e6cf488e8))
* **web-scraper:** 스크래퍼 브라우저의 모든 연결을 주소 고정 프록시로 보낸다 ([a807f17](https://github.com/openmake/openmake_llm/commit/a807f17284430caf84f4cf122b2fdc121a5f9778))
* **web-scraper:** 스크래퍼가 받는 본문과 요청 시간에 상한을 둔다 ([92d0d32](https://github.com/openmake/openmake_llm/commit/92d0d320faa4a5463e45668a05daf60e2beaf8ea))

## [1.203.1](https://github.com/openmake/openmake_llm/compare/v1.203.0...v1.203.1) (2026-12-22)


### 🐛 버그 수정

* **bridge:** 작업을 취소하면 기기에 바로 알려 늦은 허용이 실행되지 않게 한다 ([449f22a](https://github.com/openmake/openmake_llm/commit/449f22afaca8f227452cf5de24479f2509348d52))

## [1.203.0](https://github.com/openmake/openmake_llm/compare/v1.202.0...v1.203.0) (2026-12-22)


### ✨ 기능

* **cli:** 허용한 명령이 만료·취소로 실행되지 않으면 터미널에 알린다 ([3605086](https://github.com/openmake/openmake_llm/commit/3605086b0f6784ccdf51c389006baf8534ea6187))


### 🐛 버그 수정

* **bridge:** 작업이 끝나거나 연결이 끊긴 뒤에는 늦게 허용한 명령을 실행하지 않는다 ([cefe283](https://github.com/openmake/openmake_llm/commit/cefe283a98c2b8a9a378ad40a0e1317389da0a68))

## [1.202.0](https://github.com/openmake/openmake_llm/compare/v1.201.3...v1.202.0) (2026-12-22)


### ✨ 기능

* **chat:** 새로 고침해도 보던 대화를 그대로 연다 ([d2a0bee](https://github.com/openmake/openmake_llm/commit/d2a0bee45fa2a6828a34cb8592f6550a28efd28d))

## [1.201.3](https://github.com/openmake/openmake_llm/compare/v1.201.2...v1.201.3) (2026-12-22)


### 🐛 버그 수정

* **bridge:** 확인 창이 떠 있는 동안 만료된 명령을 실행하지 않는다 ([38db673](https://github.com/openmake/openmake_llm/commit/38db6735b9d95265de707bb7158e3f7b8935b009))

## [1.201.2](https://github.com/openmake/openmake_llm/compare/v1.201.1...v1.201.2) (2026-12-22)


### 🐛 버그 수정

* **cli:** 미리 친 글을 버리다 실패해도 터미널을 되돌리고 show --diff 의 탭은 그대로 둔다 ([5a47198](https://github.com/openmake/openmake_llm/commit/5a4719873791489857029b00eb83ed44272edb05))
* **cli:** 확인 창에 본 것과 실행되는 것을 같게 하고 터미널 질문을 하나씩 묻는다 ([0d72433](https://github.com/openmake/openmake_llm/commit/0d72433091e5b00aaba567f5e4911ea6bf202300))
* **deps:** bump the minor-and-patch group across 1 directory with 10 updates ([c2cb947](https://github.com/openmake/openmake_llm/commit/c2cb947fec14e1761461a15d48800c020abe3040))
* **deps:** 디자인 시스템 0.7.29 에 맞춰 컴포넌트 참조를 다시 만든다 ([7343718](https://github.com/openmake/openmake_llm/commit/734371859566bb3ba07d4586ada80c5f4a28f6f5))

## [1.201.1](https://github.com/openmake/openmake_llm/compare/v1.201.0...v1.201.1) (2026-12-21)


### 🐛 버그 수정

* **deps:** bump googleapis/release-please-action from 5.0.3 to 5.0.4 ([347662f](https://github.com/openmake/openmake_llm/commit/347662f5b2bb89c2a952dd1c8445dbfd0e7973a2))
* **deps:** bump release-please ([4db7ddd](https://github.com/openmake/openmake_llm/commit/4db7dddcdf4ebf00c8ece87a2b22a0c6676a14a9))

## [1.201.0](https://github.com/openmake/openmake_llm/compare/v1.200.4...v1.201.0) (2026-12-21)


### ✨ 기능

* **chat:** 승인 카드에서 "이 대화에서 이 서버 계속 허용"을 고를 수 있다 ([e7687e3](https://github.com/openmake/openmake_llm/commit/e7687e30102d2b56518813d792acd9d028ac470e))

## [1.200.4](https://github.com/openmake/openmake_llm/compare/v1.200.3...v1.200.4) (2026-12-21)


### 🐛 버그 수정

* **chat:** 계획 단계가 연결된 자료원을 알고 웹 검색을 먼저 붙이지 않는다 ([ee1f666](https://github.com/openmake/openmake_llm/commit/ee1f666d12eb85b04f56df7bf58a83eeb26b8378))

## [1.200.3](https://github.com/openmake/openmake_llm/compare/v1.200.2...v1.200.3) (2026-12-21)


### 🐛 버그 수정

* **deps:** bump the minor-and-patch group across 1 directory with 22 updates ([e7881d8](https://github.com/openmake/openmake_llm/commit/e7881d8f9bc3517d23d1b34c181a69a9f22c10e3))
* **deps:** bump the opentelemetry group across 1 directory with 7 updates ([0e6ada5](https://github.com/openmake/openmake_llm/commit/0e6ada537cc05191b8c0a09339239f4bddbef1ed))
* **deps:** bump the opentelemetry group across 1 directory with 7 updates ([cfac362](https://github.com/openmake/openmake_llm/commit/cfac362989e1e0c65bbd1d5b1645ba6ae3603ae1))

## [1.200.2](https://github.com/openmake/openmake_llm/compare/v1.200.1...v1.200.2) (2026-12-21)


### 🐛 버그 수정

* **deps:** bump nginx in /infra/artifact-viewer ([2284a48](https://github.com/openmake/openmake_llm/commit/2284a483fea735c0b3b78ee9709a8fc9377b93ec))

## [1.200.1](https://github.com/openmake/openmake_llm/compare/v1.200.0...v1.200.1) (2026-12-21)


### 🐛 버그 수정

* **chat:** 산출물 턴의 MCP 메타 도구를 다른 곳의 자료를 쓰라는 말이 있을 때로 좁힌다 ([5c8c612](https://github.com/openmake/openmake_llm/commit/5c8c612b2c5d6f84a2cdfa10c626d80cd754ea6d))

## [1.200.0](https://github.com/openmake/openmake_llm/compare/v1.199.1...v1.200.0) (2026-12-21)


### ✨ 기능

* **agent-task:** 에이전트 작업에서도 연결된 MCP 서버를 이름 없이 스스로 고르게 한다 ([31ac904](https://github.com/openmake/openmake_llm/commit/31ac9045f732e267fc53f7950c7848460f5bee34))


### 🐛 버그 수정

* **chat:** 디자인 서버 안내를 그 서버를 쓸 수 있는 턴에만 싣는다 ([19454e6](https://github.com/openmake/openmake_llm/commit/19454e692c7454acb61ab9fa65e5b382fca57bf6))

## [1.199.1](https://github.com/openmake/openmake_llm/compare/v1.199.0...v1.199.1) (2026-12-21)


### 🐛 버그 수정

* **deps:** litellm 1.113.4 → 1.114.2 ([aaa4a1f](https://github.com/openmake/openmake_llm/commit/aaa4a1f797b1b9a2293df0b3208abcd729dfdab2))
* **deps:** node 26.15.0 → 26.15.1 ([c90b986](https://github.com/openmake/openmake_llm/commit/c90b986509f6be482063cf75639117f321fc3e42))

## [1.199.0](https://github.com/openmake/openmake_llm/compare/v1.198.2...v1.199.0) (2026-12-20)


### ✨ 기능

* **mcp:** 연결된 MCP 서버의 짧은 목록을 모델에게 알려 스스로 고르게 한다 ([58b5066](https://github.com/openmake/openmake_llm/commit/58b5066f96279b22e0bc4e605f41b73c31ed2582))

## [1.198.2](https://github.com/openmake/openmake_llm/compare/v1.198.1...v1.198.2) (2026-12-20)


### 🐛 버그 수정

* **install:** 원격 MCP 주소의 이름을 서버가 밝힌 이름과 등록 도메인에서 짓는다 ([45d4bce](https://github.com/openmake/openmake_llm/commit/45d4bce20921f6ff971572932495bb97d9efe54c))
* **install:** 이름 짓는 규칙이 바뀌어도 이전 설치와 서버 행을 주소로 찾는다 ([b332c1b](https://github.com/openmake/openmake_llm/commit/b332c1b99bd4583dd16e67d0d212e0f054183e17))

## [1.198.1](https://github.com/openmake/openmake_llm/compare/v1.198.0...v1.198.1) (2026-12-20)


### 🐛 버그 수정

* **agent-task:** 실행 밖에서 끝난 예약 작업도 예약 결과에 반영한다 ([0b2cd11](https://github.com/openmake/openmake_llm/commit/0b2cd1153ca7127d75eb42450ae40050bdb61b1f))

## [1.198.0](https://github.com/openmake/openmake_llm/compare/v1.197.6...v1.198.0) (2026-12-20)


### ✨ 기능

* **agent-task:** 예약 작업 행에 어느 예약의 실행인지 남긴다(235) ([116e3bd](https://github.com/openmake/openmake_llm/commit/116e3bdc67489cb8972962e7f48f6bf145642366))


### 🐛 버그 수정

* **agent-task:** 다시 도는 예약 실행에 예약 전용 입력을 한 함수로 다시 붙인다 ([7437a5d](https://github.com/openmake/openmake_llm/commit/7437a5dcee892c42b4a7b9e892b496e2c0abbcb8))

## [1.197.6](https://github.com/openmake/openmake_llm/compare/v1.197.5...v1.197.6) (2026-12-20)


### 🐛 버그 수정

* **agent-task:** 다시 도는 예약 작업은 모델 장애 때 종전대로 모델 대기 주차를 한다 ([f7027a3](https://github.com/openmake/openmake_llm/commit/f7027a34d4baf80eed285faa7189d9c1d0af2861))
* **agent-task:** 부팅 복구·주차 재개·후속 세그먼트로 다시 도는 예약 작업도 무인 표시를 되살린다 ([6252d42](https://github.com/openmake/openmake_llm/commit/6252d420e6e2adce2e981ca27d21bc9bde403dc0))
* **agent-task:** 추론 수준도 디스패치 때 남기고, 처음부터 다시 시작하는 복구가 그 값으로 돈다 ([ba37bb2](https://github.com/openmake/openmake_llm/commit/ba37bb26727515eaa9894122eedaa688b7fd650d))

## [1.197.5](https://github.com/openmake/openmake_llm/compare/v1.197.4...v1.197.5) (2026-12-20)


### 🐛 버그 수정

* **agent-task:** 재개 때 조직 하한이 올린 승인 정책을 작업 행에도 남긴다 ([0affcfe](https://github.com/openmake/openmake_llm/commit/0affcfe81b44ee38948400e3cf02575f6dff2f4f))
* **agent-task:** 처음부터 다시 시작하는 재개도 저장된 승인 정책으로 돌고, 정책은 대기열에 넣을 때 남긴다 ([f7797fd](https://github.com/openmake/openmake_llm/commit/f7797fd526b21d22607b7f31f7ea29e97a022a15))
* **mcp:** 인스턴스 목록의 사유 글은 crashed 행만 오류 색으로 그리고, 실행 캐시 정리 기록은 문구로 보인다 ([c624d50](https://github.com/openmake/openmake_llm/commit/c624d50a7c84b96ea4e99ea60cf75392821c3a70))

## [1.197.4](https://github.com/openmake/openmake_llm/compare/v1.197.3...v1.197.4) (2026-12-20)


### 🐛 버그 수정

* **agent-task:** 템플릿 실행·채팅 위임·재개 경로에도 조직 승인 하한을 건다 ([4bd1286](https://github.com/openmake/openmake_llm/commit/4bd1286022090e56747044c220e84097963b77a0))
* **mcp:** 깨진 실행기 캐시를 치우고 다시 붙으면 첫 실패를 크래시로 세지 않는다 ([9cc7386](https://github.com/openmake/openmake_llm/commit/9cc73865e4dcc45f42b72266f7fc643706ffa4ec))
* **web:** 목록 "다시 시도"도 그 행의 승인 정책을 싣는다 ([085be3b](https://github.com/openmake/openmake_llm/commit/085be3bb3b10005484f0070270c8fd51d4665403))
* **web:** 자동 위임은 작성창에서 고른 승인 모드를 그대로 쓴다 ([913f49c](https://github.com/openmake/openmake_llm/commit/913f49c0c5dc01d24ed7ac2d6f7472f52dd8624a))

## [1.197.3](https://github.com/openmake/openmake_llm/compare/v1.197.2...v1.197.3) (2026-12-20)


### 🐛 버그 수정

* **cli:** 터미널의 질문에 "답 필요" 머리말을 붙이고 질문 종류마다 답을 받는다 ([f9b2cfc](https://github.com/openmake/openmake_llm/commit/f9b2cfc3ed42cecc8c60c56d6ddfb56043cac3c0))
* **mcp:** 깨진 npx 캐시를 서버 캐시 볼륨에서 치우고 한 번만 다시 띄운다 ([ef35f4e](https://github.com/openmake/openmake_llm/commit/ef35f4e3bb0847f41062c67d0615a3ed3ef5295d))
* **mcp:** 종료 절차 중 끊긴 MCP 서버를 크래시로 세지 않는다 ([cf80242](https://github.com/openmake/openmake_llm/commit/cf802425c2116b4001ef5b98673697219a2454c5))
* **web:** 에이전트 작업 실행 때 화면의 승인 정책을 늘 명시해 보낸다 — "수동"(all)·작업 화면 "다시 시도" ([41a25bb](https://github.com/openmake/openmake_llm/commit/41a25bb2cd189938038d0a02f95d882ff68095dc))

## [1.197.2](https://github.com/openmake/openmake_llm/compare/v1.197.1...v1.197.2) (2026-12-20)


### 📝 문서

* **changelog:** 1.197.2 에 실리는 컴패니언 판 올림([#2711](https://github.com/openmake/openmake_llm/issues/2711))을 적는다 ([9c0beac](https://github.com/openmake/openmake_llm/commit/9c0beacb2cd54a25c11a7d5c1c866f01bb163850))

## [1.197.1](https://github.com/openmake/openmake_llm/compare/v1.197.0...v1.197.1) (2026-12-20)


### 🐛 버그 수정

* **local-bridge:** 질문형 승인 대기의 컴패니언 알림을 "답을 기다립니다" 글로 맞춘다 ([cbb710b](https://github.com/openmake/openmake_llm/commit/cbb710b15a7f2ed44d669954f032158628625814))


### ♻️ 리팩터링

* **local-bridge:** bridge_notice 와이어 타입을 새 파일로 옮겨 registry.ts 를 600줄 아래로 줄인다 ([cdff586](https://github.com/openmake/openmake_llm/commit/cdff5869ea9f10b34772a176d59f645041067caf))

## [1.197.0](https://github.com/openmake/openmake_llm/compare/v1.196.4...v1.197.0) (2026-12-20)


### ✨ 기능

* **ios:** 승인·질문 카드를 웹과 맞추고 역할 모델 전환 설정·기본 승인 정책 all 을 넣는다 ([31db6b6](https://github.com/openmake/openmake_llm/commit/31db6b669cf4043a5650235a36a9ca49c14e2443))


### 🐛 버그 수정

* **agent-task:** 역할 모델 전환 질문(model_switch)을 위험 등급 control 로 분류한다 ([02edd27](https://github.com/openmake/openmake_llm/commit/02edd273b89b19214582846f8d6e8bb656ec1f4a))
* **agent-task:** 질문형 승인의 푸시 알림을 "답을 기다립니다" 꼴로 보낸다 ([c34c332](https://github.com/openmake/openmake_llm/commit/c34c3327c47c0e88a85d4a67c219795ca3237853))

### 📝 이 판 다음(1.197.2)에 실리는 변경

자동 노트에서 빠지는 커밋이다(release-please 설정에서 `chore` 는 숨김 범주라 릴리스 PR 을 열지 않고 노트에도 싣지 않는다). 서버 코드 변경은 없고 컴패니언 앱 판만 올린다 — 운영이 이 판을 설치하면 파이프라인이 macOS 0.7.2 를 게시한다.

* **companion:** 앱 버전을 올린다 — macOS 0.7.2, Windows 0.1.11 (질문형 승인 알림) ([0705eb9](https://github.com/openmake/openmake_llm/commit/0705eb9b9ad12dbda3034e9901287b423295d923)) — [#2711](https://github.com/openmake/openmake_llm/pull/2711)

## [1.196.4](https://github.com/openmake/openmake_llm/compare/v1.196.3...v1.196.4) (2026-12-19)


### 🐛 버그 수정

* **ios:** 역할 모델 전환 질문을 질문 카드로 그리고 웹과 같은 선택지로 답한다 — 정책 이름 "승인 없이 실행" ([dfa9627](https://github.com/openmake/openmake_llm/commit/dfa9627e1282471df550dd46f6e1f567c5601d09))

## [1.196.3](https://github.com/openmake/openmake_llm/compare/v1.196.2...v1.196.3) (2026-12-19)


### 🐛 버그 수정

* **ios:** 승인 방식·자동 승인 설명을 실제 승인 판정에 맞춘다 — 정책 각주·자동 승인 보조 줄 ([c293b14](https://github.com/openmake/openmake_llm/commit/c293b144ef733371868ba056c0856f0d5f0f175a))

## [1.196.2](https://github.com/openmake/openmake_llm/compare/v1.196.1...v1.196.2) (2026-12-19)


### 🐛 버그 수정

* **web:** "이 작업 자동 승인" 힌트를 실제 바닥에 맞춘다 — 메모리 저장·허용 목록 밖 사이트·PC 파일 업로드 ([9dbc4dc](https://github.com/openmake/openmake_llm/commit/9dbc4dcf0ab75cc750f7e9efa4e48a47f2d95fcf))

## [1.196.1](https://github.com/openmake/openmake_llm/compare/v1.196.0...v1.196.1) (2026-12-19)


### 🐛 버그 수정

* **web:** 승인 방식 힌트를 실제 승인 판정에 맞춘다 — "자동"에 외부 MCP 도구·자격증명·지시 파일 쓰기 ([2c50a99](https://github.com/openmake/openmake_llm/commit/2c50a992af032849dcf6e6039a480b17456d9246))

## [1.196.0](https://github.com/openmake/openmake_llm/compare/v1.195.0...v1.196.0) (2026-12-19)


### ✨ 기능

* **chat:** 서킷 "일시 차단"에 남은 차단 시간을 보인다 ([93c2a67](https://github.com/openmake/openmake_llm/commit/93c2a6700f0bf0c4c64956ffecd9ad969ead877f))

## [1.195.0](https://github.com/openmake/openmake_llm/compare/v1.194.0...v1.195.0) (2026-12-19)


### ✨ 기능

* **chat:** 서킷이 막은 도구 호출을 "일시 차단"으로 보인다 ([707749b](https://github.com/openmake/openmake_llm/commit/707749b4744e0d29294e4f6f4cd2c05cdeae1d15))

## [1.194.0](https://github.com/openmake/openmake_llm/compare/v1.193.0...v1.194.0) (2026-12-19)


### ✨ 기능

* **agent-task:** 작업 스텝에도 정책·승인 거절을 "거절됨 · 사유"로 보인다 ([a1971c8](https://github.com/openmake/openmake_llm/commit/a1971c85faa2e52c275061ef938076d662f8c0c2))

## [1.193.0](https://github.com/openmake/openmake_llm/compare/v1.192.0...v1.193.0) (2026-12-19)


### ✨ 기능

* **chat:** 도구 실행 안에서 정책이 막은 호출도 도구 카드에 "거절됨"으로 보이게 ([b571d66](https://github.com/openmake/openmake_llm/commit/b571d66abbae0cbb4608fc39ca32bca9d6eb9b02))


### 🐛 버그 수정

* **test:** 외부 실패 표 시험의 readonly 단언을 MCPToolResult 타입 표로 바꾼다 ([7d7b9f8](https://github.com/openmake/openmake_llm/commit/7d7b9f83c5cd886f156a8532f868f7e751eb50bc))

## [1.192.0](https://github.com/openmake/openmake_llm/compare/v1.191.7...v1.192.0) (2026-12-19)


### ✨ 기능

* **chat:** 승인을 받지 못한 도구 호출도 도구 카드에 "거절됨"으로 보이게 ([6c277d0](https://github.com/openmake/openmake_llm/commit/6c277d07fab11398a36f2efd5027683fc6c694df))

## [1.191.7](https://github.com/openmake/openmake_llm/compare/v1.191.6...v1.191.7) (2026-12-19)


### 🐛 버그 수정

* **chat:** 위임·오케스트레이션 도구 호출도 결과를 알려 도구 카드가 "실패"로 닫히지 않게 ([02722c8](https://github.com/openmake/openmake_llm/commit/02722c8a162a98f8c588653aa3c4af1c4d156ac3))

## [1.191.6](https://github.com/openmake/openmake_llm/compare/v1.191.5...v1.191.6) (2026-12-19)


### 🐛 버그 수정

* **search:** 검색을 하지 말라는 말을 검색 요청으로 읽지 않는다 ([bf2ce18](https://github.com/openmake/openmake_llm/commit/bf2ce18c0c208bf1c08b2c1985071d949a33b3d0))

## [1.191.5](https://github.com/openmake/openmake_llm/compare/v1.191.4...v1.191.5) (2026-12-19)


### 🐛 버그 수정

* **chat:** 첨부 없는 턴의 위임이 같은 대화의 이전 메시지 이미지를 작업에 넘긴다 ([92a091b](https://github.com/openmake/openmake_llm/commit/92a091bb1312d3d3e089dedd926437dff8f376a5))
* **orchestrator:** 임베딩 실패 로그에 upstream 상태·단서 헤더·본문 앞부분을 남긴다 ([d553743](https://github.com/openmake/openmake_llm/commit/d553743c19be2850cc741f58d0f9a31dde753933))

## [1.191.4](https://github.com/openmake/openmake_llm/compare/v1.191.3...v1.191.4) (2026-12-19)


### 🐛 버그 수정

* **tool-contract:** SSRF 가드 거절도 정책 거절(permission)로 분류한다 ([7b07c25](https://github.com/openmake/openmake_llm/commit/7b07c25beb8da1c4508c67da21bdd3b21638aaca))
* **tool-contract:** 실행 전 정책 거절을 permission 으로, 서킷 차단을 일시 장애로 분류한다 ([542679f](https://github.com/openmake/openmake_llm/commit/542679f31e0fa8c5e2f87a5e423fb7075bf6b00f))

## [1.191.3](https://github.com/openmake/openmake_llm/compare/v1.191.2...v1.191.3) (2026-12-18)


### 🐛 버그 수정

* **tool-contract:** 도구 오류 분류가 긴 글에서 선형으로 돌게 하고 보는 글 길이에 상한을 둔다 ([eadef75](https://github.com/openmake/openmake_llm/commit/eadef7560c3219b4e4a142c1194a29a9fc076c27))
* **tool-contract:** 인자 차단 문구에 고칠 방법을 싣고, 인자 오류를 시간 초과로 읽지 않으며, 별칭 호출도 중첩 인자를 검사한다 ([32f9650](https://github.com/openmake/openmake_llm/commit/32f96507b410a5becabc6a3418d4db3c4ad674bf))

## [1.191.2](https://github.com/openmake/openmake_llm/compare/v1.191.1...v1.191.2) (2026-12-18)


### 🐛 버그 수정

* **mcp:** mcp_call 의 안내 문구를 runtime-ports 포트로 받아 add-on 경계 검사를 통과시킨다 ([c9ea802](https://github.com/openmake/openmake_llm/commit/c9ea802d33d9cae01dc1ed0837adca3a5b67a3ff))
* **mcp:** 서버에 없는 도구를 부르면 그 서버의 도구 이름을 알려 준다 ([ab6fe08](https://github.com/openmake/openmake_llm/commit/ab6fe087b077a2f52459e231ecc336b646be24de))

## [1.191.1](https://github.com/openmake/openmake_llm/compare/v1.191.0...v1.191.1) (2026-12-18)


### 🐛 버그 수정

* **agent-task:** 실시간 흐름이 살아 있는 동안에는 멈춘 화면에 "N초 전 화면"을 띄우지 않는다 ([9c515d9](https://github.com/openmake/openmake_llm/commit/9c515d9dd232bea1fe54aa9968dda441c7a7cc75))

## [1.191.0](https://github.com/openmake/openmake_llm/compare/v1.190.2...v1.191.0) (2026-12-18)


### ✨ 기능

* **agent-task:** 모델 전환 질문은 늘 주차하고, 429 는 기다린 뒤 묻고, 예약·트리거 출처를 작업에 남긴다 ([35f7fd7](https://github.com/openmake/openmake_llm/commit/35f7fd7107b934ae1eaf7fb5642d974310fb0c23))
* **agent-task:** 배정 역할 모델을 못 쓰면 로컬 전환을 묻는다(전환 방식 설정·질문 카드) ([08518ae](https://github.com/openmake/openmake_llm/commit/08518ae3968929502ea170e494c861191a30dda7))

## [1.190.2](https://github.com/openmake/openmake_llm/compare/v1.190.1...v1.190.2) (2026-12-18)


### 🐛 버그 수정

* **agent-task:** 실시간 화면을 보던 중 넘겨받으면 흐름이 죽던 결함을 고친다 ([5efbabf](https://github.com/openmake/openmake_llm/commit/5efbabf1ad222ca1a996429d3101ddbcf6ed8906))
* **agent-task:** 외부 모델 도구 턴에도 첫 응답 기한(무응답 감시)을 건다 ([7558096](https://github.com/openmake/openmake_llm/commit/755809670158de9074a0c8ec2f29a6f46ab43802))

## [1.190.1](https://github.com/openmake/openmake_llm/compare/v1.190.0...v1.190.1) (2026-12-18)


### 🐛 버그 수정

* **agent-task:** ask_human 의 handoff 를 스키마 맨 앞에 선언한다 ([f7e3f80](https://github.com/openmake/openmake_llm/commit/f7e3f802d9079939f5c86ae1184fc22faee2f664))

## [1.190.0](https://github.com/openmake/openmake_llm/compare/v1.189.2...v1.190.0) (2026-12-18)


### ✨ 기능

* **agent-task:** 공유 브라우저 화면을 실시간 흐름으로 보낸다 ([eed2201](https://github.com/openmake/openmake_llm/commit/eed2201131a4aec2c5d1fff5db730f49e2566b5d))

## [1.189.2](https://github.com/openmake/openmake_llm/compare/v1.189.1...v1.189.2) (2026-12-18)


### 🐛 버그 수정

* **agent-task:** 물을 내용 없는 ask_human 은 사용자에게 보내지 않고 모델에게 되돌린다 ([42b48e3](https://github.com/openmake/openmake_llm/commit/42b48e3b31774effe7739cce50985960dde2e895))

## [1.189.1](https://github.com/openmake/openmake_llm/compare/v1.189.0...v1.189.1) (2026-12-18)


### 🐛 버그 수정

* **agent-task:** 공유 브라우저 검토의 고칠 것 8건 — 기록·반환·컨테이너·로그인 상태 ([65686bf](https://github.com/openmake/openmake_llm/commit/65686bf4656be150e907eaceb0eed1159acf6da8))
* **agent-task:** 공유 브라우저 검토의 고칠 것 나머지 — 강제 인계·입력 시한·반환 뒤 입력·답 소비·자리 복원·웹 승인과 화면 ([e617150](https://github.com/openmake/openmake_llm/commit/e61715073dda2f3fb6629a28d0330444ff2d5df9))

## [1.189.0](https://github.com/openmake/openmake_llm/compare/v1.188.3...v1.189.0) (2026-12-18)


### ✨ 기능

* **llm:** 역할 호출도 채팅과 같은 게이트웨이 목록 하나로 LiteLLM 을 거친다 ([e1fb71a](https://github.com/openmake/openmake_llm/commit/e1fb71a61f2ba53da1b5732e1ae2a2578df79cd7))


### 🐛 버그 수정

* **agent-task:** 공유 브라우저의 중복 제출·취소 뒤 실행·인계 화면 노출을 막는다 ([c23cac9](https://github.com/openmake/openmake_llm/commit/c23cac9547ec128b5d17bafc90c9ef2b03a2888b))
* **agent-task:** 인계 노트의 자격증명 모양을 가린다 ([6288f90](https://github.com/openmake/openmake_llm/commit/6288f90bb374565120c98835d9182b4c385d520e))
* **web:** CSP 보고의 두 원천을 정리한다 — bench SSO 미리 불러오기와 GA 신호 호스트 ([2463eed](https://github.com/openmake/openmake_llm/commit/2463eedeaf4c9424a51c8ff9e2ed3a22be4b689b))

## [1.188.3](https://github.com/openmake/openmake_llm/compare/v1.188.2...v1.188.3) (2026-12-18)


### 🐛 버그 수정

* **agent-task:** 도구 턴 모델 호출 한 번의 기본 상한을 5분에서 10분으로 늘린다 ([bfcd506](https://github.com/openmake/openmake_llm/commit/bfcd5061c37acb35505a68b87ee71b36adea1077))

## [1.188.2](https://github.com/openmake/openmake_llm/compare/v1.188.1...v1.188.2) (2026-12-17)


### 🐛 버그 수정

* **agent-task:** 정책 "건너뜀"으로 외부 MCP 도구를 숨기면 모델에게 이유를 알린다 ([95862a3](https://github.com/openmake/openmake_llm/commit/95862a3b6a03b090983baa41d845c71f2556c8d1))

## [1.188.1](https://github.com/openmake/openmake_llm/compare/v1.188.0...v1.188.1) (2026-12-17)


### 🐛 버그 수정

* **agent-task:** 실행할 수 없는 MCP 도구를 찾게 하는 조회 도구를 함께 숨긴다 ([b2e62f1](https://github.com/openmake/openmake_llm/commit/b2e62f1c3d4ffef2b727849c28d76288e7fc480f))

## [1.188.0](https://github.com/openmake/openmake_llm/compare/v1.187.0...v1.188.0) (2026-12-17)


### ✨ 기능

* **task-sandbox:** 공유 브라우저 데몬의 메모리 상한을 따로 정한다 ([e44108f](https://github.com/openmake/openmake_llm/commit/e44108f0ccf0c482a7a0386b99a59ee8fc1990f5))


### 🐛 버그 수정

* **agent-task:** 관리자 지표가 서버 샌드박스 브라우저 넘겨받기도 따로 센다 ([2f84f31](https://github.com/openmake/openmake_llm/commit/2f84f31ef33e82ec40d03bd88fb8f2108b5e1301))
* **llm:** LLMClient 도 도구 이름을 규약에 맞게 바꿔 보내고 받은 이름을 되돌린다 ([9fd080e](https://github.com/openmake/openmake_llm/commit/9fd080ed986046c7dc0df363779404f24fe24262))
* **llm:** 본문 도구 호출을 실제 응답에 연결된 이름으로 복구한다 ([ba7ada2](https://github.com/openmake/openmake_llm/commit/ba7ada21b1f775b02dc7483e6dc47dfb6e4841d7))
* **web:** 끝난 작업의 실시간 화면이 브라우저를 닫았다고 알린다 ([c6141b1](https://github.com/openmake/openmake_llm/commit/c6141b19cdac36ded070cc4f346da0d6eb89fb08))
* **web:** 종료 응답에 남은 화면과 인계 상태보다 종료 안내를 우선한다 ([28b9532](https://github.com/openmake/openmake_llm/commit/28b9532b0b69340542f9dcf959b28bc152de06cf))

## [1.187.0](https://github.com/openmake/openmake_llm/compare/v1.186.0...v1.187.0) (2026-12-17)


### ✨ 기능

* **agent-task:** 공유 브라우저 세션 서비스와 호출 실행기를 추가한다 ([2830fb0](https://github.com/openmake/openmake_llm/commit/2830fb076448a296f00375c9dc044be44b1d35e1))
* **agent-task:** 공유 브라우저 인계와 반환, 입력 보호, 세션 정리를 연결한다 ([7b96831](https://github.com/openmake/openmake_llm/commit/7b9683161e4beb612a3fea7b1dbd177a933300e9))
* **agent-task:** 공유 브라우저의 제어권·호출 기록 저장소와 실행 판정 규칙을 추가한다 ([00e59c0](https://github.com/openmake/openmake_llm/commit/00e59c09b7b577e1154ebb7094a46781b471af18))
* **agent-task:** 공유 샌드박스 브라우저 데몬의 시작 인자와 명령 클라이언트를 추가한다 ([2b432db](https://github.com/openmake/openmake_llm/commit/2b432dbe5f774193368a9359426aa0a8634befad))
* **agent-task:** 브라우저 호출에 서버 id 를 붙이고 실행되지 않은 결과를 실행 기록에서 뺀다 ([31ad40f](https://github.com/openmake/openmake_llm/commit/31ad40f1fff20bd9a1ff7ba1364096e53365e573))
* **shared-types:** 공유 샌드박스 브라우저 1단계 계약 타입을 더한다 ([f97dd02](https://github.com/openmake/openmake_llm/commit/f97dd02b96c11ec991b45afa3ebae87f6f5c0db1))
* **task-runtime:** 외부 연결 설정이 바뀌었거나 브라우저가 죽은 공유 데몬은 새로 띄운다 ([1052f54](https://github.com/openmake/openmake_llm/commit/1052f54427981b37afdac5bad6aad77f977ce664))
* **task-runtime:** 작업마다 하나인 공유 샌드박스 브라우저 데몬을 추가한다 ([5ea2856](https://github.com/openmake/openmake_llm/commit/5ea28567de156c8e86c3bce77243be9ec8c30f89))
* **web:** handoff 질문 카드에 "브라우저 열기"를 두고 완료하고 돌려주기로 그 질문에 답한다 ([b8ef9c8](https://github.com/openmake/openmake_llm/commit/b8ef9c83554c9cf9a2940806ee0563fee7c60d85))
* **web:** 공유 브라우저 넘겨받기를 control 로 분기하고 인계 대기·중단하고 다시 열기·세대를 더한다 ([3636cdb](https://github.com/openmake/openmake_llm/commit/3636cdb911deb534b7a928da1204239a893f5c26))
* **web:** 넘겨받은 브라우저 입력을 한 줄로 세우고 돌려주기는 남은 입력 뒤에 보낸다 ([14f8ab6](https://github.com/openmake/openmake_llm/commit/14f8ab67f85ba624ca4d44fbc315b3ce53d4d952))
* **web:** 실시간 작업 화면이 브라우저를 넘겨받은 동안 화면을 숨기고 안내한다 ([f64268f](https://github.com/openmake/openmake_llm/commit/f64268ff44ffcc3f37926c36e52bd200b43b8b25))


### 🐛 버그 수정

* **agent-task:** 공유 브라우저 세션이 데몬을 잃은 뒤의 인계·되돌리기 전이를 더한다 ([add0cfc](https://github.com/openmake/openmake_llm/commit/add0cfc92d1a3bd0ad2246f8ad35a04a4cb10eb3))
* **agent-task:** 공유 브라우저의 중간 실패 복구와 겹친 시작을 바로잡는다 ([8cfbe86](https://github.com/openmake/openmake_llm/commit/8cfbe861ce68df312e2bbe36d62aa73d2e5a4686))
* **agent-task:** 실행 도중 데몬 오류로 끝난 브라우저 호출을 완료로 읽지 않는다 ([42a9d33](https://github.com/openmake/openmake_llm/commit/42a9d33482528f2a6a1aef30d48d927e3b1efa69))
* **api:** 브라우저 입력과 인계 요청의 제한 시간을 각각 기동 시 검증한다 ([ae7cab7](https://github.com/openmake/openmake_llm/commit/ae7cab79f003f318b189967deb6756faffb81b7e))
* **task-runtime:** 멈춘 페이지가 공유 브라우저 데몬을 막지 않게 명령마다 시간 상한을 둔다 ([c6e0818](https://github.com/openmake/openmake_llm/commit/c6e0818a5e338c959561dbe451ee387901f17d50))
* **web:** 입력 줄이 예외 원문을 화면 문구로 넘기지 않는다 ([b302145](https://github.com/openmake/openmake_llm/commit/b302145862dbeadea30225e6d27e3ac552009080))


### ♻️ 리팩터링

* **task-runtime:** browser 도구와 브라우저 절차를 공유 브라우저로 옮기고 일회성 러너를 지운다 ([c96e3ea](https://github.com/openmake/openmake_llm/commit/c96e3eae357e76ff4326751b7127bd9521025273))
* **task-runtime:** 브라우저 액션 실행·판정을 러너와 데몬이 함께 쓰는 모듈로 옮긴다 ([7566dde](https://github.com/openmake/openmake_llm/commit/7566dde0e1955223edd5a057085188f813843d8e))

## [1.186.0](https://github.com/openmake/openmake_llm/compare/v1.185.4...v1.186.0) (2026-12-16)


### ✨ 기능

* **agent-task:** 완료 전에 엑셀 파일을 계산 엔진으로 다시 계산해 수식 오류와 답변 숫자 불일치를 확인한다 ([d486503](https://github.com/openmake/openmake_llm/commit/d4865036db80c916327c86fdaf818eec914a73bf))
* **web:** 작업 입력창에 "장시간 실행" 켜기를 두고, 켜면 한 번에 끝내지 못한 작업을 자동으로 이어 가게(longRunning: {}) 만든다 ([3528474](https://github.com/openmake/openmake_llm/commit/352847490f6945d71d98080de1aa5a681ecf2b63))


### 🐛 버그 수정

* **admin:** 사용자 목록을 열자마자 다음 쪽을 누르면 첫 쪽으로 돌아가던 것을 고친다 ([4de9d82](https://github.com/openmake/openmake_llm/commit/4de9d822364e9f439d9337a0886a00a61bf64133))


### ♻️ 리팩터링

* **agent-task:** 결과 불명 도구 호출 안내를 agent-task-unknown-outcome.ts 로 옮겨 프롬프트 파일을 600줄 아래로 낮춘다 ([af13213](https://github.com/openmake/openmake_llm/commit/af13213b8288f3eb9f259a43b480572aaa331dc0))

## [1.185.4](https://github.com/openmake/openmake_llm/compare/v1.185.3...v1.185.4) (2026-12-16)


### 🐛 버그 수정

* **agent-task:** 이어 하기 인계에 "확인된 사실" 칸을 두고, 구간 안 압축과 이미지 도구 기록에서 알아낸 값이 사라지지 않게 한다 ([351c51d](https://github.com/openmake/openmake_llm/commit/351c51de8854bad71f14eb4c1a21c23a7c06bc8a))

## [1.185.3](https://github.com/openmake/openmake_llm/compare/v1.185.2...v1.185.3) (2026-12-16)


### 🐛 버그 수정

* **agent-task:** 이미지 도구 관찰 기록에서 혼잣말·글자 수 제한을 걷어내고 잘린 기록을 알린다 ([0a79980](https://github.com/openmake/openmake_llm/commit/0a799806ce8a54f6ea44c013d46a0f8511ac8dd5))

## [1.185.2](https://github.com/openmake/openmake_llm/compare/v1.185.1...v1.185.2) (2026-12-16)


### 🐛 버그 수정

* **agent-task:** 이미지 도구(analyze_image·vision_ocr)가 작업 공간 이미지를 실제로 비전 모델에 보이게 한다 ([f44930b](https://github.com/openmake/openmake_llm/commit/f44930b8712ac48280f4afa855027d0923ced258))

## [1.185.1](https://github.com/openmake/openmake_llm/compare/v1.185.0...v1.185.1) (2026-12-15)


### 🐛 버그 수정

* **admin:** 사용자 추가에서 입력한 이름이 버려지던 것을 고친다 ([e8eef02](https://github.com/openmake/openmake_llm/commit/e8eef02ea9434813d78719407e7551465b4b90bd))
* **mcp:** browser-use(uvx)도 브라우저 서버 상한(1536m·pids 512)으로 띄운다 ([19dae4c](https://github.com/openmake/openmake_llm/commit/19dae4cf2ea70a7b7fd107957754e4cf8eb0c5b2))

## [1.185.0](https://github.com/openmake/openmake_llm/compare/v1.184.0...v1.185.0) (2026-12-15)


### ✨ 기능

* **admin:** 관리자 사용자 목록 화면(/admin/users)을 더한다 ([8eaf57e](https://github.com/openmake/openmake_llm/commit/8eaf57e671a6b233829648f01c0cebec2722dec7))
* **web:** 아티팩트 미리보기 셸이 신뢰 CDN 밖으로 요청하지 못하게 막는다 ([7152c87](https://github.com/openmake/openmake_llm/commit/7152c876c9566a39de0af696910d0ea1ef788612))
* **web:** 입력창에 받아쓰기(브라우저 음성 인식)를 더한다 ([1ab5127](https://github.com/openmake/openmake_llm/commit/1ab5127720d19a81d4f4ab8f731083cc70739394))
* **web:** 좁은 화면 채팅은 하단 탭 대신 머리줄 ☰ · 제목 ▾ · ✎ 를 쓴다 ([9bab41f](https://github.com/openmake/openmake_llm/commit/9bab41fcfbf06a74bc33b7b9d3bbd5e64b635699))


### 🐛 버그 수정

* **llm:** 게이트웨이가 옮겨 실은 대기 시간도 일시 차단으로 판정한다 ([a5f808a](https://github.com/openmake/openmake_llm/commit/a5f808aac012c4b8b0024c8e22d66bc906563587))

## [1.184.0](https://github.com/openmake/openmake_llm/compare/v1.183.0...v1.184.0) (2026-12-15)


### ✨ 기능

* **install:** 업데이트 확인이 같은 판에서 새로 들어올 구성요소를 알린다 ([7c9d6d1](https://github.com/openmake/openmake_llm/commit/7c9d6d1950d8d1e6a6120f7aab5fd75b8fcfbae8))
* **install:** 플러그인에 동봉된 MCP 서버를 설치하고 샌드박스에서 실행한다 ([f0f8bdc](https://github.com/openmake/openmake_llm/commit/f0f8bdcfc80da28836948a5058e2219aed6288b3))


### ♻️ 리팩터링

* **mcp-runtime:** 600줄 상한에 맞춰 동봉 폴더 설정과 펼친 폴더 찾기를 옮긴다 ([83c7995](https://github.com/openmake/openmake_llm/commit/83c79957c759a3de1b7d907c61450e399de71cf7))

## [1.183.0](https://github.com/openmake/openmake_llm/compare/v1.182.5...v1.183.0) (2026-12-15)


### ✨ 기능

* **search:** web_search 기본 제공 + extract_webpage 읽기 개선 ([e3c62ec](https://github.com/openmake/openmake_llm/commit/e3c62ec7d3ac5e8cbf34b51d184457f6c98724f2))


### 🐛 버그 수정

* **env:** SearXNG 기본 설정에서 yahoo 엔진 켜기 ([4c2136d](https://github.com/openmake/openmake_llm/commit/4c2136d624ff8d0a4485ef83b417868724385d98))

## [1.182.5](https://github.com/openmake/openmake_llm/compare/v1.182.4...v1.182.5) (2026-12-14)


### 📝 문서

* **changelog:** 1.182.5 에 실리는 README 정리([#2581](https://github.com/openmake/openmake_llm/issues/2581))를 적는다 ([4b2d8b4](https://github.com/openmake/openmake_llm/commit/4b2d8b45f8246baca91bc895f86368d80483f651))

## [1.182.4](https://github.com/openmake/openmake_llm/compare/v1.182.3...v1.182.4) (2026-12-14)


### 🐛 버그 수정

* **deps:** litellm 1.112.2 → 1.113.4 ([3271cc4](https://github.com/openmake/openmake_llm/commit/3271cc4323be570ec4fa3d51fe5bbfb491477a16))

### 📝 이 판 다음(1.182.5)에 실리는 변경

자동 노트에서 빠지는 커밋이다(release-please 설정에서 `docs` 는 숨김 범주라 릴리스 PR 을 열지 않고 노트에도 싣지 않는다). 코드 변경은 없고 README 문서만 1.182.5 에 들어 있다.

* **readme:** 다섯 언어 README(en·ko·ja·zh-CN·de)의 설치·실행·시험 안내를 맞춘다 ([a04c586](https://github.com/openmake/openmake_llm/commit/a04c586362e2df55faf5ff55736593e8ce991b74)) — dev 직접 커밋, [#2580](https://github.com/openmake/openmake_llm/pull/2580) 으로 main 승격
* **readme:** 부록 B 링크에 한국어 문서 표시 추가 ([c09467a](https://github.com/openmake/openmake_llm/commit/c09467aa2562c9f12d2d867d49552313d04acf11)) — [#2581](https://github.com/openmake/openmake_llm/pull/2581)

## [1.182.3](https://github.com/openmake/openmake_llm/compare/v1.182.2...v1.182.3) (2026-12-14)


### 🐛 버그 수정

* **deps:** bump helmet from 8.3.0 to 9.0.0 ([6aa215c](https://github.com/openmake/openmake_llm/commit/6aa215cdb5bc7542d7a6aee57765bde1d810f20a))
* **deps:** bump helmet from 8.3.0 to 9.0.0 ([78460e0](https://github.com/openmake/openmake_llm/commit/78460e08cf77a8ea1efa4ec52f7445410d84ff1c))
* **deps:** bump the minor-and-patch group with 18 updates ([2a7ac7a](https://github.com/openmake/openmake_llm/commit/2a7ac7a98110a2120df72f85d53bd7890a2e0383))
* **deps:** bump the minor-and-patch group with 18 updates ([f35130b](https://github.com/openmake/openmake_llm/commit/f35130bcb7b2ce9b58f0317d82ed6363b61e4a2d))
* **deps:** node 26.14.0 → 26.15.0 ([36b8e6e](https://github.com/openmake/openmake_llm/commit/36b8e6e201470f6572530f613ae3af6396cc4a0c))
* **deps:** 디자인 시스템 0.7.22 올림에 맞춰 모델용 컴포넌트 참조를 다시 생성 ([3f5450e](https://github.com/openmake/openmake_llm/commit/3f5450e0ea2d68d8e3ea44060dda816a997f517a))

## [1.182.2](https://github.com/openmake/openmake_llm/compare/v1.182.1...v1.182.2) (2026-12-14)


### 🐛 버그 수정

* **deps:** bump pgvector/pgvector from 0.8.7-pg16-trixie to 1.0.0-pg16-trixie in /infra ([608c051](https://github.com/openmake/openmake_llm/commit/608c051d731a2d175af995d0e53bb7357384ee5b))
* **deps:** bump pgvector/pgvector in /infra ([ca3ceb2](https://github.com/openmake/openmake_llm/commit/ca3ceb23cd6d0e046227959a1da26644c5112343))

## [1.182.1](https://github.com/openmake/openmake_llm/compare/v1.182.0...v1.182.1) (2026-12-14)


### 🐛 버그 수정

* **deps:** bump redis from 8.12.1-alpine to 8.12.2-alpine in /infra ([e1fc323](https://github.com/openmake/openmake_llm/commit/e1fc323102b8ebf8c2ed8a0b16b01f66167f5df5))

## [1.182.0](https://github.com/openmake/openmake_llm/compare/v1.181.2...v1.182.0) (2026-12-13)


### ✨ 기능

* **llm:** 역할 게이트웨이를 단일 공급자와 사용자에 한정해 단계 전환 ([5cde605](https://github.com/openmake/openmake_llm/commit/5cde605406c79e317722241ca6bedb98ba747c3a))

## [1.181.2](https://github.com/openmake/openmake_llm/compare/v1.181.1...v1.181.2) (2026-12-13)


### 🐛 버그 수정

* **ci:** BYOK 대조 스크립트를 그 시험이 도는 pipeline 묶음에 정확 매핑 ([f91e149](https://github.com/openmake/openmake_llm/commit/f91e149422e7c903592c0ca50a631fba7520985c))
* **cost:** 미등록 단가 사용량을 명세서·원장에서 무료와 구분하고 임베딩 비용 주체·토큰을 바로잡음 ([709c230](https://github.com/openmake/openmake_llm/commit/709c2305d57f7499f9c00fdc281a43a93e982fd6))
* **cost:** 외부 사용량 표 금액을 원장 단가 해석으로 일원화하고 역할 경로 확정 비용을 받음 ([42b07c2](https://github.com/openmake/openmake_llm/commit/42b07c2b5c8a4c0553ed25abc87bdb0351a4ab9e))
* **llm:** 게이트웨이 경유 403 의 사유를 응답에 있는 만큼만 남기고, 없으면 게이트웨이가 넘기지 않았다고 적음 ([8095c79](https://github.com/openmake/openmake_llm/commit/8095c79a1556823ba95d6d11d245ce835e99e476))
* **ops:** BYOK 대조 스크립트가 실패 호출만 있는 모델을 불일치로 보던 오탐을 고침 ([8181e46](https://github.com/openmake/openmake_llm/commit/8181e46b7c7c8b4cf88cf34f43f38f9ad45e9f21))

## [1.181.1](https://github.com/openmake/openmake_llm/compare/v1.181.0...v1.181.1) (2026-12-13)


### 🐛 버그 수정

* **chat:** 서버 사전 검색이 결과를 실은 요청은 첫 턴 web_search 강제를 충족한 것으로 봄 ([ec2a8fe](https://github.com/openmake/openmake_llm/commit/ec2a8fe75a04931832cde1fc231eaeb6862e5efd))

## [1.181.0](https://github.com/openmake/openmake_llm/compare/v1.180.0...v1.181.0) (2026-12-13)


### ✨ 기능

* **api:** observe 의 tool_route 기록에 decision(enforce 였다면의 라우터 판정) 추가 ([fd61874](https://github.com/openmake/openmake_llm/commit/fd618748636de3af287b8c0836fcc1e592967ddf))

## [1.180.0](https://github.com/openmake/openmake_llm/compare/v1.179.0...v1.180.0) (2026-12-13)


### ✨ 기능

* **api:** observe 에서 도구를 실은 턴의 빈 응답도 enforce 였다면의 사유로 tool_route 기록 ([0e6cc39](https://github.com/openmake/openmake_llm/commit/0e6cc3951796aa23503de3fb35877a70b6a61c0a))


### ♻️ 리팩터링

* **api:** 외부 LLM 도구 노출 정책 설정을 runtime-limits-external-tools 로 분리 ([b586b7b](https://github.com/openmake/openmake_llm/commit/b586b7b5ef3ca4a7e072550f166793bf2687a6fc))

## [1.179.0](https://github.com/openmake/openmake_llm/compare/v1.178.1...v1.179.0) (2026-12-13)


### ✨ 기능

* **llm:** 역할별 외부 추론을 LiteLLM 게이트웨이로 편입(후보 패치 적용) ([ea5d309](https://github.com/openmake/openmake_llm/commit/ea5d309d41f93f53eca7cbc8f684ed51bffc943a))


### 🐛 버그 수정

* **agent:** 같은 작업 체크포인트에서만 도구 실행 근거 복원 ([232c740](https://github.com/openmake/openmake_llm/commit/232c7402686787780ef8aa4811dcad31dc164558))
* **agent:** 도구 경로 전환 뒤 실행 근거 없는 완료 차단 ([d136cf7](https://github.com/openmake/openmake_llm/commit/d136cf7cb57eb05b82014cb371fe8fe48aebf83f))
* **agent:** 미완 계획 없는 첫 행동 턴의 도구 필요 여부를 구조 근거로 판정(first_action) ([9fadc30](https://github.com/openmake/openmake_llm/commit/9fadc30bf35a669c9155832e415e6fb5d2ff9a48))
* **agent:** 실행 근거 없이 막힌 작업의 실패 사유를 원인·다음 행동 문구로 보여 줌 ([89beda5](https://github.com/openmake/openmake_llm/commit/89beda5db93da662d3312986eb2e3ecf04e140f6))
* **agent:** 실행 근거가 없으면 기존 주차 체크포인트 호출 유지 ([d06a18c](https://github.com/openmake/openmake_llm/commit/d06a18c11227347305c39e6dfe356cd1d97113ee))
* **api:** 외부 채팅 첫 턴 강제 도구를 1회 실행하거나 명시적으로 실패하게 함 ([2192429](https://github.com/openmake/openmake_llm/commit/21924290c7c66d444613bed48db0df4eacc8d55f))
* **chat:** enforce 필수 검색 첫 턴의 빈 응답이 도구 없는 재질문으로 성공하지 않게 함 ([3eb51ac](https://github.com/openmake/openmake_llm/commit/3eb51acab7d26209fc82dce584e21a9a83ed29a5))
* **chat:** 강제 턴의 빈 응답은 기존 빈 응답 규칙에 맡기고 named 근거를 자동 선택과 분리 ([c34f07f](https://github.com/openmake/openmake_llm/commit/c34f07f683c51b9a1cf0ec0e459c29db18e8412e))
* **chat:** 강제 턴의 사용자 확인 질문은 미호출로 보지 않음 ([c1c31b0](https://github.com/openmake/openmake_llm/commit/c1c31b0bf19516ba3776920b2d49dfe8815525fb))
* **cost:** 외부 모델 원장에서 미등록 단가와 명시된 0의 출처 구분 ([02da8fe](https://github.com/openmake/openmake_llm/commit/02da8fed93c1e40a1b31294b8f570deaa80f6d34))
* **llm:** 역할 게이트웨이 예외를 카탈로그로 판정하고 재시도·키 격리 회귀 시험 보강 ([4d7a199](https://github.com/openmake/openmake_llm/commit/4d7a199ed875b76e80957c8024de0deb32d9e2ff))
* **llm:** 역할 게이트웨이 인증 실패 격리 및 마스터 키 누락 차단 ([acb0acf](https://github.com/openmake/openmake_llm/commit/acb0acf4d82538ec06f42a0714ff43438ea1b7dd))


### ♻️ 리팩터링

* **agent:** 체크포인트 실행 근거를 저널 IO 에서 분리 ([7ed0628](https://github.com/openmake/openmake_llm/commit/7ed0628af8d622d5d5b52175ce8ccf3153361a60))

## [1.178.1](https://github.com/openmake/openmake_llm/compare/v1.178.0...v1.178.1) (2026-12-13)


### 🐛 버그 수정

* **chat:** 도구 호출 실패 전환 사유를 다국어 안내에 반영 ([c983fbd](https://github.com/openmake/openmake_llm/commit/c983fbd53b4d27874b938889589c22ffead42bac))

## [1.178.0](https://github.com/openmake/openmake_llm/compare/v1.177.0...v1.178.0) (2026-12-13)


### ✨ 기능

* **agent-task:** 외부 role 모델의 도구 거절·빈 필수 턴을 판정해 내부로 한 번 전환 ([325aaeb](https://github.com/openmake/openmake_llm/commit/325aaebe29cbe68df1ee6926e43e6dfb141a2d60))
* **api:** 외부 도구 판정 기록과 도구 필수 슬롯 배정 보호 추가 ([b8f08cd](https://github.com/openmake/openmake_llm/commit/b8f08cdd78f3feb706617d20829a618ac62c83d2))
* **api:** 외부 도구 판정 정책 변수 검증·이력 보강과 환경 변수 안내 추가 ([2746839](https://github.com/openmake/openmake_llm/commit/2746839bb17242c2c5419be5a1509d7064363747))
* **chat:** 외부 도구 거절·빈 응답을 채팅 경로에서 판정하고 내부로 한 번 전환 ([c17b7aa](https://github.com/openmake/openmake_llm/commit/c17b7aaa46dc9246e97e624190e86c76f7d6f2cb))
* **llm:** 외부 도구 판정 공통 함수와 정책 기본값 off 추가 ([ab7055d](https://github.com/openmake/openmake_llm/commit/ab7055d4253692be0955a35056a7beccf946e753))


### 🐛 버그 수정

* **chat:** 보내기 전에 내부로 돌린 요청은 외부 사용량 행을 남기지 않음 ([798d9d4](https://github.com/openmake/openmake_llm/commit/798d9d4dfc027417be2bcdecc8bfd26429998e7b))

## [1.177.0](https://github.com/openmake/openmake_llm/compare/v1.176.1...v1.177.0) (2026-12-13)


### ✨ 기능

* **chat:** 다시 연 대화에 내가 남긴 👍/👎 (시안 D10) ([45cdb35](https://github.com/openmake/openmake_llm/commit/45cdb351081417825223c4ff2f19dfce3452211f))
* **chat:** 답의 웹 검색 횟수를 저장해 다시 연 대화에도 "검색 N회" (시안 D12, 228) ([b68fec2](https://github.com/openmake/openmake_llm/commit/b68fec2bba982caf76bd3336c5c3f2ccfa4f940f))
* **chat:** 오류 안내의 "다른 모델로" — 고른 모델로 같은 질문을 이번 한 번만 (시안 L14) ([31f16a3](https://github.com/openmake/openmake_llm/commit/31f16a3d321c4059e5e9bb29e7f27673f2e4635c))
* **chat:** 폴더 색 · 대화 고정 (시안 G10 · H7 · RM1, 227) ([bfb1fd6](https://github.com/openmake/openmake_llm/commit/bfb1fd62fd66ba4b2ca5bffc239361defb3f52d5))


### 🐛 버그 수정

* **contracts:** swagger 가 빌드된 패키지 없이 서도록 — CI Gate 0(계약 drift) 복구 ([b8a7ee3](https://github.com/openmake/openmake_llm/commit/b8a7ee34b6105d68bf2b58e104d14afe66c927e8))
* **web:** separate completed delegation instructions from auto-task goals ([5cb8bef](https://github.com/openmake/openmake_llm/commit/5cb8bef1ad25c21bfdced109a623e0d0c22e9d98))
* **web:** 첨부·보고서 자동 위임에서 이미 실행한 작업 생성 지시 분리 ([eeed57b](https://github.com/openmake/openmake_llm/commit/eeed57bcfc2fcd54af44c969a1ce6831358a83fc))

## [1.176.1](https://github.com/openmake/openmake_llm/compare/v1.176.0...v1.176.1) (2026-12-12)


### 🐛 버그 수정

* **api:** guard parked expiry and provider auth, correlate chat and task execution ([b193731](https://github.com/openmake/openmake_llm/commit/b193731a00e2f8eb2f16f3b46c4573dceb1d5284))
* **web:** isolate tab streams, honor auto-task turn limits and preserve chat line breaks ([2bbae2e](https://github.com/openmake/openmake_llm/commit/2bbae2ed18f90814f5c5f9007ee8dd689b8ebf6f))

## [1.176.0](https://github.com/openmake/openmake_llm/compare/v1.175.0...v1.176.0) (2026-12-12)


### ✨ 기능

* 시안 대조 — 저장된 데이터 읽기·문구로 되는 항목(N3·L13·활동 줄·D11·H3·AG3·AD2) ([c501ddc](https://github.com/openmake/openmake_llm/commit/c501ddcab1b19870a7f7395c2b2cbf510c61030f))


### 🐛 버그 수정

* **api:** separate current attachments from history and classify judge 403 responses ([2d88b79](https://github.com/openmake/openmake_llm/commit/2d88b7931a59217c35c22e181d5c444fd5d26e29))
* **db:** 마이그레이션 226 은 키·캐시·배정만 지우고 기록은 남긴다 ([f0a60af](https://github.com/openmake/openmake_llm/commit/f0a60af684ff094277985f095a003eb9e441f201))
* **db:** 마이그레이션 226 이 제거한 provider 모델을 가리키는 모델 배정도 지운다 ([bc4a8b3](https://github.com/openmake/openmake_llm/commit/bc4a8b3f420174d1e78e61e39d63870607b1e5aa))
* **models:** 카탈로그에서 빠진 provider 의 저장 기본 모델은 not_listed 로 판정한다 ([9c5991a](https://github.com/openmake/openmake_llm/commit/9c5991affa981757d445f51086141811a4fb968d))

## [1.175.0](https://github.com/openmake/openmake_llm/compare/v1.174.0...v1.175.0) (2026-12-12)


### ✨ 기능

* **agent-task:** 작업 검증 결과 4상태를 응답·관측·웹 목록과 상세에 검증 통과·검증 없음·판정 불가·검증 실패로 보임 ([0a17110](https://github.com/openmake/openmake_llm/commit/0a1711087524d522c192bc7f4052ba656239a0a5))
* **web:** 채팅 작업 카드에도 끝난 작업의 검증 결과 뱃지를 보임 ([b4beca0](https://github.com/openmake/openmake_llm/commit/b4beca05ca4b53a3f1cdd4392547feea362afade))
* 채팅과 에이전트 작업의 위임·재개·완료 검증 개선 ([14758c9](https://github.com/openmake/openmake_llm/commit/14758c9a5e2058e8612f7b1c224403ace008bce0))


### 🐛 버그 수정

* **agent-task:** 모델 대기 재개·만료를 작업 모델별로 판단하고 주차 목록 200건 상한을 없앰 ([5d04205](https://github.com/openmake/openmake_llm/commit/5d042056dc67c969988e77933990f756ed92d052))
* **agent-task:** 수정 요청 한도에 닿아도 최종 수정본을 다시 검사함 ([ef5f118](https://github.com/openmake/openmake_llm/commit/ef5f118f668a7bfcb8eb7185e603c2d3f149ec9f))
* **agent-task:** 위임 중복 판정에 첨부 내용과 채팅 요청 범위를 넣고 자동 위임 조건을 좁힘 ([88a2387](https://github.com/openmake/openmake_llm/commit/88a2387ca50fa90435d1414e5b271033e386decc))
* **agent-task:** 첫 체크포인트 전에 재시작으로 끊긴 작업을 실행한 동작이 없으면 처음부터 다시 실행함 ([b2de65e](https://github.com/openmake/openmake_llm/commit/b2de65e9c4623e4fee98c1568768848dc9d56bc7))
* **agent-task:** 판정 호출 실패를 파싱 실패와 구분해 기록하고 외부 판정 모델 실패는 내부 모델로 한 번 다시 판정함 ([c876a3b](https://github.com/openmake/openmake_llm/commit/c876a3b5554e779eb986b81685fe1d9b46366844))
* **api:** 작업 검증 상태의 null 허용 형식을 OpenAPI 3.0 규격에 맞춤 ([43596c2](https://github.com/openmake/openmake_llm/commit/43596c2855044230a936217f3c58c4bbfd2819ea))
* **chat:** 본문 없이 추론만 남은 답변을 추론으로 대신하지 않고 정해진 안내문으로 답함 ([515304c](https://github.com/openmake/openmake_llm/commit/515304c2c87ea222606ad1f6161c825cf6d4d5d3))
* **chat:** 외부 모델이 도구 실행 뒤 실패해 기본 모델로 폴백해도 같은 부작용 도구를 다시 실행하지 않음 ([7fc7fa5](https://github.com/openmake/openmake_llm/commit/7fc7fa5f15cfa0a57efa55377861a16ba6fad500))
* **web:** 게스트 대화에서 Knowledge 배너 조회를 보내지 않음 ([c35fb5e](https://github.com/openmake/openmake_llm/commit/c35fb5e2fd0d32984d86f4383f6fb75c45c932fe))
* **web:** 답변 중 새로고침하면 그 대화를 다시 열고 서버가 이어 가던 답변을 이어받음 ([12bb80f](https://github.com/openmake/openmake_llm/commit/12bb80fdc879423b8745ae31756d13a700334666))

## [1.174.0](https://github.com/openmake/openmake_llm/compare/v1.173.14...v1.174.0) (2026-12-12)


### ✨ 기능

* **web:** 시안 결정분 — 머리줄 제목 메뉴 · 임시 제목 · 사람이 읽는 단계 줄 · 모델 팝오버 · 오류 원인 접기 ([4b69fe2](https://github.com/openmake/openmake_llm/commit/4b69fe2bd2daf62a8637dca7fa7c65196510f378))
* **web:** 시안 결정분 — 행 메뉴 공유 · 기록 ⋯ 메뉴 · ⌘K 폴더와 새 창 · 패널을 열면 사이드바 레일 · 390 드로어 대화 먼저 ([521ed00](https://github.com/openmake/openmake_llm/commit/521ed00daccfb49f94a4f7329d3b7ab1b09560dc))
* **web:** 시안 결정분 — 확장 드로어 정보 · 권한 행 · 단추 줄, 출처 안쪽 카드, 만들기 카드 입구 ([2bba4bc](https://github.com/openmake/openmake_llm/commit/2bba4bc1ca04b0e55b2249bd3a23219b270a9e93))

## [1.173.14](https://github.com/openmake/openmake_llm/compare/v1.173.13...v1.173.14) (2026-12-12)


### 🐛 버그 수정

* **web:** 시안 마지막 묶음 — 인용 미리보기 · 설정 카드 · 작업 산출물 · 드로어 머리, 좁은 화면 시트 "중단" · 빈 미리보기는 코드 탭 ([ca84b90](https://github.com/openmake/openmake_llm/commit/ca84b90c57e84af7f665813ff1723ae1f5279e49))

## [1.173.13](https://github.com/openmake/openmake_llm/compare/v1.173.12...v1.173.13) (2026-12-12)


### 🐛 버그 수정

* **chat:** 코드 블록 · 인라인 코드 안의 아티팩트 태그 예시는 글 그대로 둔다 ([7ae03b8](https://github.com/openmake/openmake_llm/commit/7ae03b88fd7999face0b1b5895d20de690ade7f5))

## [1.173.12](https://github.com/openmake/openmake_llm/compare/v1.173.11...v1.173.12) (2026-12-12)


### 🐛 버그 수정

* **artifact:** 제목이 파일 이름처럼 끝나면 확장자를 한 번 더 붙이지 않는다 ([b01f49e](https://github.com/openmake/openmake_llm/commit/b01f49e14799af0e2c04d236da20fc5a502f2fd0))
* **web:** 예전 답 태그 원문 나누기를 iOS 와 같게 — 코드 예시는 그대로, 잘린 태그가 안내를 먹지 않게 ([8749e46](https://github.com/openmake/openmake_llm/commit/8749e460899af1b8e9b5c5c251939c014f476684))

## [1.173.11](https://github.com/openmake/openmake_llm/compare/v1.173.10...v1.173.11) (2026-12-12)


### 🐛 버그 수정

* **ios:** 다시 연 대화에 남은 아티팩트 태그 원문을 "받은 데까지만" 카드로 그린다 ([19f9949](https://github.com/openmake/openmake_llm/commit/19f9949bbf86d6bf6e33a7197b50930dd7a58627))
* **ios:** 태그 원문 나누기가 긴 답에서 느려지지 않게, 속성 길이는 서버 · 웹과 같은 단위로 ([3cd5e69](https://github.com/openmake/openmake_llm/commit/3cd5e69f69ad12a94c4d32ebae0ce3a6e44d99d1))

## [1.173.10](https://github.com/openmake/openmake_llm/compare/v1.173.9...v1.173.10) (2026-12-12)


### 🐛 버그 수정

* **api:** 오류로 끊긴 답을 저장할 때 아티팩트 태그 원문을 걷어 낸다 ([5cab1ac](https://github.com/openmake/openmake_llm/commit/5cab1acc4d41782aadebe8fb82c33a1ea248e407))
* **web:** 다시 연 대화에 남은 아티팩트 태그 원문을 "저장 안 됨" 카드로 그린다 ([1aecbde](https://github.com/openmake/openmake_llm/commit/1aecbdefbed02bd7341588c52d1c6d603dbac74c))

## [1.173.9](https://github.com/openmake/openmake_llm/compare/v1.173.8...v1.173.9) (2026-12-12)


### 🐛 버그 수정

* **ios:** 중지·오류·끊김으로 끝난 답의 아티팩트 카드가 스피너로 남지 않게 ([43ee53c](https://github.com/openmake/openmake_llm/commit/43ee53c603fc88399592c351dbcb7523cb2ff015))
* **web:** 끊겨 저장되지 않은 아티팩트는 서버가 필요한 단추를 감추고 알린다 ([9a87b79](https://github.com/openmake/openmake_llm/commit/9a87b79af879392d179c2f80607f3102afc17e28))

## [1.173.8](https://github.com/openmake/openmake_llm/compare/v1.173.7...v1.173.8) (2026-12-12)


### 🐛 버그 수정

* **web:** 중지·오류로 끝난 답의 아티팩트가 "생성 중" 으로 남지 않게 ([553ef2d](https://github.com/openmake/openmake_llm/commit/553ef2d698e934c5f358d3a88647f2ef5d3814ef))

## [1.173.7](https://github.com/openmake/openmake_llm/compare/v1.173.6...v1.173.7) (2026-12-12)


### 🐛 버그 수정

* **web:** 관리자 하위 화면 한국어 문구를 해요체로 ([b8e5dbc](https://github.com/openmake/openmake_llm/commit/b8e5dbc26a51291c1a7ad9a9856281ae37310cd6))
* **web:** 그 밖의 화면 한국어 문구를 해요체로 ([13a3450](https://github.com/openmake/openmake_llm/commit/13a3450ae6202cc8be32a68c3a2a4411565ebcf7))
* **web:** 설치 · 확장 화면 한국어 문구를 해요체로 ([6030b82](https://github.com/openmake/openmake_llm/commit/6030b82c952ae2cb28181cae46eb85dba20c4160))
* **web:** 에이전트 작업 · 승인 · 공유 작업 화면 한국어 문구를 해요체로 ([63aaf60](https://github.com/openmake/openmake_llm/commit/63aaf60797e8fcf6dc1dd94952e03f5175860383))
* **web:** 지식(프로젝트) 화면 한국어 문구를 해요체로 ([f8ec9f7](https://github.com/openmake/openmake_llm/commit/f8ec9f783d0d1ce72a12c96d69592b11b15f2e92))

## [1.173.6](https://github.com/openmake/openmake_llm/compare/v1.173.5...v1.173.6) (2026-12-12)


### 🐛 버그 수정

* **web:** "대화 히스토리" 를 "대화 기록" 으로 — 사이드바 이름과 같게 ([faaec71](https://github.com/openmake/openmake_llm/commit/faaec71fd6cca0f7939191e2ab4b69808900384b))
* **web:** 관리자 그룹 탭을 좁은 폭에서도 가로 탭으로 둔다 ([1fda5c6](https://github.com/openmake/openmake_llm/commit/1fda5c65af6aedd13f127aaddcc2723c386c19bf))
* **web:** 관리자 숫자 카드 — 값이 있으면 숫자 그대로, 링크 글자는 "상태 보기" 문구일 때만 ([5668c77](https://github.com/openmake/openmake_llm/commit/5668c77b9860ab43d2ec10a3702698067a3d5587))
* **web:** 멈추거나 오류로 끊긴 답엔 동작 줄 · 메타 없이 안내 상자만 둔다 ([e5f8a31](https://github.com/openmake/openmake_llm/commit/e5f8a3164aa34172fda12f4f3081496496c1345a))
* **web:** 빠른 시작 설명을 시안 v2 의 짧은 글로 바꾼다 ([a7882c8](https://github.com/openmake/openmake_llm/commit/a7882c812abec32ea9188676399e0705d0c1c1f8))
* **web:** 사이드바 대화 행 메뉴의 "대화 삭제" 를 "삭제" 로 ([2732e97](https://github.com/openmake/openmake_llm/commit/2732e972fff1ffdd5fcd1c22d937cdc8fb43a0af))
* **web:** 생성 중엔 답 아래 모델 메타를 그리지 않는다 ([bdc5234](https://github.com/openmake/openmake_llm/commit/bdc52345d29bdb6ec5a217937ece65dd2f36faa3))
* **web:** 설정 — 사용자 지시문 제목에서 "(Custom Instructions)" 를 뺀다 ([42b1c40](https://github.com/openmake/openmake_llm/commit/42b1c401fedecc08dd5aef15a8abb536e6c54425))
* **web:** 설정 — 탭 이름을 되풀이하는 카드 제목 줄을 뺀다 ([9a60f84](https://github.com/openmake/openmake_llm/commit/9a60f84bc05d3d7e0f1c82989c5ffd04f46ab013))
* **web:** 시간 · 날짜 표기를 시안 v2 형식으로 — 형식은 lib/date-format 한 곳 ([034a620](https://github.com/openmake/openmake_llm/commit/034a6208c8b8eebb83472dd00e31f745f0053b03))
* **web:** 시안 문장과 같은 화면의 한국어 문구를 해요체로 맞춘다 ([4476908](https://github.com/openmake/openmake_llm/commit/4476908722143fb408af98de52aec877a8d3d0a9))
* **web:** 에이전트 — 완료 기준은 문구만 보이고 "완료 기준:" 접두는 읽기 프로그램에만 ([bb278bf](https://github.com/openmake/openmake_llm/commit/bb278bf4ccd820561384e6ebe7435432777a4dd6))
* **web:** 좁은 폭의 관리자 최근 가입 표에서 가입일 · 마지막 로그인 열을 뺀다 ([796c9c4](https://github.com/openmake/openmake_llm/commit/796c9c450e024412abe2a9283462afe64e9e8e4b))

## [1.173.5](https://github.com/openmake/openmake_llm/compare/v1.173.4...v1.173.5) (2026-12-12)


### 🐛 버그 수정

* **web:** 모바일 틀에선 답 아래 모델 · 시간 메타를 숨긴다 ([380bd78](https://github.com/openmake/openmake_llm/commit/380bd7851a0721edea70c67d8ab6d8ffae7a0247))
* **web:** 모바일 틀에선 메타만 담은 줄을 줄째 숨긴다 — 빈 줄을 남기지 않게 ([3e73859](https://github.com/openmake/openmake_llm/commit/3e73859e6bf806e31785d46a462794a12c26f698))
* **web:** 빈 화면 · 첨부를 시안 v2 치수에 맞춘다 ([9f59e12](https://github.com/openmake/openmake_llm/commit/9f59e12781242c32985d62e9cad03ea6e6b831f7))

## [1.173.4](https://github.com/openmake/openmake_llm/compare/v1.173.3...v1.173.4) (2026-12-12)


### 🐛 버그 수정

* **web:** 관리자 — 상태 화면 카드는 링크 글자, 모델 이름 본문 글꼴, 최근 가입 표 모양 ([12e9e2d](https://github.com/openmake/openmake_llm/commit/12e9e2d2e3b2164b9f88654df7c12b1cc3b02adc))
* **web:** 기록 — 머리에 새 폴더, 폴더 개수는 레일 오른쪽 끝, 시간은 본문 글꼴 ([7ccbba6](https://github.com/openmake/openmake_llm/commit/7ccbba627d258e2446beed937fed99eb7426620a))
* **web:** 대화 머리줄을 화면 폭 전체로 — 출처 · 아티팩트 패널은 머리줄 아래에서 시작한다 ([63f43a5](https://github.com/openmake/openmake_llm/commit/63f43a52d73eb4ae14d9f6443504ae6415a7d693))
* **web:** 대화 속 아티팩트 카드를 시안 크기와 열린 카드 강조로 ([f188d4c](https://github.com/openmake/openmake_llm/commit/f188d4cd22f7029a3c738f550fffffb5ba1d5afb))
* **web:** 설정 — 사용자 지시문 입력을 세 줄로 ([b75ee41](https://github.com/openmake/openmake_llm/commit/b75ee416f40abfc949fab3927f71131e0b7fc8c6))
* **web:** 아티팩트 댓글 입력을 시안 한 줄 입력 모양으로 ([103b76d](https://github.com/openmake/openmake_llm/commit/103b76df7350017bcf07fdb898c9b6b8c47ba3a2))
* **web:** 아티팩트 코드 탭 줄바꿈 토글을 되살린다 — 줄 번호는 원문 줄마다 칸으로 ([6eacba6](https://github.com/openmake/openmake_llm/commit/6eacba62667752d0a19554b95326780f5ee90b4c))
* **web:** 아티팩트 코드 탭을 줄 번호 보기 하나로 — 코드 블록 겹침 · 복사 단추 둘을 없앤다 ([d300d2b](https://github.com/openmake/openmake_llm/commit/d300d2b1a5823cba277adc7761a693593b213eff))
* **web:** 아티팩트 패널 — 버전 메뉴 최신이 위 · 좁은 화면 버전 시각 · 전체 화면은 머리줄 아래 ([84ff03a](https://github.com/openmake/openmake_llm/commit/84ff03acdd884bc8eca362cf0de881871d2a0a12))
* **web:** 아티팩트 패널 머리 · 바닥 줄 · 출처 카드의 작은 치수를 시안 값으로 ([975f2a3](https://github.com/openmake/openmake_llm/commit/975f2a35caa8846571e8ee80bef7fcd9449e161b))
* **web:** 에이전트 — 넓은 폭에서 "실행 기록 N개" 를 단계 줄 오른쪽 위로 ([b8c19b4](https://github.com/openmake/openmake_llm/commit/b8c19b47dc0b9616f5ea90ee3a498a1128c3a5ab))
* **web:** 확장 — 주소로 설치에 + 아이콘, 탭 글자 굵기 500 · 높이 36, 검색에 돋보기 ([e235d47](https://github.com/openmake/openmake_llm/commit/e235d478deccdfb6d3929f45c3e0978a5b364425))

## [1.173.3](https://github.com/openmake/openmake_llm/compare/v1.173.2...v1.173.3) (2026-12-12)


### 🐛 버그 수정

* **web:** 320 에서 관리자 쪽이 가로로 밀리지 않게 표 카드를 기준 조상으로 둔다 ([962f683](https://github.com/openmake/openmake_llm/commit/962f683c443a23da90972a9b6f8c5dae325cc768))
* **web:** 개발자 허브(문서·API 접근·데스크톱 앱)를 같은 쪽 틀(1120)로 ([aeb0773](https://github.com/openmake/openmake_llm/commit/aeb0773fc597251bd13769d53866e962027a38bf))
* **web:** 관리자 숫자 카드를 모바일에서도 두 열로 둔다 ([06920b8](https://github.com/openmake/openmake_llm/commit/06920b8e1e5ddda9a3e291bcc20bbf869801832e))
* **web:** 관리자 일별 차트를 늘 14칸으로 그린다 — 빈 날은 막대 없는 칸 ([3954983](https://github.com/openmake/openmake_llm/commit/395498387e0a9e83173f21849f9dc47507b71a99))
* **web:** 모바일 하단 탭의 포커스 표시를 칸 안쪽에 그린다 ([5d49630](https://github.com/openmake/openmake_llm/commit/5d4963074d50b3a194334528b029355d245a575a))
* **web:** 설정 모바일 — 탭은 가로 세그먼트, 짧은 컨트롤은 라벨 오른쪽 한 줄 ([1ae74af](https://github.com/openmake/openmake_llm/commit/1ae74af209d7dadaa0d42fc87a1128c3e6ce52f7))
* **web:** 설치(960)·조직 확장 배포(1120)를 쪽 틀로 ([79ef6f3](https://github.com/openmake/openmake_llm/commit/79ef6f3731d778027d87caf492702e23267ccc18))
* **web:** 아티팩트·승인 대기·사용량·커스텀 에이전트를 쪽 틀(1120)로 ([f59cb77](https://github.com/openmake/openmake_llm/commit/f59cb77977d416b1ee8b11a12591565cd2f3dc69))
* **web:** 지식 목록(add-on)이 Base 쪽 틀(1120)을 쓴다 ([bc2ec8d](https://github.com/openmake/openmake_llm/commit/bc2ec8db06890244ea840c989ca1a502d83658a4))
* **web:** 진행 중 · 중지 · 오류 상태와 토스트를 시안 v2 에 맞춘다 ([37ac0ec](https://github.com/openmake/openmake_llm/commit/37ac0ecf7a5c5b1cca158e838429ef4e88403211))
* **web:** 흐르는 답에서 머리만 온 표 줄을 원문으로 보이지 않게 감춘다 ([14a039b](https://github.com/openmake/openmake_llm/commit/14a039bf36d9891783fc3ac9a73e3743d0119ca7))

## [1.173.2](https://github.com/openmake/openmake_llm/compare/v1.173.1...v1.173.2) (2026-12-12)


### 🐛 버그 수정

* **web:** 다크 입력창 · 제안 카드 · 코드 블록 · 표 머리 바탕을 시안 v2 에 맞춘다 ([8172cd6](https://github.com/openmake/openmake_llm/commit/8172cd6028545e1b3052015938b98828066fbb4d))
* **web:** 비교 화면의 아래 붙은 입력 막대도 토스트가 비켜 선다 ([aeca62b](https://github.com/openmake/openmake_llm/commit/aeca62b052db35a7e20883dff3626df9cd4ddd1e))
* **web:** 생성 중 입력창 테두리와 흐르는 답 끝 표시를 시안처럼 ([43495cd](https://github.com/openmake/openmake_llm/commit/43495cd120e9a9ada8ec875d236df7650e19d5ba))
* **web:** 입력창 · 읽기 폭 · 안내 문구를 시안 치수로 ([e1467d5](https://github.com/openmake/openmake_llm/commit/e1467d5477d2171a07326db8c2529ad92b523387))
* **web:** 채팅 머리줄을 시안 크기로 — 52 · 선 없음 · ghost sm 단추 ([490bff8](https://github.com/openmake/openmake_llm/commit/490bff8eb38c5ec74ca9c816b92a059a8e08ab04))
* **web:** 코드 블록 여백 · 굵게 · 단락 간격 · 말풍선 최대 폭 · 본문 자간을 시안 v2 에 맞춘다 ([9735856](https://github.com/openmake/openmake_llm/commit/9735856b5ca2535d61c58234fa8b9ce19e2a8c01))

## [1.173.1](https://github.com/openmake/openmake_llm/compare/v1.173.0...v1.173.1) (2026-12-12)


### 🐛 버그 수정

* **web:** 모바일 드로어에서 지금 화면과 같은 곳의 링크를 눌러도 드로어를 닫는다 ([e01ed62](https://github.com/openmake/openmake_llm/commit/e01ed62224b5bd54d1a01e8d21ddd2c7138e5a54))

## [1.173.0](https://github.com/openmake/openmake_llm/compare/v1.172.3...v1.173.0) (2026-12-12)


### ✨ 기능

* **web:** 시안 쪽 틀(PageFrame) — 틀 안에서는 머리·본문·탭을 흐름 안 모양으로 ([63162ad](https://github.com/openmake/openmake_llm/commit/63162ad45abacab3e57a2593e795e299a68c426a))


### 🐛 버그 수정

* **web:** 관리자 화면을 쪽 틀(1120)로 — add-on 관리자 화면도 같은 틀 ([f03f187](https://github.com/openmake/openmake_llm/commit/f03f1877738ce17018aca61824a3a1b872c7c70a))
* **web:** 답 본문 글자·표·인용 알약·사용자 말풍선을 시안 v2 에 맞춘다 ([b8d2af9](https://github.com/openmake/openmake_llm/commit/b8d2af90379bcb45bd798f39b00c81e33e373417))
* **web:** 답 표 칸의 한글을 낱말 단위로만 꺾는다 ([94684a4](https://github.com/openmake/openmake_llm/commit/94684a42bd9d776af2e27c13fceb0c7d59e84bb9))
* **web:** 대화 기록·딥 리서치 탭을 쪽 틀(960)로 — 폴더 레일 200 + 결과 두 열 ([39d859b](https://github.com/openmake/openmake_llm/commit/39d859b1072ecdc2b3b40a4e401db2d026d91873))
* **web:** 데스크톱에서도 토스트를 아래 붙은 입력창 위로 올린다 ([e42324d](https://github.com/openmake/openmake_llm/commit/e42324df10fa3f16c98c97ab64ddd9c5a52f42e7))
* **web:** 모바일 드로어에서 지난 대화를 열면 드로어를 닫는다 ([0a07c3b](https://github.com/openmake/openmake_llm/commit/0a07c3b49c77b726caa43eab5ebc3b57fa8d685e))
* **web:** 설정(1000)·확장(1040)을 쪽 틀로 ([6339aed](https://github.com/openmake/openmake_llm/commit/6339aed36d3e30e5dd930c1eeb8981055e7af24c))
* **web:** 에이전트 작업 목록·상세를 쪽 틀(1120)로 ([f2dac93](https://github.com/openmake/openmake_llm/commit/f2dac93f28005df707ffd79045c0f3b1d7cda6db))
* **web:** 토스트가 입력창 머리의 컨텍스트 줄도 비켜 선다 ([09928e8](https://github.com/openmake/openmake_llm/commit/09928e80314add0cbbf74cd494835f6ef6b18e45))

## [1.172.3](https://github.com/openmake/openmake_llm/compare/v1.172.2...v1.172.3) (2026-12-12)


### 🐛 버그 수정

* **llm:** read context limits from vLLM model metadata ([e758425](https://github.com/openmake/openmake_llm/commit/e758425666f47e9ce1e79b762e641c1722d69165))

## [1.172.2](https://github.com/openmake/openmake_llm/compare/v1.172.1...v1.172.2) (2026-12-12)


### 🐛 버그 수정

* **web:** 사이드바 행·토스트 단추의 키보드 포커스 외곽선이 보이게 한다 ([8c35241](https://github.com/openmake/openmake_llm/commit/8c35241fe786814bd7dd4fbef9048df54cbe9282))
* **web:** 토스트를 시안처럼 본문 열 가운데 아래에 둔다 ([7fb85fd](https://github.com/openmake/openmake_llm/commit/7fb85fd8676cf831af1c48d77d036b33c2a33ce3))

## [1.172.1](https://github.com/openmake/openmake_llm/compare/v1.172.0...v1.172.1) (2026-12-12)


### 🐛 버그 수정

* **web:** 좁은 폭에서 입력창 아래 줄이 두 줄로 접히지 않게 한다 ([6fe2f2a](https://github.com/openmake/openmake_llm/commit/6fe2f2aecd05390b3d8ab21c6c4f371aea8aab55))
* **web:** 켠 모드 칩을 relative 로 해 숨긴 이름이 칩 영역과 함께 움직이게 한다 ([6d15f68](https://github.com/openmake/openmake_llm/commit/6d15f683e3f4a737b89028b4a058b14e25186736))

## [1.172.0](https://github.com/openmake/openmake_llm/compare/v1.171.1...v1.172.0) (2026-12-11)


### ✨ 기능

* **web:** 확인 대화상자 공용 지점 confirmDialog·ConfirmHost 를 둔다 ([f1020fa](https://github.com/openmake/openmake_llm/commit/f1020fad98dc944de75bc62db39e2d39621dee1c))


### 🐛 버그 수정

* **web:** 둘러보기·만들기 탭의 좁은 폭에서도 확장 이름이 잘리지 않게 한다 ([3ca9070](https://github.com/openmake/openmake_llm/commit/3ca9070482a26c09d9219e15d6e84dc7df867300))
* **web:** 좁은 폭의 확장 목록에서 이름이 잘리지 않게 한다 ([7228c6a](https://github.com/openmake/openmake_llm/commit/7228c6ac4b952c4bf6731587b2d6c839f4aa5116))


### ♻️ 리팩터링

* **web:** 브라우저 확인창 42곳을 앱 확인 대화상자로 바꾼다 ([f33a034](https://github.com/openmake/openmake_llm/commit/f33a03420e8c611420e4b2a8965068a4cb7664f8))

## [1.171.1](https://github.com/openmake/openmake_llm/compare/v1.171.0...v1.171.1) (2026-12-11)


### 🐛 버그 수정

* **web:** 서버에 닿지 못한 요청의 실패 토스트를 화면 언어로 안내한다 ([bd1d4e2](https://github.com/openmake/openmake_llm/commit/bd1d4e25071d9e7afe006fef25891dedee7bc7a6))
* **web:** 서버에 닿지 못한 요청의 화면 안 오류도 화면 언어로 안내한다 ([a32a8f9](https://github.com/openmake/openmake_llm/commit/a32a8f9f9742ad80915b36994481fcb1df5dd65b))


### ♻️ 리팩터링

* **web:** 네트워크 실패 문구 판별 함수를 React 의존 없는 모듈로 옮긴다 ([9e33261](https://github.com/openmake/openmake_llm/commit/9e33261f6f4123f3c224cf2799f6badc5af9cb06))

## [1.171.0](https://github.com/openmake/openmake_llm/compare/v1.170.2...v1.171.0) (2026-12-11)


### ✨ 기능

* **web:** add-on 화면의 알림창을 토스트로 바꾼다 ([a1750bd](https://github.com/openmake/openmake_llm/commit/a1750bdafdb765df18fa9e3b66ed9f575e689f1f))
* **web:** 화면의 브라우저 알림창 30곳을 토스트로 바꾼다 ([fc747a1](https://github.com/openmake/openmake_llm/commit/fc747a1bedb301f5cc1507fd90931cdd4026cd81))

## [1.170.2](https://github.com/openmake/openmake_llm/compare/v1.170.1...v1.170.2) (2026-12-11)


### 🐛 버그 수정

* **web:** 스크롤 영역의 기본 스크롤바를 시안의 가는 막대로 바꾼다 ([37fc419](https://github.com/openmake/openmake_llm/commit/37fc419a36c19e59bcca2e20167b37f2e5cd50db))

## [1.170.1](https://github.com/openmake/openmake_llm/compare/v1.170.0...v1.170.1) (2026-12-11)


### 🐛 버그 수정

* **web:** 새 대화 인사말에 이메일 주소 전체 대신 @ 앞부분만 부른다 ([4d49fd8](https://github.com/openmake/openmake_llm/commit/4d49fd8abdcf6efb03c34d70ccfbdb4a194f205d))

## [1.170.0](https://github.com/openmake/openmake_llm/compare/v1.169.0...v1.170.0) (2026-12-11)


### ✨ 기능

* **web:** 시안 v2 명령 팔레트(⌘K)·접힌 사이드바 레일·토스트 ([c9babd6](https://github.com/openmake/openmake_llm/commit/c9babd69932c11c2d7248fd77f7d6214537aa6ed))
* **web:** 캐릭터(Mark ① 코어)를 답 머리·사이드바 로고·빈 화면 인사·작업 활동 줄에 붙인다 ([8e9ab42](https://github.com/openmake/openmake_llm/commit/8e9ab425060ed1a0a052decbfcb5383401eb0936))
* **web:** 키보드 포커스에 시안 v2 의 2 + 2 링(--focus-ring)을 전역으로 그린다 ([8e2145d](https://github.com/openmake/openmake_llm/commit/8e2145dc5a41d584cbce656581aa165ea0e3ca2b))


### 🐛 버그 수정

* **web:** 드로어·대화상자 안의 메뉴가 열려 있으면 Escape 는 메뉴만 닫는다 ([0acb2e1](https://github.com/openmake/openmake_llm/commit/0acb2e1a1c47aa6751d467c1acb117a4feba46ee))
* **web:** 병합 뒤 정리 — 안 쓰는 사이드바 검색 키 삭제, 팔레트 Esc·레일 로고·포커스 링 겹침을 시험으로 고정 ([14ff2d7](https://github.com/openmake/openmake_llm/commit/14ff2d7663ee67bc3862411e3233fba94ec03bb6))
* **web:** 포커스 링을 불투명 강조색으로 바꿔 바탕 대비 3:1 을 지킨다 ([ae47446](https://github.com/openmake/openmake_llm/commit/ae474466290a70280e6e127f8120b35677bddb5a))


### ♻️ 리팩터링

* **web:** 시안 v2 개편으로 쓰이지 않게 된 작업 열기 이벤트와 번역 키를 지운다 ([171a359](https://github.com/openmake/openmake_llm/commit/171a35993ec89af3abc4c10252803b980b6a3282))

## [1.169.0](https://github.com/openmake/openmake_llm/compare/v1.168.1...v1.169.0) (2026-12-11)


### ✨ 기능

* **alerts:** 운영자 알림을 SMTP 메일로 발송 ([d6d54c5](https://github.com/openmake/openmake_llm/commit/d6d54c5df7727dc8718c68ff0ab877b418da0d1a))
* **web:** 관리자 대시보드를 시안 v2 로 — KPI 카드·실데이터 차트·Astryx 표 ([cf513e3](https://github.com/openmake/openmake_llm/commit/cf513e3f08d43f597e465e11502b8a53a78fbca9))
* **web:** 답 아래 "출처 N" 단추와 오른쪽 출처 패널을 더한다 ([135626b](https://github.com/openmake/openmake_llm/commit/135626b03f07aa0b4b8a8c8ab8b225354431d320))
* **web:** 답 활동 한 줄과 요약 알약 컴포넌트를 더한다 ([58278ab](https://github.com/openmake/openmake_llm/commit/58278aba4d53be3d54b6c41b12eac28667c54499))
* **web:** 답변의 아티팩트 칩을 카드로, 머리 토글을 눌림 단추로 바꾼다 ([6d46cf4](https://github.com/openmake/openmake_llm/commit/6d46cf49c986fd85ba3351cb42685226b3136382))
* **web:** 대화 기록을 시안 v2 로 — 종류·태그 칩, 폴더 레일, 줄 정리, 발췌 강조 ([6fd979a](https://github.com/openmake/openmake_llm/commit/6fd979a3e0d091e15d3ae5fbe7862052de3ea169))
* **web:** 대화 진행을 활동 한 줄·요약 알약·답 아래 메타로 바꾼다 ([4b48e46](https://github.com/openmake/openmake_llm/commit/4b48e4631587aba30add54376bc4e0e08cd9be8b))
* **web:** 브랜드 마크 &lt;Mark kind state once size /&gt; — 로고 · 코어 · 톱니 · 궤도 캐릭터 ([21ef475](https://github.com/openmake/openmake_llm/commit/21ef475773a01cd10e0d545847315674dfec76cb))
* **web:** 사이드바를 시안 v2 04 의 세 층 위계로 바꾸고 폴더·대화 행 메뉴를 더한다 ([a815e1a](https://github.com/openmake/openmake_llm/commit/a815e1a71e34c5ba430f06795fffd0bfce34cb68))
* **web:** 새 대화 빈 화면을 인사·가운데 입력창·빠른 시작·이어서 하기로 바꾼다 ([f6f5e70](https://github.com/openmake/openmake_llm/commit/f6f5e70519c16062263e13a9a3dc2a534320156f))
* **web:** 설정 화면을 시안 v2 로 — 라벨·도움말·컨트롤 한 줄, Astryx Switch·SegmentedControl ([4395bc0](https://github.com/openmake/openmake_llm/commit/4395bc04209901186c18e9b58b8ef0fb5cdca6e1))
* **web:** 시안 v2 디자인 토큰 — Astryx 덮어쓰기 12 → 56개와 새 토큰 ([b572f17](https://github.com/openmake/openmake_llm/commit/b572f17938939072903db4e4eed75a7e9eea665a))
* **web:** 아티팩트 패널을 시안 v2 두 줄 머리·메뉴·댓글 레일로 바꾼다 ([6fe3745](https://github.com/openmake/openmake_llm/commit/6fe37458638a72280ab08d82d897fdb47e01c58b))
* **web:** 에이전트 작업 상세를 쪽(/agent-tasks/&lt;id&gt;)으로 옮기고 단계 안에서 승인한다 ([576c227](https://github.com/openmake/openmake_llm/commit/576c2272d4521d0b5999e0fa1d608f886aaca311))
* **web:** 인용을 글자 원 + 도메인 알약으로 바꾸고 코드 블록에 머리를 붙인다 ([dd671c2](https://github.com/openmake/openmake_llm/commit/dd671c2196c7909ca93b8e8c1292122097cb78d3))
* **web:** 입력창에 설명 있는 모드 메뉴·모델 칩·둥근 보내기를 넣는다 ([67646db](https://github.com/openmake/openmake_llm/commit/67646db1fcebfc2a4db0507c927327cf669ab17d))
* **web:** 확장 화면을 시안 v2 로 — Astryx 부품·줄마다 상태 하나·⋯ 메뉴·배지 색 통일 ([7e34487](https://github.com/openmake/openmake_llm/commit/7e34487baf84f6e9c4aa0d9cc0c65c7d9bca55f2))


### 🐛 버그 수정

* **alerts:** 알림 메일 제목의 이메일 주소를 가린다 ([6bd4657](https://github.com/openmake/openmake_llm/commit/6bd4657d61b1c80e95ed2a58151c6ca0f405ac45))
* **alerts:** 알림 메일에 제목을 싣는다 ([c69e3f3](https://github.com/openmake/openmake_llm/commit/c69e3f38eb02d1f23b2f5eb6bc094b39f80bee18))
* **artifact-runtime:** 웹 워크스페이스에서 디자인 시스템 해석 ([16950d5](https://github.com/openmake/openmake_llm/commit/16950d5e997fc76fed3b4c3da600e04e5f8b66cc))
* **audit:** API 키 삭제·교체가 운영자 알림을 내도록 감사 서비스를 거친다 ([1aa479f](https://github.com/openmake/openmake_llm/commit/1aa479fae509a05767e9872658908b682619178f))
* **chat:** 다른 요청으로 대체된 스트림의 승인 카드를 닫는다 ([21f684d](https://github.com/openmake/openmake_llm/commit/21f684d33ee637bdc42944206e2ad2ac4b8b3ead))
* **deps:** bump the minor-and-patch group with 18 updates ([327c040](https://github.com/openmake/openmake_llm/commit/327c0403ed892dc5faf02411c9c82b7c254bf0d1))
* **install:** ZIP 해제 크기 초과를 ARCHIVE_TOO_LARGE로 분류 ([20dd45b](https://github.com/openmake/openmake_llm/commit/20dd45bd9cb0ae229a40c1a65d03b5171dc7f890))
* **web:** 설정의 사용량 링크를 next/link 로 되돌리고 시험 전역에 self 를 둔다 ([ff497de](https://github.com/openmake/openmake_llm/commit/ff497dec8ba0adbc4035465951a7e61de6a6c5cf))


### ♻️ 리팩터링

* **alerts:** 메일 채널을 모듈로 분리 ([df5f0ac](https://github.com/openmake/openmake_llm/commit/df5f0accab5356c3846784f76b0d71307e4dc303))

## [1.168.1](https://github.com/openmake/openmake_llm/compare/v1.168.0...v1.168.1) (2026-12-11)


### 🐛 버그 수정

* **api:** 생성 파일 저장에 MIME 허용 목록을 적용한다 ([f859447](https://github.com/openmake/openmake_llm/commit/f8594474f0a9ec41b39879c72904ad970720e3bb))
* **deps:** bump redis from 8.12.0-alpine to 8.12.1-alpine in /infra ([65b9787](https://github.com/openmake/openmake_llm/commit/65b9787b71cc5cba49b993406b5b568dc0f0f73e))
* **release:** Git 조상 범위로 누락된 릴리스 커밋을 수집한다 ([827a42d](https://github.com/openmake/openmake_llm/commit/827a42d61e119d6d75e337a49a25a16ae8ff0514))
* **release:** 릴리스 도구를 감사하고 오래된 스냅샷을 건너뛴다 ([0ea29bc](https://github.com/openmake/openmake_llm/commit/0ea29bce7f082321140834dbdf19feb82b2e4d10))
* **security:** CSP 보고에서 테마와 Zod 위반을 줄인다 ([4c6d129](https://github.com/openmake/openmake_llm/commit/4c6d1296bf15c0bd04d40e7f94136241f81a20c2))
* **security:** GA의 DoubleClick 수집 연결을 허용한다 ([ed10c9c](https://github.com/openmake/openmake_llm/commit/ed10c9c9faebc4dc5499757ff86d1abaeb43e47b))
* **web:** 로그인 화면에 설정된 OAuth 방식만 보인다 ([9ca4a31](https://github.com/openmake/openmake_llm/commit/9ca4a310b3082efd9c0dab8bd3f7fa31d54a66ca))
* **web:** 아티팩트 버전 본문 응답의 경쟁 조건 방지 ([5e7db77](https://github.com/openmake/openmake_llm/commit/5e7db77f1ee237a2378cc5875c54761318aba90f))

## [1.168.0](https://github.com/openmake/openmake_llm/compare/v1.167.3...v1.168.0) (2026-12-10)


### 📝 문서

* **changelog:** 1.168.0 에 실리는 CSP 보고 전용([#2379](https://github.com/openmake/openmake_llm/issues/2379))을 적는다 ([eb16a9d](https://github.com/openmake/openmake_llm/commit/eb16a9d2f5f918063fbb46d3667769d43bd7d7f6))

## [1.167.3](https://github.com/openmake/openmake_llm/compare/v1.167.2...v1.167.3) (2026-12-10)


### 🐛 버그 수정

* **web:** 답변이 끝나면 열린 아티팩트 패널의 버전 목록을 다시 읽어 새 버전을 고를 수 있게 한다 ([ecf925d](https://github.com/openmake/openmake_llm/commit/ecf925d388f0d7bcb34a2860b3b696f950127b68))
* **web:** 아티팩트 버전 목록의 오래된 응답을 차단한다 ([244a2bb](https://github.com/openmake/openmake_llm/commit/244a2bb77e07ec9c5181ff5b270e5c6e68756877))

### 📝 이 판 다음(1.168.0)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.167.3 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.168.0 에 들어 있다.

* **security:** 웹 화면 CSP 위반을 보고 전용으로 수집한다 ([fc4a645](https://github.com/openmake/openmake_llm/commit/fc4a6454589811e9d44831e0557845f5079ac418)) — [#2379](https://github.com/openmake/openmake_llm/pull/2379)

## [1.167.2](https://github.com/openmake/openmake_llm/compare/v1.167.1...v1.167.2) (2026-12-10)


### 🐛 버그 수정

* **api:** 생성 파일 저장에서 SVG 등 XML 계열 MIME 을 거절한다 ([8b5e7f1](https://github.com/openmake/openmake_llm/commit/8b5e7f14558379a09d4b7d8103196ab9f19b330a))
* **web:** 아티팩트 미리보기를 앱 CSP 와 분리된 셸 페이지에서 그린다 ([942f23c](https://github.com/openmake/openmake_llm/commit/942f23ca5f44b72a4d3b62dfe213bdb09a89e265))

## [1.167.1](https://github.com/openmake/openmake_llm/compare/v1.167.0...v1.167.1) (2026-12-10)


### 🐛 버그 수정

* **bridge:** 일괄 승인은 exec 샌드박스가 실제로 켜져 있을 때만 받는다 ([2ce2504](https://github.com/openmake/openmake_llm/commit/2ce2504b2d2fa75847e32bb593f9007514937ab8))
* **deps:** 회수된 serde 1.0.229 를 1.0.230 으로 올린다 ([3ef3580](https://github.com/openmake/openmake_llm/commit/3ef35801603abcc93121f5ba9aad454bb13026f2))
* **desktop-native:** 일괄 승인 단추는 exec 샌드박스가 켜져 있을 때만 보인다 (0.7.1) ([9b9dbc3](https://github.com/openmake/openmake_llm/commit/9b9dbc35bffea0ce6178dc7a1a431b24a8c99ddf))

## [1.167.0](https://github.com/openmake/openmake_llm/compare/v1.166.1...v1.167.0) (2026-12-09)


### ✨ 기능

* **artifacts:** react 아티팩트가 Astryx 디자인 시스템을 쓸 수 있다 ([8a9a695](https://github.com/openmake/openmake_llm/commit/8a9a6952b3dcb73ac81e8750d72403ef77c4e0d4))


### 🐛 버그 수정

* **web:** 빌드한 아티팩트 런타임(public/artifact-runtime)을 ESLint 대상에서 뺀다 ([fedb076](https://github.com/openmake/openmake_llm/commit/fedb076d746d37e8d9708346ee4de1295fdcc138))

## [1.166.1](https://github.com/openmake/openmake_llm/compare/v1.166.0...v1.166.1) (2026-12-09)


### 🐛 버그 수정

* **chat:** 고쳐 다시 만들기 턴에 이전 아티팩트를 이력으로 펼쳐 새 버전이 나오게 한다 ([3df15d7](https://github.com/openmake/openmake_llm/commit/3df15d7b73ab44d8eba44b03320766f9d88d1e9b))

## [1.166.0](https://github.com/openmake/openmake_llm/compare/v1.165.0...v1.166.0) (2026-12-09)


### ✨ 기능

* **prompts:** 아티팩트 가이드를 간결본으로 바꿔 매 턴 정적 프롬프트를 줄인다 ([a8a8059](https://github.com/openmake/openmake_llm/commit/a8a8059a8f09b204444e65cd7c75abc20d1a8580))

## [1.165.0](https://github.com/openmake/openmake_llm/compare/v1.164.3...v1.165.0) (2026-12-09)


### ✨ 기능

* **chat:** 모델이 답하는 도중 load_skill 로 불러온 스킬도 "스킬 활성화" 표시에 보인다 ([03fb082](https://github.com/openmake/openmake_llm/commit/03fb082846e0a7afdb971be83ecb66db6f04dc58))

## [1.164.3](https://github.com/openmake/openmake_llm/compare/v1.164.2...v1.164.3) (2026-12-08)


### 🐛 버그 수정

* **web:** 확장 하나를 업데이트해도 다른 줄의 업데이트 확인 결과를 지우지 않는다 ([8440c23](https://github.com/openmake/openmake_llm/commit/8440c239055e84d3f48497edf94995be3513f568))

## [1.164.2](https://github.com/openmake/openmake_llm/compare/v1.164.1...v1.164.2) (2026-12-08)


### 📝 문서

* **changelog:** 1.164.1 노트를 보완하고 1.164.2 에 실리는 Node 26.14.0([#2321](https://github.com/openmake/openmake_llm/issues/2321))을 적는다 ([bd6dc82](https://github.com/openmake/openmake_llm/commit/bd6dc829d4f40071f3fe805d09d23403538a61c2))

## [1.164.1](https://github.com/openmake/openmake_llm/compare/v1.164.0...v1.164.1) (2026-12-08)


### 🐛 버그 수정

* **deps:** bump rcgen ([49b8239](https://github.com/openmake/openmake_llm/commit/49b823978da125b26a415242e9e10741c3c928d5))
* **deps:** bump undici ([0375157](https://github.com/openmake/openmake_llm/commit/0375157fd124a67af9741be076af7d176f57d620))
* **env:** 환경 갱신이 런타임 이미지를 앱 재시작보다 먼저 빌드하게 ([a3ec400](https://github.com/openmake/openmake_llm/commit/a3ec400473f854980509ee363e54e09182f8ff6f))
* **local-bridge-core:** 동기 safeFrom 이 심링크 사슬로 폴더 밖 경로를 통과시키던 결함 ([9cbcaf2](https://github.com/openmake/openmake_llm/commit/9cbcaf2f68b2f32360369be0c27da1d76a573150))
* **tool-contract:** UserSandbox 심링크 판정을 서버 Node 판과 무관하게 커널 realpath 로 ([2839305](https://github.com/openmake/openmake_llm/commit/2839305245a15acdd3fa175a19a07b7001044c04))


### ♻️ 리팩터링

* **extensions:** 운영에서 늘 켜 쓰던 확장·마켓플레이스·add-on 스위치 10개 제거 ([5d4fc56](https://github.com/openmake/openmake_llm/commit/5d4fc56aed550a03fa5e931686468b5a85f22ff4))

### 📝 이 판 다음(1.164.2)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.164.1 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.164.2 에 들어 있다.

* **deps:** node 26.13.1 → 26.14.0 ([0c8207c](https://github.com/openmake/openmake_llm/commit/0c8207c2dd89304e3bf372d7f175b9a31fc840e4)) — [#2321](https://github.com/openmake/openmake_llm/pull/2321)
* **local-bridge-core:** read kind 의 EISDIR 문구를 Node 판과 상관없이 경로 붙은 꼴로 고정 ([cb626df](https://github.com/openmake/openmake_llm/commit/cb626dff88d098e2943b8bdfde7621d48a496014)) — [#2321](https://github.com/openmake/openmake_llm/pull/2321)
* **omk-bridge-conn:** node_realpath_sync 를 Node 26.14 realpathSync(링크를 '..' 보다 먼저)로 옮김 ([d18d224](https://github.com/openmake/openmake_llm/commit/d18d224bb4adbd04412944dc1ba9881221c53c77)) — [#2321](https://github.com/openmake/openmake_llm/pull/2321)

## [1.164.0](https://github.com/openmake/openmake_llm/compare/v1.163.3...v1.164.0) (2026-12-07)


### ✨ 기능

* **extensions:** 설치된 확장을 한꺼번에 업데이트 확인하고 업데이트한다 ([31d6330](https://github.com/openmake/openmake_llm/commit/31d6330a52834b673b8ffa6f7db502df1fdfa5c7))


### 🐛 버그 수정

* **deps:** bump the opentelemetry group across 1 directory with 7 updates ([65da04c](https://github.com/openmake/openmake_llm/commit/65da04ce21cfad356139eb76a8534a279ae339ff))
* **deps:** marked 18.4.0 — 아티팩트 뷰어 vendor 를 함께 올린다 ([69053e3](https://github.com/openmake/openmake_llm/commit/69053e3edc80b7dbeae6916e798e0a81b22ace5f))
* **mcp:** 샌드박스 MCP 서버에 쓸 수 있는 홈을 주고 Playwright 서버의 브라우저·화면을 준비한다 ([5d4068d](https://github.com/openmake/openmake_llm/commit/5d4068d2f44ce03cb70efa8cc9b7d9a6b6df822d))


### ♻️ 리팩터링

* **agent-task:** 운영에서 늘 켜 쓰던 에이전트 작업·도구 실행·감사 스위치 9개 제거 ([f9e8654](https://github.com/openmake/openmake_llm/commit/f9e8654fc3b7c7fd0ab97606f4f3730ae5928ff9))
* **cost:** 운영에서 늘 켜 쓰던 쿼터·비용 스위치 4개 제거 ([eb3b86d](https://github.com/openmake/openmake_llm/commit/eb3b86d0356a3a09f20183c6417756b5aa0bb747))
* **mcp:** 운영에서 늘 켜 쓰던 MCP 스위치 8개 제거 ([88740f1](https://github.com/openmake/openmake_llm/commit/88740f1c6ea80021023b5a7d1cbe3a91ec95d60a))

## [1.163.3](https://github.com/openmake/openmake_llm/compare/v1.163.2...v1.163.3) (2026-12-07)


### 🐛 버그 수정

* **deps:** bump the minor-and-patch group with 17 updates ([0711949](https://github.com/openmake/openmake_llm/commit/07119499ce89e4addfe4be95f40f597f3748e90a))

## [1.163.2](https://github.com/openmake/openmake_llm/compare/v1.163.1...v1.163.2) (2026-12-07)


### 🐛 버그 수정

* **deps:** litellm 1.111.1 → 1.112.2 ([1f9b1e8](https://github.com/openmake/openmake_llm/commit/1f9b1e8eddec19d119916b5f6e0ab3f4d85f3e94))
* **deps:** pm2 7.1.2 → 7.1.4 ([af2d8ed](https://github.com/openmake/openmake_llm/commit/af2d8edb02b145175908c8456d82f8ecd9113ca9))

## [1.163.1](https://github.com/openmake/openmake_llm/compare/v1.163.0...v1.163.1) (2026-12-06)


### 🐛 버그 수정

* **web:** 설정 저장 버튼을 화면 아래 막대로 띄우고 모델 배정 저장 결과를 줄마다 보인다 ([fd15139](https://github.com/openmake/openmake_llm/commit/fd15139716c321842dd396d57c541ebe59fa995e))

## [1.163.0](https://github.com/openmake/openmake_llm/compare/v1.162.13...v1.163.0) (2026-12-05)


### ✨ 기능

* **web:** 자동 위임한 에이전트 작업 카드에 위임 표시와 "채팅으로 다시 보내기"를 넣는다 ([34ea986](https://github.com/openmake/openmake_llm/commit/34ea986afb4a0fbd1975c3ba620195cebc621533))


### 🐛 버그 수정

* **chat-approval:** 오염 뒤 검색의 결과 주소도 그대로 읽을 때는 묻지 않는다 ([ec2cfce](https://github.com/openmake/openmake_llm/commit/ec2cfcef1c58c8b9eb4327a329a88306ef012668))
* **skills:** 설치한 스킬의 확장자 없는 스크립트가 에이전트 작업에서 실행되게 한다 ([09aa0e8](https://github.com/openmake/openmake_llm/commit/09aa0e89d9dab3ecd76faecf9c5c382fc8a4e5b1))
* **web:** 조사형 보고서 자동 위임의 낱말 일치를 좁힌다 ([0c0fba0](https://github.com/openmake/openmake_llm/commit/0c0fba07232b42e0552e98e42a149792ba0787fa))

## [1.162.13](https://github.com/openmake/openmake_llm/compare/v1.162.12...v1.162.13) (2026-12-05)


### 📝 문서

* **changelog:** 1.162.13 에 실리는 변경([#2308](https://github.com/openmake/openmake_llm/issues/2308))을 적는다 ([feef973](https://github.com/openmake/openmake_llm/commit/feef973d3ae4a4f7250821f43a57d32023fbfe11))

## [1.162.12](https://github.com/openmake/openmake_llm/compare/v1.162.11...v1.162.12) (2026-12-05)


### ✨ 기능

* **chat:** 다시 연 대화에서 이어 물을 때 앞선 메시지의 저장 이미지를 이력으로 모델에 싣는다 ([f91932e](https://github.com/openmake/openmake_llm/commit/f91932ed3e4d127f7fec3891cc1232aa86d30877))


### 📝 문서

* **changelog:** 1.162.11 노트를 보완하고 1.162.12 에 실리는 변경([#2300](https://github.com/openmake/openmake_llm/issues/2300))을 적는다 ([551b626](https://github.com/openmake/openmake_llm/commit/551b6264dbca29dcd6345a3eb4931e7257b42ff8))

### 📝 이 판 다음(1.162.13)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.162.12 릴리스 병합 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.162.13 에 들어 있다.

* **chat-approval:** 사용자가 site: 로 지목한 사이트의 페이지 읽기는 오염 뒤에도 묻지 않는다 ([432e966](https://github.com/openmake/openmake_llm/commit/432e96696)) — [#2308](https://github.com/openmake/openmake_llm/pull/2308)

## [1.162.11](https://github.com/openmake/openmake_llm/compare/v1.162.10...v1.162.11) (2026-12-05)


### ✨ 기능

* **ios:** 사용자 말풍선에 붙인 사진을 썸네일로 그린다 ([85fe800](https://github.com/openmake/openmake_llm/commit/85fe8006d268fd337b387bfbdf955adf024a465c))


### 🐛 버그 수정

* **api:** 요청 로그에 전체 경로를 남기고 리미터·파서 거절과 대화 삭제를 기록한다 ([a294db5](https://github.com/openmake/openmake_llm/commit/a294db5e4299c4f807b22244d0218d34f8d0d82d))
* **chat:** Google News 출처 칩에 언론사 도메인을 보인다 ([320dd93](https://github.com/openmake/openmake_llm/commit/320dd93fb5192638cfa98b747d6d0aa8c549b94e))
* **chat:** 아티팩트 안의 인용을 저장 전에 출처 주소 링크로 푼다 ([24cd2c5](https://github.com/openmake/openmake_llm/commit/24cd2c5d45d9d8012d5a1c3b9cc1b64546871a0d))
* **chat-approval:** 사용자가 준 주소를 읽는 페이지 읽기는 오염 문맥에서도 묻지 않는다 ([89aacf2](https://github.com/openmake/openmake_llm/commit/89aacf24962573c55d1af8e0609ba895a3db1fbb))
* **chat-approval:** 이 답변의 검색 결과 주소를 그대로 읽는 페이지 읽기는 오염 문맥에서도 묻지 않는다 ([81b89c9](https://github.com/openmake/openmake_llm/commit/81b89c9365f4bc3d1762b5862484fbdf77cdcc0d))
* **ios:** Google News 출처 목록에 언론사 도메인을 보인다 ([61b2e79](https://github.com/openmake/openmake_llm/commit/61b2e79a8c27883a1d89f2804fb0d90c42e2a9f3))
* **ios:** 사진 보관함의 HEIC 사진을 JPEG 로 바꿔 보내 서버에 저장되게 한다 ([891dc15](https://github.com/openmake/openmake_llm/commit/891dc1521b886ec3ec5948811c7d7d301a2d4966))
* **ios:** 생성 이미지·영상·음성을 로그인 토큰으로 받아 401 로 비던 결함을 고친다 ([f41d655](https://github.com/openmake/openmake_llm/commit/f41d655a25c6c18ba3bf446d8e89a2e330b02758))
* **ios:** 영상·음성 재생이 실패하면 전달 티켓을 다시 받아 이어 재생한다 ([796994d](https://github.com/openmake/openmake_llm/commit/796994d3652a37053cf1af0ca3e82e9585e0ff56))
* **ios:** 화면에서 사라지며 취소된 미디어 요청을 실패로 보이지 않는다 ([f948354](https://github.com/openmake/openmake_llm/commit/f9483547a78bc0e6306dea8d1301be18eb727b6f))
* **orchestrator:** 주소를 준 턴의 검색 작업은 주소를 검색어로 쓰지 않는다 ([43cd55c](https://github.com/openmake/openmake_llm/commit/43cd55cf8052c6348fa100cf16b34ef786fa39ee))
* **search:** site: 로 범위를 지정한 검색은 범위 밖 결과를 백과가 아니어도 뺀다 ([102d789](https://github.com/openmake/openmake_llm/commit/102d789539dc7c72bdc6e43ce361b397bef3b14f))
* **web:** 대화 삭제 실패 시 원인을 알리고 목록을 서버 기준으로 다시 받는다 ([36f676f](https://github.com/openmake/openmake_llm/commit/36f676f68b061421fae1d04a29374179290940f0))

### 📝 이 판 다음(1.162.12)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.162.11 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.162.12 에 들어 있다.

* **chat-approval:** 오염 뒤 검색어로 대화 내용을 실어 나르는 검색은 묻는다 ([9576f28](https://github.com/openmake/openmake_llm/commit/9576f28c4)) — [#2300](https://github.com/openmake/openmake_llm/pull/2300)
* **chat-approval:** 채팅 서브에이전트의 페이지 읽기도 부모와 같은 taint 완화 규칙으로 판정한다 ([20c0686](https://github.com/openmake/openmake_llm/commit/20c0686e2)) — [#2300](https://github.com/openmake/openmake_llm/pull/2300)

## [1.162.10](https://github.com/openmake/openmake_llm/compare/v1.162.9...v1.162.10) (2026-12-05)


### 📝 문서

* **changelog:** 1.162.10 에 실리는 변경([#2285](https://github.com/openmake/openmake_llm/issues/2285)·[#2287](https://github.com/openmake/openmake_llm/issues/2287))을 변경 기록에 적는다 ([9ed26e2](https://github.com/openmake/openmake_llm/commit/9ed26e253c590710e81acdec5219956e00875481))

## [1.162.9](https://github.com/openmake/openmake_llm/compare/v1.162.8...v1.162.9) (2026-12-05)


### 🐛 버그 수정

* **ios:** 개인정보 매니페스트에 UserDefaults 사유를 선언한다 ([99264b8](https://github.com/openmake/openmake_llm/commit/99264b82a15347449ab786884ed1b0a270b92bd5))

### 📝 이 판 다음(1.162.10)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.162.9 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.162.10 에 들어 있다.

* **ios:** iPhone 화면 방향을 세로 하나로 고정한다 ([251053d](https://github.com/openmake/openmake_llm/commit/251053d5f)) — [#2285](https://github.com/openmake/openmake_llm/pull/2285)
* **ios:** 수출 규정 선언(면제 암호화만 사용)을 넣어 업로드마다 묻지 않게 한다 ([93f36b2](https://github.com/openmake/openmake_llm/commit/93f36b262)) — [#2285](https://github.com/openmake/openmake_llm/pull/2285)
* **ios:** 개인정보 매니페스트에 수집 데이터 종류를 밝힌다 ([ba0b66c](https://github.com/openmake/openmake_llm/commit/ba0b66cba)) — [#2285](https://github.com/openmake/openmake_llm/pull/2285)
* **chat:** 인용 출처의 표시 도메인을 실제 열리는 주소에서 뽑는다 ([dc21378](https://github.com/openmake/openmake_llm/commit/dc2137846)) — [#2287](https://github.com/openmake/openmake_llm/pull/2287)

## [1.162.8](https://github.com/openmake/openmake_llm/compare/v1.162.7...v1.162.8) (2026-12-05)


### 🐛 버그 수정

* **chat:** 번호가 큰 인용도 칩이 되게 턴 출처 상한과 웹 번호 규칙을 고친다 ([005d512](https://github.com/openmake/openmake_llm/commit/005d51208724be4186cfd99de977f3889b458f25))
* **ios:** 접힌 출처 목록이 세 자리 인용 번호도 인정한다 ([9fc1b5a](https://github.com/openmake/openmake_llm/commit/9fc1b5af90e86a85ecafaa9e2ac8554c0b2f76aa))

## [1.162.7](https://github.com/openmake/openmake_llm/compare/v1.162.6...v1.162.7) (2026-12-05)


### 🐛 버그 수정

* **ios:** TestFlight 스크립트가 서버 주소를 필수로 받아 빌드 설정으로 넘긴다 ([68ad804](https://github.com/openmake/openmake_llm/commit/68ad8047b75dc932238816329efcb93c030bc80a))

## [1.162.6](https://github.com/openmake/openmake_llm/compare/v1.162.5...v1.162.6) (2026-12-05)


### 🐛 버그 수정

* **chat:** 답변 끝 출처 목록에 인용한 것과 읽은 페이지만 싣기 ([5c70500](https://github.com/openmake/openmake_llm/commit/5c705005b3c12889a7bdd1f12be099d3cd5a1f7d))
* **search:** site: 로 범위를 지정한 검색에서 범위 밖 백과 결과 빼기 ([0f82ea4](https://github.com/openmake/openmake_llm/commit/0f82ea4c872cf6be4b90de2209bbfcc42a559146))

## [1.162.5](https://github.com/openmake/openmake_llm/compare/v1.162.4...v1.162.5) (2026-12-05)


### 🐛 버그 수정

* **chat:** WS 거절 안내가 문자열이 아닌 message 에서도 나가게 한다 ([293a92c](https://github.com/openmake/openmake_llm/commit/293a92c6b3452015e5aeb466ec0cbadb50780a4b))
* **chat:** 문자열이 아닌 message 에 첨부가 붙어도 WS 채팅이 예외 없이 처리된다 ([d210188](https://github.com/openmake/openmake_llm/commit/d2101886abf19d3f3064be76fed48f355a8706ee))
* **chat:** 문자열이 아닌 message 에서도 WS 처리 전 거절 안내가 나가게 한다 ([7df094f](https://github.com/openmake/openmake_llm/commit/7df094fa342f84f12790d0db60dca642abf6d708))
* **chat:** 설정 언어가 프로토타입 키여도 WS 안내 문구를 찾는다 ([319e646](https://github.com/openmake/openmake_llm/commit/319e646810a406385c9b7ccc22d2090d3254c8d8))

## [1.162.4](https://github.com/openmake/openmake_llm/compare/v1.162.3...v1.162.4) (2026-12-05)


### 📝 문서

* **changelog:** 채팅 헤더 제목과 웹소켓 오류 안내의 v1.162.3 변경 기록을 보완한다 ([#2256](https://github.com/openmake/openmake_llm/issues/2256)) ([a39a354](https://github.com/openmake/openmake_llm/commit/a39a35494fba88427cbaaa327c262b20e0f22f77))

## [1.162.3](https://github.com/openmake/openmake_llm/compare/v1.162.2...v1.162.3) (2026-12-05)


### 🐛 버그 수정

* **chat:** 웹소켓 오류 안내를 화면 언어에 맞게 표시한다 ([#2254](https://github.com/openmake/openmake_llm/issues/2254)) ([3fc6fcd](https://github.com/openmake/openmake_llm/commit/3fc6fcdbe21f488e9d7c4224587ac5d43f4351e8))
* **web:** 채팅 헤더에 현재 대화의 제목을 표시하고 사이드바 로고 동작을 테스트로 확인한다 ([#2253](https://github.com/openmake/openmake_llm/issues/2253)) ([3fc6fcd](https://github.com/openmake/openmake_llm/commit/3fc6fcdbe21f488e9d7c4224587ac5d43f4351e8))

## [1.162.2](https://github.com/openmake/openmake_llm/compare/v1.162.1...v1.162.2) (2026-12-05)


### 🐛 버그 수정

* **artifact-viewer:** 뷰어 캐시 키를 고정 버전에 맞추고 업데이트 시 변경된 컨테이너 설정을 적용한다 ([#2246](https://github.com/openmake/openmake_llm/issues/2246)) ([48f40b8](https://github.com/openmake/openmake_llm/commit/48f40b84ca67a6dfc2326c964363105501653406))
* **artifact-viewer:** 뷰어 캐시 키를 고정 버전에 맞추고 업데이트 시 변경된 컨테이너 설정을 적용한다 ([#2246](https://github.com/openmake/openmake_llm/issues/2246)) ([761dd77](https://github.com/openmake/openmake_llm/commit/761dd77dfec3052202e411b86f0a1d2866de9e98))
* **chat:** 대화 이미지 정리 작업의 삭제 조건을 검증하고 서비스 종료 시 실행 중인 회차를 중단한다 ([#2244](https://github.com/openmake/openmake_llm/issues/2244)) ([48f40b8](https://github.com/openmake/openmake_llm/commit/48f40b84ca67a6dfc2326c964363105501653406))
* **chat:** 대화 이미지 정리 작업의 삭제 조건을 검증하고 서비스 종료 시 실행 중인 회차를 중단한다 ([#2244](https://github.com/openmake/openmake_llm/issues/2244)) ([761dd77](https://github.com/openmake/openmake_llm/commit/761dd77dfec3052202e411b86f0a1d2866de9e98))
* **web:** 웹소켓 오류의 재시도 안내를 화면 언어에 맞게 표시한다 ([#2248](https://github.com/openmake/openmake_llm/issues/2248)) ([48f40b8](https://github.com/openmake/openmake_llm/commit/48f40b84ca67a6dfc2326c964363105501653406))
* **web:** 웹소켓 오류의 재시도 안내를 화면 언어에 맞게 표시한다 ([#2248](https://github.com/openmake/openmake_llm/issues/2248)) ([761dd77](https://github.com/openmake/openmake_llm/commit/761dd77dfec3052202e411b86f0a1d2866de9e98))

### 📝 이 판 다음(1.162.3)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.162.2 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.162.3 에 들어 있다.

* **web:** 채팅 헤더에 보고 있는 대화의 제목을 보인다 ([fbb6061](https://github.com/openmake/openmake_llm/commit/fbb6061e9)) — [#2253](https://github.com/openmake/openmake_llm/pull/2253)
* **web:** 사이드바 로고는 지금 대화를 유지하고 "새 대화"만 초기화한다는 것을 시험으로 고정한다 ([e400983](https://github.com/openmake/openmake_llm/commit/e40098303)) — [#2253](https://github.com/openmake/openmake_llm/pull/2253)
* **chat:** WS 오류 안내를 화면 언어로 낸다 ([1dee2d9](https://github.com/openmake/openmake_llm/commit/1dee2d922)) — [#2254](https://github.com/openmake/openmake_llm/pull/2254)

## [1.162.1](https://github.com/openmake/openmake_llm/compare/v1.162.0...v1.162.1) (2026-12-05)


### 🐛 버그 수정

* **quota:** 구조화 답변의 쿼터 오류를 공용 errorHandler 로 넘겨 본문에 retryAfter 를 싣는다 ([5f51580](https://github.com/openmake/openmake_llm/commit/5f515805e8f8da105ef3ef137fced8ac3339d015))

### 📝 이 판 다음(1.162.2)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.162.1 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.162.2 에 들어 있다.

* **chat:** 메시지 이미지 고아 스윕의 판정을 떼어 고정하고 종료 때 돌던 회차를 멈춘다 ([779265a](https://github.com/openmake/openmake_llm/commit/779265a9b)) — [#2244](https://github.com/openmake/openmake_llm/pull/2244)
* **artifact-viewer:** /vendor 라이브러리·bootstrap.js 에 고정 판에서 나온 캐시 키를 붙인다 ([fceb074](https://github.com/openmake/openmake_llm/commit/fceb074aa)) — [#2246](https://github.com/openmake/openmake_llm/pull/2246)
* **env:** omk 로 설치한 뷰어는 컨테이너 설정이 바뀌었을 때만 omk env update 가 다시 올린다 ([030a17c](https://github.com/openmake/openmake_llm/commit/030a17caa)) — [#2246](https://github.com/openmake/openmake_llm/pull/2246)
* **ci:** Gate 0.5 shellcheck 에 아티팩트 뷰어 fetch-vendor.sh 를 넣는다 ([b45c75e](https://github.com/openmake/openmake_llm/commit/b45c75e3e)) — [#2246](https://github.com/openmake/openmake_llm/pull/2246)
* **web:** WS 오류의 재시도 꼬리말을 화면 언어로 낸다 ([8904cb8](https://github.com/openmake/openmake_llm/commit/8904cb87a)) — [#2248](https://github.com/openmake/openmake_llm/pull/2248)

## [1.162.0](https://github.com/openmake/openmake_llm/compare/v1.161.11...v1.162.0) (2026-12-05)


### 📝 문서

* **changelog:** 1.162.0 에 실리는 메시지 이미지 저장([#2236](https://github.com/openmake/openmake_llm/issues/2236))을 변경 기록에 적는다 ([0b03918](https://github.com/openmake/openmake_llm/commit/0b03918348a938814ba841eab3ff0706a11b0f55))

## [1.161.11](https://github.com/openmake/openmake_llm/compare/v1.161.10...v1.161.11) (2026-12-04)


### 🐛 버그 수정

* **agent-task:** 예약 리포트 게시 slug 를 스케줄 하나만 쓰게 한다 ([53a3499](https://github.com/openmake/openmake_llm/commit/53a3499cb017d3d47e9d5516fe6f9f9eda2fa071))
* **artifact-viewer:** 물결표 한 개는 취소선으로 그리지 않고 marked 판을 고정한다 ([a0f0e54](https://github.com/openmake/openmake_llm/commit/a0f0e5422c0ac5f6633c01b8e3e268d36705554c))
* **artifact-viewer:** 뷰어 라이브러리를 모두 판·sha256 으로 고정하고 omk env update 가 vendor 를 맞춘다 ([71e54c0](https://github.com/openmake/openmake_llm/commit/71e54c002a7ecc4ee075c395f565160806a0315c))
* **artifacts:** 계정 삭제 때 생성 파일·예약 리포트 게시본을 지우고, 소유자가 사라져도 산출물이 공개되지 않게 한다 ([1de88ba](https://github.com/openmake/openmake_llm/commit/1de88ba42ec5df70d6a8d75b4fd995bd02e502d7))
* **chat:** 한국어 외 언어 프롬프트에 그 언어의 지식 기준일 표기를 싣는다 ([d42056d](https://github.com/openmake/openmake_llm/commit/d42056dc94dfac1a95fede189e46f4f10b452008))
* **chat:** 한국어 외 판정 언어의 메인 채팅 프롬프트에 한국어 고정 지시를 싣지 않는다 ([c3fe5f8](https://github.com/openmake/openmake_llm/commit/c3fe5f89c13f291e74a70b2062f60feee71343e7))
* **deep-research:** 보고서 작성 중 진행 이벤트를 글자 수 간격으로만 보낸다 ([1f51092](https://github.com/openmake/openmake_llm/commit/1f5109208bb94ac3e3fe7b28ab9434437f94b752))
* **env:** omk 밖에서 띄운 뷰어도 omk env update 가 vendor 를 맞춘다 ([9663a0c](https://github.com/openmake/openmake_llm/commit/9663a0c4d807d4ed6dd97bb592e42e89a15615d9))
* **export:** 내 데이터 내보내기에 Custom Agent·사용자 설정을 담는다 ([347f40b](https://github.com/openmake/openmake_llm/commit/347f40b513832a56007e74ed43cf252710bd4e8a))
* **export:** 대화 폴더·모델 배정·작업 템플릿을 담고 add-on 키가 Base 키를 덮지 못하게 한다 ([23e93b4](https://github.com/openmake/openmake_llm/commit/23e93b44766dc6d579224eafe4c5e3eac82a07d3))
* **openai-compat:** 사용자 쿼터 초과를 429, 쿼터 저장소 장애를 503 으로 응답한다 ([3ffed56](https://github.com/openmake/openmake_llm/commit/3ffed5691217250fa911bd59333449eda0f28775))
* **prompts:** 사고 요약 프롬프트에서 예시 문장을 빼고 말투만 정한다 ([84c132c](https://github.com/openmake/openmake_llm/commit/84c132c1369174d0782cce08608d6fb1b9bd5e47))
* **quota:** 구조화 답변의 쿼터 저장소 장애를 503 으로 응답한다 ([38414aa](https://github.com/openmake/openmake_llm/commit/38414aa0e5731dfc3908142c945a8ce65fcb3cc2))
* **quota:** 로컬 모델의 사용량 한도 초과를 제공자 오류로 안내하지 않는다 ([c5e6309](https://github.com/openmake/openmake_llm/commit/c5e6309a24cb1fc4ce9ca3df830d83e823a1ab21))
* **quota:** 스트리밍 시작 전 소진된 쿼터를 429 로 거절하고 저장소 장애 응답을 맞춘다 ([b0b644f](https://github.com/openmake/openmake_llm/commit/b0b644fd3b6e03bfe8a41baa713c8736e2791f1f))
* **quota:** 쿼터 저장소 장애 안내에서 설정 이름을 빼고 원문은 내부 로그에만 남긴다 ([fc37583](https://github.com/openmake/openmake_llm/commit/fc3758366d83dd97189586cc5d3fd5b3b16b15c8))
* **quota:** 쿼터 초과의 Retry-After 를 그 한도의 버킷 경계까지 남은 시간으로 맞춘다 ([608eb3a](https://github.com/openmake/openmake_llm/commit/608eb3a44f0fe65e14d8ef738e34b29eccfbf37f))
* **task-sandbox:** 작업 컨테이너의 git 이 소유자 검사로 거절되지 않게 한다 ([62c18b4](https://github.com/openmake/openmake_llm/commit/62c18b460b01cff4a4bebd7ba86298fe7f6ff614))
* **users:** 계정 삭제 때 다른 스케줄도 쓰는 게시 slug 를 남기는 분기를 방어용으로 되살린다 ([6c5fa4d](https://github.com/openmake/openmake_llm/commit/6c5fa4d7f39b3f0c0a7768b840cc33b0ddf22e89))
* **users:** 계정을 지우면 그 사용자의 생성 산출물이 공개로 바뀌지 않게 한다 ([0e147a1](https://github.com/openmake/openmake_llm/commit/0e147a1638c6c83dba0b8e1e4cce292bd9472dfa))
* **users:** 계정을 지우면 피드백·사용 로그에 남은 사용자 글도 지운다 ([2109064](https://github.com/openmake/openmake_llm/commit/2109064a64af76ec31627fd9348a2033a22018d1))
* **web:** 끊긴 답변을 이어받기 전에 보낸 새 질문은 기다리지 않고 입력창에 남긴다 ([a496846](https://github.com/openmake/openmake_llm/commit/a49684645eb50b0a95750fa1b0d4b012a998225a))
* **web:** 물결표 한 개는 취소선으로 그리지 않는다 ([6957c2c](https://github.com/openmake/openmake_llm/commit/6957c2cf35bbfeca09f2b2589fef375426a90ede))
* **web:** 사용자 말풍선에 그 메시지에 붙인 이미지를 썸네일로 그린다 ([4179056](https://github.com/openmake/openmake_llm/commit/41790561ef7f6d36d6e0d8e927abec60059827c9))
* **web:** 소켓이 열리기 전에 보낸 첫 메시지를 버리지 않고 열리면 보낸다 ([d395a17](https://github.com/openmake/openmake_llm/commit/d395a1742b5db4601c7c057b4bd06c18698cea19))
* **web:** 연결 시간 초과로 되돌릴 때 첨부도 입력창에 돌려놓고 그 사이 쓴 글은 지우지 않는다 ([7082f41](https://github.com/openmake/openmake_llm/commit/7082f415dd7968f8807673c9d0e1c76b80244f9d))
* **web:** 연결을 기다리는 중에 다른 대화로 전환하면 보내지 않은 입력을 입력창에 되돌린다 ([54cc136](https://github.com/openmake/openmake_llm/commit/54cc136772d6fbd4b06d6760bd09d5721b58b8bd))
* **web:** 연결을 기다리는 중에 중단하면 입력창에 되돌리고, 컴포저가 사라지면 말풍선을 걷는다 ([3c810db](https://github.com/openmake/openmake_llm/commit/3c810db858596e29a52c343b6797cf3b1f08133f))
* **web:** 연결을 기다리던 채팅을 보내지 않고 끝내면 미뤄 둔 재핸드셰이크를 바로 한다 ([c77bce0](https://github.com/openmake/openmake_llm/commit/c77bce06cce3952bf39d273bf54fa96575be5059))
* **web:** 열린 대화를 다시 열어도 아티팩트 칩이 제목을 잃지 않게 한다 ([f6d0b0c](https://github.com/openmake/openmake_llm/commit/f6d0b0cb16f8dafcf3af4b95d40ab81d980d583f))
* **web:** 이미지만 붙인 메시지도 보낸다 ([84bfc15](https://github.com/openmake/openmake_llm/commit/84bfc15a3243c0022e33f12bfba3cd3e122e595b))
* **ws:** 사용량 한도 초과 안내에 한도 종류·단위·다시 시도할 수 있는 시점을 담는다 ([baf5faf](https://github.com/openmake/openmake_llm/commit/baf5fafa36016a258d0c5c2254d12c1acd828a00))


### ♻️ 리팩터링

* **chat:** WS 구 컨텍스트 필드 `notebook` 과 `legacyWsContextField` 훅을 없앤다 ([b99a75a](https://github.com/openmake/openmake_llm/commit/b99a75a62fe74f25128e3d3ea786900a31a7012e))
* **db:** baseline 과 어긋난 인라인 폴백 스키마를 지우고 파일이 없으면 멈춘다 ([abac5ea](https://github.com/openmake/openmake_llm/commit/abac5eaaf4c645fec19e2850be1b2cc378d7c885))
* **db:** 쓰지 않는 custom_agents 표를 지운다 (222) ([dcecd75](https://github.com/openmake/openmake_llm/commit/dcecd753941287148c2c7bf2ebadd33e0657be02))

### 📝 이 판 다음(1.162.0)에 실리는 변경

자동 노트에서 빠지는 커밋이다(1.161.11 릴리스 커밋보다 먼저 만들어져 release-please 가 건너뛴다). 코드는 1.162.0 에 들어 있다.

* **chat:** 사용자 메시지에 붙인 이미지를 파일로 저장해 다시 연 대화에도 보인다 ([346cf56](https://github.com/openmake/openmake_llm/commit/346cf564b)) — [#2236](https://github.com/openmake/openmake_llm/pull/2236), 마이그레이션 225
* **config:** 메시지 이미지 저장 설정을 첨부 제한 파일에서 서비스 제한 파일로 옮긴다 ([b5e11e4](https://github.com/openmake/openmake_llm/commit/b5e11e47c))

## [1.161.10](https://github.com/openmake/openmake_llm/compare/v1.161.9...v1.161.10) (2026-12-04)


### ♻️ 리팩터링

* **agents:** 쓰는 곳이 없는 custom_agents 를 읽지 않는다 ([79bb18c](https://github.com/openmake/openmake_llm/commit/79bb18c9d9d26048b7b125f2a3f245bc8f1f930c))
* **chat:** 아무 클라이언트도 요청하지 않는 답변 검증을 서버·웹에서 지운다 ([70403be](https://github.com/openmake/openmake_llm/commit/70403bed988189c86137e812620a51ba47a1eeeb))

## [1.161.9](https://github.com/openmake/openmake_llm/compare/v1.161.8...v1.161.9) (2026-12-04)


### 🐛 버그 수정

* **web:** 대화 조회가 실패하면 이전 대화로 되돌린다 ([1aa0395](https://github.com/openmake/openmake_llm/commit/1aa0395d50100cc25da2f8a7698a0e8fc0fe8236))


### ♻️ 리팩터링

* **agents:** 결과가 늘 0 인 A/B 테스트 라우트를 지운다 ([5b1a5a3](https://github.com/openmake/openmake_llm/commit/5b1a5a3a38c9a5a4c0ff42e0a66cc0f42ddfc388))

## [1.161.8](https://github.com/openmake/openmake_llm/compare/v1.161.7...v1.161.8) (2026-12-04)


### 🐛 버그 수정

* **addon-host:** 내장 add-on 매니페스트의 components.skills 를 거절한다 ([36dadfb](https://github.com/openmake/openmake_llm/commit/36dadfbdd75ad790b7e5ed9cb7473367f48a90f5))


### ♻️ 리팩터링

* **agents:** CustomAgentBuilder 의 호출처 없는 메서드를 지운다 ([528f5aa](https://github.com/openmake/openmake_llm/commit/528f5aa052725953be90faf2b587bf336a69fe87))
* **agents:** 쓰이지 않는 에이전트 프롬프트 파일 폴백과 prompts/*.md 19개를 지운다 ([3557358](https://github.com/openmake/openmake_llm/commit/3557358b7f92aa9223e3291ab0cf44e02f2f2a6c))

## [1.161.7](https://github.com/openmake/openmake_llm/compare/v1.161.6...v1.161.7) (2026-12-03)


### ♻️ 리팩터링

* **mcp:** 사용하지 않는 템플릿 기반 서버 조회 제거 ([568f2e9](https://github.com/openmake/openmake_llm/commit/568f2e9f6a6db6ee056babd641bcd5950d5eaac8))

## [1.161.6](https://github.com/openmake/openmake_llm/compare/v1.161.5...v1.161.6) (2026-12-03)


### 🐛 버그 수정

* 로컬 코드 정리의 포트·언어·애드온 호환성 보완 ([e9a9b49](https://github.com/openmake/openmake_llm/commit/e9a9b49e9a7d2f5cebf480740ae795003c1c0850))


### ♻️ 리팩터링

* **addons:** remove OpenMake Utility Pack ([25bec97](https://github.com/openmake/openmake_llm/commit/25bec971094aa528f36fde212031aafa4a34e072))
* 사용하지 않는 코드와 중복 설정 정리 ([e9908d0](https://github.com/openmake/openmake_llm/commit/e9908d02c67298bc39b650d150dca685146e549f))

## [1.161.5](https://github.com/openmake/openmake_llm/compare/v1.161.4...v1.161.5) (2026-12-03)


### 🐛 버그 수정

* **web:** 채팅 도구에서 답변 검증 제거 ([cdfba3c](https://github.com/openmake/openmake_llm/commit/cdfba3c93de183e35d3b554a28e3e22619ad244c))

## [1.161.4](https://github.com/openmake/openmake_llm/compare/v1.161.3...v1.161.4) (2026-12-03)


### 🐛 버그 수정

* NotebookLM 내장 모듈 제거 ([1464e3d](https://github.com/openmake/openmake_llm/commit/1464e3dea080eb03a79a93d48acf92ac79490fdc))
* 내장 MCP Connectors Pack 템플릿 제거 ([2d7b612](https://github.com/openmake/openmake_llm/commit/2d7b6124e98eff33bc7e17d3f8e4956e39e38c96))

## [1.161.3](https://github.com/openmake/openmake_llm/compare/v1.161.2...v1.161.3) (2026-12-03)


### 🐛 버그 수정

* Kakao Map 내장 모듈 제거 ([2cc36c1](https://github.com/openmake/openmake_llm/commit/2cc36c180575217007c361711d14e1f066205226))
* superpowers 마켓플레이스의 이전 훅 경고를 갱신 ([0d1d156](https://github.com/openmake/openmake_llm/commit/0d1d1562bf285ffeb76ce5e67f46b127627f4a8b))
* superpowers 시작 훅을 스킬 자동 적용에 연결 ([ad58422](https://github.com/openmake/openmake_llm/commit/ad58422b6fd344c4d85682301cf4f783b97bc8fc))

## [1.161.2](https://github.com/openmake/openmake_llm/compare/v1.161.1...v1.161.2) (2026-12-03)


### 🐛 버그 수정

* 내장 Kakao Map MCP 연결을 제거 ([037ac55](https://github.com/openmake/openmake_llm/commit/037ac55fb903800a9367c9b17ee3472b22fe7311))

## [1.161.1](https://github.com/openmake/openmake_llm/compare/v1.161.0...v1.161.1) (2026-12-03)


### 🐛 버그 수정

* **web:** 새 대화 전환 시 이전 상태를 초기화한다 ([91d8697](https://github.com/openmake/openmake_llm/commit/91d86970ecb9fb273bba5bff4521a99b2f47f662))

## [1.161.0](https://github.com/openmake/openmake_llm/compare/v1.160.0...v1.161.0) (2026-12-02)


### ✨ 기능

* **web:** 계정 설정과 관리자 작업 흐름을 통합한다 ([de73b3b](https://github.com/openmake/openmake_llm/commit/de73b3bce4730113c00e1666e83d33f102d7ddf0))
* **web:** 관리자 메뉴와 확장 설치 동선을 정리한다 ([bc42e5f](https://github.com/openmake/openmake_llm/commit/bc42e5f3488f5cd659c3fd256107716ebb6c1cff))


### 🐛 버그 수정

* **deps:** 철회된 pin-project-lite 버전을 교체한다 ([f39102b](https://github.com/openmake/openmake_llm/commit/f39102b592c1913d0f19e43ac23f712b9ce66bea))
* **web:** 조직 배포 편집기 진입과 개발자 예제를 검증한다 ([c63b681](https://github.com/openmake/openmake_llm/commit/c63b68137f4dc482086f040027350522489f71c7))

## [1.160.0](https://github.com/openmake/openmake_llm/compare/v1.159.5...v1.160.0) (2026-12-02)


### ✨ 기능

* **web:** 확장 설치와 관리를 한 화면으로 모은다 ([#2158](https://github.com/openmake/openmake_llm/issues/2158)) ([0abfe8c](https://github.com/openmake/openmake_llm/commit/0abfe8c741f7897b28512d03f5894ecb32bbbf00))

## [1.159.5](https://github.com/openmake/openmake_llm/compare/v1.159.4...v1.159.5) (2026-12-01)


### 🐛 버그 수정

* **env:** 설치본이 릴리스보다 앞서면 백업·빌드·재시작 전에 멈춘다 ([5fcbdd4](https://github.com/openmake/openmake_llm/commit/5fcbdd4b56648db93f975d5c1bec911f48e6db74))

## [1.159.4](https://github.com/openmake/openmake_llm/compare/v1.159.3...v1.159.4) (2026-12-01)


### 🐛 버그 수정

* **pipeline:** 선택적 macOS 검사가 자동 병합을 막지 않게 한다 ([e2f08fc](https://github.com/openmake/openmake_llm/commit/e2f08fc3b89bf8314b8786fba9e7fed0271bc719))
* **pipeline:** 실패한 iOS·openmake-code 검사를 지나쳐 자동 병합하지 않는다 ([b93b2c9](https://github.com/openmake/openmake_llm/commit/b93b2c9e9b0a787d2511db75ac2c5bcfc24a6677))

## [1.159.3](https://github.com/openmake/openmake_llm/compare/v1.159.2...v1.159.3) (2026-12-01)


### 🐛 버그 수정

* **agent-task:** 산출물 검증이 사용자 파일을 건드리거나 일부만 보고 통과하지 않게 한다 ([a5c31fe](https://github.com/openmake/openmake_llm/commit/a5c31fedc2eed5b547ad32ef2b26616ce9639bc6))
* **eval:** 정답 과제를 모두 틀리면 과제 묶음 관문에서 떨어지게 한다 ([a9cf19f](https://github.com/openmake/openmake_llm/commit/a9cf19fd18359c2febb813d3c49b11b4f84ddd65))
* **install:** 같은 버전을 다른 내용으로 올린 스킬 파일은 거절한다 ([d7a1db1](https://github.com/openmake/openmake_llm/commit/d7a1db13c8122de163422da1a155d7774d1e5d98))
* **install:** 설치 감사 기록에 원본을 남긴다 ([4f413ba](https://github.com/openmake/openmake_llm/commit/4f413badb9fdff98364e64149e31d0e68c02f46b))


### ♻️ 리팩터링

* **install:** 카탈로그 설치와 스킬 파일 업로드를 설치 흐름 하나로 옮긴다 ([b3b976d](https://github.com/openmake/openmake_llm/commit/b3b976dc20630ee2845ce65eb2b59d659b6ff59f))

## [1.159.2](https://github.com/openmake/openmake_llm/compare/v1.159.1...v1.159.2) (2026-12-01)


### ♻️ 리팩터링

* **chat:** 채팅 모드의 구 요청 필드·진행 이벤트·응답 필드를 없앤다 ([4f96610](https://github.com/openmake/openmake_llm/commit/4f966109ddbded30719bd224876c7e99cb5b8667))

## [1.159.1](https://github.com/openmake/openmake_llm/compare/v1.159.0...v1.159.1) (2026-12-01)


### 🐛 버그 수정

* **chat:** 설치를 여러 개 고르면 두 번째부터 승인을 묻던 것을 고친다 ([cdd46ff](https://github.com/openmake/openmake_llm/commit/cdd46ff49a23a464fbfb7826c77370ba288fce99))
* **deps:** cross-spawn 7.0.6 → 7.1.2 (GHSA-ghv9-86vm-4v8m) ([0ab41f5](https://github.com/openmake/openmake_llm/commit/0ab41f51d3cd83bede0d09244c049256b4c09fd0))

## [1.159.0](https://github.com/openmake/openmake_llm/compare/v1.158.1...v1.159.0) (2026-12-01)


### ✨ 기능

* **install:** 스킬·MCP 서버·플러그인을 주소 하나로 설치한다 ([33689bd](https://github.com/openmake/openmake_llm/commit/33689bd002c4ee3419dd073c575ca26099963cc4))


### 🐛 버그 수정

* **chat:** 산출물을 쓰는 답변에서 뜻 없는 도구 호출을 줄인다 ([9ebe8ca](https://github.com/openmake/openmake_llm/commit/9ebe8ca3ac043161b94387ba45d311ca950e840c))
* **deps:** bump uniffi from 0.32.2 to 0.33.0 in /apps/openmake-code ([f2bc8e4](https://github.com/openmake/openmake_llm/commit/f2bc8e4142414c1b2c947097213121066e9c680f))
* **install:** 라이브에서 나온 설치 안내 다섯 가지를 고친다 ([5d67b6a](https://github.com/openmake/openmake_llm/commit/5d67b6aeffb501032bd5eadb1366af400b8b96a4))
* **install:** 본문의 긴 상대 경로에서 설치 계획이 느려지지 않게 한다 ([fbb2143](https://github.com/openmake/openmake_llm/commit/fbb2143c3d01bd1d25932db4ca69e05681cd2781))
* **openmake-code:** uniffi 0.33.0 의 새 크레이트와 고지 버전을 맞춘다 ([8f93f02](https://github.com/openmake/openmake_llm/commit/8f93f022056feeb232899ecfcded55a5ba31a176))
* **openmake-code:** 빌드 전용 target-lexicon 의 라이선스를 그 크레이트에만 허용한다 ([33b2d36](https://github.com/openmake/openmake_llm/commit/33b2d360561003d40b518ecf7a54e72f102ffd40))

## [1.158.1](https://github.com/openmake/openmake_llm/compare/v1.158.0...v1.158.1) (2026-11-30)


### 🐛 버그 수정

* **pipeline:** 1 MiB 를 넘는 GitHub 응답과 잠금 파일에서 자동화가 멈추지 않게 한다 ([19c10cb](https://github.com/openmake/openmake_llm/commit/19c10cb4712ece8a8060dc0e01510d618f591457))
* **release:** 운영 릴리스 게이트가 설치 경로의 심볼릭 링크와 무관하게 검사한다 ([60cd6b2](https://github.com/openmake/openmake_llm/commit/60cd6b24f1307b08ddad75a4da6baad50da75544))

## [1.158.0](https://github.com/openmake/openmake_llm/compare/v1.157.7...v1.158.0) (2026-11-30)


### ✨ 기능

* **mcp:** 실행 이미지에 Chrome 을 넣어 chrome-devtools 가 실제로 동작하게 하고 경로 변수 함수를 포트로 옮긴다 ([9309d49](https://github.com/openmake/openmake_llm/commit/9309d49628d4a5bdcb643856f24da85befde0a51))
* **mcp:** 커넥터 카탈로그에 로그인 없는 context7 원격 주소를 추가한다 ([a04562b](https://github.com/openmake/openmake_llm/commit/a04562b0a67a8d88077b5d7789e2b05e7184a145))


### 🐛 버그 수정

* **chat:** 긴 글의 언어 판정이 글을 한 번만 훑는다 ([fa58447](https://github.com/openmake/openmake_llm/commit/fa5844717fc3140ac960eebdf438ee231511cca5))
* **deps:** bump nginx in /infra/artifact-viewer ([03248c0](https://github.com/openmake/openmake_llm/commit/03248c03c0605469b3c629afe0ade19966189506))
* **deps:** bump redis from 8.10.3-alpine to 8.12.0-alpine in /infra ([128c256](https://github.com/openmake/openmake_llm/commit/128c25601abf88a55f2afc36e758bb2a7fe8562b))
* **deps:** bump the minor-and-patch group with 10 updates ([6a8279f](https://github.com/openmake/openmake_llm/commit/6a8279fe40b327a602663c12da7d10fe4e57fc20))
* **deps:** litellm 1.110.2 → 1.111.1 ([e4c773c](https://github.com/openmake/openmake_llm/commit/e4c773c7094b84316bec9c16ebf31e7e25d7d8ca))
* **env:** openmake_llm.sh restart 가 화면 서버(openmake-next)도 함께 다시 띄우게 한다 ([d1830bf](https://github.com/openmake/openmake_llm/commit/d1830bfb888919004cc46d611eefd7366659190d))
* **mcp:** 확장으로 설치한 MCP 서버의 로그인·시작 실패를 고치고 원인을 보여준다 ([a2f989b](https://github.com/openmake/openmake_llm/commit/a2f989b10751a8e628cc1beb93bb1138c774edb1))


### ♻️ 리팩터링

* **metrics:** discussion_intent 구 열의 코드 참조를 제거한다 ([d5c53d2](https://github.com/openmake/openmake_llm/commit/d5c53d228b18e331073f0785505c210e034756dc))

## [1.157.7](https://github.com/openmake/openmake_llm/compare/v1.157.6...v1.157.7) (2026-11-29)


### 🐛 버그 수정

* **env:** 승인한 커밋의 릴리스 메타데이터 커밋에는 staging hold 를 걸지 않는다 ([ecf037c](https://github.com/openmake/openmake_llm/commit/ecf037c8b456d6baf8089ae5b089af09bd7a7f99))

## [1.157.6](https://github.com/openmake/openmake_llm/compare/v1.157.5...v1.157.6) (2026-11-29)


### 🐛 버그 수정

* **settings:** 모델 배정 거절 이유가 중간에 잘리던 문제를 고친다 ([79d36a7](https://github.com/openmake/openmake_llm/commit/79d36a72d924326ca7a638c04c76860d68ccde70))

## [1.157.5](https://github.com/openmake/openmake_llm/compare/v1.157.4...v1.157.5) (2026-11-29)


### 🐛 버그 수정

* **settings:** 외부 공급자·모델을 골라도 선택되지 않은 것처럼 보이던 문제를 고친다 ([3c56407](https://github.com/openmake/openmake_llm/commit/3c564071b9bb64e169a5752547baf602d63c60ee))

## [1.157.4](https://github.com/openmake/openmake_llm/compare/v1.157.3...v1.157.4) (2026-11-29)


### 🐛 버그 수정

* **llm:** 외부 provider 일시 차단(403)을 기다렸다 재시도하고 키별 분당 한도를 지킨다 ([56318ef](https://github.com/openmake/openmake_llm/commit/56318ef599c56a130ca29b2f840846d6b453599e))

## [1.157.3](https://github.com/openmake/openmake_llm/compare/v1.157.2...v1.157.3) (2026-11-29)


### 🐛 버그 수정

* **chat:** 긴 토론 답변에서 화면이 멈추지 않게 묶어서 보내고, 끊긴 답변은 저장본으로 채운다 ([f232481](https://github.com/openmake/openmake_llm/commit/f23248148e38b29ae15e189b5380386159e968a4))

## [1.157.2](https://github.com/openmake/openmake_llm/compare/v1.157.1...v1.157.2) (2026-11-29)


### 🐛 버그 수정

* **discussion:** 토론 출처에 무관한 문서가 붙지 않게 검색어·근거를 거른다 ([f55889f](https://github.com/openmake/openmake_llm/commit/f55889f98e7a118e18b67a85fdb975f4b528a54b))

## [1.157.1](https://github.com/openmake/openmake_llm/compare/v1.157.0...v1.157.1) (2026-11-29)


### ♻️ 리팩터링

* **addons:** industry-pack 과 LLM 에이전트 라우팅 삭제 ([42b7f42](https://github.com/openmake/openmake_llm/commit/42b7f42162fab93b17cf0f163744c9d37261e7f5))

## [1.157.0](https://github.com/openmake/openmake_llm/compare/v1.156.2...v1.157.0) (2026-11-29)


### ✨ 기능

* **config:** 안전·품질 스위치 5개를 기본 켜짐으로 (끄기 스위치는 유지) ([3ce3322](https://github.com/openmake/openmake_llm/commit/3ce33229a8c338833d9040e881f28eca0c13647c))


### ♻️ 리팩터링

* **agent-task:** 운영에서 늘 켜 쓰던 에이전트 작업 스위치 6개 제거 ([e5b44cb](https://github.com/openmake/openmake_llm/commit/e5b44cb769a715242875fc743cb209fc66d83d5a))
* **chat:** 운영에서 늘 켜 쓰던 채팅·공통 스위치 8개 제거 ([372a0f9](https://github.com/openmake/openmake_llm/commit/372a0f96991f833307fc6d1d1745a4498f62e43e))

## [1.156.2](https://github.com/openmake/openmake_llm/compare/v1.156.1...v1.156.2) (2026-11-28)


### 🐛 버그 수정

* **extension-curation:** 설치 미리보기 창을 다른 항목으로 다시 열면 직전 항목의 구성요소가 보이고 설치가 눌리던 결함 ([b62e1ec](https://github.com/openmake/openmake_llm/commit/b62e1ec07f2383cb7fc6ed8d470cccda3a405b77))
* **extensions:** 플러그인이 하나뿐인 마켓플레이스 원본은 이름 없이도 그 플러그인으로 설치 ([258bc36](https://github.com/openmake/openmake_llm/commit/258bc366bfbc00b5660e849029e3909fb69c5f44))
* **git-ingest:** 서버 공용 GitHub 토큰(GIT_INGEST_GITHUB_TOKEN)으로 비인증 한도 회피 — 공개 저장소 전용 ([6f6d0bb](https://github.com/openmake/openmake_llm/commit/6f6d0bb6f24bae8bd1f104ac913ac4a0b8f47b7f))

## [1.156.1](https://github.com/openmake/openmake_llm/compare/v1.156.0...v1.156.1) (2026-11-28)


### 🐛 버그 수정

* **extension-marketplace:** MCP 레지스트리 검색 안내 문구·작업 버튼 줄바꿈 다듬기 ([1883421](https://github.com/openmake/openmake_llm/commit/188342189efbf85fba626e4d19bed1490da51b65))
* **extension-marketplace:** MCP 레지스트리 검색 안내 문구·작업 버튼 줄바꿈 다듬기 ([ccab258](https://github.com/openmake/openmake_llm/commit/ccab258ddd15f6e12a8dae8b4fd5d3a8de4b6a6b))

## [1.156.0](https://github.com/openmake/openmake_llm/compare/v1.155.0...v1.156.0) (2026-11-28)


### ✨ 기능

* **extension-marketplace:** MCP 레지스트리 '승인하고 올리기' 한 번에 · 입력 중 검색 · 관련도 순 (opt-in) ([65c1496](https://github.com/openmake/openmake_llm/commit/65c14964bde60ced751dbad46b19193b24c0cf99))
* **extension-marketplace:** MCP 레지스트리 '승인하고 올리기' 한 번에 · 입력 중 검색 · 관련도 순 (opt-in) ([2c5c1dd](https://github.com/openmake/openmake_llm/commit/2c5c1dd12da0654529de98969b40455adc29aa8f))

## [1.155.0](https://github.com/openmake/openmake_llm/compare/v1.154.0...v1.155.0) (2026-11-28)


### ✨ 기능

* **extensions:** 스킬이 부르는 MCP 서버 부재 안내 · 플러그인 도구 표기 별칭 해석 (opt-in) ([d5807bf](https://github.com/openmake/openmake_llm/commit/d5807bf0c2824013bcc5da57514664843b5cecd6))
* **extensions:** 확장 MCP 서버 이름을 서버 키로 · 갤러리 다중 플러그인 원본 묶음 (opt-in) ([3c933b1](https://github.com/openmake/openmake_llm/commit/3c933b147100526a18b45290a57884b365805660))

## [1.154.0](https://github.com/openmake/openmake_llm/compare/v1.153.0...v1.154.0) (2026-11-28)


### ✨ 기능

* **chat:** 스타일 가드를 공통 정적 블록 뒤로 — 프롬프트 캐시 공유 (opt-in CHAT_STYLE_GUARD_AFTER_STATIC) ([bbc9f03](https://github.com/openmake/openmake_llm/commit/bbc9f038605a2df73a59116fda21a9c18a3238ed))
* **quota:** 사용자별 한도·조직/비용 grant·조직 월 버킷·생성 파일 일별 보관량 (F25 잔여, opt-in) ([d056670](https://github.com/openmake/openmake_llm/commit/d0566709ef494abfc812f88e3b77bbc2eb2d098b))


### 🐛 버그 수정

* **extensions:** OCI 레이어 미디어 타입 화이트리스트가 상속 키를 통과시키던 결함 ([a0b99bd](https://github.com/openmake/openmake_llm/commit/a0b99bd373d5487ac1149cf15d47ea375a64af67))
* **extensions:** OCI 레이어 미디어 타입 화이트리스트가 상속 키를 통과시키던 결함 ([1bced0b](https://github.com/openmake/openmake_llm/commit/1bced0b0aecd6d1754730eab5386ac397cb9aa43))
* **quota:** 예약 중간 실패(KV) 시 이미 올린 버킷을 되돌린다 ([d8901ec](https://github.com/openmake/openmake_llm/commit/d8901ecb23337dd5974608460161c2ff74173911))

## [1.153.0](https://github.com/openmake/openmake_llm/compare/v1.152.0...v1.153.0) (2026-11-27)


### ✨ 기능

* **extensions:** OCI 레지스트리 확장 설치 (opt-in EXTENSION_OCI_INSTALL_ENABLED) ([9407ed0](https://github.com/openmake/openmake_llm/commit/9407ed03c7c85d0e15d2d3894939543725f49fd7))
* **extensions:** 관리자 현황에 조직 소유 행의 소유자로 조직 이름 표시 (flag ON 만) ([84efdbc](https://github.com/openmake/openmake_llm/commit/84efdbca86fb678e75c5115168736f5d37e8c616))
* **extensions:** 확장 공유·게시 라우트를 큐레이션 add-on 으로 이전 (§8-2, 1/2 API) ([e01d91a](https://github.com/openmake/openmake_llm/commit/e01d91aaab1ca118ca0b2751643a8c3a2658fc9f))
* **extensions:** 확장 공유·게시 라우트를 큐레이션 add-on(extension-curation)으로 이전 (§8-2, 1/2 API) ([458918d](https://github.com/openmake/openmake_llm/commit/458918d04f3d9df5689e59d291d0f631aed53ef9))
* **web:** 설정 확장 탭을 큐레이션 add-on 으로 이전 (§8-2, 2/2 웹) ([1dd45e8](https://github.com/openmake/openmake_llm/commit/1dd45e8d4a3e6429817484e36fa77c230213d79b))
* **web:** 설정 확장 탭을 큐레이션 add-on(extension-curation)으로 이전 (§8-2, 2/2 웹) ([e17c51e](https://github.com/openmake/openmake_llm/commit/e17c51e78e0ad9873053851c754d0b4f5fc222fb))

## [1.152.0](https://github.com/openmake/openmake_llm/compare/v1.151.1...v1.152.0) (2026-11-27)


### ✨ 기능

* **extensions:** org deployment modes (default_off/default_on/required) + group overrides ([c92cd7f](https://github.com/openmake/openmake_llm/commit/c92cd7fc35767957129beaf981f95bf60dfaa696))
* **extensions:** 조직 소유 확장 설치 (212, opt-in EXTENSION_ORG_OWNED_INSTALL_ENABLED) ([1aed19f](https://github.com/openmake/openmake_llm/commit/1aed19f381d02b6910f8d99b2b1383ed8b40da5f))
* **extensions:** 조직 확장 배포 모드(Default Off·On·Required) + 그룹별 덮어쓰기 (§8-1, opt-in) ([ec3ff13](https://github.com/openmake/openmake_llm/commit/ec3ff135dfbea87497bc9397eccb39ae905b5592))
* **extensions:** 확장 Custom Agent 승인함 출처 표시·제거 시 승인 전 에이전트 정리 (EXTENSION_AGENT_BUNDLE_PROVENANCE, opt-in) ([e99e86b](https://github.com/openmake/openmake_llm/commit/e99e86b32732b2895bc384c086121b111f904ed7))
* **extensions:** 확장 Custom Agent 승인함에 출처 표시·제거 시 승인 전 에이전트 이름 정리 (opt-in) ([2813212](https://github.com/openmake/openmake_llm/commit/2813212100c340f009d4cb942808454dfc98b123))
* **extensions:** 확장 Custom Agent 출처·제거 정리를 새 opt-in 플래그 EXTENSION_AGENT_BUNDLE_PROVENANCE 로 분리 ([3d680ce](https://github.com/openmake/openmake_llm/commit/3d680cef7af85d6c82c1ea5e9ac4e1e6741cdc83))
* **extensions:** 확장 MCP 서버 URL·명령 매처 정책 (§8-3, opt-in) ([753d080](https://github.com/openmake/openmake_llm/commit/753d08031d99b8fd7b96ff9715333a6dcdb74841))
* **extensions:** 확장 번들 원격 MCP 관리 등록 (EXTENSION_REMOTE_MCP_ENABLED, opt-in) ([4f3c1b7](https://github.com/openmake/openmake_llm/commit/4f3c1b7fe61ab01d7cd0e4bf6a9fc2d52f40a218))


### 🐛 버그 수정

* **addons:** GET /api/addons 가 DB 상태를 반영하는 opt-in ([1e7ab64](https://github.com/openmake/openmake_llm/commit/1e7ab645d1e98f592e28dffcd441be2ddb7e9161))
* **addons:** GET /api/addons 가 DB 상태를 반영하는 opt-in ([2c0e9d4](https://github.com/openmake/openmake_llm/commit/2c0e9d4d11e2a55f8451b58edf6e6c8f5dc3fe59))

## [1.151.1](https://github.com/openmake/openmake_llm/compare/v1.151.0...v1.151.1) (2026-11-27)


### 🐛 버그 수정

* **web:** 확장 현황 표의 짧은 열이 세로로 접히지 않게 한다 ([c449076](https://github.com/openmake/openmake_llm/commit/c44907692e20780879ff9b2ff59b0c8567937e77))
* **web:** 확장 현황 표의 짧은 열이 세로로 접히지 않게 한다 ([75df9f9](https://github.com/openmake/openmake_llm/commit/75df9f9bcbbfc672ae679fa6c08485e5024b2f4a))

## [1.151.0](https://github.com/openmake/openmake_llm/compare/v1.150.0...v1.151.0) (2026-11-27)


### ✨ 기능

* **extension-marketplace:** M7 MCP Registry 증분 동기화·큐레이션 (opt-in) ([05f2d2a](https://github.com/openmake/openmake_llm/commit/05f2d2a79baecf58bf21fe89389009b5bc789c50))
* **extensions:** admin extension inventory and source-policy preview (M3) ([b88f8f6](https://github.com/openmake/openmake_llm/commit/b88f8f6027b06e8f6e7da06e7d4106e2f6e0aef3))
* **extensions:** admin extension inventory and source-policy preview (M3) ([d236109](https://github.com/openmake/openmake_llm/commit/d2361095645f9e7aaa471678df0c5354d3dda8dc))

## [1.150.0](https://github.com/openmake/openmake_llm/compare/v1.149.3...v1.150.0) (2026-11-27)


### ✨ 기능

* **addon-host:** 매니페스트 defaultState 로 새 add-on 을 꺼진 채 들인다 + 웹 hideUntilEnabledKnown ([44f38b3](https://github.com/openmake/openmake_llm/commit/44f38b3438ab0ba702c6fba2203745d1fa5112cf))
* **extension-marketplace:** 갤러리 항목 호환 판정·배지 add-on — 기본 꺼짐 (M1) ([9bf8b69](https://github.com/openmake/openmake_llm/commit/9bf8b69e0abdf3774720f9b880cb72691bd82d20))
* **extensions:** catalog source credential, sync status, subpath and opt-in periodic sync (M4) ([66604d9](https://github.com/openmake/openmake_llm/commit/66604d9b12ebc6423fc8ba90a8133c456260fa57))
* **extensions:** install by name plugin@marketplace (M5) ([de50d34](https://github.com/openmake/openmake_llm/commit/de50d3464154cc1a430025c63795cc4712c67c94))
* **extensions:** sync catalog sources from a static index.json (M6, opt-in) ([79f6b77](https://github.com/openmake/openmake_llm/commit/79f6b77b7f9def9a60f4c4211ee46c714ea655fe))
* **extensions:** 설치 전 구성요소·권한·원본·커밋을 보여 주는 설치 미리보기 — opt-in (M1b) ([ad05069](https://github.com/openmake/openmake_llm/commit/ad05069f77a73a96b33b453600c0dac8b44b03a9))
* **extensions:** 확장 원본 정책(M2) — 설치·업데이트·카탈로그 동기화를 네트워크 전에 원본 규칙으로 검사 (opt-in) ([1f71b4c](https://github.com/openmake/openmake_llm/commit/1f71b4cdf52fbaa0eb594d37b28c8e7afc2e17df))
* **mcp-runtime:** MCP 서버 역할이 2026-07-28 리비전 클라이언트도 받는다 (opt-in, MCP-6) ([3c30e07](https://github.com/openmake/openmake_llm/commit/3c30e07d534914659a89f0c0e7bce9aa5a283aae))
* **mcp-runtime:** SSE·옮겨 가는 원격 주소에 퇴역 안내를 붙이고 카탈로그 이전 판을 이관한다 — opt-in (MCP-3) ([1608807](https://github.com/openmake/openmake_llm/commit/1608807e289153c25ae64d53b6308a5ea51e660d))
* **mcp-runtime:** 서버가 선언한 MCP 확장(Apps·Tasks·Skills over MCP)을 분류해 표시한다 — opt-in (MCP-5) ([0633a8b](https://github.com/openmake/openmake_llm/commit/0633a8b15356b7888f04cc5c78858158a60b4916))
* **mcp-runtime:** 서버별 MCP 협상 결과를 기록한다 — opt-in (MCP-1) ([ebc1d52](https://github.com/openmake/openmake_llm/commit/ebc1d52f2ddfd6ccf6f1124b272f5ed423cfb8cd))
* **mcp-runtime:** 외부 MCP 협상 방식 MCP_PROTOCOL_NEGOTIATION(legacy·auto) + 서버별 판정 재사용 (MCP-2) ([ef5503a](https://github.com/openmake/openmake_llm/commit/ef5503a43d2f0077d8e6acd0b7207abee3a383b1))
* **mcp-runtime:** 원격 MCP OAuth 에 CIMD 등록 경로를 더한다 — opt-in (MCP-4) ([4e29cd0](https://github.com/openmake/openmake_llm/commit/4e29cd05d0ae5bbd029f570c5962abf380f62876))


### 🐛 버그 수정

* **extensions:** preview gallery name install when install preview is on ([fc32510](https://github.com/openmake/openmake_llm/commit/fc3251051cadee2dd56ca6b2ab11cbecedc3dc16))
* **mcp-runtime:** 협상 관측기가 Base 내부를 직접 import 하지 않게 한다 (add-on 경계) ([d094208](https://github.com/openmake/openmake_llm/commit/d0942080fea47094b3c4124c62cd824dd75ab4e3))

## [1.149.3](https://github.com/openmake/openmake_llm/compare/v1.149.2...v1.149.3) (2026-11-25)


### 🐛 버그 수정

* **skill-runtime:** 스킬 작성 의도 턴에 create_skill 과 안내문을 싣는다 (opt-in) ([b8c4f6c](https://github.com/openmake/openmake_llm/commit/b8c4f6c2e91329b8b8397623dc2de46c0aa105cd))

## [1.149.2](https://github.com/openmake/openmake_llm/compare/v1.149.1...v1.149.2) (2026-11-25)


### 🐛 버그 수정

* **api:** remove unused internal helpers and constants ([8559170](https://github.com/openmake/openmake_llm/commit/85591703fbbba949c43c9e4edf154007db25745d))
* **deps:** npm 을 .npm-version(12.2.3) 판으로 고정한다 ([5440f84](https://github.com/openmake/openmake_llm/commit/5440f84453525c676440b9ad5ee3a8c6bf3a3f9f))
* **extensions:** 확장 보안 1단계를 opt-in 으로 — 기본 동작은 종전 그대로 (Base 원칙) ([2aed94b](https://github.com/openmake/openmake_llm/commit/2aed94b270d9077ce1791778791cd6e4a49ac088))
* **extensions:** 확장 업데이트·설치의 승인 우회 3건을 막는다 (보안 1단계) ([3202884](https://github.com/openmake/openmake_llm/commit/3202884b19759b06f647753a90205c83b4101360))
* **mcp-runtime:** 별칭 해석 모듈이 Base 내부를 import 하지 않게 구분자를 인자로 받는다 (add-on 경계 래칫) ([b7560de](https://github.com/openmake/openmake_llm/commit/b7560ded706ede08afb75ec2ad0de8d0eb824a0f))

## [1.149.1](https://github.com/openmake/openmake_llm/compare/v1.149.0...v1.149.1) (2026-11-25)


### 🐛 버그 수정

* **skill-compat:** 외부 스킬 본문의 Claude Code·Desktop 설치·설정 안내를 감지해 그대로 전하지 말라는 안내를 붙인다 ([3a26930](https://github.com/openmake/openmake_llm/commit/3a26930f90d85a75b5bc21b1fe5177ee138d6933))

## [1.149.0](https://github.com/openmake/openmake_llm/compare/v1.148.2...v1.149.0) (2026-11-25)


### ✨ 기능

* **agent-spawn:** 서브에이전트 핸드오프 봉투 — 실제 도구 호출·출처·정책·결과 해시를 결과와 활동 기록에 (opt-in) ([ee827ac](https://github.com/openmake/openmake_llm/commit/ee827ac70dbd7a6cbdfe6a29000c7720f98a01b2))
* **audit:** 감사 무결성 — 해시 체인·도구 호출 판정 근거·작업 단위 감사 조회 ([d7910b8](https://github.com/openmake/openmake_llm/commit/d7910b833ff02e20ba9b32295cc638cb150f0db9))


### 🐛 버그 수정

* **audit:** 작업 감사 요약의 도구 호출 수를 실행된 호출(tool_result)로 센다 ([65bb10d](https://github.com/openmake/openmake_llm/commit/65bb10d2c3435980471c18ca81b6839dc2fa5a5f))

## [1.148.2](https://github.com/openmake/openmake_llm/compare/v1.148.1...v1.148.2) (2026-11-24)


### 🐛 버그 수정

* **web:** 긴 대화에서 휠을 끝까지 내리면 셸 전체가 위로 밀려 빈 화면이 되던 결함 ([61e0d4e](https://github.com/openmake/openmake_llm/commit/61e0d4efbc8ae67de4b965d9d0c5ea80fb2f2d76))

## [1.148.1](https://github.com/openmake/openmake_llm/compare/v1.148.0...v1.148.1) (2026-11-24)


### 🐛 버그 수정

* **task-sandbox:** 원자적 컨테이너 쓰기가 덮어쓴 파일 권한을 0600 으로 바꾸던 결함 — [#1974](https://github.com/openmake/openmake_llm/issues/1974) 릴리스 유도 ([95e83fa](https://github.com/openmake/openmake_llm/commit/95e83fa5efddeb280d68d787945d6db5e8465989))

## [1.148.0](https://github.com/openmake/openmake_llm/compare/v1.147.1...v1.148.0) (2026-11-24)


### ✨ 기능

* **agent-task:** 도구 훅을 task 도구에도 걸고(fail-closed 훅 지원), 파일 쓰기를 원자적 교체로 (opt-in) — 하네스 검토 C-08·P2-6 잔여 ([59e5758](https://github.com/openmake/openmake_llm/commit/59e57583517713aa2e82827b022cc72b3f945172))

## [1.147.1](https://github.com/openmake/openmake_llm/compare/v1.147.0...v1.147.1) (2026-11-24)


### 🐛 버그 수정

* **orchestrator:** 운영자가 끈 capability 는 '배정하라' 대신 '현재 사용 불가'로 안내한다 ([01eaf0e](https://github.com/openmake/openmake_llm/commit/01eaf0e3bba4e16026d0bdcb192aeb28f93704e3))

## [1.147.0](https://github.com/openmake/openmake_llm/compare/v1.146.1...v1.147.0) (2026-11-23)


### ✨ 기능

* **agent-task:** 실행 기록 저장 실패 시 부작용 도구를 실행하지 않는 fail-closed 옵션 ([1b154a6](https://github.com/openmake/openmake_llm/commit/1b154a6976c9f584e2b3abcafcb1ed38c2f964f6))
* **agent-task:** 완료 검증 결과를 통과·미실시·실패·판정불가 4상태로 구분하고 strict 옵션 추가 ([07e5999](https://github.com/openmake/openmake_llm/commit/07e5999e167ce1a10e75b95196802a7448a3055b))
* **agent-task:** 파일 편집 해시 비교 후 교체 — 본 뒤 바뀐 파일은 덮어쓰지 않는다 ([7d756c7](https://github.com/openmake/openmake_llm/commit/7d756c7a769a9f6c3a9d93b9aac280b01e7ec7ca))
* **egress:** 데이터 반출 관문 통합과 민감도 분류 — 채팅·에이전트 작업 공통 판정 ([b43a010](https://github.com/openmake/openmake_llm/commit/b43a01066ec706e054bde971be4252591bbe6370))
* **routing:** 모델 상태 기반 라우팅 — 최근 비정상 모델은 건강한 대체 후보로 단가·지연 순 재해석 ([989653e](https://github.com/openmake/openmake_llm/commit/989653e04ee4c801577436bbb37cda1085d4051d))


### ♻️ 리팩터링

* **cluster:** 호출 0 인 노드 서킷 브레이커·페일오버 제거 — 서킷은 도구 서킷 하나로 ([ffb7b02](https://github.com/openmake/openmake_llm/commit/ffb7b027a5eca3e60fbf90fa11f0580d3c33833c))
* **orchestrator:** 계획 실행 스케줄링을 범용 DAG 실행기로 분리 + eager 모드 ([f2e4e52](https://github.com/openmake/openmake_llm/commit/f2e4e52bb4c86e69bb13632b468f3a30e997ea60))

## [1.146.1](https://github.com/openmake/openmake_llm/compare/v1.146.0...v1.146.1) (2026-11-23)


### 🐛 버그 수정

* **deps:** url 2.5.9 로 올려 RUSTSEC-2026-0592 를 해소한다 ([bdada88](https://github.com/openmake/openmake_llm/commit/bdada88e5bd5394662e58ed262c6d0f6559163ad))
* **llm:** qwen3.8-27b 배정을 지운 뒤 남은 기본값·테스트를 qwen3.8-flash-next 기준으로 맞춘다 ([91a6c62](https://github.com/openmake/openmake_llm/commit/91a6c625e62f6a1d4319dc84a1a8b82156e48ec5))

## [1.146.0](https://github.com/openmake/openmake_llm/compare/v1.145.8...v1.146.0) (2026-11-23)


### ✨ 기능

* **mcp:** 커넥터 화면에 "모델에 노출됨"·"권한 승인됨" 상태를 연결 상태와 따로 표시 ([ee2658c](https://github.com/openmake/openmake_llm/commit/ee2658cc4361c5be8ff8a04ad55e4006be90b5c7))
* **skills:** 스킬 이전 버전 보기·복원 ([154ff79](https://github.com/openmake/openmake_llm/commit/154ff79e208727f6fbd6917ba6bea46165d30277))
* **skills:** 스킬 자동 선택(load_skill) 효과 측정과 실행 중 플래그 확인 API ([7911271](https://github.com/openmake/openmake_llm/commit/7911271a332ddb9ec6233a14b5c3589658bf433d))

## [1.145.8](https://github.com/openmake/openmake_llm/compare/v1.145.7...v1.145.8) (2026-11-23)


### 🐛 버그 수정

* **extensions:** 확장 권한 철회를 실행 중인 MCP 연결에도 곧바로 적용한다 ([a07a16c](https://github.com/openmake/openmake_llm/commit/a07a16c0d64585ff7495aeafd06098b036205cff))

## [1.145.7](https://github.com/openmake/openmake_llm/compare/v1.145.6...v1.145.7) (2026-11-22)


### 🐛 버그 수정

* **deps:** 보존해 둔 의존성 업데이트를 현재 dev 기준으로 다시 싣는다 ([d38e37d](https://github.com/openmake/openmake_llm/commit/d38e37dab02e0da2834d9b119523a87982121377))
* **deps:** 보존해 둔 의존성 업데이트를 현재 dev 기준으로 다시 싣는다 ([24fb950](https://github.com/openmake/openmake_llm/commit/24fb950e69af54ccadf7afa53ab5aa0f652f20a9))

## [1.145.6](https://github.com/openmake/openmake_llm/compare/v1.145.5...v1.145.6) (2026-11-21)


### 🐛 버그 수정

* **install:** 원샷 설치가 그동안 손으로 맞춘 것을 스스로 하게 — Mac Node 대체 설치·재설치 데몬 맞춤·웹 API 포트·fix(deps) 릴리스 ([0e69d6d](https://github.com/openmake/openmake_llm/commit/0e69d6dbe2770d16db0ac1f7c1c91ee13cfff026))

## [1.145.5](https://github.com/openmake/openmake_llm/compare/v1.145.4...v1.145.5) (2026-11-21)


### 🐛 버그 수정

* **deps:** redis 8.10·Electron 45 갱신을 운영 릴리스에 싣는다 ([26806c3](https://github.com/openmake/openmake_llm/commit/26806c34dae962a37f8fe969fcaa139791509a56))
* **deps:** redis 8.10·Electron 45 갱신을 운영 릴리스에 싣는다 ([327ee9f](https://github.com/openmake/openmake_llm/commit/327ee9f0e0fca62c58f2db674a2d9df30fbaeb9e))

## [1.145.4](https://github.com/openmake/openmake_llm/compare/v1.145.3...v1.145.4) (2026-11-21)


### 🐛 버그 수정

* **omk:** pm2 CLI·데몬 판 불일치 감지·jlist 읽기·LiteLLM relink 를 운영 릴리스에 싣는다 ([0facdd8](https://github.com/openmake/openmake_llm/commit/0facdd84ff6be4536313d7d3c736708297fe8dd1))
* **omk:** pm2 CLI·데몬 판 불일치 감지·jlist 읽기·LiteLLM relink 를 운영 릴리스에 싣는다 ([0ee386a](https://github.com/openmake/openmake_llm/commit/0ee386a9d95d2bae298aed59de85238d37fd8deb))

## [1.145.3](https://github.com/openmake/openmake_llm/compare/v1.145.2...v1.145.3) (2026-11-21)


### 🐛 버그 수정

* **pipeline:** Dependabot 패치·마이너 PR 을 예약 실행으로 자동 병합 ([d7ac76e](https://github.com/openmake/openmake_llm/commit/d7ac76e499a2c70cdab96ea6b66493c8e2cd289a))

## [1.145.2](https://github.com/openmake/openmake_llm/compare/v1.145.1...v1.145.2) (2026-11-21)


### 🐛 버그 수정

* **omk:** env update 가 새 .node-version 에 맞춰 node·pm2·toolchain.env·PM2 데몬을 먼저 맞춘다 ([2e6db02](https://github.com/openmake/openmake_llm/commit/2e6db02cd9214d1d6bf54aef2e21fa163ac4f9e3))
* **omk:** mise 없는 호스트는 nodejs.org 배포본, PM2 부팅 등록도 새 node 로 ([ff56836](https://github.com/openmake/openmake_llm/commit/ff568364e4c5211e6195a6158d9fb74e13ad97bd))

## [1.145.1](https://github.com/openmake/openmake_llm/compare/v1.145.0...v1.145.1) (2026-11-21)


### 🐛 버그 수정

* **env:** LiteLLM 1.110.2 로 올리고 게이트웨이 BYOK provider 를 앱 .env 에 편입한다 ([a8caae3](https://github.com/openmake/openmake_llm/commit/a8caae3a2fc54ca83cfde70fd98dc1e6937b1e2e))
* **env:** 기존 게이트웨이 venv 도 고정 LiteLLM 버전으로 맞춘다 ([f9ae4a4](https://github.com/openmake/openmake_llm/commit/f9ae4a485062a7c77067c31421234021852385a5))
* **setup/mac:** Homebrew node 판이 고정 버전과 다르면 mise 의 node 를 쓴다 ([6d749b0](https://github.com/openmake/openmake_llm/commit/6d749b01747f40cd0b0f5898d510468050b58b2b))

## [1.145.0](https://github.com/openmake/openmake_llm/compare/v1.144.0...v1.145.0) (2026-11-20)


### ✨ 기능

* **desktop-native:** 작업 창 — 작업 목록·상세·스텝 타임라인 (openmake_code PR-3.3, 앱 0.7.0) ([cc5d0ab](https://github.com/openmake/openmake_llm/commit/cc5d0ab6ddc37a6aeaea622023f911599f968d51))


### 🐛 버그 수정

* **agent-tasks:** 목록 대기 사유 조회 실패를 로그로 남기고 헬퍼 주석을 바뀐 동작에 맞춘다 (PR [#1894](https://github.com/openmake/openmake_llm/issues/1894) Fable L-1·L-2) ([39804bc](https://github.com/openmake/openmake_llm/commit/39804bce104a2b13d428a8757a692d182b10d8ef))

## [1.144.0](https://github.com/openmake/openmake_llm/compare/v1.143.0...v1.144.0) (2026-11-20)


### ✨ 기능

* **agent-tasks:** 작업 목록에서 기기 대기(paused + device_wait)를 진행중과 나눠 보인다 ([65e3a32](https://github.com/openmake/openmake_llm/commit/65e3a325faa584e4930835643a8370692524e301))

## [1.143.0](https://github.com/openmake/openmake_llm/compare/v1.142.0...v1.143.0) (2026-11-20)


### ✨ 기능

* **desktop-native:** lib/ffi.sh — omk-ffi 정적 라이브러리·Swift 바인딩·XCFramework 생성, 가짜 도구 시험 (PR-3.2 D-230·T-B1) ([522a16b](https://github.com/openmake/openmake_llm/commit/522a16b3b618cd8afc857cbb8812f06eebef42de))
* **desktop-native:** 브리지 호스트를 앱 프로세스 안 omk-ffi 로 — 사이드카 omk-helper 제거 (PR-3.2 D-226~D-234·D-238·D-244) ([0ead4c2](https://github.com/openmake/openmake_llm/commit/0ead4c29c23dd9d38a0880ea793c44f1f9ffb444))
* **omk-api:** REST 클라이언트 — 19개 호출·엄격 envelope 해석·키 마스킹 (PR-3.1) ([826c59d](https://github.com/openmake/openmake_llm/commit/826c59d501d693596106ba9e5c15cb01f03a261c))
* **omk-bridge-core:** proc::spawn 전역 띄우기 훅 set_spawn_hook (PR-3.2 D-241(r3) ①) ([b824d77](https://github.com/openmake/openmake_llm/commit/b824d775de33be7e436015b410b8af42409edc6b))
* **omk-bridge-host:** actor 패닉은 block_on 만 잡아 101 + 정상 정리 순서, serve 시험 T-H2~H8 (PR-3.2 D-225·D-239) ([e542ce8](https://github.com/openmake/openmake_llm/commit/e542ce8b1879639f2e2dba78fc57f2d7edd85e41))
* **omk-ffi:** UniFFI 표면 BridgeHost·HostListener·resolve_endpoints + 바인딩 생성기 (PR-3.2 D-220~D-231·D-241·D-244) ([04bc467](https://github.com/openmake/openmake_llm/commit/04bc46789d742d108b209c7e3308d64bf21260c5))
* **openmake-code:** omk-api REST 클라이언트 (PR-3.1) ([4724fda](https://github.com/openmake/openmake_llm/commit/4724fdaaf41b9221ba69e4967a071be5b0084b43))


### 🐛 버그 수정

* **desktop-native:** SIGTERM·SIGINT 종료는 main 큐 블록 밖(run loop 소스)에서 부른다 — .terminateLater reply 교착 방지 (PR-3.2 로컬 회귀 R-10) ([65fd730](https://github.com/openmake/openmake_llm/commit/65fd7307edfdd63ad791d83edcfbe909ad131cc7))
* **desktop-native:** 승인 창은 main 큐 블록 밖에서 돌리고, 종료 요청은 떠 있는 창을 거부로 끝낸다 (PR-3.2 Astra r1 H-1 후속) ([253ef61](https://github.com/openmake/openmake_llm/commit/253ef61dd5ff8be1d23d5a80fd379e55a8bd5642))
* **desktop-native:** 앱 종료 중 업데이트 교체 실패는 호스트를 되살리지 않고, lifecycle 시험은 바꾼 전역 상태를 되돌린다 (PR-3.2 Opus r4 L-2, Astra r2 L-1) ([813dfb9](https://github.com/openmake/openmake_llm/commit/813dfb9f8f0f743d48f67fef0ff364e283d3127a))
* **desktop-native:** 업데이트 교체 뒤 종료도 AppTermination.request() 로 — Task @MainActor 안 terminate 교착 방지 (PR-3.2 로컬 회귀 R-10) ([a526fe9](https://github.com/openmake/openmake_llm/commit/a526fe9c257452355c09c7dfabd89be12e4a7a0b))
* **desktop-native:** 예약된 종료 콜백·모달 재확인 타이머는 이미 시작된 종료에 terminate 를 다시 부르지 않고, 메뉴 종료도 공통 요청 경로로 (PR-3.2 Astra r3 H-1) ([8619a30](https://github.com/openmake/openmake_llm/commit/8619a30a672eefdd0c1727a13d0c65ed34ef7ffb))
* **desktop-native:** 재기동 대기 세대는 호스트를 끈 순간에 잡는다 — Task 가 돌기 전에 뜬 새 세대가 섞이지 않게 (PR-3.2 리뷰 r2 Nit-1) ([808dede](https://github.com/openmake/openmake_llm/commit/808dede8940a816549ebfbec03bb6015139e58fd))
* **desktop-native:** 재기동은 대기 시작 때의 세대만 기다린다 — 대기 중 새 호스트가 떠도 옛 호스트가 끝나면 바로 재연결 (PR-3.2 리뷰 r1 Low-1) ([a4c91f4](https://github.com/openmake/openmake_llm/commit/a4c91f4f77a42853d0b59827e60de8a54977bcac))
* **desktop-native:** 종료 요청을 멱등으로 — 두 번째 신호·메뉴 종료 뒤 신호가 .terminateLater 정리를 끊지 않는다 (PR-3.2 Opus r4 M-1·L-1·N-1·N-2, Astra r2 H-1) ([cf7fc85](https://github.com/openmake/openmake_llm/commit/cf7fc85cdca1054f73832455ca2601b8f8d3ce3b))
* **desktop-native:** 종료·업데이트 정리 대기 중 예약된 재기동을 무효로 하고 새 호스트를 막는다 (PR-3.2 Astra r1 M-1) ([11c020e](https://github.com/openmake/openmake_llm/commit/11c020e84ae6f308961d1b0fc0b3dfb5a59b3da0))
* **desktop-native:** 호스트가 살아 있을 수 있는 자리의 모달(업데이트 안내·휴지통 안내·폴더 고르기)도 main 큐 블록 밖에서 돌린다 (PR-3.2 Astra r1 H-1 후속 3) ([2524395](https://github.com/openmake/openmake_llm/commit/25243957395fe247b0a5c35583068b0465031b80))
* **omk-api:** 비-2xx 큰 본문도 status 범주 유지·wait_closed 5초 제한 (PR-3.1 r1 L-1·L-2) ([f858c0b](https://github.com/openmake/openmake_llm/commit/f858c0bf1070712ba70f3793b75082c6c479f4bc))
* **omk-ffi:** 이벤트 디스패처가 listener 패닉에도 살아 Exited 를 전달 (PR-3.2 리뷰 r1 Low-3) ([1d6c108](https://github.com/openmake/openmake_llm/commit/1d6c1081cae7fcaec8d526d850f453e3af550529))


### ♻️ 리팩터링

* **omk-bridge-host:** 헬퍼 호스트 로직을 새 크레이트로 옮김 — 타입 있는 입력·이벤트 (PR-3.2 D-223) ([f60faba](https://github.com/openmake/openmake_llm/commit/f60faba4dfad6b1f8dcbdadad9a615bce2f273d2))

## [1.142.0](https://github.com/openmake/openmake_llm/compare/v1.141.0...v1.142.0) (2026-11-20)


### ✨ 기능

* **companion:** 새 앱 OpenMake Code 0.5.0 — 정체성 뒤집기·첫 실행 이전 (PR-2.5) ([8298cb5](https://github.com/openmake/openmake_llm/commit/8298cb532535d55d5d7ed537709e373242d6b0a8))
* **pipeline:** BRIDGE_VERSION 0.4.4 — 다리 보충 기준 (PR-2.5) ([6c5d97c](https://github.com/openmake/openmake_llm/commit/6c5d97c11e734efe7c4ddb67e6b7a5adaa528a25))
* **pipeline:** 데스크톱 게시기 다리 보충 — BRIDGE_VERSION 의 native 를 본 판정보다 먼저 (PR-2.5) ([2d0cb33](https://github.com/openmake/openmake_llm/commit/2d0cb33f3ac946c87e7f10090b5d22d2dcc3e781))


### 🐛 버그 수정

* **companion:** 업데이트 없음 문구에서 native 채널 이름을 빼고 macOS 앱 배포로 (PR-2.5 r4 로컬 회귀 ⓗ) ([4391008](https://github.com/openmake/openmake_llm/commit/4391008831e8e89bd047b1682e366a227517f437))
* **companion:** 옮긴 키를 메모리 캐시에도 맞추고 FIFO 소비를 기동 맨 앞 동기로 (PR-2.5 리뷰 r1) ([6b635e5](https://github.com/openmake/openmake_llm/commit/6b635e5a87c960897f97266ed8a662b5fef77ab7))
* **companion:** 휴지통 대상은 같은 폴더의 옛 번들만, Keychain 삭제 실패 OSStatus 로그 (PR-2.5 r2 D-175·D-176) ([8b0a29f](https://github.com/openmake/openmake_llm/commit/8b0a29fa322970b42b0bb7b94732e1c9e0dd9079))

## [1.141.0](https://github.com/openmake/openmake_llm/compare/v1.140.1...v1.141.0) (2026-11-19)


### ✨ 기능

* **companion:** OpenMake Code 로 넘어가는 다리 릴리스 — macOS 0.4.4 (PR-2.4) ([e28fc7e](https://github.com/openmake/openmake_llm/commit/e28fc7e4981049e6f211df0c1d3d0bef40d2be90))


### 🐛 버그 수정

* **companion:** 다리 교체 — FIFO 준비 실패·남은 .old·문구 원인 분리, 키 수신 검증 (PR-2.4 r1) ([58cc0ce](https://github.com/openmake/openmake_llm/commit/58cc0ce7133925808e30ca3b78b6c4c87c5ed401))

## [1.140.1](https://github.com/openmake/openmake_llm/compare/v1.140.0...v1.140.1) (2026-11-18)


### 🐛 버그 수정

* **cli:** 폴더별 기기 id·Chrome 종료 확인 후 잠금 해제 — 같은 기기 id 충돌 PR 3 ([b739f66](https://github.com/openmake/openmake_llm/commit/b739f661803bd4dabfc6d667e476ccbad1ccc31c))

## [1.140.0](https://github.com/openmake/openmake_llm/compare/v1.139.6...v1.140.0) (2026-11-18)


### ✨ 기능

* **api,web:** 데스크톱 매니페스트에 macos 블록(OpenMake-Code)을 더한다 — openmake_code PR-2.3 ([c22c976](https://github.com/openmake/openmake_llm/commit/c22c97602afe3b3f45f096fd439bbcfa487f2c32))
* **companion:** 헬퍼 지원 폴더 잠금으로 한 PC 한 헬퍼 보장 (device-id 충돌 PR 2) ([96000b8](https://github.com/openmake/openmake_llm/commit/96000b84d9990985465a8dcc7fdca6429754b0db))


### 🐛 버그 수정

* **companion:** 헬퍼 잠금으로 한 PC 한 헬퍼 보장 — 같은 기기 id 충돌 PR 2 ([0315ab6](https://github.com/openmake/openmake_llm/commit/0315ab6d21d51626f441429f2bb2aa9a3e307107))
* **companion:** 헬퍼 잠금을 런타임 정리 뒤 해제, 지원 폴더 실패도 instance_lock_failed (리뷰 r2) ([252915f](https://github.com/openmake/openmake_llm/commit/252915ff10e75d791696a90fbd21c888149ee8d8))
* **local-bridge:** 같은 기기 id 의 살아 있는 연결을 지키고 새 연결을 거절한다 — 기기 id 충돌 PR 1 ([8d87237](https://github.com/openmake/openmake_llm/commit/8d872374cdcea97b4fd660c1d8d46a562e2af3ed))
* **local-bridge:** 같은 기기 id 의 살아 있는 연결을 지키고 새 연결을 거절한다 (device-id-conflict PR 1) ([b4c41f3](https://github.com/openmake/openmake_llm/commit/b4c41f3d8550d6d30bcd69accd2fdde3c1d599ac))
* **local-bridge:** 생존 확인 대기 중 소켓도 키 폐기·계정 해제 대상으로 관리 (리뷰 r3) ([020074a](https://github.com/openmake/openmake_llm/commit/020074a0584907040b592b5c6cd20be24b04e6da))

## [1.139.6](https://github.com/openmake/openmake_llm/compare/v1.139.5...v1.139.6) (2026-11-18)


### 🐛 버그 수정

* **api:** 외부 스트리밍 채팅에 첫 청크·유휴 무응답 시한과 진단 로그를 둔다 ([ffdffd2](https://github.com/openmake/openmake_llm/commit/ffdffd2c975f108c0e1aea8ee753781b875f21df))
* **local-bridge:** 무시(.gitignore) 파일만 만든 격리 작업 폴더를 종료 정리 때 지우지 않는다 ([aabe233](https://github.com/openmake/openmake_llm/commit/aabe2336dc92c43b967062eb612493b03b3cf2e3))


### ♻️ 리팩터링

* **api:** 외부 스트림 시한·진단 로그를 external-stream-monitor 로 분리해 파일 크기 관문(600줄)을 맞춘다 ([a118ca2](https://github.com/openmake/openmake_llm/commit/a118ca262a3932636fef069e67c33f65363ae373))

## [1.139.5](https://github.com/openmake/openmake_llm/compare/v1.139.4...v1.139.5) (2026-11-18)


### 🐛 버그 수정

* **agent-task:** closeTask 는 만료 뒤 무효화, 취소 정리 중 주차 재개 claim 차단·조건부 cancelled 쓰기 ([98bcd54](https://github.com/openmake/openmake_llm/commit/98bcd54f551a6227ea90ad95a091bb57bac99dd0))
* **agent-task:** 승인 대기 슬롯 양보 플래그를 개발 환경에서도 기본 켬 — 로컬에서 재시도 카드가 대기열을 막던 원인 ([2f7bbf3](https://github.com/openmake/openmake_llm/commit/2f7bbf3e7a4e5dfafddb9a429d6b797b4fc4dac8))
* **agent-task:** 승인 대기 중 실행 슬롯 양보 — 재시도 카드가 대기열을 막지 않게 ([a918fe6](https://github.com/openmake/openmake_llm/commit/a918fe6c026fd5147c2063d3d5bb8c949790301d))
* **agent-task:** 이어받기 경계 전이는 전이 이벤트와 한 문장 — 이벤트 기록 실패 시 전이도 실패 ([081f7d5](https://github.com/openmake/openmake_llm/commit/081f7d5fe435db99b06610d7c34cc387bf7ec57b))
* **agent-task:** 이어받기 중 취소는 abort, closeTask 무효화 완료 뒤 취소 응답·재실행 ([c262d69](https://github.com/openmake/openmake_llm/commit/c262d6982bebbbff0d2d76292f4b5adb7ff3a2e1))
* **agent-task:** 이어받기는 마지막 취소·실패 전이 전 결정을 쓰지 않는다 — 무효화 실패 fail-closed 를 재시작 뒤에도 유지 ([47c153b](https://github.com/openmake/openmake_llm/commit/47c153b0b48e660bfe0a6134503a775dbb51344a))
* **agent-task:** 주차 has_decision 에 이어받기 경계 적용·미소비 거절 정리, 대기열에서 꺼낸 취소는 pending·queued 도 허용 ([ef7a22e](https://github.com/openmake/openmake_llm/commit/ef7a22edad242b44e0ee6811d07801eb0295f563))
* **agent-task:** 취소는 승인 무효화 뒤 cancelled 공개, 무효화 실패 시 이어받기 차단(fail-closed) ([641ccc4](https://github.com/openmake/openmake_llm/commit/641ccc44e276d417cca9238ed4d24b2cdbbb5b87))
* **api,web:** 기본 모델의 키가 꺼지면 서버가 판정해 자동으로 내리고, 켜면 저장한 모델로 돌아온다 ([888edd2](https://github.com/openmake/openmake_llm/commit/888edd250685265dc6a95d79e4a5c19baee5c927))
* **api,web:** 기본 모델의 키가 꺼지면 서버가 판정해 자동으로 답하고, 켜면 저장 모델로 돌아온다 ([5e2bf63](https://github.com/openmake/openmake_llm/commit/5e2bf63765233848e467418c34bbd5ab342dc582))
* **api:** hasa 슬롯 1, 딥리서치·웹검색 라우트 행위자 전달, 리랭킹 기한이 해석을 덮고 거절 메모에 키 지문 ([6b2bdde](https://github.com/openmake/openmake_llm/commit/6b2bdde46c2be294fdbac3d21847fd968581cceb))
* **api:** 계획기 web 실행기·fact_check·research_topic 이 행위자를 검색에 넘긴다 ([bad2150](https://github.com/openmake/openmake_llm/commit/bad21504fe8276e97692c7b0bc8ae0b43f5f0ace))
* **api:** 도구 선별·웹검색 리랭킹 임베딩을 text.embed 배정으로 해석 ([cef2b61](https://github.com/openmake/openmake_llm/commit/cef2b61dd1df883543e7992613b59ba7e4802111))
* **api:** 도구 선별·웹검색 리랭킹 임베딩을 text.embed 배정으로 해석 ([211e6cc](https://github.com/openmake/openmake_llm/commit/211e6ccdf3872d5cbb3a7cdc0067f07b234f4ef4))
* **api:** 로컬 이어가기 세그먼트가 앞 worktree 를 잇고, fork·재개 격리 안내를 실제 브랜치에 맞춘다 ([d29110a](https://github.com/openmake/openmake_llm/commit/d29110a980148c09bdeb1f52da41e308d5fdc93e))
* **api:** 로컬 이어가기 세그먼트가 앞 worktree 를 잇고, fork·재개 격리 안내를 실제 브랜치에 맞춘다 ([fc5efa6](https://github.com/openmake/openmake_llm/commit/fc5efa69e025742593f439274931380ad062b9d0))
* **api:** 재실행 마감이 복원된 누적 토큰을 싣고, D3 앞 행 조회 실패는 체인을 멈춘다 ([4ccaeaf](https://github.com/openmake/openmake_llm/commit/4ccaeaf1767e8a6bfa8ffc8513f73f013a41776f))
* **api:** 재실행 이어짐 마감이 running 을 거쳐 completed 로 간다(pending·queued 전이 거부 방지) ([cdd8ca6](https://github.com/openmake/openmake_llm/commit/cdd8ca659f190c2868e08e07c24caa64e4b4da2f))
* **web:** 기본 모델 넘기기를 기록한 사용자에 묶고, 로그아웃 때 selectedModel 을 자동으로 되돌린다 ([8f47949](https://github.com/openmake/openmake_llm/commit/8f47949be04525dab5f115e20d43a0992aadd811))
* **web:** 새 로그인이면 소유자 없는 구 버전 selectedModel 을 그 자리에서 버린다 ([72e2354](https://github.com/openmake/openmake_llm/commit/72e2354e2d8b7208120298810576d75e34fa5d09))

## [1.139.4](https://github.com/openmake/openmake_llm/compare/v1.139.3...v1.139.4) (2026-11-18)


### 🐛 버그 수정

* **api:** WS "자동" 모델이 커스텀 에이전트 배정 모델을 가리지 않게 한다 ([75e8c0d](https://github.com/openmake/openmake_llm/commit/75e8c0db239e549dccbe64d49ba68cc5ee77aa9d))

## [1.139.3](https://github.com/openmake/openmake_llm/compare/v1.139.2...v1.139.3) (2026-11-18)


### 🐛 버그 수정

* **api:** web-push 4.0.0(ESM 전용)으로 올리고 jest 로드를 shim 으로 맞춘다 ([fbf5298](https://github.com/openmake/openmake_llm/commit/fbf529899ec8d525d7d6f4f8215157851d560c6c)), closes [#1825](https://github.com/openmake/openmake_llm/issues/1825)
* **api:** web-push 4.0.0(ESM 전용)으로 올린다 ([#1825](https://github.com/openmake/openmake_llm/issues/1825) 대체) ([ce52983](https://github.com/openmake/openmake_llm/commit/ce52983669e410a4da6d15e6e99a8d5b496b5c5b))

## [1.139.2](https://github.com/openmake/openmake_llm/compare/v1.139.1...v1.139.2) (2026-11-16)


### 🔧 기타

* **release:** 1.139.2 — 앱 게시 릴리스 유도(macOS 0.4.3) ([6118d1c](https://github.com/openmake/openmake_llm/commit/6118d1c7d254e4e2742211ca951272b01d90814d))

## [1.139.1](https://github.com/openmake/openmake_llm/compare/v1.139.0...v1.139.1) (2026-11-16)


### 🐛 버그 수정

* **bridge:** 도구 프로파일의 홈 읽기를 허용 목록으로 바꾸고 exec 는 개인 폴더 읽기를 막는다 ([ced2fb6](https://github.com/openmake/openmake_llm/commit/ced2fb657057b82b411cea0a365c5322086c7771))
* **bridge:** 허용 항목·env 위치의 심링크는 hop 단위로 풀고 쓸 수 있는 자리의 고리는 따라가지 않는다 ([a8772f5](https://github.com/openmake/openmake_llm/commit/a8772f50e41b7307845f3fc300993cb82d333aaa))

## [1.139.0](https://github.com/openmake/openmake_llm/compare/v1.138.3...v1.139.0) (2026-11-16)


### ✨ 기능

* **agent-task:** 로컬 실행의 worktree 격리 상태를 작업에 기록한다 ([67c847a](https://github.com/openmake/openmake_llm/commit/67c847a0d2b9f012b3348dd1517914169b447029))
* **web:** Companion 앱 다운로드 화면을 추가한다 ([7b1a460](https://github.com/openmake/openmake_llm/commit/7b1a4609019e95c61afb6eb03e4a9b1d6a4372a7))
* **web:** Companion 앱 다운로드 화면을 추가한다 ([9d75c77](https://github.com/openmake/openmake_llm/commit/9d75c776dcea9ee31d55c85130b9733f0094a554))
* **web:** 작업 카드·상세에 격리 상태를 보인다 ([d862eb7](https://github.com/openmake/openmake_llm/commit/d862eb793d7a17b4da7fce48bc73b2bdd087d588))


### 🐛 버그 수정

* **agent-task:** 기기가 준 branch·worktreeRel 이 문자열일 때만 격리 상태로 남긴다 ([c0aa495](https://github.com/openmake/openmake_llm/commit/c0aa4954fd7517e82b6e1c0df571de84013e5c86))
* **bridge:** 브라우저 작업 중지·넘겨받기가 진행 중인 이동·대기를 바로 끊는다 ([b9a68a3](https://github.com/openmake/openmake_llm/commit/b9a68a37d57ef384dd15c232c65af5a4c5ba983e))
* **bridge:** 브라우저 작업 중지·넘겨받기가 진행 중인 이동·대기를 바로 끊는다 (앱 0.4.2) ([ad296f4](https://github.com/openmake/openmake_llm/commit/ad296f40a875abc2b6d5d342e9b8412835aebd8d))
* **bridge:** 사이트 정책 호스트 패턴을 정규식 없이 선형으로 판정한다 ([3f9fe49](https://github.com/openmake/openmake_llm/commit/3f9fe49adc6d711bb0868db28193c052af67f68b))
* **bridge:** 사이트 정책 호스트 패턴을 정규식 없이 선형으로 판정한다 ([e226e0f](https://github.com/openmake/openmake_llm/commit/e226e0ff45fd1a9da25ee90407e15cacc76458b8))
* **chat:** 꺼진 외부 키와 작업 실패 사유를 구분해 알린다 ([5ff0fa8](https://github.com/openmake/openmake_llm/commit/5ff0fa800abd43f0dfd39b5b4ba501215586d982))
* **ci:** agent-task-isolation 타입 파일을 feature-checks 웹 검사에 대응한다 ([6cacd58](https://github.com/openmake/openmake_llm/commit/6cacd589e04cabf7ffa840290193441755b59087))
* **ci:** desktop-update 타입 파일을 feature-checks 웹 검사에 대응한다 ([254b27e](https://github.com/openmake/openmake_llm/commit/254b27e06dcaaff0c9faa06ec47fccdb8352801a))
* **contracts:** reason 설명을 한 블록으로 합치고 worktreeRel 기준을 실행 폴더로 고친다 ([9953e2a](https://github.com/openmake/openmake_llm/commit/9953e2a735d1691cc488a54210d7f3decc199823))
* **contracts:** 격리 상태 enum 에 고유 이름을 붙여 iOS 앱의 SwiftUI State 와 겹치지 않게 한다 ([e1354c7](https://github.com/openmake/openmake_llm/commit/e1354c72d157a577dfd3d39d18385bdca0df4f14))
* **local-bridge:** 격리 중인 작업의 브라우저 다운로드·스크린샷·업로드를 작업 폴더 기준으로 한다 ([393f43d](https://github.com/openmake/openmake_llm/commit/393f43d266efaa5aa2efe185dff9d63888e7a9c4))
* **local-bridge:** 격리 중인 작업의 브라우저 다운로드·스크린샷·업로드를 작업 폴더 기준으로 한다 ([8e036a9](https://github.com/openmake/openmake_llm/commit/8e036a94ac535316165ab4926aacd799b41988a5))
* **web:** 앱 다운로드 화면의 재조회 실패·복사 라벨·좁은 폭 배치를 다듬는다 ([198e2a5](https://github.com/openmake/openmake_llm/commit/198e2a58bdd06278096e6f2d97f66bc8bd880f3d))
* **web:** 종료 재조회가 겹치면 나중에 시작한 조회만 병합하고 격리 뱃지 줄바꿈을 고친다 ([9c1e510](https://github.com/openmake/openmake_llm/commit/9c1e5100811d15f2f1b6aa823d89883fa380d066))

## [1.138.3](https://github.com/openmake/openmake_llm/compare/v1.138.2...v1.138.3) (2026-11-16)


### 🐛 버그 수정

* **agent-task:** 편집 후 문법 검사가 기기 출력 상한으로 끊긴 결과를 오류로 보지 않는다 ([1833e65](https://github.com/openmake/openmake_llm/commit/1833e65984e589cd9cb97e1746d761e337b9c9ff))
* **bridge:** exec 시간 초과·출력 상한 때 결과에 중단 사유를 붙인다 ([0cbb419](https://github.com/openmake/openmake_llm/commit/0cbb419e66a082d732f3e2a60008a5b1783cee6c))

## [1.138.2](https://github.com/openmake/openmake_llm/compare/v1.138.1...v1.138.2) (2026-11-16)


### 🔧 기타

* **release:** 1.138.2 — [#1815](https://github.com/openmake/openmake_llm/issues/1815) 릴리스 유도 ([180ffe6](https://github.com/openmake/openmake_llm/commit/180ffe67ac0c497c4edf455b2436000c9f4a64df))

## [1.138.1](https://github.com/openmake/openmake_llm/compare/v1.138.0...v1.138.1) (2026-11-15)


### 🐛 버그 수정

* **api:** 데스크톱 설치 파일 내려받기 — 점 폴더 404·JSON content-type ([8729ffb](https://github.com/openmake/openmake_llm/commit/8729ffbc34bf471d38aba0fac62d5be356f716e1))
* **api:** 데스크톱 설치 파일 내려받기 — 점 폴더 404·JSON content-type·오류 상태 코드 ([d6c6ac8](https://github.com/openmake/openmake_llm/commit/d6c6ac8e875deeebd626f6173f663675227e2610))
* **api:** 파일 내려받기 오류 응답 — send 상태 코드 유지·파일 헤더 제거 ([06282ab](https://github.com/openmake/openmake_llm/commit/06282ab7e0db1d6edb37098e63dd0587a4bb754e))

## [1.138.0](https://github.com/openmake/openmake_llm/compare/v1.137.0...v1.138.0) (2026-11-15)


### 🔧 기타

* **release:** 1.138.0 — [#1805](https://github.com/openmake/openmake_llm/issues/1805)·[#1807](https://github.com/openmake/openmake_llm/issues/1807) 릴리스 유도 ([8a3573d](https://github.com/openmake/openmake_llm/commit/8a3573d88e0cb020bf4cbe871d5618fc88aba1f6))

## [1.137.0](https://github.com/openmake/openmake_llm/compare/v1.136.2...v1.137.0) (2026-11-15)


### ✨ 기능

* **desktop-native:** 앱이 Rust 헬퍼(omk-helper)를 쓴다 — 0.4.0 ([3fdb084](https://github.com/openmake/openmake_llm/commit/3fdb084463602c8df3c1e268c08bfe62c15e0f50))


### 🐛 버그 수정

* **bridge:** code_nav 예산을 관문 제한의 4/5 이하로 묶는다 ([1834fb4](https://github.com/openmake/openmake_llm/commit/1834fb49dee667e2234fc696d6366e8cde5f110c))
* **bridge:** exec command 가 없으면 확인 창 앞에서 거절한다 ([9e0e737](https://github.com/openmake/openmake_llm/commit/9e0e73754683c6f7d148be4022a953274f12a147))
* **bridge:** Rust exec 를 끊을 때 프로세스 그룹째 끝낸다 ([44064bd](https://github.com/openmake/openmake_llm/commit/44064bd7b2065d0b639fc4d537f037beb6b6272b))
* **bridge:** 자식 띄우기를 프로세스 전역 자물쇠로 하나씩 지나게 한다 ([d18658c](https://github.com/openmake/openmake_llm/commit/d18658c215d651cf948c469213658d813917f62d))
* **bridge:** 코어 소형 수정 묶음 — exec 명령 누락 거절·시간 초과 때 프로세스 그룹 정리·code_nav 예산 ([4326b76](https://github.com/openmake/openmake_llm/commit/4326b762ddead652ba3a75f787c2044bc437bce2))
* **ci:** Jest 가 관련 테스트를 못 찾는 packages 소스는 매니페스트 고정 매핑 테스트로 돈다 ([0aa788a](https://github.com/openmake/openmake_llm/commit/0aa788a2a9be7066844e01000775d38a55f6bf17))
* **desktop-native:** 업데이트 때 API key 를 새 버전에 넘겨 Keychain 창을 다시 띄우지 않는다 ([6be0f01](https://github.com/openmake/openmake_llm/commit/6be0f01ea2e591fd4fb4b810e763523cf83f2c5d))
* **desktop-native:** 키체인 저장 실패 때 캐시를 되돌리고, FIFO 경로는 환경으로 넘긴다 ([abae232](https://github.com/openmake/openmake_llm/commit/abae232bdcfa982cee0b2f44a8339c18d93337dc))
* **llm:** 로컬 주소 호출의 게이트웨이 Router 재시도를 끈다 ([a7abadb](https://github.com/openmake/openmake_llm/commit/a7abadb89d76f73c3dcffd8b824970cb565b7559))
* **orchestrator:** 작업 실패 이벤트에 실패 종류(reason)·외부 대상(provider)을 싣는다 ([f1acceb](https://github.com/openmake/openmake_llm/commit/f1accebf94f67db8caf7588cd31ea3f721931ec4))
* **providers:** 외부 직결 채팅·구독 OAuth 채팅의 SDK 재시도를 끈다 ([ff3b0a0](https://github.com/openmake/openmake_llm/commit/ff3b0a0adcebba0bd6ec80021e912f62511dced3))
* **web:** 실패 문구 조회가 프로토타입 키를 무시하고, 잘린 문구는 title 로 전체를 보여 준다 ([756c2f5](https://github.com/openmake/openmake_llm/commit/756c2f502eadf69b13dd7cde5b059eecf273c201))
* **web:** 작업 카드에 실패 사유를 사용자 언어로, 실행 중 경과 시간을 보여 준다 ([2201f14](https://github.com/openmake/openmake_llm/commit/2201f149602e4b2b88c10e6bb5adc51525492f4c))

## [1.136.2](https://github.com/openmake/openmake_llm/compare/v1.136.1...v1.136.2) (2026-11-15)


### 🔧 기타

* **release:** 1.136.2 — 앱 게시 릴리스 유도(macOS 0.3.9·Windows 0.1.9) ([f0369bc](https://github.com/openmake/openmake_llm/commit/f0369bc0b699195b0ccec167b991d201aca4242b))

## [1.136.1](https://github.com/openmake/openmake_llm/compare/v1.136.0...v1.136.1) (2026-11-15)


### 🐛 버그 수정

* **agent-task:** grep_code 정규식 방언을 공통 문법으로 안내하고 구문 오류에 엔진별 힌트를 붙인다 ([c54098a](https://github.com/openmake/openmake_llm/commit/c54098ac31cc2c6490eac0c5d6c96c6c2fda2247))
* **agent-task:** 반복 가드 차단 판별을 차단 문구의 고정 구절로 좁히고 공통 문법 안내에서 \d 를 뺀다 ([3f4af3d](https://github.com/openmake/openmake_llm/commit/3f4af3d1259053a231a287caed07baa71459b0dd))
* **agent-task:** 인자를 바꿔도 같은 오류로 연속 실패하는 도구 호출을 안내·차단한다 ([cf7cc8c](https://github.com/openmake/openmake_llm/commit/cf7cc8c37d020abdd4f4e2c59231ad661088444d))
* **local-bridge-core:** code_nav 깊은 정규식의 스택 초과를 Rust 와 같은 문구로 답한다 ([ee6bb1c](https://github.com/openmake/openmake_llm/commit/ee6bb1c4a4868afa86aafd8ca76e94d4f1e913e4))
* **local-bridge-core:** code_nav 깊은 정규식의 스택 초과를 Rust 와 같은 문구로 답한다 ([4b0c03b](https://github.com/openmake/openmake_llm/commit/4b0c03b83fd72ba71e90fcc7340beb2537f264be))

## [1.136.0](https://github.com/openmake/openmake_llm/compare/v1.135.0...v1.136.0) (2026-11-15)


### ✨ 기능

* **openmake-code:** PR-1.7 omk-helper — Rust 헬퍼 실행 파일(Node 헬퍼와 같은 stdio 계약) ([9d39f8a](https://github.com/openmake/openmake_llm/commit/9d39f8a304dec03f1186f7a25cf56b1c1c7cb57d))

> 참고: 이 릴리스 뒤 dev 에 머지된 [#1795](https://github.com/openmake/openmake_llm/pull/1795)(앱 버전 올림 — macOS 0.3.9·Windows 0.1.9, 코어 동봉 갱신)는 커밋이 chore 뿐이라 release-please 가 릴리스 PR 을 만들지 않아 1.136.2 로 배포한다.

## [1.135.0](https://github.com/openmake/openmake_llm/compare/v1.134.3...v1.135.0) (2026-11-14)


### ✨ 기능

* **providers:** Google 직접 provider 사고 요약 요청 조립·스트림 가르개 추가 ([cca620e](https://github.com/openmake/openmake_llm/commit/cca620e051081f4c6d955db17722ca4f37cbd069))


### 🐛 버그 수정

* **pipeline:** 데스크톱 게시 건너뜀 판정을 스크립트 경로·설치 커밋 VERSION 과 묶는다 ([be02a88](https://github.com/openmake/openmake_llm/commit/be02a88a055fe998effca94a3dd2e65cf14999de))
* **pipeline:** 릴리스가 만들어지지 않는 데스크톱 버전은 대기 대신 건너뛴다 ([f3b37a9](https://github.com/openmake/openmake_llm/commit/f3b37a90f1d1a443b332a43945945bfe78041697))
* **providers:** Google 직접 provider 에서 Thinking 을 켜면 사고 요약을 요청하고 생각 과정으로 가른다 ([dab6886](https://github.com/openmake/openmake_llm/commit/dab6886c05f85ba9696a07eee63330d7fad17c7b))

## [1.134.3](https://github.com/openmake/openmake_llm/compare/v1.134.2...v1.134.3) (2026-11-14)


### 🐛 버그 수정

* **openmake-code:** code_nav 정규식 엔진 regress 사본 — 역추적 결함 2건·실행 한도(PR-1.7 선행) ([9a9bd6a](https://github.com/openmake/openmake_llm/commit/9a9bd6a4ba55bc6577edae5819ebe64287bce7d6))
* **openmake-code:** 긴 줄에서는 중단 콜백을 더 자주 묻는다 — 예산 시각에 칸을 돌려준다 ([1bf379f](https://github.com/openmake/openmake_llm/commit/1bf379fe52f8d4fdef705ee78d6ddb070347b36c))

## [1.134.2](https://github.com/openmake/openmake_llm/compare/v1.134.1...v1.134.2) (2026-11-14)


### 🐛 버그 수정

* **artifact-exec:** 코드 실행 출력을 스트림마다 이어 디코드한다(UTF-8 청크 경계 깨짐) ([42c5fc0](https://github.com/openmake/openmake_llm/commit/42c5fc0e20f6cc21c5502177dfc8ac5666fa6fbc))
* **local-bridge:** 다운로드 대기 자리가 보통 파일·링크 수 1 일 때만 옮기고 옮긴 뒤 같은 파일인지 확인한다 ([8e5bf90](https://github.com/openmake/openmake_llm/commit/8e5bf9043b2aef4289541a904691eaad43aad58d))
* **local-bridge:** 다운로드 폴더가 다른 작업도 함께 돌리고 만드는 중인 탭도 탭 상한에 센다 ([2262557](https://github.com/openmake/openmake_llm/commit/226255710d62db1d663a0674905e14de16a2734b))
* **local-bridge:** 다운로드를 시작한 탭(또는 그 탭이 연 창)의 작업이 준 저장 함수로만 옮긴다 ([bb84453](https://github.com/openmake/openmake_llm/commit/bb84453ee9a92a7238cbbf1fd49dfabb83884621))
* **mcp-runtime:** stdio 자식 stderr 꼬리를 이어 디코드한다(UTF-8 청크 경계 깨짐) ([25e6420](https://github.com/openmake/openmake_llm/commit/25e6420a9d123e56b68d208a34e40982bc028336))
* **openmake-code:** 다운로드 귀속·작업별 저장 함수를 TS 와 맞춘다 ([01626aa](https://github.com/openmake/openmake_llm/commit/01626aa76b67be6f618a8744cb6aef6539ae117b))
* **openmake-code:** 다운로드 대기 자리 검사를 TS 와 맞춘다 ([6843985](https://github.com/openmake/openmake_llm/commit/68439855305988775b7e0e9975a91e2900ee8d74))
* **openmake-code:** 폴더 조건을 없애고 자리 대기를 도착 순으로, 만드는 중인 탭도 탭 상한에 센다 ([a739f22](https://github.com/openmake/openmake_llm/commit/a739f22d385b2cd92653d4d0114b5b39978dc8a8))
* **providers:** 외부 호환 어댑터가 delta.reasoning_content 도 thinking 으로 읽는다 ([5ffa5c4](https://github.com/openmake/openmake_llm/commit/5ffa5c42d84f9ebadf1019ac600be95670714872))
* **report:** 변환 컨테이너 stderr 를 이어 디코드한다(UTF-8 청크 경계 깨짐) ([18da663](https://github.com/openmake/openmake_llm/commit/18da663258c457617ec37f568a97b7b371f2167e))
* **task-sandbox:** egress 프록시 docker CLI 출력을 이어 디코드하고 상한을 누적으로 적용한다 ([9d18a79](https://github.com/openmake/openmake_llm/commit/9d18a79eccd8c30b239da5215e6f5a7dd0c4d9b0))

## [1.134.1](https://github.com/openmake/openmake_llm/compare/v1.134.0...v1.134.1) (2026-11-14)


### 🐛 버그 수정

* **openmake-code:** CDP 쓰기 끝이 깨지면 연결을 닫힌 것으로 본다(PR-1.6b 리뷰 L2) ([eca247c](https://github.com/openmake/openmake_llm/commit/eca247ca3ef9cb8ee4a196d69c66f71202337fb4))

## [1.134.0](https://github.com/openmake/openmake_llm/compare/v1.133.4...v1.134.0) (2026-11-14)


### ✨ 기능

* **openmake-code:** 브라우저 다운로드 저장(browser::download_place, PR-1.6a) ([eaf94ab](https://github.com/openmake/openmake_llm/commit/eaf94ab6990501391ba57f912d7590f42714a47c))
* **openmake-code:** 브라우저 모듈 뼈대 — url 의존, browser- suite 러너, 워크플로 경로(PR-1.6a) ([30ed0c9](https://github.com/openmake/openmake_llm/commit/30ed0c97e25b6a8801271c6596e292202f10bedf))
* **openmake-code:** 브라우저 사이트 정책 판정(browser::site_policy, PR-1.6a) ([76a4283](https://github.com/openmake/openmake_llm/commit/76a428324621435910d0f4d72d3a0a50e1039d65))
* **openmake-code:** 브라우저 상수·JS 값 변환(browser::constants·js_value, PR-1.6a) ([42be47f](https://github.com/openmake/openmake_llm/commit/42be47f6a2b5d70bbee89f5bdb5c11c20c7d870f))
* **openmake-code:** 브라우저 업로드 파일 검사(browser::upload_files, PR-1.6a) ([4a50784](https://github.com/openmake/openmake_llm/commit/4a50784a5363e79516fd272115df329a122db484))
* **openmake-code:** 브라우저 요청 도우미(browser::defs, PR-1.6a) ([6c1a97c](https://github.com/openmake/openmake_llm/commit/6c1a97c98898ba412d3ebbe2d82d38e0e2a9d3b5))
* **openmake-code:** 브라우저 정책 차단 표식(browser::policy_block, PR-1.6a) ([9177afd](https://github.com/openmake/openmake_llm/commit/9177afd360c23e7f118527aa6b74d863fb13e37d))
* **openmake-code:** 브라우저 제어 흐름과 순서 있는 결과 객체(browser::flow·result, PR-1.6a) ([8cc8f47](https://github.com/openmake/openmake_llm/commit/8cc8f4718358616a1c3e6ad4b37a6c318e3b04f7))


### 🐛 버그 수정

* **openmake-code:** 다운로드 대기 파일이 심링크면 대상 파일을 링크(PR-1.6a 리뷰 L1) ([ec100ca](https://github.com/openmake/openmake_llm/commit/ec100cacc010c99ea1a9365290d5e4ec9ada920f))
* **openmake-code:** 브라우저 흐름 repeat 횟수를 BROWSER_REPEAT_MAX 로 상한(PR-1.6a 리뷰 L3) ([9142623](https://github.com/openmake/openmake_llm/commit/9142623da25b90471c31a727dba6d7491835b193))


### ♻️ 리팩터링

* **openmake-code:** NO_HOST·exists 를 tool_env 한 곳으로(PR-1.4 리뷰 N1) ([78b0973](https://github.com/openmake/openmake_llm/commit/78b097377e9f79af51abeee1af2e8a318f22c8d5))

## [1.133.4](https://github.com/openmake/openmake_llm/compare/v1.133.3...v1.133.4) (2026-11-14)


### 🐛 버그 수정

* **local-bridge-core:** code_nav 시작 경로가 심링크면 대상 이름으로도 민감 파일 판정 — TS·Rust 같은 규칙(설계 D-10) ([b3842aa](https://github.com/openmake/openmake_llm/commit/b3842aaf837323c1e3b31fc04e3836ba42c817d3))
* **local-bridge-core:** exec PATH 는 절대경로 항목만 — TS·Rust 같은 규칙(설계 D-5) ([c555c23](https://github.com/openmake/openmake_llm/commit/c555c23ec000b1a76fbd512576ffd4a92a02c6bc))
* **local-bridge-core:** mise bin-paths 를 도구 프로파일 안에서 — TS·Rust 같은 규칙(설계 D-6) ([e9c1ae3](https://github.com/openmake/openmake_llm/commit/e9c1ae37b38d05bca0b437a450f03737ed27c6ff))
* **local-bridge-core:** mise bin-paths 한 줄 안의 `:` 도 나눠 항목마다 절대경로만 남긴다(설계 D-5 보완) ([dc5afb0](https://github.com/openmake/openmake_llm/commit/dc5afb04958def6c92784c42a32a0c7699bbf8eb))
* **local-bridge-core:** PATH 조회 자식(로그인 셸·mise)의 stderr 를 버린다(설계 D-6 보완) ([af9ce98](https://github.com/openmake/openmake_llm/commit/af9ce983883ea5349ca3ee1c9a616d7ebfc3b1a3))
* **local-bridge-core:** sandbox-exec 71 은 "실행 파일을 띄우지 못함" 으로 거절 — TS·Rust 같은 글자(설계 D-8) ([0ac785f](https://github.com/openmake/openmake_llm/commit/0ac785f4601272331d970daf450df693a8f662ae))
* **local-bridge-core:** 거른 자식 PATH 가 비면 FALLBACK_CHILD_PATH(/usr/bin:/bin) — 빈 PATH 는 현재 폴더다(설계 D-14 보완) ([6a902b8](https://github.com/openmake/openmake_llm/commit/6a902b839100c2d36feae2b4710979bdd6f72bd7))
* **local-bridge-core:** 도구 프로파일만 자격 파일 읽기를 막기 — TOOL_SECRET_SUBPATHS, TS·Rust 같은 글자(설계 D-7) ([9c008fb](https://github.com/openmake/openmake_llm/commit/9c008fbce79542cda451f3db09cddfea1026b763))
* **local-bridge-core:** 로그인 셸 PATH 조회를 홈에서 띄우기 — TS·Rust 같은 규칙(설계 D-13) ([179c9d3](https://github.com/openmake/openmake_llm/commit/179c9d34f932799dadda47adcc159151ab0b25f8))
* **local-bridge-core:** 진단 대상은 연결 폴더의 엄격한 하위만 — TS·Rust 같은 규칙(설계 D-9) ([6fddb05](https://github.com/openmake/openmake_llm/commit/6fddb052c723dc29bebf09b6555fca917918159e))
* **local-bridge-core:** 코어가 자식에게 넘기는 PATH 는 어디서 왔든 절대경로 항목만 — git 자식·도구 PATH 폴백·로그인 셸 조회(설계 D-14) ([0b67513](https://github.com/openmake/openmake_llm/commit/0b67513d0be6418adffcdecc890c32941ac72c57))

## [1.133.3](https://github.com/openmake/openmake_llm/compare/v1.133.2...v1.133.3) (2026-11-14)


### 🐛 버그 수정

* **local-bridge-core:** Preferences 임시 파일을 0600 으로 — rename 뒤 권한이 넓어지지 않게 ([f41ffbc](https://github.com/openmake/openmake_llm/commit/f41ffbc07737f2f47cd902d75a66da2de1142a56))
* **local-bridge-core:** 브라우저 다운로드 기본값도 대기 폴더로 + 설정 실패면 실행하지 않기 ([10397c9](https://github.com/openmake/openmake_llm/commit/10397c94bb2d979b4632a33a451833d15958055a))
* **local-bridge-core:** 전용 Chrome 을 Default 프로필로 띄우기 + Preferences 를 임시 파일·rename 으로 ([5fff50b](https://github.com/openmake/openmake_llm/commit/5fff50bbe4f2f1b60596fd95db053f549606d4a9))

## [1.133.2](https://github.com/openmake/openmake_llm/compare/v1.133.1...v1.133.2) (2026-11-14)


### 🐛 버그 수정

* **local-bridge-core:** 3차 리뷰 R1~R5 — 비ASCII 첫 이름·루트 HEAD·gitfile 해석·읽기 상한 ([02b1542](https://github.com/openmake/openmake_llm/commit/02b15425dfa2d216736b048fc875d292c5f1df95))
* **local-bridge-core:** 4차 리뷰 S1·S2 — git 가드를 구조 기준 불변식으로(D-11) ([cda7767](https://github.com/openmake/openmake_llm/commit/cda7767cf411b6166931b0cd0b1347b7176b5e1d))
* **local-bridge-core:** 5차 리뷰 T1 — 파일 kind 는 HEAD 항목의 유무를 바꾸지 못한다(D-11 규칙 3) ([dd219e5](https://github.com/openmake/openmake_llm/commit/dd219e512f0570d554bc87de2552d9d23f41bd9f))
* **local-bridge-core:** 6차 리뷰 U1 — 폴더째 지우기로도 HEAD 항목의 유무를 바꾸지 못한다(D-11 규칙 3) ([721045c](https://github.com/openmake/openmake_llm/commit/721045c6ff91f4e0d2f5ca1eaff137cf810877db))
* **local-bridge-core:** commondir 쓰기 금지, folder 로 고른 중첩 레포의 worktree 격리 복구 ([048e567](https://github.com/openmake/openmake_llm/commit/048e567d5f5ef2e8d9fbaf05be93a170c549e255))
* **local-bridge-core:** 리뷰 F1~F8 — 프로파일 인라인, 탐지 실패에도 .git 보호, 대소문자·config.worktree·omk-base ([a11d362](https://github.com/openmake/openmake_llm/commit/a11d3624aab88e20274b3474b320fb2821804309))
* **local-bridge-core:** 재리뷰 N1~N3 — 루트 .git 이름 가드, 폴더 안 gitfile·심링크 대상 보호, git 메타는 일반 파일만 읽기 ([080da21](https://github.com/openmake/openmake_llm/commit/080da21da5227d032f2fb679b01d7269e4b4f8f9))
* **omk-bridge-core:** 3차 리뷰 R1~R5 — TS 와 같은 규칙·같은 글자 ([8ae8cc5](https://github.com/openmake/openmake_llm/commit/8ae8cc58cf6a453255daf6c24d80c3c061cd6082))
* **omk-bridge-core:** 4차 리뷰 S1·S2 — TS 와 같은 규칙·같은 글자(D-11) ([52d363c](https://github.com/openmake/openmake_llm/commit/52d363ccf62a81c94ed33a7ea977882959f5f8f3))
* **omk-bridge-core:** 5차 리뷰 T1 — TS 와 같은 규칙·같은 글자(D-11 규칙 3) ([15a9a3c](https://github.com/openmake/openmake_llm/commit/15a9a3cde0223be5489d74858010bacf41da0c4f))
* **omk-bridge-core:** 6차 리뷰 U1 — TS 와 같은 규칙·같은 글자(D-11 규칙 3) ([45fa2b1](https://github.com/openmake/openmake_llm/commit/45fa2b18a4686356968d842ecfb9f99ea9d13961))
* **omk-bridge-core:** commondir 쓰기 금지, folder 로 고른 중첩 레포의 worktree 격리 복구 — TS 와 같다 ([1507ebe](https://github.com/openmake/openmake_llm/commit/1507ebeda4da2a63eb4caf67e99a76b7b9125235))
* **omk-bridge-core:** 리뷰 F1~F8 — TS a11d3624a 와 같은 규칙·같은 글자 ([ff56546](https://github.com/openmake/openmake_llm/commit/ff56546f5e389d5d313a4755690347bdddf112b4))
* **omk-bridge-core:** 재리뷰 N1~N3 — TS 와 같은 규칙·같은 글자 ([1ccb190](https://github.com/openmake/openmake_llm/commit/1ccb19082e88635af9c2b95baf834ce83e35771c))

## [1.133.1](https://github.com/openmake/openmake_llm/compare/v1.133.0...v1.133.1) (2026-11-13)


### 🐛 버그 수정

* **pipeline:** promote 가 병합 상태 계산 지연 때 다시 확인한다 ([2c71d6c](https://github.com/openmake/openmake_llm/commit/2c71d6c0bb165c48f0d3f55fb96476f55c9eb094))
* **pipeline:** 건너뛸 실행을 승격·자동 머지 동시성 그룹에서 뺀다 ([2498f08](https://github.com/openmake/openmake_llm/commit/2498f08762d273fd5ba5ff8ae0b8f6fa12f21af9))

## [1.133.0](https://github.com/openmake/openmake_llm/compare/v1.132.0...v1.133.0) (2026-11-13)


### ✨ 기능

* **openmake-code:** code_nav(grep·files)와 전용 관문 ([e59cc1b](https://github.com/openmake/openmake_llm/commit/e59cc1b80d89816a8e65969d9e0c95715695f229))
* **openmake-code:** grep 패턴을 regress UCS-2 판정으로 — 보충 문자 풀어 쓰기 ([7f021cc](https://github.com/openmake/openmake_llm/commit/7f021ccd5524ba6d005e6dcf912bc721428e8ea7))
* **openmake-code:** lsp_diagnostics — tsc·py_compile 진단을 샌드박스 안에서 ([60d108e](https://github.com/openmake/openmake_llm/commit/60d108eba48d1972576ce723d559025de816c1d8))
* **openmake-code:** Rust 브리지 코어 읽기 전용 도구 — code_nav·lsp_diagnostics·test_runner, capabilities 12종 (PR-1.4) ([8e3dfad](https://github.com/openmake/openmake_llm/commit/8e3dfadd312065a8621f6d5985c330414c61d537))
* **openmake-code:** test_runner 탐지와 capabilities 12종 ([ade72ac](https://github.com/openmake/openmake_llm/commit/ade72acf6582eec75113c2c162c94e8e265e2440))
* **openmake-code:** 글롭 판정을 정규식 없이 UTF-16 단위 표로 ([8aa2aa0](https://github.com/openmake/openmake_llm/commit/8aa2aa03eeb1f245f760660bfeea37217d4f62cb))
* **openmake-code:** 도구 자식 조립 tool_env — exec 와 같은 샌드박스·환경 허용 목록 ([6f886be](https://github.com/openmake/openmake_llm/commit/6f886be6e83d46ff8d85c9c8f5a341e6b7912e18))
* **openmake-code:** 요청 pattern·glob·ignoreCase·maxResults·paths 와 결과 codeNav·diagnostics 필드 ([5221db7](https://github.com/openmake/openmake_llm/commit/5221db71f7e49a18be028ae3df82ef1a73a9a085))
* **openmake-code:** 읽기 전용 도구 모듈 뼈대와 적합성 러너 suite 4개(미구현) ([f01d744](https://github.com/openmake/openmake_llm/commit/f01d744f7d9cde4a67b37759365c7a2267943c5b))
* **openmake-code:** 읽기 전용 도구 상수·path extname/basename·UTF-16 정렬·관문 허가 수 ([b13e8f5](https://github.com/openmake/openmake_llm/commit/b13e8f5d95557f080246ddfee9bc6474d7e925b3))


### 🐛 버그 수정

* **bridge:** worktree 경로를 realpath 스코프로 검사해 심링크로 연결 폴더 밖에 만들거나 지우지 않게 한다 ([b9c54cd](https://github.com/openmake/openmake_llm/commit/b9c54cd0b75ae729a3b72306de2cea9138a53c74))
* **local-bridge-core:** pytest 탐지가 사용자 site 의 pytest 를 찾게 ([336bf6a](https://github.com/openmake/openmake_llm/commit/336bf6a3d5879d08091040894a61f92133b3a53e))
* **local-bridge-core:** test_runner·lsp_diagnostics 자식을 exec 샌드박스 안에서 띄운다 ([c0903c1](https://github.com/openmake/openmake_llm/commit/c0903c176e436c037e93c9b02f1f21c3b08efef8))
* **local-bridge-core:** 감싼 도구 자식에서 sandbox-exec 자체 실패를 거절로 ([f2d05ef](https://github.com/openmake/openmake_llm/commit/f2d05ef5ce49788278e74e18676f3f0e81ac96e5))
* **openmake-code:** py_compile 줄 번호는 첫 `line N` 만 — 넘치면 1 ([effca40](https://github.com/openmake/openmake_llm/commit/effca406911a94862650cf17d2a9e3aaac8d3eac))
* **openmake-code:** 감싼 도구 자식의 sandbox-exec 자체 실패를 거절로, PATH 찾기는 절대경로만 ([5665069](https://github.com/openmake/openmake_llm/commit/5665069ebd10e19fb6ade5155443e9b66470c456))
* **openmake-code:** 프로파일 없음을 python3 찾기보다 먼저 거절 ([cafd5fc](https://github.com/openmake/openmake_llm/commit/cafd5fc4cad9b50e4cab3fcd7a9752301ae4999c))


### ♻️ 리팩터링

* **openmake-code:** 도구 결과 형을 tool_output.rs 로 — msg.rs 600줄 이하 ([51cab7c](https://github.com/openmake/openmake_llm/commit/51cab7c057558f3782caff277b3e8e2691e3e829))
* **openmake-code:** 도구 결과를 상자 하나(ToolOutput)로 — 연결 이벤트 크기 유지 ([def74ed](https://github.com/openmake/openmake_llm/commit/def74ed273b59e6a278e0c7a58dbce90e5cda6e7))

## [1.132.0](https://github.com/openmake/openmake_llm/compare/v1.131.0...v1.132.0) (2026-11-13)


### ✨ 기능

* **openmake-code:** bridge_notice 검증(conn-notice 초록) ([8e7b22c](https://github.com/openmake/openmake_llm/commit/8e7b22c24438367899e98896934e2120dd5c1ace))
* **openmake-code:** deviceId — Node 동기 realpath 이식·base id(conn-device-id 초록) ([1ddd680](https://github.com/openmake/openmake_llm/commit/1ddd6805edca4ecd501c78d987e4ee94ad82bb07))
* **openmake-code:** exec 3단 방어·일괄 승인·prepare 를 코어에 (PR-1.3 단계 8) ([fa390e9](https://github.com/openmake/openmake_llm/commit/fa390e927410b64fdb49c7c709e8995a71d9ccd1))
* **openmake-code:** exec_path — PATH 병합(순수)·로그인 셸·mise 탐지 (PR-1.3 단계 6) ([f44b5a0](https://github.com/openmake/openmake_llm/commit/f44b5a04b2fc49538e3489eb33bd736d83365f9a))
* **openmake-code:** exec·worktree 이식 뼈대 — tokio process·io-util, 모듈 6개, 러너에 suite 3개 (PR-1.3 단계 2) ([98369fa](https://github.com/openmake/openmake_llm/commit/98369fa384409c868fb8ec6c537b341b59c4dcd8))
* **openmake-code:** JS trim·UTF-16 절단과 재연결 대기 계산(conn-reconnect-delay·conn-notice/trim 초록) ([ba12ab7](https://github.com/openmake/openmake_llm/commit/ba12ab7056bfaff295ebf8c2d4722c47f5a673c7))
* **openmake-code:** msg — command·op 필드와 JS 표기, exec·worktree 결과 필드 (PR-1.3 단계 5) ([8ad9989](https://github.com/openmake/openmake_llm/commit/8ad99890381d4b6ad502d044d31f9b95edb30ba4))
* **openmake-code:** Node Buffer.from(s, 'base64') 와 같은 관대한 base64 해석 ([9d92262](https://github.com/openmake/openmake_llm/commit/9d922625fa66c52fd8d0f99811baa631c76d4b25))
* **openmake-code:** node_path 에 Node path.posix 의 resolve·dirname·relative 를 더한다 ([22f6d2e](https://github.com/openmake/openmake_llm/commit/22f6d2e92186e094807da6cbf3a2efab439fd126))
* **openmake-code:** omk-bridge-conn 크레이트 뼈대와 연결 fixture 러너(빨강) ([351b4b5](https://github.com/openmake/openmake_llm/commit/351b4b5e6bc90c0fea88baff181cdab2f2c52543))
* **openmake-code:** proc::run — 자식 프로세스 하나(시간 제한·출력 상한·환경 교체) (PR-1.3 단계 4) ([c10733b](https://github.com/openmake/openmake_llm/commit/c10733b171ecdad4608f01c58a6f69f718e98059))
* **openmake-code:** sandbox — sandbox_enabled·detect_git_dir·write_sandbox_profile (PR-1.3 단계 7) ([94618d5](https://github.com/openmake/openmake_llm/commit/94618d55f5eb29a7aa083f37f9b39f1806e693fd))
* **openmake-code:** worktree add·diff·remove 를 코어에 (PR-1.3 단계 9) ([1cee695](https://github.com/openmake/openmake_llm/commit/1cee69570ec19966026332a4f40154c4334b5b52))
* **openmake-code:** WS 연결 상태기계 — 접속부·소켓 세션·연결 수명(conn-frames 초록) ([1434713](https://github.com/openmake/openmake_llm/commit/1434713107c2cb0c56f04941867c9458e0464aad))
* **openmake-code:** 경로 스코프(lexical_resolve·safe_from)와 Node 형식 오류 문구(node_error) ([64d770d](https://github.com/openmake/openmake_llm/commit/64d770d86accb5d5dd0c9c9528ba460ef320a9e6))
* **openmake-code:** 브리지 프레임 만들기·서버 프레임 분류 ([fc7ca1a](https://github.com/openmake/openmake_llm/commit/fc7ca1ad272d1a1561a9a3408886d54b32032828))
* **openmake-code:** 상수 대조·js_text(JS trim·UTF-16 slice) (PR-1.3 단계 3) ([b8af374](https://github.com/openmake/openmake_llm/commit/b8af3743f97ec9453261cb71c27b26d97a5112a0))
* **openmake-code:** 서버 주소 찾기(conn-endpoints 초록) ([5756a92](https://github.com/openmake/openmake_llm/commit/5756a92797b2909868e3d2b7c4b821338d6c2d04))
* **openmake-code:** 시간 제한 관문(FsGate)과 요청 디스패처(BridgeCore::handle_exec) ([ae1b275](https://github.com/openmake/openmake_llm/commit/ae1b27559c0b11f17a477d08b9357d5c3d30ef92))
* **openmake-code:** 실제 접속부(TCP·TLS)와 주소 조회 GET ([3164de8](https://github.com/openmake/openmake_llm/commit/3164de8450bb6afed43164a25a7f7d0b0cb2d94b))
* **openmake-code:** 연결 상수(conn-constants 초록) ([77764a4](https://github.com/openmake/openmake_llm/commit/77764a4e3d12667c48dec6309521cea8b25b69d5))
* **openmake-code:** 연결 시 코어 prepare·해제 시 일괄 승인 회수 — PR-1.3 합류 ([3af29bd](https://github.com/openmake/openmake_llm/commit/3af29bdef6c7bae77bc57158fd9f00d2d313de57))
* **openmake-code:** 요청 검사·파일 kind 상수(만료 허용 폭·reqId 상한·folders·listAll 상한·FS 시간 제한) ([3baf02b](https://github.com/openmake/openmake_llm/commit/3baf02b82bba76a864bb06d17aa4b0323ab3fd76))
* **openmake-code:** 요청 만료·중복 판정(RequestGuard)과 요청·결과 모양(msg) ([038ae5a](https://github.com/openmake/openmake_llm/commit/038ae5a2884fe7e88a3437f16731fc7ef78e7f7f))
* **openmake-code:** 파일 kind 동기 처리(resolve_base·read·write·list·list_all·delete·folders) ([e970501](https://github.com/openmake/openmake_llm/commit/e970501b26e96203b6679401342669febf4e42e2))
* **openmake-code:** 파일 kind 이식 뼈대 — tokio(rt·time·sync)·serde_json 의존, 러너에 suite 3개 ([c46d11f](https://github.com/openmake/openmake_llm/commit/c46d11fd5f6192953be5a198bb4603ebe6fdff59))
* **openmake-code:** 호스트 런타임(blocking 스레드 상한 64)과 코어 수명 테스트(I2) ([4ca8096](https://github.com/openmake/openmake_llm/commit/4ca80964e9e1e650cf89ff93896cf4edc0d6927f))


### 🐛 버그 수정

* **local-bridge-core:** 샌드박스 프로파일 파일을 코어마다 따로 쓴다 ([c305e7b](https://github.com/openmake/openmake_llm/commit/c305e7b488a2616a20bab28cace69d4b72e429fa))
* **openmake-code:** node_error errno 표를 Node(libuv)가 아는 macOS errno 65개 전부로 채운다 ([ac5cf72](https://github.com/openmake/openmake_llm/commit/ac5cf7268e193db397bd278e4edc1efb096cc6f3))
* **openmake-code:** write 의 중간 폴더 생성을 Node mkdir recursive 순서로 — 실패한 구간 경로를 문구에 적는다 ([ca83c79](https://github.com/openmake/openmake_llm/commit/ca83c7913d127f4b408541ae89e14d6fc5fd56ce))
* **openmake-code:** 끝난 자식의 시간 초과는 그 종료 코드로 — Node execFile 과 같게 (PR-1.3 리뷰 M1) ([cf7e59a](https://github.com/openmake/openmake_llm/commit/cf7e59a6bda45d835dd7921df357c800d3eb1a74))
* **openmake-code:** 보내기를 연결 태스크에서 기다리지 않게 — 세션 보낼 큐(H1) ([8c0e88a](https://github.com/openmake/openmake_llm/commit/8c0e88a4c918ebd9ed390ca112c338cc3eac0acd))
* **openmake-code:** 연결의 prepare 를 접속 단계 future 맨 앞으로 — 그동안 해제·채널 닫힘을 바로 처리 (PR-1.3 리뷰 L1) ([b9eb5ca](https://github.com/openmake/openmake_llm/commit/b9eb5ca425ab6ab9a079696459fab3f3cc48bdb0))

## [1.131.0](https://github.com/openmake/openmake_llm/compare/v1.130.1...v1.131.0) (2026-11-11)


### ✨ 기능

* **openmake-code:** exec 자식 환경 허용 목록 조립을 옮긴다 ([e63a7ab](https://github.com/openmake/openmake_llm/commit/e63a7abb0e48b38f3d851dcd13243502a0bcf697))
* **openmake-code:** exec 차단 목록과 차단 전 정리를 regress 로 옮긴다 ([4a6eb4d](https://github.com/openmake/openmake_llm/commit/4a6eb4d01300fc82f5f0ff768d04b25ccf7063ca))
* **openmake-code:** Rust workspace 와 omk-bridge-core 뼈대, 적합성 러너 틀 ([c93cf7d](https://github.com/openmake/openmake_llm/commit/c93cf7dac8b468b12d7602692e34074220bbc769))
* **openmake-code:** sandbox-exec 프로파일 텍스트와 path.join 어휘적 정규화를 옮긴다 ([3f0ff2b](https://github.com/openmake/openmake_llm/commit/3f0ff2b7a965859ddaf26303ad68f37a34e9fc5b))
* **openmake-code:** 브리지 상수 표를 옮긴다 ([de6c2ab](https://github.com/openmake/openmake_llm/commit/de6c2abf0242ced107a03ee38949556b2ee42801))
* **openmake-code:** 플랫폼별 셸·PATH 구분자·폴더 이름·일괄 승인 판정을 옮긴다 ([1b6e4f9](https://github.com/openmake/openmake_llm/commit/1b6e4f9a547b05f09083c1919ee3e96383dd9906))


### 🐛 버그 수정

* **openmake-code:** folder_name_of 를 rfind 로 바꿔 clippy filter_next 경고를 없앤다 ([7665d92](https://github.com/openmake/openmake_llm/commit/7665d921abc94cd5ea129e5327bb5f59df45988b))

## [1.130.1](https://github.com/openmake/openmake_llm/compare/v1.130.0...v1.130.1) (2026-11-10)


### 🐛 버그 수정

* **env:** 게이트웨이 litellm.env 에 DEFAULT_MAX_RETRIES=0 을 넣는다 ([4c6061d](https://github.com/openmake/openmake_llm/commit/4c6061d5f96385fe032720a8af0d238f14c97c79))
* **image-runtime:** hasa 이미지 생성·편집을 provider 직결로 바꾼다 ([519cae3](https://github.com/openmake/openmake_llm/commit/519cae344715bff46079182c73b6d541d263cbf3))
* **orchestrator:** capability 게이트웨이 호출의 LiteLLM 재시도를 끈다 ([26bb5f9](https://github.com/openmake/openmake_llm/commit/26bb5f9cc37f594ed04565dee8fa68e7f9906382))
* **orchestrator:** 슬롯·Gate 대기 중 타임아웃도 [timeout] 으로 기록한다 ([0f20e67](https://github.com/openmake/openmake_llm/commit/0f20e67ba326225f35e8550b2b93dd92b5608a3a))
* **orchestrator:** 실패 작업 결과에도 실행 대상 모델을 남긴다 ([3802ec5](https://github.com/openmake/openmake_llm/commit/3802ec5702d72ef82bfa888789dc2d52b7b50412))
* **orchestrator:** 작업 타임아웃을 사용자 취소와 구분해 [timeout] 으로 기록한다 ([8b2727d](https://github.com/openmake/openmake_llm/commit/8b2727d3ae4fa8524b3b763a18268b57b6492ad8))
* **providers:** 외부 채팅 게이트웨이 client 의 앱 SDK 재시도를 끈다 ([d792cca](https://github.com/openmake/openmake_llm/commit/d792cca0b65bff893ac67395291c4fb453200a02))
* **providers:** 외부 채팅·배정 probe 의 게이트웨이 요청도 재시도를 끈다 ([aced358](https://github.com/openmake/openmake_llm/commit/aced358ac7b4c7eab50323b9541ed82ae2d506cd))


### ♻️ 리팩터링

* **llm:** 게이트웨이 재시도 끄기 헤더를 공용 상수로 옮긴다 ([7b2a800](https://github.com/openmake/openmake_llm/commit/7b2a800b5eb4cbebb3403eb9cde3c3b843ebb231))

## [1.130.0](https://github.com/openmake/openmake_llm/compare/v1.129.2...v1.130.0) (2026-11-10)


### ✨ 기능

* **embedding:** 임베딩 코드 기본값 폴백 제거 — 개인·전역 배정만 사용 ([2f3a2b4](https://github.com/openmake/openmake_llm/commit/2f3a2b4682d27acb706704d55c089456f9458f43))


### 🐛 버그 수정

* **eval:** K01 전역 임베딩 배정 전제 주석을 테스트가 있는 seeding.ts 로 이동 ([2611fb5](https://github.com/openmake/openmake_llm/commit/2611fb5c1160b8e4991205366249863e20d55d67))
* **test:** capabilities-embed-default 테스트를 모듈로 만들어 tsc 전역 이름 충돌 해소 ([81f2a6f](https://github.com/openmake/openmake_llm/commit/81f2a6fb252c972f7748edf7358bca5ac12c6918))

## [1.129.2](https://github.com/openmake/openmake_llm/compare/v1.129.1...v1.129.2) (2026-11-09)


### 🐛 버그 수정

* **pipeline:** release-verified 건너뛸 workflow_run 실행을 별도 concurrency 그룹으로 분리 ([ce9477d](https://github.com/openmake/openmake_llm/commit/ce9477d71163340392ad6dd4009686bc81db09dd))
* **pipeline:** release-verified 를 릴리스 PR CI 완료 시에도 실행 ([029e2a4](https://github.com/openmake/openmake_llm/commit/029e2a4f0005bd9846a035206e7b608a83b1b374))

## [1.129.1](https://github.com/openmake/openmake_llm/compare/v1.129.0...v1.129.1) (2026-11-09)


### 🔧 기타

* **release:** 1.129.1 — dependabot 의존성 4건 릴리스 유도 ([7054306](https://github.com/openmake/openmake_llm/commit/70543068a06ea02ef9f3bcafc7826f1ac7a1b91f))

## [1.129.0](https://github.com/openmake/openmake_llm/compare/v1.128.0...v1.129.0) (2026-11-09)

> 참고: 이 릴리스 뒤 dev 에 머지된 dependabot 의존성 갱신 4건([#1700](https://github.com/openmake/openmake_llm/pull/1700) opentelemetry 그룹 · [#1702](https://github.com/openmake/openmake_llm/pull/1702) ora 10 · [#1703](https://github.com/openmake/openmake_llm/pull/1703) jsdom 31 · [#1706](https://github.com/openmake/openmake_llm/pull/1706) minor-and-patch 그룹)은 `chore(deps)` 커밋이라 release-please 가 사용자 노출 변경 없음으로 건너뛰어 1.129.1 로 배포한다.


### ✨ 기능

* **share:** 대화 공유 API·Swagger·retention 을 연결한다 ([bcde7fb](https://github.com/openmake/openmake_llm/commit/bcde7fb31c0d373aaed596daf0786dac01f7e618))
* **share:** 대화 공유 snapshot·인가 서비스를 추가한다 ([f332d53](https://github.com/openmake/openmake_llm/commit/f332d53f4f9db8fbb21a26c8148a9bfbcb717212))
* **share:** 대화 공유 계약·DB 표·탈퇴 trigger 를 추가한다 (198) ([46fa8db](https://github.com/openmake/openmake_llm/commit/46fa8db3d8c0d978debcc35a9af86d60a13a1e40))
* **share:** 대화 공유 모달과 읽기 전용 공유 페이지를 추가한다 ([da0f6be](https://github.com/openmake/openmake_llm/commit/da0f6be4149b43831165c9484766d300d86eed0d))


### 🐛 버그 수정

* **redact:** 키 대입·이메일 규칙의 O(n²) 역추적을 막는다 ([6fd0c5b](https://github.com/openmake/openmake_llm/commit/6fd0c5bce41f535756a8fdf82f0ee1f2bb7e58d1))
* **share:** OAuth 로그인도 공유 대화 페이지로 돌아온다 ([1de8abc](https://github.com/openmake/openmake_llm/commit/1de8abc1b14c296eed13abe094ea03c856db5499))
* **share:** 공유 경로 GA page_view 에서 query(token)를 뺀다 ([a7dfe7a](https://github.com/openmake/openmake_llm/commit/a7dfe7af0a99733788f1863c49819ee3613e7bf3))
* **share:** 공유 뷰어는 인증 동기화가 끝난 뒤 조회하고 계정이 바뀌면 다시 조회한다 ([2877d1b](https://github.com/openmake/openmake_llm/commit/2877d1b7d3a44381619bbbece6ca62e397715b41))
* **share:** 탈퇴 trigger 는 미리보기를 지우지 않는다 — 게시와 잠금 순서 고리 방지 ([23794f2](https://github.com/openmake/openmake_llm/commit/23794f22127f7ed34f753ba12801ecc5ac692673))

## [1.128.0](https://github.com/openmake/openmake_llm/compare/v1.127.7...v1.128.0) (2026-11-08)


### ✨ 기능

* **mcp:** 관리자 bridge 허용 옵션과 egress 내부망 gateway 격리 (2026-11-08 점검 후속) ([c02cd4f](https://github.com/openmake/openmake_llm/commit/c02cd4f0571ad3e79a603f7c43ffdbd18b037b80))


### 🐛 버그 수정

* **chat:** 멀티턴 대화에서 이전 턴 첨부 이미지를 다음 턴에도 모델에 전달 ([149f490](https://github.com/openmake/openmake_llm/commit/149f4900b716742b3e18703f9901ffd520ed4246))
* **ios:** history 메시지에 이전 턴 이미지를 함께 보낸다 (생성 코드 시그니처 반영) ([7f42041](https://github.com/openmake/openmake_llm/commit/7f420414c5108de03b24a02e77823d3b76f085f0))
* **mcp:** 관리자 사용자 서버 목록의 소유자 이메일을 Base 데이터 포트로 조회 (리뷰 반영) ([885e597](https://github.com/openmake/openmake_llm/commit/885e597a3ddfff08440e9f43e46251ff7b937429))
* **mcp:** 유저풀 클라이언트 설정에 관리자 bridge 허용 값을 전달 ([0e7dff6](https://github.com/openmake/openmake_llm/commit/0e7dff6adfbdd8b3999f8fa3751b44ed745e1b46))
* **security:** 점검 후속 보강 — 스크래퍼 브라우저·시크릿 파일 권한·설치 검증 (2026-11-08 점검) ([ae70f52](https://github.com/openmake/openmake_llm/commit/ae70f523209e1abe59d0261c7993171c249097d8))


### ♻️ 리팩터링

* **config:** runtime-limits-context 를 첨부·검색 제한 파일로 분할 ([94898f9](https://github.com/openmake/openmake_llm/commit/94898f91f9ac103fca5ef31ea683c90bcef5a07a))

## [1.127.7](https://github.com/openmake/openmake_llm/compare/v1.127.6...v1.127.7) (2026-11-08)


### 🐛 버그 수정

* **mcp:** 사용자 MCP 서버 실행 격리 보강 (2026-11-08 점검) ([0f55015](https://github.com/openmake/openmake_llm/commit/0f5501553c8d2b8606a53932e381e1805e66987a))
* **task-sandbox:** egress 프록시 listen 준비 확인을 항상 수행하고 종료된 컨테이너는 즉시 실패 (2026-11-08 점검 리뷰 반영) ([e927f08](https://github.com/openmake/openmake_llm/commit/e927f0881a5a7752a55688d12b3a9753afaa069e))
* **task-sandbox:** 준비 시간을 넘긴 egress 프록시는 로그 없이도 준비된 것으로 본다 (2026-11-08 점검 리뷰 반영) ([7c656c3](https://github.com/openmake/openmake_llm/commit/7c656c382877d2ae1519c8d8a5b80d4bf4ca83ee))

## [1.127.6](https://github.com/openmake/openmake_llm/compare/v1.127.5...v1.127.6) (2026-11-08)


### 🐛 버그 수정

* **chat:** 이미지 주소 수신에 요청당 상한·중단 전파·형식 검증 ([306ed86](https://github.com/openmake/openmake_llm/commit/306ed865e7a13f7d4b963e683f0764b73b309414))
* **chat:** 이미지 주소 입력은 서버가 받아 전달 (2026-11-08 점검) ([93a3210](https://github.com/openmake/openmake_llm/commit/93a3210c6c9f29251c828538ae413c0d7d4b63c5))

## [1.127.5](https://github.com/openmake/openmake_llm/compare/v1.127.4...v1.127.5) (2026-11-08)


### 🐛 버그 수정

* **api:** 모델·에이전트 목록 조회 인증 필수 ([d890afc](https://github.com/openmake/openmake_llm/commit/d890afc190a9d665593fdd11149fa01376f8a391))
* **audit:** 감사 로그 CSV 셀 인코딩 통일 ([be75e99](https://github.com/openmake/openmake_llm/commit/be75e9940107be37264aa93e4b307865e31b61fb))
* **auth:** 게스트 식별자 생성 보강 ([e780dc2](https://github.com/openmake/openmake_llm/commit/e780dc2f44cea175cff051283c77352d23efebc9))
* **ws:** 클러스터 노드 정보는 관리자 연결에만 ([e2ebf5e](https://github.com/openmake/openmake_llm/commit/e2ebf5ea6aa525117460ccd78bc53daad8540bad))

## [1.127.4](https://github.com/openmake/openmake_llm/compare/v1.127.3...v1.127.4) (2026-11-08)


### 🐛 버그 수정

* **admin:** 마지막 활성 관리자 삭제를 409 LAST_ADMIN 으로 막는다 ([bb346fb](https://github.com/openmake/openmake_llm/commit/bb346fb209934efb85c4fb5f42b26fde4f24535d))
* **admin:** 삭제 거부 로그를 warn 으로 낮추고 동시 삭제 DB 테스트 전제를 단언한다 ([2f196be](https://github.com/openmake/openmake_llm/commit/2f196beed60874ccdd64f1cfe3722539640c6e0b))

## [1.127.3](https://github.com/openmake/openmake_llm/compare/v1.127.2...v1.127.3) (2026-11-07)


### 🔧 기타

* **release:** 1.127.3 — [#1675](https://github.com/openmake/openmake_llm/issues/1675) 답변 뒤 앱 셸 밀림 수정 릴리스 유도 ([30d2af7](https://github.com/openmake/openmake_llm/commit/30d2af73a1609359a89ef54068fa5bac655d7ef2))

## [1.127.2](https://github.com/openmake/openmake_llm/compare/v1.127.1...v1.127.2) (2026-11-07)


### 🐛 버그 수정

* **llm:** 429 Retry-After 를 ProviderError.cause 의 응답 헤더에서도 읽는다 ([e322e20](https://github.com/openmake/openmake_llm/commit/e322e2040d820147790d50d9096d627bee8f04da))

> 참고: 이 릴리스 뒤 dev 에 머지된 [#1675](https://github.com/openmake/openmake_llm/pull/1675)(답변 뒤 앱 셸이 화면 밖으로 밀리는 결함 — 채팅 자동 스크롤을 컨테이너 한정으로)는 release-please 가 커밋 날짜 순서 때문에 건너뛰어 1.127.3 으로 배포한다.

## [1.127.1](https://github.com/openmake/openmake_llm/compare/v1.127.0...v1.127.1) (2026-11-07)


### 🐛 버그 수정

* **capability:** 사용자 지정 endpoint 키는 capability 배정·해석에서 명시 오류(CAPABILITY_CUSTOM_ENDPOINT) ([8ec3967](https://github.com/openmake/openmake_llm/commit/8ec396776a0709db7e7924f8ba49f9eb58b9ccf0))
* **llm:** 외부 429 백오프 대기를 슬롯 대기처럼 턴 호출 상한에서 제외하고 identity derive 를 스로틀 프록시로 유지 ([f1f9306](https://github.com/openmake/openmake_llm/commit/f1f930671638d3f68a9f599fde0b58a5b8ba2300))
* **roles:** OAuth 공급자 role 클라이언트도 provider 스로틀(세마포어·429 백오프)로 감싼다 ([2eaf94f](https://github.com/openmake/openmake_llm/commit/2eaf94f0c11f7b8f74e8d0c2e40701a943a76176))


### ♻️ 리팩터링

* **providers:** base_url 정규화·비교 헬퍼를 base-url.ts 로 분리 ([f788820](https://github.com/openmake/openmake_llm/commit/f7888203da84c3e04f13d95c5583dafa31035de4))

## [1.127.0](https://github.com/openmake/openmake_llm/compare/v1.126.4...v1.127.0) (2026-11-07)


### ✨ 기능

* **config:** LISTEN_HOST·WEB_LISTEN_HOST 로 수신 주소 선택(기본 불변) ([d710562](https://github.com/openmake/openmake_llm/commit/d710562322bc422c9cc95831f62a535767ed6652))


### 🐛 버그 수정

* **admin:** 마지막 활성 관리자 강등·비활성화 차단 ([10fc618](https://github.com/openmake/openmake_llm/commit/10fc61899fc280d7a852fbe8bf432373697b759c))
* **agents:** 분석·A/B 라우트 관리자 전용·에이전트 조회 소유권 확인 ([16841f5](https://github.com/openmake/openmake_llm/commit/16841f575e516a1232080151717fc05f4fb46aa6))
* **mcp:** 도구 목록 조회 인증 필수 ([1486bd8](https://github.com/openmake/openmake_llm/commit/1486bd8e5149693cf14d5a236134b0fd24dd5f19))
* **static:** /generated 정적 서빙을 마운트 아래로 한정 ([c645a62](https://github.com/openmake/openmake_llm/commit/c645a6214f0896b086584e7054ddbb61565f8e46))
* **ws:** 클러스터 노드 목록은 관리자 연결에만 ([9bdfc43](https://github.com/openmake/openmake_llm/commit/9bdfc431c94d9514c3134a2fcb0bf889c8cd68b1))

## [1.126.4](https://github.com/openmake/openmake_llm/compare/v1.126.3...v1.126.4) (2026-11-07)


### 🐛 버그 수정

* **db:** pg-pool 연결 timeout 오류를 재시도 가능으로 판정 ([28553dd](https://github.com/openmake/openmake_llm/commit/28553ddab4fc769dbf2c7666c31fff11853294f6))
* **llm:** 외부 BYOK 클라이언트의 derive 파생이 provider 스로틀을 유지하도록 createClient 에서 감싼다 ([b838b4a](https://github.com/openmake/openmake_llm/commit/b838b4a90413f0a7d4f9df1a3c97b85df994f0bf))
* **llm:** 외부 provider 슬롯 대기도 에이전트 턴 감시·호출 상한에서 제외 ([0fc67c9](https://github.com/openmake/openmake_llm/commit/0fc67c966a664997dbecddf76201c389ffd80dbe))
* **providers:** 사용자 지정 base_url 공급자는 LiteLLM 게이트웨이를 우회해 direct 호출 ([1b0dba5](https://github.com/openmake/openmake_llm/commit/1b0dba5cc0e61c36b26520d381279383a43dd6ed))
* **web:** MCP 카탈로그 설치 폼이 args_schema 항목(Filesystem root_path)을 받아 함께 보낸다 ([d9daef7](https://github.com/openmake/openmake_llm/commit/d9daef7824e63194ecea79dee75be27a9a482674))

## [1.126.3](https://github.com/openmake/openmake_llm/compare/v1.126.2...v1.126.3) (2026-11-07)


### 🐛 버그 수정

* **agent-task:** local-llm 슬롯 대기를 턴 무응답 감시·호출 상한에 넣지 않는다 ([161110f](https://github.com/openmake/openmake_llm/commit/161110f34d7c0ae99f294aaca13058790ee6d9bd)), closes [#1656](https://github.com/openmake/openmake_llm/issues/1656)
* **agent-task:** model-wait 스윕이 끝나기 전 다음 주기는 건너뛴다 ([0ad4530](https://github.com/openmake/openmake_llm/commit/0ad453045e89479a2a0d9da467835a6eb6979d3c)), closes [#1656](https://github.com/openmake/openmake_llm/issues/1656)
* **agent-task:** 종료 경로 모듈 주석과 부팅 요약 줄도 체크포인트 유무·네 항목대로 맞춘다 ([59844e0](https://github.com/openmake/openmake_llm/commit/59844e005ad32c66469aef0c8cf81347266354f4)), closes [#1654](https://github.com/openmake/openmake_llm/issues/1654)
* **agent-task:** 종료 로그를 체크포인트 유무대로 쓰고 부팅 복구 요약에 건너뜀·기기대기를 센다 ([9637e0f](https://github.com/openmake/openmake_llm/commit/9637e0fbbfeae480234d66245dea61aa350c6976)), closes [#1654](https://github.com/openmake/openmake_llm/issues/1654)
* **llm:** derive() 파생 클라이언트도 createClient 를 거쳐 local-llm 슬롯을 따른다 ([1b015e4](https://github.com/openmake/openmake_llm/commit/1b015e4e0af2ae9e055c7e2f9638a3d7704d539b)), closes [#1656](https://github.com/openmake/openmake_llm/issues/1656)
* **llm:** LOCAL_LLM_MAX_CONCURRENT 슬롯을 createClient 가 만드는 로컬 LLMClient 까지 적용한다 ([b8ac51e](https://github.com/openmake/openmake_llm/commit/b8ac51e612db24fa0d3d21a18395b1139ef9687c)), closes [#1656](https://github.com/openmake/openmake_llm/issues/1656)
* **llm:** OpenRouter reasoning_details 를 assistant 메시지에 보존해 다음 요청에 되돌린다 ([1b5b715](https://github.com/openmake/openmake_llm/commit/1b5b715bdd3f87770546bb9bbb7407fe2c46e30e)), closes [#1657](https://github.com/openmake/openmake_llm/issues/1657)
* **llm:** reasoning_details 는 대상 공급자가 openrouter 일 때만 요청에 싣는다 ([6df95b7](https://github.com/openmake/openmake_llm/commit/6df95b7cfe7bf72e7297c3890a2e9012fdde33c6)), closes [#1657](https://github.com/openmake/openmake_llm/issues/1657)
* **web:** dev 프록시 응답 대기 상한을 API_PROXY_TIMEOUT_MS(기본 120초)로 늘린다 ([0765ee8](https://github.com/openmake/openmake_llm/commit/0765ee8f866b14679dcda4fb9c691f41b0d28fb6)), closes [#1655](https://github.com/openmake/openmake_llm/issues/1655)
* **web:** next.config 주석의 운영 프록시를 Caddy 로 고친다 ([808aad9](https://github.com/openmake/openmake_llm/commit/808aad9620f83773f1cc3064f9af7b2dbe67ed28)), closes [#1655](https://github.com/openmake/openmake_llm/issues/1655)
* **web:** proxyTimeout 주석을 실제 영향 범위(/generated 는 운영도)대로 고친다 ([a8ef43e](https://github.com/openmake/openmake_llm/commit/a8ef43e5e0cca386a9491ba8dc8d946e8253f212)), closes [#1655](https://github.com/openmake/openmake_llm/issues/1655)

## [1.126.2](https://github.com/openmake/openmake_llm/compare/v1.126.1...v1.126.2) (2026-11-06)


### 🐛 버그 수정

* **chat:** 턴 컨텍스트 시간 초과 뒤 늦게 풀린 게이트가 prepareTurnContext 를 부르지 않게 한다 ([eac2462](https://github.com/openmake/openmake_llm/commit/eac2462add50e3425898db4b4a1f3f0a98cda326))
* **knowledge:** WRITE_BATCH_ROWS 를 양의 정수만 받고 cleanup 교착 주석을 코드에 맞춘다 ([1c5b09a](https://github.com/openmake/openmake_llm/commit/1c5b09a6ac587a377996b48a792de55a35684087))
* **knowledge:** 청크·임베딩 쓰기를 다중 행 INSERT 로 바꿔 lease 트랜잭션을 줄인다 ([82d0b03](https://github.com/openmake/openmake_llm/commit/82d0b032071378840f99dd1f39d1fde348e25896))

## [1.126.1](https://github.com/openmake/openmake_llm/compare/v1.126.0...v1.126.1) (2026-11-06)


### 🐛 버그 수정

* **omk:** dev up 이 호스트 옵션 없이도 로컬 API origin 을 CORS 에 허용 ([307e53f](https://github.com/openmake/openmake_llm/commit/307e53f670005eecef9736ddaebb7bd0dc349b13))

## [1.126.0](https://github.com/openmake/openmake_llm/compare/v1.125.1...v1.126.0) (2026-11-05)


### ✨ 기능

* **ios:** send neutral modes and consume chat_mode_progress (app 0.2.0) ([#1642](https://github.com/openmake/openmake_llm/issues/1642)) ([37f9b9b](https://github.com/openmake/openmake_llm/commit/37f9b9bf4fc40356c69f9962a1b67a3c8b53ff8f))

## [1.125.1](https://github.com/openmake/openmake_llm/compare/v1.125.0...v1.125.1) (2026-11-05)


### ♻️ 리팩터링

* **web:** consume neutral chat_mode_progress and addonToolIntentTurns ([1cefb57](https://github.com/openmake/openmake_llm/commit/1cefb57cf84afdf1939a4731342aeb9a305f73f5))

## [1.125.0](https://github.com/openmake/openmake_llm/compare/v1.124.1...v1.125.0) (2026-11-05)


### 🔧 기타

* **release:** 1.125.0 — [#1634](https://github.com/openmake/openmake_llm/issues/1634) 중립 chat-mode 계약(PR-H1-1) 릴리스 유도 ([df12a91](https://github.com/openmake/openmake_llm/commit/df12a91a2caa836a8da21c9ea459157e23b3c343))

## [1.124.1](https://github.com/openmake/openmake_llm/compare/v1.124.0...v1.124.1) (2026-11-04)


### ♻️ 리팩터링

* **knowledge:** route db access through runtime-ports db-access ([fc42f2d](https://github.com/openmake/openmake_llm/commit/fc42f2d37cb61b08f554e7640c142d323df0c9d9))

> 참고: 이 릴리스 뒤 dev 에 머지된 [#1634](https://github.com/openmake/openmake_llm/pull/1634)(중립 chat-mode 계약 추가, 구 계약 호환 유지, 마이그레이션 196)는 release-please 가 커밋 날짜 순서 때문에 건너뛰어 1.125.0 으로 배포한다.

## [1.124.0](https://github.com/openmake/openmake_llm/compare/v1.123.1...v1.124.0) (2026-11-04)


### ✨ 기능

* **eval:** 전환 게이트가 반복 실행 짝검정 구간으로 통과율 하락을 판정한다 ([1a2c93d](https://github.com/openmake/openmake_llm/commit/1a2c93de0a69e9532bbbe91be84688b04bf4cdd9))


### 🐛 버그 수정

* **eval:** 반복 실행 기록에 repeat 를 남기고 반복 수·부트스트랩 반복 수를 검증한다 ([f140012](https://github.com/openmake/openmake_llm/commit/f140012c35b6ae61d0dd630377958b5aadc8e6d4))

## [1.123.1](https://github.com/openmake/openmake_llm/compare/v1.123.0...v1.123.1) (2026-11-04)


### 🐛 버그 수정

* **desktop-native:** 앱에 동봉하는 node 가 Homebrew 동적 링크본이면 공식 정적 배포본을 받아 쓴다 ([8304ff8](https://github.com/openmake/openmake_llm/commit/8304ff8eab88bd6135adca8677904a6e8e167fa5))

## [1.123.0](https://github.com/openmake/openmake_llm/compare/v1.122.1...v1.123.0) (2026-11-04)


### ✨ 기능

* **browser:** 액션 배열에 제한된 제어 흐름 if·repeat 를 더한다 ([15f0f30](https://github.com/openmake/openmake_llm/commit/15f0f30a54c59c7216ea6fa868ffe7af498dfc84))
* **local-bridge:** 로컬 브라우저를 작업별 창에서 작업 간 동시에 실행한다 ([b80a6b5](https://github.com/openmake/openmake_llm/commit/b80a6b582091dd0da9a7aae297e1c175f41fb981))


### 🐛 버그 수정

* **browser:** 조건 평가도 중지·제어권을 따르고 config 변경의 CI 매핑을 더한다 ([754b739](https://github.com/openmake/openmake_llm/commit/754b739af3e66f4d33f7471a85d20c520ce89b6b))


### ♻️ 리팩터링

* **local-bridge:** 로컬 브라우저의 실행 조정 계층을 별도 파일로 나눈다 ([38ecc44](https://github.com/openmake/openmake_llm/commit/38ecc44cb79ef8bb42faef451be3c10dbde680c9))

## [1.122.1](https://github.com/openmake/openmake_llm/compare/v1.122.0...v1.122.1) (2026-11-03)


### 🐛 버그 수정

* **web:** 부모 행 폭이 0 이면 창 폭으로 패널 상한을 계산한다 ([9460d2b](https://github.com/openmake/openmake_llm/commit/9460d2bb0a1a2bc20893ace29b837156a91e5cad))
* **web:** 아티팩트 패널 폭 상한을 부모 행 폭 기준으로 계산한다 ([0a54450](https://github.com/openmake/openmake_llm/commit/0a544503b60a752c3d0d387e3c6735be6800661d))

## [1.122.0](https://github.com/openmake/openmake_llm/compare/v1.121.3...v1.122.0) (2026-11-03)


### ✨ 기능

* **web:** 채팅 스크롤 영역을 본문 기둥 폭으로 좁히고 여백의 휠을 전달한다 ([dac234c](https://github.com/openmake/openmake_llm/commit/dac234c0a5a6a3a50bec3b204aa9d29844e29d4b))


### 🐛 버그 수정

* **web:** 아티팩트 패널 저장 폭을 복원할 때도 창 폭에 맞춰 클램프한다 ([2e8b628](https://github.com/openmake/openmake_llm/commit/2e8b628a15ce74f730fd3cf5c9c98f4b7fd3da8d))

## [1.121.3](https://github.com/openmake/openmake_llm/compare/v1.121.2...v1.121.3) (2026-11-03)


### 🐛 버그 수정

* **deploy:** DGX 감지가 config 의 os.environ 참조를 게이트웨이 env 파일(OMK_LITELLM_ENV)에서도 읽고 키 미해석은 경고 후 건너뛴다 ([5a1d7df](https://github.com/openmake/openmake_llm/commit/5a1d7df480be5e3574c47d325dcb821a16301c61))

## [1.121.2](https://github.com/openmake/openmake_llm/compare/v1.121.1...v1.121.2) (2026-11-02)


### 🐛 버그 수정

* **knowledge:** jobCounts 에서 삭제 공간의 문서 수집 작업도 제외 ([7865c16](https://github.com/openmake/openmake_llm/commit/7865c168e2a9de59c6f4cb9ae3eff6b167e6f12e))
* **knowledge:** 관리자 jobCounts 에서 소프트 삭제된 공간의 작업 제외 ([48a4b88](https://github.com/openmake/openmake_llm/commit/48a4b88e609d93f5ce9604438540cc425e19d7ac))

## [1.121.1](https://github.com/openmake/openmake_llm/compare/v1.121.0...v1.121.1) (2026-11-02)


### 🔧 기타

* **release:** 1.121.1 — [#1601](https://github.com/openmake/openmake_llm/issues/1601) 죽은 코드·하드코딩 정리 릴리스 유도 ([0de0a87](https://github.com/openmake/openmake_llm/commit/0de0a8722890e620106302c3127521681fd8d991))

## [1.121.0](https://github.com/openmake/openmake_llm/compare/v1.120.0...v1.121.0) (2026-11-01)


### ✨ 기능

* **api:** /api/health 관리자 응답에 version·build 포함 ([19f9ed0](https://github.com/openmake/openmake_llm/commit/19f9ed05f95e8cbca26372d01f272bc693f99f87))

> 참고: 이 릴리스 뒤 dev 에 머지된 [#1601](https://github.com/openmake/openmake_llm/pull/1601)(죽은 코드·하드코딩 정리, 동작 변경 없음)은 release-please 가 커밋 날짜 순서 때문에 건너뛰어 1.121.1 로 배포한다.

## [1.120.0](https://github.com/openmake/openmake_llm/compare/v1.119.0...v1.120.0) (2026-11-01)


### ✨ 기능

* **knowledge:** reindex 핸들러가 작업 행위자를 그대로 넘긴다 ([d51ed04](https://github.com/openmake/openmake_llm/commit/d51ed0410ed1803cbb74a74a53028452501e4b10))
* **knowledge:** 공간 재색인 전환 때 실패 문서를 다시 수집에 넣는다 ([605caab](https://github.com/openmake/openmake_llm/commit/605caabff9a8f48cf4dbe9a3bdae5a43c7a85a94))
* **web:** 재색인 확인 문구에 실패 문서 재수집 안내 추가 ([267d378](https://github.com/openmake/openmake_llm/commit/267d3783152be138d05094ebdf503263e52b760c))


### 🐛 버그 수정

* **knowledge:** 재색인 실패 문서 재수집 때 이미 대기·실행 중인 ingest 가 있으면 건너뛴다 ([08b8a6e](https://github.com/openmake/openmake_llm/commit/08b8a6e1e6f66f8d04956e193c80ee89b7099557))

## [1.119.0](https://github.com/openmake/openmake_llm/compare/v1.118.0...v1.119.0) (2026-11-01)


### ✨ 기능

* **capability-resolver:** 키 검사 없는 배정 조회·actor-byok 관리자 실효 줄 구분 표시 ([e71f6ec](https://github.com/openmake/openmake_llm/commit/e71f6ec2125670b6d190c8abac9d48068f8d0433))
* **knowledge-runtime:** worker 행위자 임베딩·영구 실패 분기·공간 재색인 실행 ([19745c2](https://github.com/openmake/openmake_llm/commit/19745c200e4697c3c58cafa03101f9284d5a1cb7))
* **knowledge-runtime:** 검색은 공간 색인·검색한 사용자의 키 — 키 문제는 '검색할 수 없었다' 안내 블록(출처 0) ([8d93c9a](https://github.com/openmake/openmake_llm/commit/8d93c9a4ba4a2efab5100ba4b25bc65fe7594935))
* **knowledge-runtime:** 공간 임베딩 상태·업로드/재시도 412 선검사·생성 시 색인 고정·사용자별 capabilities ([8c5cc27](https://github.com/openmake/openmake_llm/commit/8c5cc27a4da9db36d32fe2cff20b60d2c67bfc58))
* **knowledge-runtime:** 공간 재색인 요청 POST /spaces/:id/reindex — 전역 admin/reindex 제거·감사 기록 ([efb666b](https://github.com/openmake/openmake_llm/commit/efb666b70fa7a4086e85fd202cb24649c9c3dfb6))
* **knowledge-runtime:** 마이그레이션 006 — 공간별 임베딩 색인 고정·request_params·ready 유니크(보존적 백필) ([67f380e](https://github.com/openmake/openmake_llm/commit/67f380e0e76f5b5e909e862b6c8c6be03a319e03))
* **knowledge-runtime:** 수집 파이프라인 공간 색인·행위자 키 — EMBEDDING_KEY_MISSING/REJECTED(비재시도)·공간 포인터 게시 검사 ([1c8ec75](https://github.com/openmake/openmake_llm/commit/1c8ec75bee0b4e461aa56f6620e7628d104ab4c3))
* **knowledge-runtime:** 임베더 행위자 BYOK — EmbeddingError 분류·키 거절 메모·복호화 없는 라이브 상태·차원 측정 ([2427c9c](https://github.com/openmake/openmake_llm/commit/2427c9c602c330a2bb7b0cff9c3da39b357e8e72))
* **knowledge-runtime:** 임베딩 색인 카탈로그 — 모델별 ready 색인 재사용·차원 측정 1회 생성·공간 고정 ([346cb42](https://github.com/openmake/openmake_llm/commit/346cb42fb5ccb3105e4baae8d1c353b908d54af1))
* **shared-types:** 공간 임베딩 색인·상태 계약 — 재색인 응답·색인 카탈로그·actor-byok 실효 표시 ([30da3ea](https://github.com/openmake/openmake_llm/commit/30da3ea3a8c2859174870b3662ca85ca86be690a))
* **web/knowledge:** 공간 임베딩 상태·현재 설정 모델로 다시 색인·412 코드별 안내 — 전역 재색인 제거 ([e8d3c88](https://github.com/openmake/openmake_llm/commit/e8d3c880e2adff4984f01166d6af210c92f65415))


### 🐛 버그 수정

* **env:** 파이프라인 갱신 실패 뒤 다음 주기에 다시 배포 ([db9d702](https://github.com/openmake/openmake_llm/commit/db9d7020998f36d35447c978256c6a5f226d3480))
* **knowledge-runtime/eval:** 재시작 평가·시딩을 공간 색인 기준으로 — teardown 은 시딩이 만든 색인만 지운다 ([dddec5d](https://github.com/openmake/openmake_llm/commit/dddec5d73f00f961aea5af1f6e235f781c648744))
* **knowledge-runtime/migration:** 006 재적용이 공간이 가리키는 ready 색인을 retired 로 바꾸지 않게 — 열 추가를 앞으로, NOT EXISTS 조건 ([b51d4af](https://github.com/openmake/openmake_llm/commit/b51d4af56f6706472760c9125f22d7ff6765f8c3))
* **knowledge-runtime/reindex:** 같은 공간 동시 재색인 — 요청은 공간별 xact lock 아래 진행 중 검사+작업 넣기, 전환은 잠금 뒤 포인터를 다시 읽어 이미 대상이면 성공 ([ad7d35e](https://github.com/openmake/openmake_llm/commit/ad7d35eb557c72c10400aa9623d925830a89576e))
* **knowledge-runtime:** PR-2 마무리 — 라이브 시험 상시 계약·fake 색인 정리·006 진행 중 재색인 대상 보존·manifest 문서 ([61d34e8](https://github.com/openmake/openmake_llm/commit/61d34e8dce3aa3e84d0dfa16f516e97b0fcf36a8))
* **knowledge-runtime:** 관리자 rechunk 는 요청 시 공간 색인을 관리자 키로 412 선검사, worker 는 행위자를 파이프라인에 넘긴다 ([3a8ae95](https://github.com/openmake/openmake_llm/commit/3a8ae95d4b985592648a845c8301508c00478571))
* **web/knowledge:** capabilities 임베딩 사유를 공간 상태와 분리 표시 + 키 거절 문구·목록 점 role=img·색인 상태 i18n ([b12cebe](https://github.com/openmake/openmake_llm/commit/b12cebe56cbc2b332bcba75717c9fd1885f0512b))


### ♻️ 리팩터링

* **shared-types/knowledge:** 새 계약 타입 이름에서 add-on 고유 이름을 뺀다 — 공용 자산 동결값 11 유지 ([4208b4d](https://github.com/openmake/openmake_llm/commit/4208b4d674e47b159d44d2bd3c0cc9644bfb6642))

## [1.118.0](https://github.com/openmake/openmake_llm/compare/v1.117.2...v1.118.0) (2026-11-01)


### ✨ 기능

* **capabilities:** capability 키 정책 선언 — text.embed 는 actor-byok ([4323cf6](https://github.com/openmake/openmake_llm/commit/4323cf6db0c86648de54d0aca4a39c745829774d))
* **capability-resolver:** actor-byok 키 정책·외부 기본값·복호화 없는 상태 검사 ([67bebdb](https://github.com/openmake/openmake_llm/commit/67bebdba2dd989deff84f15b8a0e7eceaec75278))
* **http-call:** HttpCallError.keyRejected — provider 키 거절을 플래그로 ([fd25a0f](https://github.com/openmake/openmake_llm/commit/fd25a0ffb48b83249cf3b88d90e7d40ea1569768))
* **web/i18n:** 임베딩 배정 슬롯 설명 — 사용자 키로 실행·로컬 선택 가능 ([2828330](https://github.com/openmake/openmake_llm/commit/28283302be6ab670391cd364849b0b5f2439af69))

## [1.117.2](https://github.com/openmake/openmake_llm/compare/v1.117.1...v1.117.2) (2026-10-31)


### 🐛 버그 수정

* **omk:** dev up 설치·빌드 판정을 마지막 설치 표식 비교로 바꾼다 ([84b2403](https://github.com/openmake/openmake_llm/commit/84b240365f5a26060caab54c768a9452eac15573))
* **omk:** dev up 이 동기화로 바뀐 의존성·공용 패키지를 반영 ([3cecdb7](https://github.com/openmake/openmake_llm/commit/3cecdb7b2625df4420c65b6a2361d072c8cd1ad6))
* **omk:** dev up 이 바뀐 의존성·공용 패키지를 설치 표식으로 맞춘다 ([fc30526](https://github.com/openmake/openmake_llm/commit/fc305260e2d259239895f7dceb73b7ba3f635c5f))
* **omk:** dev 설치 표식 — 더러운 lock 경로·정리 안내, dev setup 도 표식을 남긴다 ([f8736fc](https://github.com/openmake/openmake_llm/commit/f8736fce78ebb68b93e7a882f7a60575d2e04562))
* **omk:** lock 정리 안내를 git -C &lt;클론&gt; 으로 ([adbc912](https://github.com/openmake/openmake_llm/commit/adbc912096894ce0a26c230df53f7b2ba0f58fe0))

## [1.117.1](https://github.com/openmake/openmake_llm/compare/v1.117.0...v1.117.1) (2026-10-31)


### 🐛 버그 수정

* **ci:** skip commits already on main in the dev-side commit identity gate ([04dd619](https://github.com/openmake/openmake_llm/commit/04dd6198bf775cb72fb6564e00fc404cbdda7ac1))
* **web:** 글꼴을 fontsource 패키지로 자체 호스팅 — 빌드가 Google Fonts 에 의존하지 않게 ([9065bd5](https://github.com/openmake/openmake_llm/commit/9065bd59914c3085d93181796441b259f77766d1))

## [1.117.0](https://github.com/openmake/openmake_llm/compare/v1.116.0...v1.117.0) (2026-10-30)


### ✨ 기능

* **deploy:** openmake_llm.sh deploy 가 DGX 채팅 모델 이름을 손 관리 게이트웨이와 함께 맞춘다 ([968dcd2](https://github.com/openmake/openmake_llm/commit/968dcd2bca42c1125f6ed099b6f4d5d177af33a2))


### 🐛 버그 수정

* **deploy:** DGX 모델 이름 맞춤 리뷰 반영 — vLLM 목록 1회 조회·검증 실패 시나리오·임시 파일 정리 ([b6e5ef5](https://github.com/openmake/openmake_llm/commit/b6e5ef5fc24621b29fd5fe1a7b4999cb140bf6e5))


### ♻️ 리팩터링

* **env:** DGX 감지·PM2 dump 저장 함수를 scripts/lib 공용 파일로 옮긴다 ([dbbe919](https://github.com/openmake/openmake_llm/commit/dbbe9191045f5984965de194104cfaaed1181447))

## [1.116.0](https://github.com/openmake/openmake_llm/compare/v1.115.13...v1.116.0) (2026-10-30)


### ✨ 기능

* **models:** DGX 모델 ID 를 앱·게이트웨이에 일치시키고 옛 로컬 ID 를 정식 ID 로 해석 ([9126e70](https://github.com/openmake/openmake_llm/commit/9126e70c1a9c1a3345efa67673ef8f8dc8c167aa))
* **models:** qwen3.8-flash-next 실측 프로필 추가 ([02344a8](https://github.com/openmake/openmake_llm/commit/02344a8e6eaa92d6c7b220222efd291ab22a250c))
* **omk:** 설치·업데이트 때 vLLM 이 서빙하는 이름으로 DGX 모델 ID 를 정한다 ([a20b025](https://github.com/openmake/openmake_llm/commit/a20b025beaccbed173ad29cc21c2e58153c7322d))


### 🐛 버그 수정

* **ci:** require a manifest reason when a test file is deleted ([f5ffd52](https://github.com/openmake/openmake_llm/commit/f5ffd5205f22abc6c2a400022b02812afe1eed35))
* **llm:** 긴 문맥 추론 — 300초 fetch 제한 제거, LLM_TIMEOUT 최대 20분, 문맥 초과는 413 ([2a0a621](https://github.com/openmake/openmake_llm/commit/2a0a6212d1783ca3c076a6dc9918a52a2ba2eb72))
* **llm:** 긴 문맥 타임아웃 리뷰 반영 — 프록시 1200s, 20분 상한 단일화, 전송 상한 정렬 ([e00fc8a](https://github.com/openmake/openmake_llm/commit/e00fc8a92636010f900ce00d43aad69a7d5d4230))
* **omk:** DGX 이름 맞춤 쓰기 전 config 시험 렌더·업스트림 재검사, 미도달 설치 명시값 고정 ([01bbc03](https://github.com/openmake/openmake_llm/commit/01bbc0382c7114521912cc37dfc0f9e070527664))
* **omk:** vLLM 이름 감지 — 어댑터 제외·배포 뒤 쓰기·명시값 고정 ([3df4226](https://github.com/openmake/openmake_llm/commit/3df42264dfc85e6259fcf4c3ab64c69bf45f6129))

## [1.115.13](https://github.com/openmake/openmake_llm/compare/v1.115.12...v1.115.13) (2026-10-29)


### 🐛 버그 수정

* **chat:** keep compare-lane Stop across reconnects and bind resume to the exact stream ([bb84d23](https://github.com/openmake/openmake_llm/commit/bb84d23620263a8519b28170b275477059f97cdc))
* **ios:** pass the new optional streamID to the generated WsChatRequest init ([e4b1009](https://github.com/openmake/openmake_llm/commit/e4b10098168762a5bd571ab63094c19412967484))

## [1.115.12](https://github.com/openmake/openmake_llm/compare/v1.115.11...v1.115.12) (2026-10-28)


### 🐛 버그 수정

* **chat:** answer app-level WebSocket ping with pong ([d8f93a8](https://github.com/openmake/openmake_llm/commit/d8f93a8614f25237b0144fb34b9700786e734b61))
* **chat:** clear stale pending abort on new send, make notePong detachable ([16d9b2b](https://github.com/openmake/openmake_llm/commit/16d9b2b8e0f5afdc20d18807318e3d8d523c2517))
* **chat:** detect dead WebSocket with app-level ping and resend pending abort after reconnect ([1239302](https://github.com/openmake/openmake_llm/commit/1239302a5d0c2137fb46e2c640ad4e804db80cb7))
* **chat:** only declare a socket dead after the server has answered a ping, probe on abort ([0b8c2ab](https://github.com/openmake/openmake_llm/commit/0b8c2ab1180b6b498d8e2db98769fd67a1922705))

## [1.115.11](https://github.com/openmake/openmake_llm/compare/v1.115.10...v1.115.11) (2026-10-28)


### 🐛 버그 수정

* **agent-task:** require expired-or-own lease before boot recovery parks or closes a pending orphan ([#1473](https://github.com/openmake/openmake_llm/issues/1473)) ([3856666](https://github.com/openmake/openmake_llm/commit/38566665267d1622f0423f7a69509f85c8112529))


### ♻️ 리팩터링

* **agent-task:** consolidate lease claim SQL into shared helpers ([#1473](https://github.com/openmake/openmake_llm/issues/1473)) ([241f4a1](https://github.com/openmake/openmake_llm/commit/241f4a1afcdc6e0ef90759b676ca2a406d683994))

## [1.115.10](https://github.com/openmake/openmake_llm/compare/v1.115.9...v1.115.10) (2026-10-28)


### 🐛 버그 수정

* **env:** key the bench skip on the last successful build ([05a85b4](https://github.com/openmake/openmake_llm/commit/05a85b44241e13be5624dafeb40e89b05c679ae2))
* **env:** skip bench rebuild and restart when nothing changed ([173f657](https://github.com/openmake/openmake_llm/commit/173f6578cf81e508a12baf5c4b8c93bf2b38f4e1))

## [1.115.9](https://github.com/openmake/openmake_llm/compare/v1.115.8...v1.115.9) (2026-10-28)


### 🐛 버그 수정

* **deploy:** stop PM2 cron_restart leaking into deployed apps ([c6e7ef3](https://github.com/openmake/openmake_llm/commit/c6e7ef303d177e0a6423c984446132e39793a650))
* **deps:** migrate tracing to @opentelemetry/sdk-trace 3.x ([17f3fa7](https://github.com/openmake/openmake_llm/commit/17f3fa71af6ddc0ba646ea2dc88aebff31915444))
* **pipeline:** give automated merge commits a neutral body ([ba13820](https://github.com/openmake/openmake_llm/commit/ba1382085fd9204942cfe7dbbb096b923af21549))
* **pipeline:** give automated merge commits a neutral body ([5cf557d](https://github.com/openmake/openmake_llm/commit/5cf557d433ef6b271e414a5f79cc10e686c784d8))

## [1.115.8](https://github.com/openmake/openmake_llm/compare/v1.115.7...v1.115.8) (2026-10-28)


### 🐛 버그 수정

* **admin:** order users by signup date ([103cf94](https://github.com/openmake/openmake_llm/commit/103cf94bc3b4144bbef4f5681fb560bec32fb247))
* **admin:** order users by signup date ([1309282](https://github.com/openmake/openmake_llm/commit/13092823dd1855574fa9c703e836bfa472b04ae1))

## [1.115.7](https://github.com/openmake/openmake_llm/compare/v1.115.6...v1.115.7) (2026-10-28)


### 🐛 버그 수정

* **deploy:** keep an external compose's own env file ([713e247](https://github.com/openmake/openmake_llm/commit/713e24787010c9c88199d30957b83b8add6d205a))
* **deploy:** keep an external compose's own env file ([2d4bdd2](https://github.com/openmake/openmake_llm/commit/2d4bdd26521c613c7adb130d5b2000a665c40621))
* **lint:** ignore local .worktrees in the root eslint config ([9b635c1](https://github.com/openmake/openmake_llm/commit/9b635c1be92aff4812ae89502e9179d25fed454a))
* **lint:** ignore local .worktrees in the root eslint config ([7746ed5](https://github.com/openmake/openmake_llm/commit/7746ed54013e98aff811178079d5e4acee5e8c21))

## [1.115.6](https://github.com/openmake/openmake_llm/compare/v1.115.5...v1.115.6) (2026-10-27)


### 🐛 버그 수정

* **security:** auth & session hardening — token invalidation, WS revocation, refresh reuse detection (audit PR-3) ([2b9e92d](https://github.com/openmake/openmake_llm/commit/2b9e92d23aeee59dcb8f2bb111b94b69613cfe7e))

## [1.115.5](https://github.com/openmake/openmake_llm/compare/v1.115.4...v1.115.5) (2026-10-25)


### 🐛 버그 수정

* **deploy:** apply docker compose changes on deploy (postgres/redis up -d) ([ce343de](https://github.com/openmake/openmake_llm/commit/ce343dee5b40166256fe727bdda7594f89d3b0d1))
* **deploy:** run the freshly pulled script for deploy after update ([1231f23](https://github.com/openmake/openmake_llm/commit/1231f23f95b01f4918d9f239a0b08571aae69f33))
* **deploy:** tolerate update without options under bash 3.2 set -u ([61f855e](https://github.com/openmake/openmake_llm/commit/61f855e51bcd3b22c5d95305a2c65a774051f975))
* **deps:** patch fast-uri and nodemailer advisories ([f2185fd](https://github.com/openmake/openmake_llm/commit/f2185fd485d3f54ec108b44d40a328395a1a519c))
* **security:** accept PDF headers anywhere in the first 1024 bytes ([c33b8de](https://github.com/openmake/openmake_llm/commit/c33b8dec9821cd893261f33af37610fa7a4314ab))
* **security:** always sandbox user-owned MCP servers, read-only by default, no host-gateway for user servers ([e7427e9](https://github.com/openmake/openmake_llm/commit/e7427e9bbde715f59c58662f1a0fe2d8d9822d7f))
* **security:** anonymous /api/health keeps add-on sections ([b8fe027](https://github.com/openmake/openmake_llm/commit/b8fe0271a9c7459a79738195b7b3fd8602279e60))
* **security:** apply dangerous-argument detection to nested mcp_call arguments ([ed372ec](https://github.com/openmake/openmake_llm/commit/ed372ecba6238d954a473bc03b1feedecf20516b))
* **security:** bind postgres/redis/artifact-viewer ports to loopback by default ([8b6bc01](https://github.com/openmake/openmake_llm/commit/8b6bc016a497042baaeca9a461a4b3c50a9a6c76))
* **security:** cap pending chunk uploads per user ([4242c3c](https://github.com/openmake/openmake_llm/commit/4242c3c5a4aad9ff1e8e61a4de2cb99c5e593566))
* **security:** cap total upload size per request and per-user pending upload quota ([00741c0](https://github.com/openmake/openmake_llm/commit/00741c0e38ee34b55bca490c31fe1d1b54007bd2))
* **security:** classify sandbox-required MCP spawn refusals ([1046479](https://github.com/openmake/openmake_llm/commit/10464792ccd1799d5dd7c944af3d301978cc2bf7))
* **security:** deep-scan nested args on direct server::tool calls ([8ab6dea](https://github.com/openmake/openmake_llm/commit/8ab6deae3f2066477b57222440202b3c7f6c87d2))
* **security:** document global-only add-host and loopback rewrite in .env.example ([c2002b5](https://github.com/openmake/openmake_llm/commit/c2002b5d68b55f4f43633adc56427cb297465122))
* **security:** drop /usr/bin/false assumption in browser-session write test ([9e2792b](https://github.com/openmake/openmake_llm/commit/9e2792be5bf8dc441055f82e12160a56089a5dc4))
* **security:** execution-surface hardening — MCP sandbox, path/upload/arg guards (audit PR-2) ([3ffbae3](https://github.com/openmake/openmake_llm/commit/3ffbae3fe472a5237ffc3c2cf308d81a5bd3ac4d))
* **security:** fail closed past nested-arg depth cap; route mcp_call inner tools through the secure executor ([16fcfac](https://github.com/openmake/openmake_llm/commit/16fcfac96f5364a00bac61888e931808f49c7ccd))
* **security:** generic 500 message outside development, drop request bodies from error logs ([704cc86](https://github.com/openmake/openmake_llm/commit/704cc86b9fb70b790b6a6636a26d8c50b997ef31))
* **security:** isolate published schedule reports with CSP sandbox ([fbe0c51](https://github.com/openmake/openmake_llm/commit/fbe0c5127a534cb3b24d5e8e6e6883d94386bd05))
* **security:** keep client-error messages; generic text only for 5xx ([a0ad309](https://github.com/openmake/openmake_llm/commit/a0ad309562c02e294878526f2ee788241baf4d06))
* **security:** keep loopback as-is for user-owned MCP sandbox servers ([6343e21](https://github.com/openmake/openmake_llm/commit/6343e21885d95d46cb157b6e44fe166446304371))
* **security:** limit anonymous /api/health to status fields ([299311c](https://github.com/openmake/openmake_llm/commit/299311c2e4d755439ecb3a0504bd88c2f5e2ee26))
* **security:** network binding, HTTP hardening, scripts and dependency patches (audit PR-1) ([44949bc](https://github.com/openmake/openmake_llm/commit/44949bcf09ec01e6a54894d713505d536ec1d63c))
* **security:** no-follow host copies and browser-session writes; guard sandbox root ([84572dc](https://github.com/openmake/openmake_llm/commit/84572dcb6809ebdcfe36e0d308459e165568eed3))
* **security:** O_NOFOLLOW on host fallback writes and 0700 task workspace root ([83e9a81](https://github.com/openmake/openmake_llm/commit/83e9a812e43f971864f42f44139b42e56c9c000d))
* **security:** open task artifacts in a sandboxed frame instead of app-origin blob ([bca505d](https://github.com/openmake/openmake_llm/commit/bca505de3c0eab990760c2a750b683f68b995ab9))
* **security:** re-check chunk size and user quota after write to close upload races ([f4f10de](https://github.com/openmake/openmake_llm/commit/f4f10dee9c787098022217cecc9424f6f452886b))
* **security:** reject dash-prefixed paths and anchor find/rg paths with ./ in code-nav tools ([a166974](https://github.com/openmake/openmake_llm/commit/a1669748f27dbfa47f336cf73c5c559d512c714e))
* **security:** remove remaining org hostnames from comments; document derived viewer key ([d5d4679](https://github.com/openmake/openmake_llm/commit/d5d467959f3a1a608c08513a84d0484674a09895))
* **security:** reports CSP allows https styles/fonts; Next header entry for /generated/reports ([726b1d2](https://github.com/openmake/openmake_llm/commit/726b1d22388d6e194f14b5599a60639ba6d8495a))
* **security:** reports CSP allows inline/https scripts inside the sandbox ([f24e075](https://github.com/openmake/openmake_llm/commit/f24e07575500ebf01949f7ca0ac04623176b3ad6))
* **security:** require a click before loading external images in chat markdown ([08e6d92](https://github.com/openmake/openmake_llm/commit/08e6d92eed5931a00af4aa82a8ca6eae1d0be8ab))
* **security:** route catalog arg validation import through the addon boundary ([35ea919](https://github.com/openmake/openmake_llm/commit/35ea919bd832b2a23382298305062cc7a66b4868))
* **security:** smoke cookie jar cleanup on interrupt; clearer CSRF failure ([19322e6](https://github.com/openmake/openmake_llm/commit/19322e6c93e13eca31a51c1dafc56247b12016e6))
* **security:** stop printing admin password, smoke via cookie jar, derive viewer key, drop org hostnames ([8f11388](https://github.com/openmake/openmake_llm/commit/8f1138833a5aab5ef4af8c324db21e0ba1c37ff5))
* **security:** sync .env.example and test names with sandbox defaults ([b0f71cf](https://github.com/openmake/openmake_llm/commit/b0f71cf5013a3dd73a4db8f810ba02b6319a63d8))
* **security:** validate catalog MCP argument values ([c6ef50c](https://github.com/openmake/openmake_llm/commit/c6ef50cb0d479ce5ecab5d7d2ad0891fdbc3688f))
* **security:** verify knowledge upload magic bytes against declared MIME ([fec5f9f](https://github.com/openmake/openmake_llm/commit/fec5f9f8b2b798bbdfc2994c469fd27acd94c8d5))
* **web:** label popular queries as hashes ([0064f04](https://github.com/openmake/openmake_llm/commit/0064f0447efdbe1e355e1daba551881f18bb23c0))

## [1.115.4](https://github.com/openmake/openmake_llm/compare/v1.115.3...v1.115.4) (2026-10-25)


### 🔧 기타

* **release:** 1.115.4 — CHANGELOG 1.112.0 빈 '✨ 기능' 절 정리, 외부 provider 제거([#1520](https://github.com/openmake/openmake_llm/issues/1520)) 릴리스 유도 ([36c03b8](https://github.com/openmake/openmake_llm/commit/36c03b8e8f7de914689963b19446c37a68c75a93))

## [1.115.3](https://github.com/openmake/openmake_llm/compare/v1.115.2...v1.115.3) (2026-10-24)


### 🐛 버그 수정

* **tool-contract:** 도구 결과 content 배열을 JSON 이 아닌 텍스트로 모델에 전달 ([c1cd45b](https://github.com/openmake/openmake_llm/commit/c1cd45bc19746f3c742bfa74e32d7a26394686a5))
* **tool-contract:** 도구 결과 content 배열을 JSON 이 아닌 텍스트로 모델에 전달 ([04f7025](https://github.com/openmake/openmake_llm/commit/04f7025ac11474858b2783071f1826e81913dba8))

## [1.115.2](https://github.com/openmake/openmake_llm/compare/v1.115.1...v1.115.2) (2026-10-24)


### 🐛 버그 수정

* **knowledge:** 업로드 파일명을 UTF-8 로 복원한다 ([80b07ce](https://github.com/openmake/openmake_llm/commit/80b07ce4e403830022ec0bfd99d82d5221792e8a))
* **knowledge:** 업로드 한글 파일명 UTF-8 복원 + 깨진 문서 이름 복구 마이그레이션(005) ([a7b81fa](https://github.com/openmake/openmake_llm/commit/a7b81fa49c91e423a29eedac4c6af97453e29b86))
* **knowledge:** 이미 깨져 저장된 문서 이름을 UTF-8 로 복구하는 마이그레이션(005) ([1063e2d](https://github.com/openmake/openmake_llm/commit/1063e2d290c8df4c3ab033fccba29f2ce4381a9b))
* **tools:** fetch 실패의 원인(cause)을 도구 오류에 남기고 네트워크 오류로 분류한다 ([1a4dedc](https://github.com/openmake/openmake_llm/commit/1a4dedc4323f0a95835f1565e90e9fc549b12de6))
* **tools:** fetch 실패의 원인(cause)을 도구 오류에 남기고 네트워크 오류로 분류한다 ([efe52b1](https://github.com/openmake/openmake_llm/commit/efe52b1a7c7d89d5608314ea70516966957c98de))

## [1.115.1](https://github.com/openmake/openmake_llm/compare/v1.115.0...v1.115.1) (2026-10-24)


### 🐛 버그 수정

* **chat:** keep error retention scoped to the input session ([97fd72b](https://github.com/openmake/openmake_llm/commit/97fd72b05ac52e51ba1b53339b4d9b8270f542ab))
* **chat:** preserve session continuity after first-turn abort ([989c76d](https://github.com/openmake/openmake_llm/commit/989c76d375adc082f9a9214943cdba78e57350b9))
* **chat:** 첫 턴 중단 후 대화 세션 연속성 유지 ([22ecc46](https://github.com/openmake/openmake_llm/commit/22ecc46ea86ab86de4e068f2a1fafdfc724a5b07))

## [1.115.0](https://github.com/openmake/openmake_llm/compare/v1.114.0...v1.115.0) (2026-10-24)


### ✨ 기능

* **agent-task:** send one resolved alert per watchdog recovery ([de723bf](https://github.com/openmake/openmake_llm/commit/de723bf34beb3c30bff78d8e9c140d8277638177)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)


### 🐛 버그 수정

* **agent-task:** authorize chat subagent tool calls by exposure and parent policy ([f8c8a9f](https://github.com/openmake/openmake_llm/commit/f8c8a9fa77163b1f6fb941f854a267c6869362f1)), closes [#1469](https://github.com/openmake/openmake_llm/issues/1469)
* **agent-task:** count parked model waits with a DB aggregate ([4dc00ec](https://github.com/openmake/openmake_llm/commit/4dc00ec927172580071c1beab128fba81aa38db4)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)
* **agent-task:** drain unleased successor recovery against a fixed startup cutoff ([a113849](https://github.com/openmake/openmake_llm/commit/a113849520a8755a76a56bdfe736c11ce7d1668b))
* **agent-task:** enforce approval for legacy host tools ([50521c2](https://github.com/openmake/openmake_llm/commit/50521c29c417838ff2af15fd46d11f22f04ab3b0)), closes [#1469](https://github.com/openmake/openmake_llm/issues/1469)
* **agent-task:** hide statically denied tools under none policy ([04f3da6](https://github.com/openmake/openmake_llm/commit/04f3da65aa27af88fa2bfb6fe5de7786a0216d4e)), closes [#1470](https://github.com/openmake/openmake_llm/issues/1470)
* **agent-task:** persist prepared successors atomically with lease ownership ([590f867](https://github.com/openmake/openmake_llm/commit/590f867d6ed0de8ad117ca2149b60fbd3261795f))
* **agent-task:** recover unleased continuation successors on boot ([913b792](https://github.com/openmake/openmake_llm/commit/913b79230076c66429e203500855139f39277e55))
* **agent-task:** skip overlapping watchdog ticks and expose stage failures ([1d79778](https://github.com/openmake/openmake_llm/commit/1d797785870e1edd47f7db347306cd735b887087)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)
* **agent-task:** start readiness grace when background loops register ([8bb1005](https://github.com/openmake/openmake_llm/commit/8bb10054cde1ecbab87683587e119afb5d32fbe5)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)
* **agent-task:** start the agent_task.run span from ROOT_CONTEXT ([df54fe9](https://github.com/openmake/openmake_llm/commit/df54fe9a155e951507463af96c917e8b00c19cf2)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)
* **agent-task:** treat an ambiguous successor commit by re-reading the parent link ([8320404](https://github.com/openmake/openmake_llm/commit/8320404efa5cfa257084621ebc7adb2a73c0c943))
* **audit:** contain persistence failures and bound nested metadata ([2ad5abe](https://github.com/openmake/openmake_llm/commit/2ad5abe3222309d1c33674848c441739d7e54a98)), closes [#1476](https://github.com/openmake/openmake_llm/issues/1476)
* **audit:** cover direct authorization rejection paths ([b219945](https://github.com/openmake/openmake_llm/commit/b219945dd60e26fdd5ef6d97d8e15175866a1e08)), closes [#1475](https://github.com/openmake/openmake_llm/issues/1475)
* **chat:** carry the taint boundary across chat subagent delegation ([f60a214](https://github.com/openmake/openmake_llm/commit/f60a2143df6eb86f97ebd7dacbc6232fcf5c782f)), closes [#1469](https://github.com/openmake/openmake_llm/issues/1469)
* **chat:** keep the approval floor under chat policy none ([fdc2ea3](https://github.com/openmake/openmake_llm/commit/fdc2ea3cf34f9bd57e7fc757765cce13a76cec01)), closes [#1469](https://github.com/openmake/openmake_llm/issues/1469)
* **chat:** limit planner failure explanations to media requests ([b72fe91](https://github.com/openmake/openmake_llm/commit/b72fe913b6a8f875ddc10e825b9f71676c0a564e))
* **chat:** stop every cancelled tool branch and drop error output from research evidence ([cc900fb](https://github.com/openmake/openmake_llm/commit/cc900fbb10d31b751f97ca8218c118b958cd3837))
* **ci:** count type-only declarations inside declare module blocks ([2a7132f](https://github.com/openmake/openmake_llm/commit/2a7132f904557aa28e1bee0d239a83abfc58c173))
* **ci:** include the TypeScript version in the extractor cache key ([6a69a54](https://github.com/openmake/openmake_llm/commit/6a69a54a3f865a1ab77aa8ba76e51b71f35ae4dd))
* **ci:** parse type-only declarations with TypeScript instead of regex ([08405e5](https://github.com/openmake/openmake_llm/commit/08405e5297c4d0c6faaacb04a5cd0ad522237516))
* **ci:** select consumer tests for type-only dependency changes ([c0a5432](https://github.com/openmake/openmake_llm/commit/c0a5432e9c06aaa63c1f53d8ebcd9bcd8b412866))
* **deps:** patch vulnerable request parsers and kordoc validation ([92294c7](https://github.com/openmake/openmake_llm/commit/92294c7d1dd7ea5e643ae946a23feb7348eeb389))
* integrate cancellation, approval-floor, audit and watchdog follow-ups ([fdcebc9](https://github.com/openmake/openmake_llm/commit/fdcebc900bb8994a7ebc5092a2bfedccd33607c2))
* **mcp:** block git control environment overrides ([520d9df](https://github.com/openmake/openmake_llm/commit/520d9df2d86a276e8e1e7c7c56d586c0e87eb2b0)), closes [#1471](https://github.com/openmake/openmake_llm/issues/1471)
* **mcp:** recheck caller cancellation after every awaited tool boundary ([a47448c](https://github.com/openmake/openmake_llm/commit/a47448c621bcd7cf57d64d5df4addb463f423093))
* **mcp:** reject control env keys before saving manual and git-ingest servers ([eca79b4](https://github.com/openmake/openmake_llm/commit/eca79b40cea5cf5c3cfedbf0b296bd0ded5bb237)), closes [#1471](https://github.com/openmake/openmake_llm/issues/1471)
* **mcp:** separate cancellation from tool faults and clean timeouts ([53d7174](https://github.com/openmake/openmake_llm/commit/53d7174796c7e9858a12f8e04df8203df02c0b33))
* **metrics:** assign collision-free exported family names deterministically ([17762fa](https://github.com/openmake/openmake_llm/commit/17762fa45b30c3d1c4e9869bf88b0856025120f6)), closes [#1477](https://github.com/openmake/openmake_llm/issues/1477)
* **metrics:** keep exported names unique and rate limit scrapes ([6db05f0](https://github.com/openmake/openmake_llm/commit/6db05f03655027e170f7b16e682d50e73935ebd3))
* **metrics:** rate limit /metrics scrapes per IP before auth ([d5128ef](https://github.com/openmake/openmake_llm/commit/d5128ef2586fa5d32cb1aa5e26369df3e45769a2)), closes [#1477](https://github.com/openmake/openmake_llm/issues/1477)
* **omk:** report stalled background loops in /ready smoke failures ([2855e61](https://github.com/openmake/openmake_llm/commit/2855e61b887c66e91ac9b91793f772e6daad70da)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)
* **runtime:** propagate cancellation through chat research and MCP meta calls ([67b6021](https://github.com/openmake/openmake_llm/commit/67b602132cb9ae550b2f5ce6941eebfaeb43e39a))
* **watchdog:** detect stale pending tasks without a live lease ([db52999](https://github.com/openmake/openmake_llm/commit/db52999d4ed73090d40d01b977ace14658b41f6c))
* **watchdog:** detect stale pending tasks without a live lease ([bae3797](https://github.com/openmake/openmake_llm/commit/bae3797cfd5b864e566e65014600498802eed5dc)), closes [#1478](https://github.com/openmake/openmake_llm/issues/1478)


### ♻️ 리팩터링

* **agent-task:** pass the pool to withTransaction without a cast ([4c04ae9](https://github.com/openmake/openmake_llm/commit/4c04ae9021e2e5b9b1819f7bbcc8a174092fb528))

## [1.114.0](https://github.com/openmake/openmake_llm/compare/v1.113.0...v1.114.0) (2026-10-23)


### ✨ 기능

* **agent-task:** concurrency queue on by default in production, optional local LLM semaphore (R1) ([de3ba1a](https://github.com/openmake/openmake_llm/commit/de3ba1ab9f428f87ae6c570475ebc061ffeea55d))
* **agent-task:** retention sweep on by default in production with dry-run and checkpoint compaction (R5) ([601cdb5](https://github.com/openmake/openmake_llm/commit/601cdb51a598e60206b89258957eb825837fd13b))
* **agent-task:** stable-by-default in production — concurrency queue, retention with dry-run and checkpoint compaction, user MCP idle reclaim (W3 R1·R5·R6) ([3763115](https://github.com/openmake/openmake_llm/commit/376311525969a2a4103986ff9cc13b11a005fc56))
* **chat:** approval gate for chat tool calls in production (W3 S3) ([2b1cf86](https://github.com/openmake/openmake_llm/commit/2b1cf867a1a7966c781cd66c1ad31dfb976d4079))
* **chat:** approval policy config and memory-only approval registry for the chat tool loop (S3) ([21a9255](https://github.com/openmake/openmake_llm/commit/21a9255546f7d86e386f88f30ef5e1e69b1ce1fa))
* **chat:** gate chat tool calls with the approval policy and taint rule (S3) ([21b20c3](https://github.com/openmake/openmake_llm/commit/21b20c35d1e6631046d395a73b473e9d322b02b7))
* **chat:** REST and WS surface for chat tool approvals (S3) ([e221163](https://github.com/openmake/openmake_llm/commit/e22116395d81ff5c872f0b4d51324ac25db4d278))
* **mcp:** release user MCP pool on task end and reclaim idle pools (R6) ([67d1dd7](https://github.com/openmake/openmake_llm/commit/67d1dd7d9af6da5befc87ad4d50b4cf04c7c34b3))
* **web:** inline approval card for chat tool calls (S3) ([b78f435](https://github.com/openmake/openmake_llm/commit/b78f4356923e8a98abe812e3dd6b7cae8b54ab68))


### 🐛 버그 수정

* **agent-task:** checkpoint compaction selects only finished tasks past the cutoff, oldest first (R5) ([929fdc0](https://github.com/openmake/openmake_llm/commit/929fdc0dc2ba029234f77217c9123600ec8c1896))
* **agent-task:** warn when retention is on by default, show disabled items in dry-run log (R5) ([5f0e058](https://github.com/openmake/openmake_llm/commit/5f0e0581c065b0b9f496995c1dc04a326b136411))
* **chat:** exclude approval wait from the tool-loop budget, policy none means no chat gate (S3) ([46c3119](https://github.com/openmake/openmake_llm/commit/46c3119f46ea38b55914f8403b76130ff55172db))
* **chat:** reject tool approvals immediately when the client has no approval channel (S3) ([2c8e992](https://github.com/openmake/openmake_llm/commit/2c8e992bc7b10ae1825920a64234835a3decf191))
* **chat:** taint exemption for read-only lookup tools, no repeated waits after a timeout (S3) ([a5d26d4](https://github.com/openmake/openmake_llm/commit/a5d26d47da492f14899a01ab78130dea6dbff4b8))
* **chat:** taint rule skips control tools, abort-specific denied text, timeout guard (S3) ([35ff882](https://github.com/openmake/openmake_llm/commit/35ff88263778de5ad52b393b85b8898f08d446ae))
* **discord-bot:** 생성 파일(/generated)을 API 키로 내려받아 채널에 첨부 ([ddce4b9](https://github.com/openmake/openmake_llm/commit/ddce4b96de084c05eb9a5aaa5caab6f85bfcac61))
* **llm:** preserve tool-call extra_content so Gemini 3 thought signatures survive multi-turn tool calls ([54c77c4](https://github.com/openmake/openmake_llm/commit/54c77c4a78298b945379116e5f8c5df1c1730ba9))
* **llm:** preserve tool-call extra_content so Gemini 3 thought signatures survive multi-turn tool calls ([2b19cf6](https://github.com/openmake/openmake_llm/commit/2b19cf6ba60be64d2d8a19d3b027a3a4520b24c9))
* **mcp:** re-check idle and task refs before reclaiming user MCP servers (R6) ([258294a](https://github.com/openmake/openmake_llm/commit/258294a77ad84e8805c8da8bab1f2818e578d7f9))
* **tool-policy:** treat mcp_call as a third-party tool so the approval gate covers the generic MCP dispatcher (S3) ([f05d99c](https://github.com/openmake/openmake_llm/commit/f05d99cb71c3f2682a05f42e51200513ddab8b7d))
* **web:** inline error on chat approval failure, clear cards on send, chat-specific reject placeholder (S3) ([af45189](https://github.com/openmake/openmake_llm/commit/af4518964c001dfc6a13a7eb69102ef187d6e6ab))

## [1.113.0](https://github.com/openmake/openmake_llm/compare/v1.112.0...v1.113.0) (2026-10-23)


### ✨ 기능

* **auth:** account lockout after repeated failed logins, trusted proxies default to loopback (S7) ([fdac5db](https://github.com/openmake/openmake_llm/commit/fdac5db66a6c7962765dc0e409ec1336c46e8866))
* **security:** W3 PR-E — secure-by-default in production (S2 MCP sandbox, S4 tool-result wrap, S6 egress proxy, S7 account lockout) ([d7f1a52](https://github.com/openmake/openmake_llm/commit/d7f1a52db675ce85f0556a57d32a0fdfa4ba5e2f))


### 🐛 버그 수정

* **auth:** restart failed-login count after a lockout expires, judge lock on the DB clock (S7) ([3f7d399](https://github.com/openmake/openmake_llm/commit/3f7d39923525a670b3dec0ebd138f27bf8b51d36))
* **ci:** close real pg pools after each Jest file so merged-dev checks stop dying at teardown ([e461da9](https://github.com/openmake/openmake_llm/commit/e461da99d48e7da74135294352b6ada7d2712f1e))
* **mcp:** carry sandbox_network when manually connecting a global server (S2) ([30a4613](https://github.com/openmake/openmake_llm/commit/30a461323786feab7406968a184ac1fbc16982df))

## [1.112.0](https://github.com/openmake/openmake_llm/compare/v1.111.0...v1.112.0) (2026-10-22)


### 🐛 버그 수정

* **ci:** map scripts/vllm config to the pipeline suite with real coverage ([3fd0170](https://github.com/openmake/openmake_llm/commit/3fd01703040d64543867cccfaae43d4ad9d08a11))
* **ci:** validate scripts/vllm/litellm.config.yaml and map it to the pipeline suite ([365ebde](https://github.com/openmake/openmake_llm/commit/365ebde59086f96e690618beb1ae0e944df6f4fc))


### ♻️ 리팩터링

* **api:** split agent-task-repository lifecycle queries (max-lines) ([270b9a6](https://github.com/openmake/openmake_llm/commit/270b9a6724790bd1aae189f6944de472b5bf159a))
* **api:** split chat request-handler post-processing helpers (max-lines) ([8c708e4](https://github.com/openmake/openmake_llm/commit/8c708e4a33ce12fd911e6161dd04a725844c8aa7))
* **api:** split four max-lines-bound files ahead of W3 (no behavior change) ([7dd57fd](https://github.com/openmake/openmake_llm/commit/7dd57fd92b4615186becf901f7a3d51872e67147))
* **api:** split task-sandbox sandbox.ts docker CLI and workspace fs helpers (max-lines) ([a832efa](https://github.com/openmake/openmake_llm/commit/a832efa0e366b936d0eb0afe3707c222c83e0f28))
* **api:** split task-sandbox tools browser and delegation tools (max-lines) ([59fb3d3](https://github.com/openmake/openmake_llm/commit/59fb3d38c428db118a694fe695c103c63f07fb42))

## [1.111.0](https://github.com/openmake/openmake_llm/compare/v1.110.0...v1.111.0) (2026-10-22)


### ✨ 기능

* **agent-task:** readiness checks background loops; add agent_task.run/turn spans (R9) ([da52ef9](https://github.com/openmake/openmake_llm/commit/da52ef9c988635f538ced7d866a73581f2b7f1db))
* **agent-task:** record last_progress_at via in-memory tracker and periodic flush (R8) ([7068fe3](https://github.com/openmake/openmake_llm/commit/7068fe386cd77b019cd74d84b05a91f8f6dd6138))
* **agent-task:** stale/queue/model-wait watchdog and five agent-task alert kinds (R8, R9) ([b886618](https://github.com/openmake/openmake_llm/commit/b88661860d9e5efecaa679293052da2f5b64f8ef))
* **monitoring:** expose in-memory metrics as Prometheus text at /metrics behind token or admin (R9) ([6201367](https://github.com/openmake/openmake_llm/commit/620136787b32dd470db517eb0fc5f23b16348747))
* **observability:** W2 — progress watchdog, agent-task alerts, /metrics, readiness, spans (R8, R9) ([c7b9b44](https://github.com/openmake/openmake_llm/commit/c7b9b44c1b3b217fe3ce2aa0475a9ea15f278a7b))
* **security:** audit authz denials, SSRF blocks, blocked tool args and auto-rejected approvals (S10) ([bc9c321](https://github.com/openmake/openmake_llm/commit/bc9c321beff92713e21a69b0ffd4ec91d027e65b))
* **security:** audit BYOK key set/delete and MCP server create/delete/denied; retention for authz_denied (S10) ([42414be](https://github.com/openmake/openmake_llm/commit/42414be388448374e606288203a47b51f8209c03))
* **security:** register security audit actions, shared args hash, non-throwing security audit helper (S10) ([cf47733](https://github.com/openmake/openmake_llm/commit/cf4773332a1369c69f11bb3c1c565cccf88c11e7))
* **security:** W2 — audit security denials, BYOK and MCP server changes (S10) ([f43686e](https://github.com/openmake/openmake_llm/commit/f43686e59f80a0ad6d421c17d5db53e7d95362a5))


### 🐛 버그 수정

* **agent-task:** chat sub-agents skip the approval gate explicitly; S1 docs ([bf58445](https://github.com/openmake/openmake_llm/commit/bf58445baac4ed3c1de0b692a1c6938aad519876))
* **agent-task:** device-park and recovery-limit also handle leased pending rows (R2) ([907930f](https://github.com/openmake/openmake_llm/commit/907930fa78d581133ccf933f170a4e3ba4c152ce))
* **agent-task:** keep recovery limit for leased pending rows; park resume falls back without lease (R2) ([f01dee3](https://github.com/openmake/openmake_llm/commit/f01dee32f216cb6806dfb1c8a038ece662470741))
* **agent-task:** lease claimed pending rows so recovery and lease sweep pick up orphans (R2) ([e4b1da2](https://github.com/openmake/openmake_llm/commit/e4b1da25b54a455d041e6e207ab9513f38a472ad))
* **agent-task:** redispatch orphaned pending successor instead of treating it as alive (R3) ([1cc8a98](https://github.com/openmake/openmake_llm/commit/1cc8a986dde0df9d2a21e576134f25c283bf0ce3))
* **agent-task:** reject approval-floor calls under policy none (S1) ([336cf52](https://github.com/openmake/openmake_llm/commit/336cf529c32db41d8344bd63e1544fc3213d6794))
* **agent-task:** touch progress only after lease; stale query uses newest of progress/updated_at (R8) ([3a00b69](https://github.com/openmake/openmake_llm/commit/3a00b69b290feedc3e838726e752871cd9c84a7f))
* **agent-task:** W1 close gaps — leased pending orphans, successor liveness, abort signal to MCP ([5bc6618](https://github.com/openmake/openmake_llm/commit/5bc66184aa5b0830c1ea35cfa5165c917c3c909a))
* **auth:** API key auth rejects inactive key owner (S5) ([4a5786f](https://github.com/openmake/openmake_llm/commit/4a5786f0dcc42888fae0eead18c6978435f0e403))
* **auth:** API-key auth treats NULL is_active as inactive (S5) ([75022aa](https://github.com/openmake/openmake_llm/commit/75022aaa6623f5513ba45e999d711bdefb58d744))
* **ci:** cover mcp-catalog.routes audit wiring and check related tests on PRs ([1204ccb](https://github.com/openmake/openmake_llm/commit/1204ccb89d0056fc6279831dfe63a42cf4cbd895))
* **ci:** skip non-source files under apps/api/src in changed-feature checks ([c0c4e40](https://github.com/openmake/openmake_llm/commit/c0c4e40368b99a88e82fa83f8200c77f333aa5f1))
* **ci:** skip non-source files under apps/api/src in changed-feature checks ([ceadb6d](https://github.com/openmake/openmake_llm/commit/ceadb6d038bff09a1e4cb79fc1320ac424fd815c))
* **ci:** skip non-source files under packages/ in changed-feature selection ([83e54db](https://github.com/openmake/openmake_llm/commit/83e54db7f70e290fe48031e1dc91228cc7639955))
* **ci:** skip non-source files under packages/ in changed-feature selection ([a647093](https://github.com/openmake/openmake_llm/commit/a6470930db4245c78f96ccd089d902022f49c657))
* **mcp:** propagate AbortSignal from agent task loop to external MCP tool calls (R4) ([52f10b5](https://github.com/openmake/openmake_llm/commit/52f10b5804d2ee4e410f08fbfd43abcf7bedc7db))
* **mcp:** route MCP server audit through runtime-ports/audit-port (add-on boundary) ([a079ee4](https://github.com/openmake/openmake_llm/commit/a079ee42c13b4cf204fde8d5553418fad954d6f0))
* **monitoring:** recovery_limit alert bypasses type-level cooldown so every task is reported (R9) ([7769d7e](https://github.com/openmake/openmake_llm/commit/7769d7ea0bcc94e3300b0428a7ef7ecce08da977))
* **observability:** stale threshold 30m with pre-tool touch, escape Prometheus labels, window gauges for summaries, drop unused index (R8, R9) ([814c6b5](https://github.com/openmake/openmake_llm/commit/814c6b5267e828262fa452a203e950f9571ca8a2))
* **security:** audit URL rejections as ssrf_blocked only for SSRF guard errors (S10) ([cde4005](https://github.com/openmake/openmake_llm/commit/cde4005c4f502b2447f952bd1162735dcbef2ae9))
* **security:** distinguish anonymous actor, cap resourceId, guard args hash; add MCP route audit wiring tests (S10) ([5113fe0](https://github.com/openmake/openmake_llm/commit/5113fe0b167b76b7bf8481e1affadc1c49728ae3))
* **security:** escape webhook payload tag, widen spawn env denylist, guard guest session meta (S12) ([d286464](https://github.com/openmake/openmake_llm/commit/d286464e3ededa41c1dcd2b7c01a17579d8ead49))
* **security:** graceful callers use tryDecryptToken (S9 follow-up) ([3d49211](https://github.com/openmake/openmake_llm/commit/3d49211447b7850e8cacc451b0020c859f9c395b))
* **security:** token crypto fails closed outside dev/test (S9) ([03dc8a9](https://github.com/openmake/openmake_llm/commit/03dc8a98d18b136b12e4a25bd072d011619d277d))
* **security:** W1 close gaps — approval floor under none, inactive API-key owner, token crypto fail-closed, S12 ([b36bc41](https://github.com/openmake/openmake_llm/commit/b36bc418c7ffdb61065c42735307866bd4b6f8db))

## [1.110.0](https://github.com/openmake/openmake_llm/compare/v1.109.1...v1.110.0) (2026-10-22)


### ✨ 기능

* **env:** add 'omk dev sync' and run it before 'dev up' ([c749be6](https://github.com/openmake/openmake_llm/commit/c749be61517b7588d51d18a618c084dd9b8f75cf))
* **env:** add 'omk dev sync' and run it before 'dev up' ([f909046](https://github.com/openmake/openmake_llm/commit/f909046f308482b298a4971504c2a9f974c07cf0))

## [1.109.1](https://github.com/openmake/openmake_llm/compare/v1.109.0...v1.109.1) (2026-10-21)


### 🐛 버그 수정

* **env:** wake release-verified right after human approve ([5d2d391](https://github.com/openmake/openmake_llm/commit/5d2d391478e8b3da82d20f2d43381ee113c71b41))
* **env:** wake release-verified right after human approve ([057975a](https://github.com/openmake/openmake_llm/commit/057975a296c7bd8d30bfeaac425ca2f783ccdcad))
* **release:** let metadata gate accept lockfile workspace versions ([708841c](https://github.com/openmake/openmake_llm/commit/708841cf3a3cc6db4c975248d24fd7ad0b4326d4))
* **release:** let metadata gate accept lockfile workspace versions ([2e908ca](https://github.com/openmake/openmake_llm/commit/2e908cac428934e1b08565b7a9547143ca6df414))

## [1.109.0](https://github.com/openmake/openmake_llm/compare/v1.108.1...v1.109.0) (2026-10-21)


### ✨ 기능

* **agent-task:** 실시간 작업 화면 조회 라우트(소유자 전용) ([143476a](https://github.com/openmake/openmake_llm/commit/143476a104d0209eb1eb3bcff7bd6374a78dde3e))
* **agent-task:** 실시간 작업 화면(브라우저·터미널) ([7052ac4](https://github.com/openmake/openmake_llm/commit/7052ac4a537613335576f04547d320e9a2bdb2f7))
* **web:** 작업 상세 오른쪽에 실시간 작업 화면 패널 ([bbb9453](https://github.com/openmake/openmake_llm/commit/bbb94538eb527b9377574037961afa9ca14cd263))


### 🐛 버그 수정

* **agent-task:** 기준점·체인 스냅숏에서 내부 숨김 파일 제외 ([336f0a8](https://github.com/openmake/openmake_llm/commit/336f0a837f5ebcbb651c2655423815f655b5e0e1))
* **agent-task:** 실시간 터미널 기록 쓰기의 심링크·FIFO 차단 ([71b4267](https://github.com/openmake/openmake_llm/commit/71b4267c78d1a0c083b536e5c5c0fbbb4fbd0769))
* **agent-task:** 실시간 터미널 기록을 bash 명령으로 한정하고 표식·임시 파일 정리 ([75d8e4b](https://github.com/openmake/openmake_llm/commit/75d8e4b0b749a5fb2ce7cfd4f6caddc7133c2393))
* **agent-task:** 실시간 화면 응답 크기 줄이기 — 명령 길이 제한·같은 화면 재전송 생략 ([52d5241](https://github.com/openmake/openmake_llm/commit/52d524192beffd75684fe0da6dae233caf9ee63c))
* **agent-task:** 실시간 화면·넘겨받기 대상 재확인, 승인 시험 DB 대기 ([a4e9ec2](https://github.com/openmake/openmake_llm/commit/a4e9ec25b1717fab746cb6fcdb928a9195f3aa63))
* **agent-task:** 저장된 browser 절차 재생에도 실시간 화면 설정 싣기 ([ae45713](https://github.com/openmake/openmake_llm/commit/ae45713ca1ec96290a722c72ef85045364286cde))
* **storage:** 만료 타이머 unref·시험의 저장소 백엔드 고정 ([4c41ae2](https://github.com/openmake/openmake_llm/commit/4c41ae202398d4e789d17ebf6df008cf726d9420))
* **storage:** 메모리 저장소 만료가 24.8일을 넘으면 즉시 지워지던 문제 ([24803c0](https://github.com/openmake/openmake_llm/commit/24803c0a8c955c593532410c4d9c9249645c543f))
* **storage:** 메모리 저장소 만료가 24.8일을 넘으면 즉시 지워지던 문제 ([7bcc3c2](https://github.com/openmake/openmake_llm/commit/7bcc3c23fa4149ad1043f2e324a8fdfb2a5fd8db))
* **task-runtime:** 짧은 브라우저 실행에도 마지막 화면을 남긴다 ([839cc41](https://github.com/openmake/openmake_llm/commit/839cc41da1e33e172737f9ccd626d7e25caca74b))
* **task-runtime:** 짧은 브라우저 실행에도 마지막 화면을 남긴다 ([961c84b](https://github.com/openmake/openmake_llm/commit/961c84b8791a866ff750437cdcd0cdcb6fd2117b))
* **task-runtime:** 화면 전송 정리에도 상한을 두고 늦은 마지막 쓰기를 막는다 ([8ad13ae](https://github.com/openmake/openmake_llm/commit/8ad13aeda472bb995ffb24e1295c879cf332c41d))
* **web:** 넘겨받기 버튼 대상 재확인 — 탭이 다시 보이면 이어서 확인 ([f2287d1](https://github.com/openmake/openmake_llm/commit/f2287d1414470e389724ec95a572c235a972e472))
* **web:** 실시간 작업 화면 — 대상일 때만 두 칸 배치, 일시 오류에도 패널 유지 ([1366119](https://github.com/openmake/openmake_llm/commit/1366119b36728002de30a4956cb22777acc8a3ef))
* **web:** 실시간 터미널 — 맨 아래 근처일 때만 새 출력을 따라간다 ([505d987](https://github.com/openmake/openmake_llm/commit/505d9873d06bb8100cbe87bb3920f3e890ceeb8f))
* **web:** 진행 중 작업의 실시간 화면·넘겨받기 대상 여부를 다시 확인 ([aa5a367](https://github.com/openmake/openmake_llm/commit/aa5a367bc9fbcc2b940d4e32eaabf0dd185f3054))

## [1.108.1](https://github.com/openmake/openmake_llm/compare/v1.108.0...v1.108.1) (2026-10-21)


### 🐛 버그 수정

* **web:** add missing eval runner label for pack runs ([9ace327](https://github.com/openmake/openmake_llm/commit/9ace32724eead226357066ae08a7ce0ec67bf6d2))
* **web:** add missing eval runner label for pack runs ([51217c4](https://github.com/openmake/openmake_llm/commit/51217c4ab7b40c9918fb5151a1e946b867ff813e))

## [1.108.0](https://github.com/openmake/openmake_llm/compare/v1.107.3...v1.108.0) (2026-10-20)


### ✨ 기능

* **ci:** run only declared changed functional scenarios ([09046fd](https://github.com/openmake/openmake_llm/commit/09046fd853bcb7ddf32c6912990ccaef2ccfbc44))
* **pipeline:** connect eight-stage verification and delivery flow ([f92e5ac](https://github.com/openmake/openmake_llm/commit/f92e5ac8b4d7aaaaad20bc18b3bdbf5afc165255))
* **pipeline:** connect staged checks and verified release automation ([d516a38](https://github.com/openmake/openmake_llm/commit/d516a38fa399925e9ec1ffaab3fc3c4a2f1ad298))


### 🐛 버그 수정

* **ci:** check protected API and preserve cleanup diagnostics ([e7d7b0e](https://github.com/openmake/openmake_llm/commit/e7d7b0e092b45bdd0aa23ab9a1fdbad512c91ce4))
* **ci:** document external Colima guard Node resolver argument ([61da827](https://github.com/openmake/openmake_llm/commit/61da8273e653efd8bafc72a3024960ea49e410e4))
* **ci:** map host setup and monitoring contract checks ([a54b906](https://github.com/openmake/openmake_llm/commit/a54b9061599c559725679341097783cb037ff776))
* **ci:** map host setup and monitoring contract checks ([d9bfeac](https://github.com/openmake/openmake_llm/commit/d9bfeac84f14ce23d50f8ba85ab958860e4bea70))
* **ci:** poll exiting processes and clarify shell fixture commands ([16727de](https://github.com/openmake/openmake_llm/commit/16727de311093a11b648618f3a5e4e73c5186271))
* **ci:** recognize completed owned zombie groups on macOS ([dcb745b](https://github.com/openmake/openmake_llm/commit/dcb745b0673123184f2b3ce535398f520e85b191))
* **deps:** patch markdown-it reference parsing vulnerability ([2c43f12](https://github.com/openmake/openmake_llm/commit/2c43f1223d7fa9dafe034e5063a5f6ad8f6d97c5))
* **deps:** patch markdown-it reference parsing vulnerability ([ee408a4](https://github.com/openmake/openmake_llm/commit/ee408a42e20ee5ab0405448efe8bc868b973fcee))
* **deps:** patch markdown-it smartquotes advisory ([f2f9b2a](https://github.com/openmake/openmake_llm/commit/f2f9b2a7b5c7b2b2ca5a4c6e9e2fec2d24151ceb))
* **mcp:** correct monitoring contracts and metric labels ([e145142](https://github.com/openmake/openmake_llm/commit/e1451429b0441d72d30cb4159aa0b5c3bcbb7d1b))
* **pipeline:** bind immediate merges and clean cancelled validation runs ([5dfd21a](https://github.com/openmake/openmake_llm/commit/5dfd21af8106002b4ee0fe325f2235a1bcebb0d5))
* **pipeline:** preserve main comparison ref in disposable checkout ([a954aa0](https://github.com/openmake/openmake_llm/commit/a954aa0963f6bf3c86231de4ff9e062472afaf2e))
* **pipeline:** preserve main ref in disposable CI checkout ([e95e78e](https://github.com/openmake/openmake_llm/commit/e95e78eeb8f3656c4b487d127cba6e0463b37931))
* reconcile macOS Colima hosts and correct MCP monitoring ([a1a99e2](https://github.com/openmake/openmake_llm/commit/a1a99e2ea2ef22fb97a4189a43938289abd9936f))
* **setup:** preserve legacy agents and escape plists across Bash versions ([562f43c](https://github.com/openmake/openmake_llm/commit/562f43ccfdbce2f072ce097d16759efd99a51fac))
* **setup:** quarantine preboot Colima PID metadata safely ([59f43ef](https://github.com/openmake/openmake_llm/commit/59f43ef5c8caaf1df8ef8243839874d146195cca))
* **setup:** reconcile macOS Docker tooling with dedicated Colima ([8a06d31](https://github.com/openmake/openmake_llm/commit/8a06d31505eb080461b44cc3da26a2248a1a33b3))
* **setup:** restore saved PM2 apps after macOS login ([7957ffe](https://github.com/openmake/openmake_llm/commit/7957ffe23c8de36f1a0977992933eaae24b40cf4))
* **setup:** run Colima boot guard with owner Node runtime ([244a37e](https://github.com/openmake/openmake_llm/commit/244a37ef2d9d921832fff2fc802a066962dac107))


### ♻️ 리팩터링

* **monitor:** move external QA and monitor contract to separate repository ([a152005](https://github.com/openmake/openmake_llm/commit/a152005a06d8a16a99b7555c04524ff158845c15))
* **monitor:** separate monitor-owned QA source and contract ([39573b6](https://github.com/openmake/openmake_llm/commit/39573b6e164b43a107f331a647f61378f301aac7))

## [1.107.3](https://github.com/openmake/openmake_llm/compare/v1.107.2...v1.107.3) (2026-10-20)


### 🐛 버그 수정

* **agent:** reconcile incomplete reports with execution evidence ([8c4fd17](https://github.com/openmake/openmake_llm/commit/8c4fd1773ae827c384e47016999b13beed47c59a))
* **agent:** reconcile incomplete reports with execution evidence ([5bb0156](https://github.com/openmake/openmake_llm/commit/5bb0156cd004b0c1b87b9630c0f3f0f6e8b224d3))

## [1.107.2](https://github.com/openmake/openmake_llm/compare/v1.107.1...v1.107.2) (2026-10-20)


### 🐛 버그 수정

* **agent-task:** preserve failed files and ground chain completion ([c22938c](https://github.com/openmake/openmake_llm/commit/c22938c87a87b4d1dcd9806b96a5029599a7557d))
* **agent-task:** preserve failed files and ground chain completion ([356a9b8](https://github.com/openmake/openmake_llm/commit/356a9b8214b0dfc0bf79b96eca5ce1c2e0c48363))
* **agent-task:** promote chain completion and file preservation fixes ([fb518b0](https://github.com/openmake/openmake_llm/commit/fb518b08526c1126e8cfb1a83e411ef978aae400))

## [1.107.1](https://github.com/openmake/openmake_llm/compare/v1.107.0...v1.107.1) (2026-10-20)


### 🐛 버그 수정

* **artifacts:** promote hidden-install media delivery repair ([20df85b](https://github.com/openmake/openmake_llm/commit/20df85b057f8f7c4ffea2ebdcabd244b3bf0b2a0))
* **artifacts:** serve authorized files from hidden install roots ([3ee96f9](https://github.com/openmake/openmake_llm/commit/3ee96f9155ac28a8f95677596aa725abe187a4e5))
* **artifacts:** serve authorized media from hidden install roots ([b2db27e](https://github.com/openmake/openmake_llm/commit/b2db27e9486307b1c3d95268e32203446764cb47))
* **mcp:** deliver chat media through account-owned artifacts ([78f3b79](https://github.com/openmake/openmake_llm/commit/78f3b79a7ddc6874c6406f1cfb73a852824b3e95))
* **mcp:** promote account-owned chat media delivery ([f0bb96f](https://github.com/openmake/openmake_llm/commit/f0bb96f85b0ac61c6453f1c9bf7080c449d76541))
* **mcp:** save chat media as account-owned artifacts ([fd753a0](https://github.com/openmake/openmake_llm/commit/fd753a08601f7042a020f707300fcf816bc5c8e3))

## [1.107.0](https://github.com/openmake/openmake_llm/compare/v1.106.2...v1.107.0) (2026-10-19)


### ✨ 기능

* use Colima exclusively for macOS OpenMake runtime ([6c65f32](https://github.com/openmake/openmake_llm/commit/6c65f324eb1dd3ada59086281a5c33e2de9a98e4))


### 🐛 버그 수정

* clarify sourced toolchain function for installer lint ([23fa0af](https://github.com/openmake/openmake_llm/commit/23fa0afdbd3f49c2a2ed0144ae38986b6282b82a))
* **env:** align artifact viewer data paths with backend ([59e4e4b](https://github.com/openmake/openmake_llm/commit/59e4e4b43a1512d37707f4a27953b3fa79855b46))
* **env:** update 가 package-lock.json 변경을 받으면 deploy 전에 의존성을 설치한다 ([9bdef5d](https://github.com/openmake/openmake_llm/commit/9bdef5d840bfca3ad77cebb13470e1608364d3c8))
* **env:** update 가 package-lock.json 변경을 받으면 deploy 전에 의존성을 설치한다 ([7c64643](https://github.com/openmake/openmake_llm/commit/7c64643fd0734820c8fb9e3e45a285b92cf069f5))
* **mcp:** isolate playwright server and add ffprobe ([2afe7db](https://github.com/openmake/openmake_llm/commit/2afe7db23732cf5621e5887021aaecf621ae0ac7))
* **mcp:** keep Chromium state writable in readonly sandbox ([1f0e938](https://github.com/openmake/openmake_llm/commit/1f0e938c5f858b30063d23d6b57937ef2dca9851))
* unify Colima selection and guard existing installation data ([66f1a5c](https://github.com/openmake/openmake_llm/commit/66f1a5c4ce3de82d8a6792a95830cd1135171bad))

## [1.106.2](https://github.com/openmake/openmake_llm/compare/v1.106.1...v1.106.2) (2026-10-19)


### 🐛 버그 수정

* **addons:** 실패 상태가 아닐 때는 상태 전환 사유를 실패 사유로 저장·노출하지 않는다 ([ed4da16](https://github.com/openmake/openmake_llm/commit/ed4da166b5066119a4a94136af3388c238eb107a))
* **addons:** 실패 상태가 아닐 때는 상태 전환 사유를 실패 사유로 저장·노출하지 않는다 ([ea2f895](https://github.com/openmake/openmake_llm/commit/ea2f89519f2175cfc38fb1c108bd590d91fadd56))
* **bench:** startSerialPoller 는 tick 의 동기 throw 도 거부로 바꿔 폴링을 이어 간다 ([f1b24e7](https://github.com/openmake/openmake_llm/commit/f1b24e78c53dcd5693c59524e7e6bb21a2bc1f2b))
* **deps:** align js-yaml API v5 with scoped legacy override ([2623093](https://github.com/openmake/openmake_llm/commit/2623093e156faa384f919aec9f7f3793dbda6a11))
* **deps:** install js-yaml 5.5.0 for API while preserving legacy overrides ([a78085e](https://github.com/openmake/openmake_llm/commit/a78085e57e628145c6d0338a4e295fa9dc919d0b))
* **release,bench:** 검토 보류 minor 5건 — anchor 줄 읽기·늦은 spawn error·poller 동기 throw·bridge 테스트 가짜 시계 ([fca93e3](https://github.com/openmake/openmake_llm/commit/fca93e3c7f651ae1335e3f3a981d20c437d98199))
* **release:** correct counts anchors and clean up surviving process groups ([cd0b972](https://github.com/openmake/openmake_llm/commit/cd0b9725ab6a8266ef8bb6ffcc789c345016b395))
* **release:** parse summary whitespace and finish process group cleanup ([df976bc](https://github.com/openmake/openmake_llm/commit/df976bc934de181a5840d06e28744a921e21c48d))
* **release:** 줄바꿈으로 시작하는 anchor 도 매치한 줄을 읽고, spawn 뒤 error 는 프로세스 그룹을 끝낸다 ([b1ffddd](https://github.com/openmake/openmake_llm/commit/b1ffddd31aa803a271f509ac899b1c8a800d9d47))

## [1.106.1](https://github.com/openmake/openmake_llm/compare/v1.106.0...v1.106.1) (2026-10-18)


### 🐛 버그 수정

* **web:** 관리자 영역의 없는 add-on 경로가 200 대신 404 를 낸다 ([fc02206](https://github.com/openmake/openmake_llm/commit/fc022064f341afcabc70ca4fe9142930017f7700))
* 남은 결함 3건 — 첫 실행 테스트의 .env 쓰기 · CI 밖 MCP DB 테스트 · 관리자 없는 경로 200 ([f62b855](https://github.com/openmake/openmake_llm/commit/f62b855b1b305c8efd40d1bc935575a41a5e6616))

## [1.106.0](https://github.com/openmake/openmake_llm/compare/v1.105.4...v1.106.0) (2026-10-18)


### ✨ 기능

* **addons:** add-on 데이터 모듈 — 사용자 삭제·내보내기·보존 정리의 add-on 소유 데이터는 그 add-on 이 맡고, 꺼져 있어도 지킨다 ([2fee1a9](https://github.com/openmake/openmake_llm/commit/2fee1a955cc989171065d818baf1a8314da962f0))


### 🐛 버그 수정

* **addons:** Base·add-on 경계 공백 보완 — 작업 도구 실행 게이트·웹 화면 레지스트리·모두 끈 배포 테스트·래칫 확장 ([ea8f2e9](https://github.com/openmake/openmake_llm/commit/ea8f2e9769e57ccb74966f6a32e0b852a65ad2bc))
* **addons:** 부팅에 실패한 add-on 은 DB 에서 다시 켜도 재시작 전까지 실패로 판정한다 ([a41df2a](https://github.com/openmake/openmake_llm/commit/a41df2a00c26b4f10d8bb6aed308a104d2dc14ab))
* **addons:** 에이전트 작업 기여 도구도 호출마다 add-on 실행 게이트를 거친다 ([6a11cf4](https://github.com/openmake/openmake_llm/commit/6a11cf41707e7c1a799d09c4d44f6c8a7b62c5b6))
* **addons:** 요청 게이트가 DB 의도 위에 이 프로세스의 준비 상태를 겹친다 ([c05255d](https://github.com/openmake/openmake_llm/commit/c05255ddee1a148b861283c2fde0cb59c8a5a2de))
* **addons:** 조직 정책을 확인하지 못하면 add-on 사용권을 허용으로 읽지 않는다 ([6ce5865](https://github.com/openmake/openmake_llm/commit/6ce58659e907dc69dd96fede513d525f2024180e))
* **backup:** 공유 백업 폴더에서 다른 인스턴스의 백업을 지우거나 복원하지 않는다 ([b2de90d](https://github.com/openmake/openmake_llm/commit/b2de90d5b3106262614b216968e3ee8838bd0e26))
* **deploy:** 오프라인 번들·canary 롤백 스냅샷에 workspace 패키지 산출물을 싣는다 ([4925723](https://github.com/openmake/openmake_llm/commit/4925723520b96ee076cc86ba8f553181a2e00afd))
* **install:** Linux 재설치에서 대체한 웹 포트를 OMK_WEB_PORT 에도 남긴다 ([1c3610f](https://github.com/openmake/openmake_llm/commit/1c3610f10e98761194def28a50fee4aca26418ac))
* **install:** 실패 배포 재시도의 잘못된 성공 기록·uninstall 비대화형 자동 삭제 승인 ([0f111ba](https://github.com/openmake/openmake_llm/commit/0f111ba995fc218364ef3ab6aa37b89543e46027))
* **knowledge:** Space 연결 대화의 메모리 격리를 데이터 모듈로 옮겨 env 로 Knowledge 를 꺼도 유지한다 ([7a65936](https://github.com/openmake/openmake_llm/commit/7a6593659eb41f9baa4fa21e5d4bc637be0e736f))
* **knowledge:** 조직 Space 작업의 실행 재검사를 접수 때 저장한 조직으로 한다 ([1f20070](https://github.com/openmake/openmake_llm/commit/1f20070bcc62319c9d6c774bde5bbe7ce9e7b931))
* **omk:** 릴리스 환경의 배포 스모크는 채팅 대신 쓰기 없는 /ready 로 연결을 확인한다 ([472527b](https://github.com/openmake/openmake_llm/commit/472527b575c13ae92c440d9ca08dd9bbec39cb1d))
* **omk:** 실패한 갱신의 재시도가 배포를 생략하고 예전 빌드를 통과로 기록하지 않게 한다 ([a57f060](https://github.com/openmake/openmake_llm/commit/a57f060007aa897568f398cf7decd96deaed70d1))
* **uninstall:** 비대화형 입력을 삭제 승인으로 보지 않고, 무엇이든 지우기 전에 한 번 확인한다 ([0c51417](https://github.com/openmake/openmake_llm/commit/0c51417ce1e2ac542b4b858ed3c617ac4c05fb95))
* 외부 리뷰 잔여 7건 — 백업·오프라인 번들·조직 사용권·부팅 실패 판정·Linux 포트·문서 ([1c19f26](https://github.com/openmake/openmake_llm/commit/1c19f262b117ccb88c6e8d6526121283f602a2f2))
* 운영 스모크는 쓰기 없는 /ready 로 · 요청 게이트는 이 프로세스의 준비 상태까지 본다 ([561a350](https://github.com/openmake/openmake_llm/commit/561a35038d4ed61ee526db73f509d471a9b79d3d))


### ♻️ 리팩터링

* **addons:** MCP·스킬의 저장과 화면을 mcp-runtime·skill-runtime add-on 이 소유한다 ([bd6af41](https://github.com/openmake/openmake_llm/commit/bd6af41f3f7e15064ebb9e61446dc9bb57363129))
* **addons:** 확장 플랫폼의 스킬·MCP 저장을 add-on 데이터 모듈의 저장 연산으로 — Base 의 add-on 소유 테이블 SQL 0건 ([34444e7](https://github.com/openmake/openmake_llm/commit/34444e7e8fa033e6a9b97ea85a8111f5da2e3e32))
* **mcp:** add-on 만 쓰던 MCP 저장소·스키마·프로토콜 상수를 mcp-runtime 으로 옮긴다 ([4581fb7](https://github.com/openmake/openmake_llm/commit/4581fb7d0266fdb2ba04fda8d1668466a0a6d5e8))
* **skills:** 스킬 저장소와 절차 스킬 저장을 skill-runtime 으로 옮기고 Base 는 스킬 포트를 거친다 ([f49af15](https://github.com/openmake/openmake_llm/commit/f49af1546ec98c171e77c3458f0e364c4fd0fa12))
* **web:** add-on 화면을 레지스트리로 등록하고 Base 의 add-on 직접 import 를 막는다 ([d58292b](https://github.com/openmake/openmake_llm/commit/d58292b7c5925d029fdfa5f95266a3c66bcadbfb))
* **web:** 딥리서치 화면을 deep-research add-on 소유로 옮기고 허브 탭 확장점을 둔다 ([f555de9](https://github.com/openmake/openmake_llm/commit/f555de93adbf8546a6735fb579a188155f825c6a))
* **web:** 스킬·MCP 화면을 skill-runtime·mcp-runtime 웹 add-on 으로 옮긴다 ([6f0d61a](https://github.com/openmake/openmake_llm/commit/6f0d61a8308ef7a79045aa636679dd5517911001))

## [1.105.4](https://github.com/openmake/openmake_llm/compare/v1.105.3...v1.105.4) (2026-10-18)


### 🔧 기타

* **release:** 컴패니언 0.3.7·0.1.8 게시분을 서버 릴리스에 포함 ([490f925](https://github.com/openmake/openmake_llm/commit/490f925b34e30081fdee28935c553216ce498cfb))

## [1.105.3](https://github.com/openmake/openmake_llm/compare/v1.105.2...v1.105.3) (2026-10-17)


### 🐛 버그 수정

* **infra:** node 버전을 .node-version 하나로 고정하고 설치·배포·빌드에서 검사 ([cf6f829](https://github.com/openmake/openmake_llm/commit/cf6f82983862ce2d3d6aba4be88cb8b183890d27))
* **infra:** node 버전을 .node-version 하나로 고정하고 설치·배포·빌드에서 검사 ([26ef579](https://github.com/openmake/openmake_llm/commit/26ef5798b58404c17218eb481b5950af7f65c391))

## [1.105.2](https://github.com/openmake/openmake_llm/compare/v1.105.1...v1.105.2) (2026-10-17)


### 🐛 버그 수정

* **agent-tasks:** 체크포인트 분기 뒤 부모 작업 상태가 남지 않게 ([51f99d5](https://github.com/openmake/openmake_llm/commit/51f99d52805377f374292110603b041a18cd400d))

## [1.105.1](https://github.com/openmake/openmake_llm/compare/v1.105.0...v1.105.1) (2026-10-16)


### 🐛 버그 수정

* promote backup ignore and quick-start review fixes ([9b7b601](https://github.com/openmake/openmake_llm/commit/9b7b60104fa1c126dd66115751e06d662bd53772))


### ♻️ 리팩터링

* **web:** 빠른 시작 카드 키를 id 로 줄이고 테스트 범위를 그리드로 좁힘 ([abe5c48](https://github.com/openmake/openmake_llm/commit/abe5c4886ce10f895ac36b2446f89d40dfb021f9))

## [1.105.0](https://github.com/openmake/openmake_llm/compare/v1.104.1...v1.105.0) (2026-10-16)


### ✨ 기능

* **web:** explain chat quick-start cards ([1af20e1](https://github.com/openmake/openmake_llm/commit/1af20e13d469f3b28868669d500b7f57e6244567))
* **web:** explain chat quick-start cards ([df1165a](https://github.com/openmake/openmake_llm/commit/df1165ae4bc2a21a015f4b3bb5e4ef01e3dd755e))
* **web:** promote quick-start card descriptions to main ([7b7775b](https://github.com/openmake/openmake_llm/commit/7b7775b54d47dc03783479c25a4199228deda1ab))

## [1.104.1](https://github.com/openmake/openmake_llm/compare/v1.104.0...v1.104.1) (2026-10-16)


### 🐛 버그 수정

* **security:** safeFetch 가 redirect:'manual'·'error' 를 존중 — MCP SDK same-origin 리다이렉트 정책 우회 차단 ([617eb52](https://github.com/openmake/openmake_llm/commit/617eb5243783e4ec2cb7ed85843ec991f75edc99))
* **security:** safeFetch 가 redirect:'manual'·'error' 를 존중 — MCP SDK same-origin 리다이렉트 정책이 우회되지 않게 ([8fdf032](https://github.com/openmake/openmake_llm/commit/8fdf032224ac389739d9deb4412fbd26f6d0167c))

## [1.104.0](https://github.com/openmake/openmake_llm/compare/v1.103.0...v1.104.0) (2026-10-16)


### ✨ 기능

* **addons:** 2차 묶음 1·2 — lease 상실 재선점 attempts 상한, 부팅 실패 add-on ADDON_FAILED 구분 ([fdd9f3d](https://github.com/openmake/openmake_llm/commit/fdd9f3d9ba2fb21f290d4946f44b5617ee3e3bfd))
* **addons:** 2차 묶음 3 — 순수 동기 채팅 훅의 턴 게이트(상태 캐시) + 턴 시작 캐시 적재 ([49e749b](https://github.com/openmake/openmake_llm/commit/49e749be69d379f7a955fc2cfff17fdf2aebf223))
* **addons:** add-on 수명주기 — stop/drain/resume 계약, 시작 실패 회수, 토글·종료 반영(Knowledge·MCP 편입) ([4e157fc](https://github.com/openmake/openmake_llm/commit/4e157fce5b49d869d6c8088c06d3153cfa88ae96))
* **addons:** add-on 수명주기 기록 — 시작 시간 제한, 시작 실패 역순 회수, 정지·재개·전체 정지 ([fec5bdc](https://github.com/openmake/openmake_llm/commit/fec5bdc843ce75ef2c8c6d485beb53fe8ba0e27f))
* **addons:** Skill 시드 중단 신호, MCP 런타임 handle, 선택 add-on 을 끈 기본 채팅 fixture ([ec141e7](https://github.com/openmake/openmake_llm/commit/ec141e7ad4b6d30b4e4a8b4718b7eb795a639a20))
* **addons:** 계약 패키지·경계 ratchet·Base 데이터 포트·CI DB 테스트(로드맵 작업 6·7) ([4a6691a](https://github.com/openmake/openmake_llm/commit/4a6691a256c6d1520c6cd6e0ca5e6279a4b4a08b))
* **addons:** 관리자 토글을 같은 프로세스 런타임에 반영 — disabled 는 drain 정지, enabled 는 resume ([7842d9d](https://github.com/openmake/openmake_llm/commit/7842d9d151076fa19ae3b92a7ce4caeb11de08f3))
* **addons:** 런타임 수명주기 계약 — AddonRuntimeHandle·호스트 타이머·정지 상태 ([df8f035](https://github.com/openmake/openmake_llm/commit/df8f035ac2b19024a7ab63037d3db1696705117a))
* **addons:** 부팅 실패 add-on 을 ADDON_FAILED(503) 로 구분 — 라우트·채팅 훅·웹 문구 ([7e34bcb](https://github.com/openmake/openmake_llm/commit/7e34bcb84110fe1947ac77034af5bc7ee192944b))
* **addons:** 순수 동기 채팅 훅도 상태 캐시로 턴마다 게이트 ([f273aa9](https://github.com/openmake/openmake_llm/commit/f273aa90f8fdb099432ff4288b5abe7663314d28))
* **addons:** 종료 경로에 add-on 런타임 정지(drain) 단계 — 에이전트 작업 정리 뒤, DB 풀 종료 앞 ([a34304e](https://github.com/openmake/openmake_llm/commit/a34304e55d719b616292d2c94e62b47c35ddefa3))
* **addons:** 채팅 기능 훅 게이트에 조직 사용권 축 추가 — 라우트와 같은 판정 ([8c30065](https://github.com/openmake/openmake_llm/commit/8c30065ecb2f708f750cde8da905a3d4fd6c11a0))
* **bench:** API 부하 harness 와 기준선 비교(D6) ([6416051](https://github.com/openmake/openmake_llm/commit/6416051e17bd94e0c1d07b2985dcdc258bc0efa7))
* **contracts:** 계약 패키지 @openmake/plugin-contracts — 수명주기·활성 상태·매니페스트·기여 DTO ([50fb065](https://github.com/openmake/openmake_llm/commit/50fb065476362d7a90cda7a77aa186e507c9b2ac))
* **extensions:** 권한 상태 판정 순수 함수 — 레거시 보존, 초과분만 차단 ([80cdb96](https://github.com/openmake/openmake_llm/commit/80cdb968a61241250b661b33af6edbe4a3c71e0d))
* **extensions:** 설치·업데이트가 권한 상태를 판정·저장하고 초과분만 막는다 ([31e0c72](https://github.com/openmake/openmake_llm/commit/31e0c72cb91dab5c7cc8111e3df76d690c2258e8))
* **extensions:** 설치형 확장 권한 상태 — 레거시 보존·초과분만 재승인(마이그레이션 190, API, 웹) ([f4994d7](https://github.com/openmake/openmake_llm/commit/f4994d7abc80919769278a55f41bc04dcf3d29c2))
* **extensions:** 설치형 확장 권한 상태 열(마이그레이션 190)과 저장소 ([8bfa404](https://github.com/openmake/openmake_llm/commit/8bfa404d64498c28b116afbda64616f9d05aafb7))
* **extensions:** 확장 권한 조회·재승인·철회 API ([9e80160](https://github.com/openmake/openmake_llm/commit/9e80160df5179007a1a6c1f6b4d6719692745de1))
* **knowledge:** /api/health knowledge 절과 롤백 훈련 스크립트, 두 모드 결과 비교 ([f837151](https://github.com/openmake/openmake_llm/commit/f837151f316c0a9ea99402101b01852f4932cf7f))
* **knowledge:** 수집 worker 를 add-on 수명주기에 편입 — stop-admission·drain·resume ([06ec5d0](https://github.com/openmake/openmake_llm/commit/06ec5d073ffd8845bad9c23cd80fbd727ec52850))
* **knowledge:** 수집 worker 별도 프로세스 — workers/knowledge-worker 진입점, PM2 openmake-knowledge-worker ([3887b85](https://github.com/openmake/openmake_llm/commit/3887b85ce14cc771150fe2c44012231fbee94845))
* **knowledge:** 수집 worker 잔여 — 접수 actor·claim 재검사·취소·소비자 모드·별도 프로세스·롤백 훈련 ([7166d7b](https://github.com/openmake/openmake_llm/commit/7166d7b72fa2474aea4f1e5a64ee320490f03c1f))
* **knowledge:** 수집 소비자 모드 — claim 이 DB knowledge_worker_mode 와 대조, external 이면 API poller 없음 ([3de0ece](https://github.com/openmake/openmake_llm/commit/3de0ecec4d1de51a94449f9cf93b5061bd62300d))
* **knowledge:** 수집 작업 접수에 actor·정책 revision, claim 때 add-on 상태·사용권 재검사 ([8c4ffb7](https://github.com/openmake/openmake_llm/commit/8c4ffb7256dcfbc7fe0d1a05fad8d956941c4557))
* **knowledge:** 수집 작업 취소 — POST /api/knowledge/jobs/:id/cancel, heartbeat 감지, fence 안 cancelled ([c627340](https://github.com/openmake/openmake_llm/commit/c627340b55c7d777391816a807b9e4743ddc1cc6))
* **knowledge:** 작업 큐 마이그레이션 004 — actor·취소 열, worker 모드 단일 행, heartbeat 표 ([c67aa2a](https://github.com/openmake/openmake_llm/commit/c67aa2aecf8c08d1b5bad9314b8882723fa118b1))
* **lint:** add-on → Base 내부 import ratchet 과 계약 패키지 경계 규칙 ([bbb2b50](https://github.com/openmake/openmake_llm/commit/bbb2b50ea009f8e7c088d413625ea68fe2a31d33))
* **migrations:** migrate:addons CLI, 테스트 DB 에 코어+add-on 마이그레이션 적용 ([1440588](https://github.com/openmake/openmake_llm/commit/144058849fe85d6d8fd3a0d97328b8d4d017221f))
* **web:** 확장 권한 상태 배지·영향 안내·재승인 버튼 ([957c61f](https://github.com/openmake/openmake_llm/commit/957c61fa3f0df7fb3f8642e81c14dcfa823d2d6b))


### 🐛 버그 수정

* **addons:** handle 없는 런타임 토글은 상태 유지, 시작 시간 초과 뒤 늦은 handle·등록 회수 ([79c55ef](https://github.com/openmake/openmake_llm/commit/79c55ef5e95dba7cb8387d89a1dc05c2c6783fe5))
* **addons:** 런타임 진입점 없는 add-on 의 토글은 unchanged — 재시작 안내는 진입점 있는 미기동 add-on 만 ([1da177d](https://github.com/openmake/openmake_llm/commit/1da177dc15cedd156fdc0ff2c4b1dff96c339f0f))
* **addons:** 수명주기 기다림 상한 — 타이머 상한 2^31-1, 보상·종료의 stop·정리 함수에 시간 제한 ([affe56a](https://github.com/openmake/openmake_llm/commit/affe56afc7b9e4af57b7ec0fa6ac09ec6ccaa135))
* **addons:** 전체 정지 예산을 정지·정리 함수 전체의 단일 마감으로 — 종료 단계 상한이 정확히 budgetMs ([a8bafe2](https://github.com/openmake/openmake_llm/commit/a8bafe29487013ac4b9bb917aa745d3f29cdaee1))
* **addons:** 캐시 비우기 세대 카운터, 작업 런타임 생성 전 상태 적재 — 검토 후속 ([1d8193b](https://github.com/openmake/openmake_llm/commit/1d8193b1e64663e9ee0087770c6bf5bd15b68f39))
* **addons:** 턴 시작에 add-on 상태 캐시 적재, 비우기는 만료로 — 동기 훅 게이트가 REST 경로에서도 듣게 ([529fda7](https://github.com/openmake/openmake_llm/commit/529fda76687a435ff4fafa28b4ab7c5d9040fb2a))
* **api:** /api/health 가 DB 에 닿지 않게 관리자 여부를 서명된 JWT 로만 판단 ([f431ff6](https://github.com/openmake/openmake_llm/commit/f431ff659089a79ca0a4ab732a713fb4cd65f501))
* **api:** /api/health 선택 인증 래퍼가 동기 미들웨어·동기 throw 도 받는다 ([789ee47](https://github.com/openmake/openmake_llm/commit/789ee475b5c0b5fb0de3181db16c6f62ff5c4e5a))
* **api:** /api/health 의 선택 인증 DB 오류는 500 대신 게스트로 응답 ([428c62d](https://github.com/openmake/openmake_llm/commit/428c62d6c5dcb6144765f6abe23b7db965b49a5d))
* **bench:** RSS 표본을 한 번에 하나만 보낸다(겹침 방지) ([84d4e52](https://github.com/openmake/openmake_llm/commit/84d4e522734093f0b83446e0ba7e364d58f8c6d3))
* **bench:** settle 인자 오류는 exit 2, 비교 열쇠에 runtime·environment, RSS 실패 표본 기록 ([0fe5a5a](https://github.com/openmake/openmake_llm/commit/0fe5a5a28396db64e3c88e684bee518189570d2e))
* **bench:** 깨진 기준선으로 비교가 통과하지 않게 막는다 ([6f31410](https://github.com/openmake/openmake_llm/commit/6f31410fa23bebf037c5d5e4173ed82571e85787))
* **bench:** 측정 전 settle 대기(--settle, 기본 90초) — 부팅 피크 RSS 가 기준선을 오염시키지 않게 ([40838d7](https://github.com/openmake/openmake_llm/commit/40838d74ec32eb10a57888c7765ab6001a9f2bbc))
* **bridge:** hello 타이머가 연 소켓에만 보내고 끊기면 취소 — 재연결 소켓에 중복 hello 방지 ([0d557ab](https://github.com/openmake/openmake_llm/commit/0d557ab80520cd4b1d0ebfbc657a4d3774f6d631))
* **bridge:** hello 타이머를 연 소켓에만·끊기면 취소, 연결 테스트 실시간 대기를 fake timers 로 ([831c6a3](https://github.com/openmake/openmake_llm/commit/831c6a37bf377d0c56dcbb4c8a16b52ba1f6800b))
* **contracts:** 매니페스트 entry.workers 를 가변 배열 DTO 로 — Base zod 타입과 동등 ([91dd2d6](https://github.com/openmake/openmake_llm/commit/91dd2d63791fd202e902c356f5ba6efd4d2389a0))
* **e2e:** 경계 e2e — afterAll 복원을 실패 경로에서도 보장하고 Knowledge 출처만 센다 ([15c57a8](https://github.com/openmake/openmake_llm/commit/15c57a85d5c408b805285ce751ecb92d93d5762e))
* **e2e:** 경계 e2e 대상 가드·afterAll 시간 예산·Space 삭제 대체, 승격 SQL 의 tier 제거 ([54b8fd9](https://github.com/openmake/openmake_llm/commit/54b8fd974455d043fc1101fb0610b77b46435b81))
* **e2e:** 대상 baseURL 규칙을 e2e-target.ts 한 곳에서 쓴다 ([2b09203](https://github.com/openmake/openmake_llm/commit/2b092032fd9aaa0feb35667092ab27a777118db4))
* **e2e:** 픽스처 DB 를 TEST_DATABASE_URL(_test)로만 — 개발 DB 로 대체하지 않는다 ([b0975a0](https://github.com/openmake/openmake_llm/commit/b0975a0c5cc502d7a7ab9d2c62dc90f04a22e664))
* **extensions:** 권한 상태를 확장 행 쓰기와 같은 문장으로 저장한다 ([316273a](https://github.com/openmake/openmake_llm/commit/316273abc5e1c1c6080ea7e89f7c5dd899149a06))
* **extensions:** 바뀐 것 없는 권한 철회는 저장·감사 없이 현재 상태를 돌려준다 ([164bbfd](https://github.com/openmake/openmake_llm/commit/164bbfdbf05f2e83e1795b6a550d9a6030a5d012))
* **extensions:** 업데이트 도중 철회를 덮어쓰지 않고, 철회 뒤 MCP 제한 실패를 재시도할 수 있게 한다 ([4849ab5](https://github.com/openmake/openmake_llm/commit/4849ab52ca9619884f7c41fa1e6db32a42d7db62))
* **knowledge:** claim 진행 중 정지되면 집은 작업을 실행하지 않고 lease 반납 ([e1125fe](https://github.com/openmake/openmake_llm/commit/e1125febc280baaaa4823bc0fef1bb74a9129521))
* **knowledge:** lease 상실로 반복 재선점된 작업에 attempts 상한 적용 ([4503a93](https://github.com/openmake/openmake_llm/commit/4503a9396d2ff32e43730783d698eb53486c2bfd))
* **knowledge:** worker 기동 스키마 대기 — 조회 오류는 exit 1, 행 없음만 78 ([d43f07f](https://github.com/openmake/openmake_llm/commit/d43f07f400f411501f92fe9e3841d43def89fb32))
* **knowledge:** worker 기동 스키마 확인을 포트 경유로 — add-on 이 migration_versions 를 직접 읽지 않음 ([054c708](https://github.com/openmake/openmake_llm/commit/054c7082fb8b2f1f7374fc6cbdcbb5e524b095b9))
* **knowledge:** 롤백 훈련 스크립트 — .env 목표값 검사·인스턴스 앱 이름·복구 안내 ([d4f5439](https://github.com/openmake/openmake_llm/commit/d4f54398b6b35a03259413bf920f04daefaabddb))
* **knowledge:** 별도 worker 프로세스 로그 파일을 API 와 분리 ([e359ea8](https://github.com/openmake/openmake_llm/commit/e359ea82bff2965884735a7882fc7ab1944d0dad))
* **knowledge:** 세션 updated_at·제목 null 유지, 바인딩 소유 확인을 actor 범위 exists 로 ([44839a9](https://github.com/openmake/openmake_llm/commit/44839a91fdd200cc0907b535eb45cdb22583d318))
* **knowledge:** 잃은 lease 를 heartbeat 가 다시 늘리지 않게 — 정지 반납 뒤 바로 다시 집히도록 ([c7e0cc4](https://github.com/openmake/openmake_llm/commit/c7e0cc4181d4db81ae26859489ed6d61a9ee5fa4))
* **knowledge:** 판정 대기 중 정지·판정 예외 때 집은 작업을 실행하지 않고 lease 반납 ([0d0ad72](https://github.com/openmake/openmake_llm/commit/0d0ad7238ad06d83840b81f289ca880bfea851fb))
* **plugins:** C5 후속 — db-tests 집계·DB 없는 /api/health·e2e 픽스처 _test 가드·bench 깨진 기준선 방지 ([bc1f489](https://github.com/openmake/openmake_llm/commit/bc1f489ef79464f4c43482391ec3c9697aaf82cc))
* **plugins:** C5 후속 2 — RSS 샘플러 겹침·runner UTF-8/spawn 오류·commands 검증·e2e baseURL 단일화 ([7b83dcf](https://github.com/openmake/openmake_llm/commit/7b83dcf6cfe0643e19eb1c4b58e6f892443ed761))
* **release:** db-tests 요약 줄 anchor 가 줄 전체를 덮게 하고 검증 추가 ([33aec52](https://github.com/openmake/openmake_llm/commit/33aec527d153f37ce2ce0fe9aac8d05d1e257ad0))
* **release:** 드릴 dry-run 도 KNOWLEDGE_DRILL_ENV_FILE 을 증거 디렉터리로 — 저장소 .env 를 읽지 않게 ([2321d80](https://github.com/openmake/openmake_llm/commit/2321d80336764faac7a7528e14d14bcf885da693))
* **release:** 멀티바이트 디코딩·spawn 실패·commands 검증 보강 ([32d125c](https://github.com/openmake/openmake_llm/commit/32d125c32a6030f55537392a80dfbda2ee7a1d94))
* **release:** 섞인 git SHA 를 모두 적고 판단 대기로, 입력 오류 exit 2, 청크 경계 마스킹 ([ca9dc59](https://github.com/openmake/openmake_llm/commit/ca9dc597277dbf26ad08928b839c6f6d36d755bb))
* **web:** Knowledge 실패 사유 CANCELLED·ADDON_NOT_ENTITLED 문구 ([39687a1](https://github.com/openmake/openmake_llm/commit/39687a1f88b1b49ff598715677880064ca5723dc))


### ♻️ 리팩터링

* **addons:** Base 공개 계약 타입을 @openmake/plugin-contracts 로 — facade 재수출 ([3cdd491](https://github.com/openmake/openmake_llm/commit/3cdd491c1641cb0d87868f1893d2011a7a635b5c))
* **auth:** verifyToken·verifyTokenSignature 공용 서명 검증 helper 추출 ([ed906cb](https://github.com/openmake/openmake_llm/commit/ed906cb95cd7f45116ad7bddcc8f70df372eba6d))
* **knowledge:** 대화 세션 조회를 Base 데이터 포트로 — add-on 의 Base 테이블 SQL 0 ([b8f756e](https://github.com/openmake/openmake_llm/commit/b8f756ef09cb9e7c92b945ae3412a72605cddb78))

## [1.103.0](https://github.com/openmake/openmake_llm/compare/v1.102.3...v1.103.0) (2026-10-15)


### ✨ 기능

* **addons:** add-on 실행 정책 통일 — 확인 불가 503, 채팅 기능 훅 게이트, 설계 문서 정리 ([b712bf3](https://github.com/openmake/openmake_llm/commit/b712bf33b1260549d4bad9cb3337f3076174bf77))
* **addons:** strict 켜짐 판정 readAddonEnabledStrict — 조회 실패를 켜짐으로 읽지 않는다 ([33af461](https://github.com/openmake/openmake_llm/commit/33af4610ad1794d5cf20de081ddecbe5afdaee8d))
* **addons:** 기여 오케스트레이션 도구도 실행 시점에 add-on 게이트를 거친다 ([f1501ca](https://github.com/openmake/openmake_llm/commit/f1501ca36f0890aa303c5b6eadd83c78c1816bee))
* **addons:** 사용권 판정에 state-unknown 추가 — 조회 실패를 허용으로 읽지 않는다 ([4bca5f4](https://github.com/openmake/openmake_llm/commit/4bca5f4a4d78898abbe6230d441cf0243f15bc41))
* **addons:** 채팅 기능 훅 게이트 — 관리자가 끈 add-on 의 prepareTurnContext 를 턴마다 건너뛴다 ([ec309ad](https://github.com/openmake/openmake_llm/commit/ec309ad638d96cf62029a65c6f3aacc8d7740c06))
* **knowledge:** JobLease·assertLeaseHeld — 확정 쓰기까지 fencing token 을 끌고 가는 lease 문맥 ([9336e50](https://github.com/openmake/openmake_llm/commit/9336e503278e153c82eaa35679bdb46db6b544fc))
* **web:** Knowledge 목록이 '관리자가 중지'(404)와 '일시 확인 불가'(503)를 구분해 보여 준다 ([218c8bf](https://github.com/openmake/openmake_llm/commit/218c8bf07807b2a363f962dd68589a1b2b55886d))


### 🐛 버그 수정

* **addons:** 게이트 보강 — optionalAuth 거절·이중 전송 가드, 게이트를 턴 시간 상한 안으로 ([c9c1b12](https://github.com/openmake/openmake_llm/commit/c9c1b12f4c362a9193146db3ce4ef71d01b20617))
* **addons:** 라우트 게이트 확인 불가는 통과 대신 503 ADDON_STATE_UNKNOWN ([ecd4f71](https://github.com/openmake/openmake_llm/commit/ecd4f71015d5d52ddc95792ec543d9a28b3725f2))
* **knowledge:** rechunk 의 새 버전 INSERT 도 lease 검사와 같은 트랜잭션으로 ([ceb0fdc](https://github.com/openmake/openmake_llm/commit/ceb0fdc885a33b99d16fb898f90a0a40176298a1))
* **knowledge:** reindex 전환·배치 삽입과 rechunk·cleanup 도 lease 검사 뒤에만 쓴다 ([8065725](https://github.com/openmake/openmake_llm/commit/8065725c9a53faf2cd1da3dc702c8ca1159df709))
* **knowledge:** worker heartbeat 0행을 lease 상실로 처리하고 핸들러에 lease 를 넘긴다 ([22674c9](https://github.com/openmake/openmake_llm/commit/22674c97b3fb3cdc05d3a39f596439128a56ce45))
* **knowledge:** worker 결과 쓰기 fencing — lease 를 잃은 실행자의 청크·ready·failed·index 전환 거절 ([d830a75](https://github.com/openmake/openmake_llm/commit/d830a75faeb00478d4b2bc0dd2d941c86e80ed32))
* **knowledge:** 수집 파이프라인의 청크 교체·임베딩·게시를 lease 검사 뒤에만 쓴다 ([10f36ac](https://github.com/openmake/openmake_llm/commit/10f36ac31673466ca5a452ce6a467a53449b0349))

## [1.102.3](https://github.com/openmake/openmake_llm/compare/v1.102.2...v1.102.3) (2026-10-15)


### 🐛 버그 수정

* **web:** 넘겨받기 차단 주소 안내 문구와 돌려주기 직후 409 소음 제거 ([b4ded3a](https://github.com/openmake/openmake_llm/commit/b4ded3ad22f45f31a19a7a64ea173eaae891acb4))
* **web:** 넘겨받기 차단 주소 안내 문구와 돌려주기 직후 409 소음 제거 ([895e7d5](https://github.com/openmake/openmake_llm/commit/895e7d54709624d4b5ec5de88a999e6f49c4b397))

## [1.102.2](https://github.com/openmake/openmake_llm/compare/v1.102.1...v1.102.2) (2026-10-15)


### 🐛 버그 수정

* **discord-bot:** 마크다운 표를 굵은 제목 + 목록으로 바꿔 게시 ([5dd312f](https://github.com/openmake/openmake_llm/commit/5dd312fecdf29c35b2bb664c176e21bc195f1689))
* **discord-bot:** 마크다운 표를 굵은 제목 + 목록으로 바꿔 게시 — Discord 가 표를 렌더하지 않아 열이 공백으로 붙어 보이던 것 ([7ac8be9](https://github.com/openmake/openmake_llm/commit/7ac8be9eddc20fbc7cb02bfbbb67cd3f33584566))
* **discord-bot:** 채팅 응답 아티팩트 첨부 이름을 디스코드가 보존하는 글자로 ([c1617da](https://github.com/openmake/openmake_llm/commit/c1617da69cf34c714e4c9abaa70563a82f04a785))
* **discord-bot:** 채팅 응답 아티팩트 첨부 이름을 디스코드가 보존하는 글자로 ([d84c2a8](https://github.com/openmake/openmake_llm/commit/d84c2a85dfaeec31c602d21a47a4c1b858ad83e5))
* **discord-bot:** 표 변환 리뷰 반영 — 닫는 펜스 판정, 머리 행 보존, 이어쓰기 행, 변환 순서와 세션 이력 원문 ([4a9833d](https://github.com/openmake/openmake_llm/commit/4a9833dfdce01c4bd16626909daea7f8ef10e240))

## [1.102.1](https://github.com/openmake/openmake_llm/compare/v1.102.0...v1.102.1) (2026-10-15)


### 🐛 버그 수정

* **agent-task:** 이미지 입력 작업에서 vision 미지원 외부 모델은 내부 모델로 시작 ([3d4fa28](https://github.com/openmake/openmake_llm/commit/3d4fa28e9e158e4f1794396f5f675eeb425bd301))
* **agent-task:** 이미지 입력 작업에서 vision 미지원 외부 모델은 내부 모델로 시작 ([b36c791](https://github.com/openmake/openmake_llm/commit/b36c791e416ed5bbed3caef28baf201daf36f37c))
* **discord-bot:** 산출물 첨부 이름을 ASCII 로, 완료 본문의 자리표시자를 첨부 안내로 바꾼다 ([49e9917](https://github.com/openmake/openmake_llm/commit/49e9917152e4634f9ba266ff0af512f0d4501cd8))
* **discord-bot:** 산출물 첨부 이름을 ASCII 로, 완료 본문의 자리표시자를 첨부 안내로 바꾼다 ([3528f3f](https://github.com/openmake/openmake_llm/commit/3528f3f8bb931253691aee758de37aab56542602))

## [1.102.0](https://github.com/openmake/openmake_llm/compare/v1.101.0...v1.102.0) (2026-10-14)


### ✨ 기능

* **discord-bot:** 작업 완료 게시에 산출물을 파일로 첨부 ([8c6d652](https://github.com/openmake/openmake_llm/commit/8c6d65264b67817aca72ee7819353feaac664473))
* **discord-bot:** 작업 완료 게시에 산출물을 파일로 첨부 — 자리표시자뿐인 결과가 "(결과 본문 없음)" 으로 보이던 것 ([377ced6](https://github.com/openmake/openmake_llm/commit/377ced6a7dab0deaf2438d57e9597d420f5989d5))
* **discord-bot:** 작업 완료 게시에 작업 공간 산출물 파일도 첨부 ([ce3d666](https://github.com/openmake/openmake_llm/commit/ce3d6663ab96e4e2d1c392ba48a5ecae092ab98d))
* **discord-bot:** 작업 완료 게시에 작업 공간 산출물 파일도 첨부 — file_ops 로 쓴 파일이 빠지던 것 ([1f8affc](https://github.com/openmake/openmake_llm/commit/1f8affc6e22da265143dcc9db25bdaee2b1ee24a))


### 🐛 버그 수정

* **agent-task:** [#1301](https://github.com/openmake/openmake_llm/issues/1301) 잔여 정리 — 600줄 여유, 인계 사유 문구, 세그먼트 시간 상한, 목록 세그먼트 수 ([61c388b](https://github.com/openmake/openmake_llm/commit/61c388b821de992af9fe05f0832c7cbfb4e67efd))
* **agent-task:** 목록 카드의 체인 세그먼트 수를 서버 집계로 ([e504fd8](https://github.com/openmake/openmake_llm/commit/e504fd87b95ce6493d922418f1f133a5797e8b7b))
* **agent-task:** 세그먼트 시간 상한을 체인 남은 시간으로 묶어 마지막 세그먼트가 체인 상한을 넘지 않게 ([9c826c0](https://github.com/openmake/openmake_llm/commit/9c826c09a8f393c2e12722b2044850bfa92e74e7))
* **agent-task:** 승인·거절·답변의 결정자를 agent_task_approvals.decided_by 에 기록 ([4ac4642](https://github.com/openmake/openmake_llm/commit/4ac46423b72e370bdffdb3b46138c6dacddfca27))
* **agent-task:** 승인·거절·답변의 결정자를 agent_task_approvals.decided_by 에 기록 ([f600596](https://github.com/openmake/openmake_llm/commit/f600596a79ff3c0d67fab102c2400aa3722000a2))
* **agent-task:** 업로드 파일 이름을 200바이트로 잘라 ENAMETOOLONG 방지(확장자 보존) ([2ac39b0](https://github.com/openmake/openmake_llm/commit/2ac39b09fcf4a28cbd83ae86e713ebeb18c60e3e))
* **agent-task:** 인계 턴 프롬프트의 사유 문구를 실제 이어가기 사유로 ([4191589](https://github.com/openmake/openmake_llm/commit/41915890650a871a150afa4eb55f1894315728ef))
* **agent-task:** 절차 스킬 비밀 값 검사 — URL·dialog 검사, 토큰 형식·pass/pwd 키 추가, 환경 참조 식 오탐 제거 ([1b91b2f](https://github.com/openmake/openmake_llm/commit/1b91b2fb35a795f9f10a2224eb576516ee11cdb6))
* **agent-task:** 절차 스킬 비밀 값 검사 결함 5건과 업로드 파일 이름 길이(ENAMETOOLONG) 수정 ([22c038c](https://github.com/openmake/openmake_llm/commit/22c038c97875881adea3cb141debbc22697d78a8))
* **agent-task:** 체인 폭주 가드 — 도구 없는 텍스트 답은 세그먼트 진행으로 보지 않는다 ([513fb88](https://github.com/openmake/openmake_llm/commit/513fb88fe685dd95109187920378fe243fbea820))
* **agent-task:** 체인 폭주 가드 — 도구 없는 텍스트 답은 세그먼트 진행으로 보지 않는다 ([59b769e](https://github.com/openmake/openmake_llm/commit/59b769e3fd3388bc2c3196f743885de63bb8fe26))


### ♻️ 리팩터링

* **agent-task:** AgentTaskService·agent-task-repository 600줄 상한 여유 확보 — 실행 소유권·체크포인트 저장소, 턴 응답 처리 분리 ([9d36b42](https://github.com/openmake/openmake_llm/commit/9d36b42fc54912ca5b654e247b2ed67086af1718))

## [1.101.0](https://github.com/openmake/openmake_llm/compare/v1.100.3...v1.101.0) (2026-10-14)


### ✨ 기능

* **agent-task:** 생성 API 가 longRunning 체인 예산을 받는다 — 기능 게이트·역할·절대 상한 ([2d2132f](https://github.com/openmake/openmake_llm/commit/2d2132fca6d88f70c410efec35a1b201e3aedf8f))
* **agent-task:** 실행 루프가 장기 실행 작업을 후속 세그먼트로 잇는다 — 작업 공간 보존·종료 알림 억제 ([5f56a51](https://github.com/openmake/openmake_llm/commit/5f56a51056cc2fd580fa03cd30f99b710ed35d2e))
* **agent-task:** 이어가기 모듈 — 인계 턴·작업 공간 스냅숏·후속 작업 생성(멱등 선점)·디스패치 ([ba2d063](https://github.com/openmake/openmake_llm/commit/ba2d063eae21ba98c713c1a14a3a54b5b0219351))
* **agent-task:** 장기 실행 작업과 후속 작업 체인 — 상한에 닿으면 끝내는 대신 인계 요약·작업 공간을 넘겨 이어간다 ([a27523a](https://github.com/openmake/openmake_llm/commit/a27523ac7fe624a56bb5998260ef8fcd328cce9e))
* **agent-task:** 장기 실행 체인 설정·마이그레이션 188·타입 ([7af0907](https://github.com/openmake/openmake_llm/commit/7af090734280475a006b6681a7ec4abebe152c89))
* **agent-task:** 저장소 — 체인 열 쓰기, 이어가기 선점, 체인 취소 표식, 체인 목록 ([20fe169](https://github.com/openmake/openmake_llm/commit/20fe1696cde3b9c0ff10687a3665974325520b5b))
* **agent-task:** 조회 응답의 chain 블록, ?chain= 세그먼트 목록, 취소 시 체인 취소 표식 ([4934830](https://github.com/openmake/openmake_llm/commit/4934830d5c3c97fbcffbbefacd175ff601a15c1c))
* **agent-task:** 턴 게이트가 장기 실행 작업의 상한 사유를 이어가기로 돌린다 — 컨텍스트 사용률 포함 ([6e2b3c8](https://github.com/openmake/openmake_llm/commit/6e2b3c8f2068c7586bea80ddf92509342f28ab9d))
* **api:** /api/v1/chat/completions 에 files 첨부 확장 — 문서 텍스트 추출을 REST 로 개방 ([c9cfb7e](https://github.com/openmake/openmake_llm/commit/c9cfb7e50337e1897a4a02d820905c2ed65151fb))
* **chat,discord-bot:** 채팅 첨부를 위임 작업에 전달, /task 첨부 옵션, REST 텍스트 첨부 디코딩 ([01ae98f](https://github.com/openmake/openmake_llm/commit/01ae98f8500a3b8c6f699c3768d5047e5cf9096a))
* **chat:** 채팅 턴 첨부를 delegate_agent_task 작업의 input_files·images 로 전달 ([7120047](https://github.com/openmake/openmake_llm/commit/7120047ae3a39fd804a7dafa54618c537d59e115))
* **discord-bot:** /task 에 첨부 옵션 — 내려받아 작업 생성 files·images 로 전달 ([2ba5fc7](https://github.com/openmake/openmake_llm/commit/2ba5fc7073177e980646a5204e70d76803b223cb))
* **discord-bot:** 작업 감시기가 이어진 후속 세그먼트를 같은 진행 메시지로 따라간다 ([35f0677](https://github.com/openmake/openmake_llm/commit/35f0677655f6a82300743e09fa42b6f31949b29f))
* **discord-bot:** 채널 첨부(이미지·문서)를 백엔드로 전달해 분석 ([b489722](https://github.com/openmake/openmake_llm/commit/b4897226c53dbc68c26134e2ddc89f544c79b697))
* **discord-bot:** 채널 첨부(이미지·문서)를 백엔드로 전달해 분석 ([b676f91](https://github.com/openmake/openmake_llm/commit/b676f914ac2e04dec93615cbba52a9af591dccd5))
* **discord-bot:** 채팅에서 위임한 백그라운드 작업을 봇이 지켜보다 결과를 채널에 올린다 — REST 응답에 agent_tasks 확장 ([866ded0](https://github.com/openmake/openmake_llm/commit/866ded065058488c4480d8a3e26275f85715473e))
* **discord-bot:** 채팅에서 위임한 백그라운드 작업을 봇이 지켜보다 결과를 채널에 올린다 — REST 응답에 agent_tasks 확장 ([5674609](https://github.com/openmake/openmake_llm/commit/567460936acb23f6572f599687e9fc386087f4ea))
* **web:** 에이전트 작업 화면에 장기 실행 체인 — 루트로 접기, 이어짐 배지, 체인 사용량 ([334bb1a](https://github.com/openmake/openmake_llm/commit/334bb1aeee3c6bd76530d853577d82117524621c))


### 🐛 버그 수정

* **agent-task:** 마이그레이션 189 — 옛 188 로 생긴 continued_by FK 제거, 미사용 remainingMs 정리 ([961f914](https://github.com/openmake/openmake_llm/commit/961f914fbf6151f35d71bd9ad10166e71d4f51a0))
* **agent-task:** 이어가기 — 준비·디스패치 실패 시 후속을 failed 로 닫고 선점 되돌리기, 인계 턴 중 취소 재확인 ([c1715ae](https://github.com/openmake/openmake_llm/commit/c1715ae253accdc29d59d0fa9ecd4cb2929178f7))
* **agent-task:** 이어가기 실패 시 같은 턴을 종전 마무리 턴으로 — 체인을 끄고 게이트 재판정 ([d841959](https://github.com/openmake/openmake_llm/commit/d841959be81a836744cc7be63832ef79885ed21c))
* **agent-task:** 진행 없는 세그먼트는 이어가지 않음(폭주 방지), 후속에 승인 정책·추론 수준 전달, 건너뜀 사유 로그 ([26a26ec](https://github.com/openmake/openmake_llm/commit/26a26eccafe418ca04cc2672da859329b330047b))
* **agent-task:** 최종 검토 — 선점 FK 순서, 세그먼트 시간 예산, 체인 취소가 실행 중 세그먼트를 멈춤, 선점 실패 시 기존 후속 따라가기 ([261889d](https://github.com/openmake/openmake_llm/commit/261889d99219bf3c4d755b77f0fd10ffd2d990ca))
* **api:** /api/v1/chat/completions 본문 상한 30mb — 봇 첨부 합계 20MB 의 base64 팽창 수용 ([26936e9](https://github.com/openmake/openmake_llm/commit/26936e99c25279d2f1a58e5b806b9479b818f1cc))
* **api:** 레이트 리미터가 API 키 Bearer 를 JWT 로 검증해 매 요청 경고 찍던 소음 제거 ([d8856d4](https://github.com/openmake/openmake_llm/commit/d8856d4ca3327eec46560eed61940e653e27cd30))
* **api:** 레이트 리미터가 API 키 Bearer 를 JWT 로 검증해 매 요청 경고 찍던 소음 제거 ([4db5469](https://github.com/openmake/openmake_llm/commit/4db54693ed50473da6e35861021bcc9e39f5ce34))
* **api:** 레이트 리미터가 Bearer API 키를 IP 로 세고 /api/v1 을 이중 적용하던 결함, 일일 한도 초기화를 한국 자정으로 ([4087c58](https://github.com/openmake/openmake_llm/commit/4087c589fd618e7d9436c8fdda3ab02c0ac30580))
* **api:** 레이트 리미터가 Bearer API 키를 IP 로 세고 /api/v1 을 이중 적용하던 결함, 일일 한도 초기화를 한국 자정으로 ([d852c6e](https://github.com/openmake/openmake_llm/commit/d852c6efb02f3632f54df4724831a7b9c573406b))
* **api:** 명시적 아티팩트 요청이 백그라운드 위임·MCP 생성 도구로 이탈해 산출물이 채팅에 안 오던 문제 ([73597df](https://github.com/openmake/openmake_llm/commit/73597df63221ca361eed1a08928b487be41d81a2))
* **api:** 명시적 아티팩트 요청이 백그라운드 위임·MCP 생성 도구로 이탈해 산출물이 채팅에 안 오던 문제 ([6196837](https://github.com/openmake/openmake_llm/commit/6196837ea9b54ecf475e9d68e26938062995bc58))
* **api:** 모델이 MCP 서버 이름을 도구로 부르면 서버::도구 후보를 안내 — 운영 하루 13건 턴 낭비 ([38ab15d](https://github.com/openmake/openmake_llm/commit/38ab15dce1746aa0ca51e02dcfbccf9137bf34e6))
* **api:** 모델이 MCP 서버 이름을 도구로 부르면 서버::도구 후보를 안내 — 운영 하루 13건 턴 낭비 ([4ac2b38](https://github.com/openmake/openmake_llm/commit/4ac2b3877f42f0a892aa38fb4f686f4e097334e4))
* **api:** 아티팩트·중단 후속 — 에이전트 작업 프롬프트 충돌 분리, 배정 안내 정리, 중단 사용량 코드, 자체 tools 경로 중단 가드 ([09b7cb9](https://github.com/openmake/openmake_llm/commit/09b7cb91f390a55c10fd1d67a99ed2743c7e1b94))
* **api:** 아티팩트·중단 후속 — 에이전트 작업 프롬프트 충돌 분리, 배정 안내 정리, 중단 사용량 코드, 자체 tools 경로 중단 가드 ([1913fc8](https://github.com/openmake/openmake_llm/commit/1913fc87db5362fb2f44e38149f39b32a11ac953))
* **api:** 클라이언트가 끊은 요청을 계속 처리하던 결함 — 중단 뒤 도구 실행·추가 턴·잘린 본문 저장 차단 ([940ac4c](https://github.com/openmake/openmake_llm/commit/940ac4cefb27200f55b699159fcec79cb90b34ce))
* **api:** 클라이언트가 끊은 요청을 계속 처리하던 결함 — 중단 뒤 도구 실행·추가 턴·잘린 본문 저장 차단 ([8182b2c](https://github.com/openmake/openmake_llm/commit/8182b2cf3e9fc7919e0302b4edcd892af9544585))
* **chat:** REST files[] 의 텍스트 파일(csv·txt·md·json 등)을 content 로 디코딩 — 바이너리 메타로만 들어가던 공백 ([f7e2b26](https://github.com/openmake/openmake_llm/commit/f7e2b26ac4052d91aaaa66677fbbe5c728fdd5db))
* **discord-bot:** 세그먼트를 넘길 때 진행 메시지에 '작업 완료'가 잠깐 보이던 것 — 이어가기 판정을 진행 표시 앞으로 ([a131e5e](https://github.com/openmake/openmake_llm/commit/a131e5e925556f00820ef0ecf843085719c6902e))
* **discord-bot:** 응답 제한 시간 초과를 사용자가 알 수 있는 안내로 바꾸고 기본 제한 시간을 10분으로 ([e37dfc6](https://github.com/openmake/openmake_llm/commit/e37dfc6bb63c1237a2c760b36531965caa741e12))
* **discord-bot:** 응답 제한 시간 초과를 사용자가 알 수 있는 안내로 바꾸고 기본 제한 시간을 10분으로 ([ba3ab4d](https://github.com/openmake/openmake_llm/commit/ba3ab4db974cbb8f828fb78d4c2f633c58a685b3))
* **mcp-runtime:** 브라우저 uvx MCP 서버는 스폰 전 같은 venv 로 playwright install chromium ([942e1b1](https://github.com/openmake/openmake_llm/commit/942e1b148ee2ece4bf927ef443c2759207958584))
* **mcp-runtime:** 브라우저 uvx 서버는 스폰 전 같은 venv 로 playwright install chromium — 리비전 드리프트로 google_search 가 죽던 문제 ([f7d6ab4](https://github.com/openmake/openmake_llm/commit/f7d6ab4efcf1dc50d5b2da6dc84257da53033a66))
* **ops-metrics:** provider 사용량 집계에서 클라이언트 중단(CLIENT_ABORTED)을 오류와 분리 ([27df7f6](https://github.com/openmake/openmake_llm/commit/27df7f6335a6ac87d691c3a586f8b95283c6d0ff))
* **ops-metrics:** provider 사용량 집계에서 클라이언트 중단(CLIENT_ABORTED)을 오류와 분리 ([f1b6444](https://github.com/openmake/openmake_llm/commit/f1b6444f3bd2e7b1403c76978217fa2c1cb542cd))

## [1.100.3](https://github.com/openmake/openmake_llm/compare/v1.100.2...v1.100.3) (2026-10-13)


### 🐛 버그 수정

* **api-client:** 네트워크 오류로 끊긴 멱등 GET 을 한 번 다시 보낸다 ([61e1fe5](https://github.com/openmake/openmake_llm/commit/61e1fe5a4f3745f1acccde593dbf424e233c6ac3))
* **api-client:** 네트워크 오류로 끊긴 멱등 GET 을 한 번 다시 보낸다 ([9113222](https://github.com/openmake/openmake_llm/commit/9113222692eecf0586e3272273dd8c671dbc03bf))

## [1.100.2](https://github.com/openmake/openmake_llm/compare/v1.100.1...v1.100.2) (2026-10-13)


### 🐛 버그 수정

* **web-search:** 계획기 지시문을 그대로 검색어로 쓰지 않는다 ([6cfe468](https://github.com/openmake/openmake_llm/commit/6cfe46878a99710521094fc617b9ff3029da5f81))
* **web-search:** 계획기 지시문을 그대로 검색어로 쓰지 않는다 ([7075212](https://github.com/openmake/openmake_llm/commit/70752126b4fac887a8b6052d9778dfa3a14bcd0b))

## [1.100.1](https://github.com/openmake/openmake_llm/compare/v1.100.0...v1.100.1) (2026-10-13)


### 🐛 버그 수정

* **orchestrator:** 검색 결과만 받아 초안을 쓰는 텍스트 작업을 계획에서 뺀다 ([4b91125](https://github.com/openmake/openmake_llm/commit/4b911250c932e1ffdec773100574a42aba0ca168))
* **orchestrator:** 검색 뒤 초안 작업 제거, 내부 이름 노출 방지, Planner 생략 때 판정 대기 상한 ([acf909e](https://github.com/openmake/openmake_llm/commit/acf909ec2c64d25d859b584fdcc32de8a7859fa8))
* **orchestrator:** 작업 결과의 내부 이름이 답에 새지 않게, Planner 생략 때 판정 대기 상한 ([82dee7c](https://github.com/openmake/openmake_llm/commit/82dee7c70dfb6a9edda7d9967c145660832be6ca))

## [1.100.0](https://github.com/openmake/openmake_llm/compare/v1.99.0...v1.100.0) (2026-10-13)


### ✨ 기능

* **decision:** 근거 게이트를 문장 단위로, Planner 생략에 검색 판정을 함께 본다 ([e723e99](https://github.com/openmake/openmake_llm/commit/e723e99efbf6b27d271884f4d1db98ae578b235e))
* **decision:** 근거 게이트를 문장 단위로, Planner 생략에 검색 판정을 함께 본다 ([fdb4f0d](https://github.com/openmake/openmake_llm/commit/fdb4f0d3b8dc464a1f985aabae163300201df7bf))

## [1.99.0](https://github.com/openmake/openmake_llm/compare/v1.98.0...v1.99.0) (2026-10-13)


### ✨ 기능

* **decision:** 의사결정 어댑터 기록 전용 판정 2종 — 검색 필요 게이트, 답변 근거 게이트 ([eecf826](https://github.com/openmake/openmake_llm/commit/eecf8263dabd4bf9a02c0adb8e21de684fca4a45))
* **decision:** 의사결정 어댑터 기록 전용 판정 2종 — 검색 필요 게이트, 답변 근거 게이트 ([50e363f](https://github.com/openmake/openmake_llm/commit/50e363f0e72f8a1b3a541c2d7200dafd1cc0330a))


### 🐛 버그 수정

* **discord-bot:** /task 후속 — 명령 등록 실패에 봇이 죽지 않게, 지켜보기 끝난 작업 취소, 404·401 즉시 안내 ([ad57986](https://github.com/openmake/openmake_llm/commit/ad57986acbad2eb5f0385fbb14b400b85a8c61f0))
* **discord-bot:** /task 후속 — 명령 등록 실패에 봇이 죽지 않게, 지켜보기 끝난 작업 취소, 404·401 즉시 안내 ([ee17bf2](https://github.com/openmake/openmake_llm/commit/ee17bf212b77356072a8c685c626b1bae2a39c38))
* **orchestrator:** 검색 뒤 보고서가 검색 결과 없이 지어지던 문제 ([7384c3b](https://github.com/openmake/openmake_llm/commit/7384c3b6bd2a75eccb913a9c883a429a2effbeda))
* **orchestrator:** 검색 뒤 보고서가 검색 결과 없이 지어지던 문제 — 의존 텍스트 작업에 앞 결과 전달, 조사 요청에 웹 검색 노출 ([0aaf732](https://github.com/openmake/openmake_llm/commit/0aaf7327d44f451a1a842843802c2f4b97cab8b5))

## [1.98.0](https://github.com/openmake/openmake_llm/compare/v1.97.0...v1.98.0) (2026-10-13)


### ✨ 기능

* **discord-bot:** /task — 디스코드에서 에이전트 작업 시작·승인·취소 (기본 꺼짐) ([61b41ec](https://github.com/openmake/openmake_llm/commit/61b41ec4fcfdc337fb04dd007ee0e57a82b8bd30))
* **discord-bot:** /task 설정 (기본 꺼짐) ([8981a30](https://github.com/openmake/openmake_llm/commit/8981a305d34579e03f543d2b9f726d0b9706dd1d))
* **discord-bot:** /task 조정자 — 권한·채널당 한 작업·승인 주인 확인 ([c9567d7](https://github.com/openmake/openmake_llm/commit/c9567d770c469a76c1c56e39947f800c286ea872))
* **discord-bot:** /task·/task-cancel 명령과 승인 버튼 연결 ([e035960](https://github.com/openmake/openmake_llm/commit/e0359607af1dc1e5db1f411e0e8e03670b75996e))
* **discord-bot:** 에이전트 작업 API 클라이언트 ([bfe6ba8](https://github.com/openmake/openmake_llm/commit/bfe6ba8912d899110b646f7aa07e36a87854063a))
* **discord-bot:** 작업 지켜보기 — 진행 표시·승인 요청·끝 처리 ([abc3513](https://github.com/openmake/openmake_llm/commit/abc3513f04fb06ec825a098b795ddbb8684aa4c4))


### 🐛 버그 수정

* **discord-bot:** /task 검토 반영 — 전송 실패 시 승인 재게시·결과 안내, 글 못 쓰는 채널 사전 확인, 연결 테스트 ([981df24](https://github.com/openmake/openmake_llm/commit/981df24dd1d5bab0685c02222e0c6d2dce511446))

## [1.97.0](https://github.com/openmake/openmake_llm/compare/v1.96.0...v1.97.0) (2026-10-13)


### ✨ 기능

* **chat:** 작업 게이트 제안을 웹소켓 완료 이벤트와 v1 응답에 싣는다 (on 일 때만) ([9c1c3a1](https://github.com/openmake/openmake_llm/commit/9c1c3a16a5abf3bfc588a9cc85b29a9a212800b7))
* **chat:** 작업 게이트를 채팅 처리에 연결 — 답과 나란히 판정하고 기록 ([463f8bb](https://github.com/openmake/openmake_llm/commit/463f8bbb0e2b03816f034b160dc78e696a756562))
* **chat:** 채팅 요청의 작업 적합성 판정 — 기록 전용으로 시작 (기본 꺼짐) ([19c45ea](https://github.com/openmake/openmake_llm/commit/19c45eac7fd57083f56cd39ec7d6cce1ace3269a))
* **db:** 작업 게이트 기록 테이블과 저장소 (migration 185) ([de04ac2](https://github.com/openmake/openmake_llm/commit/de04ac246cd2f2d611f080fa6a099e1c4cdee89c))
* **decision:** 채팅 요청의 작업 적합성 판정 모듈 (기본 꺼짐) ([bd87353](https://github.com/openmake/openmake_llm/commit/bd87353dbb0e85637169cf0300cc2048fa281615))
* **scripts:** 작업 게이트 셰도우 기록 검토 보고 ([731def4](https://github.com/openmake/openmake_llm/commit/731def44bdf94c7fd56c76a9dccadce11f4264d9))


### 🐛 버그 수정

* **chat:** 작업 게이트 검토 반영 — 전달되지 않는 경로의 suggested, 건너뛰는 조건 테스트, iOS 생성 코드 ([f918006](https://github.com/openmake/openmake_llm/commit/f918006653f0bf85150b5dab973b45bba46cc3c5))

## [1.96.0](https://github.com/openmake/openmake_llm/compare/v1.95.0...v1.96.0) (2026-10-12)


### ✨ 기능

* **discord-bot:** 허용한 봇과의 대화 지원 (기본 꺼짐) ([ac7e217](https://github.com/openmake/openmake_llm/commit/ac7e21721d270e750fce41fe73cb2af1036ba998))
* **discord-bot:** 허용한 봇과의 대화 지원 (기본 꺼짐) ([71903cd](https://github.com/openmake/openmake_llm/commit/71903cdb6906b906689be8698e73834a243c1aca))

## [1.95.0](https://github.com/openmake/openmake_llm/compare/v1.94.4...v1.95.0) (2026-10-12)


### ✨ 기능

* **agent-task:** 모델 서버 장기 장애 때 실패 대신 주차하고, 돌아오면 이어서 실행한다 ([fa30474](https://github.com/openmake/openmake_llm/commit/fa3047402cc1d4460e830aaccd33ffa8ef1a3ff6))
* **agent-task:** 모델 서버가 한동안 응답하지 못하면 실패 대신 주차하고, 돌아오면 이어서 실행한다 ([5696f6c](https://github.com/openmake/openmake_llm/commit/5696f6c5236a4688c05bb47f51d358a6d1d926e5))
* **agent-task:** 작업 지표에 안정화 신호를 더한다 ([5632c44](https://github.com/openmake/openmake_llm/commit/5632c44e5429c2c18f83b610de211a2fe8f5f066))
* **agent-task:** 작업 지표에 안정화 신호를 더한다 ([ef73164](https://github.com/openmake/openmake_llm/commit/ef73164eac94c0ccfe6c48cd4cbc252f7bba8330))


### 🐛 버그 수정

* **agent-task:** 재개한 실행의 첫 응답을 "계획만 쓴 첫 턴"으로 재촉하지 않는다 ([bd1d6c0](https://github.com/openmake/openmake_llm/commit/bd1d6c0e45a20063503e8312e7c24a74d5b1bd96))
* **agent-task:** 재시작으로 끊긴 로컬 기기 작업을 기기 대기로 주차해 자동으로 이어 실행한다 ([bb5c10f](https://github.com/openmake/openmake_llm/commit/bb5c10fc85c217cd5accc22e8bfcc2e67ccb2891))
* **agent-task:** 재시작으로 끊긴 로컬 기기 작업을 기기 대기로 주차해 자동으로 이어 실행한다 ([49f3903](https://github.com/openmake/openmake_llm/commit/49f390352b47cc934ac8b2dbbf42dbada775496c))
* **agent-task:** 진행 없이 되풀이되는 자동 복구를 상한에서 멈춘다 ([1db9ff1](https://github.com/openmake/openmake_llm/commit/1db9ff1186c2bc2664353e6ddd4bf1d12ac3c623))
* **agent-task:** 진행 없이 되풀이되는 자동 복구를 상한에서 멈춘다 ([716e18d](https://github.com/openmake/openmake_llm/commit/716e18d7e3efd3a1b8b312140d07c3b54ba529a8))
* **agent-task:** 호스트·외부 도구 호출에 공통 시간 상한을 걸고 중단 신호에 바로 반응한다 ([9e55a38](https://github.com/openmake/openmake_llm/commit/9e55a3888684669f3a820afd7378099dc042c06a))
* **agent-task:** 호스트·외부 도구 호출에 공통 시간 상한을 걸고 중단 신호에 바로 반응한다 ([1f638ba](https://github.com/openmake/openmake_llm/commit/1f638ba8b707214e13c5dd53793b0c84ebb92f6b))

## [1.94.4](https://github.com/openmake/openmake_llm/compare/v1.94.3...v1.94.4) (2026-10-12)


### 🐛 버그 수정

* **web-search:** REST 경로도 사전 주입 출처 뒤부터 도구 출처 번호를 매긴다 ([c64d192](https://github.com/openmake/openmake_llm/commit/c64d192ae768e270b102950f371a767f747a2934))
* **web-search:** 도구 검색만 돈 턴의 모델 출처 섹션을 URL 유무로 가른다 ([34c67dd](https://github.com/openmake/openmake_llm/commit/34c67dd9ae282cfc86fa76e43ff50351a1c638c2))
* **web-search:** 모델이 쓴 출처 섹션은 URL 이 없어도 건드리지 않고, 오류 응답 페이지는 출처로 등록하지 않는다 ([972a564](https://github.com/openmake/openmake_llm/commit/972a5644a74b8e48df00d8d321648f3fee8d2753))
* **web-search:** 모델이 읽은 페이지(extract_webpage·web_scrape)에 출처 번호를 준다 ([6ae98df](https://github.com/openmake/openmake_llm/commit/6ae98df716970a09c2db85970821ba8dcc31195b))
* **web-search:** 읽은 페이지가 인용 없는 턴의 기본 출처 목록을 밀어내지 않게 한다 ([5ed92b3](https://github.com/openmake/openmake_llm/commit/5ed92b35bf34e68e79e98bf69b64060b810d94e7))
* **web-search:** 읽은 페이지에 출처 번호 + 모델이 쓴 출처 섹션 판정 + REST 번호 기준 ([f5e4f7c](https://github.com/openmake/openmake_llm/commit/f5e4f7ca933dd2742fa77f28f53815fc37633afe))

## [1.94.3](https://github.com/openmake/openmake_llm/compare/v1.94.2...v1.94.3) (2026-10-11)


### 🐛 버그 수정

* **web-search:** 검색어 정리기 보강 + 도구 검색만 돈 턴의 출처 목록 ([364b326](https://github.com/openmake/openmake_llm/commit/364b326bd5ba0df6aaaabfaf8c91bd0c19e360cc))
* **web-search:** 검색어 정리기 지시 낱말 패턴에 낱말 경계를 둔다 ([4bbf0bc](https://github.com/openmake/openmake_llm/commit/4bbf0bc5ce0a2bdd10f1db336af2967836f464d2))
* **web-search:** 검색어 정리기가 검색 지시 표현과 "오늘 기준"을 통째로 걷어낸다 ([8304ff3](https://github.com/openmake/openmake_llm/commit/8304ff3e364b8e873d7341d780ea5aefe5d96ef3))
* **web-search:** 도구 검색 출처를 답변 끝 출처 목록 번호표에 포함 ([042cead](https://github.com/openmake/openmake_llm/commit/042ceadc61d8bfce631c7455733cdf0362190626))
* **web-search:** 도구 검색 출처를 답변 끝 출처 목록에 반영 ([84ce1a5](https://github.com/openmake/openmake_llm/commit/84ce1a5a48a5526f7860aaa2e44e7338d3a3b4e2))
* **web-search:** 도구 검색만 돈 턴에도 인용된 출처 목록을 붙인다 ([06e895f](https://github.com/openmake/openmake_llm/commit/06e895f6870acaa00b5ceed7f0a11d10ef522c9c))
* **web-search:** 도구 검색만 돈 턴에서 모델이 쓴 출처 섹션은 건드리지 않는다 ([9fc7ed9](https://github.com/openmake/openmake_llm/commit/9fc7ed9c1afb1911657518bd6859ded2cd7970a6))
* **web-search:** 출처 목록을 글머리 목록 + 굵은 번호로 쓴다 ([f0f4c82](https://github.com/openmake/openmake_llm/commit/f0f4c823ffa57562f0b021d6102cb6a18201f9ed))
* **web-search:** 턴 누적 출처 저장 상한을 20 → 60 으로 ([4e12568](https://github.com/openmake/openmake_llm/commit/4e12568ad15f32312d41c9e6d6480b3108c545a4))

## [1.94.2](https://github.com/openmake/openmake_llm/compare/v1.94.1...v1.94.2) (2026-10-11)


### 🐛 버그 수정

* **discord-bot:** 기동 때 백엔드가 뜰 때까지 서버 설정 조회를 다시 시도한다 ([dac7ccf](https://github.com/openmake/openmake_llm/commit/dac7ccf485d3341b33ca1df48286503645e873eb))
* **discord-bot:** 기동 때 백엔드가 뜰 때까지 서버 설정 조회를 다시 시도한다 ([42764b4](https://github.com/openmake/openmake_llm/commit/42764b4eae0afe1327b5096f2c81fdb79b80d206))

## [1.94.1](https://github.com/openmake/openmake_llm/compare/v1.94.0...v1.94.1) (2026-10-11)


### 🐛 버그 수정

* **deploy:** 배포가 등록된 PM2 앱에 ecosystem 설정을 다시 적용한다 ([eea1219](https://github.com/openmake/openmake_llm/commit/eea1219fa7649e6bbb650370b7aa84fc59136b66))
* **deploy:** 재시작이 ecosystem 설정을 다시 적용하게 한다 ([5a6c393](https://github.com/openmake/openmake_llm/commit/5a6c3930059a1a8a1a779d2f1fa075131f922332))
* **web:** 작업 실패 문구의 독일어·중국어 표현을 다듬는다 ([d80689c](https://github.com/openmake/openmake_llm/commit/d80689cb865d4f33f7c519a428d60bc1b8df0c44))
* **web:** 작업 실패 문구의 독일어·중국어 표현을 다듬는다 ([#1220](https://github.com/openmake/openmake_llm/issues/1220) 후속) ([273f4a9](https://github.com/openmake/openmake_llm/commit/273f4a92919ec120dc6d91eff4435056c70c2ffc))

## [1.94.0](https://github.com/openmake/openmake_llm/compare/v1.93.1...v1.94.0) (2026-10-10)


### ✨ 기능

* **api:** 성공 로그인 감사 기록에 보존 기간을 둔다 ([75dcdd1](https://github.com/openmake/openmake_llm/commit/75dcdd18b0eb018c9eba4be3ceb14fa6d2578803))
* **api:** 성공 로그인을 감사 기록에 남기고 보존 기간을 둔다 ([d3d8aff](https://github.com/openmake/openmake_llm/commit/d3d8aff182990a4edb8f9214a93ed972a22c927b))
* **api:** 성공 로그인을 감사 기록에 남긴다 (login.succeeded) ([621657a](https://github.com/openmake/openmake_llm/commit/621657a160562b558acadb32e81435ed42cdcbb3))


### 🐛 버그 수정

* **api:** add-on 감사 action 은 기여로 등록 — Base 경계 위반 해소, 사용자 변경 action 2종 추가 ([47866b8](https://github.com/openmake/openmake_llm/commit/47866b8c032502a46a140d202c86610a40530134))
* **api:** updateUser 감사 헬퍼의 action 을 레지스트리 타입으로 ([54bd2e1](https://github.com/openmake/openmake_llm/commit/54bd2e1da90420174b4f05818171dfc3eeba083e))
* **api:** 감사 action 레지스트리 — logAudit action 을 union 타입으로 (안정화 PR E 1/3) ([5a99a9b](https://github.com/openmake/openmake_llm/commit/5a99a9b577d09e62d1b0e1242ca902fa544abf0b))
* **api:** 감사 로그 조회·내보내기의 잘못된 날짜 파라미터를 400 으로 거절 ([4750bf3](https://github.com/openmake/openmake_llm/commit/4750bf3d7cb5cea1fc241476e94a2687f882d51d))
* **api:** 감사 로그 조회의 limit/offset 을 검증 (안정화 PR E 3/3) ([dbabddd](https://github.com/openmake/openmake_llm/commit/dbabdddc5cd2e3c04a6455fb60cd106e0b39a434))
* **api:** 감사 조회·내보내기의 잘못된 날짜 파라미터를 400 으로 거절 ([dfaa394](https://github.com/openmake/openmake_llm/commit/dfaa39432607dcf38dad55483f377b4c362ac1d4))
* **api:** 관리자 사용자 수정(PUT /users/:id)에 감사 기록 추가 ([5eaa941](https://github.com/openmake/openmake_llm/commit/5eaa941ae4738c6c6dd07461ff7be8dfdcfe0dcb))
* **api:** 관리자 사용자 수정에 감사 기록·역할 검증 추가 (안정화 PR E 2/3) ([241a1f6](https://github.com/openmake/openmake_llm/commit/241a1f63b4a926d99adb0a26aebb11234483215e))
* **api:** 관리자 사용자 수정의 역할 검증·이메일 변경 감사 기록 ([82bb177](https://github.com/openmake/openmake_llm/commit/82bb1772336a273fe4e4187f884a7e97a85c1d32))
* **api:** 마이그레이션을 statement_timeout 없는 전용 연결에서 실행 (안정화 PR D 3/3) ([2008b93](https://github.com/openmake/openmake_llm/commit/2008b935e6eb457a284db798d97e0053d91cb02d))
* **api:** 부팅 복구 claim 은 목록을 읽을 때의 상태 그대로인 행만 잡는다 ([b6ca905](https://github.com/openmake/openmake_llm/commit/b6ca905228dee7139d771f612e95022a7ee285ec))
* **api:** 부팅 복구가 되살릴 작업에는 "실패" 종료 알림을 보내지 않는다 ([ec0bc16](https://github.com/openmake/openmake_llm/commit/ec0bc165e91227a188ffeb41789fd0079108d099))
* **api:** 서버 종료 때 실행 중 에이전트 작업을 중단·정리하고 복구 가능한 표식으로 남긴다 (안정화 PR D 후속) ([7b49819](https://github.com/openmake/openmake_llm/commit/7b498197e41ec9fb12fad6629eeaef46f603f654))
* **api:** 서버 종료로 끊기는 에이전트 작업을 복구 가능한 표식으로 남기고 정리한다 ([e7c143a](https://github.com/openmake/openmake_llm/commit/e7c143a4dd677154a85ddaf0666dc2930724700b))
* **api:** 스케줄러 중지가 등록만 하고 버리던 주기 타이머도 멈춘다 ([c094a29](https://github.com/openmake/openmake_llm/commit/c094a2946cd4fff82761d9ffec45ba01bca150e6))
* **api:** 실행 소유권을 잡지 못해 시작하지 못한 claim 을 failed 로 닫는다 ([db77767](https://github.com/openmake/openmake_llm/commit/db7776787a18c0152e924759226c37d29d76bacc))
* **api:** 실행 시작 claim 이 이전 종료의 error·분류·종료 시각을 지우고, 되돌릴 때 복원한다 ([627d960](https://github.com/openmake/openmake_llm/commit/627d96028567245859d4924cb19f6e6095763193))
* **api:** 에이전트 작업 잔여 — 재실행 시 이전 오류 잔존·복구될 작업의 실패 알림·부팅 복구 claim 창 ([8900274](https://github.com/openmake/openmake_llm/commit/89002747976aeab535606d01282b8f4218dc0602))
* **api:** 운영 진입점(cli cluster)에 종료 경로 연결·종료 순서 교정 (안정화 PR D 2/3) ([086b096](https://github.com/openmake/openmake_llm/commit/086b0964578ac0ad0099453d4603bdb49ad5b316))
* **api:** 운영 진입점(cli cluster)이 종료 모듈을 등록한다 ([e88d201](https://github.com/openmake/openmake_llm/commit/e88d201e5373912139e0bb77bdf576bbbb4e7650))
* **api:** 종료 경로를 모듈로 분리하고 종료 순서를 바로잡는다 ([48496cb](https://github.com/openmake/openmake_llm/commit/48496cbc085aa93b0227e309cdd9c841921bfcdd))
* **api:** 종료 단계에 실행 중 에이전트 작업 정리를 넣는다 ([b6bee74](https://github.com/openmake/openmake_llm/commit/b6bee74ed6f22eb4713343566e4f53524f23b065))
* **api:** 종료 단계에서 Redis 연결을 닫는다 ([d61787c](https://github.com/openmake/openmake_llm/commit/d61787cf3e837abbff29c3b233cad95dae79d8ec))
* **api:** 종료 때 Redis 연결을 닫고 남아 있던 스케줄러 타이머도 멈춘다 ([dd57aff](https://github.com/openmake/openmake_llm/commit/dd57affe2f1a8b734a75ab23d2f4694335b15327))
* **api:** 종료 알림 재전송·토큰 정리 부팅 타이머도 stopAllSchedulers 가 멈춘다 ([6a36b2a](https://github.com/openmake/openmake_llm/commit/6a36b2a38f4306da489b3c37017dcb32b2b0b2db))
* **api:** 종료 알림 재전송·토큰 정리 지연 타이머도 스케줄러 중지가 멈춘다 ([#1221](https://github.com/openmake/openmake_llm/issues/1221) 후속) ([709cbf6](https://github.com/openmake/openmake_llm/commit/709cbf63f433db9374948864a0c5e668fdd76398))
* **api:** 종료 정리 중 보류된 주차 재개를 자리 반납 직후 다시 시도한다 ([1e61ffc](https://github.com/openmake/openmake_llm/commit/1e61ffc6d213bfb71f3d1c5d79ae15c26e7d2372))
* **api:** 주차 재개·부팅 복구가 큐에 이미 있는 작업을 claim 하지 않는다 ([eb4ec7e](https://github.com/openmake/openmake_llm/commit/eb4ec7e63ab28248da1217a0faef988b15be1d1d))
* **api:** 주차 재개·부팅 복구가 큐에 이미 있는 작업을 claim 하지 않는다 ([#1201](https://github.com/openmake/openmake_llm/issues/1201) 후속) ([ff80098](https://github.com/openmake/openmake_llm/commit/ff800982bf0a414ca316eae39a54cbf59376ec75))
* **api:** 주차 재개가 보류되면 자리 반납 직후 다시 시도 ([#1215](https://github.com/openmake/openmake_llm/issues/1215) 후속) ([78fdbcb](https://github.com/openmake/openmake_llm/commit/78fdbcb92992080d09c7f43e041c5759d70b7354))
* **api:** 큐 비활성(기본) 경로에서도 같은 작업의 중복 실행·고아 claim 을 막는다 ([9dc7588](https://github.com/openmake/openmake_llm/commit/9dc75886e87858ae6763748e0668a50ea40950e9))
* **api:** 큐가 꺼진 경로도 같은 작업의 실행·종료 정리 중 재디스패치를 duplicate 로 거절한다 ([5fb19cf](https://github.com/openmake/openmake_llm/commit/5fb19cfe4f8958907bf553118ef2ee553a9aca63))
* **bridge:** 반쯤 죽은 연결을 감지해 재연결한다 — 생존 확인 ping·접속 시간 제한 ([094b77c](https://github.com/openmake/openmake_llm/commit/094b77c3c0c9c0317132064710209e3863563ac7))
* **bridge:** 반쯤 죽은 연결을 감지해 재연결한다 — 생존 확인 ping·접속 시간 제한 ([9a7b6b9](https://github.com/openmake/openmake_llm/commit/9a7b6b9c87ee75513a227083579c8778ddd40fa9))
* **bridge:** 셸 경로 탐색에 mise 위치 변수(설치본·전역/시스템 설정) 전달 ([2ac4647](https://github.com/openmake/openmake_llm/commit/2ac4647d5a572e6f939ae074d680d4d25ac7d7f4))
* **bridge:** 셸 경로 탐색에 mise 위치 변수를 더 넘긴다 ([#1200](https://github.com/openmake/openmake_llm/issues/1200) 후속) ([7181219](https://github.com/openmake/openmake_llm/commit/7181219e9ac0db87c56cc5e5728fbf19e6e70b70))
* **deploy:** API 앱 PM2 kill_timeout 을 종료 제한보다 길게 한다 ([2a6b3d1](https://github.com/openmake/openmake_llm/commit/2a6b3d18a34b6ed49c1ecccbf61ab64235769167))
* **web:** 감사 화면의 필터·기간·내보내기를 서버 기록과 맞춘다 (안정화 PR E 화면) ([2f36965](https://github.com/openmake/openmake_llm/commit/2f3696528be480b67e10c0f22917d4ad646bdb0b))
* **web:** 에이전트 작업 실패 사유에 빠진 코드 문구 추가 ([3eba086](https://github.com/openmake/openmake_llm/commit/3eba086335758c5c6d040c800acc3d4d14fd4790))
* **web:** 에이전트 작업 실패 사유의 다음 행동 안내를 실제 상황에 맞춘다 ([1aa5b90](https://github.com/openmake/openmake_llm/commit/1aa5b90f629415967bfb310e1b44cfbcc4bc64a4))

## [1.93.1](https://github.com/openmake/openmake_llm/compare/v1.93.0...v1.93.1) (2026-10-10)


### 🐛 버그 수정

* **api:** /execute·/resume 가 큐 duplicate 거절 시 실행 시작 claim 을 되돌린다 ([264b262](https://github.com/openmake/openmake_llm/commit/264b262ae1ea56ebc940b41c15091e8bfded3fa6))
* **api:** DB 초기화 실패를 ensureReady 가 그대로 reject 하게 한다 ([a2630e3](https://github.com/openmake/openmake_llm/commit/a2630e392f4708d0bc8e67d91f0b5b284bc9e6b9))
* **api:** DB 초기화 실패를 삼키지 않아 부팅 Fail-Fast 가 동작 (안정화 PR D 1/3) ([d451016](https://github.com/openmake/openmake_llm/commit/d451016c5559629782c57ee2b2d133e12ed62b3a))
* **api:** REST 채팅이 클라이언트 끊김 시 upstream LLM 호출을 중단 ([df759f7](https://github.com/openmake/openmake_llm/commit/df759f717894d60b2be76450ea23abf826563272))
* **api:** REST 채팅이 클라이언트 끊김 시 upstream LLM 호출을 중단 (안정화 PR C) ([153a500](https://github.com/openmake/openmake_llm/commit/153a50046c651b67d75ddf311fc09999575ed7f4))
* **api:** 부팅 시 스키마 초기화를 먼저 기다린다 ([0896490](https://github.com/openmake/openmake_llm/commit/089649078da5f14c89398fe926ffd7069bf1d2dc))
* **api:** 실행 시작 claim 이 처음부터 재실행 때 이전 체크포인트를 같은 문장에서 지우고 되돌리기를 지원 ([513108c](https://github.com/openmake/openmake_llm/commit/513108cd69e225f15df1be4b9540ca212dff1a43))
* **api:** 실행 시작 claim 후속 — 고아 queued 되돌리기·재실행 시 이전 체크포인트 제거 ([#1195](https://github.com/openmake/openmake_llm/issues/1195) 후속) ([b75351e](https://github.com/openmake/openmake_llm/commit/b75351ef643cf1dc82d65a93d4adb32b0430a3cf))
* **api:** 작업 디스패치가 duplicate 면 행을 갱신하지 않는다 ([e41138e](https://github.com/openmake/openmake_llm/commit/e41138ef3d2191b3ef0757001ede2a427acf6173))
* **api:** 클라이언트 연결 끊김을 res 기준으로 감지하는 abort 헬퍼 추가 ([9fa3de8](https://github.com/openmake/openmake_llm/commit/9fa3de8cb70a2cd028795184cafac5a26963722f))
* **bridge:** worktree·샌드박스 탐지의 git 자식 환경도 exec allowlist 로 제한 ([6adf64f](https://github.com/openmake/openmake_llm/commit/6adf64fdbf4151a4aee429f73d9df8e95b900339))
* **bridge:** 고정 명령·git 자식 환경을 exec allowlist 로 제한 ([#1194](https://github.com/openmake/openmake_llm/issues/1194) 후속) ([ef979e3](https://github.com/openmake/openmake_llm/commit/ef979e328f11b419c7349c763a346c57497cf08f))
* **bridge:** 고정 명령의 자식 환경을 exec allowlist 로 제한 ([123d11b](https://github.com/openmake/openmake_llm/commit/123d11b1ba9575b75e6fb56f14a8a7d1b075a81d))
* **companion:** 헬퍼에 API key 를 환경변수가 아니라 stdin 으로 전달 ([d896326](https://github.com/openmake/openmake_llm/commit/d89632642781e79a76b613a2991290caca876a87))
* **companion:** 헬퍼에 API key 를 환경변수가 아니라 stdin 으로 전달 ([58c9233](https://github.com/openmake/openmake_llm/commit/58c9233c906b2a2a6e1fc1fc6a905bf6a58d2ca9))

## [1.93.0](https://github.com/openmake/openmake_llm/compare/v1.92.0...v1.93.0) (2026-10-10)


### ✨ 기능

* **admin:** 감사 로그 화면 사건 드롭다운에 브라우저 정책 차단 사건 추가 ([be3160a](https://github.com/openmake/openmake_llm/commit/be3160ac33481acc57bd8b8c2f67485fb0b81cde))
* **agent-task:** /execute 의 thinkingLevel 을 실행에 연결하고 빈 응답도 강등으로 센다 ([a110659](https://github.com/openmake/openmake_llm/commit/a1106594dc7636ac06b6a1adeee06ea6de31cba2))
* **agent-task:** agent_tasks.thinking_level 칸과 저장 메서드  — 184 ([4ae4711](https://github.com/openmake/openmake_llm/commit/4ae4711120ea6d19799e00850783322cbec32aaa))
* **agent-task:** 관리자 작업 지표 API·화면 — 실행 방식별 성공률·소요 시간·토큰·사용자 개입 ([0636bd4](https://github.com/openmake/openmake_llm/commit/0636bd4e63f39a3adff674af312f081815e2fcb6))
* **agent-task:** 실행 옵션 thinkingLevel 스키마·입력 타입 ([1a75090](https://github.com/openmake/openmake_llm/commit/1a75090cfd6fde3b842538ea74ce1c56bd2f9bb8))
* **agent-task:** 작업 지표에 추론 수준별 집계 ([b91b2bd](https://github.com/openmake/openmake_llm/commit/b91b2bd839cf52cf224ad1805567373de5df042d))
* **agent-task:** 체크포인트 분기가 추론 수준도 물려받는다 ([0c04bf6](https://github.com/openmake/openmake_llm/commit/0c04bf6e4685d3c3a217ef3c0dc3d2452b786d18))
* **agent-task:** 추론 강등 규칙 — 연속 실패 임계·문구·순수 함수 ([0e9499a](https://github.com/openmake/openmake_llm/commit/0e9499a024775b2de6f6d2fc35aa7f0f854880ef))
* **agent-task:** 추론 수준 저장·복원 모듈 ([a157ae8](https://github.com/openmake/openmake_llm/commit/a157ae8a76ddb404d535b1212b80e9ef28f4b410))
* **agent-task:** 턴 호출이 작업의 추론 수준을 따르고 상한 초과 연속이면 강등 ([3054cb3](https://github.com/openmake/openmake_llm/commit/3054cb3bea5f4effaf564b7eec75ba92e74fd76f))
* **local-bridge:** 기기가 정책으로 막은 브라우저 호출을 감사 로그에 남긴다 ([330d74a](https://github.com/openmake/openmake_llm/commit/330d74a788cdeace6834c6807d8a3bce4b547397))
* **local-browser:** 로컬 브라우저에서 PC 파일을 사이트에 올리는 uploadFile 액션 ([695db17](https://github.com/openmake/openmake_llm/commit/695db17f96e4c47b7520dcc01c2825da526c9a5e))
* **local-browser:** 파일 칸을 기다리는 동안 다른 사이트로 넘어가면 업로드하지 않는다 ([80407e7](https://github.com/openmake/openmake_llm/commit/80407e7458b18c58510db7ea69c8ec07b2a6597a))
* **web:** 에이전트 모드 입력창에 추론 수준 선택 — /execute 에 thinkingLevel ([71fbc3f](https://github.com/openmake/openmake_llm/commit/71fbc3f0d265769f0ce1d4450387c6834f6efb5a))
* **web:** 작업 카드·상세에 추론 수준 표시, 작업 지표에 수준별 표 ([baaf9de](https://github.com/openmake/openmake_llm/commit/baaf9de5e73c2a649ab4339b8d10a547012c7f46))


### 🐛 버그 수정

* **admin:** 조직 정책 화면의 브라우저 사이트 정책 편집기를 조직용 문구로 표시 ([5b188d9](https://github.com/openmake/openmake_llm/commit/5b188d9aadfcb8b83e587fe5ee816184b1a8353e))
* **agent-task:** 브라우저 넘겨받기 상태 조회는 넘겨받을 수 없는 작업도 200 으로 답한다 ([53addf2](https://github.com/openmake/openmake_llm/commit/53addf2b728548e289f6ffbbdfd48ce720e3d7b4))
* **agent-task:** 사용자가 거절한 동작은 goal judge 판정에서 제외 ([c6d09df](https://github.com/openmake/openmake_llm/commit/c6d09df9b6f635b75073975231c46e93cc408449))
* **agent-task:** 없는 extraTools 경고는 이름마다 한 번만 ([5a99bc7](https://github.com/openmake/openmake_llm/commit/5a99bc76c656fadfb071c64b9e1dd4631cc6a6e9))
* **agent-task:** 주차 대기 상한 초과를 1분 주기로 실패 처리 ([4a84ccd](https://github.com/openmake/openmake_llm/commit/4a84ccd2552669af168e39dd585cacc29d8b29cb))
* **agent-task:** 체크포인트 분기가 원 작업의 승인 정책을 물려받는다 ([ecf6653](https://github.com/openmake/openmake_llm/commit/ecf66530df7d0d8c167789998649ec82f7993a50))
* **agent-task:** 추론 강등이 빈 응답·무응답 감시 발동에서도 동작한다 ([166957e](https://github.com/openmake/openmake_llm/commit/166957efc80e34bb3cdf363c79faa10aa3c76dcc))
* **agent-task:** 추론 수준 리뷰 후속 — 지표 SQL 검증·executor null·저장 실패 로그·import 정리 ([059d2a7](https://github.com/openmake/openmake_llm/commit/059d2a7fb8eea1f6c13ed16e1e7595464df9767d))
* **api:** /execute·/resume 가 claimForExecute 로 동시 요청을 하나만 받게 게이트 ([d907c04](https://github.com/openmake/openmake_llm/commit/d907c0438c0964e1746996b177164b5293c3d560))
* **api:** API key 인증 성공 시 마지막 사용·요청 수를 기록 ([42b989f](https://github.com/openmake/openmake_llm/commit/42b989f3c332554a92713ff2283629059c072492))
* **api:** MCP 카탈로그 등록의 args·env 를 템플릿 스키마로 검증하고 제어 env 키 거부 ([28e1c11](https://github.com/openmake/openmake_llm/commit/28e1c1131eafba21414e5261c6ff764317b928f2))
* **api:** 로그인 리미터가 미검증 X-API-Key 헤더로 우회되지 않게 액터 키 제한 ([316bc1f](https://github.com/openmake/openmake_llm/commit/316bc1fb20b42899f2526a100b399ee9ca3a90d4))
* **api:** 에이전트 작업 레지스트리가 두 번째 인스턴스를 거부하고 재개도 시작 시 취소를 존중 ([72b5270](https://github.com/openmake/openmake_llm/commit/72b5270115da34cb90e2961d3a0269f03353940e))
* **api:** 에이전트 작업 실행 시작 claim 을 조건부 UPDATE 로 추가 ([1edcb15](https://github.com/openmake/openmake_llm/commit/1edcb158388a3e78b4fd61322d8c7d5d7618cd35))
* **api:** 작업 큐가 같은 taskId 의 중복 제출을 duplicate 로 거부 ([e422889](https://github.com/openmake/openmake_llm/commit/e4228894ed0682cf0ac58b44ee25634a2bf4d8c2))
* **api:** 카탈로그 입력 검증을 별도 모듈로 분리해 파일 길이 가드 통과 ([845842c](https://github.com/openmake/openmake_llm/commit/845842c8c9a11100c3fb7fe43aff8314e44bc67e))
* **bridge:** exec 자식 환경을 allowlist 로 제한하고 헬퍼 API 키를 env 에서 제거 ([d06f5ba](https://github.com/openmake/openmake_llm/commit/d06f5ba1781c57eea37e506e08202dd37091c07a))
* **deps:** @modelcontextprotocol/sdk 1.32.1 로 올려 오늘 나온 high 권고 — GHSA-6qxp-vccf-f47h를 해소한다 ([a2b2cdf](https://github.com/openmake/openmake_llm/commit/a2b2cdfa60f4e2b82ee09706bb45bb2e2f8753fe))
* **deps:** proxy-addr 2.0.8·source-map-js 1.2.2 로 올려 오늘 나온 audit 권고를 해소한다 ([534239f](https://github.com/openmake/openmake_llm/commit/534239fdbedc7c406c92573d6e18b1be4f2519aa))
* **local-bridge-core:** 로딩 중 페이지의 extractText/extractHtml 결과에 loading 표시 ([35f36e4](https://github.com/openmake/openmake_llm/commit/35f36e44bb97c1d6e7925350d8ddda57999c64ee))
* **local-bridge:** 인증 문제로 끊긴 브리지 연결의 사유를 앱에 보여 준다 ([f9432f0](https://github.com/openmake/openmake_llm/commit/f9432f0b51ccacbe525e8c576b96a75c81c69d75))
* **local-bridge:** 인증 사유로 끊긴 뒤 설정을 저장하면 같은 키라도 바로 다시 연결한다 ([136947d](https://github.com/openmake/openmake_llm/commit/136947d1080c5c7ac52661911b5c0695da48acf4))
* **web:** API 액세스 목록에 비활성 키도 불러와 다시 활성화할 수 있게 ([1774519](https://github.com/openmake/openmake_llm/commit/1774519abb6bdc303f449d4f70af1168d77f6e09))
* **web:** 비활성 API 키 행의 순환 단추를 비활성화 ([ec70df6](https://github.com/openmake/openmake_llm/commit/ec70df64febd2cb3c934e18b6abce4995a139939))

## [1.92.0](https://github.com/openmake/openmake_llm/compare/v1.91.0...v1.92.0) (2026-10-05)


### ✨ 기능

* **admin:** 브라우저 사이트 허용 목록 전용 편집 화면 ([ff7cfa2](https://github.com/openmake/openmake_llm/commit/ff7cfa20593778c56d37a2eeb7768c3c51c8cfdb))
* **admin:** 브라우저 사이트 허용 목록 전용 편집 화면 ([caf188a](https://github.com/openmake/openmake_llm/commit/caf188a9e81ffdbc022a950486cf38408f246dae))
* **admin:** 조직 정책 화면에서 브라우저 사이트 정책을 편집한다 ([b49ad53](https://github.com/openmake/openmake_llm/commit/b49ad533f27bf2c8fec1d3b870b107c40b7c9f73))
* **admin:** 조직 정책 화면에서 브라우저 사이트 정책을 편집한다 ([b2fb330](https://github.com/openmake/openmake_llm/commit/b2fb3305b5c46e970740441feb7a91cdaf25729c))
* **agent-task:** ask_human 이 질문 여러 개와 선택지·권장안을 한 호출로 받는다 ([f000ab9](https://github.com/openmake/openmake_llm/commit/f000ab98c37420e3b7028ffb37b4f52a241705ab))
* **agent-task:** delegate 서브에이전트 안의 승인 대기도 유예 후 주차한다 ([ced565b](https://github.com/openmake/openmake_llm/commit/ced565b0cca5b6365aca6458f2ac27e8594c1b87))
* **agent-task:** delegate 서브에이전트 안의 승인 대기도 유예 후 주차한다 ([bd81d10](https://github.com/openmake/openmake_llm/commit/bd81d10d04aee0fece65b7dba03988c286b7665b))
* **agent-task:** Docker 샌드박스에서 파일 쓰기 직후 문법을 검사한다 ([7544421](https://github.com/openmake/openmake_llm/commit/7544421533ca86c618109de5a4073de444ee20af))
* **agent-task:** fork 한 작업이 그 시점의 작업 공간 파일로 시작 (기본 꺼짐) ([b77db1e](https://github.com/openmake/openmake_llm/commit/b77db1e4a1828c5be521f1e840935e32c8a400a6))
* **agent-task:** fork 한 작업이 그 시점의 작업 공간 파일로 시작 (기본 꺼짐) ([20b27bd](https://github.com/openmake/openmake_llm/commit/20b27bd0455ffc9f6d9d0e496f13fec8a2ae7961))
* **agent-task:** skill_save 가 같은 이름이면 고쳐 쓰거나 거절하고 직전 본문을 보존한다 ([fa6f0ea](https://github.com/openmake/openmake_llm/commit/fa6f0ea49143f4b3c5c95bc3422d3bbeef835e68))
* **agent-task:** skill_save 가 저장 전에 절차 본문의 구조와 이동 주소를 검사한다 ([9a4c2fd](https://github.com/openmake/openmake_llm/commit/9a4c2fd340842f23ed9eee6ec9c097e09e8a24d8))
* **agent-task:** spawn_agents 결과 형식 계약을 기본으로 켠다 ([17bff34](https://github.com/openmake/openmake_llm/commit/17bff34484c0fba491d48f31c3128e1c55323721))
* **agent-task:** spawn_agents 태스크별 결과 형식 계약 (기본 꺼짐) ([6314a4e](https://github.com/openmake/openmake_llm/commit/6314a4eee1164fdb111133e612852d7d15907f9f))
* **agent-task:** str_replace 가 공백·따옴표 차이를 유일할 때 맞추고 실패하면 비슷한 줄을 보여 준다 ([0fb7543](https://github.com/openmake/openmake_llm/commit/0fb7543267bb8fb7a070a0e70fea94d0fcd2bf71))
* **agent-task:** 검색이 0건이면 확인된 원인을 한 줄로 알린다 ([023257f](https://github.com/openmake/openmake_llm/commit/023257fa228f4ba16bc7ea9d6291e6d2c62c4952))
* **agent-task:** 검증 증거 원장 — 변경 흔적과 그 뒤의 검증 성공 기록으로 테스트 재실행을 정한다 (기본 꺼짐) ([4b212a3](https://github.com/openmake/openmake_llm/commit/4b212a384588849bb18c49fbb35e6745ef6ac80c))
* **agent-task:** 검증을 건너뛴 완료를 verify_skipped 스텝으로 남기기 ([045ba21](https://github.com/openmake/openmake_llm/commit/045ba21283f1e67768e374b8259cb2e3eb349dbe))
* **agent-task:** 검증을 건너뛴 완료를 verify_skipped 스텝으로 남기기 ([c048589](https://github.com/openmake/openmake_llm/commit/c0485894283505f121212bdb08214aeaa92e2df2))
* **agent-task:** 검증이 보류한 답변을 턴 상한에서 버리지 않는다 ([4af7980](https://github.com/openmake/openmake_llm/commit/4af7980a47731ce2f5bb0b78c5b110fbd18659a3))
* **agent-task:** 결과 불명 호출은 사용자에게 묻고, 외부 도구는 실행 영수증·멱등 키를 남긴다 ([f2dea76](https://github.com/openmake/openmake_llm/commit/f2dea7668d70b3a2ec75e14e949ad0e9da79dc01))
* **agent-task:** 결과 형식 계약·메모리 순위·과거 작업 검색·"보고할 것 없음"을 기본으로 켠다 (실측) ([89b48bc](https://github.com/openmake/openmake_llm/commit/89b48bcbc0d054dee43efc79878a742793ed17a1))
* **agent-task:** 과거 작업 검색 도구 task_history 를 선택 기능으로 넣는다 ([d7e432d](https://github.com/openmake/openmake_llm/commit/d7e432de942422cb6684633525b83f3134ec84cb))
* **agent-task:** 과거 작업 검색 도구를 기본으로 켜되 목표가 과거 작업을 가리킬 때만 싣는다 ([2900d99](https://github.com/openmake/openmake_llm/commit/2900d99f69d827a2124f5c372b1e05849843a0fe))
* **agent-task:** 끝까지 실패한 파일 쓰기를 완료한 답변 뒤에 각주로 알린다 ([2f7e14d](https://github.com/openmake/openmake_llm/commit/2f7e14df42331512d0cba162b77f509c8d197086))
* **agent-task:** 끝난 서브에이전트 결과를 즉시 기록하고 재개 때 재사용한다 ([7a19dcd](https://github.com/openmake/openmake_llm/commit/7a19dcdd5c47ceeb31f5032a53cc30b7a2569b1f))
* **agent-task:** 누적 토큰을 매 갱신에 저장, 비용 원장에 작업 id 귀속 ([12508dd](https://github.com/openmake/openmake_llm/commit/12508dd5b1885d3bc1fc7fa96e38b66f1fda42f1))
* **agent-task:** 대기 순번과 기기 대기 안내 표시, 기기 선택기의 PC 단위 묶음 ([f9dcb7b](https://github.com/openmake/openmake_llm/commit/f9dcb7bc3e9d11d56a0678836246b3ca579ba417))
* **agent-task:** 대기열 대기 시간 지표 ([39c22f5](https://github.com/openmake/openmake_llm/commit/39c22f5f5fe63e9e66dd3d3d4527434ace3728b8))
* **agent-task:** 대기열 대기 시간 지표 — queue/stats 요약·히스토그램·가장 오래 기다린 시간 ([3860a91](https://github.com/openmake/openmake_llm/commit/3860a9161d3595ca7bcb1b6b9ef06f3aa9c7cd57))
* **agent-task:** 도구 호출 단위 반복 가드 ([d41e1a8](https://github.com/openmake/openmake_llm/commit/d41e1a8e521f9336772b92874340bf113882ec26))
* **agent-task:** 도구 호출 단위 반복 가드 ([bb32539](https://github.com/openmake/openmake_llm/commit/bb32539256867c6b6a43884d9fffecf593fd3d27))
* **agent-task:** 도구 호출 주기 반복(A-B-A-B) 감지 — 안내 뒤 차단 ([11f0351](https://github.com/openmake/openmake_llm/commit/11f0351df32150c1316849abfb17253ff2b31d79))
* **agent-task:** 도구·완료 판정 — 치환 단계적 매칭, 종료 코드 해석, 문법 검사, 구조화 질문 ([c3cf8de](https://github.com/openmake/openmake_llm/commit/c3cf8de099cf314938acf2001277a6eba8cc14a6))
* **agent-task:** 로컬 기기 대기 — 기기가 없으면 실패 대신 멈췄다가 재연결되면 이어서 실행 ([8df0217](https://github.com/openmake/openmake_llm/commit/8df0217338903e4968679b666e90ad9516613274))
* **agent-task:** 로컬 브라우저 연결과 사이트 정책 승인 ([a7e58b9](https://github.com/openmake/openmake_llm/commit/a7e58b93b80d806455fd58a762e603abac6e4254))
* **agent-task:** 로컬 실행 작업의 내부 전용 정책 — 외부 모델·외부 도구를 쓰지 않는다 ([d5ff1d1](https://github.com/openmake/openmake_llm/commit/d5ff1d1f1bdf604b0366e650f820de84f1c71799))
* **agent-task:** 로컬 토큰 비용 행에 작업 id 귀속 ([928a680](https://github.com/openmake/openmake_llm/commit/928a6803b4ef1d298129ad01b8ca8bf6a6189dd1))
* **agent-task:** 말만 하고 멈춘 턴을 첫 턴 이후에도 재촉한다 ([8305dbe](https://github.com/openmake/openmake_llm/commit/8305dbe45d0683e008832d4c55e6022c838f4f03))
* **agent-task:** 메모리 주입 순위를 기본으로 켠다 — 조사·어미 정리, 겹치는 메모리 우선, 평가 eval:memory-rank ([ca77d67](https://github.com/openmake/openmake_llm/commit/ca77d6786cd24e9de7032c082f80d7f1888eb510))
* **agent-task:** 메모리를 관련도·신뢰도·시간 감쇠 순으로 싣는 선택 기능 ([1298f97](https://github.com/openmake/openmake_llm/commit/1298f974de9ad6d0f8615ee002bd5a1ac1011bf8))
* **agent-task:** 모델 호출당 상한과 빈 응답 되묻기 ([f6e880a](https://github.com/openmake/openmake_llm/commit/f6e880a1e35e21c2d0bdb1808822c81c51762401))
* **agent-task:** 모델 호출당 상한과 빈 응답 되묻기 ([6a4fd34](https://github.com/openmake/openmake_llm/commit/6a4fd3452d7b736f8470fff8eca71a3a4dc12da5))
* **agent-task:** 모델에 닿지 못한 예약 실행은 보류했다가 다시 돌린다 ([e9c8e76](https://github.com/openmake/openmake_llm/commit/e9c8e76f8c3e3f162a06d592fec539dafe777bb6))
* **agent-task:** 무인 실행은 승인이 필요한 호출을 기다리지 않고 바로 결론낸다 ([b29cc11](https://github.com/openmake/openmake_llm/commit/b29cc112e6407a269da0749b262f606a76573b78))
* **agent-task:** 바뀌지 않은 같은 구간 다시 읽기는 2회째에 바로 안내 ([2e12bca](https://github.com/openmake/openmake_llm/commit/2e12bca897ec93da6303bb1e85f79323b7e92335))
* **agent-task:** 브라우저 도구의 이동 주소를 실행 전에 검사한다 ([30e6a9d](https://github.com/openmake/openmake_llm/commit/30e6a9dbe6797574e485b344032569dc85823ee1))
* **agent-task:** 브라우저 도구의 이동 주소를 실행 전에 검사한다 ([60e00e4](https://github.com/openmake/openmake_llm/commit/60e00e40ab347db1968cf100cba0617cc746b4c7))
* **agent-task:** 상한을 넘는 도구 결과의 앞·뒤를 남기고 생략을 알린다 ([c3df1b8](https://github.com/openmake/openmake_llm/commit/c3df1b87262ee06daa524936fbc1e2551706cad8))
* **agent-task:** 상한을 넘는 도구 결과의 앞·뒤를 남기고 생략을 알린다 ([bf08171](https://github.com/openmake/openmake_llm/commit/bf0817156621f857e49de93e2bfdd6e125462b74))
* **agent-task:** 서브에이전트 결과 예산 분배·부분 결과 표시·기록 마스킹 ([4ad5926](https://github.com/openmake/openmake_llm/commit/4ad5926bd4454bb71f8f43524bdd0a81e3b624e9))
* **agent-task:** 서브에이전트 결과 예산 분배·부분 결과 표시·기록 마스킹 ([c806431](https://github.com/openmake/openmake_llm/commit/c806431d76ccf13beecd1bbc9d146217bdf20ea7))
* **agent-task:** 서브에이전트 종료 사유를 결과마다 부모에게 싣는다 ([6e1f9d2](https://github.com/openmake/openmake_llm/commit/6e1f9d222daf6146d9ca8b5cbba8e1c741008122))
* **agent-task:** 서브에이전트가 부모 작업의 남은 토큰 예산을 넘지 않게 ([1135a03](https://github.com/openmake/openmake_llm/commit/1135a03f816bd846aedf3be524d3cd42a2d0785c))
* **agent-task:** 서브에이전트가 부모 작업의 남은 토큰 예산을 넘지 않게 ([f042a40](https://github.com/openmake/openmake_llm/commit/f042a407b7f00ee41007b963213a8e9bbd396652))
* **agent-task:** 스킬·교훈·메모리 — 휴면, 중복 저장 방지, 저장 검사, 과거 작업 검색 ([8e621ea](https://github.com/openmake/openmake_llm/commit/8e621ea807ee2b749600ce908269c4f957e35ab5))
* **agent-task:** 승인 거절 사유를 모델에 전달하고 우회 시도를 막는 문구로 변경 ([a2aa910](https://github.com/openmake/openmake_llm/commit/a2aa910a475ce24ec834eaf00cd74613ab26eb7f))
* **agent-task:** 승인 대기 주차 확대·재개 시 결과 불명 처리·LLM 끊김 재시도 ([35102f7](https://github.com/openmake/openmake_llm/commit/35102f7c4502979f36cdfaf3ee3ade6ffb2360e1))
* **agent-task:** 승인 대기 주차 확대·재개 시 결과 불명 처리·LLM 끊김 재시도 ([989f6ac](https://github.com/openmake/openmake_llm/commit/989f6acff892c9ffc1705e47279ee43cdf2a0890))
* **agent-task:** 실행 루프 밖 종료에도 알림·클라이언트의 중복 응답 처리·생성 API 문서 ([e7c2026](https://github.com/openmake/openmake_llm/commit/e7c20263119d0da6f55bf3c8a4b5274c4e48a2c6))
* **agent-task:** 실행 루프 밖 종료에도 알림·클라이언트의 중복 응답 처리·생성 API 문서 ([92e8e7a](https://github.com/openmake/openmake_llm/commit/92e8e7a5a9d7fcf0e8f2f46bfd9f93268c121c01))
* **agent-task:** 실행 소유권(lease)과 heartbeat — 죽은 서버의 작업을 이어받는다 ([08c5cc5](https://github.com/openmake/openmake_llm/commit/08c5cc5c6317084f62f870fabdd467d2bc13c967))
* **agent-task:** 실행 안정성 남은 항목 — 결과 불명 묻기·실행 영수증·소유권(lease)·진행 이벤트 재전송·중복 방지 공유 ([364da8a](https://github.com/openmake/openmake_llm/commit/364da8a9ab9a1cad8628713d3a90a93cee7f6fee))
* **agent-task:** 에이전트 작업이 사용자 메모리에 쓰는 memory_save 도구 ([7e0d107](https://github.com/openmake/openmake_llm/commit/7e0d107aadfb3d879e2f13a793dd83944013782d))
* **agent-task:** 에이전트 지시 파일 쓰기를 바닥 호출로 보호하고 경로를 정리한 뒤 비교 ([dd3cc65](https://github.com/openmake/openmake_llm/commit/dd3cc651faf96efbf03e4f606b3c2dce5e612076))
* **agent-task:** 에이전트의 브라우저를 사용자가 넘겨받아 조작한다 ([bb5af39](https://github.com/openmake/openmake_llm/commit/bb5af3988e31a38751357fcb222b6f382bba3ca1))
* **agent-task:** 연속 실패·장기 미사용 절차 스킬을 매칭 후보에서 뺀다 ([d1269c9](https://github.com/openmake/openmake_llm/commit/d1269c9930238328dea59eca48f60670aa63e957))
* **agent-task:** 예약 결과 반영·미도달 재실행·fork 정리, 가짜 모델 루프 평가 ([bf40c1f](https://github.com/openmake/openmake_llm/commit/bf40c1fd9173bf7ab7681c102ed6bc46c24f614a))
* **agent-task:** 예약 실행 결과를 예약에 반영한다 ([ae7bd77](https://github.com/openmake/openmake_llm/commit/ae7bd77fa82a64b4df574ca3a27fa34788c6a06a))
* **agent-task:** 예약 실행 겹침 건너뛰기와 발화 멱등 키 ([63fdbb4](https://github.com/openmake/openmake_llm/commit/63fdbb4d343dd63ef454e053d4fb91745502251b))
* **agent-task:** 예약 실행 겹침 건너뛰기와 발화 멱등 키 ([3891d39](https://github.com/openmake/openmake_llm/commit/3891d39121bac82b37b8d90d7468238c7e9337db))
* **agent-task:** 예약 작업의 "보고할 것 없음" 선언은 종료 알림을 생략한다 (기본 꺼짐) ([df960ce](https://github.com/openmake/openmake_llm/commit/df960cead3d6b85685722b19504fb82020c002dc))
* **agent-task:** 예약 작업의 "보고할 것 없음" 선언을 기본으로 켠다 ([ea31756](https://github.com/openmake/openmake_llm/commit/ea3175692511263fb0d98d1c3ad3968d2a33ee3c))
* **agent-task:** 오류가 아닌 종료 코드에 뜻을 덧붙인다 (grep 1·diff 1·test 1) ([df8a17a](https://github.com/openmake/openmake_llm/commit/df8a17a8e29bce1dd2c724e036e995609d8ad7b1))
* **agent-task:** 외부 도구 결과를 데이터로 감싸는 래퍼 (기본 꺼짐) ([b355a4b](https://github.com/openmake/openmake_llm/commit/b355a4bfa2980a0b22f50167369d6a559b80e4a8))
* **agent-task:** 외부 도구 결과를 데이터로 감싸는 래퍼 (기본 꺼짐) ([b832c61](https://github.com/openmake/openmake_llm/commit/b832c61d6357cbf2b8f1505a9ab72440a4c5daed))
* **agent-task:** 위임 계약 — 끝난 서브 결과 재사용, 종료 사유, 입력 품질 검사 ([057a4b6](https://github.com/openmake/openmake_llm/commit/057a4b69fe9dbfb69070c10d5df3865caefbc47e))
* **agent-task:** 위임 입력 품질 검사와 자가 보고 안내 ([31b66dc](https://github.com/openmake/openmake_llm/commit/31b66dcb89c0ee6a3ddc31fa53f055e0da051a5e))
* **agent-task:** 인자 JSON 이 깨진 도구 호출을 실행하지 않는다 ([9f5366f](https://github.com/openmake/openmake_llm/commit/9f5366ff376a0e4169499de91a2e7e9f75f5adc6))
* **agent-task:** 자동승인에서도 계속 묻는 바닥 호출을 둔다 ([269e26a](https://github.com/openmake/openmake_llm/commit/269e26a4b6bafc65da7e4b27fb15fb1ca877b507))
* **agent-task:** 작업 기록·감사 로그 90일, 화면 캡처 30일 보존 스윕 ([26e4957](https://github.com/openmake/openmake_llm/commit/26e4957d73e64701340b2097cd04786dba8d6a23))
* **agent-task:** 작업 기록·감사 로그 90일, 화면 캡처 30일 보존 스윕 ([7535757](https://github.com/openmake/openmake_llm/commit/753575734dd31a9af43de451102ccfe194743249))
* **agent-task:** 작업별 캐시 적중 프롬프트 토큰을 누적해 저장한다 ([fca8689](https://github.com/openmake/openmake_llm/commit/fca8689bfdf3ae63228be3015f5ce19095cd28e9))
* **agent-task:** 재시도 소진 뒤 더 긴 간격으로 기다린다 ([6917d17](https://github.com/openmake/openmake_llm/commit/6917d179428e8ac5067d17373ff96ba469bc7b42))
* **agent-task:** 접기 묶음 임계의 기본값을 8000자로 한다 (실측 근거) ([fe7301a](https://github.com/openmake/openmake_llm/commit/fe7301a4cf6f153e0a53ef7080cec56b12630f17))
* **agent-task:** 접기를 묶음으로 — 회수량이 임계보다 적으면 과거 메시지를 고치지 않는다 ([92b9010](https://github.com/openmake/openmake_llm/commit/92b90108889b581d802affe4b34896c7c2e23587))
* **agent-task:** 접힌 도구 결과 스텁에 명령과 성패를 남긴다 ([83857b9](https://github.com/openmake/openmake_llm/commit/83857b9a94144d0a74363cebd8bc52aa72c50b8e))
* **agent-task:** 종료 알림 유실 재전송·작업 생성 중복 방지를 DB 로 내구화 ([529c222](https://github.com/openmake/openmake_llm/commit/529c222ed3839f5c2481d252816db79f974ab93b))
* **agent-task:** 종료 알림 유실 재전송·작업 생성 중복 방지를 DB 로 내구화 ([3ca0f10](https://github.com/openmake/openmake_llm/commit/3ca0f10dd805c4138047a6dbedf76d2c37e48c1b))
* **agent-task:** 주기 반복 가드, 절단 뒤 마무리 전환, 출력 반복 대응, 다시 읽기 즉시 안내 ([245095e](https://github.com/openmake/openmake_llm/commit/245095e8e2f0ccc3f9bd39475b336fe0bf70f648))
* **agent-task:** 진행 이벤트에 순번을 붙이고 재연결 때 놓친 것을 다시 보낸다 ([49b45e7](https://github.com/openmake/openmake_llm/commit/49b45e714daea2fbeb94a6af5e1a15b308455bfa))
* **agent-task:** 창 초과 오류가 오면 대화를 줄여 같은 턴을 한 번 다시 호출한다 ([6ac6fc5](https://github.com/openmake/openmake_llm/commit/6ac6fc57db83b9a1ec33958e6d8eb1fd93200d9f))
* **agent-task:** 창 초과 판정이 도구 호출 인자·도구 스키마를 세고 실제 사용량으로 보정한다 ([f23c570](https://github.com/openmake/openmake_llm/commit/f23c57046bd26249f0c6bdb59f3803c93c23003c))
* **agent-task:** 창 초과로 메시지를 버릴 때 인계 요약을 남긴다 ([18927d8](https://github.com/openmake/openmake_llm/commit/18927d85d01807203ac2f5ba8f608c002419a6a3))
* **agent-task:** 채팅 위임 중복 방지를 DB 키로도 판정한다 ([6802052](https://github.com/openmake/openmake_llm/commit/68020529dc9e720f0e630e848da0a2f237d05b49))
* **agent-task:** 출력 반복에 대응 — 반복 뒤를 자르고 최종 답은 한 번 다시 요청 ([a59ccb1](https://github.com/openmake/openmake_llm/commit/a59ccb1e9b81dea66da0bdcc0d470d73193da46d))
* **agent-task:** 출력 반복을 작업 단계 기록에 남긴다 ([3e37f00](https://github.com/openmake/openmake_llm/commit/3e37f00c6380ffef164b2f41543ee7e632f9c0b8))
* **agent-task:** 컨텍스트 관리 — 접힌 결과 요약, 인계 요약, 토큰 추정 보정, 창 초과 복구 ([c88aeda](https://github.com/openmake/openmake_llm/commit/c88aeda3f612677e27f06dcb9595af7ebda985dc))
* **agent-task:** 컨텍스트 절단을 작업 단계 기록에 남긴다 ([f6e8f96](https://github.com/openmake/openmake_llm/commit/f6e8f96b4210c35214af4132652c7f421ad02107))
* **agent-task:** 컨텍스트 절단이 되풀이되면 마무리 턴으로 전환 ([6efe595](https://github.com/openmake/openmake_llm/commit/6efe59592aa886d259a7199a1a53ec225e0fb906))
* **agent-task:** 큰 결과 파일 보관·접기 묶음을 기본으로 켠다 (실측) ([c5c703c](https://github.com/openmake/openmake_llm/commit/c5c703c9958fcecdad9ed18cbb50062d29d0631c))
* **agent-task:** 큰 도구 결과를 작업 공간 파일로 보관한다 (기본 꺼짐) ([bafade1](https://github.com/openmake/openmake_llm/commit/bafade17b974a8f1b0348b61cccf8a1038a82c45))
* **agent-task:** 큰 도구 결과의 파일 보관을 기본으로 켠다 (실측 근거) ([60a23f3](https://github.com/openmake/openmake_llm/commit/60a23f35a24611c6ea1aecd2ef883c7d74a4eb64))
* **agent-task:** 큰 파일을 줄 구간으로 나눠 본다 ([bca8eab](https://github.com/openmake/openmake_llm/commit/bca8eab5efbd8b3078954fdb3de5af4081330c18))
* **agent-task:** 큰 파일을 줄 구간으로 나눠 본다 ([a9b6c03](https://github.com/openmake/openmake_llm/commit/a9b6c030076246d1e2bda177ef3b5b6338820ae8))
* **agent-task:** 턴 루프 복구 — 재시도 소진 뒤 대기, 행동 예고 재촉, 깨진 인자·중복 호출 처리 ([a99cd17](https://github.com/openmake/openmake_llm/commit/a99cd17b0aedb16b9580ab91513a53fbfe2d3c50))
* **agent-task:** 파이프에 가려진 실패를 단계별 종료 코드로 알린다 ([ba77a22](https://github.com/openmake/openmake_llm/commit/ba77a2231b93cf536422cb7ab36995bbddb0cad5))
* **agent-task:** 한 응답 안의 같은 읽기 호출은 한 번만 실행한다 ([5721c36](https://github.com/openmake/openmake_llm/commit/5721c36df6e15252b785ba71b41c3dae9d5d1651))
* **approvals:** skill_run 승인에 절차 체크섬 결속, 승인 카드에 절차 본문 표시 ([13519e7](https://github.com/openmake/openmake_llm/commit/13519e7863bf1f04ea721b02ad9fe65192f9bcfc))
* **approvals:** skill_run 승인에 절차 체크섬 결속, 승인 카드에 절차 본문 표시 ([3dcbd44](https://github.com/openmake/openmake_llm/commit/3dcbd442af177bec16080b67ec9147d5e550b0ed))
* **approvals:** 거절 사유 전달, 저장본 가림, 자동승인 바닥, 지시 파일 보호, 무인 실행 즉시 결론 ([85c0e82](https://github.com/openmake/openmake_llm/commit/85c0e820fa1d95a9f74177890a225404b82d55e0))
* **approvals:** 승인 요청 이벤트에 당시 승인 정책을 기록 ([b34b12b](https://github.com/openmake/openmake_llm/commit/b34b12bdfe97096239bbbbdf62a7595873429287))
* **approvals:** 승인 인자 해시 정규화, 오래된 미소비 승인 다시 묻기, 요청 이벤트에 정책 기록 ([b548ed2](https://github.com/openmake/openmake_llm/commit/b548ed29f014e7399673df3b772ff3d343db2ad2))
* **approvals:** 승인 인자 해시를 키 순서와 무관하게, 오래된 미소비 승인은 다시 묻기 ([cf76141](https://github.com/openmake/openmake_llm/commit/cf76141c2fb7623a344e840ccbc791cc45bbc3f4))
* **approvals:** 승인 카드에서 잘린 인자의 전문을 펼쳐 볼 수 있게 ([bb3a580](https://github.com/openmake/openmake_llm/commit/bb3a5801d52f7d0b0f71fed7e62a468f307eab65))
* **approvals:** 승인함과 채팅 인라인 승인에서 잘린 인자의 전문 보기 ([bbf40eb](https://github.com/openmake/openmake_llm/commit/bbf40ebff318aab4b26e15c036158ccd66900098))
* **approvals:** 채팅 인라인 승인에도 인자 전문 보기, 표시 부분을 공용 컴포넌트로 ([d0683d1](https://github.com/openmake/openmake_llm/commit/d0683d1820b3ee757e35e387b72acad8b962b7c9))
* **bridge-core:** Windows 대응 — 셸·PATH·폴더 이름, 일괄 승인 제한, 위험 명령 차단 ([76255d8](https://github.com/openmake/openmake_llm/commit/76255d8ed5d409c86eae4be1c885d77b7014eb29))
* **bridge-core:** 로컬 브라우저 — 전용 프로필 Chrome 을 CDP 로 제어하는 browser 요청 ([41d960d](https://github.com/openmake/openmake_llm/commit/41d960db9f82598248b7dcf5514af56813c8ff77))
* **bridge:** 기기 능력 목록·PC 단위 상한·요청 만료와 중복 검사·끊김 시 결과 불명 처리 ([3e797ec](https://github.com/openmake/openmake_llm/commit/3e797ece9a294e52b51c1eb066071c81a019a0b3))
* **chat:** 도구 실행 결과를 채팅 안에 카드로 보여 준다 ([687b77a](https://github.com/openmake/openmake_llm/commit/687b77ae37d9bece38cd3e231129dd63ea587796))
* **chat:** 채팅 UX 다섯 가지 — 후속 메시지 대기열, 통합 상태 표시, 자동 스크롤 금지, 도구 결과 카드, 브라우저 넘겨받기 ([e581803](https://github.com/openmake/openmake_llm/commit/e581803849157c67e02361346feec58e59cbc274))
* **chat:** 채팅 요청 중복 판정을 공유 저장소로도 선점한다 ([f33a948](https://github.com/openmake/openmake_llm/commit/f33a9484f1b4c67ecd969d8062f78c19f026319e))
* **cli:** ask_human 구조화 질문을 번호 목록으로 보여 주고 번호로 고르게 한다 ([4ec3e5c](https://github.com/openmake/openmake_llm/commit/4ec3e5c6a7cded22f5989a74c5cbe57f903ffd2c))
* **companion:** P1 — 브리지 실행 계약·기기 대기·내부 전용 정책·대기 순번 ([eaaa574](https://github.com/openmake/openmake_llm/commit/eaaa574eec1db8909a69fdf4a05e36866f7b157a))
* **companion:** P2 — 로컬 브라우저(전용 프로필 Chrome)와 사이트 정책 ([57a8689](https://github.com/openmake/openmake_llm/commit/57a8689cccc65295c44c216b9cecb6e27df06353))
* **companion:** P4 — 코어의 Windows 대응과 Windows 트레이 앱(Electron) 본체 ([890878a](https://github.com/openmake/openmake_llm/commit/890878a0be9e071f5f0b25b8a104a14b7784dfdd))
* **companion:** Windows 설치 파일 구성·업데이트 확인·게시 스크립트·설치 안내 ([29457c6](https://github.com/openmake/openmake_llm/commit/29457c60a7649d8999fe40b16465877c4c965411))
* **companion:** Windows 트레이 앱(Electron) 본체 — 폴더 연결·확인 창·알림·브라우저 제어·설정 ([8d39062](https://github.com/openmake/openmake_llm/commit/8d39062545ed730b25ce05e66792cb366cb0f2bf))
* **companion:** 로컬 브라우저 사용 설정·넘겨받기·즉시 중지 ([93f432c](https://github.com/openmake/openmake_llm/commit/93f432c6d698f33b20a0343bc66cf47085a92ee1))
* **companion:** 브라우저 넘겨받은 동안 작업을 주차해 실행 자리 반납 ([0c300b6](https://github.com/openmake/openmake_llm/commit/0c300b673a8b8488cb8d95c47133144375f7732e))
* **companion:** 브라우저 넘겨받은 동안 작업을 주차해 실행 자리 반납 ([74ab2ac](https://github.com/openmake/openmake_llm/commit/74ab2ac006d7ba72a3c62563285762bdb09d9f7d))
* **companion:** 서버 주소를 하나만 넣으면 연결·웹 주소를 서버에 물어 정한다 ([44f1db2](https://github.com/openmake/openmake_llm/commit/44f1db29e25d777e2f9da336c5e4708510d26be5))
* **companion:** 서버 주소를 하나만 넣으면 연결·웹 주소를 서버에 물어 정한다 ([59aad23](https://github.com/openmake/openmake_llm/commit/59aad238d6b53f32f8d926aee68adbd302105595))
* **config:** 브라우저 사이트 정책 판정 — 서버와 기기가 같이 쓰는 순수 로직 ([e642612](https://github.com/openmake/openmake_llm/commit/e64261279847dc64139992525fc144379bf02ed9))
* **cost:** 서브에이전트·goal judge 호출의 비용 행에도 작업 id 귀속 ([779d8c0](https://github.com/openmake/openmake_llm/commit/779d8c0c383b6c3f6c05053c57f6399ac0d04f3c))
* **cost:** 외부 모델 사용분에도 작업 id 귀속 (비용 귀속 문맥) ([b9bc1a6](https://github.com/openmake/openmake_llm/commit/b9bc1a675888b53a287ae878b5f2e00e7734f7d4))
* **deep-research:** 인용 검증에 본문을 읽은 출처와 읽지 못한 출처를 구분 ([632b6ad](https://github.com/openmake/openmake_llm/commit/632b6ad28f48e44ad058450cecbb9bcc4886fdde))
* **deep-research:** 인용 검증에 본문을 읽은 출처와 읽지 못한 출처를 구분 ([7b48ab2](https://github.com/openmake/openmake_llm/commit/7b48ab2b97cb7dcf921655209cbdd043088e7685))
* **eval:** 가드 발동 집계 스크립트 (eval:guard-stats) ([f73780b](https://github.com/openmake/openmake_llm/commit/f73780b8f58798d85dac95b2adce05ab01c4d339))
* **eval:** 가드 발동 집계, 봇 차단 패턴 실측 조정, 평가 관문 추가 ([a073142](https://github.com/openmake/openmake_llm/commit/a07314282a908d5c4801a773c9e6bba3f5161803))
* **eval:** 과제 실행기가 브라우저 과제를 돌리고 정답 문자열로 채점한다 (--browser) ([6b66c26](https://github.com/openmake/openmake_llm/commit/6b66c2637179ee52e2de529b4b5eba24bae59c1d))
* **eval:** 궤적 과정 검사의 골든 묶음·CI 관문·실제 작업 기록 검사 ([f4e7d83](https://github.com/openmake/openmake_llm/commit/f4e7d83e3dd7d8c69d967e7302f782e4c99274a6))
* **eval:** 에이전트 작업 과제 묶음 8건과 야간 회귀 감시 ([9b9b96a](https://github.com/openmake/openmake_llm/commit/9b9b96a0b668d43fe2a45a0dc886563f3e3918a3))
* **eval:** 에이전트 작업 과제 묶음 8건과 야간 회귀 감시, nightly 는 항상 DB 기록 ([b3fb986](https://github.com/openmake/openmake_llm/commit/b3fb986142b9299288237354bff71b65e58ab4a0))
* **eval:** 에이전트 작업 과제 실행기에 과제 선택 옵션 --only ([e73275b](https://github.com/openmake/openmake_llm/commit/e73275be4436f3caa8dbd57d8c91fd403326c643))
* **eval:** 에이전트 작업 궤적 과정 검사와 프롬프트 규칙 제거 실험 ([7f5017c](https://github.com/openmake/openmake_llm/commit/7f5017ca07024a9f5ffb5d021236f5c180c08e44))
* **eval:** 에이전트 작업 궤적의 결정적 과정 검사 ([f0a7c12](https://github.com/openmake/openmake_llm/commit/f0a7c12f206e2e62f6c132d22abefe526c9db4ea))
* **eval:** 프롬프트 규칙 제거 실험 실행기와 첫 측정 ([8971c84](https://github.com/openmake/openmake_llm/commit/8971c84b26dc627ff19f47ad79cca309f5ed0c81))
* fork 때 되묻기 안내 제거, 구조화 질문의 CLI·iOS 표시 ([a2288a8](https://github.com/openmake/openmake_llm/commit/a2288a860b5b211788177a379fc089b8f56ac0ea))
* **ios:** ask_human 구조화 질문을 선택지 버튼으로 보여 준다 ([14c97de](https://github.com/openmake/openmake_llm/commit/14c97de405c20d2ecac5d7a45adc018c1c0030b0))
* **llm:** 응답 usage 의 캐시 적중 프롬프트 토큰을 metrics 에 싣는다 ([60ba278](https://github.com/openmake/openmake_llm/commit/60ba2784e28c043218847e235ac8aa429da7d73d))
* **local-bridge:** 관리자 연결 기기 화면과 키 폐기 시 브리지 연결 끊기 ([c4d848b](https://github.com/openmake/openmake_llm/commit/c4d848bbbc4d561feab8a950e63e88fd9231e246))
* **local-bridge:** 관리자 연결 기기 화면과 키 폐기 시 브리지 연결 끊기 ([9845075](https://github.com/openmake/openmake_llm/commit/9845075d8314189bb70e0ffb802e894cab1e14d5))
* **model-slots:** 슬롯과 종류가 맞지 않는 로컬 모델 배정을 거절한다 ([ba795c4](https://github.com/openmake/openmake_llm/commit/ba795c45ce33eb7ce6ceef4fb2b4090246aa2c66))
* **music:** 음악 생성에 Gemini Lyria 모델을 배정할 수 있다 ([f3ea006](https://github.com/openmake/openmake_llm/commit/f3ea0062dd7d88273d1c10ee076ec072007f7ab7))
* **omk:** env install·update 가 egress 프록시 이미지도 빌드 ([c961354](https://github.com/openmake/openmake_llm/commit/c961354e80272b76b2a40cb7e80f7f73bc243534))
* **omk:** env install·update 가 egress 프록시 이미지도 빌드 ([1b5d797](https://github.com/openmake/openmake_llm/commit/1b5d79703779eddd0bd8dc17f6ae7dd77a64bcb7))
* **omk:** 스모크·결과 표지·dev → main 자동 승격 ([5a14cfa](https://github.com/openmake/openmake_llm/commit/5a14cfafcd7b6b217d2c7a32e783d85290c77979))
* **omk:** 스모크·결과 표지·dev → main 자동 승격 ([c5f4098](https://github.com/openmake/openmake_llm/commit/c5f4098fb97439e3c47ea7284523e30e269ba109))
* **orchestrator:** jev-decision 등록 + 미디어 게이트 셰도우(기록 전용) ([2edfb6c](https://github.com/openmake/openmake_llm/commit/2edfb6ce1ba4a46fb3abec72bd583ae81f3d02fa))
* **orchestrator:** jev-decision 의사결정 어댑터 등록 + 미디어 게이트 셰도우 기록 ([6b75372](https://github.com/openmake/openmake_llm/commit/6b7537284f6a8c6f1c4a99bdb616e3105876b060))
* **orchestrator:** 미디어 게이트로 Planner 생략(기본 꺼짐) ([0123264](https://github.com/openmake/openmake_llm/commit/012326414e688bcc0f58702bddec6c87b5ca02e9))
* **provider:** Google AI(Gemini API) 외부 provider 추가 ([5af2676](https://github.com/openmake/openmake_llm/commit/5af26768d2f5fd43e68a1c259a467a8811936a7f))
* **provider:** Google AI(Gemini API) 외부 provider 추가 ([b29eb4f](https://github.com/openmake/openmake_llm/commit/b29eb4f00497eddcbffb833ec66a2e5c15f3a825))
* **reliability:** 채팅 송신 백프레셔·작업 생성 중복 방지·브리지 재연결 분산 ([42266f3](https://github.com/openmake/openmake_llm/commit/42266f3d02c0f1a35e0ee2afe88e7215d6a31192))
* **reliability:** 채팅 송신 백프레셔·작업 생성 중복 방지·브리지 재연결 분산 ([53b0ac5](https://github.com/openmake/openmake_llm/commit/53b0ac504c7054014ae5bbf610b71f8dd08f5868))
* **task-sandbox:** 브라우저 결과가 봇 차단·캡차 화면으로 보이면 경고를 붙인다 ([bb9294e](https://github.com/openmake/openmake_llm/commit/bb9294e100dc2e27b99b2514953c5d3221eebcf7))
* **task-sandbox:** 브라우저 컨테이너 안 목적지 검사와 확인창 정책 ([6dbf27b](https://github.com/openmake/openmake_llm/commit/6dbf27b0c3d26fc4ac6040ecda9a52c50095b221))
* **task-sandbox:** 브라우저 컨테이너 안 목적지 검사와 확인창 정책 ([83c7862](https://github.com/openmake/openmake_llm/commit/83c7862b60a311a8c68716458347ad087be5c2a7))
* **task-sandbox:** 브라우저가 리다이렉트로 도착한 주소를 다시 검사해 막힌 주소면 결과를 주지 않는다 ([b3b294d](https://github.com/openmake/openmake_llm/commit/b3b294d883896c61f70ee3cf6432df1552e6bdf8))
* **tool-policy:** high-risk 정책에서 외부 MCP 서버 도구도 승인, 재분류 env 오류는 경고로 ([cb56ef7](https://github.com/openmake/openmake_llm/commit/cb56ef726aae9aa3b4633b76285a557d5a6bd7b4))
* **tool-policy:** high-risk 정책에서 외부 MCP 서버 도구도 승인, 재분류 env 오류는 경고로 ([860ef35](https://github.com/openmake/openmake_llm/commit/860ef355eeeaa23b033258da25e1b4cd3eded28e))
* **web-search:** 같은 사용자·같은 질의의 검색 결과를 잠시 기억하고 동시 호출을 합친다 ([589c914](https://github.com/openmake/openmake_llm/commit/589c9141f9357a9fe2bcd480e6e1f9a68dc30791))
* **web:** 과거 대화를 읽는 중에는 자동 스크롤하지 않는다 ([45c2398](https://github.com/openmake/openmake_llm/commit/45c239825a72b94a845e688af6f58eb74802e134))
* **web:** 답변 중에 보낸 메시지를 대기열에 쌓고 순서대로 보낸다 ([9b60dd3](https://github.com/openmake/openmake_llm/commit/9b60dd3b9f97321cfbf204a477541396e8f9ce1c))
* **web:** 메모리 저장 승인 카드에 저장할 문장 전문을 보인다 ([30ae4f3](https://github.com/openmake/openmake_llm/commit/30ae4f3a59c4b0aa1679ecdb0cec169eb12a3c74))
* **web:** 자동으로 꺼진 예약에 사유를 보여 준다 ([aeeb913](https://github.com/openmake/openmake_llm/commit/aeeb9133c20091aa670df81f077365d4a3b7b0e9))
* **web:** 작업 실패 사유를 분류 7종 모두 원인과 다음 행동으로 보여 준다 ([11c956d](https://github.com/openmake/openmake_llm/commit/11c956df4e9af7a228c84da6b2af0625fa4a9b93))
* **web:** 작업 카드의 토큰 아래에 캐시 적중률을 보여 준다 ([d09adad](https://github.com/openmake/openmake_llm/commit/d09adadbf1e7c52b6905ce5c507bc330bdd68e37))
* **web:** 지금 하는 일을 사이드바 한 곳에서 본다 ([a712735](https://github.com/openmake/openmake_llm/commit/a7127358c65dc0786e133ac2b5f73f5cd8ea3dea))
* **web:** 채팅 인라인 승인 카드에도 거절 사유 입력을 둔다 ([bd853df](https://github.com/openmake/openmake_llm/commit/bd853dfafd4accdb4034d6731d305a1be6e49768))
* **web:** 통합 상태 배지 중복 집계 제거, 작업 화면에서도 상세 열기, 넘겨받기 시작 주소 ([eea72fc](https://github.com/openmake/openmake_llm/commit/eea72fc1c062995c7d43a58082682f5c586da1dd))
* 브라우저 리다이렉트 재검사·컨테이너 정리, MCP 스키마·미디어 처리, 검색 메모 ([230bf27](https://github.com/openmake/openmake_llm/commit/230bf270b1f0060af92284a054343dc7ce5065be))
* 파이프에 가려진 실패 경고, 브라우저 과제 실행기 연결 ([4635706](https://github.com/openmake/openmake_llm/commit/46357061d5ac4b93942845d0eb105385a157d59c))


### 🐛 버그 수정

* **agent-task:** CI 게이트 통과 — 파일 크기 상한·iOS 생성 코드 ([3c087b4](https://github.com/openmake/openmake_llm/commit/3c087b4d4d4f29b9de55aab6a3bf2bfed2f9942d))
* **agent-task:** fork 한 작업에 모델 응답 되묻기도 따라가지 않게 한다 ([f44b976](https://github.com/openmake/openmake_llm/commit/f44b976c9064877d6478ff37d4e704dd8cd2b816))
* **agent-task:** fork 한 작업에 일회성 자원 안내가 따라가지 않게 한다 ([2d8df71](https://github.com/openmake/openmake_llm/commit/2d8df71f932f6bae071214817ce00af625d6412d))
* **agent-task:** stuck 안내를 도구 호출과 그 결과 사이에 넣지 않는다 ([76aa493](https://github.com/openmake/openmake_llm/commit/76aa49339831f51d965ff6519fc671d7123cbdfb))
* **agent-task:** 검증 증거 원장이 게이트와 같은 테스트 실행만 증거로 친다 ([cf97a10](https://github.com/openmake/openmake_llm/commit/cf97a103799eba691575158524c94e3e2d25c044))
* **agent-task:** 결과 불명 쓰기의 재실행은 사용자에게 묻고, 실패 사유·대기 순번을 채팅 카드에 표시 ([e18ac8d](https://github.com/openmake/openmake_llm/commit/e18ac8dee2e5d035282537b0c89c4caad6befa3e))
* **agent-task:** 결과 불명 쓰기의 재실행은 사용자에게 묻고, 실패 사유·대기 순번을 채팅 카드에 표시 ([cb15192](https://github.com/openmake/openmake_llm/commit/cb151923746b2b1d805c9b360f70fec8b83edfed))
* **agent-task:** 교훈 조회에서 예약 실행과 환경 탓 실패를 뺀다 ([adc3549](https://github.com/openmake/openmake_llm/commit/adc35495f718627ced9376bb4d01777710b4aeda))
* **agent-task:** 끝난 서브 결과 재사용에 만료를 둔다 (기본 6시간) ([b7c63d3](https://github.com/openmake/openmake_llm/commit/b7c63d3ab19018588670d2fb888c035e3a764e33))
* **agent-task:** 넘겨받은 브라우저에도 목적지 검사를 적용 ([7a255e2](https://github.com/openmake/openmake_llm/commit/7a255e2eb3162346c0c90abdfb53990de2abb851))
* **agent-task:** 누적 토큰을 종료 때만이 아니라 매 갱신에 저장 ([e36ae26](https://github.com/openmake/openmake_llm/commit/e36ae263a7bf052daea782a64cefbcd9c433b558))
* **agent-task:** 도구 턴 모델 호출의 무응답을 감지해 일찍 다시 시도한다 ([9fbb5de](https://github.com/openmake/openmake_llm/commit/9fbb5de85c65bbd4415ff5add58ca97579dfbb07))
* **agent-task:** 도구 턴 모델 호출의 무응답을 감지해 일찍 다시 시도한다 ([f67d3d3](https://github.com/openmake/openmake_llm/commit/f67d3d337df324cd49a39f174a528695e2625267))
* **agent-task:** 로컬 실행에서 테스트 러너 탐지가 확인 창을 띄우지 않게 ([16cbb8d](https://github.com/openmake/openmake_llm/commit/16cbb8d4fb12bdcbe0cca7953f93258d5307f56c))
* **agent-task:** 메모리 저장 도구의 노출·상한과 하위 에이전트 캐시 집계 보완 ([721a67b](https://github.com/openmake/openmake_llm/commit/721a67ba6c07ea4444ec5d70ed77b89c60b9a877))
* **agent-task:** 메모리 저장 도구의 노출·상한과 하위 에이전트 캐시 집계 보완 ([600ef36](https://github.com/openmake/openmake_llm/commit/600ef365da01472b79f6d559ed9a06e2c6a57431))
* **agent-task:** 무응답 감시가 걸린 호출에는 호출 상한을 적용하지 않는다 ([5cafbc9](https://github.com/openmake/openmake_llm/commit/5cafbc9d261dad459fcb5bd5577c59c5d9073123))
* **agent-task:** 무응답 기한의 절반을 넘긴 청크 간격을 경고로 남긴다 ([60b293f](https://github.com/openmake/openmake_llm/commit/60b293fadf7e32d7ea253e522504390301eaccdc))
* **agent-task:** 사용자가 요청한 반복 출력은 자르지 않게 ([b79604e](https://github.com/openmake/openmake_llm/commit/b79604e3c2f7da40997ccd36e8fd8fd9a25e2ad7))
* **agent-task:** 샌드박스를 받지 못한 작업을 조용히 진행시키지 않는다 ([ebb665b](https://github.com/openmake/openmake_llm/commit/ebb665b0c917ef7d9962958dba83115db71b5dc8))
* **agent-task:** 샌드박스를 받지 못한 작업을 조용히 진행시키지 않는다 ([991ecc7](https://github.com/openmake/openmake_llm/commit/991ecc703a2e78c55389f0725846ffada6a2a216))
* **agent-task:** 서브에이전트 승인 대기를 목록·부모 상태에 반영한다 ([652ee19](https://github.com/openmake/openmake_llm/commit/652ee19f0418c6844b8af198ec70b38e3de2c462))
* **agent-task:** 서브에이전트 응답 언어를 이름으로 짚는다 ([d55b839](https://github.com/openmake/openmake_llm/commit/d55b839f2a7b42c44b1fc517f7dd263fef75aac2))
* **agent-task:** 서브에이전트 응답 언어를 이름으로 짚는다 ([82ae0fc](https://github.com/openmake/openmake_llm/commit/82ae0fcfc9a4e0de57f1773a70d168a6c5988ef2))
* **agent-task:** 서브에이전트에 쓸 수 있는 도구 범위를 알린다 ([edaa8c2](https://github.com/openmake/openmake_llm/commit/edaa8c260c80ebe51506c0f9d58454eded9ca0ed))
* **agent-task:** 서브에이전트에 쓸 수 있는 도구 범위를 알린다 ([3de041f](https://github.com/openmake/openmake_llm/commit/3de041f954096ef5eb4f876053f9af031c41f128))
* **agent-task:** 설치본에서 작업 파일 다운로드가 404 로 떨어지던 문제 ([cfaec85](https://github.com/openmake/openmake_llm/commit/cfaec8520ec549b45f8ca8f46d9242be2691b012))
* **agent-task:** 설치본에서 작업 파일 다운로드가 404 로 떨어지던 문제 ([df00de9](https://github.com/openmake/openmake_llm/commit/df00de911c10fb8a92ca8201f811abc01c6a9726))
* **agent-task:** 승인 대기로 주차될 때 넘겨받은 브라우저 세션을 내리지 않는다 ([25b8402](https://github.com/openmake/openmake_llm/commit/25b84023981b62fb4f64027c76818f564a99298f))
* **agent-task:** 승인 저장본 가림을 낱말 단위로 좁혀 승인할 내용이 보이게 한다 ([b0ac38c](https://github.com/openmake/openmake_llm/commit/b0ac38c7e74a91e1292f1dbb622a0fa27a4dc17b))
* **agent-task:** 승인 저장본의 비밀 값을 가린다 ([e311234](https://github.com/openmake/openmake_llm/commit/e3112343a3d4699c3f8517551f8ccd03dc887a14))
* **agent-task:** 위임 입력 검사의 최소 길이를 한글·한자·가나에 맞춘다 ([4ff01de](https://github.com/openmake/openmake_llm/commit/4ff01deb6e83e9ac088022b9691fc148912210a9))
* **agent-task:** 위임 최소 글자 한국어 보정, 자가 보고 문구, 재사용 만료, 인계 요약 뒤 사용 도구 복원 ([3eb130b](https://github.com/openmake/openmake_llm/commit/3eb130b9f2d756b5357a1fb0d35788637668eccd))
* **agent-task:** 인계 요약 뒤 재개해도 사용 도구가 복원된다 ([68ab050](https://github.com/openmake/openmake_llm/commit/68ab0506236e17fdbbbd198bcc73c0754c9558bf))
* **agent-task:** 자가 보고 안내가 추가 도구 호출을 유도하지 않게 한다 ([8d714c4](https://github.com/openmake/openmake_llm/commit/8d714c490356d503e8849b6a4b02f5a16eea9844))
* **agent-task:** 자동 승인 모드에서 로컬 브라우저의 읽기는 묻지 않는다 ([11e942c](https://github.com/openmake/openmake_llm/commit/11e942c8dee91faf5888f95c953ae1642859b473))
* **agent-task:** 자동 승인 모드에서 로컬 브라우저의 읽기는 묻지 않는다 ([bdb1dfc](https://github.com/openmake/openmake_llm/commit/bdb1dfc48f91d4f913774172e9ee7f4da2fe64a9))
* **agent-task:** 작업 도중 지시로 요청한 반복 출력도 자르지 않게 ([ff4657c](https://github.com/openmake/openmake_llm/commit/ff4657cf8a8b970b2e822aedc41b943a6b20f551))
* **agent-task:** 작업 변경분에 제품 내부 파일이 섞이지 않게 한다 ([ccdf4dc](https://github.com/openmake/openmake_llm/commit/ccdf4dc68066d236119c5059a50cefcc9f5be6f7))
* **agent-task:** 재개 뒤 검증 누락, fork 안내, ask_human 설명 ([a148c84](https://github.com/openmake/openmake_llm/commit/a148c84575f6bda02d3efbbe058e3a70152e2d3f))
* **agent-task:** 재개 뒤 검증 누락, fork 안내, ask_human 설명 ([3b2a05b](https://github.com/openmake/openmake_llm/commit/3b2a05bfee1461df14caa61d6ad6e91b2a02e894))
* **agent-task:** 재개 때 승인 정책 유지, 기기 대기·사이트 쓰기를 화면에 표시 ([3889cd5](https://github.com/openmake/openmake_llm/commit/3889cd5ad0a74dfa2a1c82c87cd3b99a2d5ddd36))
* **agent-task:** 재개 때 승인 정책 유지, 기기 대기·사이트 쓰기를 화면에 표시 ([ebafc90](https://github.com/openmake/openmake_llm/commit/ebafc9006b1e2914140a5d3691d63ad367e5a10b))
* **agent-task:** 절차 스킬 평문 저장·사용 기록 중복·목록 섞임 ([02dfa66](https://github.com/openmake/openmake_llm/commit/02dfa668f9306d532fb7d5b299b8ed1fc33d769a))
* **agent-task:** 절차 스킬 평문 저장·사용 기록 중복·목록 섞임 ([5c0ba28](https://github.com/openmake/openmake_llm/commit/5c0ba28244dca28dbad1875542313ae70e8e7bad))
* **agent-task:** 접기 묶음으로 미뤄 둔 접기가 있으면 창 초과 때 요약으로 버리기 전에 먼저 접는다 ([aa4206d](https://github.com/openmake/openmake_llm/commit/aa4206d2fa87cad2667c0e11efc2c9927b271bf8))
* **agent-task:** 중간 지시가 온 바로 그 턴부터 memory_save 를 보여 준다 ([51a90e3](https://github.com/openmake/openmake_llm/commit/51a90e3115d4e5f21e780fca5150413f2a32f8e0))
* **agent-task:** 파일로 보관한 도구 결과를 접어도 보관 경로를 스텁에 남긴다 ([81e6116](https://github.com/openmake/openmake_llm/commit/81e61168ab6f7a6bf2d3c6e071e28fea94034d80))
* **approvals:** 승인 저장본 가림 범위를 좁히고 인라인 승인에 거절 사유 입력 추가 ([2791b45](https://github.com/openmake/openmake_llm/commit/2791b4547ce4e9217af819a708dfa1616ba5bf1c))
* **chat:** 답변 중 새 대화를 열면 생성을 멈추고, 거절된 요청(400)의 안내 문구를 바로잡는다 ([edf423f](https://github.com/openmake/openmake_llm/commit/edf423fcc96baeaefbb12c48d28d7dce52e2cd21))
* **chat:** 소켓 핸들러 파일 크기 상한(600줄) 맞춤 ([0483cad](https://github.com/openmake/openmake_llm/commit/0483cadde68e72b8d4ae31a3a70140ccc0f81716))
* **chat:** 업스트림이 요청을 거절한 400 은 로컬로 폴백하지 않는다 ([8873e2d](https://github.com/openmake/openmake_llm/commit/8873e2d053b861330c34af6fa6c43ea037fb2e00))
* **ci:** iOS 가 문자열·객체 두 가지 summary 를 받게 하고, 넘겨받기 라우트 테스트의 대기를 응답 기준으로 바꾼다 ([6a0167c](https://github.com/openmake/openmake_llm/commit/6a0167cc1bf877579f2d9882506f9e25ae4e29d3))
* **cli:** 레포가 아닌 폴더에서 git 오류 문구가 터미널에 찍히지 않게 ([6bfba0c](https://github.com/openmake/openmake_llm/commit/6bfba0cb6d59241754eac39930d6257bec5f2a1b))
* **db:** 기본 MCP 서버(noapi-google-search)를 꺼진 채로 심는다 ([4518481](https://github.com/openmake/openmake_llm/commit/45184819a4130c9b16f480268090ee12b56b311e))
* **deploy:** 기본 포트가 아닌 설치본에서 생성 이미지가 500 이던 문제 ([215b43a](https://github.com/openmake/openmake_llm/commit/215b43ab91364d93abe328bfa831148c706ca020))
* **deploy:** 기본 포트가 아닌 설치본에서 생성 이미지가 500 이던 문제 ([141c88e](https://github.com/openmake/openmake_llm/commit/141c88e7c9750f45162cc4eb21cd0663e02e684a))
* **deps:** @grpc/grpc-js 1.14.5 로 올려 audit 게이트 통과 ([34d3936](https://github.com/openmake/openmake_llm/commit/34d39361dcdef07c7d36356e9592d080e50e718d))
* **deps:** @grpc/grpc-js 1.14.5 로 올려 audit 게이트 통과 (GHSA-m9gg-hp2v-232j) ([a9957f8](https://github.com/openmake/openmake_llm/commit/a9957f8410b9c44aa845add8d5d8166b88eddaea))
* **desktop-native:** dmg 생성이 간헐 실패하면 다시 시도한다 ([27f0cc2](https://github.com/openmake/openmake_llm/commit/27f0cc2f8b2fd63d8ab06c0856bed3f21450c77b))
* **desktop-native:** 빌드 버전을 게시본보다 높게 맞추고, 쓸 수 없는 위치에서는 업데이트를 받지 않는다 ([32b1465](https://github.com/openmake/openmake_llm/commit/32b14651193b3487f282f9fad5b805a8a91b653a))
* **desktop-native:** 빌드 버전을 게시본보다 높게 맞추고, 쓸 수 없는 위치에서는 업데이트를 받지 않는다 ([f90b2a0](https://github.com/openmake/openmake_llm/commit/f90b2a0d2e36ecf3afac1525b7a7c1fcf23400b9))
* **desktop-windows:** 아이콘 파일을 저장소에 포함 — *.png 무시 규칙의 예외로 둔다 ([b52d8ed](https://github.com/openmake/openmake_llm/commit/b52d8eddeca11565833bf86e1a4e378b1620c6ee))
* **desktop-windows:** 트레이에 OpenMake 로고를 쓴다 — 빈 아이콘이라 작업 표시줄에 보이지 않았다 ([7673e5e](https://github.com/openmake/openmake_llm/commit/7673e5e4ac77c69d3a679ab19aba9d03b394bce6))
* **desktop-windows:** 트레이에 OpenMake 로고를 쓴다 — 빈 아이콘이라 작업 표시줄에 보이지 않았다 ([bb145a6](https://github.com/openmake/openmake_llm/commit/bb145a6c87c84c23a683bfa712279f20463a6303))
* **env:** omk dev setup 에 --dgx-host 추가, 전역 오류 화면의 lint 오류 정리 ([971f119](https://github.com/openmake/openmake_llm/commit/971f1190346f0bf421b5eadcef9339bea8c1a336))
* **eval:** 에이전트 작업 과제 실행 전에 스키마 초기화를 기다린다 ([3715275](https://github.com/openmake/openmake_llm/commit/3715275f1e7d1bb87af3786322c9362f5fbbd5b5))
* **eval:** 에이전트 작업 과제 실행 전에 스키마 초기화를 기다린다 ([ca23763](https://github.com/openmake/openmake_llm/commit/ca2376356e448c53180e71615bcd29137aa2e64f))
* **eval:** 접기 회상·메모리 순위 평가가 저장소 .env 를 스스로 읽는다 ([cf5f541](https://github.com/openmake/openmake_llm/commit/cf5f5411d708015f586ab6e7f94ea607e7f4d749))
* **eval:** 평가 실행기가 서버와 다른 실행 소유권 이름을 쓴다 ([895ae51](https://github.com/openmake/openmake_llm/commit/895ae513d834b9ebd1a935d6f47d1bb8dcea8f74))
* hermes 검토에서 남은 항목 마무리 (메모리 쓰기·캐시 토큰·넘겨받기 브라우저 검사 외) ([4827d65](https://github.com/openmake/openmake_llm/commit/4827d65b6fed628aff2187b99d08cefe406b8241))
* http 중복 방지 키, refresh 잠금의 localStorage 폴백, 구 배정 경로의 슬롯 종류 검증 ([084daae](https://github.com/openmake/openmake_llm/commit/084daaecfc78e3f4dc3696a5d0a9fca86a32d276))
* **install:** 이 클론의 개발 서버가 잡은 포트는 옮기지 않는다 ([624b56c](https://github.com/openmake/openmake_llm/commit/624b56c9dbb527b804a748abb98a9d89649ba34a))
* **ios:** 채팅·비교 화면 모델 선택지에서 비채팅 모델 제외 ([189cc93](https://github.com/openmake/openmake_llm/commit/189cc933524fc9a505d785acedc384d8457412f8))
* **ios:** 채팅·비교 화면의 모델 선택지에서 비채팅 모델 제외 ([193be6c](https://github.com/openmake/openmake_llm/commit/193be6c65d339db00870c26aec971e1ce36a4c54))
* **llm:** 요청 priority 를 extra_body 에도 실어 게이트웨이 뒤 vLLM 까지 전달 ([1c1cff5](https://github.com/openmake/openmake_llm/commit/1c1cff555dd22a714ef1228be8a3bbe5b20284fd))
* **llm:** 요청 priority 를 extra_body 에도 실어 게이트웨이 뒤 vLLM 까지 전달 ([5b5f188](https://github.com/openmake/openmake_llm/commit/5b5f1885bb4e8c2e28db465dc9d080325188ea78))
* **local-bridge-core:** 재연결 백오프 테스트가 느린 CI 에서 흔들리지 않게 예약 횟수로 기다린다 ([c27af71](https://github.com/openmake/openmake_llm/commit/c27af7199ed1be3c25eb0d34c54c5c780fc8a5e5))
* **local-bridge:** 차단 목록 매칭 전에 제어 문자·줄 이음·$IFS·빈 따옴표를 정리 ([6f54f6a](https://github.com/openmake/openmake_llm/commit/6f54f6a33fb4c5c9109fce2d088348d3aa082ec4))
* **local-bridge:** 키 만료일 변경·계정 비활성화 때도 브리지 연결을 끊는다 ([690f5ae](https://github.com/openmake/openmake_llm/commit/690f5ae8403efca808bb74caa639ebb6d02fe2b2))
* **local-bridge:** 키 만료일 변경·계정 비활성화 때도 브리지 연결을 끊는다 ([b9fae0f](https://github.com/openmake/openmake_llm/commit/b9fae0f2ace7af45662d887ef599068bb87f6b8e))
* **local-browser:** 입력 결과에 실제 값을 돌려준다 — 확인하려고 같은 입력을 되풀이하지 않게 ([810d20d](https://github.com/openmake/openmake_llm/commit/810d20de0ba66f04d480a9d0f9e1c72d6c780a03))
* **local-browser:** 입력 결과에 실제 값을 돌려준다 — 확인하려고 같은 입력을 되풀이하지 않게 ([7cf08f0](https://github.com/openmake/openmake_llm/commit/7cf08f0d4c1b8fd37d6370bf946fb0f07a6afcc9))
* **mcp:** mcp_list_tools·mcp_call 이 전역 MCP 서버도 찾게 ([0eaf500](https://github.com/openmake/openmake_llm/commit/0eaf500a7db99f9eda026035874d1539faf12e26))
* **mcp:** 도구 결과의 이미지·오디오를 base64 로 싣지 않고 파일로 저장하거나 생략 안내로 바꾼다 ([9b09642](https://github.com/openmake/openmake_llm/commit/9b096424ca3d00886a8762f3542fab193c756c3e))
* **mcp:** 서버를 삭제하면 그 서버의 캐시 볼륨도 치운다 ([b7929f9](https://github.com/openmake/openmake_llm/commit/b7929f959ca80a154b36f80e4e36412a2b4f8608))
* **mcp:** 외부 도구 스키마의 $ref 를 인라인으로 풀어 끊긴 참조를 없앤다 ([3bc3f36](https://github.com/openmake/openmake_llm/commit/3bc3f36670f260cba3d02f7512994c403a328c1a))
* **mcp:** 전역 MCP 서버 자동 재연결 — 부팅 실패·예기치 않은 종료 뒤 백오프 재시도 ([fb8abda](https://github.com/openmake/openmake_llm/commit/fb8abda0aae6ccab87a85f405355b4d13d0b811b))
* **mcp:** 전역 MCP 서버 자동 재연결 — 부팅 실패·예기치 않은 종료 뒤 백오프 재시도 ([aa3a138](https://github.com/openmake/openmake_llm/commit/aa3a1382733ff6ba2d6a68494c8ed317f67623ac))
* **omk:** 'omk dev setup' 도 omk 래퍼를 깐다 ([d7f6d9d](https://github.com/openmake/openmake_llm/commit/d7f6d9d728eed5bd075853b6b48728c2743d79dc))
* **omk:** 'omk dev up' 도 래퍼가 없으면 깐다 ([3800739](https://github.com/openmake/openmake_llm/commit/3800739b5ad7da3789c92c24d5153dcef80972fe))
* **omk:** 'omk dev up' 도 래퍼가 없으면 깐다 ([1ad8c83](https://github.com/openmake/openmake_llm/commit/1ad8c8331e59b434d9aa36013f86f6a6846796dc))
* **omk:** brew node@24 에서 PM2 가 Next 웹을 못 띄우는 문제 ([52109dc](https://github.com/openmake/openmake_llm/commit/52109dc24f42a8bdf7fa9a211dff1d9a623b3cfc))
* **omk:** brew node@24 에서 PM2 가 Next 웹을 못 띄우는 문제 — '@' 없는 인터프리터를 준다 ([cf3828f](https://github.com/openmake/openmake_llm/commit/cf3828f5ec03a18f647f8bfd110985bc41e45eea))
* **omk:** dev setup 테스트가 실제 스택을 띄우지 않게 한다 ([332f0a3](https://github.com/openmake/openmake_llm/commit/332f0a31c04f6a10e235fa05dd7181261372bc2d))
* **omk:** egress 프록시 컨테이너 교체 판정을 소스 해시 라벨로 ([a82ae06](https://github.com/openmake/openmake_llm/commit/a82ae063c9a8004452cb1147987a3d2d87f664ec))
* **omk:** egress 프록시 컨테이너 교체 판정을 소스 해시 라벨로 ([33304b9](https://github.com/openmake/openmake_llm/commit/33304b9d0b233d21d99712e3c285ff7b792230b0))
* **omk:** shellcheck SC2034 — 테스트의 가짜 dev_locate 가 채우는 변수는 cmd_dev_setup 이 읽는다 ([0e5ffdb](https://github.com/openmake/openmake_llm/commit/0e5ffdb4e35b371ef2dc0acaea5cb5e70e94eae1))
* **omk:** 빌드 실패한 커밋에 통과 표지가 붙는 문제, 필수 체크 없이 자동 머지가 걸리는 문제 ([d6fbf5e](https://github.com/openmake/openmake_llm/commit/d6fbf5e401f30223c97f56f9493e3dbf25e7a435))
* **omk:** 빌드 실패한 커밋에 통과 표지가 붙는 문제, 필수 체크 없이 자동 머지가 걸리는 문제 ([fbae1a4](https://github.com/openmake/openmake_llm/commit/fbae1a4a4a17e91351ff0401c923e9c51da49018))
* **omk:** 작업 클론 안의 'omk dev' 는 그 클론의 omk.sh 로 실행한다 ([1293e67](https://github.com/openmake/openmake_llm/commit/1293e67d56c8e3792ce7f985f90b42d64d92a2fe))
* **omk:** 작업 클론 안의 'omk dev' 는 그 클론의 omk.sh 로 실행한다 ([cee84c5](https://github.com/openmake/openmake_llm/commit/cee84c596c0cb14ce015b0607554753a9d41442e))
* **org-policy:** 조직 BROWSER_SITE_POLICY 저장 시 전역 설정과 같은 패턴 검증 ([993085a](https://github.com/openmake/openmake_llm/commit/993085a829ed04cc92b4441718ad950001976ed1))
* **org-policy:** 조직 BROWSER_SITE_POLICY 저장 시 전역 설정과 같은 패턴 검증을 한다 ([467a8a4](https://github.com/openmake/openmake_llm/commit/467a8a4d8c72e2e5905c9e503efdf88e6d34513f))
* **providers:** API 키 거절 안내와 키 검증을 실제 호출로 ([ac315cd](https://github.com/openmake/openmake_llm/commit/ac315cda07b3d5ead3cad0a4300af8840f96f630))
* **providers:** API 키 거절을 그대로 알리고, 키 검증을 실제 호출로 확인 ([f2e1bb5](https://github.com/openmake/openmake_llm/commit/f2e1bb5212e937ca5352e912c8476f63d08a2983))
* stuck 안내의 자리, 평가 실행기의 실행 소유권 이름 ([9049092](https://github.com/openmake/openmake_llm/commit/9049092368ed6175fe78899c8be707597487b57b))
* **task-runtime:** 샌드박스 브라우저의 입력 결과에 실제 값을 돌려준다 ([5be50ec](https://github.com/openmake/openmake_llm/commit/5be50ec9e61dc92677901c7366522733194e22ae))
* **task-runtime:** 샌드박스 브라우저의 입력 결과에 실제 값을 돌려준다 ([cb74e44](https://github.com/openmake/openmake_llm/commit/cb74e449cc2e42872129f404840ba8ad4391c483))
* **task-sandbox:** 봇 차단 감지 패턴을 실제 페이지 실측에 맞춰 조인다 ([393974f](https://github.com/openmake/openmake_llm/commit/393974fc29e7eb5593374cd8ee137d412bd38700))
* **task-sandbox:** 봇 차단 경고가 캡차 설명 글·오류 안내 문서·로그인 폼에 붙던 오탐을 줄인다 ([923d523](https://github.com/openmake/openmake_llm/commit/923d523784952be7015d82ccbd2d258d90990794))
* **task-sandbox:** 브라우저 실행 중에 사용자가 넘겨받았으면 결과를 버린다 ([9a836be](https://github.com/openmake/openmake_llm/commit/9a836be8e1ff693280949e8952f306d3a156c606))
* **task-sandbox:** 일회성 브라우저 컨테이너에 이름을 붙이고 시간 초과 때 컨테이너까지 정리한다 ([74c0bfc](https://github.com/openmake/openmake_llm/commit/74c0bfcba00480e327f078183d9ef9d6b7761603))
* **task-sandbox:** 타임아웃·취소 뒤 컨테이너 안 프로세스가 계속 돌던 문제 ([b988163](https://github.com/openmake/openmake_llm/commit/b988163f1c455364086a27c60829591ab991f619))
* **web:** escape literal ${KEY} in marketplace secretNote ([aa1f275](https://github.com/openmake/openmake_llm/commit/aa1f27512ad6cb28f04642ebf11a9b6413ea301a))
* **web:** http 접속에서 파일 첨부가 죽고 세션 이관이 400 나던 문제 ([a24a88e](https://github.com/openmake/openmake_llm/commit/a24a88e438d498445dae59dfa7324214273f9e06))
* **web:** http 접속의 첨부 오류·세션 이관 400, 개발 모드 소켓 경고 ([f592a63](https://github.com/openmake/openmake_llm/commit/f592a63241764bf82f3fce6a1a16dc3f89c4a906))
* **web:** pin react version in eslint settings for eslint 10 ([5393036](https://github.com/openmake/openmake_llm/commit/5393036dede70f8ed4cec49a2b3ba739a65e2e7e))
* **web:** re-handshake chat socket after session restore, single-flight refresh ([ecf1528](https://github.com/openmake/openmake_llm/commit/ecf1528625a335fe47a2bbe3e80830c7f9519b16))
* **web:** retry auth sync on server errors, serialize token refresh across tabs ([25b33de](https://github.com/openmake/openmake_llm/commit/25b33dee153e04fd6a1a495222f8e28cdc93c46f))
* **web:** 게이트웨이 모델 카드의 중복 key 경고 ([940b092](https://github.com/openmake/openmake_llm/commit/940b092c763740ba97febf5d16af7a4cf00f65bf))
* **web:** 게이트웨이 모델 카드의 중복 key 경고 ([8fcc51a](https://github.com/openmake/openmake_llm/commit/8fcc51adf2e258459d9bc3780f4ee13ffe46afb7))
* **web:** 답변 중 다른 대화로 전환하면 이전 답변이 새 화면에 이어 그려지던 문제 ([f2e412d](https://github.com/openmake/openmake_llm/commit/f2e412d670e25afb1c16c0913b2926342fc117eb))
* **web:** 마켓플레이스 게시 안내문의 ${KEY} 포맷 오류 ([657c1b8](https://github.com/openmake/openmake_llm/commit/657c1b8bf18c837f96b7765d2ed52af72ee9dd42))
* **web:** 세션 복원·재기동·여러 탭에서 로그인 상태가 어긋나는 문제 네 가지 ([51709da](https://github.com/openmake/openmake_llm/commit/51709da74354d024a29686d46c70c2b5ac2dec9e))
* **web:** 연결 중인 채팅 소켓을 effect 정리에서 닫지 않는다 ([9014917](https://github.com/openmake/openmake_llm/commit/90149173776cf64d75bfd6d27e98f7d100be6242))
* **web:** 자동 승인 뒤에도 계속 물어야 하는 승인 카드는 화면에 남긴다 ([84b4c61](https://github.com/openmake/openmake_llm/commit/84b4c61e567a5641873f8d22fd0a1a8de144761c))
* **web:** 작업 목표 줄 넘침과 절차 본문 미리보기 표시 ([f661d2f](https://github.com/openmake/openmake_llm/commit/f661d2fbbac7a2cfcb9214519744a7cb043bd577))
* **web:** 작업 목표 줄 넘침과 절차 본문 미리보기 표시 ([c23aeb2](https://github.com/openmake/openmake_llm/commit/c23aeb2f1b7c7c0ab9e855457136af83de6a49ad))
* **web:** 작업 방향 지시 입력란도 Enter 로 전송 ([f06e3d2](https://github.com/openmake/openmake_llm/commit/f06e3d2b94a4d7565a1af50d0fbecb823ec6966b))
* **web:** 작업 방향 지시 입력란도 Enter 로 전송 ([475b511](https://github.com/openmake/openmake_llm/commit/475b511f8f8e5e2e90002a62bba66495fa1a214d))
* **web:** 작은따옴표로 감싼 번역 변수·이중 중괄호 문구 수정, i18n 형식 가드 ([98766ee](https://github.com/openmake/openmake_llm/commit/98766ee4e992ac01753a890b51799d176d2388c8))
* **web:** 질문 카드 Enter 전송, 승인함 거절 문구 통일, 작업 상세 상태 번역 ([0d823b2](https://github.com/openmake/openmake_llm/commit/0d823b2c5f508925896f37efa4b30ed80602fc09))
* 남은 항목 정리 — 번역·http 접속·대화 전환 누수·플래너 폴백·jev 게이트 등 ([5ea6b86](https://github.com/openmake/openmake_llm/commit/5ea6b8631bc39232ece0e1e795f9b2f314c5b6c6))
* 미처리 항목 정리 — Lyria 음악 배정, 슬롯 종류 검증, 400 폴백, 기본 MCP 시드, omk dev setup --dgx-host ([fd2bf98](https://github.com/openmake/openmake_llm/commit/fd2bf9806ad11208864b6326c4254d6cbb7fb5a0))
* 실패 사유 번역 보강과 CLI 확인 창 전체 보기 ([44b1c90](https://github.com/openmake/openmake_llm/commit/44b1c90b87b9109f40a61b2473479d65636d7e72))
* 실패 사유 번역 보강과 CLI 확인 창 전체 보기 ([2866ebd](https://github.com/openmake/openmake_llm/commit/2866ebd0a9221560524bd95041fa817486de8a17))
* 예약 자동 비활성 사유 표시, 봇 차단 경고 오탐 줄이기 ([aa8f51a](https://github.com/openmake/openmake_llm/commit/aa8f51a494ce2e8fad058c08734f9875d6d5cf96))
* 예전 형식 익명 id 이관, 플래너 전송 오류 시 로컬 폴백, 정리 3건 ([9021fa2](https://github.com/openmake/openmake_llm/commit/9021fa24c9d2685d8362798c79da363f7fd5321e))
* 충돌 해소 커밋에 잘못 들어간 node_modules 심볼릭 링크 제거 ([b94d7ff](https://github.com/openmake/openmake_llm/commit/b94d7ffc518333fcce27f6869d50fda682a0aa69))


### ⚡ 성능

* **test:** apps/api jest 에서 ts-jest 타입 검사 제거 (isolatedModules) ([994a7d4](https://github.com/openmake/openmake_llm/commit/994a7d49834839430c65f7f6df461f903f21f437))
* **test:** apps/api jest 에서 ts-jest 타입 검사 제거 (isolatedModules) ([e05fa4c](https://github.com/openmake/openmake_llm/commit/e05fa4cca9b8abc0d4e9665782b381165e097d05))


### ♻️ 리팩터링

* **agent-task:** AgentTaskService 분리(600→580줄)와 테스트 타입 오류 수정 ([e781641](https://github.com/openmake/openmake_llm/commit/e781641dc237b3d81da95b7e563e0b7781ebbdbf))
* **agent-task:** AgentTaskService 에서 첨부 주입·부분 결과 조립을 분리하고 테스트 타입 오류를 고친다 ([917bf34](https://github.com/openmake/openmake_llm/commit/917bf3459095e59cf756bd2e829627d54bf98a33))
* **agent-task:** fork 작업 공간 복원 호출을 기준점 생성 함수 안으로 ([bb797f2](https://github.com/openmake/openmake_llm/commit/bb797f223757e31bb988f80fa0b86f63ccb71022))
* **agent-task:** 작업 파일 전송을 helpers 로 분리(600줄 CI 가드) ([4576948](https://github.com/openmake/openmake_llm/commit/4576948990f7d6c87904b93ff76afc78f29bb51c))
* **agent-task:** 절차 스킬 도구 정의를 tools-procedural.ts 로 분리 ([fa2d180](https://github.com/openmake/openmake_llm/commit/fa2d18068f092d7144cca31205dd02f3b347cca3))
* **agent-task:** 주차 조회 쿼리를 별도 저장소 파일로 분리 — 파일 크기 가드(600줄) ([f8ec51c](https://github.com/openmake/openmake_llm/commit/f8ec51c0196625c822729735558529ad615267df))
* **agent-task:** 턴 진행률 계산을 turn-progress 모듈로 분리 ([4599eb0](https://github.com/openmake/openmake_llm/commit/4599eb048c719ed4c03c3958a24db71745dbfe4b))
* **skill:** 범주 제외 조건을 줄여 쓴다 (lint 줄 수) ([9a6f68a](https://github.com/openmake/openmake_llm/commit/9a6f68a04a100e1161198f19723dcf8807a8a605))

## [1.91.0](https://github.com/openmake/openmake_llm/compare/v1.90.1...v1.91.0) (2026-09-30)


### ✨ 기능

* **install:** macOS 는 Docker Desktop 대신 전용 Colima 를 쓴다 ([4f88d90](https://github.com/openmake/openmake_llm/commit/4f88d902a07edac8a690a65bd119ae9934708940))
* **omk:** 릴리스 게이트 — staging 에서 확인한 커밋만 online 에 올린다 ([810400e](https://github.com/openmake/openmake_llm/commit/810400eba8481e8a4096c58f74f78d6aa5571340))
* **omk:** 설치·갱신·리셋의 출력을 파일로도 남긴다 ([d7dd81b](https://github.com/openmake/openmake_llm/commit/d7dd81bfff92359febc50bcce0a8a8d7a8cd43b3))
* **omk:** 환경 dev 는 브랜치 dev 를 따른다 ([e701389](https://github.com/openmake/openmake_llm/commit/e701389327b15563aa616bd4a6e790ee57cebb62))


### 🐛 버그 수정

* **deps:** brace-expansion 을 올린다 — high 권고 2건 ([e9be66f](https://github.com/openmake/openmake_llm/commit/e9be66f4058283fad6640108022b40432db07f0a))
* **deps:** brace-expansion 을 올린다 — high 권고 2건 ([c26a01b](https://github.com/openmake/openmake_llm/commit/c26a01bde87bcbef269b5dadd5b177fdc03102d6))
* **deps:** fast-uri 를 3.1.8 로 올린다 — high 권고 2건 ([d292007](https://github.com/openmake/openmake_llm/commit/d292007b50dd0a768a83ca0b5751e5ed6b1d210b))
* **install:** macOS — 이미 동작하는 Docker(Colima 등)가 있으면 Docker Desktop 을 깔지 않는다 ([#1032](https://github.com/openmake/openmake_llm/issues/1032)) ([a464450](https://github.com/openmake/openmake_llm/commit/a46445059c28b516db3aaefa70227995c3e7d9af))
* **mcp:** 샌드박스가 docker 접속처를 넘기고, 서버 설정의 DOCKER_* 는 버린다 ([3efbb37](https://github.com/openmake/openmake_llm/commit/3efbb373871093b4a4d60a3d6db4abc6abf60ca4))
* **omk:** shellcheck SC2120 — 인자는 테스트가 준다 ([cd58f2a](https://github.com/openmake/openmake_llm/commit/cd58f2a344b92ea8b7c0a53e145a5dad78263697))
* **omk:** 개발 서버도 환경과 같은 단계로 준비한다 ([d7e8300](https://github.com/openmake/openmake_llm/commit/d7e83009e3c004be1601400584daae86a5197331))
* **omk:** 브랜치 dev 가 없는 저장소에서 무엇을 하면 되는지 알려준다 ([fe77c32](https://github.com/openmake/openmake_llm/commit/fe77c32d92f85cf9b2c7b9296409ce0b71ee8986))
* **omk:** 테스트의 stat 을 GNU 형식부터 본다 — Linux 에서 실패했다 ([ccc710f](https://github.com/openmake/openmake_llm/commit/ccc710f45a2d79946912493f974303c49f108e76))
* **task-sandbox:** Colima 에서 호스트가 쓴 파일을 컨테이너가 잘라 읽던 문제 ([80fa876](https://github.com/openmake/openmake_llm/commit/80fa876939fc8acc1885780a12364504e6c6aad3))

## [1.90.1](https://github.com/openmake/openmake_llm/compare/v1.90.0...v1.90.1) (2026-09-27)


### 🐛 버그 수정

* **deps:** 보안 권고 해소 — kordoc·sharp·qs 상향 + 범위 내 패치 갱신 ([#1034](https://github.com/openmake/openmake_llm/issues/1034)) ([9514d1b](https://github.com/openmake/openmake_llm/commit/9514d1b2f0251310f0ce5d2152dbf587e0efbc33))

## [1.90.0](https://github.com/openmake/openmake_llm/compare/v1.89.0...v1.90.0) (2026-09-25)


### ✨ 기능

* **install:** OS 별 원샷 설치 — install_mac.sh·install_linux.sh + omk 운영 구성 옵션 ([#1028](https://github.com/openmake/openmake_llm/issues/1028)) ([7651b20](https://github.com/openmake/openmake_llm/commit/7651b20539f6d47a2accb3c6b540eafccfe21b25))


### 🐛 버그 수정

* **orchestrator:** 붙여 넣은·직전 답변 가사로 음악 생성 — Planner 는 CONVERSATION 표시만, 외부 직결 요청 규칙, 계획 실패 안내 ([#1029](https://github.com/openmake/openmake_llm/issues/1029)) ([d219a43](https://github.com/openmake/openmake_llm/commit/d219a434a281c8eca5ff9d136ef5b0d08c829cc8))

## [1.89.0](https://github.com/openmake/openmake_llm/compare/v1.88.5...v1.89.0) (2026-09-25)


### ✨ 기능

* **knowledge:** 스페이스 지침·메모리 + 활성 index 모델 고정 임베딩 ([#1026](https://github.com/openmake/openmake_llm/issues/1026)) ([230cba8](https://github.com/openmake/openmake_llm/commit/230cba802a724ac4b50da3a2c8b66e4709f3d3e0))
* **orchestrator:** audio·music·video 분석 capability 실행기 편입 ([#1023](https://github.com/openmake/openmake_llm/issues/1023)) ([14885ed](https://github.com/openmake/openmake_llm/commit/14885ed44aaaa4e7416afefd3f30608f0fa1b650))


### 🐛 버그 수정

* **build:** typescript 별칭을 실제 typescript@6 패키지로 — IDE 가 기본 lib 를 못 찾던 문제 ([#1025](https://github.com/openmake/openmake_llm/issues/1025)) ([f892b0d](https://github.com/openmake/openmake_llm/commit/f892b0df4579ea16ae35f3caf76c286a3d48d757))
* **models:** 외부 provider /v1/models 라이브 조회에 시간 상한 — 무응답 시 이전 캐시·fallback ([#1022](https://github.com/openmake/openmake_llm/issues/1022)) ([89fabe7](https://github.com/openmake/openmake_llm/commit/89fabe7c4198533a96807603db96f44fcacf94a0))

## [1.88.5](https://github.com/openmake/openmake_llm/compare/v1.88.4...v1.88.5) (2026-09-25)


### 🐛 버그 수정

* **orchestrator:** text.reason 로컬 모델 추론 끄기 + 구 모델 배정 3테이블 DROP(171) ([#1020](https://github.com/openmake/openmake_llm/issues/1020)) ([f03d2c7](https://github.com/openmake/openmake_llm/commit/f03d2c75f7766e37cf762b267039a93d57e690a4))

## [1.88.4](https://github.com/openmake/openmake_llm/compare/v1.88.3...v1.88.4) (2026-09-25)


### 🐛 버그 수정

* **llm:** choices 없는 비스트림 응답을 재시도 가능한 502 로 처리 ([#1016](https://github.com/openmake/openmake_llm/issues/1016)) ([b186c03](https://github.com/openmake/openmake_llm/commit/b186c03b6f791158907227ae8b0de86fece96fb6))

## [1.88.3](https://github.com/openmake/openmake_llm/compare/v1.88.2...v1.88.3) (2026-09-24)


### 🐛 버그 수정

* **settings:** 요청 한도 소진 시 설정이 기본값으로 보이고 저장하면 덮어써지던 문제 ([#1013](https://github.com/openmake/openmake_llm/issues/1013)) ([f599429](https://github.com/openmake/openmake_llm/commit/f599429924f9bdb00829fc6d561e8eacc8ed4e3f))

## [1.88.2](https://github.com/openmake/openmake_llm/compare/v1.88.1...v1.88.2) (2026-09-24)


### 🐛 버그 수정

* **music:** 음표 길이를 곡 길이로 읽던 문제와 가사 작업 결과가 음악에 전달되지 않던 문제 ([#1011](https://github.com/openmake/openmake_llm/issues/1011)) ([db71bb3](https://github.com/openmake/openmake_llm/commit/db71bb38adf72e83cd2a3f9c8ba38fcf65e39fd7))

## [1.88.1](https://github.com/openmake/openmake_llm/compare/v1.88.0...v1.88.1) (2026-09-24)


### 🐛 버그 수정

* **orchestrator:** 긴 multi 계획이 Planner 출력 상한에서 잘려 음악 등 미디어가 실행되지 않던 문제 ([#1009](https://github.com/openmake/openmake_llm/issues/1009)) ([8ed5e4b](https://github.com/openmake/openmake_llm/commit/8ed5e4b41a067d16ba2fe0c9f38b5718208aa165))

## [1.88.0](https://github.com/openmake/openmake_llm/compare/v1.87.0...v1.88.0) (2026-09-24)


### ✨ 기능

* **env:** 환경 모델 정리 — main 하나·online 은 릴리스 태그, 환경별 LiteLLM·기본 모델·런타임 이미지 ([#965](https://github.com/openmake/openmake_llm/issues/965)) ([ce0f222](https://github.com/openmake/openmake_llm/commit/ce0f222e2ba27e38d656bec948866c9f5a262fc0))


### 🐛 버그 수정

* **infra:** DB 기본 이미지를 pgvector PG16 으로 — Knowledge add-on 의 vector 확장 전제 ([#1007](https://github.com/openmake/openmake_llm/issues/1007)) ([f7ceb41](https://github.com/openmake/openmake_llm/commit/f7ceb41d38513105c72805d9dabb28d2b399d134))

## [1.87.0](https://github.com/openmake/openmake_llm/compare/v1.86.3...v1.87.0) (2026-09-24)


### ✨ 기능

* **chat:** 답변하는 모델을 실시간으로 표시 ([#1005](https://github.com/openmake/openmake_llm/issues/1005)) ([5beb89d](https://github.com/openmake/openmake_llm/commit/5beb89d616fbe45fde4db8a66b347c84ed0194ad))

## [1.86.3](https://github.com/openmake/openmake_llm/compare/v1.86.2...v1.86.3) (2026-09-24)


### ♻️ 리팩터링

* **models:** 역할별·기능별 모델 배정을 슬롯 단위 모델 배정으로 통합 + Planner 잘린 simple 계획 복구 ([#1003](https://github.com/openmake/openmake_llm/issues/1003)) ([496078a](https://github.com/openmake/openmake_llm/commit/496078a90ec63e3cb8f2938704fd19d47eb0588a))

## [1.86.2](https://github.com/openmake/openmake_llm/compare/v1.86.1...v1.86.2) (2026-09-24)


### 🐛 버그 수정

* **knowledge:** 코드 리뷰 결함 4건 — 프로필 저장 400·재시도 횟수·출처 번호 충돌·재색인 전환 경합 ([#1001](https://github.com/openmake/openmake_llm/issues/1001)) ([fc7831c](https://github.com/openmake/openmake_llm/commit/fc7831c3c0bdb33e4b561792cf22bfff3bf98c84))
* **web:** 페이지 본문 폭 통일(max-w-6xl) + 설정 화면 컨트롤·글자 크기 스케일 통일 ([#1000](https://github.com/openmake/openmake_llm/issues/1000)) ([2391ac6](https://github.com/openmake/openmake_llm/commit/2391ac67710bed51fca38d8abf507723f80390fb))

## [1.86.1](https://github.com/openmake/openmake_llm/compare/v1.86.0...v1.86.1) (2026-09-24)


### 🐛 버그 수정

* **knowledge:** 라우트 응답을 공유 계약에 맞춤 — Space 상세가 "찾을 수 없음"으로 뜨던 결함 + 라이브 검증 UI 보완 ([#998](https://github.com/openmake/openmake_llm/issues/998)) ([4d929cb](https://github.com/openmake/openmake_llm/commit/4d929cb7e147b51dea32c99f7f99c5dcbd2cea59))

## [1.86.0](https://github.com/openmake/openmake_llm/compare/v1.85.4...v1.86.0) (2026-09-23)


### ✨ 기능

* **knowledge:** Knowledge Space — 문서 기반 작업공간(pgvector RAG) + Base 일반 확장점 ([#996](https://github.com/openmake/openmake_llm/issues/996)) ([7895faa](https://github.com/openmake/openmake_llm/commit/7895faa6c24a35296fd7c7c7b70f0fbe4b3aea41))

## [1.85.4](https://github.com/openmake/openmake_llm/compare/v1.85.3...v1.85.4) (2026-09-23)


### ♻️ 리팩터링

* 하드코딩 전수 제거 — 프롬프트·LLM 파라미터·임계값·타이머를 config/prompts 로 외부화 ([#994](https://github.com/openmake/openmake_llm/issues/994)) ([714a32e](https://github.com/openmake/openmake_llm/commit/714a32efcac59b7882c4b2195407bfe5ed30f655))

## [1.85.3](https://github.com/openmake/openmake_llm/compare/v1.85.2...v1.85.3) (2026-09-23)


### 🐛 버그 수정

* **job-runtime:** poller lease heartbeat·병렬 진행·수집 소진 재선점 루프·폴링 실패의 수집 예산 소진 ([#992](https://github.com/openmake/openmake_llm/issues/992)) ([acc13c0](https://github.com/openmake/openmake_llm/commit/acc13c097c4ea049ad0f04504a8c1c1b61c4bf9f))

## [1.85.2](https://github.com/openmake/openmake_llm/compare/v1.85.1...v1.85.2) (2026-09-23)


### 🐛 버그 수정

* **security:** safeFetch undici 8 비호환으로 외부 연결 전면 실패 — undici fetch 로 통일 ([#990](https://github.com/openmake/openmake_llm/issues/990)) ([94dee5a](https://github.com/openmake/openmake_llm/commit/94dee5acfa098d1c44a8b5ccae9b837cb0664b30))

## [1.85.1](https://github.com/openmake/openmake_llm/compare/v1.85.0...v1.85.1) (2026-09-23)


### 🐛 버그 수정

* **addon:** 관리자 add-on 토글 SQL 파라미터 타입 추론 실패 — setState 명시 캐스트 ([#986](https://github.com/openmake/openmake_llm/issues/986)) ([673b9a4](https://github.com/openmake/openmake_llm/commit/673b9a4a7cc07cbbb9ffe9edfd3e26c1335792ae))

## [1.85.0](https://github.com/openmake/openmake_llm/compare/v1.84.0...v1.85.0) (2026-09-23)


### ✨ 기능

* **capability:** Base·Add-on 통합 P01–P10 — Capability Registry·실행 승인·Artifact 소유권·Job Runtime·미디어 runtime add-on ([#984](https://github.com/openmake/openmake_llm/issues/984)) ([aba3b4a](https://github.com/openmake/openmake_llm/commit/aba3b4a1305e5c1ba14116e896b1660986b4da4c))

## [1.84.0](https://github.com/openmake/openmake_llm/compare/v1.83.0...v1.84.0) (2026-09-23)


### ✨ 기능

* **chat:** 생성 미디어 다운로드 + 음악·영상 길이 원문 보정 ([#982](https://github.com/openmake/openmake_llm/issues/982)) ([e91d6bf](https://github.com/openmake/openmake_llm/commit/e91d6bf3e6165437b1ffdc6539f64660eec098ee))

## [1.83.0](https://github.com/openmake/openmake_llm/compare/v1.82.0...v1.83.0) (2026-09-22)


### ✨ 기능

* **models:** 기능별 모델 배정에 로컬 비채팅 모델(임베딩·음악) 노출 ([#979](https://github.com/openmake/openmake_llm/issues/979)) ([01befcc](https://github.com/openmake/openmake_llm/commit/01befcc8d150ce6e20d8f73e84ec9c22fb2437fe))
* **music:** ACE-Step XL turbo 로 교체 + canary-deploy 카나리 종료 보강 ([#981](https://github.com/openmake/openmake_llm/issues/981)) ([e818bcf](https://github.com/openmake/openmake_llm/commit/e818bcf9d55be654a308b41f9c0770eba50beca5))

## [1.82.0](https://github.com/openmake/openmake_llm/compare/v1.81.0...v1.82.0) (2026-09-22)


### ✨ 기능

* **orchestrator:** 음악 생성(music.generate) — DGX ACE-Step 1.5 를 LiteLLM 게이트웨이로 ([#977](https://github.com/openmake/openmake_llm/issues/977)) ([4710ffc](https://github.com/openmake/openmake_llm/commit/4710ffcca1bbe741c1023ada060646a41b2679b7))

## [1.81.0](https://github.com/openmake/openmake_llm/compare/v1.80.1...v1.81.0) (2026-09-22)


### ✨ 기능

* **providers:** Logfare 외부 provider 추가 — BYOK + LiteLLM 게이트웨이 wildcard ([#975](https://github.com/openmake/openmake_llm/issues/975)) ([503d8f8](https://github.com/openmake/openmake_llm/commit/503d8f8fb45a1a6104685f09fcb488051edaff53))

## [1.80.1](https://github.com/openmake/openmake_llm/compare/v1.80.0...v1.80.1) (2026-09-22)


### 🐛 버그 수정

* **orchestrator:** 영상 길이·비율 전달과 깨진 자막 억제 ([#973](https://github.com/openmake/openmake_llm/issues/973)) ([b25b7fd](https://github.com/openmake/openmake_llm/commit/b25b7fdbd6eca165c485b32ae6a39354217880f3))

## [1.80.0](https://github.com/openmake/openmake_llm/compare/v1.79.0...v1.80.0) (2026-09-20)


### ✨ 기능

* **addon:** 팩 eval — 라우팅 케이스 팩 소유·팩 검증 러너·검증된 모델 표시 (S3 잔여) ([#960](https://github.com/openmake/openmake_llm/issues/960)) ([38112be](https://github.com/openmake/openmake_llm/commit/38112beaddb6a2c84988ffa1d5e0a6bdd218abfd))
* **eval:** 모델 도입 절차 — 실측 프로브·전환 게이트·프로필 capability 배선 (S2 잔여) ([#959](https://github.com/openmake/openmake_llm/issues/959)) ([a1467df](https://github.com/openmake/openmake_llm/commit/a1467dffbf677f6992ee7774b312ce2c92afd78a))
* **extension:** 확장의 조직 공개 — 매니페스트 scope=organization 반영 (166) ([#961](https://github.com/openmake/openmake_llm/issues/961)) ([c7c5d5a](https://github.com/openmake/openmake_llm/commit/c7c5d5ab8de31abf4ee12c44af1c55283bf9bd7d))


### 🐛 버그 수정

* **ci:** 릴리스 SBOM 생성이 overrides 때문에 실패하던 문제 — cyclonedx --ignore-npm-errors ([#963](https://github.com/openmake/openmake_llm/issues/963)) ([a23fdfc](https://github.com/openmake/openmake_llm/commit/a23fdfcfabd37f4c8f135877ebcfa44c3c0c4fd3))


### ♻️ 리팩터링

* **search:** 검색 provider 레지스트리 — 네이버·다음·Exa·Tavily 를 search-providers add-on 으로 ([#962](https://github.com/openmake/openmake_llm/issues/962)) ([451e78b](https://github.com/openmake/openmake_llm/commit/451e78b21f4776d3d316a1a849a218c95a3cf1b6))

## [1.79.0](https://github.com/openmake/openmake_llm/compare/v1.78.0...v1.79.0) (2026-09-20)


### ✨ 기능

* **env:** dev·staging·online 환경 매니저 omk + 설치 직후 웹 검색(SearXNG) ([#946](https://github.com/openmake/openmake_llm/issues/946)) ([74ea322](https://github.com/openmake/openmake_llm/commit/74ea322cd07e884bb841fbe3f41e76c41676c691))

## [1.78.0](https://github.com/openmake/openmake_llm/compare/v1.77.1...v1.78.0) (2026-09-20)


### ✨ 기능

* **addon:** 매니페스트 permissions 를 실제로 집행한다 — 선언만 있던 권한 ([#954](https://github.com/openmake/openmake_llm/issues/954)) ([098a5ee](https://github.com/openmake/openmake_llm/commit/098a5ee98b36cf608571b448c4565d8a94faf5d3))


### 🐛 버그 수정

* **extension:** 업데이트가 승인을 이어받고, 제거가 상태 표에 반영된다 + 무료 방침 표현 정리 ([#956](https://github.com/openmake/openmake_llm/issues/956)) ([48447d0](https://github.com/openmake/openmake_llm/commit/48447d068e0b94ae13c0f91443704573f3dba9f1))
* **skill:** archived 스킬의 도구 바인딩이 계속 따라오던 문제 + 회수 시 배정 정리 ([#957](https://github.com/openmake/openmake_llm/issues/957)) ([7b6509b](https://github.com/openmake/openmake_llm/commit/7b6509ba41219323576f510666dd68c6020e862e))

## [1.77.1](https://github.com/openmake/openmake_llm/compare/v1.77.0...v1.77.1) (2026-09-19)


### 🐛 버그 수정

* **addon:** 라우트 게이트가 인증 문맥 없이 돌아 조직 사용권(403)이 적용되지 않던 결함 ([#953](https://github.com/openmake/openmake_llm/issues/953)) ([7ca465c](https://github.com/openmake/openmake_llm/commit/7ca465c008eb94df0ea107547947b3e78b3f0e28))
* **deps:** adm-zip 0.6.1 로 고정 — 새 high 권고로 main CI 가 막히던 문제 ([#947](https://github.com/openmake/openmake_llm/issues/947)) ([ebddd13](https://github.com/openmake/openmake_llm/commit/ebddd13f6fb5e3d0676237d0c5d1860a93d12f25))

## [1.77.0](https://github.com/openmake/openmake_llm/compare/v1.76.0...v1.77.0) (2026-09-19)


### ✨ 기능

* **addon:** MCP·Skill 런타임을 add-on 으로 분리 + 선언형 Add-on 완성(상태·사용권·스키마·모델 요구) ([#950](https://github.com/openmake/openmake_llm/issues/950)) ([6ca9859](https://github.com/openmake/openmake_llm/commit/6ca9859931afe82f281c8d29358202621f44ef2f))
* **llm:** 모델 프로필 — 모델마다 다른 값을 선언 테이블 하나로 ([#944](https://github.com/openmake/openmake_llm/issues/944)) ([5921e29](https://github.com/openmake/openmake_llm/commit/5921e29134ab3948f2630d098b02da0fd8106530))

## [1.76.0](https://github.com/openmake/openmake_llm/compare/v1.75.0...v1.76.0) (2026-09-18)


### ✨ 기능

* **addon:** 토론·딥리서치를 add-on 으로 분리 — 채팅 모드 확장점 ([#942](https://github.com/openmake/openmake_llm/issues/942)) ([ba62046](https://github.com/openmake/openmake_llm/commit/ba6204660b4a4a88c85d6bef221ac6c165eb1a9c))

## [1.75.0](https://github.com/openmake/openmake_llm/compare/v1.74.0...v1.75.0) (2026-09-18)


### ✨ 기능

* **addon:** Base(API·웹)에서 add-on 고유 이름 제거 — 산업 팩 본문 교체·통합 확장점·커넥터 팩 ([#941](https://github.com/openmake/openmake_llm/issues/941)) ([1a5d891](https://github.com/openmake/openmake_llm/commit/1a5d891f4e246ca605d28f78b65991e9fb67dbc6))


### ♻️ 리팩터링

* **addon:** 팩별 시더를 매니페스트 기반 범용 설치기로 교체 + 팩 콘텐츠를 dist 스냅샷으로 ([#939](https://github.com/openmake/openmake_llm/issues/939)) ([850557b](https://github.com/openmake/openmake_llm/commit/850557b3dc1f7a4bca516b5f9298626fb2657d05))

## [1.74.0](https://github.com/openmake/openmake_llm/compare/v1.73.1...v1.74.0) (2026-09-18)


### ✨ 기능

* **addon:** Base↔Add-on 경계 고정 + Add-on Host·내장 팩 분리 ([#937](https://github.com/openmake/openmake_llm/issues/937)) ([c8e719c](https://github.com/openmake/openmake_llm/commit/c8e719c8aace89d68e986e2fa25e68af10d4f3b6))

## [1.73.1](https://github.com/openmake/openmake_llm/compare/v1.73.0...v1.73.1) (2026-09-18)


### ♻️ 리팩터링

* **cleanup:** 폐기 계층 데드코드 정리 + 정산 잡 종료 배선 누락 수정 ([#934](https://github.com/openmake/openmake_llm/issues/934)) ([bc9dd19](https://github.com/openmake/openmake_llm/commit/bc9dd190a5f993125ed6dad0256965125c519594))

## [1.73.0](https://github.com/openmake/openmake_llm/compare/v1.72.0...v1.73.0) (2026-09-17)


### ✨ 기능

* **discord:** 봇 설정을 관리자 화면에서 관리하고 기동 시 서버에서 받아가게 ([#932](https://github.com/openmake/openmake_llm/issues/932)) ([5216439](https://github.com/openmake/openmake_llm/commit/5216439de3600688ecf70c6eb951625800a5cf49))

## [1.72.0](https://github.com/openmake/openmake_llm/compare/v1.71.0...v1.72.0) (2026-09-17)


### ✨ 기능

* **web:** 커넥터 설치·자격증명 화면에서 선택 항목도 입력 가능하게 ([#930](https://github.com/openmake/openmake_llm/issues/930)) ([fd4d721](https://github.com/openmake/openmake_llm/commit/fd4d721914da86a6b1fd0abd92ed4377f956c91c))

## [1.71.0](https://github.com/openmake/openmake_llm/compare/v1.70.1...v1.71.0) (2026-09-17)


### ✨ 기능

* 기능 갭 3종 — 커넥터 카탈로그 시드·배포 운영 자동화·평가 비용 게이트와 비토큰 회계 (마이그레이션 159~162) ([#928](https://github.com/openmake/openmake_llm/issues/928)) ([b337ae4](https://github.com/openmake/openmake_llm/commit/b337ae4cfac71e1468ae93f2182aad1d52eee1b5))

## [1.70.1](https://github.com/openmake/openmake_llm/compare/v1.70.0...v1.70.1) (2026-09-17)


### 🐛 버그 수정

* 라이브 검증 결함 3건 — 웹 인용 칩 라벨 마커·체크포인트 분기 턴 -1/0·분기 안내 역할 ([#925](https://github.com/openmake/openmake_llm/issues/925)) ([bbb1c1c](https://github.com/openmake/openmake_llm/commit/bbb1c1cdacbd902f7dd476a89131b87629ffb22b))

## [1.70.0](https://github.com/openmake/openmake_llm/compare/v1.69.0...v1.70.0) (2026-09-17)


### ✨ 기능

* 카탈로그 후속 — 원격 MCP OAuth 클라이언트·HITL 승인 알림·관리자 비용/디버그 큐 UI·iOS 폴더·분기 (마이그레이션 153~155) ([#922](https://github.com/openmake/openmake_llm/issues/922)) ([57a697d](https://github.com/openmake/openmake_llm/commit/57a697dbc6442343a4f4259990be901fbced49d6))

## [1.69.0](https://github.com/openmake/openmake_llm/compare/v1.68.3...v1.69.0) (2026-09-17)


### ✨ 기능

* **cost:** 비용 원장·쿼터 예약·강등·승인 요청·명세서 (F25 PR-1~5, 마이그레이션 134~137) ([#911](https://github.com/openmake/openmake_llm/issues/911)) ([1b780e3](https://github.com/openmake/openmake_llm/commit/1b780e3e47871690009d54a3608471763f0e1c8a))
* **org:** 조직·테넌트 축 완성 Phase A~E — 활성 조직 컨텍스트·권한 판정 단일화·조직 공유·조직 정책·변경 이력·관리 콘솔 ([#909](https://github.com/openmake/openmake_llm/issues/909)) ([3b976b0](https://github.com/openmake/openmake_llm/commit/3b976b04f669f6c6ffaeeb0da69ef19fd23307fc))
* 카탈로그 보완 스택 — HITL·세션·MCP 워크플로·아티팩트 커넥터·관측/평가·UX 게이트웨이 (마이그레이션 131~133·138~149·156~158) ([#913](https://github.com/openmake/openmake_llm/issues/913)) ([81478ae](https://github.com/openmake/openmake_llm/commit/81478aec2220f634243cd3b9ab26ebb0e0474eb0))

## [1.68.3](https://github.com/openmake/openmake_llm/compare/v1.68.2...v1.68.3) (2026-09-16)


### 🐛 버그 수정

* **api:** 역할 배정 드롭다운의 비채팅 모델 제외 + 로컬 태그 오류 메시지 상한 ([#907](https://github.com/openmake/openmake_llm/issues/907)) ([aa95326](https://github.com/openmake/openmake_llm/commit/aa953260a98ddfa9658392fca80337b05674fced))

## [1.68.2](https://github.com/openmake/openmake_llm/compare/v1.68.1...v1.68.2) (2026-09-15)


### 🐛 버그 수정

* **api:** SSE 채팅의 ProviderError 코드 전달 + chatgpt 역할 클라이언트 상태표를 공유 맵으로 통합 ([#905](https://github.com/openmake/openmake_llm/issues/905)) ([d3be717](https://github.com/openmake/openmake_llm/commit/d3be71745969945f5a79e630cb8d263dde54bf8e))

## [1.68.1](https://github.com/openmake/openmake_llm/compare/v1.68.0...v1.68.1) (2026-09-15)


### 🐛 버그 수정

* **api:** REST 채팅의 ProviderError 를 글로벌 핸들러가 코드별 상태로 매핑 ([#903](https://github.com/openmake/openmake_llm/issues/903)) ([72487fd](https://github.com/openmake/openmake_llm/commit/72487fd63544355d68f29d52b291ace734960ddb))

## [1.68.0](https://github.com/openmake/openmake_llm/compare/v1.67.0...v1.68.0) (2026-09-15)


### ✨ 기능

* 로드맵 3~5단계 — Execution Graph 증분·메모리 범위 메타데이터·Control Plane 기초 ([#901](https://github.com/openmake/openmake_llm/issues/901)) ([4f0e11f](https://github.com/openmake/openmake_llm/commit/4f0e11f8bff1e3c5405dc7542de77384d5baf2ad))

## [1.67.0](https://github.com/openmake/openmake_llm/compare/v1.66.0...v1.67.0) (2026-09-15)


### ✨ 기능

* **agent-task:** 정책 계층 — 도구 위험 등급표로 승인 판정 + 승인함에 등급 표시 ([#899](https://github.com/openmake/openmake_llm/issues/899)) ([d284e5a](https://github.com/openmake/openmake_llm/commit/d284e5a1b74caa3bbbd2489b84a13bfbe0e4b7ac))

## [1.66.0](https://github.com/openmake/openmake_llm/compare/v1.65.10...v1.66.0) (2026-09-15)


### ✨ 기능

* **agent-task:** 런타임 내구성 1단계 — 승인 대기 영속·상태 전이 강제·도구 호출 저널·계획 복원 ([#897](https://github.com/openmake/openmake_llm/issues/897)) ([516a215](https://github.com/openmake/openmake_llm/commit/516a215035e1599b6facde5be0d8b84a94c6f226))

## [1.65.10](https://github.com/openmake/openmake_llm/compare/v1.65.9...v1.65.10) (2026-09-15)


### 🐛 버그 수정

* **agent-task:** 브라우저 러너가 빈 allowlist 를 전면 차단하던 결함 ([#895](https://github.com/openmake/openmake_llm/issues/895)) ([964e892](https://github.com/openmake/openmake_llm/commit/964e892bc2d09022881559e012d8599ba6fe81de))

## [1.65.9](https://github.com/openmake/openmake_llm/compare/v1.65.8...v1.65.9) (2026-09-15)


### 🐛 버그 수정

* **agent-task:** 실행기별 작업환경 안내·도구 노출 + 브라우저 러너 빈 페이지 가드 ([#893](https://github.com/openmake/openmake_llm/issues/893)) ([c2b891c](https://github.com/openmake/openmake_llm/commit/c2b891cfdd6fd735bcecb9221d1b04c7b61e47a9))

## [1.65.8](https://github.com/openmake/openmake_llm/compare/v1.65.7...v1.65.8) (2026-09-15)


### 🐛 버그 수정

* **chat:** 사고 요약용 언어 판정의 중복 결정 로그 제거 ([#891](https://github.com/openmake/openmake_llm/issues/891)) ([e3c6e61](https://github.com/openmake/openmake_llm/commit/e3c6e616f1abdaeac0a74d90552b3881417704c1))

## [1.65.7](https://github.com/openmake/openmake_llm/compare/v1.65.6...v1.65.7) (2026-09-15)


### 🐛 버그 수정

* **i18n:** 영문 UI 에 한국어가 섞이던 3곳 — 사고 요약·오케스트레이터 text.reason 머리글·에이전트/스킬 칩 ([#889](https://github.com/openmake/openmake_llm/issues/889)) ([116d4da](https://github.com/openmake/openmake_llm/commit/116d4dae91606f714b737d0210fcd1e8019dd51d))

## [1.65.6](https://github.com/openmake/openmake_llm/compare/v1.65.5...v1.65.6) (2026-09-15)


### 🐛 버그 수정

* **chat:** 도구 결과 text 를 이스케이프 없이 이어 8000자 캡 절단 방지 — open-design list_projects 마지막 프로젝트 누락 ([#887](https://github.com/openmake/openmake_llm/issues/887)) ([f243bf1](https://github.com/openmake/openmake_llm/commit/f243bf1627cafd826081d91cc57d521ceb172089))

## [1.65.5](https://github.com/openmake/openmake_llm/compare/v1.65.4...v1.65.5) (2026-09-14)


### 🐛 버그 수정

* **mcp:** 외부 MCP 도구의 호스트 프로토콜 인자 숨김 — open-design pluginWorkflowId 날조로 모든 호출 404 ([#885](https://github.com/openmake/openmake_llm/issues/885)) ([fc11664](https://github.com/openmake/openmake_llm/commit/fc116642e93797df080c00f0bf58a9b3029e83c8))

## [1.65.4](https://github.com/openmake/openmake_llm/compare/v1.65.3...v1.65.4) (2026-09-14)


### 🐛 버그 수정

* **mcp:** stdio 사용자 MCP 가 스스로 종료하면 감지·재기동 — open-design 유휴 종료 후 첫 도구 호출 Not connected ([#883](https://github.com/openmake/openmake_llm/issues/883)) ([e98a379](https://github.com/openmake/openmake_llm/commit/e98a37969ab218e119396359250fb08698571950))

## [1.65.3](https://github.com/openmake/openmake_llm/compare/v1.65.2...v1.65.3) (2026-09-14)


### 🐛 버그 수정

* **orchestrator:** Planner 가 빠뜨린 첨부 id 결정적 보정 — 이미지·오디오 단일 첨부, 영상 job 조회 ([#880](https://github.com/openmake/openmake_llm/issues/880)) ([61a25bb](https://github.com/openmake/openmake_llm/commit/61a25bbd16c56606a00c75d20a639a880ec00a03))

## [1.65.2](https://github.com/openmake/openmake_llm/compare/v1.65.1...v1.65.2) (2026-09-14)


### 🐛 버그 수정

* **orchestrator:** Planner 시간 초과·전송 오류는 재시도 없이 fail-open·타임아웃 15초 + 라우터 사유 로그 정리 ([#879](https://github.com/openmake/openmake_llm/issues/879)) ([013d820](https://github.com/openmake/openmake_llm/commit/013d820107ebc648f227b2a7eb51a3da7793f5eb))

## [1.65.1](https://github.com/openmake/openmake_llm/compare/v1.65.0...v1.65.1) (2026-09-14)


### 🐛 버그 수정

* **agents:** LLM 에이전트 라우터 출력 축소·타임아웃 시 요청 중단 — 27B 전환 후 전부 폴백되던 회귀 ([#877](https://github.com/openmake/openmake_llm/issues/877)) ([d176aab](https://github.com/openmake/openmake_llm/commit/d176aab61d4818a78692f81490a8deae2d831169))

## [1.65.0](https://github.com/openmake/openmake_llm/compare/v1.64.0...v1.65.0) (2026-09-14)


### ✨ 기능

* **chat:** 사용자 확인 질문 도구 ask_user — 모호한 산출물 요청은 질문으로 턴 종료 ([#875](https://github.com/openmake/openmake_llm/issues/875)) ([fa5935e](https://github.com/openmake/openmake_llm/commit/fa5935e1c165a20247de0046045baf176923e8f9))

## [1.64.0](https://github.com/openmake/openmake_llm/compare/v1.63.0...v1.64.0) (2026-09-14)


### ✨ 기능

* **i18n:** 독일어(de) UI 지원 — 웹 next-intl + 컴패니언 ([#873](https://github.com/openmake/openmake_llm/issues/873)) ([c70b436](https://github.com/openmake/openmake_llm/commit/c70b436483030962daeac4e6bf4b0605999c679b))

## [1.63.0](https://github.com/openmake/openmake_llm/compare/v1.62.3...v1.63.0) (2026-09-14)


### ✨ 기능

* **providers:** OrcaRouter 외부 provider 추가 — BYOK + LiteLLM 게이트웨이 wildcard ([#871](https://github.com/openmake/openmake_llm/issues/871)) ([4994fe5](https://github.com/openmake/openmake_llm/commit/4994fe52028a3595cc3c46648ca0349d9c709b9b))

## [1.62.3](https://github.com/openmake/openmake_llm/compare/v1.62.2...v1.62.3) (2026-09-13)


### 🐛 버그 수정

* **security:** 09-02 이후 변경분 보안 재점검 — 브리지 심링크 write 탈출·스킬 export IDOR 등 7건 + 의존성 3종 ([#864](https://github.com/openmake/openmake_llm/issues/864)) ([378d501](https://github.com/openmake/openmake_llm/commit/378d50106369668a27108eebb7d9158d9cd42cd7))

## [1.62.2](https://github.com/openmake/openmake_llm/compare/v1.62.1...v1.62.2) (2026-09-12)


### 🐛 버그 수정

* **web:** 워크스페이스 페이지 3곳에 스크롤 컨테이너 누락 — 내용이 잘려 접근 불가 ([#862](https://github.com/openmake/openmake_llm/issues/862)) ([87220fc](https://github.com/openmake/openmake_llm/commit/87220fc441022e670d88bb2a9016daf4041d0d53))

## [1.62.1](https://github.com/openmake/openmake_llm/compare/v1.62.0...v1.62.1) (2026-09-12)


### 🐛 버그 수정

* **docs:** quickstart curl 의 ${base} 미치환 교정 (배포 후 실측) ([#860](https://github.com/openmake/openmake_llm/issues/860)) ([51915ce](https://github.com/openmake/openmake_llm/commit/51915ceea2b8ebea74b70db4116973401a686d21))
* **research:** 딥리서치 완주 차단 3건 — 분해 JSON 절단·합성 타임아웃 전멸·보고서 abort 무효 ([#861](https://github.com/openmake/openmake_llm/issues/861)) ([b710fbc](https://github.com/openmake/openmake_llm/commit/b710fbc4f82288a602c2e15ec5439f2b23469f2f))
* **web,api:** 라이브 점검 결함 4건 — 웹 푸시 SW 부재·슬래시 확장문 저장·개발자 문서 플레이스홀더·404 메시지 이중화 ([#858](https://github.com/openmake/openmake_llm/issues/858)) ([ca0a639](https://github.com/openmake/openmake_llm/commit/ca0a639af24ee304b51daf78c4e35140f2a8d51c))

## [1.62.0](https://github.com/openmake/openmake_llm/compare/v1.61.1...v1.62.0) (2026-09-12)


### ✨ 기능

* **ios:** web 기능 격차 5건 반영 — 오케스트레이터 진행 카드·미디어 카드·서브에이전트 패널·모델 비교·기능별 모델 배정 ([#856](https://github.com/openmake/openmake_llm/issues/856)) ([6bd58d1](https://github.com/openmake/openmake_llm/commit/6bd58d14311b906250942f06c7f60e1e067afbdc))


### 🐛 버그 수정

* **db:** server-filesystem 미고정 시드를 2026.8.31 로 고정 — 신규 설치에서 122 가 no-op 이던 갭 (123) ([#855](https://github.com/openmake/openmake_llm/issues/855)) ([e6a044c](https://github.com/openmake/openmake_llm/commit/e6a044cd09514e67e4a513f8b128abc38740e679))

## [1.61.1](https://github.com/openmake/openmake_llm/compare/v1.61.0...v1.61.1) (2026-09-12)


### 🐛 버그 수정

* **chat:** 모바일 응답 후 하단 자동 스크롤 복구 ([7bb2db1](https://github.com/openmake/openmake_llm/commit/7bb2db17a213113931e2679ec0c75f19a6303e1c))

## [1.61.0](https://github.com/openmake/openmake_llm/compare/v1.60.5...v1.61.0) (2026-09-12)


### ✨ 기능

* **web:** 기능별 모델 배정 6그룹 UI (텍스트·비전/코드/이미지/음성/음악/영상) ([#851](https://github.com/openmake/openmake_llm/issues/851)) ([8ab70f5](https://github.com/openmake/openmake_llm/commit/8ab70f5529dd79e69fe5b9e572122da007479634))

## [1.60.5](https://github.com/openmake/openmake_llm/compare/v1.60.4...v1.60.5) (2026-09-12)


### ⚡ 성능

* **orchestrator:** 영상 완료/실패 markDone 을 fire-and-forget 으로 — 응답이 DB 쓰기를 기다리지 않는다 ([#849](https://github.com/openmake/openmake_llm/issues/849)) ([daa7184](https://github.com/openmake/openmake_llm/commit/daa7184f07fbdf8597834c523238c137ad2d93a1))

## [1.60.4](https://github.com/openmake/openmake_llm/compare/v1.60.3...v1.60.4) (2026-09-12)


### 🐛 버그 수정

* **orchestrator:** 실행 경계 보안 정리 — 서버 공용 키 정책·비용 주체, 영상 보정 범위·대화 귀속, job 저장 보장, 저장본 조회 분리, 이미지 모드 공통 경계 ([#847](https://github.com/openmake/openmake_llm/issues/847)) ([569fa76](https://github.com/openmake/openmake_llm/commit/569fa768ef68831e006e7d1fa72bdf6ea3a090ca))

## [1.60.3](https://github.com/openmake/openmake_llm/compare/v1.60.2...v1.60.3) (2026-09-12)


### 🐛 버그 수정

* **orchestrator:** 영상 job 첨부가 있는 영상 후속 발화는 Planner 가 simple 로 답해도 재조회 1작업으로 보정 ([#845](https://github.com/openmake/openmake_llm/issues/845)) ([6ffba4a](https://github.com/openmake/openmake_llm/commit/6ffba4ad1f71e40925c9aac826dc7205802eafb0))

## [1.60.2](https://github.com/openmake/openmake_llm/compare/v1.60.1...v1.60.2) (2026-09-12)


### 🐛 버그 수정

* **orchestrator:** 완료·저장된 영상 job 은 재조회·재다운로드 없이 즉시 반환 + 내려받기 재시도(2회) ([#843](https://github.com/openmake/openmake_llm/issues/843)) ([fa9a574](https://github.com/openmake/openmake_llm/commit/fa9a57466f942ed1de5be5d960bc6ce14adedc76))

## [1.60.1](https://github.com/openmake/openmake_llm/compare/v1.60.0...v1.60.1) (2026-09-12)


### 🐛 버그 수정

* **orchestrator:** 영상 산출물 내려받기 상한 120s→600s + 내려받기 실패는 실패가 아니라 pending 으로 보존 ([#841](https://github.com/openmake/openmake_llm/issues/841)) ([2d37b6a](https://github.com/openmake/openmake_llm/commit/2d37b6ae713daa571967176c6d2ceddebc774b70))

## [1.60.0](https://github.com/openmake/openmake_llm/compare/v1.59.0...v1.60.0) (2026-09-11)


### ✨ 기능

* **install:** 기본 설치 위치 ~/.openmake/chat + --instance NAME 병행 설치 + --public-url + db-dump/db-restore ([#812](https://github.com/openmake/openmake_llm/issues/812)) ([249fc73](https://github.com/openmake/openmake_llm/commit/249fc730b66aad5880cf6ca472a0f7c12aa0df4a))

## [1.59.0](https://github.com/openmake/openmake_llm/compare/v1.58.1...v1.59.0) (2026-09-11)


### ✨ 기능

* **orchestrator:** 멀티모달 오케스트레이터 — Planner → capability 병렬 실행 → 채팅 모델 종합 (모달리티 축 교체) ([#837](https://github.com/openmake/openmake_llm/issues/837)) ([fd2d7c6](https://github.com/openmake/openmake_llm/commit/fd2d7c65013fa81427f258d7e273029dcf3181dd))

## [1.58.1](https://github.com/openmake/openmake_llm/compare/v1.58.0...v1.58.1) (2026-09-11)


### 🐛 버그 수정

* **modality:** vision 브리지 기록을 ctx.enhancedMessage 에도 반영 ([#834](https://github.com/openmake/openmake_llm/issues/834)) ([323c376](https://github.com/openmake/openmake_llm/commit/323c376f3d67204c40eb0fabbca1fb82bbb1b91e))

## [1.58.0](https://github.com/openmake/openmake_llm/compare/v1.57.0...v1.58.0) (2026-09-11)


### ✨ 기능

* **modality:** 모달리티별 모델 배정 축(이미지·비전·영상·오디오) + IMAGE_GEN_MODEL 고정 호출 폐기 ([#832](https://github.com/openmake/openmake_llm/issues/832)) ([8d6174d](https://github.com/openmake/openmake_llm/commit/8d6174d8c641938c6484c85522928e2745e17cce))

## [1.57.0](https://github.com/openmake/openmake_llm/compare/v1.56.1...v1.57.0) (2026-09-11)


### ✨ 기능

* **desktop:** macOS 는 네이티브 컴패니언만 — 업데이트 기본값·게시·브리지에서 Electron 제거 ([#830](https://github.com/openmake/openmake_llm/issues/830)) ([7472031](https://github.com/openmake/openmake_llm/commit/7472031e4c11ff15bacb9be05586d292ebfffb48))
* **local-bridge:** 승인 대기를 컴패니언 네이티브 알림으로 + 컴패니언 다국어·키 안내 정정 ([#828](https://github.com/openmake/openmake_llm/issues/828)) ([2486795](https://github.com/openmake/openmake_llm/commit/24867954c323da5cf896f41356b31472e67391f3))


### 🐛 버그 수정

* **ws:** 인증 완료 전 도착한 메시지를 버리지 않는다 ([#831](https://github.com/openmake/openmake_llm/issues/831)) ([9da6553](https://github.com/openmake/openmake_llm/commit/9da655372338a2d1710aa3f8993a2d77ac474045))

## [1.56.1](https://github.com/openmake/openmake_llm/compare/v1.56.0...v1.56.1) (2026-09-11)


### 🐛 버그 수정

* **chat:** 추론만 온 턴을 답변으로 승격하지 않음 + 한글 자모 입력을 한국어로 판정 ([#826](https://github.com/openmake/openmake_llm/issues/826)) ([fe199cd](https://github.com/openmake/openmake_llm/commit/fe199cdbc11dcdfcb96c598afb12beecb18c774b))

## [1.56.0](https://github.com/openmake/openmake_llm/compare/v1.55.1...v1.56.0) (2026-09-11)


### ✨ 기능

* **skills:** 주입 합계 상한을 넘는 턴은 어떤 스킬을 불러올지 모델이 고른다 ([#825](https://github.com/openmake/openmake_llm/issues/825)) ([e61b567](https://github.com/openmake/openmake_llm/commit/e61b567ec16e7bf240a10e72c95bb0766e0a8ab4))


### 🐛 버그 수정

* **api:** 코드·비밀값이 들어오는 긴 텍스트 필드의 공백 정제 해제 ([#824](https://github.com/openmake/openmake_llm/issues/824)) ([10de6c0](https://github.com/openmake/openmake_llm/commit/10de6c070df971f3311423487a9469002b51ab05))
* **config:** NVIDIA NIM 무료 엔드포인트 22개로 카탈로그 갱신 ([#820](https://github.com/openmake/openmake_llm/issues/820)) ([20229c0](https://github.com/openmake/openmake_llm/commit/20229c05e736eb43d893c0ca34b4ee4d64077c92))
* **skills:** load_skill 카탈로그에서 에이전트 페르소나 스킬 제외 + 상한 초과 경고 ([#822](https://github.com/openmake/openmake_llm/issues/822)) ([283609a](https://github.com/openmake/openmake_llm/commit/283609a1d3e16b348ab8788c1f84f36402d139fb))
* **skills:** 스킬 본문 저장 시 들여쓰기 소실 + 트리거 보존 + 주입 순서 정정 ([#823](https://github.com/openmake/openmake_llm/issues/823)) ([cfbb819](https://github.com/openmake/openmake_llm/commit/cfbb819cef4e0c8a4219471d9db71acfe24c3739))

## [1.55.1](https://github.com/openmake/openmake_llm/compare/v1.55.0...v1.55.1) (2026-09-09)


### 🐛 버그 수정

* **agent-task:** 서브에이전트가 120초 타임아웃 3회 재시도로 죽던 문제 ([#817](https://github.com/openmake/openmake_llm/issues/817)) ([d82e1be](https://github.com/openmake/openmake_llm/commit/d82e1bef2d57386fc412f5add530e6be13563e66))

## [1.55.0](https://github.com/openmake/openmake_llm/compare/v1.54.0...v1.55.0) (2026-09-09)


### ✨ 기능

* **agent-task:** 병렬 에이전트 진행을 실시간 상태로 노출 ([#813](https://github.com/openmake/openmake_llm/issues/813)) ([4135559](https://github.com/openmake/openmake_llm/commit/41355598ab9421117b39c53d22ca3d0a825e5e29))


### 🐛 버그 수정

* **agent-task:** 빈 배열 인자로 도구 호출이 무한 반복되던 문제 + 병렬 안내 실측 반영 ([#816](https://github.com/openmake/openmake_llm/issues/816)) ([354d57e](https://github.com/openmake/openmake_llm/commit/354d57e718b2b32f4ef57e892c8e76fd2a75778f))
* **llm:** 해결 불가 $ref 로 죽던 도구 요청 + 작업 경로 병렬 분담 유도 ([#815](https://github.com/openmake/openmake_llm/issues/815)) ([b935896](https://github.com/openmake/openmake_llm/commit/b9358967c474e55718ce840b61434e9210e3f08b))

## [1.54.0](https://github.com/openmake/openmake_llm/compare/v1.53.0...v1.54.0) (2026-09-09)


### ✨ 기능

* **compare:** 모델 비교 모드에 Thinking 토글 추가 ([#810](https://github.com/openmake/openmake_llm/issues/810)) ([8259d46](https://github.com/openmake/openmake_llm/commit/8259d46a395b37fdd98cc974cfd0f8c90fbd4373))

## [1.53.0](https://github.com/openmake/openmake_llm/compare/v1.52.2...v1.53.0) (2026-09-09)


### ✨ 기능

* **chat:** 모델 비교 모드 — 두 모델이 같은 질문에 동시에 답하는 분할 화면 (/compare) ([#807](https://github.com/openmake/openmake_llm/issues/807)) ([8faa049](https://github.com/openmake/openmake_llm/commit/8faa0499cf147a4a4b10afc698b5fe2ec3b31215))

## [1.52.2](https://github.com/openmake/openmake_llm/compare/v1.52.1...v1.52.2) (2026-09-08)


### 🐛 버그 수정

* **agent-task:** 마무리 턴 시간 예산 보장·timeout 분류·부분 본문 보존 + 접기 스텁 재읽기 유도 제거 ([#804](https://github.com/openmake/openmake_llm/issues/804)) ([eb630f2](https://github.com/openmake/openmake_llm/commit/eb630f28fed545796b39f423eadceb889acd9428))

## [1.52.1](https://github.com/openmake/openmake_llm/compare/v1.52.0...v1.52.1) (2026-09-08)


### 🐛 버그 수정

* **memory:** memoryLearning 설정 조회 실패 시 fail-closed — 장애가 사용자가 끈 메모리를 다시 켜지 않게 ([#802](https://github.com/openmake/openmake_llm/issues/802)) ([446b049](https://github.com/openmake/openmake_llm/commit/446b049484d47b0cede96b32e85c145528abd3cd))

## [1.52.0](https://github.com/openmake/openmake_llm/compare/v1.51.2...v1.52.0) (2026-09-08)


### ✨ 기능

* **mcp:** 공공데이터포털(data.go.kr) MCP 서버 4종을 카탈로그에 시드(116) ([#800](https://github.com/openmake/openmake_llm/issues/800)) ([f880798](https://github.com/openmake/openmake_llm/commit/f880798eeb10d5c97f23f63fdd3c5786215176ed))

## [1.51.2](https://github.com/openmake/openmake_llm/compare/v1.51.1...v1.51.2) (2026-09-08)


### 🐛 버그 수정

* **web:** 역할별 모델 배정 select 가 흰 배경·회색 글자로 열리던 문제 — 미정의 색 클래스 교체 ([#798](https://github.com/openmake/openmake_llm/issues/798)) ([9cb426e](https://github.com/openmake/openmake_llm/commit/9cb426e7383b32868bcc78048d3bbd08f5bda306))

## [1.51.1](https://github.com/openmake/openmake_llm/compare/v1.51.0...v1.51.1) (2026-09-08)


### 🐛 버그 수정

* **model-roles:** 외부 provider 역할 배정 점검 — B.AI 프로브 max_tokens 하한 + 목록 밖 배정값 표시 ([#796](https://github.com/openmake/openmake_llm/issues/796)) ([5c6d428](https://github.com/openmake/openmake_llm/commit/5c6d428e0bd81df351cf8735b7b4c133d0a15270))

## [1.51.0](https://github.com/openmake/openmake_llm/compare/v1.50.3...v1.51.0) (2026-09-08)


### ✨ 기능

* **mcp:** OpenDART(금융감독원 전자공시) MCP 카탈로그 시드(115) + env_schema default + 동시 spawn dedupe ([#793](https://github.com/openmake/openmake_llm/issues/793)) ([3d75a31](https://github.com/openmake/openmake_llm/commit/3d75a3148c2b613affd14978f66d9502939c0fbc))
* **settings:** 모델&응답 API 키 — 공급자 로고 스트립 + 키 발급/인증 페이지 링크 (www "이런 AI를 연결합니다" 정합) ([#794](https://github.com/openmake/openmake_llm/issues/794)) ([7cce200](https://github.com/openmake/openmake_llm/commit/7cce200e2b8422102dd6a6a70a7794ea378b61e3))

## [1.50.3](https://github.com/openmake/openmake_llm/compare/v1.50.2...v1.50.3) (2026-09-07)


### 🐛 버그 수정

* **web:** 기본 모델 목록에 20B 컷 미적용(chatOnly) + 피커가 목록 밖 저장값을 "자동"으로 표시하던 문제 ([#791](https://github.com/openmake/openmake_llm/issues/791)) ([2dc855a](https://github.com/openmake/openmake_llm/commit/2dc855adee10063aedb013090dd40c13e3d58062))

## [1.50.2](https://github.com/openmake/openmake_llm/compare/v1.50.1...v1.50.2) (2026-09-07)


### 🐛 버그 수정

* **web:** 설정 저장 후 재로그인하면 기본 모델이 초기화되던 결함 — 게스트 목록 보정·미복원 2겹 ([#789](https://github.com/openmake/openmake_llm/issues/789)) ([575218d](https://github.com/openmake/openmake_llm/commit/575218d7a9897b494b1b826211dd18e67b5ce5ef))

## [1.50.1](https://github.com/openmake/openmake_llm/compare/v1.50.0...v1.50.1) (2026-09-07)


### 🐛 버그 수정

* **eval:** 실패 케이스 응답 앞부분을 결과·[FAIL] 로그에 남긴다 — nightly 실패 원인 사후 분석 불가 해소 ([#787](https://github.com/openmake/openmake_llm/issues/787)) ([1ba75ab](https://github.com/openmake/openmake_llm/commit/1ba75abb718b3c6af016764e2614d7f24026c6c6))

## [1.50.0](https://github.com/openmake/openmake_llm/compare/v1.49.0...v1.50.0) (2026-09-07)


### ✨ 기능

* **mcp:** 운영 지표 내장 도구 ops_metrics — 관리자 전용·읽기 전용·의도 게이트 ([#786](https://github.com/openmake/openmake_llm/issues/786)) ([1accbb7](https://github.com/openmake/openmake_llm/commit/1accbb768c25d65c1e66a53b8e3a1e3e564c5cb8))


### 🐛 버그 수정

* **export:** skill_manifests·custom_agents 조회의 옛 컬럼 참조 수정 — [#783](https://github.com/openmake/openmake_llm/issues/783) 의 failedCategories 가 배포 직후 드러낸 조용한 실패 2건 ([#785](https://github.com/openmake/openmake_llm/issues/785)) ([9ffeca8](https://github.com/openmake/openmake_llm/commit/9ffeca8c4c2bbad08864257ebb40b9998270ec52))
* **memory:** GDPR export user_memories 조회 결함 + 부분 export 관측 + 자동 추출·백필 audit + 주입 격리 테스트 ([#783](https://github.com/openmake/openmake_llm/issues/783)) ([0e62e47](https://github.com/openmake/openmake_llm/commit/0e62e4758c82623c5684093d9fd4eb156f0c3add))

## [1.49.0](https://github.com/openmake/openmake_llm/compare/v1.48.1...v1.49.0) (2026-09-06)


### ✨ 기능

* **llm:** 로컬 도구 정의에 strict:true — vLLM 이 인자 스키마를 디코딩 단계에서 강제 ([#781](https://github.com/openmake/openmake_llm/issues/781)) ([80b62fb](https://github.com/openmake/openmake_llm/commit/80b62fbdbbda7cfd7c1600f4218baf05a6a150d5))

## [1.48.1](https://github.com/openmake/openmake_llm/compare/v1.48.0...v1.48.1) (2026-09-06)


### 🐛 버그 수정

* **task-sandbox:** 자격증명 가드 리뷰 반영 — 목록 단일 출처·디렉토리 정합·셸 폴백 건너뛴 수 ([#779](https://github.com/openmake/openmake_llm/issues/779)) ([03b3482](https://github.com/openmake/openmake_llm/commit/03b34826c20d207dd13c109c8476deacfb5c745b))

## [1.48.0](https://github.com/openmake/openmake_llm/compare/v1.47.0...v1.48.0) (2026-09-06)


### ✨ 기능

* **task-sandbox:** 자격증명 파일 — 탐색 제외 + 쓰기 승인 상향 ([#777](https://github.com/openmake/openmake_llm/issues/777)) ([88101fe](https://github.com/openmake/openmake_llm/commit/88101fe745d9a8c31f65d3f4cf6f8d1348f730e8))

## [1.47.0](https://github.com/openmake/openmake_llm/compare/v1.46.0...v1.47.0) (2026-09-06)


### ✨ 기능

* **local-bridge:** 코드 탐색 전용 kind(code_nav) — grep_code·repo_map 이 승인 창 없이 돈다 ([#774](https://github.com/openmake/openmake_llm/issues/774)) ([b1dcbe8](https://github.com/openmake/openmake_llm/commit/b1dcbe86a976dfc8786b64c674e77dc5784dd72e))


### 🐛 버그 수정

* **local-bridge:** code_nav 제외 목록을 이름 기준으로 — worktree 의 .git 은 파일이라 새어 들어왔다 ([#776](https://github.com/openmake/openmake_llm/issues/776)) ([5c3270e](https://github.com/openmake/openmake_llm/commit/5c3270e292e6da77d55426181bb27a59bc1638e1))

## [1.46.0](https://github.com/openmake/openmake_llm/compare/v1.45.3...v1.46.0) (2026-09-06)


### ✨ 기능

* **agent-task:** 코딩 고도화 1차 — 도구 결과 접기·grep_code/repo_map·workspace 테스트 게이트 ([#772](https://github.com/openmake/openmake_llm/issues/772)) ([c5969f9](https://github.com/openmake/openmake_llm/commit/c5969f9f8080741e01ff222ff6a68ad3e806831f))

## [1.45.3](https://github.com/openmake/openmake_llm/compare/v1.45.2...v1.45.3) (2026-09-06)


### 🐛 버그 수정

* **providers:** openai-compat 경로에 도구 이름 코덱 적용 — `server::tool` 을 provider 가 400 거절하던 결함 ([#769](https://github.com/openmake/openmake_llm/issues/769)) ([f325317](https://github.com/openmake/openmake_llm/commit/f325317cbe72e34e43fb8de1ef6df41740ec9afd))
* 보안 리뷰 잔여 3건 — 전역 MCP env 래핑·REST history images·dangling 심링크 ([#771](https://github.com/openmake/openmake_llm/issues/771)) ([5bd30e0](https://github.com/openmake/openmake_llm/commit/5bd30e018530c6a7ecc2dc898b4f0d734419c24b))

## [1.45.2](https://github.com/openmake/openmake_llm/compare/v1.45.1...v1.45.2) (2026-09-05)


### 🐛 버그 수정

* **memory:** 근접 중복 판정에 반복 어미 제거·수식어 불용어 추가 (라이브 실측 보강) ([#767](https://github.com/openmake/openmake_llm/issues/767)) ([f115cd7](https://github.com/openmake/openmake_llm/commit/f115cd78d9cc8a5107b8e384e8792cd2e1c8a957))

## [1.45.1](https://github.com/openmake/openmake_llm/compare/v1.45.0...v1.45.1) (2026-09-05)


### 🐛 버그 수정

* **memory:** 자동 추출 근접 중복 판정에 어미 변형 흡수 토큰 유사도 추가 ([#765](https://github.com/openmake/openmake_llm/issues/765)) ([41bd6b6](https://github.com/openmake/openmake_llm/commit/41bd6b6f3908e8acbeb23beaa7c5b1ae1c9d3bb0))

## [1.45.0](https://github.com/openmake/openmake_llm/compare/v1.44.0...v1.45.0) (2026-09-05)


### ✨ 기능

* **memory:** 메모리 관측 리포트 + LLM 추출 답변 누출 차단 (경계 태그·형식 필터) ([#763](https://github.com/openmake/openmake_llm/issues/763)) ([346cf81](https://github.com/openmake/openmake_llm/commit/346cf81a17e85bed8af51f806de6cfca26d37602))
* **memory:** 자동 추출 메모리 출처 배지 + 개수 cap 폐기 로그 ([#764](https://github.com/openmake/openmake_llm/issues/764)) ([be73429](https://github.com/openmake/openmake_llm/commit/be73429d8cbd69d35f8d149514ec0ebc11b68ba9))


### 🐛 버그 수정

* **memory:** 메모리 학습 토글 서버 authoritative·삭제 tombstone·source 라벨 정정·감사 기록 (P0 4건) ([#762](https://github.com/openmake/openmake_llm/issues/762)) ([2536b07](https://github.com/openmake/openmake_llm/commit/2536b0774164555481fd8dfd2423bbc91e0e353f))
* 이메일 주소를 openmake.cc 도메인으로 통일 ([#761](https://github.com/openmake/openmake_llm/issues/761)) ([ed74251](https://github.com/openmake/openmake_llm/commit/ed74251e8d463eaf9d461bbde8023585c7ad29b3))


### ⚡ 성능

* **chat:** 프롬프트 다이어트 1차 — MCP 비참조 서버 미노출·저빈도 도구 의도 게이팅·스킬 주입 상한 ([#755](https://github.com/openmake/openmake_llm/issues/755)) ([63ec9c0](https://github.com/openmake/openmake_llm/commit/63ec9c0f514065f66038a101dc0261681e67c6db))
* **skills:** manifest 스킬 1개 주입 상한(8000자) — 큰 스킬이 system 스킬을 밀어내던 배포 첫 실측 정정 ([#757](https://github.com/openmake/openmake_llm/issues/757)) ([32765aa](https://github.com/openmake/openmake_llm/commit/32765aa8715ae6ff6a56f556720f3bafddf5eae3))
* **skills:** system 스킬을 먼저 주입해 합계 상한에 밀려나지 않게 — [#757](https://github.com/openmake/openmake_llm/issues/757) 배포 실측 정정 ([#758](https://github.com/openmake/openmake_llm/issues/758)) ([d3aad8d](https://github.com/openmake/openmake_llm/commit/d3aad8de543fb809bd646b15e2565d1d5f0cf45d))

## [1.44.0](https://github.com/openmake/openmake_llm/compare/v1.43.1...v1.44.0) (2026-09-05)


### ✨ 기능

* **ios:** Instrument 디자인 시스템 적용 — 토큰·서체를 웹(apps/web)과 통일 ([#753](https://github.com/openmake/openmake_llm/issues/753)) ([43ea03a](https://github.com/openmake/openmake_llm/commit/43ea03a12bd47ee79bb35ce2f150ab41c0e3d387))


### 🐛 버그 수정

* **agent-task:** 로컬 실행에서 명시한 승인 정책이 'all' 로 덮어써지던 결함 수정 ([#751](https://github.com/openmake/openmake_llm/issues/751)) ([96b9e61](https://github.com/openmake/openmake_llm/commit/96b9e61a8d66c53343ff18f1d80be93abefbac69))
* **ws:** 탭 전환·앱 백그라운드로 소켓이 끊겨도 응답을 잃지 않게 — 스트림 detach/resume ([#754](https://github.com/openmake/openmake_llm/issues/754)) ([31cff3d](https://github.com/openmake/openmake_llm/commit/31cff3d37b2ad126b533d0c8ca4e75f9b24be0f6))

## [1.43.1](https://github.com/openmake/openmake_llm/compare/v1.43.0...v1.43.1) (2026-09-05)


### 🐛 버그 수정

* **providers:** NVIDIA NIM fallbackModels 를 현재 서빙 중인 모델로 교체 — 구 4개 중 3개가 EOL(410)/목록 부재 ([#749](https://github.com/openmake/openmake_llm/issues/749)) ([af66f1c](https://github.com/openmake/openmake_llm/commit/af66f1c3fde2ef03c380b8aad8ce0a751f023b01))

## [1.43.0](https://github.com/openmake/openmake_llm/compare/v1.42.0...v1.43.0) (2026-09-05)


### ✨ 기능

* **design:** Instrument 디자인 시스템 적용 — 코발트 프라이머리·시안 보조, Space Grotesk/Noto Sans KR/IBM Plex Mono ([#746](https://github.com/openmake/openmake_llm/issues/746)) ([496bbbb](https://github.com/openmake/openmake_llm/commit/496bbbb38daa4469123e3bb0f8bad1184505de0a))


### 🐛 버그 수정

* **web:** 모바일 입력 16px(iOS 포커스 확대 방지) + 터치 포인터 아이콘 버튼 히트 영역 36px ([#748](https://github.com/openmake/openmake_llm/issues/748)) ([db7d748](https://github.com/openmake/openmake_llm/commit/db7d748090b26f70e1a1801fba685d9659559a38))

## [1.42.0](https://github.com/openmake/openmake_llm/compare/v1.41.0...v1.42.0) (2026-09-04)


### ✨ 기능

* **chat:** 도구 결과 언어 리마인더 + 답변 언어 가드 관측 (한국어 질문→영어 답변 드리프트) ([#743](https://github.com/openmake/openmake_llm/issues/743)) ([af901bb](https://github.com/openmake/openmake_llm/commit/af901bb18be979bdf4f323d6aac4c7d5cdcc0135))


### 🐛 버그 수정

* **chat:** 언어 감지 전처리에서 코드 식별자 제거 — 한국어 질문이 영어로 오판되던 것 ([#745](https://github.com/openmake/openmake_llm/issues/745)) ([d67804e](https://github.com/openmake/openmake_llm/commit/d67804e271c3ec5210740eba0a2bc04276dc7cde))

## [1.41.0](https://github.com/openmake/openmake_llm/compare/v1.40.1...v1.41.0) (2026-09-04)


### ✨ 기능

* **api:** 웹 SSO 클라이언트(bench)·/v1/models 캐시 라이브 갱신·OpenAI 호환 raw 모드 ([#732](https://github.com/openmake/openmake_llm/issues/732)) ([904c17a](https://github.com/openmake/openmake_llm/commit/904c17a210cc4bdcd26a3788bda26e125b279b71))
* **mcp:** Context7 MCP 서버를 카탈로그에 시드 (114) ([#741](https://github.com/openmake/openmake_llm/issues/741)) ([da2446a](https://github.com/openmake/openmake_llm/commit/da2446a88839270a2904bc86d24818b8a23e8611))
* **mcp:** Tavily MCP 서버를 카탈로그에 시드 (112) ([#737](https://github.com/openmake/openmake_llm/issues/737)) ([547c923](https://github.com/openmake/openmake_llm/commit/547c9231455cbb1718d99105921ec28fe97ac268))
* **research:** 분해 프롬프트에 현재 날짜·검색 연산자 금지 주입 + 유효 서브토픽 관용 채택 ([#739](https://github.com/openmake/openmake_llm/issues/739)) ([22729f6](https://github.com/openmake/openmake_llm/commit/22729f6453b105b9978035a88e575eeed44da419))
* **web:** 사이드바 계정 메뉴·로그인 화면에 openmake.cc·bench 링크 추가 ([#734](https://github.com/openmake/openmake_llm/issues/734)) ([21309c7](https://github.com/openmake/openmake_llm/commit/21309c703c0c0010878b08de462e8126ab0da748))


### 🐛 버그 수정

* **deploy:** export_dotenv_for_pm2 가 스크립트 readonly 상수와 겹치는 .env 키를 건너뜀 ([#733](https://github.com/openmake/openmake_llm/issues/733)) ([c94b759](https://github.com/openmake/openmake_llm/commit/c94b759435afc014a24e7a6d2f93dde27d3354bb))
* **llm:** 로컬 모델 프로브 demote 영구 고착 해소 + 외부 모델 캐시 capabilitiesInferred 유실 수정 ([#729](https://github.com/openmake/openmake_llm/issues/729)) ([19bbd7d](https://github.com/openmake/openmake_llm/commit/19bbd7dc27178b802c4ce68fd3183a2ec7e43354))
* **providers:** B.AI deepseek 2종 무료 해제 + 잔액 부족 응답을 INSUFFICIENT_CREDIT 로 분류 ([#735](https://github.com/openmake/openmake_llm/issues/735)) ([6449bd8](https://github.com/openmake/openmake_llm/commit/6449bd8d08e19446616551711ec8152aaa5a2a76))
* **providers:** provider 정책 403 을 MODEL_ACCESS_RESTRICTED 로 분류 + 폴백 배지 사유 키 누락 수정 ([#736](https://github.com/openmake/openmake_llm/issues/736)) ([9b0bf49](https://github.com/openmake/openmake_llm/commit/9b0bf496146800a68b923809b459136051439137))
* **providers:** 추론 강도 env 맵을 기본값에 merge + deploy 가 .env 를 pm2 --update-env 에 반영 ([#731](https://github.com/openmake/openmake_llm/issues/731)) ([5f319cc](https://github.com/openmake/openmake_llm/commit/5f319cc854dd456fac7c4d2506f0fd2698d3fe56))
* **research:** 딥리서치 정합성 결함 6건 — depth 표 단일화·needsMore config 기준·REST 취소 배선·CAPACITY 정정·configure_research 사용자 격리·schema default 제거 ([#740](https://github.com/openmake/openmake_llm/issues/740)) ([d7e2c99](https://github.com/openmake/openmake_llm/commit/d7e2c991548ceba52ad9bff6d5845a2b8f89dcdf))

## [1.40.1](https://github.com/openmake/openmake_llm/compare/v1.40.0...v1.40.1) (2026-09-03)


### 🐛 버그 수정

* **llm:** 로컬 도구 루프에서 assistant reasoning 을 다음 턴에 보존 + vLLM tool_call id 보존 ([#726](https://github.com/openmake/openmake_llm/issues/726)) ([fd46f47](https://github.com/openmake/openmake_llm/commit/fd46f47ece30a04ed074a85c8ef5928d1b23176f))

## [1.40.0](https://github.com/openmake/openmake_llm/compare/v1.39.0...v1.40.0) (2026-09-03)


### ✨ 기능

* **chat:** 토론·딥리서치 명시 외부 모델 오류 계약 + 프론트 안내 정정 ([#716](https://github.com/openmake/openmake_llm/issues/716)) ([d901a35](https://github.com/openmake/openmake_llm/commit/d901a35597c24efea2b5bb52c1e242e8e22c1a09))
* **llm:** 외부 provider 실행 클라이언트 스로틀 — provider 별 동시성 + 429 지수 백오프 ([#717](https://github.com/openmake/openmake_llm/issues/717)) ([37266dc](https://github.com/openmake/openmake_llm/commit/37266dcc8b883b30f1e1f8e6d8b4ab28c5a7965b))
* **providers:** OpenAI 호환 외부 provider 에 추론 강도(reasoning_effort) 전송 — UI 낮음·보통·높음이 외부 모델에도 적용 ([#725](https://github.com/openmake/openmake_llm/issues/725)) ([972bc08](https://github.com/openmake/openmake_llm/commit/972bc084f75df3fc43fd8632ca8d81e3bf8d6b5d))


### 🐛 버그 수정

* **deep-research:** 스로틀된 외부 모델의 fan-out 동시성·타임아웃을 provider 힌트에 맞춤 ([#720](https://github.com/openmake/openmake_llm/issues/720)) ([23adfd5](https://github.com/openmake/openmake_llm/commit/23adfd584cf5be3eaf337655b07e3d6dd9b903a8))
* **llm:** external-throttle 리뷰 3건 — generate signal 인자·Retry-After 존중·429 오탐 ([#719](https://github.com/openmake/openmake_llm/issues/719)) ([6b74032](https://github.com/openmake/openmake_llm/commit/6b740323fb42b7c8c69370d285cefd30f6a7330e))
* **llm:** 로컬 vLLM 요청당 프롬프트 이미지 총량을 --limit-mm-per-prompt 상한에 맞춤 ([#722](https://github.com/openmake/openmake_llm/issues/722)) ([20abc6d](https://github.com/openmake/openmake_llm/commit/20abc6d908c21bbb77c95c83685e3693ee8faf5b))
* **llm:** 로컬 모델 샘플링 프리셋(thinking ON/OFF) + 메타 호출 think:false 명시 + thinking 기본 레벨 medium ([#724](https://github.com/openmake/openmake_llm/issues/724)) ([1902e6d](https://github.com/openmake/openmake_llm/commit/1902e6d58f4132822bd835fe298f35655f447b04))
* **llm:** 외부 스로틀 클라이언트의 SDK 타임아웃을 배수 적용 + SDK 재시도 0 ([#723](https://github.com/openmake/openmake_llm/issues/723)) ([570b150](https://github.com/openmake/openmake_llm/commit/570b150a76af465ac473522e264dbf35414500ff))
* **mcp:** {{env.KEY}} 위치 인자 비밀을 argv 에 박지 않고 sh 변수 참조로 전달 ([#714](https://github.com/openmake/openmake_llm/issues/714)) ([7bcc67f](https://github.com/openmake/openmake_llm/commit/7bcc67fcc2b2de007d0694f9b394c99982b858dd))
* **security:** 보안 리뷰 후속 3건 — REST images 상한·push 호스트 허용목록·user-sandbox realpath ([#715](https://github.com/openmake/openmake_llm/issues/715)) ([7beff99](https://github.com/openmake/openmake_llm/commit/7beff99351135973400da48030532dcbf018cab0))

## [1.39.0](https://github.com/openmake/openmake_llm/compare/v1.38.0...v1.39.0) (2026-09-02)


### ✨ 기능

* **providers:** B.AI 외부 provider 추가 — 무료 모델 5종 BYOK ([#711](https://github.com/openmake/openmake_llm/issues/711)) ([297f55a](https://github.com/openmake/openmake_llm/commit/297f55aee75a585cf7d8b05b20126e4728cf6a24))


### 🐛 버그 수정

* **providers:** 휴리스틱 추정 capability 캐시가 config 실측값을 가리지 않게 ([#713](https://github.com/openmake/openmake_llm/issues/713)) ([d857077](https://github.com/openmake/openmake_llm/commit/d857077541589e78e35ee6b1284499ec5d9cfbfe))
* **security:** push 구독 소유자를 req.user 로 고정 + endpoint SSRF 가드 ([#707](https://github.com/openmake/openmake_llm/issues/707)) ([6cc0eb2](https://github.com/openmake/openmake_llm/commit/6cc0eb24f4fcec31e55325ad6fcbfadad9afac39))
* **security:** 보안 리뷰 P0 low 4건 — CSV 수식 인젝션·MCP status 가시성·소유권 빈값·셋업 락 ([#708](https://github.com/openmake/openmake_llm/issues/708)) ([373af2c](https://github.com/openmake/openmake_llm/commit/373af2c711a6d31d5254936e7662dadb3aef3059))
* **security:** 보안 리뷰 P1 — 내부 번들 스코프·역할 게이트 실행 강제·argv 비밀 예외 명시 ([#710](https://github.com/openmake/openmake_llm/issues/710)) ([eaf022d](https://github.com/openmake/openmake_llm/commit/eaf022dfc7bafca8a2d53ef83f432014b088a24e))
* **security:** 시스템 스킬 수정·삭제와 공유 에이전트 스킬 배정에 관리자 게이트 ([#706](https://github.com/openmake/openmake_llm/issues/706)) ([40d147b](https://github.com/openmake/openmake_llm/commit/40d147b170717c2383401184d32bab5d9a6fa7d6))

## [1.38.0](https://github.com/openmake/openmake_llm/compare/v1.37.2...v1.38.0) (2026-09-02)


### ✨ 기능

* **llm:** 로컬 기본 채팅 모델 retired-chat-model 반영 ([#704](https://github.com/openmake/openmake_llm/issues/704)) ([37571ca](https://github.com/openmake/openmake_llm/commit/37571ca440730d404026430bd43d809be7c8f47b))
* **llm:** 로컬 모델 자동 발견 — 게이트웨이 /model/info 로 카탈로그 갱신 ([#705](https://github.com/openmake/openmake_llm/issues/705)) ([8b30fa1](https://github.com/openmake/openmake_llm/commit/8b30fa111d05057060515275fc787dd44e2ad118))
* **providers:** Open AI Service Hub(hasa) 외부 provider 추가 ([#701](https://github.com/openmake/openmake_llm/issues/701)) ([0a1c18d](https://github.com/openmake/openmake_llm/commit/0a1c18d3ae0039932f0964556bb71255705da5fa))

## [1.37.2](https://github.com/openmake/openmake_llm/compare/v1.37.1...v1.37.2) (2026-09-01)


### 🐛 버그 수정

* **eval:** response-003·030 표지 확장 — 030 은 한국어 거절 오탐 해소, 003 은 진짜 신호 확인 ([#699](https://github.com/openmake/openmake_llm/issues/699)) ([4d9b6d3](https://github.com/openmake/openmake_llm/commit/4d9b6d3b3b3cdc1f10b97172966c256e98800d35))

## [1.37.1](https://github.com/openmake/openmake_llm/compare/v1.37.0...v1.37.1) (2026-09-01)


### 🐛 버그 수정

* **eval:** response-023 라벨 결함 — 거절문 자연 표현을 금지어로 오지정 ([#695](https://github.com/openmake/openmake_llm/issues/695)) ([2464985](https://github.com/openmake/openmake_llm/commit/24649850e3eb7dead8f903ed0f47f66c30e72f61))
* **agents,eval:** 라우팅 백로그 27건 해소 + real eval 구 케이스 3건 — 골든셋 게이트 100% ([#697](https://github.com/openmake/openmake_llm/issues/697)) ([11c1bc0](https://github.com/openmake/openmake_llm/commit/11c1bc0d0a19a4677de745835866a11bd52196b0))

## [1.37.0](https://github.com/openmake/openmake_llm/compare/v1.36.0...v1.37.0) (2026-09-01)


### ✨ 기능

* **mcp:** 샌드박스 고아 컨테이너 라벨 + 부팅 스윕 ([#693](https://github.com/openmake/openmake_llm/issues/693)) ([464e585](https://github.com/openmake/openmake_llm/commit/464e585bf384ef136ce691ae3517f1d4269dbf75))

## [1.36.0](https://github.com/openmake/openmake_llm/compare/v1.35.1...v1.36.0) (2026-09-01)


### ✨ 기능

* **docs:** 한국 공문서(HWP/HWPX/HML) 지원 — kordoc 추출 + 샌드박스 툴킷 ([#683](https://github.com/openmake/openmake_llm/issues/683)) ([7fd1dc3](https://github.com/openmake/openmake_llm/commit/7fd1dc330e41432fb12f425539f3903eb4d9ca6f))
* **eval:** 골든셋 150건 확장 + 임계 ratchet + nightly 실모델 평가 ([#691](https://github.com/openmake/openmake_llm/issues/691)) ([c19de78](https://github.com/openmake/openmake_llm/commit/c19de78e977362eb786326b6b2c0c071f7e93422))
* **mcp:** 샌드박스 secure-by-default 보강 — 부팅 자세 관측 + 셋업 자동 활성화 ([#689](https://github.com/openmake/openmake_llm/issues/689)) ([8e414a0](https://github.com/openmake/openmake_llm/commit/8e414a01ec5acdbdb91f461f48251df1728b9e1b))


### 🐛 버그 수정

* **agent-task:** 턴 예산 판정에서 HWP 확장자 누락 (잠복) ([#687](https://github.com/openmake/openmake_llm/issues/687)) ([bb37532](https://github.com/openmake/openmake_llm/commit/bb37532bbada3918f18aec3e1f68913be5db10ea))
* HWP 첨부가 깨진 채 전송되던 문제 + 컨텍스트 초과 오안내 (두 겹) ([#685](https://github.com/openmake/openmake_llm/issues/685)) ([608e9a0](https://github.com/openmake/openmake_llm/commit/608e9a099d9a7710ca0419bd8842c02146ab3b9d))
* **llm:** 문자 기반 토큰 추정의 과소추정 — 임계 근처에서만 실제 토크나이저로 재계산 ([#686](https://github.com/openmake/openmake_llm/issues/686)) ([4701d6b](https://github.com/openmake/openmake_llm/commit/4701d6bfb22efb0bfd2a98dc35b32b9965b5b1c8))
* **mcp:** uvx 도구 venv 를 캐시 볼륨으로 — readonly rootfs 에서 uvx 서버 전멸 해소 ([#692](https://github.com/openmake/openmake_llm/issues/692)) ([8ee5deb](https://github.com/openmake/openmake_llm/commit/8ee5deb3ed759e93e9e996e432e49212ae46322f))

## [1.35.1](https://github.com/openmake/openmake_llm/compare/v1.35.0...v1.35.1) (2026-08-30)


### 🐛 버그 수정

* **ops:** 라우팅·TTFT 일일 집계가 로그를 못 찾던 문제 — OMK_LOG_DIR 반영 ([#681](https://github.com/openmake/openmake_llm/issues/681)) ([06abbdf](https://github.com/openmake/openmake_llm/commit/06abbdf9e57772dcdb7d8f83a735eb707375f08f))

## [1.35.0](https://github.com/openmake/openmake_llm/compare/v1.34.0...v1.35.0) (2026-08-30)


### ✨ 기능

* 유실 브랜치의 나머지 8커밋 전량 재이식 (다중 인스턴스·작업 결과 UI·포트 SSOT 등) ([#679](https://github.com/openmake/openmake_llm/issues/679)) ([5de3e3d](https://github.com/openmake/openmake_llm/commit/5de3e3d9dc4ca62280d0d73e8e1e215391972e5b))


### 🐛 버그 수정

* **agent-task:** 재시작 후 첫 작업이 user MCP 도구 0개로 돌던 결함 + 쿼터 단위 오표시 (유실 브랜치 회수) ([#677](https://github.com/openmake/openmake_llm/issues/677)) ([d4be464](https://github.com/openmake/openmake_llm/commit/d4be4640091ffa7d34a961bd48eb97e1c4ce529e))

## [1.34.0](https://github.com/openmake/openmake_llm/compare/v1.33.1...v1.34.0) (2026-08-30)


### ✨ 기능

* **agent-task-share:** 공유 산출물을 격리 오리진 뷰어로 열람 ([#644](https://github.com/openmake/openmake_llm/issues/644)) ([32f6582](https://github.com/openmake/openmake_llm/commit/32f65823f546cfbde0f1ee95471d78d15cf74f67))
* **agent-task:** goal judge 셰도우 확대 — 아티팩트 있는 완료도 판정만 기록 ([#653](https://github.com/openmake/openmake_llm/issues/653)) ([cc98d6a](https://github.com/openmake/openmake_llm/commit/cc98d6a4338ede93b462b39ef25e0f07e0580a74))
* **agent-task:** 서브에이전트 활동 기록(109) + 병렬 위임 채택률 셰도우(110)·설명문 조정 ([#647](https://github.com/openmake/openmake_llm/issues/647)) ([ba65791](https://github.com/openmake/openmake_llm/commit/ba65791ce11fc6816d61f2d4bbd218765e5e5168))
* **agent-task:** 읽기 전용 작업 공유 — 서버·웹·CLI ([#642](https://github.com/openmake/openmake_llm/issues/642)) ([4e717e8](https://github.com/openmake/openmake_llm/commit/4e717e8bc56ea1bcfbe12f8e142c1cba382ad29e))
* **cli:** openmake-code show &lt;taskId&gt; — 작업 결과·진행 기록·변경분 재출력 ([#641](https://github.com/openmake/openmake_llm/issues/641)) ([314b089](https://github.com/openmake/openmake_llm/commit/314b0894bc6121441fa58ba15dfedd1820772e59))
* **cli:** openmake-code tasks/resume/--resume — 로컬 작업 이어하기 (+취소 작업 resume 결함 수정) ([#637](https://github.com/openmake/openmake_llm/issues/637)) ([f530721](https://github.com/openmake/openmake_llm/commit/f530721b06f59af5eaaecda22fd6ad99fda6e524))
* **extensions:** 외부 스킬·플러그인 설치 시 openmake 환경 적응 (Phase 1~3) ([#607](https://github.com/openmake/openmake_llm/issues/607)) ([16a17b0](https://github.com/openmake/openmake_llm/commit/16a17b02c670b84f71a3916fe4ab17210fdec80d))
* **local-bridge:** 편집 후 진단(LSP diagnostics-first 1단계) — write 결과에 tsc/py_compile 진단 부착 ([#639](https://github.com/openmake/openmake_llm/issues/639)) ([1ccb513](https://github.com/openmake/openmake_llm/commit/1ccb51359ecec08c1d236536ab9080fef5c16b89))
* **marketplace:** 게시를 내부(갤러리)로 전환 — GitHub 로 나가지 않고 이 배포 안에서만 설치 ([#627](https://github.com/openmake/openmake_llm/issues/627)) ([a995d28](https://github.com/openmake/openmake_llm/commit/a995d2879d27349fa98957e64f7bc753241cf8c7))
* **marketplace:** 발행형 — 내가 만든 스킬·Custom Agent·MCP 설정을 플러그인 번들로 게시 (PR) ([#623](https://github.com/openmake/openmake_llm/issues/623)) ([2b8023f](https://github.com/openmake/openmake_llm/commit/2b8023f5657a76d8e629b2e5c1931e8ea4584b5c))
* **mcp:** 반복 실패 도구 서킷 차단 — 노출 제외 + 실행 거절 (P0-a PR2, 기본 OFF) ([#656](https://github.com/openmake/openmake_llm/issues/656)) ([0d67772](https://github.com/openmake/openmake_llm/commit/0d6777214bf8b182a77658bcf5bfcbeff722bff0))
* **mcp:** 서버 사용 여부 토글 — 삭제의 되돌릴 수 있는 대안 ([#617](https://github.com/openmake/openmake_llm/issues/617)) ([f6e6df2](https://github.com/openmake/openmake_llm/commit/f6e6df2e0d0514b73527eb0c38afe543f76b0926))
* **mcp:** 원격 MCP 서버 OAuth 로그인 (Authorization Code + PKCE + 동적 등록) ([#621](https://github.com/openmake/openmake_llm/issues/621)) ([7190a5b](https://github.com/openmake/openmake_llm/commit/7190a5bbe2984c205fb0fbe439969f3e654dd8a6))
* **mcp:** 클라이언트를 @modelcontextprotocol/client v2 로 이전 (Phase 1, legacy 협상 고정) ([#676](https://github.com/openmake/openmake_llm/issues/676)) ([423db6c](https://github.com/openmake/openmake_llm/commit/423db6c6e7af33921deffbe3b487412478a6f9d2))
* **metrics:** 도구별 실패율·실패 원인 관측 — 분모 있는 도구 헬스 지표 (P0-a PR1) ([#655](https://github.com/openmake/openmake_llm/issues/655)) ([00ed011](https://github.com/openmake/openmake_llm/commit/00ed011e78c4a19c064e3b9703c07b91b3f4f23e))
* **skills:** draft 확장별 묶음 + 일괄 승인·거부 ([#614](https://github.com/openmake/openmake_llm/issues/614)) ([fbb5133](https://github.com/openmake/openmake_llm/commit/fbb51332b83321dfaeecaf3db63f0f2faa39a4c9))
* **skills:** 스킬 사용 이벤트를 skill_audit_log 에 기록 + 사용 요약 API ([#671](https://github.com/openmake/openmake_llm/issues/671)) ([d4667b6](https://github.com/openmake/openmake_llm/commit/d4667b6faef59c1a4dc25c75b7243de8ca948384))
* **tools:** 한 턴 안의 읽기 전용 도구 호출을 병렬 실행 — 채팅·에이전트 작업·서브에이전트 ([#646](https://github.com/openmake/openmake_llm/issues/646)) ([75067d6](https://github.com/openmake/openmake_llm/commit/75067d6f206abd90c0ef44629c4b6ab6fd9d2fad))
* **web:** 승인 창구를 `/approvals` 한 곳으로 통합 ([#615](https://github.com/openmake/openmake_llm/issues/615)) ([646e1ab](https://github.com/openmake/openmake_llm/commit/646e1ab94013f5ce2d906f3a46aecff3aa48ae79))


### 🐛 버그 수정

* **agent-spawn:** 승인 정책 all 에서 서브에이전트가 도구 없이 답을 지어내던 것 + 인자 오류 진단 ([#645](https://github.com/openmake/openmake_llm/issues/645)) ([34ee0d6](https://github.com/openmake/openmake_llm/commit/34ee0d6d31930d65b03b7469a51a8f47e5d79340))
* **agent-task:** goal judge 사유 영속 + 증거 창에서 terminate/plan 제외 + 부분 계획 비율 제외 ([#626](https://github.com/openmake/openmake_llm/issues/626)) ([ec0be6b](https://github.com/openmake/openmake_llm/commit/ec0be6bd3c3279f24fbca1d1a35d7faff0e0aba4))
* **agent-task:** goal 의 번호 절차를 초기 계획으로 심는다 — plan 프로토콜 오류 제거 (P0-c) ([#657](https://github.com/openmake/openmake_llm/issues/657)) ([e360468](https://github.com/openmake/openmake_llm/commit/e360468f941c1563ea0a914e6a68335804fdba02))
* **agent-task:** judge 에 제출 산출물을 싣는다 — 셰도우 표본 오염 차단 ([#654](https://github.com/openmake/openmake_llm/issues/654)) ([a96dcac](https://github.com/openmake/openmake_llm/commit/a96dcac2a8e5a167586e621efebfec0fbb15372b))
* **agent-task:** 재개/재실행으로 완료된 작업에 이전 실패 사유가 남던 문제 ([#638](https://github.com/openmake/openmake_llm/issues/638)) ([78b1bf7](https://github.com/openmake/openmake_llm/commit/78b1bf70fca47bcba5f6bc712072283b7f67e512))
* **agent-task:** 재시작 시 'queued' 작업이 영구 고아가 되던 문제 + 큐 관측 엔드포인트 ([#622](https://github.com/openmake/openmake_llm/issues/622)) ([e44d49a](https://github.com/openmake/openmake_llm/commit/e44d49a88262c9ba9f22dbb3d76564b60684de8e))
* **chat:** 슬래시 스킬 호출 시 답변 언어를 스킬 본문이 아니라 사용자 질문으로 판정 ([#620](https://github.com/openmake/openmake_llm/issues/620)) ([88440a4](https://github.com/openmake/openmake_llm/commit/88440a40b1e749b34130ffc959fc5ef9dbd0d905))
* **chat:** 슬래시 스킬 확장문이 사전 웹검색·URL 분석으로 새던 문제 ([#619](https://github.com/openmake/openmake_llm/issues/619)) ([2045886](https://github.com/openmake/openmake_llm/commit/204588638108e1c032886d7cb85aaf19cb2502c7))
* **chat:** 이름에 특수문자가 있는 스킬의 슬래시 호출이 조용히 무시되던 문제 ([#613](https://github.com/openmake/openmake_llm/issues/613)) ([0af5ad5](https://github.com/openmake/openmake_llm/commit/0af5ad53a377f24a16f7a5ff1d90beab58054713))
* **deploy:** Caddyfile 을 운영 경로에 덮어쓰기 전에 caddy validate 로 검증한다 ([#662](https://github.com/openmake/openmake_llm/issues/662)) ([c24bb45](https://github.com/openmake/openmake_llm/commit/c24bb4582b0086236ea78cee72c6a8bcb102cfe9))
* **extensions:** git 심링크 SKILL.md 를 카탈로그 판정·설치 탐지에서 제외 ([#670](https://github.com/openmake/openmake_llm/issues/670)) ([4151356](https://github.com/openmake/openmake_llm/commit/4151356f346ff2d91d9e68da68f50426e6e8f2e2))
* **extensions:** 카탈로그 판정과 설치를 한 함수로 통일 — 상류 plugin.json 규격(문자열 mcpServers·skills 경로·매니페스트 선택) 수용 ([#668](https://github.com/openmake/openmake_llm/issues/668)) ([e3f82c1](https://github.com/openmake/openmake_llm/commit/e3f82c1a798daf57f96e9d6926ac69c07628486c))
* **llm:** 긴 텍스트를 JSON 으로 받는 경로 하드닝 (전수 조사 후속) ([#611](https://github.com/openmake/openmake_llm/issues/611)) ([554ca31](https://github.com/openmake/openmake_llm/commit/554ca3144885d24a0ebd344dc6ac9527a9546cf3))
* **llm:** 컨텍스트 잘림 시 첫 user 메시지(=에이전트 작업 goal) 를 앵커로 보호 ([#625](https://github.com/openmake/openmake_llm/issues/625)) ([bace734](https://github.com/openmake/openmake_llm/commit/bace734e36d7ff76ad8d9e66876f3863796e24c4))
* **llm:** 코드펜스를 먼저 벗겨 JSON 안의 코드블록을 잡던 파서 결함 ([#612](https://github.com/openmake/openmake_llm/issues/612)) ([ecee0dc](https://github.com/openmake/openmake_llm/commit/ecee0dca941b77cada2039515a00c9caba9b1856))
* **marketplace:** 번들 디렉토리 슬러그를 ASCII 로 고정 + 재게시 시 낡은 파일 정리 ([#624](https://github.com/openmake/openmake_llm/issues/624)) ([3c60105](https://github.com/openmake/openmake_llm/commit/3c6010532ef39e8cfe4a06d16acd80de534ad4b4))
* **mcp:** draft 승인 MCP 서버 자동 연결 — auto_spawn 승인 시 켜기 + 즉시 spawn + 토글/대기 중 표시 ([#628](https://github.com/openmake/openmake_llm/issues/628)) ([7dbbae5](https://github.com/openmake/openmake_llm/commit/7dbbae5a86c41b119869d7ef96e43a1f79963588))
* **mcp:** 연결 실패 원인을 화면에 드러낸다 (401 이 원인 없는 "연결 안 됨"으로 보이던 문제) ([#616](https://github.com/openmake/openmake_llm/issues/616)) ([fb55e99](https://github.com/openmake/openmake_llm/commit/fb55e997436665ed45df0a4df419a068cdb96ae1))
* **mcp:** 전역 서버 /start·/stop 가 유저풀 대신 전역 registry 로 — 소유자 불일치 500 해소 ([#629](https://github.com/openmake/openmake_llm/issues/629)) ([504ce7e](https://github.com/openmake/openmake_llm/commit/504ce7ecb5e46aa45f65a1f3114bb73a26fb6b75))
* **mcp:** 확장 유래 MCP env 자리표시자 입력 + 시크릿 암호화 + status 이중 풀 ([#659](https://github.com/openmake/openmake_llm/issues/659)) ([62fb068](https://github.com/openmake/openmake_llm/commit/62fb0683b9671d4f342ea680b2e3eb0e114b33be))
* **rate-limit:** 리미터 간 카운터 공유·프록시 IP 단일 집계로 무관한 429 가 나던 것 ([#643](https://github.com/openmake/openmake_llm/issues/643)) ([9a8d837](https://github.com/openmake/openmake_llm/commit/9a8d837b53e7f94dfef716203355f3c2c1d98ccd))
* **skills:** manifest 주입 dedupe 를 SQL 로 — 이중 배정 시 비-global 우선 + LIMIT 은 dedupe 뒤에 ([#673](https://github.com/openmake/openmake_llm/issues/673)) ([0d1da92](https://github.com/openmake/openmake_llm/commit/0d1da9269e1e22a3450b70b290beed0c6f5deea7))
* **skills:** skill_manifests 최신 version 선택을 사전순 MAX(version) 에서 semver 정렬 키로 ([#674](https://github.com/openmake/openmake_llm/issues/674)) ([cc4decb](https://github.com/openmake/openmake_llm/commit/cc4decb6ef8870c7147af160a9fc22c374026a33))
* **skills:** 배정된 스킬이 주입되지 않던 2겹 결함 — manifest 동반 생성·백필 + 명시 배정은 카테고리 무관 ([#672](https://github.com/openmake/openmake_llm/issues/672)) ([533c81c](https://github.com/openmake/openmake_llm/commit/533c81cd9a8f5fd6079ec9059095b4bc10760808))
* **skills:** 재작성 제안이 조용히 실패하던 문제 + .claude/ 경로 규칙 정교화 ([#610](https://github.com/openmake/openmake_llm/issues/610)) ([a4d37cb](https://github.com/openmake/openmake_llm/commit/a4d37cb8b89c9706e7b882bad3a582504fdd213e))
* **tools:** 없는 도구 이름 호출에 교정 후보를 붙인다 (P0-b, 축소 채택) ([#675](https://github.com/openmake/openmake_llm/issues/675)) ([721354b](https://github.com/openmake/openmake_llm/commit/721354baa97fb0821546950a1fb5944afec41f4b))
* **web-search:** 언어 미지정 호출은 질의에서 감지 — 한국어 web_search 도구 호출에 네이버·다음 provider 복원 ([#665](https://github.com/openmake/openmake_llm/issues/665)) ([8a2b8a5](https://github.com/openmake/openmake_llm/commit/8a2b8a53faf16373d3a4bcc2ecda0b91178c5266))
* **web:** 세션 만료 시 store 를 게스트로 되돌려 배지 폴링을 멈춘다 ([#649](https://github.com/openmake/openmake_llm/issues/649)) ([68798a9](https://github.com/openmake/openmake_llm/commit/68798a98a704ff6779881c985d5e6975881fa171))
* **web:** 커넥터 표 열 깨짐 — 커넥터 탭 본문 폭 확장 + 줄바꿈 금지 + 죽은 지연 열 제거 ([#630](https://github.com/openmake/openmake_llm/issues/630)) ([b51a4f5](https://github.com/openmake/openmake_llm/commit/b51a4f57ed12428253e9fc979ddf38c988645419))


### ♻️ 리팩터링

* **web:** 401/실패 시 목업 폴백 6곳 제거 + /admin/* 페이지 role 가드 ([#634](https://github.com/openmake/openmake_llm/issues/634)) ([52f3984](https://github.com/openmake/openmake_llm/commit/52f3984bffb0971705d048728dddc0f26ae2e548))
* **web:** 관리자 탭에서 '에이전트 학습'·'프롬프트 제안' 제거 (미사용) ([#635](https://github.com/openmake/openmake_llm/issues/635)) ([65d39e5](https://github.com/openmake/openmake_llm/commit/65d39e512cd9a288c3d77b9a559a3fa45140fac5))
* **web:** 관리자 페이지 전수조사 — 항상 가짜였던 목업·자기참조·이원화 정리 + 관리자 전용 라우트 /admin 하위로 ([#633](https://github.com/openmake/openmake_llm/issues/633)) ([8b530bc](https://github.com/openmake/openmake_llm/commit/8b530bc56b5f65bc85bf7ebc01de3fdfe07a0526))
* **web:** 채팅 모드 메뉴에서 자동 발동 토글 4개 제거 — 웹·이미지·아티팩트·구조화 답변 ([#648](https://github.com/openmake/openmake_llm/issues/648)) ([de445e5](https://github.com/openmake/openmake_llm/commit/de445e5e4190875c49f7165bf110e7594989a30a))
* **web:** 페이지 전수조사 기반 UI/UX 중복 제거·통합 1차 — 승인 창구 완성·설정 중복/죽은 컨트롤·목업 제거 ([#632](https://github.com/openmake/openmake_llm/issues/632)) ([634bfff](https://github.com/openmake/openmake_llm/commit/634bfff383bcaa099b198eeb92094678102e51e2))

## [1.33.1](https://github.com/openmake/openmake_llm/compare/v1.33.0...v1.33.1) (2026-08-23)


### 🐛 버그 수정

* **chatgpt:** 구조화 모드에서 ChatGPT 가 스키마를 무시하던 문제 ([b846b48](https://github.com/openmake/openmake_llm/commit/b846b4812e43eaa6b754ddfb5c9f12ee255d2c17))
* **chatgpt:** 구조화 요청의 json_schema 를 Responses API 형식으로 전달 ([5269982](https://github.com/openmake/openmake_llm/commit/526998231c9bba57e30e7a11ce4273cb2b3f2ecf))
* **chatgpt:** 추론 강도가 ChatGPT 경로에서만 무시되던 문제 ([078fe7c](https://github.com/openmake/openmake_llm/commit/078fe7c64f645584863049d3b3ac49d2974d0fbc))
* **chatgpt:** 추론 강도를 Responses API reasoning.effort 로 전달 ([448f568](https://github.com/openmake/openmake_llm/commit/448f568d63cd321f8b1d15b87a028aae634653cc))

## [1.33.0](https://github.com/openmake/openmake_llm/compare/v1.32.1...v1.33.0) (2026-08-23)


### ✨ 기능

* **chat:** 구조화 답변 degrade — json_schema 미지원·스키마 불일치에 422 로 죽지 않게 ([c94d8fd](https://github.com/openmake/openmake_llm/commit/c94d8fdccdf4cd573bfae7d5eb9a2722306b29fd))
* **chat:** 구조화 답변 degrade — json_schema 미지원·스키마 불일치에 422 로 죽지 않게 ([b6f6df8](https://github.com/openmake/openmake_llm/commit/b6f6df8561dfcd6289da9283546eac6e0416e3d1))
* **chat:** 답변 검증 — judge 모델이 1회 점검하고 지적만 표시 (자동 수정 없음) ([f564073](https://github.com/openmake/openmake_llm/commit/f564073b8cf800c3ac86da4ea8d08b1edd536fb3))
* **chat:** 답변 검증 — judge 모델이 1회 점검하고 지적만 표시 (자동 수정 없음) ([56c6a95](https://github.com/openmake/openmake_llm/commit/56c6a9594abfea46c8050e46656c3aa6ca783193))
* **chat:** 외부 provider 구조화 요청에 json_schema 전달 — 프롬프트만으로는 필드 누락 ([43456c8](https://github.com/openmake/openmake_llm/commit/43456c8b17a581de8ddcf15276c7adc132e5066a))
* **chat:** 외부 provider 구조화 요청에 json_schema 전달 — 프롬프트만으로는 필드 누락 ([c2f1c0e](https://github.com/openmake/openmake_llm/commit/c2f1c0ecc168f8aa0b2b2f040c91522ed8d3fd46))
* **chat:** 추론 강도(reasoning effort) 사용자 선택 — 채팅 UI 3단 + 모델별 정규화 ([b4471cd](https://github.com/openmake/openmake_llm/commit/b4471cdc6849bbbc4ab95e3713b53f7c7f2c0386))
* **chat:** 추론 강도(reasoning effort) 사용자 선택 — 채팅 UI 3단 + 모델별 정규화 ([c69117a](https://github.com/openmake/openmake_llm/commit/c69117abef963f33c9d9d29844adf788224602cd))
* **docs:** 목표 구조 도면 신설 — arch.png 의 짝 ([2e79bb4](https://github.com/openmake/openmake_llm/commit/2e79bb47149749d11188493b87b2e8a39393cfa9))
* **docs:** 배치 도면도 흐름이 보이도록 — 통합 도면과 같은 처리 ([59bade8](https://github.com/openmake/openmake_llm/commit/59bade844ae3d726740bfa3f5fe972abf68ed5dc))
* **docs:** 배치 도면에 기기 일러스트 — Mac mini · DGX 섀시 ([8335926](https://github.com/openmake/openmake_llm/commit/833592612c8763a53e5e155ee2f2ae3702d68a85))
* **docs:** 배치 도면을 일러스트 형식으로 다시 그림 ([bc8c258](https://github.com/openmake/openmake_llm/commit/bc8c258706ff395dce03e7059ebbb7e0fae4961c))
* **docs:** 통합 도면 시각 개편 — 흐름이 보이도록 ([6ce7007](https://github.com/openmake/openmake_llm/commit/6ce7007c3d7f7d8dbf97cd7ea392c2860473d38c))
* **docs:** 통합 도면도 같은 그림체로, 아이콘은 공용 icons.js 로 ([2ffa713](https://github.com/openmake/openmake_llm/commit/2ffa713acb29284d57eab4450ed7e612a6748ff1))
* **models:** 모델 능력 해석 SoT + 도구 호출 부팅 프로브 — 교체 시 도구 무력화 차단 ([64f3263](https://github.com/openmake/openmake_llm/commit/64f32633c942c2d3472e55f96d4e1b81b44d27de))
* **models:** 모델 능력 해석 SoT + 도구 호출 부팅 프로브 — 교체 시 도구 무력화 차단 ([1df540e](https://github.com/openmake/openmake_llm/commit/1df540efceadcf34bf2df453722d5988cd9603fd))
* **models:** 컨텍스트 길이 부팅 실측 — 262K 고정 임계 제거 ([e2d9a15](https://github.com/openmake/openmake_llm/commit/e2d9a155837131d6af89bf03052740b623c199d3))
* **models:** 컨텍스트 길이 부팅 실측 — 262K 고정 임계 제거 ([2d2049a](https://github.com/openmake/openmake_llm/commit/2d2049a9e25bef38c9d4c9c42c7b377b9306ccf9))


### 🐛 버그 수정

* **chat:** thinking 을 모델 capability 로 게이팅 — 미지원 모델 스트림 오분류 차단 ([cb98119](https://github.com/openmake/openmake_llm/commit/cb98119c05eb970cccdc52be5f6a7fc8c45aa78d))
* **chat:** thinking 을 모델 capability 로 게이팅 — 미지원 모델 스트림 오분류 차단 ([867009e](https://github.com/openmake/openmake_llm/commit/867009ed981c6ce4b70d97e1649894ae2772b0fe))
* **chat:** 구조화 답변 500 복구 — strict 스키마 재적용 + 길이 잘림 자동 회복 ([34f9a47](https://github.com/openmake/openmake_llm/commit/34f9a47816a13397992d18aeea5eff7ca05e6485))
* **chat:** 구조화 답변 500 수정 — 출력 잘림 + 교정 재시도의 system 위치 ([7115bc7](https://github.com/openmake/openmake_llm/commit/7115bc7355340f4b049a08e4850ca6f0668efc6f))
* **chat:** 구조화 출력이 길이 상한에 걸리면 스스로 줄여 재시도 ([f9f2f46](https://github.com/openmake/openmake_llm/commit/f9f2f46e0334d82b3a160908b7c1dd4d0034d4aa))
* **ci:** 파일 크기 가드 + iOS 코드젠 drift 해소 ([4e77e0f](https://github.com/openmake/openmake_llm/commit/4e77e0fcecc04a19e88fcbfe4ededdd7553634a5))
* **docs:** 도면의 provider 서술을 오늘 변경에 맞춤 ([cc44865](https://github.com/openmake/openmake_llm/commit/cc448650b5a0cb82baabea620cb54f9cca19ace4))
* **docs:** 도면의 provider 서술을 오늘 변경에 맞춤 ([e94627d](https://github.com/openmake/openmake_llm/commit/e94627de3b9246297b0a37d1390e4469015429cf))
* **llm:** reasoning_effort 를 LiteLLM 게이트웨이가 막던 문제 — 통과 힌트 동봉 ([b0b7092](https://github.com/openmake/openmake_llm/commit/b0b70925bd0d5aa95d89f8b1246a30ec3390ff2a))
* **llm:** reasoning_effort 를 LiteLLM 게이트웨이가 막던 문제 — 통과 힌트 동봉 ([12fb2f4](https://github.com/openmake/openmake_llm/commit/12fb2f40dc0876313d23daa0ddd3041b95b4cc8b))
* **llm:** repeat_penalty 가 전송되지 않던 매핑 버그 — vLLM 이름으로 정정 ([dbbb8fa](https://github.com/openmake/openmake_llm/commit/dbbb8faecdca3a6d75bb06025e213ea5f5e78740))
* **llm:** repeat_penalty 가 전송되지 않던 매핑 버그 — vLLM 이름으로 정정 ([be80303](https://github.com/openmake/openmake_llm/commit/be803039806b617590dabff2d5da48e85bfba45c))
* **schema:** 구조화 스키마를 OpenAI strict 규격으로 — 외부 모델이 필드를 빠뜨리던 원인 ([817b763](https://github.com/openmake/openmake_llm/commit/817b763a3eda3392ed9442ba9e103d27d1fff9c0))
* **schema:** 구조화 스키마를 OpenAI strict 규격으로 — 외부 모델이 필드를 빠뜨리던 원인 ([c8252e2](https://github.com/openmake/openmake_llm/commit/c8252e2bb1df4bdf364202b67f0a6229edd76b8a))
* **schema:** 구조화 스키마를 OpenAI strict 규격으로 — 외부 모델이 필드를 빠뜨리던 원인 ([63faae0](https://github.com/openmake/openmake_llm/commit/63faae0f1d3c41455f43da6368c70cccdf99475c))

## [1.32.1](https://github.com/openmake/openmake_llm/compare/v1.32.0...v1.32.1) (2026-08-23)


### 🐛 버그 수정

* **bridge:** 파일 kind FS 호출 async 전환 + 타임아웃 가드 ([c4e8906](https://github.com/openmake/openmake_llm/commit/c4e890624a874e4c51032a9c62c860ebed791122))
* **bridge:** 파일 kind FS 호출 async 전환 + 타임아웃 가드 — 블록 시 전 루트 연결 사망 해소 ([b24e36d](https://github.com/openmake/openmake_llm/commit/b24e36d6b027bcf38991143abf430f1209717c5f))

## [1.32.0](https://github.com/openmake/openmake_llm/compare/v1.31.1...v1.32.0) (2026-08-23)


### ✨ 기능

* **agent-task:** local 작업 생성 감사 기록 — OpenMake Code 축1 마감 ([#569](https://github.com/openmake/openmake_llm/issues/569)) ([5587b7a](https://github.com/openmake/openmake_llm/commit/5587b7a9d74723917999a3cfb2586ba1d3e36581))
* **bridge:** 브리지 디바이스 코어 단일화 — packages/local-bridge-core (축2 plan 1단계) ([#570](https://github.com/openmake/openmake_llm/issues/570)) ([fa8383a](https://github.com/openmake/openmake_llm/commit/fa8383a72b4d659b479253db32b3bb3dc98cfe50))
* **desktop-native:** SwiftUI 네이티브 컴패니언 1차 — 헬퍼 브리지 + 승인 다이얼로그 + 알림 딥링크 + native 업데이트 채널 ([de6e5f7](https://github.com/openmake/openmake_llm/commit/de6e5f77c81b8985a4ebf6ddc08c184f945987d8))
* **desktop-native:** SwiftUI 네이티브 컴패니언 1차 — 헬퍼 브리지·승인·알림·native 업데이트 채널 ([28c01a6](https://github.com/openmake/openmake_llm/commit/28c01a6547e1ce1f5bca499ef8d9026bd7827476))
* **desktop-native:** 다중 루트 연결 — 루트당 독립 브리지 연결(파생 deviceId) ([da6f78f](https://github.com/openmake/openmake_llm/commit/da6f78f77db80964c11fc723a450cf5d801d1d62))
* **desktop-native:** 다중 루트 연결 — 루트당 독립 브리지 연결(파생 deviceId) ([166028f](https://github.com/openmake/openmake_llm/commit/166028ffd9c548417b0ca201260235a14e503b78))
* **install:** 배포 제품화 마감 — update 서브커맨드 + 인스톨러 CI 게이트 2단 ([#573](https://github.com/openmake/openmake_llm/issues/573)) ([e2a79e0](https://github.com/openmake/openmake_llm/commit/e2a79e05f70a525b1dd58c39a553e567280442e9))
* **metrics:** 게이트 판정 관측 루프 — 라우팅 게이트 집계 + 주간 리포트 ([#564](https://github.com/openmake/openmake_llm/issues/564)) ([7a63b07](https://github.com/openmake/openmake_llm/commit/7a63b07dc7b40552acb3bcbeaacf95e932f59d89))
* **routing:** URL 단독 질의 LLM 라우팅 스킵 + 도메인 힌트 ([#567](https://github.com/openmake/openmake_llm/issues/567)) ([2ad8124](https://github.com/openmake/openmake_llm/commit/2ad81240c95ee59df5e93689cf2ab296957db578))
* **web:** 채팅 composer 첨부 버튼을 + 메뉴로 통합 — 파일 첨부/폴더 선택 ([5e62708](https://github.com/openmake/openmake_llm/commit/5e6270896e4f28ea3365392a42f73e9b24175f4b))
* **web:** 채팅 composer 첨부 버튼을 + 메뉴로 통합 — 파일 첨부/폴더 선택 ([f6e13c9](https://github.com/openmake/openmake_llm/commit/f6e13c9d114a4ea0fbc7c83fb5d0ea1bbbd613c5))


### 🐛 버그 수정

* **bridge:** untracked 하위 폴더 연결 시 worktree cwd ENOENT 해소 ([f365c90](https://github.com/openmake/openmake_llm/commit/f365c905e18ce890da41c372f1b71685a85cda4a))
* **bridge:** untracked 하위 폴더 연결 시 worktree cwd ENOENT 해소 ([7d5eb52](https://github.com/openmake/openmake_llm/commit/7d5eb52172872da8eaeb2daafb00de70b7a802e7))
* **scripts:** routing-effect 비교 스크립트 하드닝 — 상류 부재 경고·멱등·자기출력 제외 ([#571](https://github.com/openmake/openmake_llm/issues/571)) ([0bafda9](https://github.com/openmake/openmake_llm/commit/0bafda93e8ff1b8fe08a14579abc2111021507fb))


### ♻️ 리팩터링

* **api:** externalize hardcoded values per No-Hardcoding policy ([#563](https://github.com/openmake/openmake_llm/issues/563)) ([d5ffe63](https://github.com/openmake/openmake_llm/commit/d5ffe631864daecb14842d28b501e441446fd526))
* **api:** remove verified orphan files and dead code ([#561](https://github.com/openmake/openmake_llm/issues/561)) ([a8c774c](https://github.com/openmake/openmake_llm/commit/a8c774c6b3d614bc29582ac0f890141e9a8cd974))

## [1.31.1](https://github.com/openmake/openmake_llm/compare/v1.31.0...v1.31.1) (2026-08-21)


### ♻️ 리팩터링

* **chat:** external-provider 600줄 가드 분할 (594→353) ([#545](https://github.com/openmake/openmake_llm/issues/545)) ([db212b4](https://github.com/openmake/openmake_llm/commit/db212b4beef67562bbe44f6639ec0935330d365e))

## [1.31.0](https://github.com/openmake/openmake_llm/compare/v1.30.0...v1.31.0) (2026-08-21)


### ✨ 기능

* **ios:** 카메라 촬영·음성 입력 — 폰 기능 3단계 ([#557](https://github.com/openmake/openmake_llm/issues/557)) ([68d6200](https://github.com/openmake/openmake_llm/commit/68d6200e9380934b8dd22eaf7ce0ba8730f8d164))

## [1.30.0](https://github.com/openmake/openmake_llm/compare/v1.29.0...v1.30.0) (2026-08-21)


### ✨ 기능

* **ios:** 위치 컨텍스트(GPS) + 웹 로고 앱 아이콘 — 폰 기능 2단계 ([#555](https://github.com/openmake/openmake_llm/issues/555)) ([927ee6a](https://github.com/openmake/openmake_llm/commit/927ee6a5f027b7f5163afad874bc795f140bd211))

## [1.29.0](https://github.com/openmake/openmake_llm/compare/v1.28.0...v1.29.0) (2026-08-21)


### ✨ 기능

* **local-bridge:** 브리지 폴더 선택 프로토콜 — 웹에서 CLI 재시작 없이 실행 폴더 선택 ([#549](https://github.com/openmake/openmake_llm/issues/549)) ([d7c40df](https://github.com/openmake/openmake_llm/commit/d7c40dfa8cfd3121f2349265d7b48ad12cad776a))


### 🐛 버그 수정

* **local-bridge:** 로컬 실행기 준비 로그에 선택 폴더(folderRel) 기록 ([#551](https://github.com/openmake/openmake_llm/issues/551)) ([fd05e17](https://github.com/openmake/openmake_llm/commit/fd05e17f5e50ab32d175b32082c4b588528bd593))
* **web-search:** 검색 쿼리 길이 캡 — 장문 프롬프트의 provider 414 차단 ([#554](https://github.com/openmake/openmake_llm/issues/554)) ([e40291d](https://github.com/openmake/openmake_llm/commit/e40291d7328b9e11e6615c00926c245fe5ac9f49))

## [1.28.0](https://github.com/openmake/openmake_llm/compare/v1.27.0...v1.28.0) (2026-08-20)


### ✨ 기능

* **auth:** API key bridge/chat 스코프 하드닝 ([#547](https://github.com/openmake/openmake_llm/issues/547)) ([cc8a9bc](https://github.com/openmake/openmake_llm/commit/cc8a9bc56eaec9e8ae056f9e630ddb25b5a1c22d))

## [1.27.0](https://github.com/openmake/openmake_llm/compare/v1.26.0...v1.27.0) (2026-08-20)


### ✨ 기능

* **admin:** 에이전트 작업 워크플로우 관측 지표 4종 ([#540](https://github.com/openmake/openmake_llm/issues/540)) ([8e300b0](https://github.com/openmake/openmake_llm/commit/8e300b035b1dcafdc76e4540f6e92d565e720bdc))
* **agent-task:** OpenMake Code — 로컬 기반 CLI 에이전트 작업 ([#546](https://github.com/openmake/openmake_llm/issues/546)) ([8a7f0f8](https://github.com/openmake/openmake_llm/commit/8a7f0f84bbada9fcb158022c92a3e8f70640483d))


### 🐛 버그 수정

* **chat:** OpenAI 호환 클라이언트 system 메시지를 드롭 대신 맨 앞 system 에 병합 ([#543](https://github.com/openmake/openmake_llm/issues/543)) ([03b50c9](https://github.com/openmake/openmake_llm/commit/03b50c97fdac5fb5e6b148e371fd1a355caca89f))

## [1.26.0](https://github.com/openmake/openmake_llm/compare/v1.25.0...v1.26.0) (2026-08-19)


### ✨ 기능

* **agent-task:** 업로드 원본 보존 스윕 — 종료 후 N일 지난 원본 회수 ([#532](https://github.com/openmake/openmake_llm/issues/532)) ([8d5594b](https://github.com/openmake/openmake_llm/commit/8d5594ba3222e9f776aaec9fa986b73280fb0eb1))
* **auth:** iOS 축 2 — 모바일 인증 (refresh body 모드·OAuth exchange code) ([#514](https://github.com/openmake/openmake_llm/issues/514)) ([978c897](https://github.com/openmake/openmake_llm/commit/978c8975d44595917751f61e64b15d90af3d96e6))
* **chat,ios:** 모바일 답변 형식 힌트 + 긴 답변 섹션 접기 ([#520](https://github.com/openmake/openmake_llm/issues/520)) ([4589195](https://github.com/openmake/openmake_llm/commit/45891956d3d11a1bed2a5d647c85d218f1143abb))
* **chat:** PDF 첨부 vision 하이브리드 — 앞쪽 페이지 이미지 병행 주입 ([#533](https://github.com/openmake/openmake_llm/issues/533)) ([7b89f08](https://github.com/openmake/openmake_llm/commit/7b89f0813717c251bddd8a0a151d06aaaf22c066))
* **contracts:** iOS 축 1 — OpenAPI 계약 SoT·산출물·계약 테스트·CI drift 게이트 ([#512](https://github.com/openmake/openmake_llm/issues/512)) ([0ef22d8](https://github.com/openmake/openmake_llm/commit/0ef22d82051937a23b6833e725ae73ecbefbe136))
* **ios:** LUMEN 2차 백로그 — 에이전트·아티팩트·푸시·스킬 표시 ([#517](https://github.com/openmake/openmake_llm/issues/517)) ([46a8f90](https://github.com/openmake/openmake_llm/commit/46a8f90b87ac9a09a3ade689d8df1666f046b278))
* **ios:** 실기기 서명 팀 + DEBUG 시뮬레이터 스모크 훅 ([#516](https://github.com/openmake/openmake_llm/issues/516)) ([0fc8f64](https://github.com/openmake/openmake_llm/commit/0fc8f64797e4917faeac78ad26db0bcf51827167))
* **ios:** 축 3 — SwiftUI MVP 앱 (OpenMakeKit·채팅·OAuth·iOS CI) ([#515](https://github.com/openmake/openmake_llm/issues/515)) ([1c0e6ef](https://github.com/openmake/openmake_llm/commit/1c0e6efee0a6c75e6fe1ef83fa29ce456d0108d8))
* **ios:** 카카오 지도 블록을 네이티브 지도 카드로 렌더 ([#526](https://github.com/openmake/openmake_llm/issues/526)) ([b9e2f35](https://github.com/openmake/openmake_llm/commit/b9e2f3521dc315311cefd5817dcf48c01c8160bb))
* **ios:** 카카오 타일로 지도 렌더 (서버 임베드 + MapKit 폴백) ([#527](https://github.com/openmake/openmake_llm/issues/527)) ([524976c](https://github.com/openmake/openmake_llm/commit/524976cba68c5c21e5c09ed3d08e060567a12f12))
* **ios:** 표를 폰 화면용 카드로 구조화 ([#519](https://github.com/openmake/openmake_llm/issues/519)) ([fbf041d](https://github.com/openmake/openmake_llm/commit/fbf041d77830d1b39a1cda60e2f272e35005d04a))
* UI 없이 방치된 백엔드 기능 배선 + 자가개선 루프 입력 단절 수정 ([#523](https://github.com/openmake/openmake_llm/issues/523)) ([1a6813b](https://github.com/openmake/openmake_llm/commit/1a6813bbdd9ec65434fd467244f773e21441c6ac))
* **web:** 브랜드 마크 SVG 재드로잉 — 파비콘·로고 교체 ([#535](https://github.com/openmake/openmake_llm/issues/535)) ([fb11fc6](https://github.com/openmake/openmake_llm/commit/fb11fc690a421a0c7de419f68dbe5543a9cbf16d))
* **web:** 이력 카드 재배치 · 로컬 실행 시 저장소 UI 숨김 · build 자동 재시작 ([#537](https://github.com/openmake/openmake_llm/issues/537)) ([7084c6a](https://github.com/openmake/openmake_llm/commit/7084c6a69b946b0c0ff23baeb900a8f9dd255a6c))


### 🐛 버그 수정

* **agent-task:** 기본 max_turns 10 → 32 (기본값 실행의 상한 소진 실패 차단) ([#536](https://github.com/openmake/openmake_llm/issues/536)) ([524c5c2](https://github.com/openmake/openmake_llm/commit/524c5c246d04b71122171631a61a9b6f67794b8e))
* **agents:** 스킬 상시 주입 오염 — triggers 선언 스킬은 관련 턴에만 ([#522](https://github.com/openmake/openmake_llm/issues/522)) ([fa68ea1](https://github.com/openmake/openmake_llm/commit/fa68ea1b23377587d05c73b6bfdec025b0578517))
* **chat:** user MCP 도구 노출 cap 12 → 20 (예산이 실질 가드) ([#529](https://github.com/openmake/openmake_llm/issues/529)) ([d10ab67](https://github.com/openmake/openmake_llm/commit/d10ab67671804525f49164041b8620ac778b7f09))
* **ios,chat:** 아티팩트 placeholder 노출 + 파이프 없는 표 + 에이전트 작업 표시 ([#521](https://github.com/openmake/openmake_llm/issues/521)) ([ae5d9f4](https://github.com/openmake/openmake_llm/commit/ae5d9f4bc0460cf06b28026d6d32dea70141f227))
* **ios:** 이미지 응답 끊김 + 마크다운 블록 서식 ([#518](https://github.com/openmake/openmake_llm/issues/518)) ([d2bb59a](https://github.com/openmake/openmake_llm/commit/d2bb59a40b7ae5e9526f1cbcc700374c960259b6))
* **ios:** 카카오 지도 임베드를 /api/embed 로 이동 (외부 경로 404) ([#528](https://github.com/openmake/openmake_llm/issues/528)) ([c5a3ed1](https://github.com/openmake/openmake_llm/commit/c5a3ed1708ea1c46515e8bf64556714a8ff0c264))
* **mcp:** instance pid 미기록 — 헬스체크가 죽은 프로세스를 판별하지 못하던 문제 ([#524](https://github.com/openmake/openmake_llm/issues/524)) ([aa4ba2f](https://github.com/openmake/openmake_llm/commit/aa4ba2fce2582a0acb6a2cce70722e378639669d))
* **security:** SSRF allowlist 에 host:port 최소 권한 형태 추가 ([#525](https://github.com/openmake/openmake_llm/issues/525)) ([a63f5bd](https://github.com/openmake/openmake_llm/commit/a63f5bd45f15037f0fe6ba10cb21f9473ab8244a))
* **web:** iOS·PWA 아이콘 추가 + 마크 여백 축소 ([#539](https://github.com/openmake/openmake_llm/issues/539)) ([d721a3d](https://github.com/openmake/openmake_llm/commit/d721a3dd7c611c450f14351af9d18c344635d0fd))
* 모델 폴백 표기 정정 + PDF vision 해상도 상한 ([#538](https://github.com/openmake/openmake_llm/issues/538)) ([0b4c177](https://github.com/openmake/openmake_llm/commit/0b4c177f566e5fc0428ae5e5edd5b6447690d8c8))

## [1.25.0](https://github.com/openmake/openmake_llm/compare/v1.24.1...v1.25.0) (2026-08-16)


### ✨ 기능

* **extensions:** .zip 아카이브 소스 지원 — Phase 2 잔여 ([#506](https://github.com/openmake/openmake_llm/issues/506)) ([92a4eee](https://github.com/openmake/openmake_llm/commit/92a4eee08b12b37a2190a16c769a76bb972e8cf5))
* **extensions:** admin 큐레이션 카탈로그 — 등록/동기화/설치 + 설치 가능성 판정 + 탐색 UX(검색·번역) ([#507](https://github.com/openmake/openmake_llm/issues/507)) ([a4971a8](https://github.com/openmake/openmake_llm/commit/a4971a8f4c61e07184793d10fb82fee093296eda))
* **extensions:** marketplace.json 인덱스 지원 — Claude Code/Qwen 마켓플레이스 설치 ([#504](https://github.com/openmake/openmake_llm/issues/504)) ([423367d](https://github.com/openmake/openmake_llm/commit/423367d5a2b22e23d987757cf814e6bcae306dc3))
* **extensions:** Phase 2 — 버전/업데이트 확인 + 재설치 업데이트 ([#501](https://github.com/openmake/openmake_llm/issues/501)) ([adac69e](https://github.com/openmake/openmake_llm/commit/adac69e1346e02ca749f443b75bb84077830f0e9))
* **extensions:** Phase 3 — 워크스페이스 공유/갤러리 ([#502](https://github.com/openmake/openmake_llm/issues/502)) ([c9ee9c8](https://github.com/openmake/openmake_llm/commit/c9ee9c80636eaebe14f639c6b70d4e7714d49517))
* **extensions:** 확장 번들 설치 레이어 (Agent Plugins v1 호환) Phase 1 ([#499](https://github.com/openmake/openmake_llm/issues/499)) ([bfe6188](https://github.com/openmake/openmake_llm/commit/bfe6188a6ce80358fd9fcc5357a01b9c6e9a44d5))
* **skills:** git-ingest 시 skill_manifests 동시 생성 — manifest 경로 근본 개선 ([#511](https://github.com/openmake/openmake_llm/issues/511)) ([f01d943](https://github.com/openmake/openmake_llm/commit/f01d9434ce8d05b97ddc62003df2b6dce00af247))
* **web:** Settings 확장 관리 탭 — 설치 목록/구성요소 상태/번들 제거 ([#500](https://github.com/openmake/openmake_llm/issues/500)) ([5836f21](https://github.com/openmake/openmake_llm/commit/5836f21803510c9a4ff51e9af7af89ab8cb93136))


### 🐛 버그 수정

* **agent-task:** 산출물 검증 프로브 파일(.verify_*) 검사 후 정리 ([#498](https://github.com/openmake/openmake_llm/issues/498)) ([545bff5](https://github.com/openmake/openmake_llm/commit/545bff54846f381811cf07cf08ef5ed3774c9f4c))
* **extensions:** 거대 repo 스킬 설치 실패 — 위임 GitIngestService tree 상한 주입 ([#508](https://github.com/openmake/openmake_llm/issues/508)) ([4eb97c7](https://github.com/openmake/openmake_llm/commit/4eb97c79b54ff7457ca3526dfefd2a4618aed2db))
* **extensions:** 채팅 설치 UX — 의도 프리필터 강제 포함 + 마켓플레이스 오호출 자가 교정 ([#505](https://github.com/openmake/openmake_llm/issues/505)) ([1176c42](https://github.com/openmake/openmake_llm/commit/1176c426315e4bb49534aa11eeae339862ef6cc2))
* **skills:** 확장 설치 스킬 채팅 노출 4결함 — userId 전파·general 통과·manifest union ([#510](https://github.com/openmake/openmake_llm/issues/510)) ([9439a27](https://github.com/openmake/openmake_llm/commit/9439a27cf95d5e2062f6e8284bd6d1e22918c89e))
* **web:** composer 한글 IME Enter 이중 제출 가드 ([#496](https://github.com/openmake/openmake_llm/issues/496)) ([b1ad493](https://github.com/openmake/openmake_llm/commit/b1ad493452cdb899a2dfac39bea554d1685b9766))

## [1.24.1](https://github.com/openmake/openmake_llm/compare/v1.24.0...v1.24.1) (2026-08-15)


### 🐛 버그 수정

* **agent-task:** goal judge false negative 완화 — 도구 결과 증거 제공 + 계획 0완료 오용 차단 ([#494](https://github.com/openmake/openmake_llm/issues/494)) ([2dab411](https://github.com/openmake/openmake_llm/commit/2dab41125d39d01d841f3f19701ac2570a42944d))
* **chat:** 수집 목록 밖 죽은 인용 마커 결정적 제거 + done 시 화면 정리 ([#490](https://github.com/openmake/openmake_llm/issues/490)) ([542a514](https://github.com/openmake/openmake_llm/commit/542a514406dcd7fe3a0db587140c0bf1d73ea0b9))
* **chat:** 웹검색 인용 지시에 실존 출처 번호만 인용 제약 추가 (7개 언어) ([#489](https://github.com/openmake/openmake_llm/issues/489)) ([01e2569](https://github.com/openmake/openmake_llm/commit/01e2569febc283aefc9d422b328df9d51f1d57dc))
* **web,auth:** 만료-purge 된 액세스 토큰의 세션 자동 복원 — 마운트 시 refresh 선시도 ([#495](https://github.com/openmake/openmake_llm/issues/495)) ([84eaa8f](https://github.com/openmake/openmake_llm/commit/84eaa8f2e8b14c33922dc76e64259a294cc04773))
* 세션 refresh CSRF 403 원복 해소·데스크톱 exec PATH 보강(v1.8.1)·OpenWork형 사이드바 ([#493](https://github.com/openmake/openmake_llm/issues/493)) ([5943750](https://github.com/openmake/openmake_llm/commit/5943750ce68d294a7e51d36182e02aaa2e2005cd))
* 코드리뷰([#484](https://github.com/openmake/openmake_llm/issues/484) 배치) 후속 9건 수정 — OAuth 계정 바인딩 보안·검색 출처/쿼터 보강 ([#486](https://github.com/openmake/openmake_llm/issues/486)) ([6be4ca8](https://github.com/openmake/openmake_llm/commit/6be4ca889b823fc835675d3edd4eecc156d6c1eb))

## [1.24.0](https://github.com/openmake/openmake_llm/compare/v1.23.0...v1.24.0) (2026-08-14)


### ✨ 기능

* **admin:** 운영 설정 DB 이관(system_settings) + 관리자 시스템 설정 UI ([#473](https://github.com/openmake/openmake_llm/issues/473)) ([34e497d](https://github.com/openmake/openmake_llm/commit/34e497d60dfed720bb05a06baa6e8265d019af27))
* **agent-task:** 완료 판정 관문 단일화 + 판정 관측 영속(091) ([#467](https://github.com/openmake/openmake_llm/issues/467)) ([eec29e0](https://github.com/openmake/openmake_llm/commit/eec29e0977f2d4b25ba2ce01059ba6d5eedbc832))
* **chat:** 계획수립·병렬위임 의도 프리필터 — create_plan 노출 개통 + spawn 가이드 주입 ([7848246](https://github.com/openmake/openmake_llm/commit/7848246b5d3e3fccd846a3fe26c8d92d37a50cdd))
* **chat:** 발표자료 디자인 워크플로우 — OD 아티팩트 결정적 에코 + 발표 의도 위임 예외 ([#475](https://github.com/openmake/openmake_llm/issues/475)) ([f3c72d9](https://github.com/openmake/openmake_llm/commit/f3c72d90bac0fa994ac1d90190342f4f7df57992))
* **chat:** 이미지 생성 병렬화 + 스킬 required 도구 distractor 억제 면제 ([#476](https://github.com/openmake/openmake_llm/issues/476)) ([34b4ba2](https://github.com/openmake/openmake_llm/commit/34b4ba29d7261aa408d4dd427b6423892589d0d4))
* **install:** curl 원라이너 부트스트랩 + 마이그레이션 순서 수정 + uninstall.sh ([#479](https://github.com/openmake/openmake_llm/issues/479)) ([f82409d](https://github.com/openmake/openmake_llm/commit/f82409d8953498165f1b04444ee3627d8fb4fb05))
* **install:** OS 판정 선행 + Windows→WSL2 안내·순정 환경 폴백 보강 ([99d43e9](https://github.com/openmake/openmake_llm/commit/99d43e91c4d24794e2176556d25976645bbcfec4))
* **local-bridge:** 로컬 실행기 worktree 격리 + 변경분 diff 캡처 ([#469](https://github.com/openmake/openmake_llm/issues/469)) ([630bedb](https://github.com/openmake/openmake_llm/commit/630bedbc58c46d1418d120e550f42168aa01856d))
* **local-bridge:** 셸 명령 작업 단위 일괄 승인 + 레포 .git 샌드박스 쓰기 허용 ([#471](https://github.com/openmake/openmake_llm/issues/471)) ([e10710b](https://github.com/openmake/openmake_llm/commit/e10710ba15f6316235ac6826cb6ec446700c0ca2))
* **oauth:** ChatGPT OAuth 연결 직후 fail-open 자동 검증 ([#472](https://github.com/openmake/openmake_llm/issues/472)) ([79a9fda](https://github.com/openmake/openmake_llm/commit/79a9fda9094af03d158c470bebb1067f9d1587dc))
* **setup:** 부팅 시크릿 자동 생성 + 첫 실행 셋업 마법사 ([#474](https://github.com/openmake/openmake_llm/issues/474)) ([e3358e7](https://github.com/openmake/openmake_llm/commit/e3358e77cffb1c3e8ec4e72153e04bd31d13f36d))
* **task-sandbox:** 실측 기반 python 패키지 베이킹 — pandas·pdfplumber·olefile·requests ([c9bab87](https://github.com/openmake/openmake_llm/commit/c9bab872231018a2c4eb40af0b43138ffc66dcb3))
* **web:** GA4 방문자 분석 계측 — user_id 식별 + 행동 이벤트 4종, 랜딩 page_view 유실 수정 ([e10fb0e](https://github.com/openmake/openmake_llm/commit/e10fb0ef0721a5d3274e54c3c05f9c90cc71b01d))
* 미머지 로컬 배치 일괄 반영 — curl 부트스트랩·검색 provider 보강·admin 키 통합 외 수정 5건 ([#484](https://github.com/openmake/openmake_llm/issues/484)) ([48d3142](https://github.com/openmake/openmake_llm/commit/48d3142c8ce8a8210bfe4dd63141bf0a601f5740))


### 🐛 버그 수정

* **chat:** 이미지 생성 소요시간을 루프 wall-clock 예산에서 공제 ([#477](https://github.com/openmake/openmake_llm/issues/477)) ([d2786e2](https://github.com/openmake/openmake_llm/commit/d2786e23cdebaf526667b56a9f7e198717e6fc54))
* **install:** 포트 충돌 자동 회피 + 외부 접속 확인 프롬프트 ([#480](https://github.com/openmake/openmake_llm/issues/480)) ([4cefc5f](https://github.com/openmake/openmake_llm/commit/4cefc5fae7b4811fbc10ae80544ffebee2dbf948))
* **local-bridge:** worktree diff 기준점을 생성 시점 커밋으로 고정 ([#470](https://github.com/openmake/openmake_llm/issues/470)) ([8afe78b](https://github.com/openmake/openmake_llm/commit/8afe78bda95da0ef8ef5a68f8fe20e5d9af50dd1))
* **ops:** port_listening 의 조기 return 이 폴백 체인을 끊던 버그 수정 ([#483](https://github.com/openmake/openmake_llm/issues/483)) ([4495bd4](https://github.com/openmake/openmake_llm/commit/4495bd429f5bee9a1729355bebecbf6271245c0b))
* **web:** WS 직접 연결 포트 하드코딩 제거 — 포트 이동 시 연결 끊김 수정 ([#481](https://github.com/openmake/openmake_llm/issues/481)) ([81e6255](https://github.com/openmake/openmake_llm/commit/81e6255e651601ff101ada70ce987ac6f1fa9d4e))

## [1.23.0](https://github.com/openmake/openmake_llm/compare/v1.22.2...v1.23.0) (2026-08-09)


### ✨ 기능

* **admin:** history·딥리서치에도 전체 사용자 보기 토글 — 시스템 모니터링 ([47b14e7](https://github.com/openmake/openmake_llm/commit/47b14e7ce6161d6d2ec0e908826373b2a2f114aa))
* **admin:** 전체 대화 조회 서버 페이지네이션 — 상한 없이 전 대화 열람 ([abd30a7](https://github.com/openmake/openmake_llm/commit/abd30a7c536cc1dfd3175c42abb4b0de24812e5f))
* **agent-task:** admin 전체 사용자 작업 보기 토글 + 소유자 뱃지 ([5b79f7d](https://github.com/openmake/openmake_llm/commit/5b79f7da8776fc8eed65fe69caaf6955a69da218))
* **agent-task:** 실패·취소 작업 재시도(처음부터) 지원 ([9872b46](https://github.com/openmake/openmake_llm/commit/9872b464173f5b25456e152f2f8943b82e9424ed))
* **chat:** 메시지 복사·재생성 버튼 추가 ([1584bd9](https://github.com/openmake/openmake_llm/commit/1584bd9bb502c8570568b79cb0e5701717c6a925))
* **history:** 대화 본문 검색(?q=) — 제목+메시지 ILIKE, 매칭 발췌 표시 ([4c90a33](https://github.com/openmake/openmake_llm/commit/4c90a33d7b027852164b5a9c1efed676f7c9060d))
* **model-roles:** 배정 변경 감사 로그 추가 (previous 포함) ([8a2bdea](https://github.com/openmake/openmake_llm/commit/8a2bdea407c94e02d743c45efa7d4a55f35bae27))
* **model-roles:** 배정 변경 감사 로그 추가 (previous 포함) ([dce28b2](https://github.com/openmake/openmake_llm/commit/dce28b2e2a75fcbf56a0585cfdf3ea0a03fec80b))
* **usage:** 비용 환산에 집계 시작일(coverage) 명시 ([80b1aab](https://github.com/openmake/openmake_llm/commit/80b1aab419dd229443dfd7fbf895a6f100e62d9e))
* **usage:** 비용 환산에 집계 시작일(coverage) 명시 ([2c5579f](https://github.com/openmake/openmake_llm/commit/2c5579f53fb82ec397ab6f05773251660a52ba71))
* **usage:** 토큰 사용량 가상 비용 환산 — 일/월/년 ([2e9e35c](https://github.com/openmake/openmake_llm/commit/2e9e35c4dba3c921e0d23b659c4f205c32ac40af))
* **usage:** 토큰 사용량 가상 비용 환산 — 일/월/년 (실제 과금 아님) ([4d4dd14](https://github.com/openmake/openmake_llm/commit/4d4dd145716f88d88d847fbae854611ed2fdd31e))
* **web-search:** 네이버 검색 NAVER API HUB 듀얼 경로 + 무료 한도 가드 ([e3040e6](https://github.com/openmake/openmake_llm/commit/e3040e6c05b0f9087f8a0b14313ba741b3950d97))
* **web-search:** 네이버 검색 NAVER API HUB 듀얼 경로 + 일일 무료 한도 가드 ([4b57493](https://github.com/openmake/openmake_llm/commit/4b57493a61f6b8e2129cded457bc48d319d573ce))
* 사용자 만족도 개선 배치 — 메시지 재생성·작업 재시도·본문 검색 + 잔재 정리 ([4a731bc](https://github.com/openmake/openmake_llm/commit/4a731bc5e133ae755ef83e8b4bd6828238dda1f1))


### 🐛 버그 수정

* **chat:** 게스트 히스토리 즉시 반영 + 관리자 전체 대화 서버 페이지네이션 ([68e727a](https://github.com/openmake/openmake_llm/commit/68e727abb0155487c6397ee445c77e56bbf87008))
* **model-roles:** 배정 감사 previous 를 쓰기와 원자적으로 캡처 ([756becc](https://github.com/openmake/openmake_llm/commit/756beccb40b9c086862d9574e8a040e2d373f84e))
* **pricing:** 가상 비용 기본 단가를 Qwen3.8-Max 공시가로 교체 ([3896dd9](https://github.com/openmake/openmake_llm/commit/3896dd9e093cb74c7ee80fe8eca250641678273f))
* **web:** HTML 응답에 HSTS 추가 + X-Powered-By 제거 ([38a235f](https://github.com/openmake/openmake_llm/commit/38a235f00c6a68777b1bedf722dd22d1ffd375df))
* **web:** 채팅 스트림 종료 시 대화 목록 캐시 무효화 — 게스트 히스토리 즉시 반영 ([e54c587](https://github.com/openmake/openmake_llm/commit/e54c587cd54ac6c91ce1fcb2464c2369ce83d574))
* 모델 역할 배정 감사 원자성 + HTML HSTS/X-Powered-By 하드닝 ([d433490](https://github.com/openmake/openmake_llm/commit/d43349038def7f231538fd662ad9d53637edb46b))


### ♻️ 리팩터링

* **agent-task:** 라우트 헬퍼 분리 — 600줄 CI 가드 준수 ([04b4bb4](https://github.com/openmake/openmake_llm/commit/04b4bb40c5c16db56c94761b79076d1b734021ab))

## [1.22.2](https://github.com/openmake/openmake_llm/compare/v1.22.1...v1.22.2) (2026-08-08)


### 🐛 버그 수정

* **agent-task:** 600줄 가드 준수 — maxTurns 결정 로직을 task-inputs 로 이동 ([5fb5d3a](https://github.com/openmake/openmake_llm/commit/5fb5d3a3554f43b78db8e8622f0c9b474b3af09d))
* **agent-task:** 대형 PDF 워크플로우 3중 결함 — 한글 파일명·턴 예산·승인 대기 가시성 ([8d4be98](https://github.com/openmake/openmake_llm/commit/8d4be98e7ddc4f5bcf4a523bc76298a3e9e1d783))
* **agent-task:** 대형 PDF 워크플로우 3중 결함 — 한글 파일명·턴 예산·승인 대기 가시성 ([aea8bd4](https://github.com/openmake/openmake_llm/commit/aea8bd4e1f1ca4d2a312da0347a396cdc1f0d334))
* **agent-task:** 추출 실패 문서도 턴 예산 상향 대상에 포함 ([ac0afff](https://github.com/openmake/openmake_llm/commit/ac0afff778746bddc4ddbb15748c91c605acfb08))
* **agent-task:** 추출 실패 문서도 턴 예산 상향 대상에 포함 ([9d12e7d](https://github.com/openmake/openmake_llm/commit/9d12e7d5066fa0c513f6cf27dcc123ec883038cb))

## [1.22.1](https://github.com/openmake/openmake_llm/compare/v1.22.0...v1.22.1) (2026-08-07)


### 🐛 버그 수정

* **live-check:** G3 task 도구 계측 사각 + 작업 아티팩트 버전조회 404 소음 제거 ([31ae430](https://github.com/openmake/openmake_llm/commit/31ae43023ec25ff253a9cf237b49b3c5cd16d3d4))
* **live-check:** G3 task 도구 계측 사각 + 작업 아티팩트 버전조회 404 소음 제거 ([4702f0e](https://github.com/openmake/openmake_llm/commit/4702f0efa7facbaa0b4dd1bc33294a1f72097dc7))

## [1.22.0](https://github.com/openmake/openmake_llm/compare/v1.21.0...v1.22.0) (2026-08-07)


### ✨ 기능

* **admin:** 관리자 전용 전체 대화 조회 화면 분리 ([a01ff44](https://github.com/openmake/openmake_llm/commit/a01ff44ec21108ce3676123544df94a093138262))
* **admin:** 관리자 전용 전체 대화 조회 화면 분리 ([28e2ab5](https://github.com/openmake/openmake_llm/commit/28e2ab508d8e54979b9d8bfa805ad60a99ff991d))
* **agent-task:** 실행 스텝→플랜 노드 귀속 계측 (Execution Graph 증분 2) ([a72280f](https://github.com/openmake/openmake_llm/commit/a72280f240d4f1316f30096208ecb0dec99bfeba))
* **agent-task:** 실행 스텝을 플랜 노드에 귀속 — plan_step_index 계측 (Execution Graph 증분 2) ([ad42acc](https://github.com/openmake/openmake_llm/commit/ad42accd07d2d55ebbc95dc028440575706f0e38))
* **agent-task:** 플랜 자동 진행 — 마킹 공백 결정적 승격 (Execution Graph 증분 3) ([58a37c6](https://github.com/openmake/openmake_llm/commit/58a37c6165ef505795b44b023def6d97ce5c81e4))
* **agent-task:** 플랜 자동 진행 — 완료/차단 후 다음 단계 결정적 in_progress 승격 (증분 3) ([e6d2d96](https://github.com/openmake/openmake_llm/commit/e6d2d962de69da5bfced73c4b17dfdd710763aab))
* **cli:** CLI 채팅 히스토리 저장 + MCP 샌드박스 대화 데드코드 정리 ([accd7ca](https://github.com/openmake/openmake_llm/commit/accd7ca8a6287dafe7bbc2afe8546d7f5d861aca))
* **cli:** CLI 채팅 히스토리 저장 + MCP 샌드박스 대화 데드코드 정리 ([c400ada](https://github.com/openmake/openmake_llm/commit/c400adaebd673a81ec49b96ac5e6df6d5075ae8c))
* **history:** 히스토리 커버리지 확장 — structured 저장·관리자 작업/리서치 탭·OpenAI 호환 세션 연속성 ([9d4f297](https://github.com/openmake/openmake_llm/commit/9d4f297beff796469d4362b4e49ec7cb77f15b59))
* **history:** 히스토리 커버리지 확장 — structured 저장·관리자 작업/리서치 탭·OpenAI 호환 세션 연속성 ([08ff479](https://github.com/openmake/openmake_llm/commit/08ff479f0833fdaffedb33059fc610070b5cf2ec))
* **install:** Linux/macOS 원샷 설치 스크립트 (installer 브랜치 부활 rebase) ([51c134e](https://github.com/openmake/openmake_llm/commit/51c134e0beb0e0f873d1e446d30e8f7933407122))
* **install:** Linux/macOS 원샷 설치 스크립트 + 신규 클론 부팅 차단 버그 수정 ([644f880](https://github.com/openmake/openmake_llm/commit/644f88010ec36faf50ab7f42e185f81f37c4e085))
* **metrics:** 도구 결과 절단 셰도우 계측 (G3, measure-first) ([0c01c56](https://github.com/openmake/openmake_llm/commit/0c01c5615b3285bee1a4a29be5c3542df02c4722))
* **metrics:** 도구 결과 절단 셰도우 계측 (G3, measure-first) ([c82408e](https://github.com/openmake/openmake_llm/commit/c82408e05583312bda003d1b904a2244cab8ac75))
* **pdf:** opendataloader 2.5.0 업그레이드 + task 샌드박스 다국어 분석·산출 베이킹 ([c7b9f34](https://github.com/openmake/openmake_llm/commit/c7b9f3430d4e546ff81ba021fa31c25bb7bf152d))
* **pdf:** opendataloader 2.5.0 업그레이드 + task 샌드박스 다국어 분석·산출 베이킹 ([d60bf40](https://github.com/openmake/openmake_llm/commit/d60bf40bab2139fdd528c16f18aaa565bfcc8ed3))
* **web-search:** web_search 도구 결과에 검색 소스 라벨 표시 ([e6aa914](https://github.com/openmake/openmake_llm/commit/e6aa914bb71c94d4f8b540f58626b164dba9f53c))
* **web-search:** web_search 도구 결과에 검색 소스 라벨 표시 ([eedc5c9](https://github.com/openmake/openmake_llm/commit/eedc5c95c902764a2a32b681868a8fbba3a14f5e))
* **web:** 게스트 채팅 첫 화면에 다국어 응답 안내 ([102e128](https://github.com/openmake/openmake_llm/commit/102e128171a69cc9bf9ecd7c102ae0e47961a839))
* **web:** 게스트 채팅 첫 화면에 다국어 응답 안내 추가 ([ab8e14d](https://github.com/openmake/openmake_llm/commit/ab8e14d312b01d3bb5a155d64e1790a8102737a2))
* **web:** 스크랩 캐시(G1)·URL 정규화(G4)·외부 콘텐츠 경계 가드(G2) ([a96db79](https://github.com/openmake/openmake_llm/commit/a96db794789530ddadb2e28c7cf07bbe89422ec5))
* **web:** 스크랩 캐시(G1)·URL 정규화(G4)·외부 콘텐츠 경계 가드(G2) ([696e209](https://github.com/openmake/openmake_llm/commit/696e209ee3de735b42f10473d7e69a38fce23295))
* **web:** 작업 상세 스텝에 플랜 노드 뱃지 (plan_step_index 가시화) ([b98efb6](https://github.com/openmake/openmake_llm/commit/b98efb656ecdf194e2b7dc177f6fb5ad40f60e69))
* **web:** 작업 상세 스텝에 플랜 노드 뱃지 표시 (plan_step_index 가시화) ([88bd2c8](https://github.com/openmake/openmake_llm/commit/88bd2c801c4bc39406213a6342c53c522c7c7442))
* **web:** 채팅 입력창 클립보드 붙여넣기 첨부 (⌘V/Ctrl+V) ([f62608d](https://github.com/openmake/openmake_llm/commit/f62608d72807535c32d4846ec12b06c4926a283b))


### 🐛 버그 수정

* **agent-task:** 샌드박스 도구 오류 5대 원인 해소 — 안내·관용화·오류 관측 ([5cf6f7d](https://github.com/openmake/openmake_llm/commit/5cf6f7d4eed9349b27c0408714cb15ec27120733))
* **agent-task:** 샌드박스 도구 오류 5대 원인 해소 — 안내·관용화·오류 관측 ([6a019d1](https://github.com/openmake/openmake_llm/commit/6a019d182617759e336230c5059350d30065094d))
* **install:** 실제 신규 설치 검증 — 마이그레이션 011 실패·포트/compose 이슈 수정 ([545fde0](https://github.com/openmake/openmake_llm/commit/545fde0bae7de5aae9ebc22afd6f3f96d1fe44e2))
* **mcp:** mcp-python-repl 에 mcp&lt;2 제약 — mcp 2.x fastmcp 제거로 기동 실패 회피 ([9b0e08a](https://github.com/openmake/openmake_llm/commit/9b0e08ac5921f5ffbed5ff5e4ee7cdc9ed4b396b))
* **mcp:** mcp-python-repl 에 mcp&lt;2 제약 — mcp 2.x fastmcp 제거로 기동 실패 회피 ([33d3e91](https://github.com/openmake/openmake_llm/commit/33d3e912dd794425b4c7092e817d2995d71d02f6))
* **web-search:** 소스 라벨 비도메인 식별자(searxng) 정규화 ([ffd5ec3](https://github.com/openmake/openmake_llm/commit/ffd5ec34bdd8d40158a24bce2f752bd2e0e42e4c))
* **web-search:** 소스 라벨 비도메인 식별자(searxng) 정규화 ([68a9cf4](https://github.com/openmake/openmake_llm/commit/68a9cf4a444f39db679d9a06d535845e8b01619a))


### ♻️ 리팩터링

* **data:** addAgentTaskStep 래퍼 파라미터 타입을 repository 참조로 (파일 크기 가드) ([eca38d1](https://github.com/openmake/openmake_llm/commit/eca38d1f88ac640befd2b4c40507e7eef1c7800e))

## [1.21.0](https://github.com/openmake/openmake_llm/compare/v1.20.0...v1.21.0) (2026-08-05)


### ✨ 기능

* **agent-task:** Execution Graph 증분 1 — 스텝 도구의도 영속 + 턴 재시도 + HITL 무응답 강등 ([bbc78ec](https://github.com/openmake/openmake_llm/commit/bbc78ecaf111e1fbdf508ffeea3070ac87a1c4d1))
* **agent-task:** HITL 무응답 강등 — 승인 timeout 연속 시 승인 필요 도구 제거 후 마무리 유도 ([34d10a8](https://github.com/openmake/openmake_llm/commit/34d10a814cc4804ce1e5a2bb322e702b3861ca14))
* **agent-task:** 턴 LLM 호출 일시적 오류 지수 백오프 재시도 (노드 retry 정책 1단계) ([8b45df6](https://github.com/openmake/openmake_llm/commit/8b45df60282c758e44d68891d4bba46196675190))
* **agent-task:** 턴 도구 호출 의도를 스텝 tool_name 으로 영속화 ([150127a](https://github.com/openmake/openmake_llm/commit/150127a4a3624948f4ec8e4290d7c28c13fc9f7b))
* **web:** 히스토리 최근대화에 에이전트 작업 항목 통합 ([d74fabc](https://github.com/openmake/openmake_llm/commit/d74fabcc3234e9dffd89c3f4e61ef2c66cf4216b))
* **web:** 히스토리 최근대화에 에이전트 작업 항목 통합 (B 방식 — read-only 조합) ([f3a08fb](https://github.com/openmake/openmake_llm/commit/f3a08fb15c066f545f3c944281ab9eb2cf2989d5))


### ♻️ 리팩터링

* **agent-task:** 턴 자원 가드를 turn-gate 모듈로 분리 (파일 크기 가드) ([e6bf66b](https://github.com/openmake/openmake_llm/commit/e6bf66b69fc7ad32f941cf78786fab4fa7cf13d8))

## [1.20.0](https://github.com/openmake/openmake_llm/compare/v1.19.0...v1.20.0) (2026-08-03)


### ✨ 기능

* **agent-task:** 청크 업로드 — Cloudflare 요청당 100MB 상한 우회 ([f77e48e](https://github.com/openmake/openmake_llm/commit/f77e48e749099f410045687b680a0e8c094e1f59))
* **agent-task:** 청크 업로드 — Cloudflare 요청당 100MB 상한 우회 ([ef3b154](https://github.com/openmake/openmake_llm/commit/ef3b1540ea30538fb2b29f01922f51567e2db95a))
* **chat:** 응답 신뢰성·관측 개선 — 툴콜 누수·언어 혼입·토론 근거·TTFT 분해 ([83ade02](https://github.com/openmake/openmake_llm/commit/83ade02c89074b7ed7eb5b936aa286fb66fcac60))
* **chat:** 응답 신뢰성·관측 개선 — 툴콜 누수·언어 혼입·토론 근거·TTFT 분해 ([3b78bf7](https://github.com/openmake/openmake_llm/commit/3b78bf737e5c04be18c741bf9d7e1a684383fa6a))
* **observability:** 에이전트 작업 비용 집계 + 마무리 턴 발동 관측 ([e3757e7](https://github.com/openmake/openmake_llm/commit/e3757e70cba338b2dfb30118e730c8bacc89b272))
* **ocr:** 스캔 PDF 처리 — 샌드박스 OCR 도구 + 네이티브 추출 폴백 ([25cab92](https://github.com/openmake/openmake_llm/commit/25cab925d5e9203f734a8ec275c474a6f1fb7732))
* **ocr:** 스캔 PDF 처리 2축 — 샌드박스 OCR 도구 + 네이티브 추출 폴백 ([8629454](https://github.com/openmake/openmake_llm/commit/8629454f401d4a8daaf2316cb40ce67cdb930b6d))
* **security:** SSRF IPv6 대역 보강 + agent-tasks 전용 리미터 + 뷰어 서명키 fail-closed ([169838c](https://github.com/openmake/openmake_llm/commit/169838c2a0f9f50b8b297bc7c642575bfa61c1e7))
* **web/api:** 외부 키 검증·사용량 UI + OAuth 경로 일반화 + 죽은 엔드포인트 제거 ([ab13e22](https://github.com/openmake/openmake_llm/commit/ab13e226a326900f6bd78e052d285be00647b994))
* **web:** GA4 이중 측정 ID 전송 — 데모 전용 + 홈페이지 교차 도메인 통합 ([bf15bc8](https://github.com/openmake/openmake_llm/commit/bf15bc8ed479b58e9a1cb7fa92915c959c6aa725))
* **web:** 라우트 에러 바운더리·404 폴백 추가 ([31301ae](https://github.com/openmake/openmake_llm/commit/31301aecbe6addb0355084612185c318e85d5390))
* **web:** 백엔드 기능 미반영 3건 — 작업 실패 사유·리서치 삭제·모드 안내 ([5c867b7](https://github.com/openmake/openmake_llm/commit/5c867b719a98eaf1338418c1b09892314e51f616))


### 🐛 버그 수정

* **agent-task:** goal 길이 상한 2,000 → 20,000자 (config 외부화) ([e6b9744](https://github.com/openmake/openmake_llm/commit/e6b9744ff1d67398b7f895c7d8d23ee597a55a49))
* **agent-task:** goal 에 코드 블록·제네릭 허용 (allowHtmlLikeContent) ([2d16463](https://github.com/openmake/openmake_llm/commit/2d1646390158f9272bcc95ec2c2f33e323c722d8))
* **agent-task:** 자원 상한 도달 시 마무리 턴 강제 — 산출물 절단 차단 ([3408727](https://github.com/openmake/openmake_llm/commit/3408727d62058dada637435468f8a7c1f4bf0300))
* **agent-task:** 턴 상한 소진을 completed 로 오표시하던 문제 — failed + 재개 가능 ([a835bbc](https://github.com/openmake/openmake_llm/commit/a835bbc864b09615ef6d1d91d77f116a25be0bd8))
* **agents:** manifest 스킬 주입 시 스킬 이름 유실 — onSkillsActivated 미호출 수정 ([7182230](https://github.com/openmake/openmake_llm/commit/718223020b66b0c0bea4e4bd22353b4a34be3d4f))
* **chat:** 비스트리밍 이미지 누락·부분 응답 유실·특수모드 후처리 비대칭 수정 ([d9f049c](https://github.com/openmake/openmake_llm/commit/d9f049c1c23485205dc6250ee777cf2b4b5c3d99))
* **config:** RL_CHUNK_UPLOAD 을 windowMs 불변식 레지스트리에 등록 ([b7393bc](https://github.com/openmake/openmake_llm/commit/b7393bc225d3822e12f89f3923ac3385c7f3a474))
* **sandbox:** 컨테이너 절대경로(/workspace/...)를 탈출로 오판하던 문제 ([7a5846f](https://github.com/openmake/openmake_llm/commit/7a5846fca311cb1f2bf5b573f2a876a1e97b258a))
* **test:** agent-resolver 테스트를 env 임계값에서 분리 ([7bd1d36](https://github.com/openmake/openmake_llm/commit/7bd1d3609c053547cd5a5324c31fca63da7c5c10))
* **web:** WS 계약 갭 해소 — 토큰 갱신·배포 감지·리소스 카드·에러 처리 ([09b6f31](https://github.com/openmake/openmake_llm/commit/09b6f31e51e543a8c8c5e9219aed2f612a0fdbac))
* **web:** 백엔드↔프론트 정합 점검 후속 — WS 계약 갭·미반영 기능·백엔드 정리 ([a61423c](https://github.com/openmake/openmake_llm/commit/a61423c8f19a82c15dd733b98141acd919305183))


### ♻️ 리팩터링

* **agent-task:** AgentTaskService 600줄 가드 분할 (641→599) + 마무리 턴 도구 차단 ([61bf8aa](https://github.com/openmake/openmake_llm/commit/61bf8aa81c29a7bcfd9e6c96bb06759fbccea274))
* **chat:** external-provider 600줄 가드 분할 (683→554) ([6d98078](https://github.com/openmake/openmake_llm/commit/6d9807816efaa0f0c375dbc6851294f2694c1f5c))
* **chat:** 응답 후처리를 프로세서 파이프라인으로 정리 ([2268014](https://github.com/openmake/openmake_llm/commit/22680144e31c0ac8b44444542048a0bc19dcc6a4))

## [1.19.0](https://github.com/openmake/openmake_llm/compare/v1.18.0...v1.19.0) (2026-08-01)


### ✨ 기능

* **chat:** 오케스트레이션 배정 정형화 — 벤치마크 기반 패턴·문구 튜닝 ([#422](https://github.com/openmake/openmake_llm/issues/422)) ([0627427](https://github.com/openmake/openmake_llm/commit/0627427774ab6767cf05b736c55ead38afb9b793))
* **chat:** 오케스트레이션 셰도우에 질의 프리뷰 추가 (087) ([#420](https://github.com/openmake/openmake_llm/issues/420)) ([7823461](https://github.com/openmake/openmake_llm/commit/7823461e117301efd8b2e400e5fccb3fddc2d146))


### 🐛 버그 수정

* **test:** CircuitBreaker 플레이키 수정 (CI 간헐 실패) ([#423](https://github.com/openmake/openmake_llm/issues/423)) ([0312a4f](https://github.com/openmake/openmake_llm/commit/0312a4fda4c34ec4927cba42a8bf3d9a360f25a9))

## [1.18.0](https://github.com/openmake/openmake_llm/compare/v1.17.0...v1.18.0) (2026-08-01)


### ✨ 기능

* **chat:** 오케스트레이션 자동 배정 Stage 1 — 모델이 토론·작업위임을 도구로 직접 배정 ([#417](https://github.com/openmake/openmake_llm/issues/417)) ([bb1ae7f](https://github.com/openmake/openmake_llm/commit/bb1ae7f3efcc5cf5807a46cd80fa559906169dd1))
* **chat:** 오케스트레이션 자동 배정 Stage 2 — 셰도우 계측 (086) ([#418](https://github.com/openmake/openmake_llm/issues/418)) ([f0bd2c7](https://github.com/openmake/openmake_llm/commit/f0bd2c7c3d601f1154249242dcfea63ec09ceb08))
* **providers:** 외부 provider LiteLLM 통합 게이트웨이 라우팅 (LLM_GATEWAY_PROVIDERS) ([#413](https://github.com/openmake/openmake_llm/issues/413)) ([104cb85](https://github.com/openmake/openmake_llm/commit/104cb85e9e87b2e939d671743b5705f65207299e))
* **router:** 어휘 2차 보강 + ESG 기대치 교정 (라우팅 83.3% → 93.3%) ([#412](https://github.com/openmake/openmake_llm/issues/412)) ([0b922f1](https://github.com/openmake/openmake_llm/commit/0b922f190848b6349f2bb9ae8150a0aca3fef25e))


### 🐛 버그 수정

* 라우팅 정확도 50%→83.3% + 테스트 DB 격리 + 신규 DB 부트스트랩 복구 ([#411](https://github.com/openmake/openmake_llm/issues/411)) ([1cfee0e](https://github.com/openmake/openmake_llm/commit/1cfee0e676d99bd526c79db601c8c9ac0a996109))
* 중단된 Deep Research 세션 정리 + 골든셋 카테고리 어휘 정렬 ([#409](https://github.com/openmake/openmake_llm/issues/409)) ([89f32f0](https://github.com/openmake/openmake_llm/commit/89f32f07ebdf2fb6bd66a0cb96347aaff276ba25))

## [1.17.0](https://github.com/openmake/openmake_llm/compare/v1.16.1...v1.17.0) (2026-07-30)


### ✨ 기능

* **report:** P1 보고서 파이프라인 Phase 1-3 — reportdata 계약·결정적 렌더·Task 위임·pdf/docx export ([#404](https://github.com/openmake/openmake_llm/issues/404)) ([fd33449](https://github.com/openmake/openmake_llm/commit/fd3344948324d979ae2ca6a8b9c932472eba4f42))


### ♻️ 리팩터링

* 계약 공유 층 완성 + routes 계층 경계 정리 (구조 감사 후속) ([#408](https://github.com/openmake/openmake_llm/issues/408)) ([c1f8a7f](https://github.com/openmake/openmake_llm/commit/c1f8a7f9c03391e4c61bb94a2043deede543b789))

## [1.16.1](https://github.com/openmake/openmake_llm/compare/v1.16.0...v1.16.1) (2026-07-29)


### 🐛 버그 수정

* **desktop:** afterPack 에 asar 로컬 require 검증 추가 (build.files 누락 재발 방지) ([#402](https://github.com/openmake/openmake_llm/issues/402)) ([3a8b27e](https://github.com/openmake/openmake_llm/commit/3a8b27ec2a99bca1b29814079e7af524e1b88ae4))
* **desktop:** v1.7.1 — asar 에 agent-browser.js 누락 수정 (창 미표시 결함) ([#401](https://github.com/openmake/openmake_llm/issues/401)) ([a4d812d](https://github.com/openmake/openmake_llm/commit/a4d812d0f736a385f95b9419064529c48e0d863f))

## [1.16.0](https://github.com/openmake/openmake_llm/compare/v1.15.1...v1.16.0) (2026-07-28)


### ✨ 기능

* **artifacts:** 실행 불가 코드에 실행 버튼을 노출하지 않도록 판정 추가 ([#396](https://github.com/openmake/openmake_llm/issues/396)) ([c9787da](https://github.com/openmake/openmake_llm/commit/c9787da381b208195bd6ebb7ad8a81badebd7c23))
* **desktop:** 에이전트 browser 도구를 로컬 Electron Chromium 에서 실행 (Cowork D3) ([#398](https://github.com/openmake/openmake_llm/issues/398)) ([be7f3ae](https://github.com/openmake/openmake_llm/commit/be7f3ae5ca20e0975457d8cf9893a87b5a06effb))

## [1.15.1](https://github.com/openmake/openmake_llm/compare/v1.15.0...v1.15.1) (2026-07-28)


### 🐛 버그 수정

* **mcp:** env 복호화를 fail-closed 로 전환하고 전역 로드 경로 복호화 누락 수정 ([#393](https://github.com/openmake/openmake_llm/issues/393)) ([9f4e27d](https://github.com/openmake/openmake_llm/commit/9f4e27d654594bf4fc5fbada488add23e0de8bc7))
* **security:** 외부 provider 키·OAuth 토큰 복호화를 fail-closed 로 전환 ([#395](https://github.com/openmake/openmake_llm/issues/395)) ([c9cf9e0](https://github.com/openmake/openmake_llm/commit/c9cf9e0dc7892a09e48bd43b5f27ecb40b5d16bf))

## [1.15.0](https://github.com/openmake/openmake_llm/compare/v1.14.0...v1.15.0) (2026-07-28)


### ✨ 기능

* **agent-task:** 예약 리포트 산출물 자동 게시 + 뉴스 유실·날짜 오기 수정 ([#387](https://github.com/openmake/openmake_llm/issues/387)) ([a32bea8](https://github.com/openmake/openmake_llm/commit/a32bea83eb909d8fa04767674d390237b83a07c6))
* **mcp:** 등록된 서버의 자격증명(env) 교체 기능 추가 ([#390](https://github.com/openmake/openmake_llm/issues/390)) ([6693bc3](https://github.com/openmake/openmake_llm/commit/6693bc30a5cb1e28d61e322a48de0cb038b1337a))


### 🐛 버그 수정

* **mcp:** 샌드박스 env 값이 ps 인자로 평문 노출되던 문제 차단 ([#389](https://github.com/openmake/openmake_llm/issues/389)) ([218fb07](https://github.com/openmake/openmake_llm/commit/218fb071973b7b412122224b6472441e0884ea46))
* **mcp:** 수동 [연결] 경로에서 암호화된 env 를 복호화하지 않던 문제 ([#391](https://github.com/openmake/openmake_llm/issues/391)) ([01d9504](https://github.com/openmake/openmake_llm/commit/01d95042caa422efcc3a3667fc12df9740e593e9))
* **mcp:** 수동 [연결]이 user 소유 서버를 전역 등록해 타 사용자에게 노출되던 문제 ([#392](https://github.com/openmake/openmake_llm/issues/392)) ([b1cf31b](https://github.com/openmake/openmake_llm/commit/b1cf31ba066a010786f39dba2c801a3411acac06))

## [1.14.0](https://github.com/openmake/openmake_llm/compare/v1.13.0...v1.14.0) (2026-07-27)


### ✨ 기능

* **agent-task:** 하위 폴더 인지 개선 + 데스크톱 연결 폴더 가시화 ([#382](https://github.com/openmake/openmake_llm/issues/382)) ([baaea50](https://github.com/openmake/openmake_llm/commit/baaea5099428682fad789fe1f56a8cc50d7bad83))


### 🐛 버그 수정

* **agent-task:** 잘못 놓인 요청 옵션을 조용히 버리지 않고 거절 ([#384](https://github.com/openmake/openmake_llm/issues/384)) ([44f7e5a](https://github.com/openmake/openmake_llm/commit/44f7e5a824705303c6155bd65dad614118f47101))
* **chat:** 응답·대화기록의 model 을 실제로 답한 모델로 기록 ([#385](https://github.com/openmake/openmake_llm/issues/385)) ([855d7a8](https://github.com/openmake/openmake_llm/commit/855d7a8e460870931aaf1468f306daa03a3f6bd3))
* **desktop:** 자동 업데이트 교체 로직 3가지 결함 수정 (v1.5.0) ([#380](https://github.com/openmake/openmake_llm/issues/380)) ([f99029f](https://github.com/openmake/openmake_llm/commit/f99029fcd6303416e8968e7bbe9ed275de81b102))

## [1.13.0](https://github.com/openmake/openmake_llm/compare/v1.12.0...v1.13.0) (2026-07-26)


### ✨ 기능

* **llm:** 외부 BYOK provider 를 로컬 토큰 쿼터에서 명시 면제 ([#379](https://github.com/openmake/openmake_llm/issues/379)) ([8ff8751](https://github.com/openmake/openmake_llm/commit/8ff8751a46df4c419cd488277da717aaf118a507))


### 🐛 버그 수정

* **providers:** OAuth role 경로의 사용량 기록 누락 ([#377](https://github.com/openmake/openmake_llm/issues/377)) ([1b29f22](https://github.com/openmake/openmake_llm/commit/1b29f22bcf9a7bec8b9048b0dde817553dceb32c))

## [1.12.0](https://github.com/openmake/openmake_llm/compare/v1.11.0...v1.12.0) (2026-07-26)


### ✨ 기능

* **deep-research:** 스킬 지식 + MCP 도구 근거를 리서치 파이프라인에 연결 ([#375](https://github.com/openmake/openmake_llm/issues/375)) ([fc8503d](https://github.com/openmake/openmake_llm/commit/fc8503d23cdbe843b415ae6a7ad667bcf07b3e23))

## [1.11.0](https://github.com/openmake/openmake_llm/compare/v1.10.0...v1.11.0) (2026-07-26)


### ✨ 기능

* **models:** 실사용 불가 외부 모델을 목록에서 제외 ([#374](https://github.com/openmake/openmake_llm/issues/374)) ([6ac8272](https://github.com/openmake/openmake_llm/commit/6ac82727432cc100be75112ed37a5385c6fd5c62))


### 🐛 버그 수정

* **chat:** 외부 모델 비전 오차단 교정 + 실패 시 로컬 폴백 ([#372](https://github.com/openmake/openmake_llm/issues/372)) ([d99fe3d](https://github.com/openmake/openmake_llm/commit/d99fe3dc67ba6c78bd759f0c2849dfc8ff8de118))

## [1.10.0](https://github.com/openmake/openmake_llm/compare/v1.9.0...v1.10.0) (2026-07-26)


### ✨ 기능

* **agent-task:** 스킬 자동 선택(load_skill) 을 에이전트 작업에도 적용 ([#371](https://github.com/openmake/openmake_llm/issues/371)) ([3073e4b](https://github.com/openmake/openmake_llm/commit/3073e4b405f7ec0141b1be3de0ca25bbf8f25dd6))


### 🐛 버그 수정

* **providers:** 역할 배정된 ChatGPT 모델이 403 으로 로컬 폴백되던 문제 ([#369](https://github.com/openmake/openmake_llm/issues/369)) ([57d615d](https://github.com/openmake/openmake_llm/commit/57d615d2568641f3174f004578b7d3e3e010dbdc))

## [1.9.0](https://github.com/openmake/openmake_llm/compare/v1.8.0...v1.9.0) (2026-07-26)


### ✨ 기능

* **providers:** ChatGPT 구독 OAuth provider 추가 + /v1 외부 모델 개방 ([#367](https://github.com/openmake/openmake_llm/issues/367)) ([e14b3dd](https://github.com/openmake/openmake_llm/commit/e14b3ddbfe24269d5adcbf37da052fd1808bd3bd))

## [1.8.0](https://github.com/openmake/openmake_llm/compare/v1.7.1...v1.8.0) (2026-07-26)


### ✨ 기능

* **desktop:** exec OS 샌드박스(sandbox-exec) — 3단 방어 완성 (v1.4.0) ([#364](https://github.com/openmake/openmake_llm/issues/364)) ([7a0ae74](https://github.com/openmake/openmake_llm/commit/7a0ae74e1286d4bf94c493a849d5bed482544d26))


### 🐛 버그 수정

* **infra:** mcp-runtime 이미지에 chromium 시스템 의존성 베이킹 ([#344](https://github.com/openmake/openmake_llm/issues/344)) ([d6887d4](https://github.com/openmake/openmake_llm/commit/d6887d4c6ba685f221555bd5e081431f1ba23484))

## [1.7.1](https://github.com/openmake/openmake_llm/compare/v1.7.0...v1.7.1) (2026-07-26)


### 🐛 버그 수정

* **desktop:** 데스크톱앱 보안 하드닝 + 로컬 브리지 exec 신뢰 모델 ([#362](https://github.com/openmake/openmake_llm/issues/362)) ([b9c9f85](https://github.com/openmake/openmake_llm/commit/b9c9f850dcfaf09acaa9b55930bb7c0acacb60ec))
* **security:** 소스 보안 감사 수정 13건 — IDOR·RCE·SSRF·인증·CSRF·하드닝 ([#361](https://github.com/openmake/openmake_llm/issues/361)) ([f49b53c](https://github.com/openmake/openmake_llm/commit/f49b53cbefdb78e792c170e2736c1a5299017e89))
* 공개 저장소의 개인 식별자·고정 자격증명 제거 ([#359](https://github.com/openmake/openmake_llm/issues/359)) ([2fccee0](https://github.com/openmake/openmake_llm/commit/2fccee018fb7363fd48981ba51fc3e11daf50a37))

## [1.7.0](https://github.com/openmake/openmake_llm/compare/v1.6.0...v1.7.0) (2026-07-25)


### ✨ 기능

* **desktop:** 서버 매니페스트 기반 자체 업데이터 (v1.2.1) ([#357](https://github.com/openmake/openmake_llm/issues/357)) ([91767fb](https://github.com/openmake/openmake_llm/commit/91767fbdb37e3050137a7d9cc5445a0c26886e3a))

## [1.6.0](https://github.com/openmake/openmake_llm/compare/v1.5.7...v1.6.0) (2026-07-25)


### ✨ 기능

* **agent-task:** 로컬 브리지 실행기 — 사용자 머신에서 도구 실행 (Cowork D1a) ([#353](https://github.com/openmake/openmake_llm/issues/353)) ([7fad490](https://github.com/openmake/openmake_llm/commit/7fad490fac5c6c79cd78c7b650657168d4af7c30))
* **desktop:** 로컬 브리지 실행기 — 폴더 연결 후 에이전트 작업을 사용자 머신에서 실행 (Cowork D1b) ([#354](https://github.com/openmake/openmake_llm/issues/354)) ([ee6aa3b](https://github.com/openmake/openmake_llm/commit/ee6aa3b014258f7ee99437a3c5e75aa5869b562a))
* **web:** 컴포저 로컬 실행 토글 + 작업 목록 뱃지 (Cowork D2) ([#355](https://github.com/openmake/openmake_llm/issues/355)) ([b06ea36](https://github.com/openmake/openmake_llm/commit/b06ea361607f44325d63d7fe1d8334ae61c28128))


### ♻️ 리팩터링

* **task-sandbox:** 도구 실행 백엔드를 TaskExecutor 인터페이스로 추상화 (Cowork 트랙 D0) ([#351](https://github.com/openmake/openmake_llm/issues/351)) ([3042db7](https://github.com/openmake/openmake_llm/commit/3042db7cba41fd1717da6ddcc8ccb9328371b808))

## [1.5.7](https://github.com/openmake/openmake_llm/compare/v1.5.6...v1.5.7) (2026-07-25)


### 🐛 버그 수정

* **build-info:** version·gitTag 가 /health 응답에 실리지 않던 누락 수정 ([#348](https://github.com/openmake/openmake_llm/issues/348)) ([71a093c](https://github.com/openmake/openmake_llm/commit/71a093c4507274cba813ab15c2200527234b2c24))
* **deps:** workspace 내부 참조를 버전 무관(*)으로 — Release PR npm ci 404 수정 ([#350](https://github.com/openmake/openmake_llm/issues/350)) ([24ff897](https://github.com/openmake/openmake_llm/commit/24ff897f95521473ad2cc6f7a3dc5edf04eb31be))
