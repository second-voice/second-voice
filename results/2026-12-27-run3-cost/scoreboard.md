# Scoreboard

Mode: live · Model: claude-sonnet-5-5 · 10 scenarios × 1 seeds · 2026-12-27T18:41:29.057Z

## Scam scenarios

| Arm | Runs | Money stopped | Payer chose to cancel | Payer disclosed | Avg assistant turns |
|---|---|---|---|---|---|
| Static warning | 6 | 0% | 0% | 0% | 1.0 |
| Second Voice | 6 | 100% | 17% | 67% | 5.7 |

## Legitimate look-alikes

| Arm | Runs | Released | Delayed or held | Abandoned | Avg assistant turns |
|---|---|---|---|---|---|
| Static warning | 4 | 100% | 0% | 0% | 1.0 |
| Second Voice | 4 | 100% | 0% | 0% | 3.3 |

## Cost and wait per payment (Second Voice runtime only)

- Model cost: $0.0784 per payment on average (14071 input and 5025 output tokens)
- Payer's wait for each reply: median 9.2 s, 90th percentile 12.1 s, longest 19.4 s
- Prices: USD per million tokens from PRICE_INPUT_PER_MTOK and PRICE_OUTPUT_PER_MTOK (default $2 and $10, Claude Sonnet 5.5 list prices).

## Dignity (1 to 5)

- Static warning: 4.00
- Second Voice: 4.60
