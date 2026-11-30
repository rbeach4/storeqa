import * as cdk from 'aws-cdk-lib';
import { BRAND } from '@launchqa/core';
import { BaseStack } from '../lib/base-stack';

const app = new cdk.App();
const env = app.node.tryGetContext('env') as string | undefined;

if (env) {
  if (env !== 'dev' && env !== 'prod') {
    throw new Error(`Unknown env "${env}"; expected dev or prod`);
  }

  const awsEnv = {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
  };

  cdk.Tags.of(app).add('project', BRAND.slug);
  cdk.Tags.of(app).add('env', env);

  new BaseStack(app, `${BRAND.slug}-base-${env}`, {
    env: awsEnv,
    brandEnv: env as 'dev' | 'prod',
  });
}

app.synth();
