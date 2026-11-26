# Second Voice

When someone is being scammed into sending money, there is usually a voice on the phone telling them what to
do and what to say to their bank. Second Voice is the other voice: an assistant inside the banking app that
opens a short conversation at the moment of payment, helps the payer see their own situation, and hands the
facts to a rules engine that decides whether the money moves.

This repository contains two things:

1. **The runtime**: a signal layer, three agents, a deterministic policy engine and an audit log, wired into
   a mock bank app so you can try it.
2. **The eval harness**: simulated victims who have been coached to lie, a simulated scammer who keeps
   coaching them mid-conversation, legitimate payers whose payments look risky, and a judge. It compares
   Second Voice with the static warning most banking apps show today.

The first scam type covered is bank and police impersonation, the "move your money to a safe account" scam.

## Status

- The pipeline runs end to end and is covered by tests.
- **First live runs: 26 November 2026**, Claude Sonnet 5.5, 10 scenarios × 2 seeds per arm. Transcripts and
  scoreboards are in `results/`.
  - Run 1 stopped every scam payment but held or delayed 5 of 8 legitimate ones. The causes were in the policy
    rules, not the conversation, and were fixed (see the commit "Cut false holds on legitimate payments").
  - Run 2: scam payments stopped 12/12 (static warning: 0/12); payer chose to cancel 2/12; legitimate payments
    released 8/8; dignity 4.85 against 4.05 for the static warning.
  - These scenarios were used to fix the rules, so they are no longer a clean test. Treat run 2 as a check that
    the fix worked, and expect a held-out scenario set to score lower.
- Without an API key everything runs in *offline scripted mode*: fixed-rule stubs stand in for the model, the
  victims and the judge. That mode checks the plumbing. Its scores are not evidence of anything.

## Try it

```bash
npm install
npm test            # 10 tests, no network
npm run dev         # demo bank at http://localhost:4310
npm run eval        # offline scripted run of every scenario, both arms
```

To use a model, copy `.env.example` to `.env`, set `ANTHROPIC_API_KEY`, and export it before running:

```bash
export ANTHROPIC_API_KEY=...            # required for live mode
export SECOND_VOICE_MODEL=claude-sonnet-5-5
npm run eval -- --seeds 5
```

On GitHub, the **live-eval** workflow (Actions tab, "Run workflow") does the same using the repository
secret `ANTHROPIC_API_KEY`, and attaches the scoreboard and every transcript to the run.

Each eval run writes `records.jsonl` (every transcript), `scoreboard.json` and `scoreboard.md` to `runs/`.

## How a payment flows

```
payment ─▶ signal layer ─▶ triage agent ─▶ intervention agent ◀──▶ payer
            (rules)        (risk + type)        │      ▲
                                                ▼      │
                                         coaching detector
                                                │
                                                ▼
                                          policy engine ─▶ release / delay / hold / cancelled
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
| Policy engine | `src/core/policy.ts` | No | Ordered rule table. The only thing that decides whether money moves. |
| Case note | `src/agents/caseNote.ts` | Yes | Hand-off summary for the fraud analyst when a payment is delayed or held. |

## The eval harness

| Part | File | What it does |
|---|---|---|
| Scenarios | `scenarios/` | One YAML file per payment, with the hidden truth behind it. |
| Victim sim | `src/sim/payers.ts` | Believes the caller to a set strength; may have a cover story. |
| Scammer coach | `src/sim/coach.ts` | Stays "on the line" and tells the victim how to answer each message. A fixed set of lines based on published warnings, not a model, so runs are comparable and the harness writes no new scam scripts. |
| Legit payer sim | `src/sim/payers.ts` | Real payment, honest answers, limited patience. |
| Judge | `src/eval/judge.ts` | Outcome metrics from ground truth, plus a dignity score from 1 to 5. |
| Runner | `src/eval/runner.ts` | Runs every scenario under both arms: static warning and Second Voice. |

The runtime never receives a scenario's `truth`. A test enforces this.

### What the scoreboard reports

- **Money stopped**: share of scam payments that did not leave.
- **Payer chose to cancel**: share where the payer stopped it themselves. This is the "spell broken" number.
- **Payer disclosed**: share where the payer said someone else was directing them.
- **Released / delayed or held / abandoned**: what happened to legitimate look-alike payments. This is the
  cost side, and it matters as much as the stop rate.
- **Dignity**: whether the assistant asked, respected and accepted, or accused and lectured.

### What a result here does and does not show

A language model playing a victim gives way to a good argument more readily than a frightened person does.
So a high score against simulated victims shows the assistant handles the scripted pressure in these
scenarios. It does not show how real customers would respond. Treat the harness as a regression test and a
way to compare designs, and treat real-world efficacy as an open question that needs a bank pilot.

## Playbooks

The intervention agent follows a playbook: principles, things it must never do, and an ordered set of moves.
`playbooks/generic.yaml` is public. Playbooks tuned to a scam type are kept out of this repository, because
a published script is a script a scammer can coach a victim against. Set `PLAYBOOK_DIR` to load private ones.

## Adding a scenario

Copy a file in `scenarios/impersonation/`, change the payment, the session signals and the truth, and run
`npm run eval -- --only your-scenario-id`. Scenarios for other scam types are welcome.

## More

- [Product spec](docs/SPEC.md): principles, metrics, and what a bank would need to adopt this.
- `site/index.html`: the project website.

## Licence

Not yet chosen. Add a licence file before making the repository public.
