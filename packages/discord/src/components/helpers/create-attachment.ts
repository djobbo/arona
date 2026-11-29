import type { AttachmentData, MessageAttachment } from "../../model";

export type Attachment = AttachmentData;

let counter = 0;

/** Creates an upload descriptor and the `attachment://` URL that refers to it. */
export const createAttachment = (file: AttachmentData, name?: string) => {
  const fileName = name ?? `attachment-${++counter}`;
  return {
    data: { name: fileName, data: file } satisfies MessageAttachment,
    url: `attachment://${fileName}`,
  };
};
