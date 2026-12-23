# A2 workspace credit reservations

The internal D1 service scopes a wallet to the authenticated account ID. One
logical job ID is shared by deliveries and retries. A reservation records an
immutable quote ID, quote version and cap. All amounts are integer millionths of
a credit. The caller must use server-authorized IDs and resolve the accepted
quote on the server.

Admission returns `reserved` for the new hold, `unchanged` for an identical
pending replay, or `finalized` for an identical replay after settlement.
`unfunded`, `insufficient` and `conflict` refuse admission. A first settlement
sets the actual charge and releases the unused cap. A zero charge releases the
whole cap. Repeating the same event and amount returns `unchanged`; reusing the
event for another job or changing a settled charge returns `conflict`.

The migration provisions empty tables. Signup, Stripe, capability flags and
dispatch retain their current behavior. Integration requires the accepted
logical job contract and a transactional fence with admission and authoritative
publication. Keep the hold while the outcome is unknown. Settle zero only once
the lifecycle confirms that cancellation or failure left no usable output.
Funding, the allowance and rate approval, and isolated end-to-end evidence are
tracked in #360 and #361.

Local verification used synthetic D1 accounts. The workspace-credit, Stripe
atomicity and rate-settlement suites passed 25 tests. Worker type checking and
all 31 deployment migration-history checks passed.
