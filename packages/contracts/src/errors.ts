import * as Schema from "effect/Schema"

export class PlatformError
  extends Schema.TaggedErrorClass<PlatformError>()("PlatformError", {
    code: Schema.String,
    message: Schema.String,
  })
{}
