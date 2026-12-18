# Local role accounts

This repository does not publish shared demo passwords or production account credentials.

For local development, set an email and a unique password in the untracked `.env` file for each bootstrap role:

```text
BOOTSTRAP_ADMIN_EMAIL=<your-local-admin-email>
BOOTSTRAP_ADMIN_PASSWORD=<your-unique-local-password>
BOOTSTRAP_ADVISOR_EMAIL=<your-local-advisor-email>
BOOTSTRAP_ADVISOR_PASSWORD=<your-unique-local-password>
```

Set both values for a role or leave both empty. Bootstrap accounts are created only when their email does not already exist. Student accounts are created through registration. Never reuse production credentials for local testing, and never commit `.env` files.
