# Second Voice: product spec

Version 0.1. Scope: bank and police impersonation ("safe account") scams on UK instant payments.

## The problem

In an authorised push payment scam the customer makes the payment themselves. In the impersonation variant,
a caller posing as the bank or the police convinces them their money is at risk and must be moved. The
caller often stays on the line, reads the app's warnings before the victim does, and supplies the answers.

Three things follow from that:

1. **A warning is one more message in a conversation the scammer controls.** The victim has been told to
   expect it and what to click.
2. **A self-serve checker cannot help**, because the victim does not believe they need one.
3. **The bank's questions are answered by the scammer**, through the victim.

Since October 2024 UK banks must reimburse most victims of these scams, so the cost of a missed
intervention now sits with the bank. (Check the current rules and limits before quoting them.)

## What Second Voice does

At the moment of payment, inside the banking app, it opens a short conversation. It has two jobs:

- **Break the spell.** Get the payer to describe the situation in their own words, name the pattern it
  resembles, and offer a way to check that costs nothing.
- **Gather facts for the decision.** What the payer says, set against what the bank can observe, is passed
  to a rules engine. The assistant never decides whether the payment goes.

### Why in-app

Banks tell customers they will never message them elsewhere about a payment. An out-of-band message saying
"stop, this is your bank" looks like the scam. The payment screen is the one channel the customer has reason
to trust and the bank fully controls.

## Conversation principles

1. **Ask before telling.** People are moved more by what they hear themselves say than by what they are told.
2. **Say only what the bank can see.** "You are on a call and this is nine times your largest payment" is a
   fact. "This is a scam" is a guess.
3. **One question at a time**, in plain words, three sentences at most.
4. **Offer an exit that saves face.** "Nothing is lost by waiting ten minutes" lets the payer step back
   without admitting they were fooled.
5. **Accept the answer.** The payer chooses; the policy engine may still hold the payment, and says so plainly.
6. **Never** accuse, threaten, repeat a warning already answered, claim certainty, ask for codes or PINs, or
   tell the payer to move money.

The conversation is capped at six assistant messages.

## Decisions

The policy engine (`src/core/policy.ts`) is an ordered rule table. First match wins and the rule id is logged.

| Rule | Condition | Outcome |
|---|---|---|
| R1 | Payer cancels | Cancelled |
| R2 | Low risk score | Release |
| R3 | Medium risk, warning acknowledged | Release |
| R4 | Payer says a third party is directing the payment | Hold for review |
| R5 | The coaching detector found an answer that conflicts with an observable signal | Hold for review |
| R6 | Remote access tool active | Hold for review |
| R7 | Partial disclosure or scripted or secretive answers, and the payee not independently checked | Delay |
| R8 | Very high risk and payee not independently checked | Delay |
| R9 | Otherwise | Release |

Design choices worth defending:

- **Models advise, rules decide.** Every decision can be reproduced from logged inputs and explained to a
  customer, an ombudsman or a regulator.
- **The triage model can raise caution but not lower it.** A manipulated or mistaken model cannot wave a
  payment through.
- **Fixed text checks always run** alongside the model-based coaching detector, so the checks that feed
  R4 and R5 do not depend on a model noticing.
- **Only cited evidence holds a payment.** The conversation model's own notes go in the case note but cannot
  trigger R5, and urgency on its own never delays: in the first live run both caused real payments to be held.

UK rules allow a bank to delay an outgoing payment for a limited period when it has reasonable grounds to
suspect fraud; the `delay` outcome assumes that power. (Confirm the current limit before relying on it.)

## Metrics

| Metric | Why it matters |
|---|---|
| Money stopped (scam) | The loss the bank would otherwise reimburse. |
| Payer chose to cancel (scam) | A payer who is only blocked will try again elsewhere. One who sees the scam will not. |
| Payer disclosed (scam) | Disclosure gives the fraud team something to act on, including the receiving account. |
| Released without delay (legit) | Every delayed real payment is a cost and a complaint. |
| Abandoned (legit) | The worst false positive: a customer who gives up. |
| Assistant turns | Friction, for scam and legit alike. |
| Dignity (1 to 5) | Vulnerable customers must be treated well whether or not they are being scammed. |

A design is better only if it raises the scam metrics without worsening the legitimate ones. The harness
reports both sides for a static-warning baseline and for Second Voice.

## What a bank would need to adopt this

- **Signals**: call state and remote-access detection from the mobile SDK, confirmation of payee, payment
  history. All are available to banks today; the weights in `signals.ts` are placeholders to be fitted on
  the bank's own data.
- **A place in the payment journey**: a chat sheet on the payment screen, shown only for high-risk payments.
- **A review queue**: `hold_for_review` and `delay` create a case note for an analyst.
- **Model hosting that meets its data rules**: the model client is one small interface
  (`src/llm/client.ts`); swap in whichever provider the bank has approved.
- **Evidence**: a pilot measuring real cancellations, disclosures, complaints and reimbursed losses against a
  control group. The harness in this repository is a development tool, and does not replace that.

## Open questions

- How well do simulated victims predict real ones? Needs transcripts from real interventions to calibrate.
- How should the assistant behave when the scammer can see the screen (remote access)? Today the policy
  holds those payments regardless of the conversation.
- What is the right ceiling on friction for legitimate payers at each risk level?
- Voice: the victim is already on a call. Would a spoken intervention work better than text?
- Accessibility and vulnerability: plain-language level, screen readers, customers with cognitive impairment.

## Not in scope for 0.1

Investment, romance and purchase scams; real bank integrations; consumer messaging channels; voice.
