/** Machine-readable error codes. Switch on `error.code` to drive your UI. */
export type TaoIntentsErrorCode =
  | "INVALID_PARAMS"
  | "UNSUPPORTED_ROUTE"
  | "QUOTER_ERROR"
  | "QUOTER_FORBIDDEN"
  | "QUOTER_UNREACHABLE"
  | "API_KEY_AUTH_FAILED"
  | "QUOTE_EXPIRED"
  | "INDICATIVE_QUOTE"
  | "INSUFFICIENT_BALANCE"
  | "INSUFFICIENT_GAS"
  | "SWAP_QUOTE_FAILED"
  | "USER_REJECTED"
  | "CONTRACT_REVERT"
  | "TRANSACTION_REVERTED"
  | "WALLET_ERROR"
  | "SUBSTRATE_ERROR"
  | "EVM_CALL_FAILED"
  | "ORDER_NOT_FOUND"
  | "OUTPUT_BELOW_MINIMUM"
  | "TRANSACTION_REPLACED"
  | "ABORTED"
  | "TIMEOUT";

export class TaoIntentsError extends Error {
  readonly code: TaoIntentsErrorCode;
  /**
   * Set by `execute` when the failure happened *after* its USDC approval was mined. The approval is
   * not wasted: the allowance stays, so calling `execute` again won't ask the user to approve again.
   */
  approvalTxHash?: `0x${string}`;

  constructor(code: TaoIntentsErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export function isTaoIntentsError(error: unknown): error is TaoIntentsError {
  return error instanceof TaoIntentsError;
}

/** A parameter was malformed (bad address, non-positive amount, past deadline...). */
export class InvalidParamsError extends TaoIntentsError {
  constructor(message: string) {
    super("INVALID_PARAMS", message);
  }
}

/**
 * The TAO.com auth service refused the API key (`status` 401: wrong key or secret, or a revoked key), or couldn't be
 * reached (`status` undefined). It carries no cause and none of the service's reply, so the key never ends up in it.
 */
export class ApiKeyAuthError extends TaoIntentsError {
  readonly status: number | undefined;
  constructor(message: string, options: { status?: number } = {}) {
    super("API_KEY_AUTH_FAILED", message);
    this.status = options.status;
  }
}

/** The route (chains / tokens) can't be served by the SDK. */
export class UnsupportedRouteError extends TaoIntentsError {
  constructor(message: string) {
    super("UNSUPPORTED_ROUTE", message);
  }
}

export interface QuoterFailure {
  solverId?: number;
  kind?: string;
  code?: string;
  httpStatus?: number;
  [key: string]: unknown;
}

/** The Quoter API did not return a quote. Never open an intent after this. */
export class QuoterError extends TaoIntentsError {
  /** HTTP status, or 0 for network failures / timeouts. */
  readonly status: number;
  /** The API's `error` string, e.g. `ALL_SOLVERS_FAILED`, `RATE_LIMITED`, `SETTLER_PAUSED`. */
  readonly apiError: string | undefined;
  readonly failures: QuoterFailure[];
  /** True when retrying the same request shortly may succeed. */
  readonly retryable: boolean;
  /** True when the Intents contract on this route is paused. */
  readonly paused: boolean;
  /**
   * True when the request was refused (HTTP 403) or never got a response in a browser.
   * Often means the quote service blocks this site's origin; contact TAO to get it allow-listed.
   */
  readonly blocked: boolean;

  constructor(init: {
    code?: "QUOTER_ERROR" | "QUOTER_FORBIDDEN" | "QUOTER_UNREACHABLE";
    status: number;
    apiError?: string;
    message: string;
    failures?: QuoterFailure[];
    retryable: boolean;
    cause?: unknown;
  }) {
    super(init.code ?? "QUOTER_ERROR", init.message, { cause: init.cause });
    this.status = init.status;
    this.apiError = init.apiError;
    this.failures = init.failures ?? [];
    this.retryable = init.retryable;
    this.paused = init.apiError === "SETTLER_PAUSED";
    this.blocked = init.code === "QUOTER_FORBIDDEN" || init.code === "QUOTER_UNREACHABLE";
  }
}

/** The quote's `validUntil` has passed. Request a new quote. */
export class QuoteExpiredError extends TaoIntentsError {
  constructor(message = "The quote has expired. Request a new quote and try again.") {
    super("QUOTE_EXPIRED", message);
  }
}

/** A quote requested without `user` is only indicative and can't be used to open an order. */
export class IndicativeQuoteError extends TaoIntentsError {
  constructor() {
    super(
      "INDICATIVE_QUOTE",
      "This quote was requested without a `user` address, so it is indicative only. Request a quote with `user` set to open an intent.",
    );
  }
}

export class InsufficientBalanceError extends TaoIntentsError {
  readonly required: bigint;
  readonly available: bigint;
  constructor(required: bigint, available: bigint, symbol: string, decimals: number) {
    super(
      "INSUFFICIENT_BALANCE",
      `Insufficient ${symbol} balance: need ${formatAmount(required, decimals)}, have ${formatAmount(available, decimals)}.`,
    );
    this.required = required;
    this.available = available;
  }
}

/**
 * A non-USDC input can't be priced into USDC: the Uniswap pool has no liquidity, the RPC failed, or the
 * resulting floor is far below what the quote promised. Nothing was sent.
 */
export class SwapQuoteError extends TaoIntentsError {
  constructor(message: string, cause?: unknown) {
    super("SWAP_QUOTE_FAILED", message, { cause });
  }
}

export class InsufficientGasError extends TaoIntentsError {
  constructor(cause?: unknown) {
    super("INSUFFICIENT_GAS", "The wallet doesn't have enough native token to pay for gas.", { cause });
  }
}

/** The user dismissed the wallet prompt. */
export class UserRejectedError extends TaoIntentsError {
  constructor(cause?: unknown) {
    super("USER_REJECTED", "The request was rejected in the wallet.", { cause });
  }
}

/** A contract call was rejected during simulation. `errorName` is the Solidity custom error. */
export class ContractRevertError extends TaoIntentsError {
  readonly errorName: string | undefined;
  constructor(errorName: string | undefined, message: string, cause?: unknown) {
    super("CONTRACT_REVERT", message, { cause });
    this.errorName = errorName;
  }
}

/** The transaction was mined but reverted. */
export class TransactionRevertedError extends TaoIntentsError {
  readonly txHash: `0x${string}`;
  constructor(txHash: `0x${string}`, what: string) {
    super("TRANSACTION_REVERTED", `The ${what} transaction reverted on-chain (${txHash}).`);
    this.txHash = txHash;
  }
}

export class WalletError extends TaoIntentsError {
  constructor(message: string, cause?: unknown) {
    super("WALLET_ERROR", message, { cause });
  }
}

/**
 * Signing or submitting the Substrate extrinsic failed, or it was included but failed on-chain.
 * `dispatchError` is the runtime's `pallet.Error` string when it came from the chain.
 */
export class SubstrateError extends TaoIntentsError {
  readonly dispatchError: string | undefined;
  /** Set once the extrinsic was signed: it may still land if it was already broadcast. */
  readonly extrinsicHash: `0x${string}` | undefined;
  constructor(message: string, options: { cause?: unknown; dispatchError?: string; extrinsicHash?: `0x${string}` } = {}) {
    super("SUBSTRATE_ERROR", message, { cause: options.cause });
    this.dispatchError = options.dispatchError;
    this.extrinsicHash = options.extrinsicHash;
  }
}

/**
 * The Substrate batch ran but the intent was not opened: the EVM call inside it reverted, or no `Open` event
 * came out of it. A revert doesn't roll the batch back (the extrinsic still succeeds), so what the batch had
 * already moved stays moved: for a native input the TAO funded for it stays at the account's EVM address
 * (the next batch reuses it); for alpha, `strandedAlpha` names the stake now parked at the account's EVM mirror,
 * which `recoverStake` returns to the coldkey.
 */
export class EvmCallFailedError extends TaoIntentsError {
  readonly extrinsicHash: `0x${string}` | undefined;
  /** The raw `evm.ExecutedFailed` event data, when that is how the failure showed. */
  readonly details: unknown;
  /** Alpha input only: the subnet and hotkey of the stake left at the mirror. Pass them to `recoverStake`. */
  readonly strandedAlpha: { netuid: number; hotkey: `0x${string}` } | undefined;
  constructor(message: string, extrinsicHash?: `0x${string}`, details?: unknown, strandedAlpha?: { netuid: number; hotkey: `0x${string}` }) {
    super("EVM_CALL_FAILED", message);
    this.extrinsicHash = extrinsicHash;
    this.details = details;
    this.strandedAlpha = strandedAlpha;
  }
}

export class OrderNotFoundError extends TaoIntentsError {
  constructor(message: string) {
    super("ORDER_NOT_FOUND", message);
  }
}

export class AbortedError extends TaoIntentsError {
  /**
   * Set if the abort happened after a transaction was already sent. That transaction is NOT cancelled;
   * use `getOrderByTransaction` with this hash to recover the order if it lands.
   */
  readonly txHash: `0x${string}` | undefined;
  constructor(message?: string, txHash?: `0x${string}`) {
    super(
      "ABORTED",
      message ??
        (txHash
          ? `Stopped waiting, but transaction ${txHash} was already sent and may still be mined.`
          : "The operation was aborted."),
    );
    this.txHash = txHash;
  }
}

/** The quote's output is below the caller's minimum (`minOutputAmount` / `slippageBps`). Nothing was sent. */
export class OutputBelowMinimumError extends TaoIntentsError {
  readonly quoted: bigint;
  readonly minimum: bigint;
  constructor(quoted: bigint, minimum: bigint) {
    super(
      "OUTPUT_BELOW_MINIMUM",
      `The quoted output (${quoted}) is below the minimum you set (${minimum}). Nothing was sent; request a new quote.`,
    );
    this.quoted = quoted;
    this.minimum = minimum;
  }
}

/** The transaction was cancelled or replaced by a different one (e.g. from the wallet's "cancel"). */
export class TransactionReplacedError extends TaoIntentsError {
  readonly reason: "cancelled" | "replaced";
  readonly originalTxHash: `0x${string}`;
  readonly replacementTxHash: `0x${string}`;
  constructor(reason: "cancelled" | "replaced", originalTxHash: `0x${string}`, replacementTxHash: `0x${string}`, what: string) {
    super(
      "TRANSACTION_REPLACED",
      `The ${what} transaction was ${reason} (replaced by ${replacementTxHash}). No intent was opened by it.`,
    );
    this.reason = reason;
    this.originalTxHash = originalTxHash;
    this.replacementTxHash = replacementTxHash;
  }
}

export class TimeoutError extends TaoIntentsError {
  constructor(message: string) {
    super("TIMEOUT", message);
  }
}

/** Human-readable explanations for the Intents contract's custom errors. */
export const REVERT_MESSAGES: Record<string, string> = {
  EnforcedPause: "The Intents contract is paused. Please try again later.",
  FullSettler__InvalidOrderDataType: "The order data type doesn't match the contract. This is an SDK bug; please report it.",
  FullSettler__InvalidOrderUser: "The order's user must be the connected wallet address.",
  FullSettler__InvalidInputToken: "The input token is not USDC on the origin chain.",
  FullSettler__InvalidAmount: "The input amount must be greater than zero.",
  FullSettler__TimestampPassed: "The fill deadline has already passed. Request a new quote.",
  FullSettler__FillDeadlineTooFar: "The fill deadline is more than 1 day in the future.",
  FullSettler__DestinationSettlerNotSet: "The destination chain is not supported from this origin chain.",
  FullSettler__NonCanonicalRecipient: "The recipient is not a valid address.",
  FullSettler__InvalidRefundTo: "The refund address can't be the zero address or the Intents contract itself.",
  FullSettler__ProtocolFeeExceedsMax:
    "The protocol fee changed since the quote was requested. Request a new quote.",
  FullSettler__InvalidCall: "The order was rejected by the contract (invalid swap fields or native value sent).",
  FullSettler__SwapRouterNotSet: "Swapping this token isn't enabled on this chain yet. Pay with USDC instead.",
  FullSettler__SwapAmountTooLow:
    "The swap into USDC returned less than the minimum. The price moved; request a new quote, or raise the swap slippage.",
  SubtensorStakingLib__LowerThanExpectedTaoAfterUnstake:
    "Unstaking the alpha returned less TAO than the minimum. The price moved; request a new quote, or raise the swap slippage.",
  SubtensorStakingLib__InvalidAmount: "The stake amount was rejected by the Subtensor staking precompile.",
  // V2 settlers only.
  FullSettlerV2__InvalidDelivery: "The order's delivery fields were rejected by the contract. This is an SDK bug; please report it.",
  FullSettler__SwapInputNotFullySpent:
    "The swap into USDC couldn't use the whole input: the pool ran out of liquidity at this price. Request a new quote, or pay a smaller amount.",
  SubtensorStakingLib__PartialUnstake:
    "The subnet pool could only sell part of the alpha. Request a new quote, or pay a smaller amount.",
  // wstTao / wstAlpha vaults (redeem to native TAO).
  ZeroUnitsOutstanding: "The wst vault is empty: there is nothing to redeem.",
  VaultInsolvent: "The wst vault has no stake backing its units right now. Redeeming is blocked until it recovers.",
  TaoRecoveryMode: "The wstAlpha vault is in TAO recovery mode: redeeming to TAO through the pool is disabled.",
  HotkeyMigrationPending: "The wst vault is moving to a new validator. Try again once the migration completes.",
  HotkeyMigrationIncomplete: "The wst vault is moving to a new validator. Try again once the migration completes.",
  HotkeyMigrationNotReady: "The wst vault is moving to a new validator. Try again once the migration completes.",
  InsufficientTaoOut: "The redeem would pay less TAO than the minimum. The rate moved; estimate again, or raise the slippage.",
  InsufficientStakeOut: "The redeem would unstake less than the minimum. The vault rate moved; estimate again, or raise the slippage.",
  AmountBelowMinStake: "The amount is below the chain's minimum stake, or would leave less than it in the vault. Redeem more, or all of it.",
  AmountExceedsUint64: "The amount is too large to unstake in one redeem. Redeem it in smaller parts.",
  NegligibleAmount: "The amount is too small to redeem.",
  ZeroAlphaOut: "The amount is too small: it converts to 0 alpha.",
  ZeroTaoOut: "The amount is too small: selling it returns 0 TAO.",
};

/** Explanations for revert strings from contracts the settler calls (matched on the exact text). */
export const REVERT_REASONS: Record<string, string> = {
  // Uniswap SwapRouter02, when the swap into USDC would return less than the order's floor.
  "Too little received":
    "The swap into USDC would return less than the minimum. The price moved or the quote is stale; request a new quote, or raise `swapSlippageBps`.",
  STF: "The token transfer failed: check the balance, the allowance, and that the token doesn't charge a fee on transfer.",
};

function formatAmount(value: bigint, decimals: number): string {
  const s = value.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  let frac = s.slice(s.length - decimals);
  while (frac.endsWith("0")) frac = frac.slice(0, -1);
  return frac ? `${whole}.${frac}` : whole;
}
