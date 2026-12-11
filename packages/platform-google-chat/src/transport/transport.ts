import { Context, Layer } from "effect";
import type { GoogleChatTransportShape } from "./types";

/**
 * The Google Chat transport service.
 *
 * The renderer depends on this semantic role, not on a concrete HTTP client.
 * Tests provide `FakeGoogleChatTransport`; production code provides the HTTP
 * adapter from `@arona/platform-google-chat/transport`.
 */
export class GoogleChatTransport extends Context.Service<
  GoogleChatTransport,
  GoogleChatTransportShape
>()("@arona/platform-google-chat/transport/GoogleChatTransport") {
  static readonly layerFrom = (
    transport: GoogleChatTransportShape,
  ): Layer.Layer<GoogleChatTransport> => Layer.succeed(GoogleChatTransport, transport);
}
