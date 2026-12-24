import { createFileRoute } from "@tanstack/react-router";
import { auth } from "@/lib/auth/server";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => auth.handler(request),
      POST: async ({ request }) => {
        const path = new URL(request.url).pathname;
        if (path.includes("/sign-up/email")) {
          const { SIGNUP_PLAN, clientIp, quotaHeaders } = await import("@/lib/guest-limit.server");
          const { takeTokensShared } = await import("@/lib/quota-store.server");
          const result = await takeTokensShared(`signup:${clientIp(request)}`, SIGNUP_PLAN, 1);
          if (!result.ok) {
            return Response.json(
              { message: "Too many sign-ups from this network. Wait a few minutes." },
              { status: 429, headers: quotaHeaders(result) },
            );
          }
        }
        return auth.handler(request);
      },
    },
  },
});
