/**
 * dsh-prompt-optimizer — type declarations for the host entry.
 * The browser half is a module-loader bundle (lib/client.js) with no
 * exported types.
 */
export interface PredictConfig {
  /** Dedicated fast provider for Tab prediction (optional; falls back to current default model). */
  provider?: string;
  /** Dedicated fast model id for Tab prediction (optional; falls back to current default model). */
  model?: string;
  /** Prediction request timeout in milliseconds (default: 12000). */
  timeoutMs?: number;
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
