# account/bedrock-guard.tf - Spend guards for Amazon Bedrock, where one unattended evaluation night cost about
# $30 (November 16, 2026). A daily budget emails at the first dollar above its limit; a monthly budget denies
# model calls from the human admin user when it is reached. Production functions are not touched: Neo's own
# monthly caps limit them. To resume after a trip, detach neon1-bedrock-deny from break-glass-admin.

locals {
  # Marketplace models each bill as their own service, and a budget filter takes no wildcard, so every name is
  # listed. Refresh from the price list when AWS adds a model:
  #   aws pricing get-attribute-values --region us-east-1 --service-code AmazonBedrockFoundationModels --attribute-name servicename
  bedrock_services = compact(split("\n", file("${path.module}/bedrock-services.txt")))
  admin_user       = "break-glass-admin"
}

resource "aws_budgets_budget" "bedrock_daily" {
  depends_on = [aws_sns_topic_policy.cost_alerts]

  name         = "neon1-bedrock-daily"
  budget_type  = "COST"
  limit_amount = tostring(var.bedrock_daily_usd)
  limit_unit   = "USD"
  time_unit    = "DAILY"

  cost_filter {
    name   = "Service"
    values = local.bedrock_services
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = var.alert_emails
    subscriber_sns_topic_arns  = [local.cost_topic_arn]
  }
}

resource "aws_budgets_budget" "bedrock_monthly" {
  depends_on = [aws_sns_topic_policy.cost_alerts]

  name         = "neon1-bedrock-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.bedrock_monthly_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "Service"
    values = local.bedrock_services
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 60
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = var.alert_emails
    subscriber_sns_topic_arns  = [local.cost_topic_arn]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = var.alert_emails
    subscriber_sns_topic_arns  = [local.cost_topic_arn]
  }
}

data "aws_iam_policy_document" "bedrock_deny" {
  statement {
    sid    = "DenyModelCalls"
    effect = "Deny"
    actions = [
      "bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:InvokeModelWithBidirectionalStream",
      "bedrock:Converse", "bedrock:ConverseStream",
      # The second endpoint has its own prefix, so a bedrock:* deny never reaches it
      "bedrock-mantle:CreateInference",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "bedrock_deny" {
  name   = "neon1-bedrock-deny"
  policy = data.aws_iam_policy_document.bedrock_deny.json
}

data "aws_iam_policy_document" "budgets_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "budgets_attach" {
  statement {
    actions   = ["iam:AttachUserPolicy", "iam:DetachUserPolicy"]
    resources = ["arn:aws:iam::${local.account}:user/${local.admin_user}"]
    condition {
      test     = "ArnEquals"
      variable = "iam:PolicyARN"
      values   = [aws_iam_policy.bedrock_deny.arn]
    }
  }

  statement {
    actions   = ["iam:AttachRolePolicy", "iam:DetachRolePolicy"]
    resources = [aws_iam_role.eval.arn]
    condition {
      test     = "ArnEquals"
      variable = "iam:PolicyARN"
      values   = [aws_iam_policy.bedrock_deny.arn]
    }
  }
}

resource "aws_iam_role" "budget_action" {
  name               = "neon1-budget-action"
  assume_role_policy = data.aws_iam_policy_document.budgets_assume.json
}

resource "aws_iam_role_policy" "budget_action" {
  role   = aws_iam_role.budget_action.id
  policy = data.aws_iam_policy_document.budgets_attach.json
}

resource "aws_budgets_budget_action" "bedrock_deny" {
  depends_on = [aws_sns_topic_policy.cost_alerts]

  budget_name       = aws_budgets_budget.bedrock_monthly.name
  action_type       = "APPLY_IAM_POLICY"
  approval_model    = "AUTOMATIC"
  notification_type = "ACTUAL"
  action_threshold {
    action_threshold_type  = "PERCENTAGE"
    action_threshold_value = 100
  }
  definition {
    iam_action_definition {
      policy_arn = aws_iam_policy.bedrock_deny.arn
      users      = [local.admin_user]
      roles      = [aws_iam_role.eval.name]
    }
  }
  execution_role_arn = aws_iam_role.budget_action.arn
  subscriber {
    subscription_type = "EMAIL"
    address           = var.alert_emails[0]
  }
  subscriber {
    subscription_type = "SNS"
    address           = local.cost_topic_arn
  }
}


# The role Neo's evaluation scripts use (AWS_PROFILE=neon1-eval), so their model calls are separable in the
# logs and the cap above reaches them: model calls only, to the two models the evaluation uses
data "aws_iam_policy_document" "eval_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account}:user/${local.admin_user}"]
    }
  }
}

data "aws_iam_policy_document" "eval" {
  statement {
    actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [
      "arn:aws:bedrock:us-east-1:${local.account}:inference-profile/us.anthropic.claude-sonnet-4-6",
      "arn:aws:bedrock:us-*::foundation-model/anthropic.claude-sonnet-4-6",
      "arn:aws:bedrock:us-east-1::foundation-model/qwen.qwen3-next-80b-a3b",
    ]
  }
}

resource "aws_iam_role" "eval" {
  name                 = "neon1-eval"
  assume_role_policy   = data.aws_iam_policy_document.eval_assume.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "eval" {
  role   = aws_iam_role.eval.id
  policy = data.aws_iam_policy_document.eval.json
}


# Who called which model, without the prompts or replies: metadata only, kept two weeks
resource "aws_cloudwatch_log_group" "bedrock_calls" {
  name              = "/neon1/bedrock-invocations"
  retention_in_days = 14
}

data "aws_iam_policy_document" "bedrock_logs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["bedrock.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account]
    }
  }
}

data "aws_iam_policy_document" "bedrock_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.bedrock_calls.arn}:*"]
  }
}

resource "aws_iam_role" "bedrock_logs" {
  name               = "neon1-bedrock-logging"
  assume_role_policy = data.aws_iam_policy_document.bedrock_logs_assume.json
}

resource "aws_iam_role_policy" "bedrock_logs" {
  role   = aws_iam_role.bedrock_logs.id
  policy = data.aws_iam_policy_document.bedrock_logs.json
}

resource "aws_bedrock_model_invocation_logging_configuration" "calls" {
  logging_config {
    text_data_delivery_enabled      = false
    image_data_delivery_enabled     = false
    embedding_data_delivery_enabled = false
    cloudwatch_config {
      log_group_name = aws_cloudwatch_log_group.bedrock_calls.name
      role_arn       = aws_iam_role.bedrock_logs.arn
    }
  }

  depends_on = [aws_iam_role_policy.bedrock_logs]
}
