/**
 * dsh-tab-predict — type declarations for the host entry.
 * The browser half is a module-loader bundle (lib/client.js) with no
 * exported types.
 */
export interface PredictConfig {
  /** Dedicated fast provider for Tab prediction (optional; falls back to current default model). */
  provider?: string;
  /** Dedicated fast model id for Tab prediction (optional; falls back to current default model). */
  model?: string;
  /** Opt out only on providers supporting the off effort level. */
  reasoningEffort?: 'off';
  /** Host inference timeout in whole milliseconds (1–2147483647, default 12000). */
  timeoutMs?: number;
  /** First nonblank text deadline in ms (4000, or explicit timeoutMs). */
  firstTextTimeoutMs?: number;
}

export interface PluginConfig {
  /** Optional configuration for Codex-style intent prediction. */
  predict?: PredictConfig;
  /** Shorthand override for `predict.provider`. */
  predictProvider?: string;
  /** Shorthand override for `predict.model`. */
  predictModel?: string;
}

export declare const name: string;
export declare const inject: string[];
export declare function apply(ctx: unknown, config?: PluginConfig): void;
