import * as cdk from 'aws-cdk-lib';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ses from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';
import { BRAND } from '@launchqa/core';

export interface MessagingConstructProps {
  env: 'dev' | 'prod';
}

export class MessagingConstruct extends Construct {
  public readonly jobsQueue: sqs.Queue;
  public readonly jobsDlq: sqs.Queue;

  constructor(scope: Construct, id: string, props: MessagingConstructProps) {
    super(scope, id);
    const { env } = props;

    // Dead-letter queue — 14-day retention
    this.jobsDlq = new sqs.Queue(this, 'JobsDlq', {
      queueName: `${BRAND.slug}-jobs-dlq-${env}`,
      retentionPeriod: cdk.Duration.days(14),
    });

    // Main jobs queue
    this.jobsQueue = new sqs.Queue(this, 'JobsQueue', {
      queueName: `${BRAND.slug}-jobs-${env}`,
      visibilityTimeout: cdk.Duration.minutes(5),
      deadLetterQueue: {
        queue: this.jobsDlq,
        maxReceiveCount: 3,
      },
    });

    // SES: email identity
    // NOTE: The fromEmail context value must match a verified SES identity in your AWS account.
    const fromEmail =
      (scope.node.tryGetContext('ses:fromEmail') as string | undefined) ??
      'noreply@example.com';

    new ses.CfnEmailIdentity(this, 'EmailIdentity', {
      emailIdentity: fromEmail,
    });

    // SES: configuration set for tracking/reputation
    new ses.CfnConfigurationSet(this, 'ConfigurationSet', {
      name: `${BRAND.slug}-${env}`,
    });
  }
}
