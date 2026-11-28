import type * as Discord from "../vocabulary";
import type { Attachment } from "./helpers/create-attachment";

export interface FileProps {
  /** A local/uploaded attachment, supported by the Node profile. */
  readonly file?: Attachment;
  /** A remote file URL, supported by both profiles. */
  readonly url?: string;
  readonly name?: string;
  readonly spoiler?: boolean;
}

/** A file attachment displayed as a Components V2 file component. */
export const File = <Msg>(h: Discord.H<Msg>, props: FileProps) =>
  h.file
    .prop("file", props.file)
    .prop("url", props.url)
    .prop("name", props.name)
    .prop("spoiler", props.spoiler);
