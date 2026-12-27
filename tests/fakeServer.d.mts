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
    notebooks: Record<string, { id: string; title: string; emoji: string; sources: { id: string; title: string; content?: string; file?: boolean }[]; notes: { id: string; title: string; content: string }[] }[]>;
    questions: { notebook_id: string; question: string; conversation_id: string | null }[];
    counters: { registrations: number; refreshes: number; toolCalls: number; taskPolls: number };
    grants: Record<string, { accessExpiresAt: number; revoked: boolean; scope: string }>;
    requests: { method: string; name: string }[];
  };
  close(): Promise<void>;
}
export function startFakeServer(port?: number): Promise<FakeServer>;
export function approve(authorizationUrl: string): Promise<{ target: string; status: number; page: string }>;
