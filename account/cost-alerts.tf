# account/cost-alerts.tf - Budget alerts sent through neon1-notify. AWS's own budget emails never reached either
# inbox, so every budget also publishes here. App stacks name this topic in their budgets.


# Written out, so budgets plan without an unknown value
locals {
  cost_topic_arn = "arn:aws:sns:us-east-1:${local.account}:neon1-cost-alerts"
}

# Its own key: Budgets can't publish through the AWS managed SNS key
resource "aws_kms_key" "cost_alerts" {
  description             = "neon1 cost alert topic"
  enable_key_rotation     = true
  deletion_window_in_days = 30

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountAdministers"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${local.account}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "BudgetsPublish"
        Effect    = "Allow"
        Principal = { Service = "budgets.amazonaws.com" }
        Action    = ["kms:Decrypt", "kms:GenerateDataKey*"]
        Resource  = "*"
        Condition = { StringEquals = { "aws:SourceAccount" = local.account } }
      },
    ]
  })
}

resource "aws_kms_alias" "cost_alerts" {
  name          = "alias/neon1-cost-alerts"
  target_key_id = aws_kms_key.cost_alerts.key_id
}

resource "aws_sns_topic" "cost_alerts" {
  name              = "neon1-cost-alerts"
  kms_master_key_id = aws_kms_key.cost_alerts.arn
}

# Only this account's budgets may publish
resource "aws_sns_topic_policy" "cost_alerts" {
  arn = aws_sns_topic.cost_alerts.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "BudgetsPublish"
      Effect    = "Allow"
      Principal = { Service = "budgets.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.cost_alerts.arn
      Condition = { StringEquals = { "aws:SourceAccount" = local.account } }
    }]
  })
}

resource "aws_sns_topic_subscription" "cost_alert" {
  topic_arn = aws_sns_topic.cost_alerts.arn
  protocol  = "lambda"
  endpoint  = aws_lambda_function.cost_alert.arn
}


# --- The function that turns a budget message into a notice ---


data "archive_file" "cost_alert" {
  type        = "zip"
  source_file = "${path.module}/cost-alert/index.mjs"
  output_path = "${path.module}/.terraform/cost-alert.zip"
}

resource "aws_cloudwatch_log_group" "cost_alert" {
  name              = "/aws/lambda/neon1-cost-alert"
  retention_in_days = 14
}

resource "aws_iam_role" "cost_alert" {
  name = "neon1-cost-alert"

  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

# Only what it does: write its log and ask neon1-notify to send
resource "aws_iam_role_policy" "cost_alert" {
  name = "neon1-cost-alert"
  role = aws_iam_role.cost_alert.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.cost_alert.arn}:*" },
      { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = "arn:aws:lambda:us-east-1:${local.account}:function:neon1-notify-prod" },
    ]
  })
}

resource "aws_lambda_function" "cost_alert" {
  function_name    = "neon1-cost-alert"
  role             = aws_iam_role.cost_alert.arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = data.archive_file.cost_alert.output_path
  source_code_hash = data.archive_file.cost_alert.output_base64sha256
  timeout          = 30

  environment {
    variables = {
      NOTIFY_FUNCTION = "neon1-notify-prod"
    }
  }

  depends_on = [aws_cloudwatch_log_group.cost_alert]
}

resource "aws_lambda_permission" "cost_alert" {
  statement_id  = "AllowCostTopic"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.cost_alert.function_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.cost_alerts.arn
}
