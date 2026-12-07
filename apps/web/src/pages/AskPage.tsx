import {
  CheckCircleFilled,
  ClockCircleOutlined,
  KeyOutlined,
  LoadingOutlined,
  MessageOutlined,
  PlusOutlined,
  ReloadOutlined,
  SendOutlined,
} from '@ant-design/icons';
import { type AskResponse, type Conversation, LIMITS } from '@kb/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Input, Progress, Skeleton } from 'antd';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

import { type ApiError, retryAfterSeconds } from '../api/client.ts';
import { keys, useAsk, useConversation, useStatus } from '../api/queries.ts';
import { AiKeySteps } from '../components/AiKeyHelp.tsx';
import { EmptyState, LogoMark } from '../components/Brand.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { AnswerCard } from './AnswerCard.tsx';

const STEPS = ['Searching the articles', 'Checking sources', 'Verifying the answer'];
/** The API answers in one response, so the steps advance on a timer and stop at the last one. */
const STEP_AFTER_MS = [1500, 4000];

const PROMPTS = [
  'What’s the monthly automation limit on the Standard plan?',
  'Can I export a Timeline view to PDF?',
  'Can guests edit items on a shareable board?',
  'Does TaskFlow integrate with Salesforce?',
];

function Progressing() {
  const [stage, setStage] = useState(0);
  useEffect(() => {
    const timers = STEP_AFTER_MS.map((ms, i) => setTimeout(() => setStage(i + 1), ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <div className="kb-answer" role="status">
      <LogoMark size={22} />
      <ol className="kb-progress">
        {STEPS.map((step, i) => (
          <li key={step} className={i < stage ? 'done' : i === stage ? 'now' : ''}>
            {i < stage ? (
              <CheckCircleFilled />
            ) : i === stage ? (
              <LoadingOutlined />
            ) : (
              <span className="kb-dot" />
            )}
            {step}
            {i === stage && '…'}
          </li>
        ))}
      </ol>
    </div>
  );
}

interface RateLimitedProps {
  seconds: number;
  onDone: () => void;
  onRetry: () => void;
}

/** Counts down the server's `Retry-After`; at zero it calls `onDone` and offers to ask again. */
function RateLimited({ seconds, onDone, onRetry }: RateLimitedProps) {
  const [left, setLeft] = useState(seconds);
  const done = useEffectEvent(onDone);
  useEffect(() => {
    if (left <= 0) {
      done();
      return;
    }
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return (
    <Alert
      showIcon
      type="warning"
      icon={<ClockCircleOutlined />}
      title="Too many questions. Try again in a minute."
      description={
        <>
          {left > 0 ? `You can ask again in ${left} s.` : 'You can ask again now.'}
          <Progress
            percent={100 - (left / Math.max(seconds, 1)) * 100}
            strokeColor="var(--ant-color-warning)"
            showInfo={false}
          />
        </>
      }
      action={
        left <= 0 && (
          <Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>
            Ask again
          </Button>
        )
      }
    />
  );
}

function AskError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <Alert
      showIcon
      type="error"
      title="Something went wrong while answering"
      description={`${error.message} Nothing was lost.`}
      action={
        <Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>
          Try again
        </Button>
      }
    />
  );
}

export function AskPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const conversationId = params.get('c') ?? undefined;
  const queryClient = useQueryClient();
  const llmConfigured = useStatus().data?.llmConfigured !== false;

  const conversation = useConversation(conversationId);
  const ask = useAsk();
  const [draft, setDraft] = useState('');
  const [coolingDown, setCoolingDown] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const turns = conversation.data?.turns ?? [];
  const pending = ask.isPending || ask.isError ? ask.variables : undefined;
  const rateLimited = ask.error?.code === 'RATE_LIMITED';
  const blocked = !llmConfigured || ask.isPending || coolingDown;

  /** Show the new turn at once; the conversation query refreshes it later. */
  const remember = (question: string, response: AskResponse) => {
    const { conversationId: id, ...turn } = response;
    queryClient.setQueryData<Conversation>(keys.conversation(id), (current) => ({
      id,
      turns: [
        ...(current?.turns ?? []),
        { ...turn, question, createdAt: new Date().toISOString() },
      ],
    }));
    setParams({ c: id }, { replace: true });
    ask.reset();
  };

  const send = (text: string) => {
    const question = text.trim();
    if (!question) return;
    setDraft('');
    ask.mutate(
      { question, ...(conversationId && { conversationId }) },
      {
        onSuccess: (response) => remember(question, response),
        onError: (error) => {
          setDraft(question); // give the question back, so it can be edited or resent
          setCoolingDown(error.code === 'RATE_LIMITED');
        },
      },
    );
  };

  // A question typed on the Library page arrives in router state and is asked once. The timeout
  // makes React's double-mounted effects in development harmless.
  const handedOver = (location.state as { question?: string } | null)?.question;
  const askHandedOver = useEffectEvent((question: string) => {
    void navigate(location.pathname + location.search, { replace: true, state: null });
    send(question);
  });
  useEffect(() => {
    if (!handedOver) return;
    const timer = setTimeout(() => askHandedOver(handedOver), 0);
    return () => clearTimeout(timer);
  }, [handedOver]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, pending, ask.isError]);

  const startOver = () => {
    ask.reset();
    setCoolingDown(false);
    setDraft('');
    setParams({});
  };

  return (
    <Page
      title="Ask"
      documentTitle="Ask"
      narrow
      subtitle="Answers come only from the help-center articles, with citations."
      extra={
        <Button icon={<PlusOutlined />} onClick={startOver} disabled={ask.isPending}>
          New conversation
        </Button>
      }
    >
      <div className="kb-thread" aria-live="polite">
        {conversation.isError && (
          <LoadError error={conversation.error} onRetry={() => void conversation.refetch()} />
        )}
        {conversationId && conversation.isPending && <Skeleton active />}
        {turns.map((turn) => (
          <div key={turn.questionId} className="kb-turn">
            <div className="kb-bubble">{turn.question}</div>
            <AnswerCard turn={turn} />
          </div>
        ))}

        {pending && (
          <div className="kb-turn">
            <div className="kb-bubble">{pending.question}</div>
            {ask.isPending && <Progressing />}
            {ask.error && rateLimited && (
              <RateLimited
                seconds={retryAfterSeconds(ask.error)}
                onDone={() => setCoolingDown(false)}
                onRetry={() => send(pending.question)}
              />
            )}
            {ask.error && !rateLimited && (
              <AskError error={ask.error} onRetry={() => send(pending.question)} />
            )}
          </div>
        )}

        {!llmConfigured && (
          <div className="kb-card">
            <EmptyState icon={<KeyOutlined />} title="Ask needs an AI key" action={<AiKeySteps />}>
              Knowledge Brain is running without an API key, so it can’t answer questions yet.
              Browsing, editing and history still work.
            </EmptyState>
          </div>
        )}
        {llmConfigured && !conversationId && !pending && (
          <EmptyState
            icon={<MessageOutlined />}
            title="Ask your first question"
            action={
              <div className="kb-prompts">
                {PROMPTS.map((prompt) => (
                  <Button key={prompt} shape="round" onClick={() => send(prompt)}>
                    {prompt}
                  </Button>
                ))}
              </div>
            }
          >
            Try one of these. Every claim in the answer links back to the article it came from.
          </EmptyState>
        )}
        <div ref={endRef} />
      </div>

      <form
        className="kb-composer"
        onSubmit={(event) => {
          event.preventDefault();
          send(draft);
        }}
      >
        <div className="kb-card">
          <Input.TextArea
            variant="borderless"
            autoSize={{ minRows: 1, maxRows: 4 }}
            maxLength={LIMITS.questionMaxChars}
            aria-label="Your question"
            placeholder={
              !llmConfigured
                ? 'Add an API key to ask questions'
                : coolingDown
                  ? 'Try again shortly…'
                  : turns.length > 0
                    ? 'Ask a follow-up…'
                    : 'Ask a question about TaskFlow…'
            }
            disabled={blocked}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onPressEnter={(event) => {
              if (event.shiftKey) return;
              event.preventDefault();
              if (!blocked) send(draft);
            }}
          />
          <Button
            type="primary"
            shape="circle"
            htmlType="submit"
            aria-label="Send"
            icon={<SendOutlined />}
            disabled={blocked || !draft.trim()}
          />
        </div>
      </form>
    </Page>
  );
}
