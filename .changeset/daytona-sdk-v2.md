---
"@langchain/daytona": minor
---

fix(daytona): work with `@daytona/sdk` 2.x by calling its `v0` client, which keeps the API this provider used. `DaytonaSandbox.client` now returns that client. Breaking: custom API URLs are no longer supported, because SDK 2.x only connects to Daytona Cloud; setting `auth.apiUrl` or `DAYTONA_API_URL` to anything other than `https://app.daytona.io/api` now throws. The `target` region is now passed when each sandbox is created.
