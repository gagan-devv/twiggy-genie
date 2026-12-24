import type { UserProfile } from '@twiggy/shared';
import { createInitialConstraints } from './constraints.js';
import type { AgentSession } from './types.js';

export class SessionStore {
  private readonly sessions = new Map<string, AgentSession>();

  private key(userId: string, sessionId: string): string {
    return `${userId}::${sessionId}`;
  }

  get(userId: string, sessionId: string): AgentSession | undefined {
    return this.sessions.get(this.key(userId, sessionId));
  }

  getOrCreate(userId: string, sessionId: string, profile: UserProfile): AgentSession {
    const k = this.key(userId, sessionId);
    const existing = this.sessions.get(k);
    if (existing) return existing;

    const session: AgentSession = {
      session_id: sessionId,
      user_id: userId,
      profile,
      constraints: createInitialConstraints(profile),
      history: [],
      restaurantsById: new Map(),
      dishesById: new Map(),
      cart: null,
      pendingConfirmation: null,
      lastOrder: null,
      lastReferencedDishIds: [],
      explicitUserAddresses: [],
      highValuePromptShown: false,
    };
    this.sessions.set(k, session);
    return session;
  }

  delete(userId: string, sessionId: string): boolean {
    return this.sessions.delete(this.key(userId, sessionId));
  }

  clear(): void {
    this.sessions.clear();
  }
}
