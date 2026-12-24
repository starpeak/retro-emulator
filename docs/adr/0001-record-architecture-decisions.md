# ADR-EMU-0001: Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

retro-emulator is a VS Code extension with embedded C64 and Amiga cores. It is developed together
with its sister project `../retro-tools`. So far the reasons for its design are in a draft
outside of the repo, and in short form in `README.md`. Rejected alternatives are not recorded anywhere.

## Considered options

1. **No record** – decisions stay in the draft and the README. No effort, but the reasons are not
   versioned with the code.
2. **Architecture Decision Records (Nygard plus Considered options)** – one short Markdown file per
   decision, numbered, in the repo.
3. **MADR with the full template** – more structured, too heavy for a one-person project.

## Decision

Option 2. ADRs live in `docs/adr/`, with identifiers of the form `ADR-EMU-0012` (prefix in
`.adr-prefix`) so that references from retro-tools stay unambiguous. Template:
[`0000-template.md`](0000-template.md), index: [`README.md`](README.md), generated.
Headings and text are in English, like the code comments and the rest of the documentation.

- New ADRs start as **Proposed**; accepted ones are not rewritten but **Superseded** by a new ADR.
- The ADR records the decision; derivation and measurements stay in the draft or in a report that
  the ADR cites.

## Consequences

- Reasons are versioned with the code and can be checked.
- Small effort per decision; the script `adr.sh` maintains number, index and status.
- If a decision affects both projects, the ADR lives here and retro-tools refers to its identifier
  in plain text (such as `ADR-EMU-0002`).
