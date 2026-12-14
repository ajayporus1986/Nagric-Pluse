---
trigger: always_on
description: Enforce Git version control on every change and keep a complete local folder copy of code, DB dumps, docs, and rules.
---

# Project Rule: Version Control & Complete Local Copy

1. Every code, migration, configuration, rule, and documentation modification in this repository must be committed cleanly to Git (excluding secrets, `.env`, private keys, `node_modules`, and build caches per `.gitignore`).
2. Keep a verified full local bundle (latest source code + `.git` + Git bundle + fresh PostgreSQL `.dump`/`.sql` + docs + rule copy) synced in the local parent folder (`D:\Claude\Nagrik Pulse\Nagrik_Pulse_Latest_<YYYY-MM-DD>\`).
