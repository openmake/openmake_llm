"use client";

import { useEffect, useMemo } from "react";
import { A2uiSurface, createComponentImplementation } from "@a2ui/react";
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import { CommonSchemas } from "@a2ui/web_core/v1_0";
import { Button } from "@astryxdesign/core/Button";
import { z } from "zod/v3";

const OPEN_INSTALL_REVIEW = "openInstallReview";

const InstallReviewButton = createComponentImplementation({
  name: "InstallReviewButton",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    isResult: z.boolean(),
    action: CommonSchemas.Action,
  }),
}, ({ props }) => (
  <Button size="sm" variant={props.isResult ? "secondary" : "primary"} label={props.label} onClick={() => void props.action()} />
));

const catalog = new Catalog("openmake.cc:install-review", "1.0", [InstallReviewButton], []);

export function InstallReviewAction({
  planId,
  label,
  isResult,
  onOpen,
}: {
  planId: string;
  label: string;
  isResult: boolean;
  onOpen: () => void;
}) {
  // 채팅이 전달한 계획 링크와 소유권 검증을 통과한 계획을 기반으로 고정 카탈로그 표면을 만든다.
  const surface = useMemo(() => {
    const surfaceId = `install-review-${planId}`;
    const processor = new MessageProcessor([catalog]);
    processor.processMessages([{
      version: "1.0",
      createSurface: {
        surfaceId,
        catalogId: catalog.id,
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
    }]);
    return processor.model.surfacesMap.get(surfaceId);
  }, [planId, label, isResult]);

  useEffect(() => {
    const subscription = surface?.onAction.subscribe((action) => {
      if (action.name === OPEN_INSTALL_REVIEW && action.sourceComponentId === "root" && action.context.planId === planId) onOpen();
    });
    return () => subscription?.unsubscribe();
  }, [surface, planId, onOpen]);

  return surface ? <A2uiSurface surface={surface} /> : <Button size="sm" label={label} onClick={onOpen} />;
}
