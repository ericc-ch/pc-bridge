import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import { Stack } from "alchemy/Stack";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

const ZONE = "ericc.ch";
const DAEMON_ORIGIN = "http://127.0.0.1:4891";
const EXECUTOR_OAUTH_CALLBACK = "https://executor.sh/api/oauth/callback";

export default Alchemy.Stack(
  "pc-bridge",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const stack = yield* Stack;
    const ownerEmail = yield* Config.String("PC_BRIDGE_OWNER_EMAIL");
    const enableDcr = yield* Config.Boolean("PC_BRIDGE_ENABLE_DCR").pipe(
      Config.withDefault(true),
    );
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

    const allowOwner = yield* Cloudflare.Access.Policy("AllowOwner", {
      name: `pc-bridge-${stack.stage}-allow-owner`,
      decision: "allow",
      include: [{ email: ownerEmail }],
    });

    const application = yield* Cloudflare.Access.Application("App", {
      type: "self_hosted",
      name: `pc-bridge-${stack.stage}`,
      domain: host,
      oauthConfiguration: {
        enabled: true,
        grant: {
          sessionDuration: "168h",
          accessTokenLifetime: "15m",
        },
        dynamicClientRegistration: {
          enabled: enableDcr,
          allowedUris: [EXECUTOR_OAUTH_CALLBACK],
        },
      },
      policies: [allowOwner],
    });

    const bypassDownloads = yield* Cloudflare.Access.Policy("BypassDownloads", {
      name: `pc-bridge-${stack.stage}-bypass-downloads`,
      decision: "bypass",
      include: ["everyone"],
    });

    const downloadsApp = yield* Cloudflare.Access.Application("DownloadsApp", {
      type: "self_hosted",
      name: `pc-bridge-${stack.stage}-downloads`,
      domain: `${host}/dl`,
      appLauncherVisible: false,
      policies: [bypassDownloads],
    });

    return {
      url: `https://${host}`,
      tunnelId: tunnel.tunnelId,
      tunnelToken: tunnel.token,
      accessApplicationId: application.applicationId,
      accessAud: application.aud,
      downloadsAccessApplicationId: downloadsApp.applicationId,
    };
  }),
);
