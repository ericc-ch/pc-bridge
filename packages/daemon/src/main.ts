import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { ApiLive } from "./api.ts";
import { DaemonConfig } from "./config.ts";
import { JobManager } from "./jobs.ts";
import { MediaReader } from "./media.ts";

const ServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* DaemonConfig;
    return BunHttpServer.layer({
      hostname: config.host,
      port: config.port,
    });
  }),
);

const AppLive = HttpRouter.serve(ApiLive).pipe(
  Layer.provide(ServerLive),
  Layer.provide(JobManager.layer),
  Layer.provide(MediaReader.layer),
  Layer.provide(DaemonConfig.layer),
  Layer.provide(BunServices.layer),
);

BunRuntime.runMain(Layer.launch(AppLive));
