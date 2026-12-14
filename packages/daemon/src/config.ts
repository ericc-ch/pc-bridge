import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface DaemonConfigShape {
  readonly host: string;
  readonly port: number;
  readonly cfAccessIssuer: string;
  readonly cfAccessAud: string;
  readonly cfAccessEmail: string;
  readonly logDir: string;
  readonly defaultWaitMs: number;
  readonly maxOutputBytes: number;
  readonly maxMediaBytes: number;
}

const daemonConfig = Config.all({
  host: Config.String("PC_BRIDGE_HOST").pipe(Config.withDefault("127.0.0.1")),
  port: Config.Port("PC_BRIDGE_PORT").pipe(Config.withDefault(4891)),
  cfAccessIssuer: Config.String("CF_ACCESS_ISSUER"),
  cfAccessAud: Config.String("CF_ACCESS_AUD"),
  cfAccessEmail: Config.String("CF_ACCESS_EMAIL"),
  logDir: Config.String("PC_BRIDGE_LOG_DIR").pipe(
    Config.withDefault("/tmp/pc-bridge"),
  ),
  defaultWaitMs: Config.Int("PC_BRIDGE_DEFAULT_WAIT_MS").pipe(
    Config.withDefault(15_000),
  ),
  maxOutputBytes: Config.Int("PC_BRIDGE_MAX_OUTPUT_BYTES").pipe(
    Config.withDefault(32_768),
  ),
  maxMediaBytes: Config.Int("PC_BRIDGE_MAX_MEDIA_BYTES").pipe(
    Config.withDefault(10 * 1024 * 1024),
  ),
});

export class DaemonConfig extends Context.Service<
  DaemonConfig,
  DaemonConfigShape
>()("@pc-bridge/daemon/DaemonConfig") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      return yield* daemonConfig;
    }),
  );
}
