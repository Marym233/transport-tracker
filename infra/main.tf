# Everything the tracker needs in AWS, written as code.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.0" }
  }
}

provider "aws" {
  region = "eu-west-1" # Ireland
  default_tags { tags = { Project = "transport-tracker", ManagedBy = "terraform" } }
}

data "aws_caller_identity" "me" {}

locals {
  name = "transport-tracker-collector"
}

# --- Where train history is kept ---------------------------------------------

resource "aws_dynamodb_table" "history" {
  name = "transport-tracker-history"
  # Starts with the service, so Luas and Dublin Bus can share this table later.
  hash_key  = "trackedId"  # "rail#2026-12-30#A226": one train on one day
  range_key = "observedAt" # so its history comes back in time order

  # A small fixed size, so a bug can't run up a large bill. Unused capacity is
  # saved for up to 5 minutes, which covers the short burst each minute.
  billing_mode   = "PROVISIONED"
  read_capacity  = 5
  write_capacity = 5

  attribute {
    name = "trackedId"
    type = "S"
  }
  attribute {
    name = "observedAt"
    type = "S"
  }

  # DynamoDB deletes rows by itself after this time.
  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}

# --- The code that runs every minute ------------------------------------------

data "archive_file" "collector" {
  type        = "zip"
  output_path = "${path.module}/build/collector.zip"

  dynamic "source" {
    for_each = toset(["package.json", "lambda/collector.js", "src/collect.js", "src/positions.js", "src/irishrail.js", "src/time.js"])
    content {
      filename = source.value
      content  = file("${path.module}/../${source.value}")
    }
  }
}

resource "aws_lambda_function" "collector" {
  function_name    = local.name
  role             = aws_iam_role.collector.arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "lambda/collector.handler"
  filename         = data.archive_file.collector.output_path
  source_code_hash = data.archive_file.collector.output_base64sha256
  timeout          = 30
  memory_size      = 256

  environment {
    variables = { TABLE_NAME = aws_dynamodb_table.history.name }
  }
  depends_on = [aws_cloudwatch_log_group.collector, aws_iam_role_policy.collector]
}

# Made here so logs are deleted after two weeks. Lambda's own default is never.
resource "aws_cloudwatch_log_group" "collector" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 14
}

# --- What the code is allowed to do: write to one table and its own log --------

resource "aws_iam_role" "collector" {
  name = local.name
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy" "collector" {
  name = "write-history"
  role = aws_iam_role.collector.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "dynamodb:BatchWriteItem", Resource = aws_dynamodb_table.history.arn },
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.collector.arn}:*" },
    ]
  })
}

# --- The clock ------------------------------------------------------------------

resource "aws_scheduler_schedule" "every_minute" {
  name                = "${local.name}-every-minute"
  state               = var.collecting ? "ENABLED" : "DISABLED"
  schedule_expression = "rate(1 minute)"
  flexible_time_window { mode = "OFF" }

  target {
    arn      = aws_lambda_function.collector.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = "{\"scheduledTime\":\"<aws.scheduler.scheduled-time>\"}"
    # A late retry is pointless, because the next minute is already coming.
    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }
}

resource "aws_lambda_function_event_invoke_config" "collector" {
  function_name          = aws_lambda_function.collector.function_name
  maximum_retry_attempts = 0
}

resource "aws_iam_role" "scheduler" {
  name = "${local.name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow", Action = "sts:AssumeRole", Principal = { Service = "scheduler.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.me.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  name = "run-collector"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.collector.arn }]
  })
}

# --- Settings and results ---------------------------------------------------------

variable "collecting" {
  description = "Set to false to pause collecting without deleting anything"
  type        = bool
  default     = true
}

output "table" { value = aws_dynamodb_table.history.name }
output "collector" { value = aws_lambda_function.collector.function_name }
