/**
 * egress 프록시 주소(PURE) — 프록시를 띄우는 쪽(egress-proxy)과 브라우저 데몬 라벨(browser-daemon-args)이 같은 값을 쓴다.
 *
 * @module services/task-sandbox/egress-proxy-url
 */
import type { TaskSandboxConfig } from '../../config/task-sandbox';

/** 내부망 안에서 프록시를 부르는 주소 — 컨테이너 이름이 DNS 이름이다. */
export function egressProxyUrl(cfg: Pick<TaskSandboxConfig, 'egressProxyContainer' | 'egressProxyPort'>): string {
    return `http://${cfg.egressProxyContainer}:${cfg.egressProxyPort}`;
}
