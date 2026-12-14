import { timingSafeEqual } from "node:crypto";
import * as Effect from "effect/Effect";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { DaemonConfig } from "./config.ts";

const textEncoder = new TextEncoder();

function constantTimeEquals(
  provided: Redacted.Redacted<string>,
  expected: Redacted.Redacted<string>,
): boolean {
  const providedBytes = textEncoder.encode(Redacted.value(provided));
  const expectedBytes = textEncoder.encode(Redacted.value(expected));
  if (providedBytes.byteLength !== expectedBytes.byteLength) {
    return false;
  }
  return timingSafeEqual(providedBytes, expectedBytes);
}

export class BearerAuth extends HttpApiMiddleware.Service<BearerAuth>()(
  "@pc-bridge/daemon/BearerAuth",
  {
    error: HttpApiError.Unauthorized,
    security: {
      bearer: HttpApiSecurity.bearer,
    },
  },
) {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const config = yield* DaemonConfig;
      return {
        bearer: (httpEffect, { credential }) =>
          Effect.gen(function* () {
            if (!constantTimeEquals(credential, config.token)) {
              return yield* new HttpApiError.Unauthorized();
            }
            return yield* httpEffect;
          }),
      };
    }),
  );
}
