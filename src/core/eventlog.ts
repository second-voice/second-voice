import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LogEvent } from './types';

// Append-only audit trail. Every signal, turn and decision is recorded so a
// reviewer can reconstruct why a payment was released, delayed or held.

export class EventLog {
  private events: LogEvent[] = [];

  constructor(private readonly file?: string) {
    if (file) mkdirSync(dirname(file), { recursive: true });
  }

  record(sessionId: string, type: LogEvent['type'], data: unknown): LogEvent {
    const event: LogEvent = { ts: new Date().toISOString(), sessionId, type, data };
    this.events.push(event);
    if (this.file) appendFileSync(this.file, JSON.stringify(event) + '\n');
    return event;
  }

  forSession(sessionId: string): LogEvent[] {
    return this.events.filter((e) => e.sessionId === sessionId);
  }
}
