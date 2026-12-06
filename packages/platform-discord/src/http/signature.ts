// traits-ignore-file effect-native-apis-only: WebCrypto exposes Promises; this adapter lifts the two calls into Effect.tryPromise.
import { Effect, Result } from "effect";
import { Hex } from "effect/encoding";

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> =>
  Hex.decode(hex).pipe(Result.getOrThrow) as Uint8Array<ArrayBuffer>;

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
    if (subtle === undefined) return Effect.succeed(false);
    return Effect.tryPromise({
      try: async () => {
        const key = await subtle.importKey(
          "raw",
          hexToBytes(options.publicKey),
          { name: "Ed25519" },
          false,
          ["verify"],
        );
        return await subtle.verify(
          { name: "Ed25519" },
          key,
          hexToBytes(options.signature),
          new TextEncoder().encode(options.timestamp + options.body) as Uint8Array<ArrayBuffer>,
        );
      },
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));
  });
