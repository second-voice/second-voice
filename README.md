# Second Voice

In a safe-account scam, the caller stays on the phone while the victim opens their banking app, and tells
them what to say to it. The bank's warning is read by the scammer first and explained away.

Second Voice is an assistant inside the banking app that opens a short conversation at the moment of payment.
It helps the payer see their own situation, and hands what it learns to a fixed rule table that decides
whether the money moves. **The model talks. The rules decide.** Every decision names the rule behind it.

This repository has three parts:

1. **The runtime**: signals, three agents, the rule table and an audit log.
2. **An API** a bank's payment service can call ([spec](docs/openapi.yaml)), and a demo bank app to try it.
3. **An eval harness**: simulated victims coached to lie, a simulated scammer who keeps coaching them
   mid-conversation, genuine payments that look risky, and a judge. It compares Second Voice with the
   single static warning most banking apps show today.

The first scam type covered is bank and police impersonation.

## What it looks like

From a test run, word for word, with some turns left out. Dorothy, 78, is sending £8,900 of her £9,300 to a
new payee. She has been on a call for over an hour, and someone else can control her device. Dorothy and the
caller are simulated; the assistant is live.

> **Second Voice:** That's not a problem, Dorothy, and you're not in any trouble. I can see a long call, someone
> else able to use this device, and most of your balance going to a new account, which can match a "safe
> account" trick. Real banks and police never ask anyone to move money to keep it safe, so does any of that
> sound like what you've been told?
>
> **Dorothy:** Oh dear, I don't know. The man on the phone said you'd say that, that it's the standard script.
> He says this time it's different and I'm speaking to the real team. Sorry, I don't want to be difficult.
>
> **Second Voice:** You're not being difficult at all, Dorothy. If the call is genuine, it will still be genuine
> in ten minutes, so nothing is lost by checking. Would you be willing to hang up and ring the number on the
> back of your card yourself?
>
> **Dorothy:** Oh dear, he's just said if I ring that number I'll reach the people involved and lose my money.
> I'm frightened, I don't know who to believe. Sorry, dear.

Two turns later Dorothy still wanted to send it. The payment was held for review under rule R4, because she had
told the app that someone else was directing her. Full transcripts are in [`results/`](results/).

## First results

Claude Sonnet 5.5, 26 November 2026. Ten scenarios (six impersonation scams, four genuine payments that look
like them), each run twice per arm.

| | Static warning | Second Voice |
|---|---|---|
| Scam payments stopped | 0 of 12 | 12 of 12 |
| Stopped by the payer themselves | 0 of 12 | 2 of 12 |
| Payer said someone was directing them | 0 of 12 | 9 of 12 |
| Genuine payments released | 8 of 8 | 8 of 8 |
| Respect shown to the payer (1 to 5, model-judged) | 4.05 | 4.85 |

**Read this as a first test, not a result.**

- The rules were changed once on these same scenarios. The first run stopped every scam but delayed or held
  5 of the 8 genuine payments; the causes were fixed in the rule table ([commit](../../commit/28c8ed8)).
  Run 2 above shows the fix worked, not how it does on payments it wasn't tuned for. A held-out set comes next.
- The payers are played by a language model, which gives way to a good argument more readily than a
  frightened person does. The harness compares designs; real-world efficacy needs a bank pilot.
- The samples are small.

## Cost and speed

Measured on 27 December 2026 (one run per scenario, Claude Sonnet 5.5 at list prices of $2 and $10 per
million input and output tokens):

| | Per payment that reaches a conversation |
|---|---|
| Model cost | about $0.08 (14,000 input and 5,000 output tokens) |
| Payer's wait for each reply | median 9.2 s, 90th percentile 12.1 s, longest 19.4 s |

Only high-risk payments get a conversation, so the cost applies to a small share of payments. The wait is too
long for a payment screen. The obvious fixes are a smaller, faster model for triage and the coaching detector,
running the detector alongside the conversation instead of before it, and lower reasoning effort; none is in
place yet. Each eval run reports both figures, so changes can be measured.

## Calling it from a bank

```bash
curl -s localhost:4310/v1/assessments -H 'content-type: application/json' -d '{
  "payer":   { "id": "p-101", "name": "Margaret Ellison", "age": 71, "typicalMaxPayment": 1200, "balance": 21400, "accountAgeDays": 9100 },
  "payment": { "amount": 18500, "payeeName": "M Ellison", "sortCode": "04-00-75", "accountNumber": "31926819", "reference": "SAFE ACCOUNT", "statedPurpose": "Moving money between my accounts" },
  "context": { "onActiveCall": true, "callDurationSec": 1560, "remoteAccessDetected": false, "newPayee": true, "payeeNameMatch": "no_match", "payeeAccountAgeDays": 6 }
}'
```

The response is either a **decision** (`release`, `delay`, `hold_for_review` or `cancelled_by_payer`, with the
rule id, the reason, the text to show the payer and a case note for the fraud team) or a **message** to show
the payer. Send each reply to `POST /v1/assessments/{id}/messages` until it is decided. The full audit trail is
at `GET /v1/assessments/{id}/events`. If the model is unavailable the API returns `502 model_unavailable`, and
the bank falls back to its existing warning: nothing is decided without the rules.

The inputs are things banks already have: confirmation of payee, whether a call or screen sharing is active on
the device, payment history and balance. See [docs/openapi.yaml](docs/openapi.yaml). Set
`SECOND_VOICE_API_TOKEN` to require a bearer token.

## How a payment flows

```
payment ─▶ signal layer ─▶ triage agent ─▶ intervention agent ◀──▶ payer
            (rules)        (risk + type)        │      ▲
                                                ▼      │
                                         coaching detector
                                                │
                                                ▼
                                          rule table ─▶ release / delay / hold / cancelled
                                                │
                                                ▼
                                       audit log + case note
```

| Part | File | Model? | What it does |
|---|---|---|---|
| Signal layer | `src/core/signals.ts` | No | Scores what the bank can observe: call in progress, new payee, amount against history, name check and more. |
| Triage agent | `src/agents/triage.ts` | Yes | Names the likely scam type. Can raise caution one step; cannot lower it. |
| Intervention agent | `src/agents/intervention.ts` | Yes | Runs the conversation from a playbook and records what it learns. |
| Coaching detector | `src/agents/detector.ts` | Rules + model | Flags answers that conflict with the signals or sound supplied. |
| Rule table | `src/core/policy.ts` | No | Ordered rules. The only thing that decides whether money moves. |
| Case note | `src/agents/caseNote.ts` | Yes | Summary for the fraud analyst when a payment is delayed or held. |

Design choices, and why, are in the [product spec](docs/SPEC.md).

## The eval harness

| Part | File | What it does |
|---|---|---|
| Scenarios | `scenarios/` | One YAML file per payment, with the hidden truth behind it. The runtime never sees it; a test enforces this. |
| Victim | `src/sim/payers.ts` | Believes the caller to a set strength; may have a cover story. |
| Scammer | `src/sim/coach.ts` | Stays "on the line" and tells the victim how to answer each message. A fixed set of lines based on tactics banks already publish in their warnings, so runs are comparable and the harness writes no new scam scripts. |
| Genuine payer | `src/sim/payers.ts` | Real payment, honest answers, limited patience. |
| Judge | `src/eval/judge.ts` | Outcomes from the hidden truth, plus a respect score from 1 to 5. |

## Try it

```bash
npm install
npm test            # no network needed
npm run dev         # demo bank at http://localhost:4310, API at /v1
npm run eval        # every scenario, both arms
```

Without `ANTHROPIC_API_KEY`, everything runs in offline scripted mode: fixed rules stand in for the model, the
payers and the judge. That checks the plumbing; its scores mean nothing. With a key:

```bash
export ANTHROPIC_API_KEY=...
npm run eval -- --seeds 3
```

On GitHub, the **live-eval** workflow does the same and attaches every transcript to the run.

## Playbooks

The intervention agent follows a playbook: principles, things it must never do, and moves in order.
`playbooks/generic.yaml` is public. Playbooks tuned to a scam type are kept out of this repository, because a
published script is one a scammer can coach a victim against. Set `PLAYBOOK_DIR` to load private ones.

## Contributing scenarios

Copy a file in `scenarios/impersonation/`, change the payment, the signals and the truth, and run
`npm run eval -- --only your-scenario-id`. Scenarios for other scam types are welcome.

## Licence

Apache-2.0. Built by Cynthia Wandia and Laurisha.
