# Sharing nodes between customers

For [#381](https://github.com/Scenographist/scenographist/issues/381), [#450](https://github.com/Scenographist/scenographist/issues/450), [#451](https://github.com/Scenographist/scenographist/issues/451) and [#452](https://github.com/Scenographist/scenographist/issues/452). **Local fixture only, and off by default.** Nothing ran on a real machine or a GPU, and no limit here is approved.

## The problem

A node serves one customer for life. That keeps files and GPU memory of one customer away from the next. But with three nodes and four customers, the first customer took all three nodes and the others waited for ever ([measurement](gpu-fleet-measurements.md#the-wider-load-test)).

## What was compared

| Option | Keeps customers apart | Ends the wait | Verdict |
| --- | --- | --- | --- |
| A node pool for each customer | Yes | Only with a machine paid for each customer, busy or not | Later, as a paid tier (D15) |
| Clean the node and give it to the next customer | Not provable. Nothing here shows that GPU memory is empty. | Yes | **Refused** |
| Destroy or wipe the machine, and enrol it as a new node | Yes: new identity, new keys, nothing kept | Yes, after a restart | **Used** |
| Weighted sharing of each node | No. A node would mix customers. | Yes | Refused for one node. Used for new nodes: the customer with the fewest nodes comes first, then the oldest job. |
| A limit of running jobs for each customer | Yes | No. An idle node still belongs to its customer. | Not enough alone |
| Quotas and admission control | Yes | No, but they bound the queue | Kept. New: places stay free for customers with nothing waiting. |
| Priority by waiting time | Yes | Only when a node is free for everyone | Used to decide when a customer is starving |

## What happens now

`FLEET_REBALANCE` holds three times in seconds, for example `60,600,300`. Unset, or with a mistake in it, nothing is given up.

1. **Starving (60).** A customer has had work waiting this long, and no working node could take it.
2. A node may then give itself up when it asks for work, so never during a job, if one of these is true:
   - its customer has had no work for it for as long;
   - its customer has another working node;
   - it has worked for its customer for a whole **turn (600)**.
3. The node's identity is revoked in the same transaction that would have given it work. The provisioner destroys a machine with a revoked identity and creates one for the waiting work. An owned machine must be wiped and enrolled again.
4. **Replacement (300).** For this long the node counts as being replaced, so one starving customer never costs two nodes. The first heartbeat of a new node settles one.

A node that could not run the waiting job anyway is never given up. A paused pool gives up nothing.

**With D27 at "no", a person must enter a one-use code for each new node.** Until then this only makes sense with someone at hand, which is why it is off.

## Proposed limits, for the owner to accept or change

| Quality | Proposal | Test |
| --- | --- | --- |
| Separation | No node ever ran work of two customers | Always 0 in every test |
| Starvation | No customer waits longer than one turn and two rebuilds, while there are fewer nodes than customers | 15 minutes with the times above |
| Fairness | Customers with equal demand finish at least 80% of what the best of them finishes | Same test |
| Queue waiting time | p95 of claim time under load; no value proposed, because it needs real machines | [Load test](gpu-fleet-measurements.md) |
| Pushback | A full queue answers 429, and a customer with nothing waiting still gets one job in | `fleet-leases.test.ts` |
| Work that always fails | Holds back only its own customer | Same test, customer "storm" |

## Result

Three machines and five customers for 40 minutes of made-up time. One wants five jobs at once and three want one each. The fifth sends work that always fails. A rebuild takes 90 seconds. One machine is lost, and one node goes silent with a job. `worker/test/fleet-fairness.test.ts` runs it.

| | Off | On |
| --- | --- | --- |
| Longest wait of any customer | 40 minutes, the whole run | 13 minutes 20 seconds |
| Jobs finished by the three equal customers | 80, 10, 67 | 40, 40, 40 |
| Jobs finished in all | 274 | 178 |
| Nodes given up | 0 | 9 |

**The price is a third of the work**, mostly rebuild time and idle waiting. Longer turns cost less and make others wait longer. A first version gave a node up as soon as its customer paused: it waited 6 minutes at most, but finished only 116 jobs and rebuilt 28 machines.

## Decisions this waits for

- **D15:** whether customer code ever runs, and whether a paid tier with own machines exists.
- **D27:** whether a machine may join without a person.
- The three times, and whether the price above is acceptable.
