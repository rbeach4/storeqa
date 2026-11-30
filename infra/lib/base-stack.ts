import * as cdk from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { DynamoDbConstruct } from './constructs/dynamodb';
import { StorageConstruct } from './constructs/storage';
import { CdnConstruct } from './constructs/cdn';
import { MessagingConstruct } from './constructs/messaging';
import { ConfigConstruct } from './constructs/config';
import { AuthConstruct } from './constructs/auth';

export interface BaseStackProps extends cdk.StackProps {
  brandEnv: 'dev' | 'prod';
}

export class BaseStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BaseStackProps) {
    super(scope, id, props);
    const { brandEnv } = props;

    const db = new DynamoDbConstruct(this, 'DynamoDB', { env: brandEnv });
    const storage = new StorageConstruct(this, 'Storage', { env: brandEnv });
    const cdn = new CdnConstruct(this, 'CDN', {
      env: brandEnv,
      widgetBucket: storage.widgetBucket,
    });
    const messaging = new MessagingConstruct(this, 'Messaging', { env: brandEnv });
    // config is instantiated but not referenced — constructs self-register with the stack
    new ConfigConstruct(this, 'Config', { env: brandEnv });
    const auth = new AuthConstruct(this, 'Auth', {
      env: brandEnv,
      table: db.table,
    });

    // ── CfnOutputs ────────────────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'TableName', {
      value: db.table.tableName,
      description: 'DynamoDB single-table name',
    });
    new cdk.CfnOutput(this, 'ReportsBucketName', {
      value: storage.reportsBucket.bucketName,
      description: 'S3 bucket for test report screenshots',
    });
    new cdk.CfnOutput(this, 'WidgetBucketName', {
      value: storage.widgetBucket.bucketName,
      description: 'S3 bucket for storefront widget JS',
    });
    new cdk.CfnOutput(this, 'CloudFrontDomain', {
      value: cdn.distribution.domainName,
      description: 'CloudFront distribution domain name',
    });
    new cdk.CfnOutput(this, 'JobsQueueUrl', {
      value: messaging.jobsQueue.queueUrl,
      description: 'SQS jobs queue URL',
    });
    new cdk.CfnOutput(this, 'UserPoolId', {
      value: auth.userPool.userPoolId,
      description: 'Cognito User Pool ID',
    });
    new cdk.CfnOutput(this, 'UserPoolDomain', {
      value: auth.userPoolDomain.domainName,
      description: 'Cognito hosted UI / Managed Login domain prefix',
    });
    new cdk.CfnOutput(this, 'WidgetClientId', {
      value: auth.widgetClient.userPoolClientId,
      description: 'Cognito app client ID for the storefront widget',
    });
    new cdk.CfnOutput(this, 'DashboardClientId', {
      value: auth.dashboardClient.userPoolClientId,
      description: 'Cognito app client ID for the agency dashboard',
    });
  }
}
