# github/boundaries.tf - Permission ceilings for the roles that the 1NEON and neon1-chat Terraform
# roles create for their own functions. Those Terraform roles may create or change a function role
# only with its boundary attached, and may never remove it, so a compromised workflow can't write
# itself a role that reaches past its own app. The boundaries live here, where only a person applies.


# --- 1NEON: the API, the sign-up trigger, and the GuardDuty malware scanner ---

data "aws_iam_policy_document" "boundary_portal" {
  # Its own log groups
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:aws:logs:us-east-1:${local.account}:log-group:/aws/lambda/${local.portal_prefix}-*"]
  }

  # Item reads and writes on its table; no table management
  statement {
    sid       = "Table"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem"]
    resources = ["arn:aws:dynamodb:us-east-1:${local.account}:table/${local.portal_prefix}*"]
  }

  # Objects in its own buckets, including the scanner's tags and versions
  statement {
    sid = "Objects"
    actions = [
      "s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectAttributes", "s3:PutObject", "s3:DeleteObject",
      "s3:GetObjectTagging", "s3:GetObjectVersionTagging", "s3:PutObjectTagging", "s3:PutObjectVersionTagging",
      # Locked copies of signed and billing records carry their own retention date
      "s3:PutObjectRetention",
    ]
    resources = ["arn:aws:s3:::neon1-1neon-*/*"]
  }

  # The scanner watches its bucket through notifications
  statement {
    sid       = "Buckets"
    actions   = ["s3:ListBucket", "s3:GetBucketNotification", "s3:PutBucketNotification"]
    resources = ["arn:aws:s3:::neon1-1neon-*"]
  }

  # Stripe's keys, read once per cold start from SecureString parameters under /1neon/
  statement {
    sid     = "Secrets"
    actions = ["ssm:GetParameters"]
    resources = [
      "arn:aws:ssm:us-east-1:${local.account}:parameter/1neon/*",
      # neon1-notify's reply secret, which signs the Reply-To on project messages
      "arn:aws:ssm:us-east-1:${local.account}:parameter/neon1-notify/prod/reply_secret",
    ]
  }

  # Decrypting those parameters, only as SSM does on the function's behalf
  statement {
    sid       = "SecretsKey"
    actions   = ["kms:Decrypt"]
    resources = ["arn:aws:kms:us-east-1:${local.account}:key/*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.us-east-1.amazonaws.com"]
    }
  }

  # Invites and account switches in 1NEON's user pool only
  statement {
    sid       = "Directory"
    actions   = ["cognito-idp:AdminGetUser", "cognito-idp:AdminCreateUser", "cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminUserGlobalSignOut"]
    resources = ["arn:aws:cognito-idp:us-east-1:${local.account}:userpool/${var.portal_user_pool_id}"]
  }

  # neon1's own alerts go through the neon1-notify function; this one function only
  statement {
    sid       = "Notify"
    actions   = ["lambda:InvokeFunction"]
    resources = ["arn:aws:lambda:us-east-1:${local.account}:function:neon1-notify-prod"]
  }

  # Mail from notify.neon1.tech only. SES also checks a recipient's identity when it's verified here,
  # so mail to @neon1.tech (the operators) needs neon1.tech and its address identities as well
  statement {
    sid       = "Mail"
    actions   = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = ["arn:aws:ses:us-east-1:${local.account}:identity/notify.neon1.tech", "arn:aws:ses:us-east-1:${local.account}:identity/neon1.tech", "arn:aws:ses:us-east-1:${local.account}:identity/*@neon1.tech", "arn:aws:ses:us-east-1:${local.account}:configuration-set/${local.portal_prefix}"]
  }

  # Texts from the account's numbers (only 1NEON has any)
  statement {
    sid       = "Texts"
    actions   = ["sms-voice:SendTextMessage"]
    resources = ["arn:aws:sms-voice:us-east-1:${local.account}:phone-number/*"]
  }

  # The EventBridge rules GuardDuty manages for the scan
  statement {
    sid       = "ScanRules"
    actions   = ["events:PutRule", "events:DeleteRule", "events:PutTargets", "events:RemoveTargets", "events:DescribeRule"]
    resources = ["arn:aws:events:us-east-1:${local.account}:rule/DO-NOT-DELETE-AmazonGuardDutyMalwareProtectionS3*"]
  }

  # Neo for signed-in people: model calls only, to the one model 1NEON is set up with (through its US
  # cross-region profile). Switching models is a deliberate change to portal_neo_model_id
  statement {
    sid       = "Model"
    actions   = ["bedrock:InvokeModel"]
    resources = ["arn:aws:bedrock:us-east-1:${local.account}:inference-profile/us.${var.portal_neo_model_id}", "arn:aws:bedrock:us-*::foundation-model/${var.portal_neo_model_id}"]
  }

  # Trin, the project assistant: its answering model (through its US profile) and the embedding model it
  # searches an organization's own work with (Qwen3 Next 80B and Titan Text Embeddings V2 by default); switching is a change here
  statement {
    sid       = "Trin"
    actions   = ["bedrock:InvokeModel"]
    resources = ["arn:aws:bedrock:us-east-1:${local.account}:inference-profile/us.${var.portal_trin_model_id}", "arn:aws:bedrock:us-*::foundation-model/${var.portal_trin_model_id}", "arn:aws:bedrock:us-east-1::foundation-model/${var.portal_trin_embed_id}"]
  }
}

resource "aws_iam_policy" "boundary_portal" {
  name        = "neon1-boundary-1neon"
  description = "Ceiling for 1NEON function and scanner roles"
  policy      = data.aws_iam_policy_document.boundary_portal.json
}


# --- neon1-chat: one function that calls one model family and counts in one table ---

data "aws_iam_policy_document" "boundary_chat" {
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:aws:logs:us-east-1:${local.account}:log-group:/aws/lambda/${local.chat_prefix}*"]
  }

  # Model calls only, to the one model the assistant is set up with (directly or through its US
  # cross-region profile). Switching models is a deliberate change to chat_model_id
  statement {
    sid       = "Model"
    actions   = ["bedrock:InvokeModel"]
    resources = ["arn:aws:bedrock:us-east-1:${local.account}:inference-profile/us.${var.chat_model_id}", "arn:aws:bedrock:us-*::foundation-model/${var.chat_model_id}"]
  }

  statement {
    sid       = "Counters"
    actions   = ["dynamodb:UpdateItem"]
    resources = ["arn:aws:dynamodb:us-east-1:${local.account}:table/${local.chat_prefix}"]
  }
}

resource "aws_iam_policy" "boundary_chat" {
  name        = "neon1-boundary-chat"
  description = "Ceiling for the neon1-chat function role"
  policy      = data.aws_iam_policy_document.boundary_chat.json
}


# Set as the permissions_boundary on those roles in each repository
output "portal_boundary_arn" {
  value = aws_iam_policy.boundary_portal.arn
}

output "chat_boundary_arn" {
  value = aws_iam_policy.boundary_chat.arn
}


# --- Amplify dev: owner growth API, daily draft job, and raw-event expiry ---

data "aws_iam_policy_document" "boundary_amplify_dev" {
  # Its own log groups
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:aws:logs:us-east-1:${local.account}:log-group:/aws/lambda/neon1-amplify-dev-*"]
  }

  # Item reads and writes on its table and indexes; no table management
  statement {
    sid       = "Table"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:BatchWriteItem", "dynamodb:TransactWriteItems", "dynamodb:ConditionCheckItem"]
    resources = ["arn:aws:dynamodb:us-east-1:${local.account}:table/neon1-amplify-dev", "arn:aws:dynamodb:us-east-1:${local.account}:table/neon1-amplify-dev/index/*"]
  }

  # Its own parameters only
  statement {
    sid       = "Secrets"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = ["arn:aws:ssm:us-east-1:${local.account}:parameter/neon1-amplify/dev/*"]
  }

  statement {
    sid       = "SecretsKey"
    actions   = ["kms:Decrypt"]
    resources = ["arn:aws:kms:us-east-1:${local.account}:key/*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.us-east-1.amazonaws.com"]
    }
  }
}

# No mail, SMS, or model actions: Amplify drafts outreach but cannot deliver it.
resource "aws_iam_policy" "boundary_amplify_dev" {
  name        = "neon1-boundary-amplify-dev"
  description = "Ceiling for Amplify dev function roles"
  policy      = data.aws_iam_policy_document.boundary_amplify_dev.json
}
