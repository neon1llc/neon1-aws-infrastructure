# site/main.tf - The neon1.tech static site: private S3 origin -> CloudFront (OAC) -> Route 53 aliases.
# The hosted zone is owned outside this stack; zone-wide and mail records are in dns/.


# The www host and the AWS managed policy IDs the behaviors use
locals {
  www = "www.${var.domain}"

  # Mail servers fetch the MTA-STS policy from this host (RFC 8461); the routers serve it nothing else
  mta_sts = "mta-sts.${var.domain}"
  # Where every address goes while the standby switch is on, and the one place its screens live
  standby = "standby.${var.domain}"

  # Response headers both the site and the portal send. HSTS is a host-wide policy, so the
  # two must agree; every *.neon1.tech host already serves HTTPS (auth is Cognito's CloudFront).
  # The domain is submitted to browsers' preload lists, so HTTPS is required before the first visit
  hsts_max_age     = 63072000
  permissions_rule = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"

  # AWS managed policies (stable IDs)
  caching_optimized_policy = "658327ea-f89d-4fab-a63d-7e88639e58f6"
  caching_disabled_policy  = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"

}


# --- Origin bucket: private, owner-enforced, versioned so a bad deploy can roll back ---


resource "aws_s3_bucket" "site" {
  bucket = var.bucket_name

  # Content outlives infrastructure changes; never delete objects implicitly
  force_destroy = false
}


# No ACLs and no public access, ever
resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id
  rule { object_ownership = "BucketOwnerEnforced" }
}


resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}


# Versions let a bad deploy roll back
resource "aws_s3_bucket_versioning" "site" {
  bucket = aws_s3_bucket.site.id
  versioning_configuration { status = "Enabled" }
}


# Keep rollback history bounded so old versions don't accrue cost
resource "aws_s3_bucket_lifecycle_configuration" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    id     = "expire-old-versions"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days           = 30
      newer_noncurrent_versions = 5
    }
  }

  depends_on = [aws_s3_bucket_versioning.site]
}


# Only this distribution may read objects. Listing lets S3 answer a missing file with
# 404 instead of 403; CloudFront forwards no query strings here, so it can't return a listing
resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowCloudFrontOAC"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.site.arn}/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
      },
      {
        Sid       = "AllowCloudFrontOACMissingAs404"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.site.arn
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
      },
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.site.arn, "${aws_s3_bucket.site.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
    ]
  })
}


# --- TLS: apex + wildcard so any future subdomain (www, portal, dev...) is covered ---


resource "aws_acm_certificate" "site" {
  domain_name               = var.domain
  subject_alternative_names = ["*.${var.domain}"]
  validation_method         = "DNS"

  lifecycle { create_before_destroy = true }
}


# One validation record per domain known from configuration. The wildcard's record is the apex's,
# so the apex alone is enough; keys never depend on values ACM generates, so a plan always knows
# what it will create, and the generated name, type, and value live only in the attributes
locals {
  cert_validation_domains = toset([var.domain])
}

resource "aws_route53_record" "cert_validation" {
  for_each = local.cert_validation_domains

  zone_id         = var.zone_id
  name            = one([for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_name if o.domain_name == each.key])
  type            = one([for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_type if o.domain_name == each.key])
  records         = [one([for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_value if o.domain_name == each.key])]
  ttl             = 300
  allow_overwrite = true
}

# The record was keyed by its generated name before; moving it keeps the live record in place
moved {
  from = aws_route53_record.cert_validation["_82236c9f042662591db257322757db71.neon1.tech."]
  to   = aws_route53_record.cert_validation["neon1.tech"]
}


# Wait for ACM to issue before the distribution uses the certificate
resource "aws_acm_certificate_validation" "site" {
  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}


# --- CDN ---


# CloudFront signs every origin request, so the buckets stay private
resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "neon1-website-oac"
  description                       = "Allows CloudFront to sign requests to the private S3 origin using SigV4."
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}


# One distribution for the site and the portal, HTTP/2 and HTTP/3, IPv4 and IPv6
resource "aws_cloudfront_distribution" "site" {
  enabled             = true
  comment             = "neon1 website distribution — S3 private origin behind CloudFront"
  default_root_object = "index.html"
  price_class         = "PriceClass_100" # US/EU edges: cheapest tier that fits the audience
  aliases             = [var.domain, local.www, local.mta_sts, local.standby]
  is_ipv6_enabled     = true
  http_version        = "http2" # HTTP/2 only: HTTP/3 was linked to DuckDuckGo on iPhone reporting "network connection was lost", and visitors see no difference

  # Marketing site: the private website bucket
  # The portal's app bucket, reached through the same origin access control
  origin {
    origin_id                = "s3-website-origin"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  # Everything not matched below is the marketing site
  default_cache_behavior {
    target_origin_id           = "s3-website-origin"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_optimized_policy
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id

    # www redirects to the apex; unknown page paths get the not-found page
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.site_router.arn
    }

    # S3's errors never reach a visitor (not-found.tf)
    lambda_function_association {
      event_type   = "origin-response"
      lambda_arn   = aws_lambda_function.not_found.qualified_arn
      include_body = false
    }
  }

  # --- 1NEON portal at /1NEON (resources owned by the neon1llc/neon1-1NEON repo) ---

  # The portal's HTTP API, over HTTPS only
  origin {
    origin_id                = "s3-1neon-app"
    domain_name              = data.aws_ssm_parameter.portal["app_bucket_domain"].value
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  # CloudFront adds the portal's secret header too, so its API refuses anything that skips neon1.tech
  origin {
    origin_id   = "1neon-api"
    domain_name = data.aws_ssm_parameter.portal["api_domain"].value

    custom_header {
      name  = "x-origin-verify"
      value = data.aws_ssm_parameter.portal["origin_secret"].value
    }

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  # The assistant's HTTP API. CloudFront adds the secret header the function checks, so the
  # API only answers through neon1.tech and its per-visitor caps can't be bypassed
  origin {
    origin_id   = "neon1-chat-api"
    domain_name = data.aws_ssm_parameter.chat["api_domain"].value

    custom_header {
      name  = "x-origin-verify"
      value = data.aws_ssm_parameter.chat["origin_secret"].value
    }

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  # Assistant API: never cached; only the body type and the viewer's address reach it
  ordered_cache_behavior {
    path_pattern               = "/chat/api/*"
    target_origin_id           = "neon1-chat-api"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_disabled_policy
    origin_request_policy_id   = aws_cloudfront_origin_request_policy.chat.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id

    # 503 while the standby switch is on
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.standby_guard.arn
    }
  }

  # API first: never cached, every method, cookies and query strings forwarded
  ordered_cache_behavior {
    path_pattern               = "/1NEON/api/*"
    target_origin_id           = "1neon-api"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_disabled_policy
    origin_request_policy_id   = aws_cloudfront_origin_request_policy.portal_api.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.portal.id

    # 503 while the standby switch is on
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.standby_guard.arn
    }
  }

  # The portal app: cached static files, app routes rewritten to its shell
  ordered_cache_behavior {
    path_pattern               = "/1NEON*"
    target_origin_id           = "s3-1neon-app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_optimized_policy
    response_headers_policy_id = aws_cloudfront_response_headers_policy.portal.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.portal_router.arn
    }

    lambda_function_association {
      event_type   = "origin-response"
      lambda_arn   = aws_lambda_function.not_found.qualified_arn
      include_body = false
    }
  }

  # No geographic limits; TLS 1.2 or later with the validated certificate
  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.site.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}


# --- DNS: apex, www, and mta-sts alias straight to the CDN (A + AAAA) ---


resource "aws_route53_record" "alias" {
  for_each = {
    for pair in setproduct([var.domain, local.www, local.mta_sts, local.standby], ["A", "AAAA"]) : "${pair[0]}-${pair[1]}" => pair
  }

  zone_id = var.zone_id
  name    = each.value[0]
  type    = each.value[1]

  # Take over the hand-made records in place (UPSERT) rather than failing on conflict
  allow_overwrite = true

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}


# --- Edge functions: page routing without distribution-wide error pages ---
# The old 403/404 -> /index.html rule applied to every path, which would have turned
# portal API errors into the marketing page. Routing now happens per behavior


resource "aws_cloudfront_function" "site_router" {
  name    = "neon1-site-router"
  runtime = "cloudfront-js-2.0"
  comment = "neon1.tech: www to the apex; unknown paths get a 404 page; pages from the live release"
  publish = true
  code    = file("${path.module}/functions/site-router.js")

  key_value_store_associations = [aws_cloudfront_key_value_store.site_release.arn]
}


# Which release folder the site serves. neon1-site's deploy uploads a release whole under
# releases/<id>/ and then sets "release" here, so every visitor moves to it at once; "history"
# lists recent releases for rollback. Terraform owns the store, never its keys
resource "aws_cloudfront_key_value_store" "site_release" {
  name    = "neon1-site-release"
  comment = "neon1.tech live release folder, set by neon1-site's deploy"
}


# /1NEON redirects to /1NEON/; app routes get the portal's shell
resource "aws_cloudfront_function" "portal_router" {
  name    = "neon1-1neon-router"
  runtime = "cloudfront-js-2.0"
  comment = "1NEON: www to the apex, /1NEON -> /1NEON/, app routes render the shell"
  publish = true
  code    = file("${path.module}/functions/portal-router.js")

  # Reads the standby switch from the site's release store
  key_value_store_associations = [aws_cloudfront_key_value_store.site_release.arn]
}


# The two APIs answer 503 while the standby switch is on; no other routing
resource "aws_cloudfront_function" "standby_guard" {
  name    = "neon1-standby-guard"
  runtime = "cloudfront-js-2.0"
  comment = "The APIs: 503 while standby is on"
  publish = true
  code    = file("${path.module}/functions/standby-guard.js")

  key_value_store_associations = [aws_cloudfront_key_value_store.site_release.arn]
}


# The marketing site's headers: same-origin scripts, styles, fonts, and connections only.
# The page keeps no inline scripts or styles (see neon1-site's README), so no hashes or nonces
resource "aws_cloudfront_response_headers_policy" "site" {
  name    = "neon1-site-headers"
  comment = "neon1.tech marketing site security headers"

  # CSP, HSTS matching the portal, no sniffing, no framing, and a strict referrer
  security_headers_config {
    content_security_policy {
      content_security_policy = join("; ", [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "upgrade-insecure-requests",
      ])
      override = true
    }
    strict_transport_security {
      access_control_max_age_sec = local.hsts_max_age
      include_subdomains         = true
      preload                    = true
      override                   = true
    }
    content_type_options { override = true }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }

  # No device or payment access; the white rabbit needs only WebGL, which this doesn't touch
  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = local.permissions_rule
      override = true
    }
  }

  # S3's own headers say what the origin is and name object versions
  remove_headers_config {
    dynamic "items" {
      for_each = toset(["Server", "x-amz-version-id", "x-amz-server-side-encryption"])
      content {
        header = items.value
      }
    }
  }
}


# Strict headers for the portal: same-origin scripts, and connections only to itself and its documents bucket
resource "aws_cloudfront_response_headers_policy" "portal" {
  name    = "neon1-1neon-headers"
  comment = "1NEON portal security headers"

  # CSP, HSTS for two years, no sniffing, no framing, and a strict referrer
  security_headers_config {
    content_security_policy {
      content_security_policy = join("; ", [
        "default-src 'self'",
        # Cloudflare Turnstile, the bot check on the sign-up form, loads its script and a small frame
        "script-src 'self' https://challenges.cloudflare.com",
        "frame-src https://challenges.cloudflare.com",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        # Uploads go from the browser straight to the documents bucket with presigned links
        "connect-src 'self' https://neon1-1neon-docs-prod.s3.us-east-1.amazonaws.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ])
      override = true
    }
    strict_transport_security {
      access_control_max_age_sec = local.hsts_max_age
      include_subdomains         = true
      preload                    = true
      override                   = true
    }
    content_type_options { override = true }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }

  # No camera, microphone, location, or payment access
  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = local.permissions_rule
      override = true
    }
  }

  # S3's own headers say what the origin is and name object versions
  remove_headers_config {
    dynamic "items" {
      for_each = toset(["Server", "x-amz-version-id", "x-amz-server-side-encryption"])
      content {
        header = items.value
      }
    }
  }
}


# Published by the neon1-chat repo's Terraform (infra/). Apply that stack first
data "aws_ssm_parameter" "chat" {
  for_each = toset(["api_domain", "origin_secret"])
  name     = "/neon1-chat/prod/${each.key}"
}


# The assistant needs no cookies or query strings; the viewer's address feeds its rate limit
resource "aws_cloudfront_origin_request_policy" "chat" {
  name    = "neon1-chat-api"
  comment = "Content type and viewer address for the neon1.tech assistant"

  cookies_config {
    cookie_behavior = "none"
  }

  headers_config {
    header_behavior = "whitelist"
    headers {
      items = ["content-type", "CloudFront-Viewer-Address"]
    }
  }

  query_strings_config {
    query_string_behavior = "none"
  }
}


# Published by the neon1-1NEON repo's Terraform (infra/envs/prod). Apply that stack first
data "aws_ssm_parameter" "portal" {
  for_each = toset(["app_bucket_domain", "api_domain", "origin_secret"])
  name     = "/1neon/prod/${each.key}"
}

# The portal API's request policy: every cookie and query string, the few headers the API reads, and
# CloudFront's own viewer address, which CloudFront always sets itself, so a caller can't choose the
# address the sign-up and contact limits and signature records see. The Host header stays out, since
# API Gateway answers only to its own name
resource "aws_cloudfront_origin_request_policy" "portal_api" {
  name    = "neon1-1neon-api"
  comment = "1NEON API: cookies, query strings, the headers it reads, and the viewer address"

  cookies_config {
    cookie_behavior = "all"
  }

  headers_config {
    header_behavior = "whitelist"
    headers {
      items = ["content-type", "stripe-signature", "user-agent", "x-1neon", "CloudFront-Viewer-Address"]
    }
  }

  query_strings_config {
    query_string_behavior = "all"
  }
}

