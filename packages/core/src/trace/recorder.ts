import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { Trace, TraceStep } from '@kb/shared';

import { type Clock, systemClock } from '../deps.ts';
import { type TokenUsage, UsageCollector } from '../llm/usage.ts';

/** Default cap on a step's serialized output (characters of JSON). */
export const TRACE_OUTPUT_MAX_CHARS = 4000;

/** What a step function gets: pass `config` to every model `invoke` so usage is captured. */
export interface StepContext {
  /** Runnable config carrying the usage-collecting callback: `model.invoke(input, step.config)`. */
  readonly config: { callbacks: BaseCallbackHandler[] };
  /** Overrides the model name recorded for the step (default: the model(s) seen by the callback). */
  setModel(model: string): void;
  /** Adds usage reported outside LangChain callbacks. */
  addUsage(usage: TokenUsage): void;
  /** Overrides the recorded output (default: the step function's return value). */
  setOutput(output: unknown): void;
}

export interface StepOptions<T> {
  /** Model name to record when the step does not call a LangChain model itself. */
  model?: string;
  /** Maps the step result to what is recorded (e.g. ids instead of full chunks). */
  output?: (result: T) => unknown;
}

export interface TraceRecorderOptions {
  clock?: Clock;
  maxOutputChars?: number;
}

/**
 * Makes a value JSON-safe (Dates → ISO strings, undefined dropped) and bounded: if its JSON exceeds
 * `maxChars`, it is replaced by a string preview ending in `…[truncated N chars]`.
 */
export function truncateForTrace(value: unknown, maxChars = TRACE_OUTPUT_MAX_CHARS): unknown {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return String(value);
  }
  if (json === undefined) return null;
  if (json.length <= maxChars) return JSON.parse(json) as unknown;
  return `${json.slice(0, maxChars)}…[truncated ${json.length - maxChars} chars]`;
}

/**
 * Per-run trace shared by the answer graph and the change graph (D16): each `step` records name,
 * start time, latency, model, input / output / thinking tokens and a truncated output in the
 * `@kb/shared` `TraceStep` shape. `toJSON()` is what goes into the `trace` jsonb column of
 * `questions` / `proposals`.
 *
 * ```ts
 * const trace = new TraceRecorder({ clock: deps.clock });
 * const graded = await trace.step('grade', (s) =>
 *   deps.models.chat('grade').withStructuredOutput(GradeSchema).invoke(prompt, s.config));
 * await db.insert(questions).values({ …, trace: trace.toJSON() });
 * ```
 *
 * A failing step is recorded with `output: { error }` and the error is rethrown.
 */
export class TraceRecorder {
  readonly #steps: TraceStep[] = [];
  readonly #clock: Clock;
  readonly #maxOutputChars: number;

  constructor(options: TraceRecorderOptions = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#maxOutputChars = options.maxOutputChars ?? TRACE_OUTPUT_MAX_CHARS;
  }

  async step<T>(
    name: string,
    fn: (step: StepContext) => Promise<T> | T,
    options: StepOptions<T> = {},
  ): Promise<T> {
    const collector = new UsageCollector();
    const startedAt = this.#clock.now().toISOString();
    const start = performance.now();
    let model = options.model;
    let extraInput = 0;
    let extraOutput = 0;
    let extraThinking = 0;
    let output: { value: unknown } | undefined;
    const context: StepContext = {
      config: { callbacks: [collector] },
      setModel: (value) => {
        model = value;
      },
      addUsage: (usage) => {
        extraInput += usage.inputTokens;
        extraOutput += usage.outputTokens;
        extraThinking += usage.thinkingTokens;
      },
      setOutput: (value) => {
        output = { value };
      },
    };

    const record = (recorded: unknown) => {
      const seenModels = [...collector.models];
      const resolvedModel = model ?? (seenModels.length > 0 ? seenModels.join(',') : undefined);
      const usedTokens =
        collector.calls > 0 || extraInput > 0 || extraOutput > 0 || extraThinking > 0;
      const step: TraceStep = {
        name,
        startedAt,
        latencyMs: Math.max(0, Math.round(performance.now() - start)),
        ...(resolvedModel === undefined ? {} : { model: resolvedModel }),
        ...(usedTokens
          ? {
              inputTokens: collector.inputTokens + extraInput,
              outputTokens: collector.outputTokens + extraOutput,
              thinkingTokens: collector.thinkingTokens + extraThinking,
            }
          : {}),
        output: truncateForTrace(recorded, this.#maxOutputChars),
      };
      this.#steps.push(step);
    };

    try {
      const result = await fn(context);
      record(output ? output.value : options.output ? options.output(result) : result);
      return result;
    } catch (error) {
      record({ error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  /** Steps recorded so far, in completion order. */
  get steps(): readonly TraceStep[] {
    return this.#steps;
  }

  /** Total tokens over all steps. */
  get totalUsage(): TokenUsage {
    return this.#steps.reduce(
      (sum, s) => ({
        inputTokens: sum.inputTokens + (s.inputTokens ?? 0),
        outputTokens: sum.outputTokens + (s.outputTokens ?? 0),
        thinkingTokens: sum.thinkingTokens + (s.thinkingTokens ?? 0),
      }),
      { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 },
    );
  }

  /** Serializable copy for the `trace` jsonb columns. */
  toJSON(): Trace {
    return this.#steps.map((s) => ({ ...s }));
  }
}
