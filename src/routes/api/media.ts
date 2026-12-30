import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/media")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { crossSiteResponse } = await import("@/lib/auth/isolation.server");
        const denied = crossSiteResponse(request);
        if (denied) return denied;
        const { prepareMedia } = await import("@/lib/public-media.server");
        const job = await prepareMedia(request);
        if (job instanceof Response) return job;

        const { metadataBackstopResponse, downloadQuotaResponse, downloadQuotaRefund } =
          await import("@/lib/guest-limit.server");
        if (job.op === "resolve") {
          const limited = await metadataBackstopResponse(request);
          return limited ?? job.execute();
        }
        const limited = await downloadQuotaResponse(request, 1);
        if (limited) return limited;
        let delivered = false;
        try {
          const response = await job.execute();
          delivered = response.ok;
          return response;
        } finally {
          if (!delivered) await downloadQuotaRefund(request);
        }
      },
    },
  },
});
