import DecimalJs from "decimal.js"

// Canonical operands are bounded to 120 characters. Four-operand money/contract arithmetic stays exact without changing global decimal.js configuration.
export const Decimal = DecimalJs.clone({ precision: 512 })
export type Decimal = DecimalJs
