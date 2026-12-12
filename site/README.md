# site

Static hosting for neon1.tech: private S3 origin, CloudFront with Origin Access Control, an ACM certificate for `neon1.tech` and `*.neon1.tech`, and Route 53 A/AAAA aliases for the apex and `www`. The hosted zone and mail records are outside this stack.

```bash
export AWS_PROFILE=neon1
terraform init
terraform plan
terraform apply
```

State is in `s3://neon1-tfstate/site/terraform.tfstate` (versioned bucket, S3-native lock file). I created the state bucket once with the AWS CLI before the first `init`.

To deploy content, sync the site build into the `bucket` output and invalidate the `distribution_id` output.

## 1NEON at /1NEON

The distribution also serves the 1NEON portal (neon1llc/neon1-1NEON):

- `/1NEON/api/*` goes to the portal's HTTP API, uncached, with cookies and query strings forwarded.
- `/1NEON*` goes to the portal's private bucket. `functions/portal-router.js` serves the app shell for app routes.
- Both routers send `www.neon1.tech` to the same path and query on the apex with a 301, so neon1.tech is the one canonical host.
- The default behavior uses `functions/site-router.js` for page paths. It replaces the old distribution-wide error pages that sent 403 and 404 to `/index.html`, which would have turned portal API errors into the marketing page.
- Releases: neon1-site's deploy uploads each release whole under `releases/<id>/`, then sets the `release` key in the `neon1-site-release` key value store. The site router reads it and serves pages, scripts, and styles from that folder, so every visitor moves to the new release at once, with no invalidation (new paths mean new cache keys). Fonts, media, and `.well-known` stay shared at the bucket's top. With no valid release set, the top level serves, as before releases.

The portal's origin domains come from SSM parameters `/1neon/prod/app_bucket_domain` and `/1neon/prod/api_domain`, which the 1NEON stack publishes. Apply that stack before this one.

## MTA-STS host

`mta-sts.neon1.tech` is an alias on the same distribution, covered by the wildcard certificate. Both routers send every path on it except `/.well-known/mta-sts.txt` to the apex, so it serves only the MTA-STS policy (from neon1-site). The `_mta-sts` record that versions the policy is in `dns/`.

## Standby

`standby.neon1.tech` is an alias on this distribution that serves the standby screen only while the switch is on (off, every address on it is not found), a page in neon1-site's release at `/0.02114327026183836867574769946219965694743118463914`: the neon1 mark on off-black, and nothing else. It serves all the time. The `standby` key in the release store turns it on for every address:

```bash
AWS_PROFILE=neon1 scripts/standby.sh on        # every address goes to standby.neon1.tech/0.02114327026183836867574769946219965694743118463914
AWS_PROFILE=neon1 scripts/standby.sh off
AWS_PROFILE=neon1 scripts/standby.sh status
```

While it's on, the apex, `www`, `mta-sts`, and `/1NEON` redirect (302, never cached) to the screen, the unclaimed names in `catchall/` do the same from their own store (the script sets both), and `/1NEON/api/*` and `/chat/api/*` answer 503. `.well-known` (mail servers and scanners) and the MTA-STS policy file still answer. `auth.neon1.tech` is Cognito's own domain and can't redirect, and it has no page of its own to find. The value `on` picks the screen; another reason (say `/maintenance`) is a line in `standbyPage` and `standbyFile`, a page under neon1-site's `standby/`, and its name as the key's value.

Before the first `on`: neon1-site's release with the `standby/` folder is live, and this stack is applied. `standby-dev.neon1.tech` (behind the dev sign-in) always shows the screen on dev, with no switch; it is where to look at the screen while production's is off.

## Response headers

The site (`neon1-site-headers`) and the portal (`neon1-1neon-headers`) each send a Content Security Policy, two-year HSTS with subdomains and preload (neon1.tech is on browsers' preload lists, so every subdomain must keep serving HTTPS), `nosniff`, `DENY` framing, a strict referrer policy, and a Permissions-Policy that turns off device and payment access. The HSTS and Permissions-Policy values are shared locals, because HSTS applies to the whole host. The site's policy allows only same-origin scripts, styles, fonts, and connections, plus `data:` images, so neon1-site has no inline scripts or styles.

The bucket policy also lets CloudFront list the bucket, so a missing file comes back as 404 rather than 403. Query strings aren't forwarded to S3, so a listing can't be requested through the CDN.
