import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";

const worker = {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    const reqUrl = new URL(request.url);
    if (
      (reqUrl.hostname === "www.beaglehood.com" || reqUrl.hostname === "beaglehood.beaglehood.workers.dev") &&
      !reqUrl.pathname.startsWith("/api/webhooks/")
    ) {
      const target = new URL(request.url);
      target.protocol = "https:";
      target.hostname = "beaglehood.com";
      target.port = "";
      return Response.redirect(target.toString(), 301);
    }
    const result=await runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx));
    const response=new Response(result.body,result);
    const url = reqUrl;
    response.headers.set("X-Content-Type-Options","nosniff");
    response.headers.set("X-Frame-Options","DENY");
    response.headers.set("Referrer-Policy","strict-origin-when-cross-origin");
    response.headers.set("Permissions-Policy","camera=(), microphone=(), geolocation=()");
    if (!response.headers.has("Content-Security-Policy")) {
      response.headers.set("Content-Security-Policy","frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
    }
    if (url.protocol === "https:") {
      response.headers.set("Strict-Transport-Security","max-age=31536000; includeSubDomains");
    }
    if(/^\/(api\/store|api\/whop|api\/webhooks|admin|account|checkout|cart|login)(\/|$)/.test(url.pathname)){
      response.headers.set("Cache-Control","private, no-store");
      response.headers.set("X-Robots-Tag","noindex");
    }
    return response;
  },
};

export default worker;
