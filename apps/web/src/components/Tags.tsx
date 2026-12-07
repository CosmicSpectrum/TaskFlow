import {
  ApiOutlined,
  CheckCircleFilled,
  ClockCircleFilled,
  CloseCircleFilled,
  EditFilled,
  FireFilled,
  InboxOutlined,
  InfoCircleFilled,
  KeyOutlined,
  MinusCircleFilled,
  PlusCircleFilled,
  QuestionCircleFilled,
  ThunderboltFilled,
  WarningFilled,
} from '@ant-design/icons';
import type {
  AnswerOutcome,
  ArticleCategory,
  ChangeSource,
  ChangeStatus,
  ChangeType,
  GapReason,
  ProposalStatus,
  ProposalType,
  VersionSource,
} from '@kb/shared';
import { Tag } from 'antd';
import type { ReactNode } from 'react';

import { semantic } from '../theme.ts';

interface PillProps {
  color: string;
  icon?: ReactNode;
  square?: boolean;
  children: ReactNode;
}

export function Pill({ color, icon, square, children }: PillProps) {
  return (
    <span
      className={square ? 'kb-pill square' : 'kb-pill'}
      style={{ color, background: `color-mix(in srgb, ${color} 13%, transparent)` }}
    >
      {icon}
      {children}
    </span>
  );
}

const PROPOSAL_TYPE: Record<ProposalType, [string, ReactNode]> = {
  create: ['Create', <PlusCircleFilled key="i" />],
  update: ['Update', <EditFilled key="i" />],
  archive: ['Archive', <InboxOutlined key="i" />],
};

export function TypeTag({ type }: { type: ProposalType }) {
  const [label, icon] = PROPOSAL_TYPE[type];
  return (
    <Pill color={semantic.proposalType[type]} icon={icon} square>
      {label}
    </Pill>
  );
}

/** "Outdated" is not a stored status (C4); it is shown next to "Pending" when computed. */
type ShownStatus = ProposalStatus | 'outdated';

const PROPOSAL_STATUS: Record<ShownStatus, [string, ReactNode]> = {
  pending: ['Pending', <ClockCircleFilled key="i" />],
  accepted: ['Accepted', <CheckCircleFilled key="i" />],
  rejected: ['Rejected', <CloseCircleFilled key="i" />],
  outdated: ['Outdated', <WarningFilled key="i" />],
  superseded: ['Superseded', <MinusCircleFilled key="i" />],
};

export function StatusTag({ status }: { status: ShownStatus }) {
  const [label, icon] = PROPOSAL_STATUS[status];
  return (
    <Pill color={semantic.proposalStatus[status]} icon={icon}>
      {label}
    </Pill>
  );
}

export function ChangeStatusTag({ status, count }: { status: ChangeStatus; count: number }) {
  const color = semantic.changeStatus[status];
  const [label, icon] = {
    received: ['Received', <ClockCircleFilled key="i" />],
    waiting_for_ai: ['Waiting for AI', <KeyOutlined key="i" />],
    processing: [
      'Processing…',
      <span key="i" className="kb-dot pulse" style={{ background: color, color }} />,
    ],
    proposed: [`Proposed (${count})`, <CheckCircleFilled key="i" />],
    no_impact: ['No impact', <MinusCircleFilled key="i" />],
    failed: ['Failed', <CloseCircleFilled key="i" />],
  }[status] as [string, ReactNode];
  return (
    <Pill color={color} icon={icon}>
      {label}
    </Pill>
  );
}

export function ChangeTypeTag({ type }: { type: ChangeType }) {
  const [label, icon] = {
    update: ['Update', <EditFilled key="i" />],
    new_feature: ['New feature', <ThunderboltFilled key="i" />],
    deprecation: ['Deprecation', <FireFilled key="i" />],
  }[type] as [string, ReactNode];
  return (
    <Pill color={semantic.changeType[type]} icon={icon} square>
      {label}
    </Pill>
  );
}

export function OutcomeTag({ outcome }: { outcome: AnswerOutcome }) {
  const [label, icon] = {
    answered: ['Answered', <CheckCircleFilled key="i" />],
    partial: ['Partially answered', <InfoCircleFilled key="i" />],
    declined: ['Not answered', <QuestionCircleFilled key="i" />],
  }[outcome] as [string, ReactNode];
  return (
    <Pill color={semantic.answer[outcome]} icon={icon}>
      {label}
    </Pill>
  );
}

export function GapReasonTag({ reason }: { reason: GapReason }) {
  return reason === 'not_covered' ? (
    <Pill color={semantic.answer.declined}>Not covered</Pill>
  ) : (
    <Pill color={semantic.answer.partial}>Couldn’t verify</Pill>
  );
}

export function VersionSourceTag({ source }: { source: VersionSource }) {
  const label = {
    seed: 'Seed',
    manual: 'Manual edit',
    proposal: 'Accepted proposal',
    rollback: 'Rollback',
  }[source];
  return <Pill color={semantic.versionSource[source]}>{label}</Pill>;
}

export function ChangeSourceTag({ source }: { source: ChangeSource }) {
  return (
    <Tag variant="filled" icon={source === 'feed' ? <ApiOutlined /> : <EditFilled />}>
      {source === 'feed' ? 'Feed' : 'Manual'}
    </Tag>
  );
}

const CATEGORY_COLOR: Record<ArticleCategory, string> = {
  Boards: 'blue',
  Views: 'purple',
  Automations: 'cyan',
  Integrations: 'gold',
  'Plans & Billing': 'green',
};

export function CategoryTag({ category }: { category: ArticleCategory }) {
  return (
    <Tag variant="filled" color={CATEGORY_COLOR[category]}>
      {category}
    </Tag>
  );
}
