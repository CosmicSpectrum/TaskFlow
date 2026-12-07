/**
 * What the runner needs from the system under test. Two implementations: `core-system.ts` (the real
 * `@kb/core` on a Postgres database) and `fake.ts` (`--fake`).
 */
import type { AskResponse, ProposalType } from '@kb/shared';

export interface CitedVersion {
  articleId: string;
  versionNo: number;
  title: string;
  bodyMd: string;
}

export interface PendingProposal {
  proposalId: string;
  type: ProposalType;
  articleId: string | null;
}

export interface AppliedChanges {
  changes: {
    changeId: string;
    status: string;
    proposals: number;
    droppedDrafts: string[];
  }[];
  accepted: PendingProposal[];
  /** Pending proposals whose accept threw, e.g. an outdated one. */
  notAccepted: (PendingProposal & { error: string })[];
}

/** One isolated knowledge base. */
export interface Sandbox {
  ask(question: string, conversationId?: string): Promise<AskResponse>;
  getVersion(versionId: string): Promise<CitedVersion | null>;
  /** Submits the changes in order, runs the change graph and accepts every pending proposal. */
  applyChanges(changeIds: string[]): Promise<AppliedChanges>;
  close(): Promise<void>;
}

export interface EvalSystem {
  /** A freshly seeded knowledge base. Without a name: the one shared by read-only questions. */
  openSandbox(name?: string): Promise<Sandbox>;
}
