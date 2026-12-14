import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";

const ZONE = "ericc.ch";
const DAEMON_ORIGIN = "http://127.0.0.1:4891";

export default Alchemy.Stack(
  "pc-bridge",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const stack = yield* Stack;
    const zone = yield* Cloudflare.Zone.Zone("Zone", { name: ZONE }).pipe(
      adopt(true),
    );

    const host =
      stack.stage === "prod" ? `pc.${ZONE}` : `pc-${stack.stage}.${ZONE}`;

    const tunnel = yield* Cloudflare.Tunnel.Tunnel("Tunnel", {
      name: `pc-bridge-${stack.stage}`,
      adopt: true,
      ingress: [
        {
          hostname: host,
          service: DAEMON_ORIGIN,
        },
        {
          service: "http_status:404",
        },
      ],
    });

    yield* Cloudflare.DNS.Record("Host", {
      zoneId: zone.zoneId,
      name: host,
      type: "CNAME",
      content: Output.interpolate`${tunnel.tunnelId}.cfargotunnel.com`,
      proxied: true,
    }).pipe(adopt(true));

    const serviceToken = yield* Cloudflare.Access.ServiceToken(
      "ExecutorToken",
      {
        name: `pc-bridge-${stack.stage}-executor`,
      },
    );

    const policy = yield* Cloudflare.Access.Policy("AllowExecutor", {
      name: `pc-bridge-${stack.stage}-allow-executor`,
      decision: "non_identity",
      include: [{ serviceToken: serviceToken.serviceTokenId }],
    });

    const application = yield* Cloudflare.Access.Application("App", {
      type: "self_hosted",
      name: `pc-bridge-${stack.stage}`,
      domain: host,
      policies: [policy],
    });

    return {
      url: `https://${host}`,
      tunnelId: tunnel.tunnelId,
      tunnelToken: tunnel.token,
      accessApplicationId: application.applicationId,
      cfAccessClientId: serviceToken.clientId,
      cfAccessClientSecret: serviceToken.clientSecret,
    };
  }),
);
