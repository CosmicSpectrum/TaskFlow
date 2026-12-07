import type { Trace, TraceStep } from '@kb/shared';
import { Collapse } from 'antd';

const OUTPUT_CHARS = 300;

/** A step's output has no fixed shape in the contract, so it is shown as shortened JSON. */
function shortOutput(output: unknown): string {
  const text = JSON.stringify(output) ?? '';
  return text.length > OUTPUT_CHARS ? `${text.slice(0, OUTPUT_CHARS)}…` : text;
}

function stepCost({
  latencyMs,
  inputTokens = 0,
  outputTokens = 0,
  thinkingTokens = 0,
}: TraceStep): string {
  const latency = `${latencyMs.toLocaleString()} ms`;
  const tokens = inputTokens + outputTokens + thinkingTokens;
  if (tokens === 0) return latency;
  const thinking = thinkingTokens > 0 ? ` (${thinkingTokens.toLocaleString()} thinking)` : '';
  return `${latency} · ${tokens.toLocaleString()} tokens${thinking}`;
}

/** The "Why?" panel: the pipeline steps behind a proposal. */
export function TracePanel({ trace }: { trace: Trace }) {
  return (
    <Collapse
      items={[
        {
          key: 'why',
          label: 'Why? How the agent got here',
          children: (
            <ol className="kb-trace">
              {trace.map((step, i) => (
                <li key={i}>
                  <b>{step.name}</b> <span className="kb-muted">{stepCost(step)}</span>
                  <div className="kb-mono kb-break">{shortOutput(step.output)}</div>
                </li>
              ))}
            </ol>
          ),
        },
      ]}
    />
  );
}
