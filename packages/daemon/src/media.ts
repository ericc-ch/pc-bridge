import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Mime from "effect/http/Mime";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { DaemonConfig } from "./config.ts";
import {
  ExecutionFailed,
  InvalidRequest,
  MediaTooLarge,
  type ReadMediaResponse,
} from "./schema.ts";

export class MediaReader extends Context.Service<MediaReader>()(
  "@pc-bridge/daemon/MediaReader",
  {
    make: Effect.gen(function* () {
      const config = yield* DaemonConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const read = Effect.fn("MediaReader.read")(function* (
        requestedPath: string,
      ) {
        const resolvedPath = path.resolve(requestedPath);
        const info = yield* fs.stat(resolvedPath).pipe(
          Effect.mapError(
            (cause) =>
              new InvalidRequest({
                message: `Cannot stat path ${resolvedPath}: ${cause.message}`,
              }),
          ),
        );

        if (info.type !== "File") {
          return yield* new InvalidRequest({
            message: `Path is not a regular file: ${resolvedPath}`,
          });
        }

        const byteLength = Number(info.size);
        if (byteLength > config.maxMediaBytes) {
          return yield* new MediaTooLarge({
            path: resolvedPath,
            bytes: byteLength,
            maxBytes: config.maxMediaBytes,
          });
        }

        const bytes = yield* fs.readFile(resolvedPath).pipe(
          Effect.mapError(
            (cause) =>
              new ExecutionFailed({
                message: `Failed reading ${resolvedPath}: ${cause.message}`,
              }),
          ),
        );

        const mimeType = Option.getOrElse(
          Mime.getType(resolvedPath),
          () => "application/octet-stream",
        );

        return {
          path: resolvedPath,
          mimeType,
          bytes: bytes.byteLength,
          data: Base64.encode(bytes),
        } satisfies ReadMediaResponse;
      });

      return { read };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
