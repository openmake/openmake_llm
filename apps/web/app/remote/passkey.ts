/**
 * 패스키 부르기. 넣을 값은 라이브러리가 만들고, 받은 바이트는 그대로 넘긴다.
 * 사용자가 그만두거나 확인하지 못하면 던진다. 까닭은 가르지 않는다 — 브라우저가 알려 주는 까닭은 기기마다 다르다.
 */
import type { Answer } from "@/lib/remote";

export interface Made {
  readonly credential: Uint8Array;
  readonly auth: Uint8Array;
  readonly client: Uint8Array;
}

export interface Passkey {
  /** 이 기기에 잠금(얼굴·지문·암호)이 켜져 있나 */
  isReady(): Promise<boolean>;
  create(publicKey: PublicKeyCredentialCreationOptions, signal: AbortSignal): Promise<Made>;
  get(publicKey: PublicKeyCredentialRequestOptions, signal: AbortSignal): Promise<Answer>;
}

const bytes = (b: ArrayBuffer): Uint8Array => new Uint8Array(b);

export const passkey: Passkey = {
  isReady: () => PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
  create: async (publicKey, signal) => {
    const made = (await navigator.credentials.create({ publicKey, signal })) as PublicKeyCredential;
    const answer = made.response as AuthenticatorAttestationResponse;
    return { credential: bytes(made.rawId), auth: bytes(answer.getAuthenticatorData()), client: bytes(answer.clientDataJSON) };
  },
  get: async (publicKey, signal) => {
    const got = (await navigator.credentials.get({ publicKey, signal })) as PublicKeyCredential;
    const answer = got.response as AuthenticatorAssertionResponse;
    return {
      credential: bytes(got.rawId),
      auth: bytes(answer.authenticatorData),
      client: bytes(answer.clientDataJSON),
      signature: bytes(answer.signature),
      user: answer.userHandle ? bytes(answer.userHandle) : new Uint8Array(0),
    };
  },
};

/**
 * 이 브라우저와 주소에서 쓸 수 있나(규격 9.1, 9.3). 판 번호가 아니라 함수가 있는지로 가른다.
 * 패스키는 도메인 이름이 있어야 한다 — 서버를 IP 로 열면 쓸 수 없다.
 */
export function missing(): "browser" | "address" | null {
  if (!window.isSecureContext || /^[\d.]+$|[:[]/.test(location.hostname)) return "address";
  const has = [
    crypto.subtle?.deriveBits, navigator.credentials?.create, navigator.credentials?.get,
    globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable,
    globalThis.AuthenticatorAttestationResponse?.prototype.getAuthenticatorData,
    globalThis.indexedDB?.open, globalThis.WebSocket,
  ];
  return has.every((f) => typeof f === "function") ? null : "browser";
}
