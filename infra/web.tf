# The app online: CloudFront sends /api questions to a Lambda, and everything
# else to private files in S3.

locals {
  web_name = "transport-tracker-api"
  site     = "${path.module}/../public"
  types = {
    html = "text/html; charset=utf-8", css = "text/css; charset=utf-8", js = "text/javascript; charset=utf-8"
    svg  = "image/svg+xml", png = "image/png", webmanifest = "application/manifest+json"
  }
}

# --- The page's files -----------------------------------------------------------

resource "aws_s3_bucket" "site" {
  bucket_prefix = "transport-tracker-site-"
  force_destroy = true # only holds copies of files that are in Git
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_object" "site" {
  for_each     = fileset(local.site, "**")
  bucket       = aws_s3_bucket.site.id
  key          = each.value
  source       = "${local.site}/${each.value}"
  etag         = filemd5("${local.site}/${each.value}")
  content_type = local.types[reverse(split(".", each.value))[0]]
  # Always check for a newer version, so an update is never half old, half new.
  cache_control = "no-cache"
}

# Only this CloudFront distribution may read the files.
resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow", Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject", Resource = "${aws_s3_bucket.site.arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.app.arn } }
    }]
  })
}

# --- The code that answers /api ---------------------------------------------------

data "archive_file" "api" {
  type        = "zip"
  output_path = "${path.module}/build/api.zip"

  dynamic "source" {
    for_each = toset(concat(
      ["package.json", "lambda/api.js", "data/stations.json", "data/coverage.json", "data/replay.json"],
      [for name in ["api", "cache", "coverage", "irishrail", "labels", "time"] : "src/${name}.js"],
    ))
    content {
      filename = source.value
      content  = file("${path.module}/../${source.value}")
    }
  }
}

resource "aws_lambda_function" "api" {
  function_name    = local.web_name
  role             = aws_iam_role.api.arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "lambda/api.handler"
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256
  timeout          = 25
  memory_size      = 512 # more memory also means a faster processor
  depends_on       = [aws_cloudwatch_log_group.api, aws_iam_role_policy.api]
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.web_name}"
  retention_in_days = 14
}

resource "aws_iam_role" "api" {
  name               = local.web_name
  assume_role_policy = aws_iam_role.collector.assume_role_policy
}

# It can write its own log and nothing else: no database, no files.
resource "aws_iam_role_policy" "api" {
  name = "write-log"
  role = aws_iam_role.api.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.api.arn}:*" }]
  })
}

resource "aws_apigatewayv2_api" "api" {
  name          = local.web_name
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "api" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "GET /api/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_stage" "api" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true

  # New AWS accounts can run only 10 Lambdas at once, shared with the collector.
  # These limits cap the cost and leave room for it.
  default_route_settings {
    throttling_rate_limit  = 10
    throttling_burst_limit = 8
  }
}

resource "aws_lambda_permission" "api" {
  function_name = aws_lambda_function.api.function_name
  action        = "lambda:InvokeFunction"
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"
}

# --- The front door -----------------------------------------------------------------

data "aws_cloudfront_cache_policy" "files" { name = "Managed-CachingOptimized" }

# The Lambda says how long each answer may be shared. 100 people checking one
# station at the same moment then cost about one Lambda run, not 100.
resource "aws_cloudfront_cache_policy" "api" {
  name        = local.web_name
  min_ttl     = 0
  default_ttl = 0
  max_ttl     = 3600
  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true
    cookies_config { cookie_behavior = "none" }
    headers_config { header_behavior = "none" }
    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings { items = ["station", "replay", "train", "date"] }
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "secure" {
  name = "transport-tracker-secure"
  security_headers_config {
    content_security_policy {
      content_security_policy = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
      override                = true
    }
    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = true
    }
    content_type_options { override = true }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
  }
}

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "transport-tracker-site"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "app" {
  enabled             = true
  comment             = "Transport tracker"
  default_root_object = "index.html"
  http_version        = "http2and3"
  is_ipv6_enabled     = true
  price_class         = "PriceClass_100" # Europe and North America, the cheapest

  origin {
    origin_id                = "site"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }
  origin {
    origin_id   = "api"
    domain_name = replace(aws_apigatewayv2_api.api.api_endpoint, "https://", "")
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    target_origin_id           = "site"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.files.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.secure.id
  }
  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = "api"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.api.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.secure.id
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }
  viewer_certificate { cloudfront_default_certificate = true }
}

output "address" { value = "https://${aws_cloudfront_distribution.app.domain_name}" }
