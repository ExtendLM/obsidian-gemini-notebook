export interface FakeServer {
  origin: string;
  resource: string;
  state: {
    extensionConnected: boolean;
    planLimitReached: boolean;
    approve: boolean;
    accessLifetimeSeconds: number;
    pollsBeforeDone: number;
    pageSize: number;
    notePageSize?: number;
    notebooks: Record<string, { id: string; title: string; emoji: string; sources: { id: string; title: string; content?: string; file?: boolean; url?: string }[]; notes: { id: string; title: string; content: string }[]; artifacts: { id: string; title: string; kind: string; lifecycle: string; request?: Record<string, unknown> }[] }[]>;
    documentParts: number;
    artifactChecksBeforeReady: number;
    failGeneration: boolean;
    questions: { notebook_id: string; question: string; conversation_id: string | null; source_ids: string[] | null }[];
    answers: Record<string, { answer: string; citations: { source: string; text: string }[] }>;
    chats: Record<string, { conversation_id: string; turns: { question: string; answer: string; citations: Record<string, unknown>[]; citation_mappings: Record<string, unknown>[] }[] }>;
    chatPageSize: number;
    sourcePageSize?: number;
    downloadDelayMs: number;
    studioConfig: unknown;
    studioConfigReads: number;
    counters: { registrations: number; refreshes: number; toolCalls: number; taskPolls: number };
    calls: Record<string, number>;
    grants: Record<string, { accessExpiresAt: number; revoked: boolean; scope: string }>;
    requests: { method: string; name: string }[];
  };
  close(): Promise<void>;
}
export function startFakeServer(port?: number): Promise<FakeServer>;
export function approve(authorizationUrl: string): Promise<{ target: string; status: number; page: string }>;
