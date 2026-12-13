# Deploying PermitLock

## You need

- **Node.js 22 or newer** for the current Forge CLI. The pinned CLI (11.6) still runs on Node 20 but warns that it's outdated.
- An Atlassian site with Jira, for example a free developer site from https://go.atlassian.com/cloud-dev. Confluence on the same site is optional (for SOP drift checks). Rovo needs a Standard, Premium or Enterprise plan; a free trial works for recording the demo.
- An Atlassian API token from https://id.atlassian.com/manage-profile/security/api-tokens.

## Steps

```powershell
npm install
npm --prefix static/app install
npm run build:ui
npx forge login
npx forge register
npx forge lint
npx forge deploy -e production
npx forge install -e production --product jira --site YOUR-SITE.atlassian.net
```

`forge register` replaces the placeholder `app.id` in `manifest.yml` with your app's id. Commit that change.

Optional, for SOP checks: install on Confluence too.

```powershell
npx forge install -e production --product confluence --site YOUR-SITE.atlassian.net
```

## After installing

1. Create a Jira project if the site has none. The demo uses the first project, or the project key saved in settings.
2. Open **Apps → PermitLock**, then click **Load demo data centre**.
3. For Rovo: open Rovo chat and pick the **PermitLock Safety** agent.
4. For external MCP clients: a site admin enables external access for the PermitLock installation. The endpoint is `https://mcp.atlassian.com/forge/<appId>`.

## Share with judges

```powershell
npx forge install list
```

In the Developer Console, open the app → **Distribution** → enable sharing to get the installation link.

## Notes

- `rovo:mcp` is a Preview module. From 5 January 2027, apps defining it must also define `app.rovo` metadata, or later deployments are blocked. Add it before deploying after that date (see the Forge `rovo:mcp` docs).
- If `forge lint` reports a problem with a scope or module, the manifest is the only file to change.
