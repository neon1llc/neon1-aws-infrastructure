# Changelog

neon1-aws-infrastructure releases use `v0.MINOR.PATCH` until the first complete release, v1.0.0 (see neon1's [versioning standard](https://neon1.tech/knowledge/standards/versioning/)). Each release is tagged on the commit that was applied, once every stack's run has passed.

## Unreleased

- `account/`: budget alerts also go through neon1-notify, because AWS's own budget emails never reached either inbox. Applied.
- `site/` and `site-dev/`: the site buckets refuse requests without TLS.
- `account/`: the Bedrock spend block also denies two-way streaming and `bedrock-mantle` inference, and both Bedrock budgets count every model AWS bills separately, not only Sonnet 4.6.
- `site-dev/`: fixed the CloudFront 503 after a dev sign-in step. The sign-in function ran out of a viewer request's five seconds, so it is now an origin-request function with 512 MB and 15 seconds. Passkeys now sign in on the same page, with 1NEON's steps: an email with a passkey offers it or a code. The hosted passkey page is no longer used (its address can't use `dev.neon1.tech` passkeys). Applied to dev.
- `github/`: 1NEON dev's permission ceiling also allows reading neon1-notify's dev reply secret, so the portal can sign the Reply-To on project messages. Applied. Production's ceiling allows its own reply secret, applied with this release.
- `site/` and `site-dev/`: `/contact` and `/contact/` redirect to the home page's contact form. Applied to dev.
- CI plans all six stacks on pull requests, manual runs, and a daily schedule, and its summary lists only resource addresses and actions. Main still applies only `site/` and `dns/`, and only when their plan has changes.
- `github/`: a read-only plan role, `github-neon1-infra-plan`, for branches and pull requests. It reads every stack and takes their lock files, and changes nothing. Applied.
- `site-dev/`: the dev sign-in asks for the email and code on neon1's own pages, so password managers can fill them, and draws them like 1NEON's. The emailed link finishes sign-in in the browser that asked. Applied to dev.
- `docs/runbooks/`: operator runbooks for the site and account stacks, and READMEs for `account/` and `catchall/`.
- `make check` runs Terraform tests; the first covers the expected-account check.
- `account/`: the $15 budget counts recurring spend only, now with its tax, and a new `neon1-one-time` budget emails in any month one-time fees (domain registration and renewal, upfront purchases) pass $1. Charges nobody has sorted yet count as recurring. Applied.

## v0.14.0 - 2026-11-25

- `account/`: an outside check of neon1.tech. A Route 53 health check asks the home page every 30 seconds, and a CloudWatch alarm emails when it fails three checks in a row or stops reporting. Apply by hand. The alert topic is encrypted with its own key. A small function turns each change into a short email through neon1-notify, saying the site is down or back up, with a link.
- `catchall/` (new): every other `neon1.tech` name, such as `test.neon1.tech`, shows the not-found page with a 404 through a wildcard record and its own distribution, instead of the browser's own error. Exact names are unchanged.
- `site/` and `site-dev/`: one error page. A server error from the site's files is the same page as a 503, `/1NEONx` shows the same 404 as any unknown address, and its link goes to `https://neon1.tech/`. Applied to dev.
- `site-dev/`: signed out, every dev address shows that page instead of bare text. Sign-in starts at a private link, `/__signin?k=<key>`, that no longer rotates in everyday use; without the key it's the same 404. It shows a neon1 sign-in card, and the Cognito pages use neon1's colors and mark. Applied to dev.
- `site/` and `site-dev/`: a missing file, dotfile, or sourcemap (`/.env`, `/x.js`, anything with a dot in its last segment) now returns the not-found page with a 404 instead of S3's XML error, which named the release folder and carried request IDs. An origin-response Lambda@Edge on the two S3 behaviors replaces every S3 client error, and the headers policies drop `Server`, `x-amz-version-id`, and `x-amz-server-side-encryption`. API errors pass through unchanged. Applied to dev.
- `github/`: the dev 1NEON boundary grants texts only when `portal_dev_sms_sender_arn` is set, and the CI plan no longer reads an SSM parameter for it. With no sender set, dev can send no texts, as before.

## v0.13.0 - 2026-11-17

- `site/`: `/feedback` serves the feedback page (`/feedback/index.html`), adding the trailing slash and keeping the query, as `/report-bug` does.

## v0.12.0 - 2026-11-16

- `site/`: the knowledge documents that moved to the Engagement shelf (services, pricing, process, capabilities, contact, publishing client work, and the service agreement) redirect from their old addresses, page and PDF, and the old services shelf address goes to the Engagement shelf.
- `site/`: `/report-bug` serves the report-a-bug page (`/report-bug/index.html`), adding the trailing slash and keeping the query, so `?from=` survives.

## v0.11.1 - 2026-11-16

- `account/`: account-wide guardrails no app stack owns. A CloudTrail trail records every management event in every region into `neon1-audit-trail`, a private bucket where each file is locked for a year (governance mode) and expires after 400 days. A $15 monthly budget covers the whole account, tagged or not, and cost anomaly emails now start at $5 instead of $100 and 40%. Created by hand on 2026-11-16 and imported here; applied by hand like `github/`.

## v0.11.0 - 2026-11-16

- The old releases address, /knowledge/releases/, goes to the releases page (/knowledge/company/releases/) instead of the Knowledge Center's front page. On dev and production.
- The 1NEON API origin (production and dev) gets the portal's secret header from `/1neon/<env>/origin_secret`, so the API can refuse anything that skips CloudFront. Apply 1NEON's Terraform first; it creates the parameter.
- The 1NEON API's own origin request policy forwards cookies, query strings, the headers the API reads, and CloudFront's viewer address, which CloudFront sets itself. Sign-up and contact limits and signature records now see the real visitor address.

## v0.10.0 - 2026-11-15

- 1NEON's Terraform role may manage API Gateway access-log delivery, so a change to the API's stage (the sign-up route's throttle) can apply. The 1NEON v0.13.0 deploy stopped there without it.
- The 1NEON boundaries (production and dev) let the portal send mail to @neon1.tech addresses. SES also checks a recipient's identity when it's verified in the account, so notifications to the operators were refused.
- Each release's changelog entry is published as its GitHub release notes.
- Cut wording that repeats a table, list, or linked page.

## v0.9.0 - 2026-11-15

- The 1NEON portal's content security policy lets Cloudflare Turnstile (`https://challenges.cloudflare.com`) load its script and frame, for the bot check on the portal's new sign-up form. On dev and production; the marketing site's policy is unchanged.

## v0.8.1 - 2026-11-15

- Shorter, plainer wording in the READMEs.

## v0.8.0 - 2026-11-13

- dev.neon1.tech sign-in: the secret link starts a sign-in at the 1NEON dev pool (auth-dev.neon1.tech), and only members of its new dev-access group get the cookie, after a passkey or email code. A Lambda@Edge function (`site/functions/dev-auth.mjs`) runs on `/__signin` and `/__auth` only; every other request is still checked by the CloudFront Function alone. The link key and the cookie key are now separate, so a new link no longer signs devices out.

## v0.7.0 - 2026-11-13

- `site-dev/`: dev.neon1.tech, a private copy of the site with its own bucket, distribution, release store, and a $5 dev budget alert. One CloudFront Function (`site/functions/dev-router.js`, built by `make dev-router` from the two live routers and `dev-gate.js`) serves nothing without a signed 30-day cookie from the sign-in link.
- `github/dev.tf`: dev deploy roles for neon1-site and neon1-1NEON (any branch, dev resources only) and the `neon1-boundary-1neon-dev` permission ceiling.
- The site router reads its release key from `RELEASE_KEY` (still "release"), so the dev router can point it at a branch preview. No change on neon1.tech.

## v0.6.0 - 2026-11-12

### Changed
- 1NEON's function boundary lets its API read Stripe's keys from SecureString parameters under /1neon/ (decrypted only through SSM) and set the retention date on locked copies of signed and billing records.

## v0.5.2 - 2026-11-12

### Fixed
- A knowledge center shelf's address trimmed back by hand, such as neon1.tech/knowledge/faq/, goes to that shelf on the knowledge center's front page instead of a bare storage error.

### Changed
- HTTP/2 only is now the settled setting for neon1.tech rather than a test.

## v0.5.1 - 2026-11-12

### Added
- The `_gh-neon1llc-o` record, so GitHub can verify that the neon1llc organization owns neon1.tech.

## v0.5.0 - 2026-11-12

### Added
- neon1.tech/blog/ serves its folder pages the way the knowledge center does: a folder path serves its index page, and a path without its final slash gets one.

## v0.4.1 - 2026-11-12

### Changed
- neon1.tech's CloudFront distribution serves HTTP/2 only (HTTP/3 off), as a test of whether HTTP/3 causes the occasional "network connection was lost" in DuckDuckGo on iPhone. Visitors see no difference; turning it back on is the same one line.

## v0.4.0 - 2026-11-11

### Added
- A release switch for neon1.tech: the `neon1-site-release` key value store names the live release folder, and the site router serves pages, scripts, and styles from `releases/<id>/`, so a deploy moves every visitor to a new release at once. Fonts, media, and `.well-known` stay shared at the bucket's top. With no release set, the top level serves as before.

### Changed
- The site deploy role may read and switch the live release; the Terraform role may manage and tag the release store.

## v0.3.0 - 2026-11-11

### Added
- DNSSEC: the zone's signing, turned on by hand, is imported into the dns stack, with alarms for a signing failure or a signing key that needs attention.
- MTA-STS in testing mode: the `_mta-sts` record, and mta-sts.neon1.tech on the site's distribution, serving only the policy file.

### Changed
- HSTS on the site and the portal carries the preload directive, so neon1.tech can join browsers' preload lists.
- The Terraform role may read DNSSEC signing and its KMS key, manage the dns stack's alarms, and change the `_mta-sts` record.

## v0.2.0 - 2026-11-11

### Added
- The dns stack, applied on each push to main: a dated SOA serial, CAA records that let only Amazon's CA issue certificates for neon1.tech, TLS reporting to dmarc@, and a BIMI record for the neon1 logo.
- The apex mail records (Google Workspace MX, SPF, DKIM, and DMARC), created by hand when Workspace went live, are now managed in that stack.

### Changed
- DMARC for neon1.tech and its subdomains moves from monitoring (`p=none`) to `p=quarantine`, so mail that fails authentication goes to spam instead of the inbox.
- The Terraform role may change the dns stack's record names and types, and its state.

### Removed
- The `autodiscover` record left from an Amazon WorkMail setup that was never used; mail is on Google Workspace.

## v0.1.0 - 2026-11-10

The first tagged release. These stacks had been applied from main without version numbers; this entry records what that release holds.

### Added
- The site stack: neon1.tech on S3 and CloudFront with its certificate, DNS in Route 53, the www redirect, the knowledge center's routes, and the /faqs redirect.
- The github stack: GitHub OIDC roles for each repository, and the permission boundaries that limit the roles 1NEON and neon1-chat create, including Bedrock model access for Neo and the portal.
- Checks before any change: formatting, validation, lint, misconfiguration, secret scanning, and a refusal to plan or apply against any account but the expected one.

## Before v0.1.0

These stacks were applied from main for about a week before releases were tagged. These pre-releases mark the points in that history where a meaningful piece landed, on the commits as they are on main. They were tagged on 2026-11-10; the dates below are when each one was applied.

### v0.1.0-alpha.9 - 2026-11-10
- 1NEON's functions may call Neo's model on Bedrock.

### v0.1.0-alpha.8 - 2026-11-09
- The knowledge center's folder pages and the /faqs redirect, and the chat may call Qwen3 Next.

### v0.1.0-alpha.7 - 2026-11-09
- A refusal to plan or apply against any other account, model and service access scoped to each stack, pinned check images, and branch rules on main.

### v0.1.0-alpha.6 - 2026-11-08
- Permission boundaries for the roles 1NEON and neon1-chat create, and 1NEON's toll-free number and texting.

### v0.1.0-alpha.5 - 2026-11-08
- neon1.tech/chat/api routed to the assistant, and a Terraform role for neon1-chat.

### v0.1.0-alpha.4 - 2026-11-07
- A real 404 page, a strict CSP and shared headers, and www redirected to the apex.

### v0.1.0-alpha.3 - 2026-11-06
- The 1NEON portal at /1NEON with edge routing, and its Terraform role scoped to what it needs.

### v0.1.0-alpha.2 - 2026-11-05
- GitHub OIDC roles, checks, and the Terraform pipeline.

### v0.1.0-alpha.1 - 2026-11-05
- The Terraform stack for the neon1.tech static site.
