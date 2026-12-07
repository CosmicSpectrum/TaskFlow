import { CheckCircleFilled, ExperimentOutlined, MinusCircleFilled } from '@ant-design/icons';
import type { Trace, TraceStep } from '@kb/shared';
import { Collapse, Steps } from 'antd';
import { z } from 'zod';

/*
 * The "Why?" panel. A step's output has no fixed shape in the contract, so every step shows its raw
 * output; `screen:<articleId>` steps with an `affected` flag also get a readable verdict.
 */
const VerdictSchema = z.object({
  affected: z.boolean(),
  reason: z.string().optional(),
  how: z.string().optional(),
});

export function screenVerdicts(trace: Trace) {
  return trace.flatMap((step) => {
    const verdict = VerdictSchema.safeParse(step.output);
    if (!step.name.startsWith('screen:') || !verdict.success) return [];
    const { affected, reason, how } = verdict.data;
    return [{ articleId: step.name.slice('screen:'.length), affected, why: reason ?? how ?? '' }];
  });
}

const tokens = (step: TraceStep) => (step.inputTokens ?? 0) + (step.outputTokens ?? 0);

function stepCost(step: TraceStep): string {
  const parts = [`${step.latencyMs.toLocaleString()} ms`];
  if (tokens(step) > 0) parts.push(`${tokens(step).toLocaleString()} tokens`);
  if (step.model) parts.push(step.model);
  return parts.join(' · ');
}

export function TracePanel({ trace }: { trace: Trace }) {
  const seconds = trace.reduce((sum, step) => sum + step.latencyMs, 0) / 1000;
  const total = trace.reduce((sum, step) => sum + tokens(step), 0);
  const verdicts = screenVerdicts(trace);
  return (
    <Collapse
      className="kb-trace"
      items={[
        {
          key: 'why',
          label: (
            <span>
              <ExperimentOutlined /> <b>Why?</b>{' '}
              <span className="kb-muted">
                How the agent got here · {seconds.toFixed(1)} s · {total.toLocaleString()} tokens
              </span>
            </span>
          ),
          children: (
            <>
              {verdicts.length > 0 && (
                <>
                  <h4>Candidate articles and verdicts</h4>
                  <ul className="kb-verdicts">
                    {verdicts.map((v) => (
                      <li key={v.articleId}>
                        {v.affected ? <CheckCircleFilled /> : <MinusCircleFilled />}
                        <span>
                          <span className="kb-id">{v.articleId}</span>{' '}
                          {v.affected ? 'Affected' : 'Not affected'}
                          {v.why && <span className="kb-muted"> — {v.why}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <h4>Pipeline steps</h4>
              <Steps
                orientation="vertical"
                size="small"
                current={trace.length}
                items={trace.map((step) => ({
                  title: step.name,
                  content: (
                    <>
                      <div className="kb-muted kb-mono">{stepCost(step)}</div>
                      <details>
                        <summary>Output</summary>
                        <pre>{JSON.stringify(step.output, null, 2)}</pre>
                      </details>
                    </>
                  ),
                }))}
              />
            </>
          ),
        },
      ]}
    />
  );
}
