# Outcome: definition of done

Checked by `validate.mjs` (code, no LLM) after every attempt; failures go back to the agent as feedback. It reads `inputs/candidates.json` (the agent's input) and the files in `outputs/`.

1. `outputs/scores.json` is a valid JSON array with exactly one entry per job `id` in `inputs/candidates.json`, and no `id` that is not in the input.
2. Every entry has an integer `score` from 0 to 100, `eligibility` of yes/maybe/no, and an `eligibility_evidence` that quotes location or hiring text found in that same job's record (or says "no location text").
3. No entry with `score` 70 or higher has `eligibility` "no", `pay_verdict` "below", or a job whose `pay_max_usd_year` in the input is below 100000.
4. Every entry has `pay_verdict` meets/near/below/unknown, and every job whose input has no pay (`pay_max_usd_year` null and empty `pay_text`) has `pay_verdict` "unknown".
5. `outputs/summary.md` lists the 10 highest-scoring jobs (all of them if fewer) as `N. **score** · ...` in descending score order, and every URL in it appears exactly as a `url` in `inputs/candidates.json`.
