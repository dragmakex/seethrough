import {
  Account,
  type AdapterError,
  type BrokerAdapter,
  type Capabilities,
  type Instrument,
  type InstrumentRef,
  OrderRef,
  OrderState,
  Position,
  PreparedOrder,
  Preview,
} from "@heads-up/contracts"
import * as Effect from "effect/Effect"
import {
  decimal,
  decode,
  failure,
  nonempty,
  nullableDecimal,
  only,
  type Row,
  rows,
  text,
  timestamp,
} from "./codec"
import { Decimal } from "./decimal"
import { createMetadata, normalizeInstrument, normalizeQuote } from "./metadata"
import {
  checked,
  createClient,
  type OkxConfig,
  type OkxDependencies,
} from "./transport"

export {
  createMarketData,
  createUsdConversion,
} from "./market"
export type {
  OkxConfig,
  OkxDependencies,
} from "./transport"

interface Session {
  readonly accountId: string
  readonly mode: "2" | "3" | "4" | "1"
  readonly trade: boolean
  readonly options: boolean
}
const plain = (value: Decimal) => value.toFixed()
const refOf = (instrument: Instrument): InstrumentRef => ({
  venue: "okx",
  id: instrument.id,
})
const isTerminalOrder = (status: string) =>
  status === "filled" || status === "canceled" || status === "rejected"
const asUnknown = (error: AdapterError) =>
  failure(error.code, error.message, "unknown")

function normalizeOrder(
  row: Row,
  accountId: string,
  instrument: Instrument,
): OrderState {
  if (text(row, "instId") !== instrument.id) {
    throw failure("NO_DATA", "OKX order instrument mismatch")
  }
  if (
    instrument.kind === "spot" && row.ordType === "market" && row
        .tgtCcy === "quote_ccy"
  ) {
    throw failure(
      "UNSUPPORTED",
      "External quote-sized market order has no exact requested base quantity",
    )
  }
  const requestedQuantity = decimal(text(row, "sz"), true)
  const filledQuantity = decimal(text(row, "accFillSz"))
  const filled = new Decimal(filledQuantity)
  if (filled.isNegative() || filled.gt(requestedQuantity)) {
    throw failure("NO_DATA", "Invalid cumulative OKX fill")
  }
  const state = text(row, "state")
  const statuses = {
    live: "working",
    partially_filled: "partial",
    filled: "filled",
    canceled: "canceled",
    mmp_canceled: "canceled",
  } as const
  if (!(state in statuses)) {
    throw failure("NO_DATA", "Unsupported OKX order state")
  }
  const status = statuses[state as keyof typeof statuses]
  const remainingQuantity = plain(new Decimal(requestedQuantity).minus(filled))
  if (
    (status === "working" && !filled.isZero())
    || (status === "filled" && !filled.eq(requestedQuantity))
    || (status === "partial" && (filled
      .isZero() || filled.eq(requestedQuantity)))
  ) throw failure("NO_DATA", "Inconsistent OKX order state")
  const average = nullableDecimal(row, "avgPx")
  if (average !== null && new Decimal(average).isNegative()) {
    throw failure("NO_DATA", "Negative OKX fill price")
  }
  const venueOrderId = nonempty(row, "ordId")
  // Orders placed outside this app can have no clOrdId; their native ID remains a stable reference.
  const clientOrderId = text(row, "clOrdId") || venueOrderId
  return decode(OrderState, {
    venue: "okx",
    accountId,
    instrument: refOf(instrument),
    clientOrderId,
    venueOrderId,
    status,
    requestedQuantity,
    filledQuantity,
    remainingQuantity,
    averageFillPrice: filled
        .isZero() || average === null || new Decimal(average).lte(0)
      ? null
      : { amount: average, currency: instrument.priceCurrency },
    updatedAt: timestamp(text(row, "uTime")),
    reason: null,
  })
}

/** Demo-only broker. Approval, durable IDs and account-wide reservations are owned by upstream policy. */
export function createAdapter(
  config: OkxConfig,
  dependencies: OkxDependencies = {},
): BrokerAdapter {
  const client = createClient(config, dependencies)
  const metadata = createMetadata(client)
  let session: Session | null = null
  const capabilities: Capabilities = {
    venue: "okx",
    label: "OKX Demo",
    environment: "demo",
    kinds: [],
    canRead: false,
    canPlace: false,
    canCancel: false,
  }
  const requireSession = (write = false) =>
    checked(() => {
      if (!session) {
        throw failure(
          "AUTH_REQUIRED",
          "Connect the OKX demo account first",
          write ? "not_sent" : null,
        )
      }
      if (write && !session.trade) {
        throw failure(
          "PERMISSION",
          "OKX demo key lacks trade permission",
          "not_sent",
        )
      }
      return session
    })
  const balance = () =>
    Effect.gen(function*() {
      yield* requireSession()
      const data = yield* client.get("/api/v5/account/balance", [], true)
      return yield* checked(() => only(rows(data)))
    })
  const quote: BrokerAdapter["quote"] = (ref) =>
    Effect.gen(function*() {
      const instrument = yield* metadata.qualify(ref)
      const data = yield* client.get("/api/v5/market/ticker", [[
        "instId",
        ref.id,
      ]])
      return yield* checked(() =>
        normalizeQuote(only(rows(data)), instrument, client.now())
      )
    })
  const positions: BrokerAdapter["positions"] = () =>
    Effect.gen(function*() {
      const current = yield* requireSession()
      const result: Position[] = []
      const snapshot = yield* balance()
      const details = yield* checked(() => rows(snapshot.details))
      const spot = yield* metadata.list("spot")
      // Regional accounts cannot trade many public pairs; display listings come from the same account-tradable set as search.
      const permitted = yield* metadata.list("spot", true)
      const instruments = yield* checked(() => {
        const tradable = new Set(
          permitted.filter(row => text(row, "state") === "live").map(row =>
            nonempty(row, "instId")
          ),
        )
        return spot
          .filter(row =>
            text(row, "state") === "live"
            && tradable.has(nonempty(row, "instId"))
          )
          .map(normalizeInstrument)
      })
      for (const detail of details) {
        const holding = yield* checked(() => ({
          currency: nonempty(detail, "ccy"),
          quantity: nullableDecimal(detail, "cashBal"),
        }))
        if (
          holding.quantity === null || new Decimal(holding.quantity).isZero()
        ) continue
        // A balance is fungible across its real base-asset listings. Select one deterministic display listing, never duplicate holdings across pairs.
        const matches = instruments
          .filter(instrument =>
            instrument.contractValueCurrency === holding.currency
          )
          .sort((a, b) => {
            const currencies = ["USDT", "USD", "USDC"]
            const rank = (currency: string) => {
              const index = currencies.indexOf(currency)
              return index < 0 ? currencies.length : index
            }
            return rank(a.priceCurrency) - rank(b.priceCurrency)
              || a.id.localeCompare(b.id)
          })
        if (!matches[0]) continue // Unlisted currencies remain visible in the account currency balances.
        result.push(
          yield* checked(() =>
            decode(Position, {
              instrument: matches[0],
              quantity: holding.quantity,
              averageCost: null,
              unrealizedPnl: null,
              greeks: null,
              receivedAt: client.now(),
            })
          ),
        )
      }
      if (!current.options) return result
      // Account-level greeks are genuine broker risk data; a failed read degrades to unavailable.
      const greeks = yield* client
        .get("/api/v5/account/greeks", [["instType", "OPTION"]], true)
        .pipe(
          Effect
            .map(data =>
              new Map(
                rows(data).map(row => [nonempty(row, "instId"), row] as const),
              )
            ),
          Effect.catch(error =>
            ["NO_DATA", "PERMISSION"].includes(error.code)
              ? Effect.succeed(new Map<string, Row>())
              : Effect.fail(error)
          ),
        )
      const data = yield* client.get("/api/v5/account/positions", [[
        "instType",
        "OPTION",
      ]], true)
      for (const row of yield* checked(() => rows(data))) {
        const quantity = yield* checked(() => decimal(text(row, "pos")))
        if (new Decimal(quantity).isZero()) continue
        const instrument = yield* metadata.qualify({
          venue: "okx",
          id: yield* checked(() => nonempty(row, "instId")),
        })
        result.push(
          yield* checked(() => {
            const average = nullableDecimal(row, "avgPx")
            const pnl = nullableDecimal(row, "upl")
            const metrics = greeks.get(instrument.id)
            const optionGreeks = metrics === undefined
              ? null
              : decode(Position.fields.greeks, {
                delta: nullableDecimal(metrics, "delta"),
                gamma: nullableDecimal(metrics, "gamma"),
                theta: nullableDecimal(metrics, "theta"),
                vega: nullableDecimal(metrics, "vega"),
              })
            return decode(Position, {
              instrument,
              quantity,
              averageCost: average === null || new Decimal(average).lte(0)
                ? null
                : {
                  amount: average,
                  currency: instrument.priceCurrency,
                },
              unrealizedPnl: pnl === null
                ? null
                : { amount: pnl, currency: instrument.settlementCurrency },
              greeks: optionGreeks,
              receivedAt: client.now(),
            })
          }),
        )
      }
      return result
    })
  const readOrder = (input: OrderRef) =>
    Effect.gen(function*() {
      const current = yield* requireSession()
      // Typed OrderState/Instrument values are valid structural refs; validate their exact identity projection.
      const ref = yield* checked(() => {
        const identity = decode(OrderRef, {
          venue: input.venue,
          accountId: input.accountId,
          clientOrderId: input.clientOrderId,
          venueOrderId: input.venueOrderId,
          instrument: {
            venue: input.instrument.venue,
            id: input.instrument.id,
          },
        })
        if (
          identity.venue !== "okx"
          || identity.instrument.venue !== "okx"
          || identity.accountId !== current.accountId
        ) {
          throw failure(
            "PERMISSION",
            "Order is not owned by the connected OKX account",
            "not_sent",
          )
        }
        return identity
      })
      const instrument = yield* metadata
        .qualify(ref.instrument, false, true)
        .pipe(Effect.mapError(error =>
          error.code === "NO_DATA"
            ? failure(
              "NO_DATA",
              "Historical instrument metadata is unavailable; order outcome remains unresolved",
              "unknown",
            )
            : error
        ))
      const query: Array<[string, string]> = [
        ["instId", ref.instrument.id],
        ref.venueOrderId
          ? [
            "ordId",
            ref.venueOrderId,
          ]
          : ["clOrdId", ref.clientOrderId],
      ]
      const data = yield* client.get("/api/v5/trade/order", query, true).pipe(
        Effect.mapError(error =>
          error.code === "NO_DATA"
            ? failure(
              "NO_DATA",
              "OKX history does not establish order outcome; do not resubmit",
              "unknown",
            )
            : error
        ),
      )
      const state = yield* checked(() => {
        if (data.length === 0) {
          throw failure(
            "NO_DATA",
            "OKX history does not establish order outcome; do not resubmit",
            "unknown",
          )
        }
        const normalized = normalizeOrder(
          only(rows(data)),
          current.accountId,
          instrument,
        )
        if (
          normalized.clientOrderId !== ref.clientOrderId
          || (ref.venueOrderId !== null && normalized
                .venueOrderId !== ref.venueOrderId)
        ) throw failure("PERMISSION", "OKX order identity mismatch", "not_sent")
        return normalized
      })
      // Genuine per-execution records cross-check the cumulative fill; deduped by tradeId, never synthesized.
      if (
        state.venueOrderId !== null
        && !new Decimal(state.filledQuantity).isZero()
      ) {
        const fills = yield* executionFills(
          state.instrument.id,
          state.venueOrderId,
        )
        if (fills !== null) yield* verifyFills(state, fills)
      }
      return state
    })
  /** Bounded per-execution records for one order (recent fills endpoint, 3-day window; dedup by OKX tradeId). */
  const executionFills = (instId: string, ordId: string) =>
    Effect.gen(function*() {
      const collected: Row[] = []
      let after: string | null = null
      for (let page = 0; page < 5; page++) {
        const query: Array<[string, string]> = [["instId", instId], [
          "ordId",
          ordId,
        ], ["limit", "100"]]
        if (after !== null) query.push(["after", after])
        const pageRows = yield* client
          .get("/api/v5/trade/fills", query, true)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (pageRows === null) return null // Auxiliary execution read failed; the order-level record stays authoritative.
        const filled = rows(pageRows)
        collected.push(...filled)
        if (filled.length < 100) return collected
        after = text(filled.at(-1)!, "billId")
      }
      return collected
    })

  const verifyFills = (state: OrderState, fills: ReadonlyArray<Row>) =>
    checked(() => {
      const seen = new Set<string>()
      let quantity = new Decimal(0)
      for (const fill of fills) {
        const tradeId = nonempty(fill, "tradeId")
        if (seen.has(tradeId)) continue
        seen.add(tradeId)
        const size = decimal(text(fill, "fillSz"), true)
        if (nonempty(fill, "ordId") !== state.venueOrderId) {
          throw failure("NO_DATA", "OKX fill belongs to a different order")
        }
        quantity = quantity.plus(size)
      }
      if (quantity.gt(new Decimal(state.filledQuantity))) {
        throw failure(
          "NO_DATA",
          "OKX execution records exceed the reported cumulative fill",
        )
      }
    })

  const verifyOrder = (input: PreparedOrder) =>
    Effect.gen(function*() {
      const current = yield* requireSession(true)
      const order = yield* checked(() => decode(PreparedOrder, input))
      yield* checked(() => {
        if (
          order.accountId !== current.accountId || order
              .instrument
              .venue !== "okx"
        ) {
          throw failure(
            "PERMISSION",
            "Ticket is not bound to the connected OKX account",
            "not_sent",
          )
        }
        if (order.timeInForce !== "GTC") {
          throw failure(
            "UNSUPPORTED",
            "OKX does not support DAY without changing the confirmed ticket",
            "not_sent",
          )
        }
        if (
          order.instrument.kind === "option"
          && (!current.options || current.mode === "1")
        ) {
          throw failure(
            "PERMISSION",
            "Activate option trading in a supported OKX account mode",
            "not_sent",
          )
        }
        if (order.instrument.kind === "option" && order.orderType !== "limit") {
          throw failure(
            "UNSUPPORTED",
            "OKX OPTION requires an explicit limit order",
            "not_sent",
          )
        }
        if (order.closeOnly && order.side !== "sell") {
          throw failure(
            "UNSUPPORTED",
            "Close-only is supported only for owned sells",
            "not_sent",
          )
        }
      })
      const instrument = yield* metadata.qualify(refOf(order.instrument), true)
      yield* checked(() => {
        if (JSON.stringify(instrument) !== JSON.stringify(order.instrument)) {
          throw failure(
            "REJECTED",
            "Instrument terms changed; create a new review",
            "not_sent",
          )
        }
        const quantity = new Decimal(order.quantity)
        if (
          quantity.lt(instrument.minQuantity)
          || !quantity.mod(instrument.lotSize).isZero()
        ) {
          throw failure(
            "REJECTED",
            "Quantity violates OKX lot or minimum size",
            "not_sent",
          )
        }
        if (
          order.orderType === "limit"
          && (order.limitPrice === null || new Decimal(
            order.limitPrice,
          )
            .lte(0) || !new Decimal(order.limitPrice)
            .mod(instrument.tickSize)
            .isZero())
        ) {
          throw failure(
            "REJECTED",
            "Limit price violates OKX tick size",
            "not_sent",
          )
        }
        if (order.orderType === "market" && order.limitPrice !== null) {
          throw failure(
            "REJECTED",
            "A market order cannot carry a limit price",
            "not_sent",
          )
        }
        if (
          instrument.kind === "option" && instrument
              .contractValueCurrency !== instrument.priceCurrency
        ) {
          throw failure(
            "UNSUPPORTED",
            "Option contract value and premium currencies require unsupported conversion",
            "not_sent",
          )
        }
      })
      if (instrument.kind === "option") {
        const data = yield* client.get("/api/v5/public/instrument-tick-bands", [
          ["instType", "OPTION"],
          [
            "instFamily",
            instrument.option!.underlying,
          ],
        ])
        yield* checked(() => {
          const family = only(
            rows(data).filter(row =>
              text(row, "instFamily") === instrument.option!.underlying
              && text(row, "instType") === "OPTION"
            ),
          )
          const price = new Decimal(order.limitPrice!)
          const bands = rows(family.tickBand).filter(row =>
            price.gte(decimal(text(row, "minPx")))
            && price.lt(decimal(text(row, "maxPx"), true))
          )
          const band = only(bands)
          if (!price.mod(decimal(text(band, "tickSz"), true)).isZero()) {
            throw failure(
              "REJECTED",
              "Option price violates its current OKX tick band",
              "not_sent",
            )
          }
        })
      }
      if (order.side === "sell") {
        if (instrument.kind === "spot") {
          const snapshot = yield* balance()
          yield* checked(() => {
            const detail = rows(snapshot.details).find(row =>
              text(row, "ccy") === instrument.contractValueCurrency
            )
            const available = detail
              ? nullableDecimal(detail, "availBal")
              : null
            if (
              available === null || new Decimal(available).lt(order.quantity)
            ) {
              throw failure(
                "PERMISSION",
                "Insufficient available owned spot balance",
                "not_sent",
              )
            }
          })
        } else {
          const data = yield* client.get("/api/v5/account/positions", [[
            "instId",
            instrument.id,
          ]], true)
          yield* checked(() => {
            const expectedMode = current.mode === "4" ? "cross" : "isolated"
            const available = rows(data)
              .filter(row =>
                text(row, "instId") === instrument.id
                && text(row, "mgnMode") === expectedMode
              )
              .reduce(
                (total, row) => total.plus(decimal(text(row, "availPos"))),
                new Decimal(0),
              )
            if (available.lt(order.quantity)) {
              throw failure(
                "PERMISSION",
                "Insufficient available owned option contracts in the verified trade mode",
                "not_sent",
              )
            }
          })
        }
      }
      if (order.side === "buy") {
        let valuation = order.limitPrice
        if (order.orderType === "market") {
          const currentQuote = yield* quote(refOf(instrument))
          yield* checked(() => {
            if (
              currentQuote.sourceAt === null
              || client.now() - currentQuote.sourceAt > 15_000
            ) {
              throw failure(
                "STALE",
                "Fresh OKX data is required for a market order",
                "not_sent",
              )
            }
          })
          valuation = currentQuote.ask
        }
        const snapshot = yield* balance()
        yield* checked(() => {
          if (
            valuation === null || new Decimal(valuation).lte(0)
          ) {
            throw failure(
              "NO_DATA",
              "A real buy valuation is required",
              "not_sent",
            )
          }
          const detail = rows(snapshot.details).find(row =>
            text(row, "ccy") === instrument.priceCurrency
          )
          const available = detail ? nullableDecimal(detail, "availBal") : null
          const cost = new Decimal(valuation).mul(order.quantity).mul(
            instrument.contractValue,
          )
          if (
            available === null || new Decimal(available).lt(cost)
          ) {
            throw failure(
              "PERMISSION",
              "Insufficient available demo cash for this order without borrowing",
              "not_sent",
            )
          }
        })
      }
      return { current, order, instrument }
    })
  const adapter: BrokerAdapter = {
    capabilities,
    connect: () =>
      Effect.gen(function*() {
        session = null
        Object.assign(capabilities, {
          kinds: [],
          canRead: false,
          canPlace: false,
          canCancel: false,
        })
        yield* checked(() => {
          if (
            !config.apiKey || !config.secretKey || !config
              .passphrase
          ) {
            throw failure("AUTH_REQUIRED", "OKX demo credentials are required")
          }
        })
        yield* client.synchronize()
        const data = yield* client.get("/api/v5/account/config", [], true)
        const current = yield* checked((): Session => {
          const row = only(rows(data))
          const mode = text(row, "acctLv")
          if (
            mode !== "1" && mode !== "2" && mode !== "3" && mode !== "4"
          ) throw failure("UNSUPPORTED", "Unsupported OKX account mode")
          const permissions = text(row, "perm").split(",")
          if (!permissions.includes("read_only")) {
            throw failure("PERMISSION", "OKX key lacks read permission")
          }
          const optionAuth = text(row, "opAuth")
          if (optionAuth !== "0" && optionAuth !== "1") {
            throw failure("NO_DATA", "Invalid OKX option permission")
          }
          return {
            accountId: nonempty(row, "uid"),
            mode,
            trade: permissions.includes("trade"),
            options: optionAuth === "1" && mode !== "1",
          }
        })
        const spot = yield* metadata.list("spot", true)
        let options: ReadonlyArray<Row> = []
        if (current.options) options = yield* metadata.list("option", true)
        yield* checked(() => {
          const kinds: Array<"spot" | "option"> = []
          if (spot.some(row => text(row, "state") === "live")) {
            kinds.push("spot")
          }
          if (options.some(row => text(row, "state") === "live")) {
            kinds.push("option")
          }
          session = current
          Object.assign(capabilities, {
            kinds,
            canRead: true,
            canPlace: current.trade && kinds.length > 0,
            canCancel: current.trade,
          })
        })
      }),
    search: query =>
      Effect.gen(function*() {
        yield* checked(() => {
          if (
            !Number.isInteger(query.limit)
            || query.limit < 1
            || query.limit > 50
            || query.text.length > 256
          ) {
            throw failure(
              "REJECTED",
              "Instrument search must be bounded to 1–50 results",
            )
          }
          if (query.kind === "stock") {
            throw failure("UNSUPPORTED", "OKX has no stock instruments")
          }
        })
        // A plain symbol query must not fan out into unrelated option families.
        const optionRequested = query.option
          || query.text.split("-").length === 5
        const kinds: ReadonlyArray<"spot" | "option"> = query
                .kind === "spot" || query.kind === "option"
          ? [query.kind]
          : optionRequested
          ? ["option"]
          : ["spot"]
        const matches: Instrument[] = []
        for (const kind of kinds) {
          // Connected accounts only surface instruments their account can actually trade.
          const tradable = yield* metadata
            .list(
              kind,
              true,
              query.option?.underlying,
            )
            .pipe(
              Effect.map(rows =>
                new Set(
                  rows.filter(row => text(row, "state") === "live").map(row =>
                    nonempty(row, "instId")
                  ),
                )
              ),
              Effect.catch(error =>
                error.code === "AUTH_REQUIRED"
                  ? Effect.succeed<Set<string> | null>(null)
                  : Effect.fail(error)
              ),
            )
          const data = yield* metadata.list(
            kind,
            false,
            query.option?.underlying,
          )
          yield* checked(() => {
            for (const row of data) {
              if (text(row, "state") !== "live") continue
              const instrument = normalizeInstrument(row)
              const filter = query.option
              if (
                !instrument.id.toLowerCase().includes(query.text.toLowerCase())
              ) continue
              if (tradable && !tradable.has(instrument.id)) continue
              if (
                filter && (!instrument.option
                  || (filter.underlying !== undefined && filter
                        .underlying !== instrument.option.underlying)
                  || (filter.expiry !== undefined && filter
                        .expiry !== instrument.option.expiry)
                  || (filter.strike !== undefined && !new Decimal(
                    filter.strike,
                  )
                    .eq(instrument.option.strike))
                  || (filter.right !== undefined
                    && filter.right !== instrument.option.right))
              ) continue
              matches.push(instrument)
            }
          })
        }
        return matches
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, query.limit)
      }),
    quote,
    account: () =>
      Effect.gen(function*() {
        const current = yield* requireSession()
        const snapshot = yield* balance()
        return yield* checked(() => {
          const equity = nullableDecimal(snapshot, "totalEq")
          return decode(Account, {
            venue: "okx",
            accountId: current.accountId,
            environment: "demo",
            equity: equity === null
              ? null
              : { amount: equity, currency: "USD" },
            dayPnl: null,
            available: rows(snapshot.details).flatMap(row => {
              const amount = nullableDecimal(row, "availBal")
              return amount === null
                ? []
                : [{ amount, currency: nonempty(row, "ccy") }]
            }),
            receivedAt: client.now(),
          })
        })
      }),
    positions,
    orders: () =>
      Effect.gen(function*() {
        const current = yield* requireSession()
        const result = new Map<string, OrderState>()
        const instruments = new Map<string, Instrument>()
        for (const type of current.options ? ["SPOT", "OPTION"] : ["SPOT"]) {
          for (
            const endpoint of [
              "/api/v5/trade/orders-pending",
              "/api/v5/trade/orders-history",
            ]
          ) {
            let cursor: string | null = null
            const seen = new Set<string>()
            const pages = endpoint.endsWith("orders-pending") ? 4 : 1
            for (let page = 0; page < pages; page++) {
              const query: Array<[string, string]> = [["instType", type], [
                "limit",
                "100",
              ]]
              if (cursor !== null) query.push(["after", cursor])
              const data = yield* client.get(endpoint, query, true)
              const pageRows = yield* checked(() => {
                if (data.length > 100) {
                  throw failure(
                    "NO_DATA",
                    "OKX order response exceeds its requested bound",
                  )
                }
                return rows(data)
              })
              for (const row of pageRows) {
                const identity = yield* checked(() => ({
                  id: nonempty(row, "instId"),
                  orderId: nonempty(row, "ordId"),
                }))
                yield* checked(() => {
                  if (seen.has(identity.orderId)) {
                    throw failure(
                      "NO_DATA",
                      "OKX order pagination repeated an order",
                    )
                  }
                  seen.add(identity.orderId)
                })
                let instrument = instruments.get(identity.id)
                if (!instrument) {
                  instrument = yield* metadata.qualify(
                    {
                      venue: "okx",
                      id: identity.id,
                    },
                    false,
                    true,
                  )
                  instruments.set(identity.id, instrument)
                }
                const qualified = instrument
                const state = yield* checked(() =>
                  normalizeOrder(row, current.accountId, qualified)
                )
                const old = result.get(state.venueOrderId!)
                if (!old || old.updatedAt <= state.updatedAt) {
                  result.set(state.venueOrderId!, state)
                }
              }
              if (
                pageRows.length < 100 || pages === 1
              ) break
              if (page === pages - 1) {
                return yield* Effect.fail(
                  failure(
                    "NO_DATA",
                    "OKX pending orders exceed the bounded complete snapshot; reconcile owned orders individually",
                  ),
                )
              }
              cursor = yield* checked(() => nonempty(pageRows.at(-1)!, "ordId"))
            }
          }
        }
        return [...result.values()].sort((a, b) => b.updatedAt - a.updatedAt)
      }),
    preview: input =>
      Effect.gen(function*() {
        const { order, instrument } = yield* verifyOrder(input)
        const currentQuote = yield* quote(refOf(instrument))
        return yield* checked(() => {
          const price = order.orderType === "limit"
            ? order.limitPrice
            : order.side === "buy"
            ? currentQuote.ask
            : currentQuote.bid
          if (price === null || new Decimal(price).lte(0)) {
            throw failure(
              "NO_DATA",
              "A real valuation is required for this order",
              "not_sent",
            )
          }
          if (
            currentQuote.sourceAt === null
            || client.now() - currentQuote.sourceAt > 15_000
          ) throw failure("STALE", "OKX quote is stale", "not_sent")
          return decode(Preview, {
            order,
            quote: currentQuote,
            projectedQuantity: order.quantity,
            maximumOutlay: {
              amount: plain(
                new Decimal(price)
                  .mul(order.quantity)
                  .mul(instrument.contractValue),
              ),
              currency: instrument.priceCurrency,
            },
            warnings: [
              order.orderType === "market"
                ? "Market outlay is an estimate, not a guaranteed fill; fees are additional."
                : "Premium/outlay excludes fees.",
              "External account activity can change available holdings; account-wide reservations cannot control other clients.",
            ],
          })
        })
      }),
    submit: (input, clientOrderId) =>
      Effect.gen(function*() {
        yield* checked(() => {
          if (!/^[A-Za-z0-9]{1,32}$/.test(clientOrderId)) {
            throw failure(
              "REJECTED",
              "OKX client order ID must be 1–32 alphanumeric characters",
              "not_sent",
            )
          }
        })
        const { order, current, instrument } = yield* verifyOrder(input).pipe(
          Effect.mapError(error =>
            failure(error.code, error.message, "not_sent")
          ),
        )
        const body: Record<string, string | boolean> = {
          instId: instrument.id,
          tdMode: instrument.kind === "spot"
            ? "cash"
            : current.mode === "4"
            ? "cross"
            : "isolated",
          clOrdId: clientOrderId,
          side: order.side,
          ordType: order.orderType,
          sz: order.quantity,
        }
        if (order.orderType === "limit") body.px = order.limitPrice!
        if (instrument.kind === "spot" && order.orderType === "market") {
          body.tgtCcy = "base_ccy"
          body.banAmend = true
        }
        const data = yield* client.post("/api/v5/trade/order", body)
        return yield* Effect.mapError(
          checked(() => {
            const row = only(rows(data))
            if (
              text(row, "sCode") !== "0"
              || text(row, "clOrdId") !== clientOrderId
            ) {
              throw failure(
                "NO_DATA",
                "Invalid OKX submission acknowledgement",
                "unknown",
              )
            }
            const venueOrderId = nonempty(row, "ordId")
            return decode(OrderState, {
              venue: "okx",
              accountId: current.accountId,
              instrument: refOf(instrument),
              clientOrderId,
              venueOrderId,
              status: "working",
              requestedQuantity: order.quantity,
              filledQuantity: "0",
              remainingQuantity: order.quantity,
              averageFillPrice: null,
              updatedAt: client.now(),
              reason: "Acknowledged by OKX; execution not yet observed.",
            })
          }),
          asUnknown,
        )
      }),
    cancel: (ref, cancelRequestId) =>
      Effect.gen(function*() {
        yield* requireSession(true)
        yield* checked(() => {
          if (!/^[A-Za-z0-9]{1,32}$/.test(cancelRequestId)) {
            throw failure("REJECTED", "Invalid cancel request ID", "not_sent")
          }
        })
        const state = yield* Effect.mapError(
          readOrder(ref),
          error => failure(error.code, error.message, "not_sent"),
        )
        if (isTerminalOrder(state.status)) {
          return state
        }
        const data = yield* client.post("/api/v5/trade/cancel-order", {
          instId: ref.instrument.id,
          ordId: state.venueOrderId,
        })
        return yield* checked(() => {
          const row = only(rows(data))
          if (
            text(row, "sCode") !== "0"
            || text(row, "ordId") !== state.venueOrderId
          ) {
            throw failure(
              "NO_DATA",
              "Invalid OKX cancellation acknowledgement",
              "unknown",
            )
          }
          return decode(OrderState, {
            ...state,
            status: "cancel_pending",
            updatedAt: client.now(),
            reason:
              "Cancellation acknowledged; reconcile final state and any racing fill.",
          })
        })
          .pipe(Effect.mapError(asUnknown))
      }),
    reconcile: readOrder,
    disconnect: () =>
      Effect.gen(function*() {
        session = null
        Object.assign(capabilities, {
          kinds: [],
          canRead: false,
          canPlace: false,
          canCancel: false,
        })
        yield* client.close()
      }),
  }
  return adapter
}
