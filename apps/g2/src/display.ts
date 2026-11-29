import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  ListContainerProperty,
  ListItemContainerProperty,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk"
import type { Raster } from "./raster"
export type DisplayBridge = Pick<
  EvenAppBridge,
  | "createStartUpPageContainer"
  | "rebuildPageContainer"
  | "textContainerUpgrade"
  | "updateImageRawData"
  | "shutDownPageContainer"
>

export interface LensFrame {
  readonly key: string
  readonly title: string
  readonly body: string
  readonly choices: readonly string[]
  readonly image?: Raster
  readonly axis?: string
  readonly branding?: boolean
}

export function validateFrame(frame: LensFrame): void {
  if (frame.title.length > 1000 || frame.body.length > 1000) {
    throw new Error("Native create text exceeds 1,000 characters")
  }
  if (
    frame.choices.length < 1 || frame.choices.length > 20 || frame
      .choices
      .some(choice => [...choice].length > 64)
  ) throw new Error("Native list exceeds its item budget")
  if (
    frame.image && (frame.image.width > 288 || frame
          .image
          .height > 144 || frame.image.width < 20 || frame
          .image
          .height < 20)
  ) throw new Error("Native image exceeds 288x144")
  if (
    [
      ...frame.title + frame.body + (frame
        .axis ?? "") + frame
        .choices
        .slice(0, 3)
        .join(""),
    ]
      .length > 260
  ) throw new Error("Native page exceeds glanceable text budget")
}

/** The sole owner of all SDK display calls; images never overlap and always follow placeholders. */
export class NativeDisplay {
  private chain: Promise<void> = Promise.resolve()
  private current: LensFrame | null = null
  private pending: LensFrame | null = null
  private timer: number | undefined
  private generation = 0
  private lastImageAt = -Infinity
  private started = false
  private disposed = false
  private active = true
  private faulted = false
  renderedKey: string | null = null
  constructor(
    private readonly bridge: DisplayBridge,
    private readonly onError: (message: string) => void,
  ) {}

  private containers(frame: LensFrame) {
    validateFrame(frame)
    const graph = !!frame.image && !frame.branding
    const brand = !!frame.branding
    const textObject = [
      new TextContainerProperty({
        containerID: 1,
        containerName: "heading",
        xPosition: brand ? 180 : 20,
        yPosition: 12,
        width: brand ? 376 : 536,
        height: 40,
        content: frame.title,
        textColor: 15,
        isEventCapture: 0,
        paddingLength: 0,
      }),
      new TextContainerProperty({
        containerID: 2,
        containerName: "details",
        xPosition: 20,
        yPosition: graph ? 202 : brand ? 108 : 58,
        width: 536,
        height: graph ? 40 : brand ? 82 : 132,
        content: frame.body,
        textColor: 15,
        isEventCapture: 0,
        paddingLength: 0,
      }),
    ]
    if (frame.axis) {
      textObject.push(
        new TextContainerProperty({
          containerID: 5,
          containerName: "axis",
          xPosition: 438,
          yPosition: 56,
          width: 118,
          height: 142,
          content: frame.axis,
          textColor: 15,
          isEventCapture: 0,
          paddingLength: 0,
        }),
      )
    }
    const listObject = [
      new ListContainerProperty({
        containerID: 3,
        containerName: "input",
        xPosition: 20,
        yPosition: graph ? 244 : 198,
        width: 536,
        height: graph ? 44 : 86,
        isEventCapture: 1,
        paddingLength: 0,
        itemContainer: new ListItemContainerProperty({
          itemCount: frame.choices.length,
          itemWidth: 530,
          isItemSelectBorderEn: 1,
          itemName: [...frame.choices],
        }),
      }),
    ]
    const imageObject = frame.image
      ? [
        new ImageContainerProperty({
          containerID: 4,
          containerName: "pixels",
          xPosition: brand ? 30 : 144,
          yPosition: brand ? 14 : 54,
          width: frame.image.width,
          height: frame.image.height,
        }),
      ]
      : []
    return {
      containerTotalNum: textObject.length + listObject
        .length + imageObject
        .length,
      textObject,
      listObject,
      imageObject,
    }
  }

  async start(frame: LensFrame): Promise<void> {
    if (this.started) throw new Error("Native startup already created")
    const result = await this.bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer(this.containers(frame)),
    )
    if (result !== StartUpPageCreateResult.success) {
      throw new Error(`Native startup rejected: ${result}`)
    }
    this.started = true
    if (frame.image) await this.image(frame.image)
    this.current = frame
    this.renderedKey = frame.key
  }

  set(frame: LensFrame): void {
    if (this.disposed || this.faulted || !this.active || !this.started) return
    if (!this.pending && this.current?.key === frame.key) return
    validateFrame(frame)
    this.pending = frame
    this.renderedKey = null // input stays disabled until this exact page has landed
    if (this.timer !== undefined) return
    this.timer = window.setTimeout(() => {
      this.timer = undefined
      const next = this.pending
      this.pending = null
      if (!next) return
      const generation = ++this.generation
      this.chain = this
        .chain
        .then(async () => {
          if (this.disposed || this.faulted || !this.active) return
          const previous = this.current
          const layoutChanged = !previous
            || previous.branding !== next.branding
            || !!previous.image !== !!next.image
            || !!previous.axis !== !!next.axis
            || previous.image?.width !== next.image?.width
            || previous.image?.height !== next.image?.height
            || JSON.stringify(previous.choices) !== JSON.stringify(next.choices)
          if (layoutChanged) {
            if (
              !await this.bridge.rebuildPageContainer(
                new RebuildPageContainer(this.containers(next)),
              )
            ) throw new Error("Native layout update rejected")
          } else {
            for (
              const [id, name, content, old] of [[
                1,
                "heading",
                next.title,
                previous.title,
              ], [
                2,
                "details",
                next.body,
                previous.body,
              ], [
                5,
                "axis",
                next.axis ?? "",
                previous.axis ?? "",
              ]] as const
            ) {
              if (content === old) continue
              if (content.length > 2000) {
                throw new Error("Native upgrade text exceeds 2,000 characters")
              }
              if (
                !await this.bridge.textContainerUpgrade(
                  new TextContainerUpgrade({
                    containerID: id,
                    containerName: name,
                    content,
                  }),
                )
              ) throw new Error("Native text update rejected")
            }
          }
          if (
            next.image
            && (layoutChanged || previous?.image?.bytes !== next.image.bytes)
          ) await this.image(next.image)
          this.current = next
          if (!this.pending && generation === this.generation) {
            this.renderedKey = next.key
          }
        })
        .catch(error => {
          this.renderedKey = null
          this.current = null
          this.faulted = true
          this.onError(
            error instanceof Error ? error.message : "Native display failed",
          )
        })
    }, 150)
  }

  private async image(raster: Raster): Promise<void> {
    const delay = 100 - (performance.now() - this.lastImageAt)
    if (delay > 0) {
      // Executor form supports host WebViews without ES2024 Promise.withResolvers.
      await new Promise<void>(resolve => window.setTimeout(resolve, delay))
    }
    const result = await this.bridge.updateImageRawData(
      new ImageRawDataUpdate({
        containerID: 4,
        containerName: "pixels",
        imageData: raster.bytes,
      }),
    )
    this.lastImageAt = performance.now()
    if (result !== ImageRawDataUpdateResult.success) {
      throw new Error(`Native image update failed: ${result}`)
    }
  }

  async exitDialog(): Promise<void> {
    this.pending = null
    clearTimeout(this.timer)
    this.timer = undefined
    await this.chain
    if (!await this.bridge.shutDownPageContainer(1)) {
      throw new Error("System exit dialog could not be opened")
    }
  }

  pause(): void {
    this.active = false
    this.pending = null
    clearTimeout(this.timer)
    this.timer = undefined
    this.renderedKey = null
  }

  resume(): void {
    this.active = true
    this.current = null
  }

  dispose(): void {
    this.disposed = true
    this.pending = null
    clearTimeout(this.timer)
    this.timer = undefined
    this.renderedKey = null
  }
}
