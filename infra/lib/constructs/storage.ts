import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { BRAND } from '@launchqa/core';

export interface StorageConstructProps {
  env: 'dev' | 'prod';
  screenshotRetentionDays?: number;
}

export class StorageConstruct extends Construct {
  public readonly reportsBucket: s3.Bucket;
  public readonly widgetBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: StorageConstructProps) {
    super(scope, id);
    const { env, screenshotRetentionDays = 180 } = props;
    const isProd = env === 'prod';
    const account = cdk.Stack.of(this).account;
    const removalPolicy = isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // Reports bucket: stores test screenshots and report artifacts
    this.reportsBucket = new s3.Bucket(this, 'ReportsBucket', {
      bucketName: `${BRAND.slug}-reports-${env}-${account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy,
      autoDeleteObjects: !isProd,
      lifecycleRules: [
        {
          id: 'transition-to-ia',
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(30),
            },
          ],
        },
        {
          id: 'expire-screenshots',
          expiration: cdk.Duration.days(screenshotRetentionDays),
        },
      ],
    });

    // Widget CDN bucket: stores the embeddable JS widget
    this.widgetBucket = new s3.Bucket(this, 'WidgetBucket', {
      bucketName: `${BRAND.slug}-widget-${env}-${account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy,
      autoDeleteObjects: !isProd,
    });
  }
}
