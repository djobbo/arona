// traits-ignore-file effect-native-apis-only: WebCrypto exposes Promises; this adapter lifts the two calls into Effect.tryPromise.
import { Effect, Result } from "effect";
import { Hex } from "effect/encoding";

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> | undefined =>
  Hex.decode(hex).pipe(Result.getOrUndefined) as Uint8Array<ArrayBuffer> | undefined;

/**
 * Ed25519 verification for Discord's interaction headers.
 *
 * Uses WebCrypto, so it runs unchanged on Node and Workers. Pass a `verify`
 * override if the runtime lacks Ed25519 in `crypto.subtle`.
 */
interface SubtleLike {
  importKey(
    format: "raw",
    keyData: Uint8Array<ArrayBuffer>,
    algorithm: { readonly name: string },
    extractable: boolean,
    keyUsages: ReadonlyArray<string>,
  ): Promise<unknown>;
  verify(
    algorithm: { readonly name: string },
    key: unknown,
    signature: Uint8Array<ArrayBuffer>,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<boolean>;
}

const webCrypto = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto;

export const verifyDiscordSignature = (options: {
  readonly publicKey: string;
  readonly signature: string;
  readonly timestamp: string;
  readonly body: string;
}): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const subtle = webCrypto?.subtle;
    const publicKey = hexToBytes(options.publicKey);
    const signature = hexToBytes(options.signature);
    if (subtle === undefined || publicKey === undefined || signature === undefined) {
      return Effect.succeed(false);
    }
    return Effect.tryPromise({
      try: () =>
        subtle
          .importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"])
          .then((key) =>
            subtle.verify(
              { name: "Ed25519" },
              key,
              signature,
              new TextEncoder().encode(options.timestamp + options.body) as Uint8Array<ArrayBuffer>,
            ),
          ),
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));
  });
