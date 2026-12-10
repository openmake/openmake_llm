"use client";

import { Button } from "@astryxdesign/core/Button";
import { z } from "@/lib/zod";

const CATALOG_ID = "openmake.cc:install-review";
const OPEN_INSTALL_REVIEW = "openInstallReview";

// A2UI v1.0의 createSurface 중 설치 검토 카탈로그만 받는다.
// 공식 웹 SDK가 Zod 3에 의존하는 동안 이 표면은 앱의 Zod 4로 검증한다.
const installReviewSurfaceSchema = z.strictObject({
  version: z.literal("1.0"),
  createSurface: z.strictObject({
    surfaceId: z.string(),
    catalogId: z.literal(CATALOG_ID),
    sendDataModel: z.literal(false),
    dataModel: z.strictObject({ planId: z.string(), label: z.string() }),
    components: z.tuple([z.strictObject({
      id: z.literal("root"),
      component: z.literal("InstallReviewButton"),
      label: z.strictObject({ "@path": z.literal("/label") }),
      isResult: z.boolean(),
      action: z.strictObject({
        event: z.strictObject({
          name: z.literal(OPEN_INSTALL_REVIEW),
          context: z.strictObject({ planId: z.strictObject({ "@path": z.literal("/planId") }) }),
        }),
      }),
    })]),
  }),
});

type InstallReviewSurfaceMessage = z.infer<typeof installReviewSurfaceSchema>;

interface InstallReviewActionMessage {
  version: "1.0";
  action: {
    name: typeof OPEN_INSTALL_REVIEW;
    surfaceId: string;
    sourceComponentId: "root";
    timestamp: string;
    context: { planId: string };
  };
}

function InstallReviewSurface({ message, onAction }: {
  message: InstallReviewSurfaceMessage;
  onAction: (event: InstallReviewActionMessage) => void;
}) {
  const parsed = installReviewSurfaceSchema.safeParse(message);
  if (!parsed.success) return null;
  const { surfaceId, components: [button], dataModel } = parsed.data.createSurface;
  const bindings = { "/label": dataModel.label, "/planId": dataModel.planId };
  const event = button.action.event;

  return (
    <Button
      size="sm"
      variant={button.isResult ? "secondary" : "primary"}
      label={bindings[button.label["@path"]]}
      onClick={() => onAction({
        version: parsed.data.version,
        action: {
          name: event.name,
          surfaceId,
          sourceComponentId: button.id,
          timestamp: new Date().toISOString(),
          context: { planId: bindings[event.context.planId["@path"]] },
        },
      })}
    />
  );
}

export function InstallReviewAction({ planId, label, isResult, onOpen }: {
  planId: string;
  label: string;
  isResult: boolean;
  onOpen: () => void;
}) {
  const surfaceId = `install-review-${planId}`;
  return (
    <InstallReviewSurface
      message={{
        version: "1.0",
        createSurface: {
          surfaceId,
          catalogId: CATALOG_ID,
          sendDataModel: false,
          dataModel: { planId, label },
          components: [{
            id: "root",
            component: "InstallReviewButton",
            label: { "@path": "/label" },
            isResult,
            action: { event: { name: OPEN_INSTALL_REVIEW, context: { planId: { "@path": "/planId" } } } },
          }],
        },
      }}
      onAction={({ action }) => {
        if (action.surfaceId === surfaceId && action.context.planId === planId) onOpen();
      }}
    />
  );
}
