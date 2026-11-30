import { InstallPage } from "@/components/install/install-page";

/** 설치 — 주소를 넣어 계획을 만든다. `?address=` 는 칸을 채울 뿐 실행하지 않는다 */
export default async function Page({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const { address } = await searchParams;
  return <InstallPage initialAddress={typeof address === "string" ? address : undefined} />;
}
