// 관리자 영역 add-on 화면의 단일 진입점 — 화면 레지스트리(addons/pages.ts)에 묻기만 한다. URL 은 /admin/<path> 이고
// 관리자 정적 라우트(/admin/metrics 등)가 이 동적 라우트보다 먼저다.
// 관리자 가드 레이아웃(app/(workspace)/admin/layout.tsx) 밖 route group 에 두는 이유: 그 가드는 클라이언트 컴포넌트라 SSR 에서
// children 을 그리지 않아, 안에 두면 없는 경로의 notFound() 가 응답 상태에 닿지 않고 200 이 된다. 그래서 화면 유무를 서버에서
// 먼저 판정하고(없으면 404), 있는 화면만 같은 가드로 감싼다.
// 쪽 틀도 정적 관리자 화면(admin/layout.tsx)과 같은 PageFrame 으로 감싼다 — add-on 화면은 Base 의 PageHeader · AdminTabs · PageBody 만 쓰면
// 그대로 틀 안 모양이 된다(Base 는 어떤 add-on 화면인지 모른다).
import { notFound } from "next/navigation";
import { renderAddonPage } from "@/addons/pages";
import { AdminGuard } from "@/components/admin-guard";
import { PageFrame } from "@/components/ui/page-frame";

export default async function AdminAddonPage({
  params,
  searchParams,
}: {
  params: Promise<{ addonPath: string[] }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { addonPath } = await params;
  const page = renderAddonPage(addonPath, await searchParams, undefined, "admin");
  if (!page) notFound();
  return (
    <AdminGuard>
      <PageFrame width="wide">{page}</PageFrame>
    </AdminGuard>
  );
}
