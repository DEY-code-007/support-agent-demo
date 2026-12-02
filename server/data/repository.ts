// Repository interfaces. The agent tools only talk to these interfaces, so the
// in-memory implementation below can be replaced with a MongoDB-backed one
// (orders/customers/subscriptions/tickets collections) without touching tool code.

import type { Ticket, TicketStatus, TranscriptLine } from '../../shared/types.js';
import {
  createSeed,
  type Customer,
  type KnowledgeArticle,
  type Order,
  type ReturnRecord,
  type Shipment,
  type StoreSeed,
  type Subscription,
} from './seed.js';

export interface KnowledgeHit {
  article: KnowledgeArticle;
  score: number;
}

export interface StoreRepository {
  findOrder(orderNumber: string): Promise<Order | null>;
  findCustomer(customerId: string): Promise<Customer | null>;
  findShipment(trackingNumber: string): Promise<Shipment | null>;
  findSubscriptionByCustomer(customerId: string): Promise<Subscription | null>;
  updateSubscription(id: string, patch: Partial<Omit<Subscription, 'id' | 'customerId'>>): Promise<Subscription>;
  createReturn(record: Omit<ReturnRecord, 'id' | 'createdAt' | 'labelUrl'>): Promise<ReturnRecord>;
  searchKnowledge(query: string, limit?: number): Promise<KnowledgeHit[]>;
}

export interface TicketRepository {
  create(ticket: Omit<Ticket, 'id'>): Promise<Ticket>;
  list(): Promise<Ticket[]>;
  get(id: string): Promise<Ticket | null>;
  appendTranscript(id: string, line: TranscriptLine): Promise<Ticket>;
  setStatus(id: string, status: TicketStatus): Promise<Ticket>;
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'do', 'does', 'you', 'your', 'i', 'my', 'me', 'can', 'to', 'of', 'for',
  'and', 'or', 'it', 'in', 'on', 'how', 'what', 'with', 'be', 'have', 'there', 'any', 'offer',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

/** Small keyword scorer: tag phrase hits weigh more than body hits. Good enough for 5 articles. */
export function scoreArticle(article: KnowledgeArticle, query: string): number {
  const q = query.toLowerCase();
  const tokens = tokenize(query);
  let score = 0;
  for (const tag of article.tags) {
    if (q.includes(tag)) score += tag.includes(' ') ? 3 : 2;
    else if (tokens.some((t) => tag.startsWith(t) && t.length >= 4)) score += 1;
  }
  const body = `${article.title} ${article.body}`.toLowerCase();
  for (const t of tokens) if (body.includes(t)) score += 0.5;
  return score;
}

export class InMemoryStore implements StoreRepository {
  private data: StoreSeed;

  constructor(seed: StoreSeed = createSeed()) {
    this.data = structuredClone(seed);
  }

  reset(seed: StoreSeed = createSeed()): void {
    this.data = structuredClone(seed);
  }

  async findOrder(orderNumber: string): Promise<Order | null> {
    const normalized = orderNumber.replace(/^#/, '').trim();
    const order = this.data.orders.find((o) => o.number === normalized);
    return order ? structuredClone(order) : null;
  }

  async findCustomer(customerId: string): Promise<Customer | null> {
    const c = this.data.customers.find((x) => x.id === customerId);
    return c ? structuredClone(c) : null;
  }

  async findShipment(trackingNumber: string): Promise<Shipment | null> {
    const s = this.data.shipments.find((x) => x.trackingNumber === trackingNumber);
    return s ? structuredClone(s) : null;
  }

  async findSubscriptionByCustomer(customerId: string): Promise<Subscription | null> {
    const s = this.data.subscriptions.find((x) => x.customerId === customerId);
    return s ? structuredClone(s) : null;
  }

  async updateSubscription(
    id: string,
    patch: Partial<Omit<Subscription, 'id' | 'customerId'>>,
  ): Promise<Subscription> {
    const s = this.data.subscriptions.find((x) => x.id === id);
    if (!s) throw new Error(`Subscription ${id} not found`);
    Object.assign(s, patch);
    return structuredClone(s);
  }

  async createReturn(record: Omit<ReturnRecord, 'id' | 'createdAt' | 'labelUrl'>): Promise<ReturnRecord> {
    const id = `RMA-${5100 + this.data.returns.length + 1}`;
    const full: ReturnRecord = {
      ...record,
      id,
      createdAt: new Date().toISOString(),
      labelUrl: `https://returns.northwind-roasters.example/label/${id}`,
    };
    this.data.returns.push(full);
    return structuredClone(full);
  }

  async searchKnowledge(query: string, limit = 2): Promise<KnowledgeHit[]> {
    return this.data.knowledge
      .map((article) => ({ article, score: scoreArticle(article, query) }))
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((h) => ({ article: structuredClone(h.article), score: h.score }));
  }

  /** Test/inspection helper; not part of the repository interface. */
  snapshot(): StoreSeed {
    return structuredClone(this.data);
  }
}

export class InMemoryTickets implements TicketRepository {
  private tickets: Ticket[] = [];
  private counter = 1000;

  reset(): void {
    this.tickets = [];
    this.counter = 1000;
  }

  async create(ticket: Omit<Ticket, 'id'>): Promise<Ticket> {
    this.counter += 1;
    const full: Ticket = { ...ticket, id: `T-${this.counter}` };
    this.tickets.unshift(full);
    return structuredClone(full);
  }

  async list(): Promise<Ticket[]> {
    return structuredClone(this.tickets);
  }

  async get(id: string): Promise<Ticket | null> {
    const t = this.tickets.find((x) => x.id === id);
    return t ? structuredClone(t) : null;
  }

  async appendTranscript(id: string, line: TranscriptLine): Promise<Ticket> {
    const t = this.tickets.find((x) => x.id === id);
    if (!t) throw new Error(`Ticket ${id} not found`);
    t.transcript.push(line);
    t.updatedAt = line.at;
    if (line.role === 'human') t.status = 'pending_customer';
    if (line.role === 'customer' && t.status === 'pending_customer') t.status = 'open';
    return structuredClone(t);
  }

  async setStatus(id: string, status: TicketStatus): Promise<Ticket> {
    const t = this.tickets.find((x) => x.id === id);
    if (!t) throw new Error(`Ticket ${id} not found`);
    t.status = status;
    t.updatedAt = new Date().toISOString();
    return structuredClone(t);
  }
}
