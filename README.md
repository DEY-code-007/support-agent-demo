# Northwind support agent

A small, working version of an AI support agent for a Shopify-style store: a customer chats in the storefront widget, an agent resolves the ticket with tools, risky changes wait for the customer to confirm them, and anything the agent can't or shouldn't finish lands in a human inbox with a summary.

**Live demo:** https://support-agent-demo-yi8e.onrender.com (free hosting, so the first load can take ~30 seconds while the server wakes up; runs in demo mode).

The store, **Northwind Roasters**, is made up: a specialty coffee shop with a few products, two customers, some orders and coffee subscriptions.

![Order lookup with the agent trace](docs/02-order-tracking-trace.png)

## Why I built it

I wanted to understand the agentic customer-experience pattern by building it, not by reading about it. The parts I think matter most:

- **Tools, not text.** The agent answers by calling real functions (look up an order, track a parcel, change a subscription), so the answer is grounded in data.
- **Secure actions.** Anything that changes the customer's account (skipping a delivery, starting a return) shows a confirm card in the chat and only runs after the customer says yes.
- **Guardrails in code.** The order lookup only returns data when the order number *and* the email match. That check lives in the tool, not in the prompt, so a confused model can't skip it.
- **Human handoff that saves time.** When the customer is angry, the request is outside policy, or verification fails twice, the agent creates a ticket with an AI summary, intent, sentiment, the actions it already took and a suggested next step. A teammate can reply from the inbox and the reply shows up in the customer's chat.
- **Observability from day one.** The middle pane streams every step: the plan, each tool call with its arguments and result, each guardrail check, the confirmation pause and the final reply.

## What's in the app

| Pane | What it shows |
| --- | --- |
| **Storefront chat** | The customer's widget. Suggested-prompt chips cover the demo scenarios in about 30 seconds. Confirm cards appear inline for secure actions. |
| **Agent trace** | A live, streamed log of each run, every step stamped with elapsed time. Tool calls show arguments, guardrails and the raw result. |
| **Inbox** | Handoff tickets with the AI summary, customer and verification status, intent, sentiment, priority, actions already taken, suggested next step and the transcript. Reply as a human or resolve. |

Light and dark themes, and a tabbed layout on phones.

| Confirm card (secure action) | Inbox ticket | Mobile |
| --- | --- | --- |
| ![Confirm card](docs/03-confirm-card.png) | ![Inbox ticket](docs/05-inbox-ticket.png) | ![Mobile](docs/10-mobile-confirm-card.png) |

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (React + TypeScript, Vite)"]
    Chat["Storefront chat"]
    Trace["Agent trace"]
    Inbox["Agent inbox"]
  end

  subgraph Server["Node + TypeScript (Express)"]
    API["/api/chat · /api/approvals<br/>NDJSON event stream"]
    Runtime["Run runtime<br/>(same event envelope for both modes)"]
    Live["Live mode<br/>@openai/agents Agent + Runner<br/>needsApproval → interruptions"]
    Demo["Demo mode<br/>deterministic local planner"]
    Tools["Tools (zod schemas)<br/>search_knowledge · lookup_order · track_shipment<br/>update_subscription* · start_return* · handoff_to_human"]
    Guards["Guardrails in code<br/>order verification · return window ·<br/>single-use customer confirmation"]
    Repo["Repository interfaces<br/>StoreRepository · TicketRepository"]
    Mem[("In-memory store<br/>(swap for MongoDB)")]
    Sessions[("Sessions in memory<br/>(swap for Redis)")]
  end

  OpenAI[("OpenAI API")]

  Chat -- "message / confirm" --> API
  API --> Runtime
  Runtime --> Live
  Runtime --> Demo
  Live --> OpenAI
  Live --> Tools
  Demo --> Tools
  Tools --> Guards
  Tools --> Repo --> Mem
  Runtime --> Sessions
  Runtime -- "trace events" --> Trace
  Runtime -- "messages, confirm cards" --> Chat
  Tools -- "handoff ticket" --> Inbox
  Inbox -- "human reply" --> Chat
```

`*` secure actions: they need the customer's confirmation before they run.

### How a secure action works

1. The agent (model or planner) decides to call `update_subscription` or `start_return`.
2. A policy precheck runs first (is the customer verified, is the return inside the window). If it fails, the tool runs straight away and returns the refusal reason, so the agent can explain it.
3. If the precheck passes, the run pauses. In live mode this is the SDK's own human-in-the-loop flow: the tool has `needsApproval`, the run returns `interruptions`, and the server keeps the paused `RunState`.
4. The customer sees a confirm card with the exact details. Their click calls `/api/approvals/:id`, which approves (or rejects) the interruption with `state.approve()` / `state.reject()` and resumes the run.
5. Defense in depth: the tool itself also refuses to run unless the customer confirmed **these exact arguments**, and each confirmation works once. A model that calls the tool directly, or replays it with different arguments, gets `approval_required` and nothing changes. The tests cover this.

### Data layer

All tools talk to `StoreRepository` and `TicketRepository` (`server/data/repository.ts`). The current implementation is in memory and seeded from `server/data/seed.ts` (dates are relative to "now", so the scenarios stay valid). Swapping in MongoDB means writing a `MongoStore` that implements the same interface (orders, customers, subscriptions, returns and tickets collections). No tool code changes.

## Running it

Requires Node 20+ (built and tested on Node 26).

```bash
npm install
npm run dev     # API on http://localhost:8787, app on http://localhost:5173
npm test        # vitest
npm run build   # typecheck (strict) + production build
```

Open <http://localhost:5173> and click the chips under the chat.

For a production-style single server: `npm run build && npm start`, then open <http://localhost:8787>.

## Modes

**Demo mode** (default, no API key needed). A deterministic local planner stands in for the model. It calls the *same* tools through the same dispatcher and emits the *same* trace events, so the UI, the guardrails, the confirm cards and the handoffs are identical to live mode. It handles these scenarios well:

| Chip | What happens |
| --- | --- |
| Where is order #1042? | Asks for the email, blocks a wrong email (guardrail), verifies the right one, tracks the parcel. |
| Skip my next delivery | Verifies the customer if needed, shows a confirm card, skips the delivery only after confirmation. |
| Return a broken grinder | Finds the grinder order, checks the return window, confirm card, opens a return with a prepaid label. |
| Angry customer | Detects the anger and the request for a person, hands off with a high-priority ticket. No order data is shared because the visitor isn't verified. |
| Refund outside policy | Verifies the order, checks the policy, sees it's 94 days old, hands off with a suggested goodwill gesture. |
| Grind options (FAQ) | Searches the help center and answers from the article. |

It also hands off after two failed verification attempts or two questions it can't answer. Outside these scenarios it is intentionally narrow: it is a rule-based stand-in, not a language model.

**Live mode.** Uses `@openai/agents` (OpenAI Agents SDK for TypeScript) with a real model. It turns on when:

- the server has `OPENAI_API_KEY` in its environment, or
- you paste a key in the settings drawer (key icon, top right).

A pasted key stays in the browser tab's memory. It is sent with each request in an `x-openai-key` header, used for that request's model provider only, and never written to disk, browser storage or logs. Reloading the page forgets it. SDK tracing export is disabled. Set `OPENAI_MODEL` to choose the model; otherwise the SDK default is used. The mode is always labeled in the top bar, and you can force demo mode in settings.

**Honest status:** I built live mode against the SDK's types and docs (version 0.23.1), and it typechecks, but I haven't run it against the API yet because I didn't have a key on this machine. Demo mode is what the tests and the screenshots exercise.

## Tests

`tests/agent.test.ts` (vitest, 14 tests):

- **Order-verification guardrail:** a wrong email returns no order data, a non-existent order gives the same answer (no probing), a match verifies the session and unlocks tracking, and two failures hand off.
- **Secure actions:** no confirmation means no change; a confirmation runs once and can't be replayed; a confirmation for one change can't authorize a different one; a rejected card executes nothing; an out-of-window return is refused even if approved; the demo return flow shows the card before anything runs.
- **Handoff summary:** facts (customer, verification, actions taken, transcript) come from the session, not from the model's claims; priority and unverified visitors are handled; the angry and out-of-policy flows create usable tickets.

## Project layout

```
server/
  index.ts              Express API, NDJSON streaming, mode selection
  agent/
    liveAgent.ts        OpenAI Agents SDK agent, tools, approvals, resume
    demoPlanner.ts      deterministic planner for demo mode
    runtime.ts          shared run envelope + event stream
    session.ts          session state, approval keys
  tools/
    schemas.ts          zod schemas + descriptions (shared by both modes)
    impl.ts             tool implementations, guardrails, dispatcher
    handoff.ts          ticket builder
  data/
    repository.ts       repository interfaces + in-memory implementation
    seed.ts             fictional store data
shared/types.ts         trace events, tickets (used by server and browser)
src/                    React app (chat, trace, inbox, settings)
tests/                  vitest
docs/                   screenshots
```

## What I'd do next for production

- **MongoDB** behind the existing repository interfaces, with indexes on order number + email and on ticket status/updatedAt.
- **Redis** for sessions (the paused `RunState` serializes with `state.toString()` and restores with `RunState.fromString`, so a confirm card would survive a server restart or a second instance), plus rate limits per IP and per session, and short-lived idempotency keys on secure actions.
- **Real verification:** a one-time code by email instead of order number + email, and the shop's customer session when the visitor is logged in.
- **Evals:** a fixed set of conversations (including adversarial ones like prompt injection in an order note) run on every prompt or model change, scoring tool choice, guardrail compliance, handoff precision and tone. The demo scenarios are a starting point.
- **Observability:** send the same trace events to OpenTelemetry, keep the SDK's tracing on in a controlled project, and track resolution rate, handoff rate and time to first human reply.
- **Real integrations:** the Shopify Admin API for orders and returns, the subscription app's API, and a carrier tracking API, each wrapped by the same tool interface.
- **Inbox:** assignment, SLAs, push updates over SSE or WebSockets instead of polling, and letting the human hand the conversation back to the agent.

## Shortcuts I took

- In-memory data and sessions; a restart resets everything (there is also a reset button).
- The inbox and the teammate replies use polling (every 2–2.5 s) instead of push.
- Verification is order number + email, which is fine for a demo but weaker than a one-time code.
- The frontend is a Vite SPA with an Express API rather than Remix / React Router framework mode, to keep the agent and streaming code front and center.
- The demo planner is regex-based. It is there so the product works without a key, not to compete with a model.
