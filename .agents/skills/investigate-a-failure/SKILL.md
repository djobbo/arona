---
name: investigate-a-failure
description: Find the cause of an Arona crash, wrong output, flaky test, or slow run with evidence, fix it at the source, and leave a notebook.
---

# Investigate a failure

Do not change the code until the cause is known. Raising a timeout or swapping a
version can hide the symptom and teach nothing.

## 1. Bound the symptom

Write down what fails, how often, and under which conditions. Keep logs, error
codes, timestamps, and inputs. Separate the failure from events that merely
happen nearby.

## 2. Make it happen on demand

Write the smallest repro and report its rate ("17 in 1,000 runs"). Make it
deterministic where you can. The repro proves the fix later.

## 3. Test one hypothesis at a time

- Make asynchronous errors synchronous before trusting a stack trace.
- Prefer a probe that checks the suspected values and stops cleanly over a run
  that waits for the crash.
- Change one setting or line per experiment; repeat enough times to see the rate
  change.
- A falsified hypothesis is a result; record it and move to the next layer.

## 4. Fix at the cause

Fix where the cause lives, not where it surfaced. A longer timeout or a disabled
feature is a workaround: measure its cost and label it. Prove the fix with the
repro and the original workload.

Use focused filters first (`vpr --filter @arona/core test`), then the gate in
`AGENTS.md`. If the failure is a timeout, a pool wait, or a reset, read the
`durability` skill before raising a limit.

## 5. Leave a notebook

Write as you go: hypothesis, exact command, what happened, what it rules in or
out. End with the cause and proof, every setting touched and its measured cost,
and a rebuild recipe with pinned sources. If the cause is upstream, send the
maintainer the repro and the proof.
