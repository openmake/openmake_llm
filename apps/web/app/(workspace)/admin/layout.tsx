// /admin/* 정적 관리자 화면의 공통 role 가드 — 판정은 AdminGuard(components/admin-guard.tsx).
// add-on 관리자 화면은 이 레이아웃 밖(app/(workspace)/(admin-addons)/admin/[...addonPath])에서 같은 가드를 직접 쓴다.
// 쪽 틀(PageFrame — 시안 v2 .x-page)도 여기서 준다: 각 관리자 화면의 PageHeader · AdminTabs · PageBody 가 틀 안 모양으로 바뀐다.
// add-on 관리자 화면은 catch-all 이 같은 틀로 감싼다(그 화면이 무엇인지 Base 는 모른다).
import { AdminGuard } from "@/components/admin-guard";
import { PageFrame } from "@/components/ui/page-frame";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminGuard>
      <PageFrame width="wide">{children}</PageFrame>
    </AdminGuard>
  );
}
