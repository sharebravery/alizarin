# Alizarin — State and Lifecycle Index

Status: **Compatibility index; no longer a binding algorithm document**

The previous combined state/lifecycle document became too broad and duplicated rules from `ARCHITECTURE.md` and `IMPLEMENTATION_PLAN.md`. Its responsibilities are now split into single-authority contracts:

- `ARCHITECTURE.md` — system authorities, dependency boundaries, managed-state shape;
- `DOCUMENT_LIFECYCLE.md` — renderer lanes, dirty guard, `FileSession` identity transitions, `PendingDocumentOp`, New/Open/Save As/Close, rollback/recovery;
- `FILE_SAFETY.md` — canonical paths, `DiskSnapshot`, `TextEnvelope`, `PathLanes`, conflict comparison, atomic writes, Rust lock order;
- `IMPLEMENTATION_PLAN.md` — phase scope, ordering, tests and gates only.

Existing code comments may still reference `STATE_AND_LIFECYCLE.md` from R1/R2/R3 history. Treat those references as pointing through this index to the relevant new binding contract. New code and new documentation should cite the specific authority directly.

For implementation work, read:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. `IMPLEMENTATION_PLAN.md`

If two binding documents appear to conflict, do not let the execution agent choose a policy. Stop and resolve the architecture contract first.
