# AWS Deployment, Cost Controls & Rollback

## Prerequisites
- AWS CLI v2, AWS SAM CLI, Node.js 22+, and an AWS OIDC IAM role configured in GitHub Secrets (`AWS_OIDC_DEPLOY_ROLE_ARN`).

## Deploy to AWS
```bash
sam validate --template infrastructure/template.yaml
sam build --template infrastructure/template.yaml
sam deploy --guided --stack-name neertrace-india-prod --capabilities CAPABILITY_IAM
```

## AWS Free Tier & Cost Controls
- **No always-on EC2 instances**: Serverless Lambda + HTTP API + Pay-Per-Request DynamoDB scale to zero when idle.
- **Scheduled Checks**: EventBridge runs freshness checks every 6 hours (minimizing monthly invocations).
- **S3 Lifecycle**: Transitions evidence images to `STANDARD_IA` after 90 days.
- **Monitoring**: Configure an AWS Billing Budget alert (e.g., $5/month threshold) alongside the CloudWatch Lambda Error Alarm in `infrastructure/template.yaml`.

## Rollback Procedure
```bash
aws cloudformation rollback-stack --stack-name neertrace-india-prod
```
Or redeploy the previous tagged commit via GitHub Actions workflow dispatch.
