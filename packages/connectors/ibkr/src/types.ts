import type { OrderState } from "@heads-up/contracts"
import type { Execution, IBApi } from "@stoqey/ib"

export interface IbkrConfig {
  readonly host: string
  readonly port: number
  readonly clientId: number
  readonly accountId: string
  /** Operator attestation after inspecting the actual Gateway PAPER session, not inferred from port or account prefix. */
  readonly paperVerified: boolean
  readonly readWriteVerified: boolean
  readonly marketDataType?: 1 | 2 | 3 | 4
  readonly timeoutMs?: number
  readonly reconnectAttempts?: number
}
type VendorMethods = Pick<
  IBApi,
  | "connect"
  | "disconnect"
  | "reqIds"
  | "reqManagedAccts"
  | "reqAccountSummary"
  | "cancelAccountSummary"
  | "reqPnL"
  | "cancelPnL"
  | "reqAccountUpdates"
  | "reqPositions"
  | "cancelPositions"
  | "reqMatchingSymbols"
  | "reqContractDetails"
  | "reqSecDefOptParams"
  | "reqMktData"
  | "cancelMktData"
  | "reqMarketDataType"
  | "reqMarketRule"
  | "placeOrder"
  | "cancelOrder"
  | "reqOpenOrders"
  | "reqAllOpenOrders"
  | "reqCompletedOrders"
  | "reqExecutions"
  | "reqScannerParameters"
  | "reqScannerSubscription"
  | "cancelScannerSubscription"
  | "reqHistoricalData"
  | "cancelHistoricalData"
>
export type IbkrTransport =
  & {
    [Key in keyof VendorMethods]: (
      ...args: Parameters<VendorMethods[Key]>
    ) => unknown
  }
  & {
    on(event: string, listener: (...args: unknown[]) => void): unknown
    off(event: string, listener: (...args: unknown[]) => void): unknown
  }
export interface Reservation {
  readonly accountId: string
  readonly clientId: number
  readonly clientOrderId: string
  readonly minimum: number
  readonly payloadHash: string
}
export interface JournalEntry {
  readonly state: OrderState
  readonly permId: number | null
  readonly executions: ReadonlyArray<Execution>
  /** Vendor action of this order; sells reserve held units, buys do not. Unknown on legacy journals. */
  readonly action?: "BUY" | "SELL" | undefined
}
export interface IbkrJournal {
  load(): Promise<ReadonlyArray<JournalEntry>>
  /** Atomically upsert one full order record; resolve only after durable commit. */
  save(entry: JournalEntry): Promise<void>
}
export interface IbkrDependencies {
  /** Atomically persist a never-reused ID and payload binding BEFORE dispatch. Existing reservations return fresh:false. */
  readonly reserveOrderId: (
    reservation: Reservation,
  ) => Promise<{ readonly orderId: number; readonly fresh: boolean }>
  readonly journal: IbkrJournal
  readonly transportFactory?: (config: IbkrConfig) => IbkrTransport
  readonly now?: () => number
}
