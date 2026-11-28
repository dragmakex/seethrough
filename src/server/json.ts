import * as Schema from "effect/Schema"

/** JSON transport/storage conversion; canonical DTO decoders still enforce each boundary. */
export const parseJson = Schema.decodeUnknownSync(Schema.UnknownFromJsonString)
export const encodeJson = Schema.encodeSync(Schema.UnknownFromJsonString)
