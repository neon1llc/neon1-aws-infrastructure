# site-dev/sign-in.tf - Who may sign in to dev.neon1.tech, and the edge function that checks it.
# /__signin?k=<link key> asks for an email, then a passkey or the emailed code, all on that page and
# checked by the 1NEON dev pool. Only members of its dev-access group get the cookie. Both keys are
# SSM SecureStrings set by hand (neon1-site make dev-relink / dev-signout), never here.


# --- The 1NEON dev pool (neon1-1NEON infra/envs/dev) and what this stack adds to it ---


data "aws_cognito_user_pools" "dev" {
  name = "1neon-dev"
}


locals {
  pool_id = one(data.aws_cognito_user_pools.dev.ids)

  # The two keys: the link opens the sign-in card; the session key signs the cookie (also in the
  # store as "session", where dev-gate.js reads it)
  link_param    = "/neon1-site/dev/signin_key"
  session_param = "/neon1-site/dev/session_key"
}


# Membership is the whole allow list: add someone here (make dev-allow in neon1-site), and they
# sign in with their own passkey or email code
resource "aws_cognito_user_group" "dev_access" {
  name         = "dev-access"
  user_pool_id = local.pool_id
  description  = "May sign in to dev.neon1.tech"
}


# A public client for the gate alone: code flow with PKCE, back to dev.neon1.tech/__auth
resource "aws_cognito_user_pool_client" "dev_gate" {
  name                                 = "neon1-dev-gate"
  user_pool_id                         = local.pool_id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  callback_urls                        = ["https://${local.host}/__auth"]
  supported_identity_providers         = ["COGNITO"]
  explicit_auth_flows                  = ["ALLOW_USER_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true

  # The cookie carries the session; Cognito's tokens are used once and dropped
  access_token_validity  = 5
  id_token_validity      = 5
  refresh_token_validity = 60
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "minutes"
  }
}


# The Cognito pages in neon1's colors and mark (cognito/, the same files as neon1-admin's)
resource "aws_cognito_managed_login_branding" "dev_gate" {
  user_pool_id = local.pool_id
  client_id    = aws_cognito_user_pool_client.dev_gate.id
  settings     = file("${path.module}/cognito/branding.json")

  dynamic "asset" {
    for_each = { LIGHT = "light", DARK = "dark" }
    content {
      category   = "FORM_LOGO"
      color_mode = asset.key
      extension  = "PNG"
      bytes      = filebase64("${path.module}/cognito/logo-${asset.value}.png")
    }
  }

  # The tab icon: the dev mark's > with no ground, brand green in a light browser and Matrix green in a dark one
  asset {
    category   = "FAVICON_SVG"
    color_mode = "DYNAMIC"
    extension  = "SVG"
    bytes      = filebase64("${path.module}/cognito/favicon.svg")
  }
  dynamic "asset" {
    for_each = { LIGHT = "light", DARK = "dark" }
    content {
      category   = "FAVICON_ICO"
      color_mode = asset.key
      extension  = "ICO"
      bytes      = filebase64("${path.module}/cognito/favicon-${asset.value}.ico")
    }
  }
}


# 1NEON's dev sign-in email reads this, so a code asked for by the gate links back to the gate
# (neon1-1NEON infra/envs/dev)
resource "aws_ssm_parameter" "gate_client_id" {
  name  = "/neon1-site/dev/gate_client_id"
  type  = "String"
  value = aws_cognito_user_pool_client.dev_gate.id
}


# --- The sign-in function: Lambda@Edge on /__signin and /__auth only ---


# Everything the function reads (the cookies, the query string, the posted form) reaches it as an
# origin request; Host stays the bucket's own, and the function answers before S3 is asked
data "aws_cloudfront_origin_request_policy" "all_but_host" {
  name = "Managed-AllViewerExceptHostHeader"
}


# Lambda@Edge has no environment variables, so its settings ride in the zip
data "archive_file" "dev_auth" {
  type        = "zip"
  output_path = "${path.module}/.build/dev-auth.zip"

  source {
    filename = "index.mjs"
    content  = file("${path.module}/../site/functions/dev-auth.mjs")
  }

  source {
    filename = "signin.css"
    content  = file("${path.module}/../site/functions/signin.css")
  }

  source {
    filename = "signin.js"
    content  = file("${path.module}/../site/functions/signin.js")
  }

  source {
    filename = "config.json"
    content = jsonencode({
      clientId     = aws_cognito_user_pool_client.dev_gate.id
      issuer       = "https://cognito-idp.us-east-1.amazonaws.com/${local.pool_id}"
      group        = aws_cognito_user_group.dev_access.name
      linkParam    = local.link_param
      sessionParam = local.session_param
    })
  }
}


# Edge functions run as Lambda and as edgelambda (the copies CloudFront places near viewers)
data "aws_iam_policy_document" "dev_auth_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com", "edgelambda.amazonaws.com"]
    }
  }
}


resource "aws_iam_role" "dev_auth" {
  name               = "neon1-dev-auth"
  description        = "dev.neon1.tech sign-in function: reads its two keys, writes its logs"
  assume_role_policy = data.aws_iam_policy_document.dev_auth_trust.json
}


# Its two keys, and logs in whichever region a copy runs (named us-east-1.neon1-dev-auth there)
data "aws_iam_policy_document" "dev_auth" {
  statement {
    sid       = "Keys"
    actions   = ["ssm:GetParameters"]
    resources = ["arn:aws:ssm:us-east-1:${data.aws_caller_identity.current.account_id}:parameter/neon1-site/dev/*_key"]
  }

  statement {
    sid       = "KeysDecrypt"
    actions   = ["kms:Decrypt"]
    resources = ["arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:key/*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.us-east-1.amazonaws.com"]
    }
  }

  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:aws:logs:*:${data.aws_caller_identity.current.account_id}:log-group:/aws/lambda/us-east-1.neon1-dev-auth*"]
  }
}


resource "aws_iam_role_policy" "dev_auth" {
  name   = "dev-auth"
  role   = aws_iam_role.dev_auth.id
  policy = data.aws_iam_policy_document.dev_auth.json
}


data "aws_caller_identity" "current" {}


# An origin-request function: a sign-in step is a cold start, a key read, and up to two Cognito
# calls, which overran a viewer request's fixed 128 MB and five seconds. Replicas linger for hours
# after a change, so a destroy here can take a while
resource "aws_lambda_function" "dev_auth" {
  function_name    = "neon1-dev-auth"
  description      = "dev.neon1.tech sign-in for dev-access members"
  role             = aws_iam_role.dev_auth.arn
  runtime          = "nodejs24.x"
  handler          = "index.handler"
  filename         = data.archive_file.dev_auth.output_path
  source_code_hash = data.archive_file.dev_auth.output_base64sha256
  memory_size      = 512
  timeout          = 15
  publish          = true
}
